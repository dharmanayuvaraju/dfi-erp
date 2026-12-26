// =============================================================================
// Sales Dispatch, Customers & GDN (Goods Dispatch Note) Service (Rounds 1, 3, 4)
// =============================================================================

import {
  collection,
  doc,
  getDocs,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { reserveNextDocNumber, sortDocsByNumberDesc } from './counterService';
import {
  applyStockMovementInTx,
  makeGdnLineId,
  sanitizeIdSegment,
} from './stockLedgerService';
import {
  MOVEMENT_TYPES,
  normalizeGdnStatus,
  normalizeSalesDispatchStatus,
} from './productionStatuses';
import { getSerialRulesConfig } from './configService';
import { logAuditEvent } from './auditService';

export async function listCustomers() {
  const snap = await getDocs(collection(db, COLLECTIONS.CUSTOMERS));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function upsertCustomer({ name, contact = '', gstin = '', city = '' }, currentUser) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new Error('Customer name is required.');
  const id = sanitizeIdSegment(cleanName.toUpperCase().replace(/\s+/g, '-'));
  await setDoc(
    doc(db, COLLECTIONS.CUSTOMERS, id),
    {
      name: cleanName,
      contact: String(contact || '').trim(),
      gstin: String(gstin || '').trim().toUpperCase(),
      city: String(city || '').trim(),
      active: true,
      updatedAt: serverTimestamp(),
      updatedBy: currentUser?.email || 'system',
    },
    { merge: true }
  );
  return { id, name: cleanName };
}

export async function listDispatchRequests() {
  const q = query(collection(db, COLLECTIONS.SALES_DISPATCH), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      ...data,
      status: normalizeSalesDispatchStatus(data.status, data),
    };
  });
  return sortDocsByNumberDesc(rows, 'dispatchNumber');
}

export async function listGdns() {
  const q = query(collection(db, COLLECTIONS.GDN), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      ...data,
      status: normalizeGdnStatus(data.status),
    };
  });
  return sortDocsByNumberDesc(rows, 'gdnNumber');
}

export async function createDispatchRequest(
  { customerName, customerRef = '', item, requestedQty, notes = '', status = 'Issued - awaiting GDN' },
  currentUser
) {
  const customer = String(customerName || '').trim();
  const qty = Number(requestedQty);

  if (!customer) throw new Error('Customer name is required.');
  if (!item?.code) throw new Error('Select a Finished Goods product.');
  if (Number.isNaN(qty) || qty <= 0 || !Number.isInteger(qty)) {
    throw new Error('Requested dispatch quantity must be a whole number greater than 0.');
  }

  const normalizedStatus = normalizeSalesDispatchStatus(status);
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
      status: normalizedStatus,
      createdBy: currentUser.email,
      createdAt: now,
      updatedAt: now,
    });

    return counter.docNumber;
  });

  // Ensure customer directory record exists
  try {
    await upsertCustomer({ name: customer }, currentUser);
  } catch {
    // Non-blocking customer directory upsert
  }

  await logAuditEvent({
    action: 'DISPATCH_REQUEST_CREATED',
    module: 'dispatch',
    performedBy: currentUser,
    docRef: `salesDispatch/${dispatchNumber}`,
    newStatus: normalizedStatus,
    details: `Created dispatch request ${dispatchNumber} for ${customer}: ${qty} × ${item.code}.`,
  });

  return dispatchNumber;
}

/**
 * Atomic GDN Generation:
 * - Honours `config/serialRules.scanEveryFgSerial` (if true, requires scanned/explicit serial list).
 * - Removes PRECISELY the serials written to GDN from `fgStock.serialNumbers`.
 * - Updates `fgRetesting/{serial}.status = 'OUT'` in the same transaction.
 * - Writes `GD-NNNN-L1` line format inside `gdn`.
 */
export async function issueGdnForDispatch(
  {
    dispatchId,
    fgStockDocId,
    selectedSerials = null,
    scannedSerials = null,
    vehicleNo = '',
    transporter = '',
    notes = '',
  },
  currentUser
) {
  if (!dispatchId) throw new Error('Select a pending dispatch request.');
  if (!fgStockDocId) throw new Error('Select a finished goods lot/bin to dispatch from.');

  const serialRules = await getSerialRulesConfig();
  const explicitSerials = Array.isArray(scannedSerials) && scannedSerials.length > 0
    ? scannedSerials
    : Array.isArray(selectedSerials) && selectedSerials.length > 0
      ? selectedSerials
      : null;

  if (serialRules.scanEveryFgSerial && !explicitSerials) {
    throw new Error('Setting "Require scanning every FG serial before dispatch" is ON: scan or select every serial before issuing GDN.');
  }

  const now = serverTimestamp();

  const result = await runTransaction(db, async (tx) => {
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

    const availableSerials = Array.isArray(fg.serialNumbers) ? [...fg.serialNumbers] : [];
    if (availableSerials.length < reqQty) {
      throw new Error(
        `Lot ${fg.lot} / Bin ${fg.bin} only has ${availableSerials.length} tracked serial(s) for ${reqQty} requested unit(s).`
      );
    }

    const dispatchedSerials = explicitSerials
      ? explicitSerials.map((s) => String(s).trim())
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

    const retestSnaps = await Promise.all(
      dispatchedSerials.map(async (ser) => ({
        ser,
        ref: doc(db, COLLECTIONS.FG_RETESTING, ser),
        snap: await tx.get(doc(db, COLLECTIONS.FG_RETESTING, ser)),
      }))
    );

    const gdnNumber = gdCounter.docNumber;
    const lineId = makeGdnLineId(gdnNumber, 1);

    gdCounter.commit(now);

    const moveRes = await applyStockMovementInTx(tx, {
      scope: 'fg',
      lotId: fgStockDocId,
      preReadSnap: fgSnap,
      direction: 'OUT',
      movementType: MOVEMENT_TYPES.DIRECT_OUTWARD,
      subType: 'DISPATCH',
      qty: reqQty,
      location: `Customer: ${dispatch.customerName}`,
      referenceDoc: gdnNumber,
      referenceLineId: lineId,
      serialNumbers: dispatchedSerials,
      performedBy: currentUser,
      timestamp: now,
      notes: `Dispatched to ${dispatch.customerName} (${dispatch.dispatchNumber})`,
    });

    const gdnLine = {
      lineId,
      itemCode: dispatch.itemCode,
      description: dispatch.description || fg.description || dispatch.itemCode,
      uom: dispatch.uom || 'SET',
      qty: reqQty,
      returnedQty: 0,
      cancelledQty: 0,
      lot: fg.lot,
      bin: fg.bin,
      fgStockId: fgStockDocId,
      serialNumbers: dispatchedSerials,
    };

    tx.set(gdCounter.docRef || doc(db, COLLECTIONS.GDN, gdnNumber), {
      gdnNumber,
      dispatchId,
      dispatchNumber: dispatch.dispatchNumber || dispatchId,
      customerName: dispatch.customerName,
      customerRef: dispatch.customerRef || '',
      itemCode: dispatch.itemCode,
      description: gdnLine.description,
      uom: gdnLine.uom,
      dispatchedQty: reqQty,
      lot: fg.lot,
      bin: fg.bin,
      fgStockId: fgStockDocId,
      serialNumbers: dispatchedSerials,
      lines: [gdnLine],
      vehicleNo: String(vehicleNo || '').trim().toUpperCase(),
      transporter: String(transporter || '').trim(),
      notes: String(notes || '').trim(),
      dispatchedBy: currentUser.email,
      status: 'Dispatched',
      createdAt: now,
      updatedAt: now,
    });

    for (const r of retestSnaps) {
      if (r.snap.exists()) {
        tx.update(r.ref, { status: 'OUT', lastGdnNumber: gdnNumber, updatedAt: now });
      } else {
        tx.set(r.ref, {
          serial: r.ser,
          itemCode: dispatch.itemCode,
          lot: fg.lot,
          bin: fg.bin,
          status: 'OUT',
          lastGdnNumber: gdnNumber,
          lastAgingDate: now,
          retestCount: 0,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    tx.update(dispatchRef, {
      status: 'Dispatched',
      dispatchedQty: reqQty,
      gdnNumber,
      dispatchedAt: now,
      updatedAt: now,
      updatedBy: currentUser.email,
    });

    return {
      gdnNumber,
      dispatchNumber: dispatch.dispatchNumber || dispatchId,
      customerName: dispatch.customerName,
      itemCode: dispatch.itemCode,
      dispatchedQty: reqQty,
      nextFgQty: moveRes.balanceAfter,
      dispatchedSerials,
    };
  });

  await logAuditEvent({
    action: 'GDN_DISPATCHED',
    module: 'dispatch',
    performedBy: currentUser,
    docRef: `gdn/${result.gdnNumber}`,
    previousStatus: 'Issued - awaiting GDN',
    newStatus: 'Dispatched',
    details: `Issued ${result.gdnNumber} for ${result.customerName}: ${result.dispatchedQty} × ${result.itemCode} (${result.dispatchedSerials.join(', ')}). Remaining lot stock: ${result.nextFgQty}.`,
  });

  return result;
}
