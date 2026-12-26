// =============================================================================
// Rejections & Unused Material Returns Service
// =============================================================================
// Business Rules:
// - Every rejection requires a reason.
// - Unused issued material returns follow an approval process (Rule #7):
//   submitting a return creates `Pending Approval` with NO stock impact.
//   Only approving it atomically increases `rawStock` and writes `rawLog`.
// =============================================================================

import {
  collection,
  doc,
  getDocs,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { reserveNextDocNumber, sortDocsByNumberDesc } from './counterService';
import { applyStockMovementInTx, makeRawLotId } from './stockLedgerService';
import { MOVEMENT_TYPES } from './productionStatuses';
import { logAuditEvent } from './auditService';

export async function listRejections() {
  const q = query(collection(db, COLLECTIONS.REJECTED), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => ({
    id: d.id,
    ...d.data(),
    activeBalance: Number(d.data().activeBalance ?? d.data().qty ?? 0),
    outwardSegments: Array.isArray(d.data().outwardSegments) ? d.data().outwardSegments : [],
  }));
  return sortDocsByNumberDesc(rows, (r) => r.returnNumber || r.rejectionNumber || r.id);
}

export async function createManualRejection(
  { item, qty, reason, sourceType = 'Manual / Shop Floor', referenceDoc = '' },
  currentUser
) {
  const numQty = Number(qty);
  const cleanReason = String(reason || '').trim();
  if (!item?.code) throw new Error('Select an item.');
  if (Number.isNaN(numQty) || numQty <= 0) throw new Error('Quantity must be greater than 0.');
  if (!cleanReason) throw new Error('Rejection reason is required.');

  const now = serverTimestamp();

  const rejNumber = await runTransaction(db, async (tx) => {
    const counter = await reserveNextDocNumber(tx, 'REJ', COLLECTIONS.REJECTED);
    counter.commit(now);
    tx.set(counter.docRef || doc(db, COLLECTIONS.REJECTED, counter.docNumber), {
      rejectionNumber: counter.docNumber,
      type: 'MANUAL_REJECTION',
      sourceType,
      referenceDoc: String(referenceDoc || '').trim(),
      reference: String(referenceDoc || '').trim(),
      location: sourceType,
      itemCode: item.code,
      description: item.description || item.code,
      uom: item.uom || 'NOS',
      qty: numQty,
      activeBalance: numQty,
      outwardSegments: [],
      reason: cleanReason,
      status: 'Open',
      reportedBy: currentUser.email,
      createdAt: now,
      updatedAt: now,
    });
    return counter.docNumber;
  });

  await logAuditEvent({
    action: 'REJECTION_CREATED',
    module: 'rejections',
    performedBy: currentUser,
    docRef: `rejections/${rejNumber}`,
    newStatus: 'Open',
    details: `Logged rejection ${rejNumber}: ${numQty} ${item.uom} of ${item.code}. Reason: ${cleanReason}`,
  });

  return rejNumber;
}

export async function updateRejectionDisposition(rej, nextStatus, note, currentUser) {
  await updateDoc(doc(db, COLLECTIONS.REJECTIONS, rej.id), {
    status: nextStatus,
    dispositionNote: String(note || '').trim(),
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.email,
  });

  await logAuditEvent({
    action: 'REJECTION_UPDATED',
    module: 'rejections',
    performedBy: currentUser,
    docRef: `rejections/${rej.rejectionNumber || rej.id}`,
    previousStatus: rej.status,
    newStatus: nextStatus,
    details: `Updated disposition to ${nextStatus}. ${note || ''}`.trim(),
  });
}

/**
 * Submit a request to return unused issued material back to raw stock.
 * Starts as `Pending Approval` — does NOT touch `rawStock` yet (Rule #7).
 */
export async function createReturnRequest(
  { item, qty, batch, bin, reason, woNumber = '' },
  currentUser
) {
  const numQty = Number(qty);
  const cleanBatch = String(batch || '').trim().toUpperCase();
  const cleanBin = String(bin || '').trim().toUpperCase();
  const cleanReason = String(reason || '').trim();

  if (!item?.code) throw new Error('Select an item.');
  if (Number.isNaN(numQty) || numQty <= 0) throw new Error('Return quantity must be greater than 0.');
  if (!cleanBatch) throw new Error('Batch number is required.');
  if (!cleanBin) throw new Error('Target storage bin is required.');
  if (!cleanReason) throw new Error('Reason for returning material is required.');

  const now = serverTimestamp();

  const retNumber = await runTransaction(db, async (tx) => {
    const counter = await reserveNextDocNumber(tx, 'RET', COLLECTIONS.ORDER_RETURNS);
    counter.commit(now);
    tx.set(counter.docRef || doc(db, COLLECTIONS.ORDER_RETURNS, counter.docNumber), {
      returnNumber: counter.docNumber,
      kind: 'Excess',
      sourceType: 'Material Return',
      woNumber: String(woNumber || '').trim(),
      itemCode: item.code,
      description: item.description || item.code,
      uom: item.uom || 'NOS',
      qty: numQty,
      batch: cleanBatch,
      bin: cleanBin,
      reason: cleanReason,
      status: 'Pending',
      stockImpacted: false,
      reportedBy: currentUser.email,
      createdAt: now,
      updatedAt: now,
    });
    return counter.docNumber;
  });

  await logAuditEvent({
    action: 'RETURN_REQUESTED',
    module: 'orderReturns',
    performedBy: currentUser,
    docRef: `orderReturns/${retNumber}`,
    newStatus: 'Pending',
    details: `Requested Excess MR return ${retNumber} of ${numQty} ${item.uom} of ${item.code}. No stock moved yet.`,
  });

  return retNumber;
}

/**
 * Approve a material return request inside a Firestore transaction:
 * increases `rawStock` and writes an immutable `EXCESS_RETURN` ledger entry in `rawLog`.
 */
export async function approveMaterialReturn(ret, currentUser) {
  const now = serverTimestamp();
  const targetCol = ret.returnNumber ? COLLECTIONS.ORDER_RETURNS : COLLECTIONS.REJECTED;
  const retRef = doc(db, targetCol, ret.id);

  await runTransaction(db, async (tx) => {
    const retSnap = await tx.get(retRef);
    if (!retSnap.exists()) throw new Error('Return request not found.');
    const live = retSnap.data();

    if (live.status !== 'Pending' && live.status !== 'Pending Approval') {
      throw new Error(`Return request is already "${live.status}".`);
    }

    const stockId =
      live.lotId ||
      makeRawLotId(live.itemCode, live.grnNumber || live.batch || 'OB-NA', live.bin || 'R-01');
    const stockRef = doc(db, COLLECTIONS.RAW_STOCK, stockId);
    const stockSnap = await tx.get(stockRef);

    await applyStockMovementInTx(tx, {
      scope: 'raw',
      lotId: stockId,
      preReadSnap: stockSnap,
      lotInitData: {
        itemCode: live.itemCode,
        description: live.description,
        uom: live.uom || 'NOS',
        batch: live.batch || '',
        bin: live.bin || 'R-01',
      },
      direction: 'IN',
      movementType: MOVEMENT_TYPES.EXCESS_RETURN,
      subType: 'RETURN',
      qty: Number(live.qty || 0),
      location: live.bin || 'Stores Return',
      referenceDoc: live.returnNumber || live.rejectionNumber || ret.id,
      grnNumber: live.grnNumber || null,
      performedBy: currentUser,
      timestamp: now,
      notes: `Approved unused material return: ${live.reason}`,
    });

    tx.update(retRef, {
      status: 'Approved',
      stockImpacted: true,
      approvedBy: currentUser.email,
      approvedAt: now,
      updatedAt: now,
    });
  });

  await logAuditEvent({
    action: 'RETURN_APPROVED',
    module: targetCol,
    performedBy: currentUser,
    docRef: `${targetCol}/${ret.returnNumber || ret.rejectionNumber || ret.id}`,
    previousStatus: ret.status,
    newStatus: 'Approved',
    details: `Approved return of ${ret.qty} ${ret.uom} of ${ret.itemCode} into bin ${ret.bin}. rawLog updated.`,
  });
}

export async function rejectMaterialReturn(ret, reason, currentUser) {
  const targetCol = ret.returnNumber ? COLLECTIONS.ORDER_RETURNS : COLLECTIONS.REJECTED;
  await updateDoc(doc(db, targetCol, ret.id), {
    status: 'Rejected',
    stockImpacted: false,
    approvalNote: String(reason || '').trim() || 'Return request declined',
    approvedBy: currentUser.email,
    updatedAt: serverTimestamp(),
  });

  await logAuditEvent({
    action: 'RETURN_REJECTED',
    module: targetCol,
    performedBy: currentUser,
    docRef: `${targetCol}/${ret.returnNumber || ret.rejectionNumber || ret.id}`,
    previousStatus: ret.status,
    newStatus: 'Rejected',
    details: `Declined return request ${ret.returnNumber || ret.rejectionNumber || ret.id}. Stock unchanged.`,
  });
}
