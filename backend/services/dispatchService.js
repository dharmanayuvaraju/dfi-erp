// =============================================================================
// Sales Dispatch & GDN (Goods Dispatch Note) Service
// =============================================================================
// CRITICAL BUSINESS RULES:
// - Creating a Dispatch Request checks available FG stock but does NOT deduct.
// - Rule #6: Generating a GDN atomically decreases `fgStock`.
// - Rule #8: FG stock can NEVER become negative.
// - Section 1.5: Removes PRECISELY the serials written on the GDN from fgStock,
//   failing the entire transaction if any serial is missing from the lot.
// - Rule #9 & #10: Writes an append-only `DISPATCH` entry to `fgLog`.
// =============================================================================

import {
  collection,
  doc,
  getDocs,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { reserveNextDocNumber, sortDocsByNumberDesc } from './counterService';
import { logAuditEvent } from './auditService';

export async function listDispatchRequests() {
  const q = query(collection(db, COLLECTIONS.SALES_DISPATCH), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  return sortDocsByNumberDesc(rows, 'dispatchNumber');
}

export async function listGdns() {
  const q = query(collection(db, COLLECTIONS.GDN), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  return sortDocsByNumberDesc(rows, 'gdnNumber');
}

export async function createDispatchRequest(
  { customerName, customerRef = '', item, requestedQty, notes = '' },
  currentUser
) {
  const customer = String(customerName || '').trim();
  const qty = Number(requestedQty);

  if (!customer) throw new Error('Customer name is required.');
  if (!item?.code) throw new Error('Select a Finished Goods product.');
  if (Number.isNaN(qty) || qty <= 0 || !Number.isInteger(qty)) {
    throw new Error('Requested dispatch quantity must be a whole number greater than 0.');
  }

  const now = serverTimestamp();

  const dispatchNumber = await runTransaction(db, async (tx) => {
    const counter = await reserveNextDocNumber(tx, 'DSP', COLLECTIONS.SALES_DISPATCH);
    counter.commit(now);

    tx.set(counter.docRef || doc(db, COLLECTIONS.SALES_DISPATCH, counter.docNumber), {
      dispatchNumber: counter.docNumber,
      customerName: customer,
      customerRef: String(customerRef || '').trim(),
      itemCode: item.code,
      description: item.description || item.code,
      uom: item.uom || 'SET',
      requestedQty: qty,
      dispatchedQty: 0,
      gdnNumber: null,
      notes: String(notes || '').trim(),
      status: 'Pending',
      createdBy: currentUser.email,
      createdAt: now,
      updatedAt: now,
    });

    return counter.docNumber;
  });

  await logAuditEvent({
    action: 'DISPATCH_REQUEST_CREATED',
    module: 'dispatch',
    performedBy: currentUser,
    docRef: `salesDispatch/${dispatchNumber}`,
    newStatus: 'Pending',
    details: `Created dispatch request ${dispatchNumber} for ${customer}: ${qty} × ${item.code}.`,
  });

  return dispatchNumber;
}

/**
 * Atomic GDN Generation:
 * Deducts `fgStock`, validates & removes the EXACT serial numbers written to
 * the GDN from `fgStock.serialNumbers`, creates `gdn`, updates `salesDispatch`,
 * and appends immutable `DISPATCH` entry to `fgLog`.
 */
export async function issueGdnForDispatch(
  { dispatchId, fgStockDocId, selectedSerials = null, vehicleNo = '', transporter = '', notes = '' },
  currentUser
) {
  if (!dispatchId) throw new Error('Select a pending dispatch request.');
  if (!fgStockDocId) throw new Error('Select a finished goods lot/bin to dispatch from.');

  const now = serverTimestamp();

  const result = await runTransaction(db, async (tx) => {
    // 1. ALL reads first
    const gdCounter = await reserveNextDocNumber(tx, 'GD', COLLECTIONS.GDN);
    const dispatchRef = doc(db, COLLECTIONS.SALES_DISPATCH, dispatchId);
    const fgRef = doc(db, COLLECTIONS.FG_STOCK, fgStockDocId);

    const [dispatchSnap, fgSnap] = await Promise.all([
      tx.get(dispatchRef),
      tx.get(fgRef),
    ]);

    if (!dispatchSnap.exists()) throw new Error('Dispatch request not found.');
    if (!fgSnap.exists()) throw new Error('Selected FG stock lot/bin not found.');

    const dispatch = dispatchSnap.data();
    const fg = fgSnap.data();

    if (dispatch.status === 'Dispatched') {
      throw new Error(`${dispatch.dispatchNumber} has already been dispatched (${dispatch.gdnNumber}).`);
    }
    if (fg.itemCode !== dispatch.itemCode) {
      throw new Error(`Lot SKU (${fg.itemCode}) does not match dispatch SKU (${dispatch.itemCode}).`);
    }

    const reqQty = Number(dispatch.requestedQty || 0);
    const available = Number(fg.qty || 0);
    if (reqQty > available) {
      throw new Error(
        `Insufficient FG stock in Lot ${fg.lot} / Bin ${fg.bin}: available ${available}, required ${reqQty}.`
      );
    }

    // Strict serial verification & exact removal (Section 1.5)
    const availableSerials = Array.isArray(fg.serialNumbers) ? [...fg.serialNumbers] : [];
    if (availableSerials.length < reqQty) {
      throw new Error(
        `Lot ${fg.lot} / Bin ${fg.bin} only has ${availableSerials.length} tracked serial(s) for ${reqQty} requested unit(s). Repair serial lists in Admin & Diagnostics first.`
      );
    }

    const dispatchedSerials =
      Array.isArray(selectedSerials) && selectedSerials.length > 0
        ? selectedSerials.map((s) => String(s).trim())
        : availableSerials.slice(0, reqQty);

    if (dispatchedSerials.length !== reqQty) {
      throw new Error(
        `Expected ${reqQty} serial number(s) on the GDN, got ${dispatchedSerials.length}.`
      );
    }

    const availableSet = new Set(availableSerials);
    const dispatchedSet = new Set();
    for (const sn of dispatchedSerials) {
      if (!availableSet.has(sn)) {
        throw new Error(
          `Serial "${sn}" is not present in lot ${fg.lot} / bin ${fg.bin}. Dispatch aborted.`
        );
      }
      if (dispatchedSet.has(sn)) {
        throw new Error(`Duplicate serial "${sn}" in dispatch selection. Dispatch aborted.`);
      }
      dispatchedSet.add(sn);
    }

    const remainingSerials = availableSerials.filter((sn) => !dispatchedSet.has(sn));
    if (remainingSerials.length !== availableSerials.length - dispatchedSerials.length) {
      throw new Error('Serial count mismatch while removing dispatched serials. Dispatch aborted.');
    }

    const nextFgQty = available - reqQty;

    // 2. ALL writes atomically
    gdCounter.commit(now);

    tx.update(fgRef, {
      qty: nextFgQty,
      serialNumbers: remainingSerials,
      updatedAt: now,
      updatedBy: currentUser.email,
    });

    tx.set(gdCounter.docRef || doc(db, COLLECTIONS.GDN, gdCounter.docNumber), {
      gdnNumber: gdCounter.docNumber,
      dispatchId,
      dispatchNumber: dispatch.dispatchNumber || dispatchId,
      customerName: dispatch.customerName,
      customerRef: dispatch.customerRef || '',
      itemCode: dispatch.itemCode,
      description: dispatch.description || fg.description || dispatch.itemCode,
      uom: dispatch.uom || 'SET',
      dispatchedQty: reqQty,
      lot: fg.lot,
      bin: fg.bin,
      serialNumbers: dispatchedSerials,
      vehicleNo: String(vehicleNo || '').trim().toUpperCase(),
      transporter: String(transporter || '').trim(),
      notes: String(notes || '').trim(),
      dispatchedBy: currentUser.email,
      status: 'Dispatched',
      createdAt: now,
      updatedAt: now,
    });

    tx.update(dispatchRef, {
      status: 'Dispatched',
      dispatchedQty: reqQty,
      gdnNumber: gdCounter.docNumber,
      dispatchedAt: now,
      updatedAt: now,
      updatedBy: currentUser.email,
    });

    // Append-only immutable fgLog entry with identical serialNumbers
    tx.set(doc(collection(db, COLLECTIONS.FG_LOG)), {
      itemCode: dispatch.itemCode,
      description: dispatch.description || fg.description || dispatch.itemCode,
      lot: fg.lot,
      bin: fg.bin,
      uom: dispatch.uom || 'SET',
      type: 'DISPATCH',
      qtyChange: -reqQty,
      balanceBefore: available,
      balanceAfter: nextFgQty,
      serialNumbers: dispatchedSerials,
      referenceDoc: gdCounter.docNumber,
      customerName: dispatch.customerName,
      reason: `Dispatched to ${dispatch.customerName} (${dispatch.dispatchNumber})`,
      performedBy: currentUser.email,
      timestamp: now,
    });

    return {
      gdnNumber: gdCounter.docNumber,
      dispatchNumber: dispatch.dispatchNumber || dispatchId,
      customerName: dispatch.customerName,
      itemCode: dispatch.itemCode,
      dispatchedQty: reqQty,
      nextFgQty,
      dispatchedSerials,
    };
  });

  await logAuditEvent({
    action: 'GDN_DISPATCHED',
    module: 'dispatch',
    performedBy: currentUser,
    docRef: `gdn/${result.gdnNumber}`,
    previousStatus: 'Pending',
    newStatus: 'Dispatched',
    details: `Issued ${result.gdnNumber} for ${result.customerName}: ${result.dispatchedQty} × ${result.itemCode} (${result.dispatchedSerials.join(', ')}). Remaining lot stock: ${result.nextFgQty}.`,
  });

  return result;
}
