// =============================================================================
// GRN (Goods Receipt Note) Service
// =============================================================================
// CRITICAL BUSINESS RULE #1:
// Creating a GRN records received material against a PO and waits for IQC.
// It MUST NEVER increase `rawStock` or write to `rawLog`.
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
import { normalizePoRecord } from './poService';
import { logAuditEvent } from './auditService';

export function normalizeGrnRecord(grn) {
  const items = Array.isArray(grn.items) && grn.items.length > 0
    ? grn.items.map((l) => ({
        itemCode: l.itemCode,
        description: l.description || l.itemCode,
        uom: l.uom || 'NOS',
        orderedQty: Number(l.orderedQty || 0),
        receivedQty: Number(l.receivedQty || 0),
      }))
    : grn.itemCode
    ? [
        {
          itemCode: grn.itemCode,
          description: grn.itemDescription || grn.itemCode,
          uom: grn.uom || 'NOS',
          orderedQty: Number(grn.orderedQty || grn.receivedQty || 0),
          receivedQty: Number(grn.receivedQty || 0),
        },
      ]
    : [];

  const totalReceivedQty = items.reduce((s, l) => s + l.receivedQty, 0);
  return { ...grn, items, totalReceivedQty };
}

export async function listGrns() {
  const q = query(collection(db, COLLECTIONS.GRN), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => normalizeGrnRecord({ id: d.id, ...d.data() }));
  return sortDocsByNumberDesc(rows, 'grnNumber');
}

export async function createGrn(
  { poId, invoiceNumber, invoiceDate = '', receivedLines, notes = '' },
  currentUser
) {
  const invNo = String(invoiceNumber || '').trim();
  if (!poId) throw new Error('Select an open Purchase Order.');
  if (!invNo) throw new Error('Supplier invoice number is required.');

  const qtyByItem = {};
  let anyReceived = false;
  for (const line of receivedLines || []) {
    const qty = Number(line.receiveNow || 0);
    if (Number.isNaN(qty) || qty < 0) {
      throw new Error(`Invalid received quantity for ${line.itemCode}.`);
    }
    if (qty > 0) {
      qtyByItem[line.itemCode] = qty;
      anyReceived = true;
    }
  }
  if (!anyReceived) {
    throw new Error('Enter a received quantity greater than 0 for at least one item.');
  }

  const now = serverTimestamp();

  const result = await runTransaction(db, async (tx) => {
    // 1. All reads FIRST (Firestore transaction requirement)
    const counter = await reserveNextDocNumber(tx, 'GR', COLLECTIONS.GRN);
    const poRef = doc(db, COLLECTIONS.PURCHASE_ORDERS, poId);
    const poSnap = await tx.get(poRef);

    if (!poSnap.exists()) {
      throw new Error('Selected Purchase Order no longer exists.');
    }

    const po = normalizePoRecord({ id: poSnap.id, ...poSnap.data() });
    if (po.status === 'Cancelled' || po.status === 'Completed') {
      throw new Error(`Cannot receive against ${po.poNumber} because status is "${po.status}".`);
    }

    const grnItems = [];
    const updatedPoItems = po.items.map((line) => {
      const receiveQty = Number(qtyByItem[line.itemCode] || 0);
      const pendingQty = Math.max(0, line.orderedQty - line.receivedQty);

      if (receiveQty > pendingQty) {
        throw new Error(
          `Cannot receive ${receiveQty} ${line.uom} of ${line.itemCode}; only ${pendingQty} pending on ${po.poNumber}.`
        );
      }

      if (receiveQty > 0) {
        grnItems.push({
          itemCode: line.itemCode,
          description: line.description,
          uom: line.uom,
          orderedQty: line.orderedQty,
          receivedQty: receiveQty,
          acceptedQty: 0,
          rejectedQty: 0,
          iqcStatus: 'Pending IQC',
        });
      }

      return {
        ...line,
        receivedQty: line.receivedQty + receiveQty,
      };
    });

    if (grnItems.length === 0) {
      throw new Error('No matching open PO line items found to receive.');
    }

    const totalReceivedOnPo = updatedPoItems.reduce((s, l) => s + l.receivedQty, 0);
    const totalOrderedOnPo = updatedPoItems.reduce((s, l) => s + l.orderedQty, 0);
    const nextPoStatus = totalReceivedOnPo >= totalOrderedOnPo ? 'Completed' : 'Partially Received';
    const totalReceivedThisGrn = grnItems.reduce((s, l) => s + l.receivedQty, 0);

    // 2. Writes (Note: rawStock and rawLog are intentionally NOT touched!)
    counter.commit(now);

    const grnRef = doc(db, COLLECTIONS.GRN, counter.docNumber);
    tx.set(grnRef, {
      grnNumber: counter.docNumber,
      poNumber: po.poNumber || po.id,
      poId: po.id,
      supplierCode: po.supplierCode,
      supplierName: po.supplierName,
      invoiceNumber: invNo,
      invoiceDate: invoiceDate || null,
      items: grnItems,
      totalReceivedQty: totalReceivedThisGrn,
      notes: String(notes || '').trim(),
      iqcStatus: 'Pending IQC',
      status: 'Pending IQC',
      stockImpacted: false, // Rule #1: GRN never adds raw material stock
      receivedBy: currentUser.email,
      createdAt: now,
      updatedAt: now,
    });

    tx.update(poRef, {
      items: updatedPoItems,
      totalReceivedQty: totalReceivedOnPo,
      status: nextPoStatus,
      updatedAt: now,
      updatedBy: currentUser.email,
    });

    return {
      grnNumber: counter.docNumber,
      poNumber: po.poNumber || po.id,
      prevPoStatus: po.status,
      nextPoStatus,
      totalReceivedThisGrn,
      supplierName: po.supplierName,
      itemCount: grnItems.length,
    };
  });

  await logAuditEvent({
    action: 'GRN_CREATED',
    module: 'grn',
    performedBy: currentUser,
    docRef: `grn/${result.grnNumber}`,
    newStatus: 'Pending IQC',
    details: `Received ${result.totalReceivedThisGrn} total units (${result.itemCount} SKU(s)) against ${result.poNumber} (Invoice ${invNo}). Stock NOT increased (waiting for IQC).`,
  });

  await logAuditEvent({
    action: 'PO_RECEIPT_UPDATED',
    module: 'procurement',
    performedBy: currentUser,
    docRef: `purchaseOrders/${result.poNumber}`,
    previousStatus: result.prevPoStatus,
    newStatus: result.nextPoStatus,
    details: `Updated PO receipt status after ${result.grnNumber}.`,
  });

  return result;
}
