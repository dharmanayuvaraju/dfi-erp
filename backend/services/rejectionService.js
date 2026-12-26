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
import { makeStockDocId } from './inventoryService';
import { logAuditEvent } from './auditService';

export async function listRejections() {
  const q = query(collection(db, COLLECTIONS.REJECTIONS), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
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
    const counter = await reserveNextDocNumber(tx, 'REJ', COLLECTIONS.REJECTIONS);
    counter.commit(now);
    tx.set(counter.docRef || doc(db, COLLECTIONS.REJECTIONS, counter.docNumber), {
      rejectionNumber: counter.docNumber,
      sourceType,
      referenceDoc: String(referenceDoc || '').trim(),
      itemCode: item.code,
      description: item.description || item.code,
      uom: item.uom || 'NOS',
      qty: numQty,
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
    const counter = await reserveNextDocNumber(tx, 'RET', COLLECTIONS.REJECTIONS);
    counter.commit(now);
    tx.set(counter.docRef || doc(db, COLLECTIONS.REJECTIONS, counter.docNumber), {
      rejectionNumber: counter.docNumber,
      sourceType: 'Material Return',
      woNumber: String(woNumber || '').trim(),
      itemCode: item.code,
      description: item.description || item.code,
      uom: item.uom || 'NOS',
      qty: numQty,
      batch: cleanBatch,
      bin: cleanBin,
      reason: cleanReason,
      status: 'Pending Approval',
      stockImpacted: false,
      reportedBy: currentUser.email,
      createdAt: now,
      updatedAt: now,
    });
    return counter.docNumber;
  });

  await logAuditEvent({
    action: 'RETURN_REQUESTED',
    module: 'rejections',
    performedBy: currentUser,
    docRef: `rejections/${retNumber}`,
    newStatus: 'Pending Approval',
    details: `Requested return of ${numQty} ${item.uom} of ${item.code} (Batch ${cleanBatch}, Bin ${cleanBin}). Awaiting approval.`,
  });

  return retNumber;
}

/**
 * Approve a material return request inside a Firestore transaction:
 * increases `rawStock` and writes an immutable `RETURN` ledger entry in `rawLog`.
 */
export async function approveMaterialReturn(ret, currentUser) {
  const now = serverTimestamp();
  const retRef = doc(db, COLLECTIONS.REJECTIONS, ret.id);

  await runTransaction(db, async (tx) => {
    const retSnap = await tx.get(retRef);
    if (!retSnap.exists()) throw new Error('Return request not found.');
    const live = retSnap.data();

    if (live.sourceType !== 'Material Return') {
      throw new Error('Only Material Return records can be approved into raw stock.');
    }
    if (live.status !== 'Pending Approval') {
      throw new Error(`Return request is already "${live.status}".`);
    }

    const stockId = makeStockDocId(live.itemCode, live.batch, live.bin);
    const stockRef = doc(db, COLLECTIONS.RAW_STOCK, stockId);
    const stockSnap = await tx.get(stockRef);

    const qtyBefore = stockSnap.exists() ? Number(stockSnap.data().qty || 0) : 0;
    const qtyAfter = qtyBefore + Number(live.qty || 0);

    if (stockSnap.exists()) {
      tx.update(stockRef, {
        qty: qtyAfter,
        updatedAt: now,
        updatedBy: currentUser.email,
      });
    } else {
      tx.set(stockRef, {
        itemCode: live.itemCode,
        description: live.description,
        batch: live.batch,
        bin: live.bin,
        qty: qtyAfter,
        uom: live.uom || 'NOS',
        createdAt: now,
        updatedAt: now,
        createdBy: currentUser.email,
      });
    }

    tx.set(doc(collection(db, COLLECTIONS.RAW_LOG)), {
      itemCode: live.itemCode,
      description: live.description,
      batch: live.batch,
      bin: live.bin,
      uom: live.uom || 'NOS',
      type: 'RETURN',
      qtyChange: Number(live.qty || 0),
      balanceBefore: qtyBefore,
      balanceAfter: qtyAfter,
      referenceDoc: live.rejectionNumber || ret.id,
      reason: `Approved unused material return: ${live.reason}`,
      performedBy: currentUser.email,
      timestamp: now,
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
    module: 'rejections',
    performedBy: currentUser,
    docRef: `rejections/${ret.rejectionNumber || ret.id}`,
    previousStatus: 'Pending Approval',
    newStatus: 'Approved',
    details: `Approved return of ${ret.qty} ${ret.uom} of ${ret.itemCode} into bin ${ret.bin}. rawLog updated.`,
  });
}

export async function rejectMaterialReturn(ret, reason, currentUser) {
  await updateDoc(doc(db, COLLECTIONS.REJECTIONS, ret.id), {
    status: 'Rejected',
    stockImpacted: false,
    approvalNote: String(reason || '').trim() || 'Return request declined',
    approvedBy: currentUser.email,
    updatedAt: serverTimestamp(),
  });

  await logAuditEvent({
    action: 'RETURN_REJECTED',
    module: 'rejections',
    performedBy: currentUser,
    docRef: `rejections/${ret.rejectionNumber || ret.id}`,
    previousStatus: 'Pending Approval',
    newStatus: 'Rejected',
    details: `Declined return request ${ret.rejectionNumber || ret.id}. Stock unchanged.`,
  });
}
