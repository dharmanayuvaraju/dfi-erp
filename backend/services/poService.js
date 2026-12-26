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
import { normalizePoStatus } from './productionStatuses';
import { logAuditEvent } from './auditService';

/**
 * Normalizes a PO document so legacy single-item Phase 1 seeded POs and new
 * multi-item POs both expose the same `items` array & totals shape.
 */
export function normalizePoRecord(po) {
  const items = Array.isArray(po.items) && po.items.length > 0
    ? po.items.map((line) => ({
        itemCode: line.itemCode,
        description: line.description || line.itemCode,
        uom: line.uom || 'NOS',
        orderedQty: Number(line.orderedQty || 0),
        receivedQty: Number(line.receivedQty || 0),
        rate: Number(line.rate || 0),
        amount: Number(line.amount ?? Number(line.orderedQty || 0) * Number(line.rate || 0)),
      }))
    : po.itemCode
    ? [
        {
          itemCode: po.itemCode,
          description: po.itemDescription || po.itemCode,
          uom: po.uom || 'NOS',
          orderedQty: Number(po.orderedQty || 0),
          receivedQty: Number(po.receivedQty || 0),
          rate: Number(po.rate || 0),
          amount: Number(po.totalAmount ?? Number(po.orderedQty || 0) * Number(po.rate || 0)),
        },
      ]
    : [];

  const totalOrderedQty = items.reduce((s, l) => s + l.orderedQty, 0);
  const totalReceivedQty = items.reduce((s, l) => s + l.receivedQty, 0);
  const totalPendingQty = Math.max(0, totalOrderedQty - totalReceivedQty);
  const totalAmount = items.reduce((s, l) => s + l.amount, 0);
  const normalizedStatus = normalizePoStatus(po.status);
  const expMs = po.expectedDate ? new Date(po.expectedDate).getTime() : NaN;
  const isClosed = ['Received', 'Short-closed', 'Cancelled'].includes(normalizedStatus);
  const overdue = Boolean(
    po.overdue || (!isClosed && !Number.isNaN(expMs) && expMs < Date.now() - 86400000)
  );

  return {
    ...po,
    status: normalizedStatus,
    overdue,
    items,
    totalOrderedQty,
    totalReceivedQty,
    totalPendingQty,
    totalAmount,
  };
}

export async function listPurchaseOrders() {
  const q = query(collection(db, COLLECTIONS.PURCHASE_ORDERS), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => normalizePoRecord({ id: d.id, ...d.data() }));
  return sortDocsByNumberDesc(rows, 'poNumber');
}

export async function createPurchaseOrder({ supplier, lines, expectedDate = '', notes = '' }, currentUser) {
  if (!supplier?.code) throw new Error('Please select an active supplier.');
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error('Add at least one item line to the purchase order.');
  }

  const seenCodes = new Set();
  const normalizedLines = lines.map((line) => {
    const orderedQty = Number(line.orderedQty);
    const rate = Number(line.rate);
    if (!line.itemCode) throw new Error('Each PO line must have an item selected.');
    if (seenCodes.has(line.itemCode)) {
      throw new Error(`Item "${line.itemCode}" is duplicated in the PO. Combine quantities into one line.`);
    }
    seenCodes.add(line.itemCode);
    if (Number.isNaN(orderedQty) || orderedQty <= 0) {
      throw new Error(`Quantity for ${line.itemCode} must be greater than 0.`);
    }
    if (Number.isNaN(rate) || rate < 0) {
      throw new Error(`Purchase rate for ${line.itemCode} cannot be negative.`);
    }
    return {
      itemCode: line.itemCode,
      description: line.description || line.itemCode,
      uom: line.uom || 'NOS',
      orderedQty,
      receivedQty: 0,
      rate,
      amount: Number((orderedQty * rate).toFixed(2)),
    };
  });

  const totalOrderedQty = normalizedLines.reduce((s, l) => s + l.orderedQty, 0);
  const totalAmount = Number(normalizedLines.reduce((s, l) => s + l.amount, 0).toFixed(2));
  const now = serverTimestamp();

  const poNumber = await runTransaction(db, async (tx) => {
    const counter = await reserveNextDocNumber(tx, 'PO', COLLECTIONS.PURCHASE_ORDERS);
    const poRef = counter.docRef || doc(db, COLLECTIONS.PURCHASE_ORDERS, counter.docNumber);

    counter.commit(now);
    tx.set(poRef, {
      poNumber: counter.docNumber,
      supplierCode: supplier.code,
      supplierName: supplier.name,
      items: normalizedLines,
      // Mirror summary fields for easy reading in Firestore Console
      totalOrderedQty,
      totalReceivedQty: 0,
      totalAmount,
      expectedDate: expectedDate || null,
      notes: String(notes || '').trim(),
      status: 'Open',
      overdue: false,
      createdBy: currentUser.email,
      createdAt: now,
      updatedAt: now,
    });

    return counter.docNumber;
  });

  await logAuditEvent({
    action: 'PO_CREATED',
    module: 'procurement',
    performedBy: currentUser,
    docRef: `purchaseOrders/${poNumber}`,
    newStatus: 'Open',
    details: `Created ${poNumber} for ${supplier.name} (${normalizedLines.length} item(s), total qty ${totalOrderedQty}).`,
  });

  return poNumber;
}

export async function cancelPurchaseOrder(po, reason, currentUser) {
  const poRef = doc(db, COLLECTIONS.PURCHASE_ORDERS, po.id);
  const now = serverTimestamp();
  let previousStatus = po.status;

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(poRef);
    if (!snap.exists()) throw new Error('Purchase order not found.');
    const live = normalizePoRecord({ id: snap.id, ...snap.data() });
    previousStatus = live.status;

    if (live.totalReceivedQty > 0) {
      throw new Error('Cannot cancel a PO that already has GRN receipts.');
    }
    if (['Cancelled', 'Received', 'Short-closed'].includes(live.status)) {
      throw new Error(`PO is already ${live.status}.`);
    }
    tx.update(poRef, {
      status: 'Cancelled',
      cancelReason: String(reason || '').trim() || 'Cancelled by user',
      updatedAt: now,
      updatedBy: currentUser.email,
    });
  });

  await logAuditEvent({
    action: 'PO_CANCELLED',
    module: 'procurement',
    performedBy: currentUser,
    docRef: `purchaseOrders/${po.poNumber || po.id}`,
    previousStatus,
    newStatus: 'Cancelled',
    details: `Cancelled ${po.poNumber || po.id}. Reason: ${reason || 'Cancelled by user'}`,
  });
}
