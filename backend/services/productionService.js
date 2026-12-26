import {
  collection,
  doc,
  getDocs,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  where,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { reserveNextDocNumber, sortDocsByNumberDesc } from './counterService';
import { calculateBomRequirements } from './bomService';
import { logAuditEvent } from './auditService';

export const WO_STATUSES = ['WIP', 'Hold', 'Completed', 'Cancelled'];

export async function listWorkOrders() {
  const q = query(collection(db, COLLECTIONS.PRODUCTION_ORDERS), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  return sortDocsByNumberDesc(rows, 'woNumber');
}

/**
 * Returns any unissued MR line items for a given Work Order.
 * Used before transitioning a WO to `Completed` (rule #5b).
 */
export async function getPendingMrLinesForWo(woNumber) {
  if (!woNumber) return [];
  const q = query(
    collection(db, COLLECTIONS.MR_ITEMS),
    where('woNumber', '==', woNumber)
  );
  const snap = await getDocs(q);
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .map((l) => ({
      ...l,
      pendingQty: Math.max(0, Number(l.requestedQty || 0) - Number(l.issuedQty || 0)),
    }))
    .filter((l) => l.pendingQty > 0);
}

export async function createWorkOrder(
  { bom, plannedQty, dueDate = '', notes = '' },
  currentUser
) {
  const qty = Number(plannedQty);
  if (!bom?.finishedProductCode) {
    throw new Error('Select a finished product with an active BOM.');
  }
  if (Number.isNaN(qty) || qty <= 0) {
    throw new Error('Production quantity must be greater than 0.');
  }

  const requiredMaterials = calculateBomRequirements(bom, qty);
  const now = serverTimestamp();

  const woNumber = await runTransaction(db, async (tx) => {
    const counter = await reserveNextDocNumber(tx, 'WO', COLLECTIONS.PRODUCTION_ORDERS);
    counter.commit(now);

    tx.set(counter.docRef || doc(db, COLLECTIONS.PRODUCTION_ORDERS, counter.docNumber), {
      woNumber: counter.docNumber,
      bomId: bom.id,
      finishedProductCode: bom.finishedProductCode,
      finishedProductName: bom.finishedProductName || bom.finishedProductCode,
      plannedQty: qty,
      completedQty: 0,
      fgInwardedQty: 0,
      requiredMaterials,
      dueDate: dueDate || null,
      notes: String(notes || '').trim(),
      status: 'WIP',
      createdBy: currentUser.email,
      createdAt: now,
      updatedAt: now,
    });

    return counter.docNumber;
  });

  await logAuditEvent({
    action: 'WO_CREATED',
    module: 'production',
    performedBy: currentUser,
    docRef: `productionOrders/${woNumber}`,
    newStatus: 'WIP',
    details: `Created ${woNumber} to build ${qty} × ${bom.finishedProductCode} (${bom.finishedProductName}).`,
  });

  return woNumber;
}

export async function updateWorkOrderStatus(
  wo,
  nextStatus,
  note,
  currentUser,
  overridePendingLines = null
) {
  if (!WO_STATUSES.includes(nextStatus)) {
    throw new Error(`Invalid status "${nextStatus}".`);
  }
  const woRef = doc(db, COLLECTIONS.PRODUCTION_ORDERS, wo.id);
  let previousStatus = wo.status;

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(woRef);
    if (!snap.exists()) throw new Error('Work order not found.');
    const live = snap.data();
    previousStatus = live.status;

    if (live.status === nextStatus) return;

    tx.update(woRef, {
      status: nextStatus,
      statusNote: String(note || '').trim(),
      updatedAt: serverTimestamp(),
      updatedBy: currentUser.email,
    });
  });

  const hasOverride = Array.isArray(overridePendingLines) && overridePendingLines.length > 0;
  const overrideDetail = hasOverride
    ? ` OVERRIDE with unissued MR lines: ${overridePendingLines
        .map((l) => `${l.mrNumber}/${l.itemCode}: ${l.pendingQty} ${l.uom} pending`)
        .join('; ')}.`
    : '';

  await logAuditEvent({
    action: hasOverride ? 'WO_COMPLETED_WITH_PENDING_MR' : 'WO_STATUS_UPDATED',
    module: 'production',
    performedBy: currentUser,
    docRef: `productionOrders/${wo.woNumber || wo.id}`,
    previousStatus,
    newStatus: nextStatus,
    details: `Updated ${wo.woNumber || wo.id} from ${previousStatus} to ${nextStatus}.${overrideDetail} ${note || ''}`.trim(),
  });
}
