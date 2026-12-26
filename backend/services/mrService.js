// =============================================================================
// Material Request (MR) & Atomic Material Issue Service
// =============================================================================
// CRITICAL BUSINESS RULES:
// - One open MR (`Pending` or `Partially Fulfilled`) per Work Order.
// - Rule #4: Material Issue decreases `rawStock`.
// - Rule #8: Stock can NEVER become negative.
// - Rule #9: Every issue writes an append-only `ISSUE` entry to `rawLog`.
// - Rule #11: Uses Firestore transactions to prevent double issuing & races.
// =============================================================================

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
import { applyStockMovementInTx, makeMrItemId } from './stockLedgerService';
import { MOVEMENT_TYPES } from './productionStatuses';
import { logAuditEvent } from './auditService';

export async function listMaterialRequests() {
  const q = query(collection(db, COLLECTIONS.MR), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  return sortDocsByNumberDesc(rows, 'mrNumber');
}

export async function listAllMrItems() {
  const snap = await getDocs(collection(db, COLLECTIONS.MR_ITEMS));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function listMrItemsByMr(mrNumber) {
  const q = query(
    collection(db, COLLECTIONS.MR_ITEMS),
    where('mrNumber', '==', mrNumber)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function findOpenMrsForWorkOrder(wo) {
  if (!wo?.woNumber && !wo?.id) return [];
  const snap = await getDocs(collection(db, COLLECTIONS.MR));
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter(
      (m) =>
        (m.status === 'Pending' || m.status === 'Partially Fulfilled') &&
        (m.woNumber === wo.woNumber || m.woId === wo.id)
    );
}

/**
 * Cancels an open Material Request and its pending lines (never deletes them;
 * keeps issued quantities untouched). Writes MATERIAL_REQUEST_CANCELLED audit.
 */
export async function cancelMaterialRequest(mr, reason, currentUser) {
  if (!mr?.id) throw new Error('Select a Material Request to cancel.');
  const mrRef = doc(db, COLLECTIONS.MR, mr.id);
  const itemDocs = await listMrItemsByMr(mr.mrNumber || mr.id);
  const now = serverTimestamp();

  let previousStatus = mr.status;
  await runTransaction(db, async (tx) => {
    const mrSnap = await tx.get(mrRef);
    if (!mrSnap.exists()) throw new Error('Material Request not found.');
    const liveMr = mrSnap.data();
    previousStatus = liveMr.status;

    const lineSnaps = await Promise.all(
      itemDocs.map((item) => tx.get(doc(db, COLLECTIONS.MR_ITEMS, item.id)))
    );

    tx.update(mrRef, {
      status: 'Cancelled',
      cancelReason: String(reason || '').trim() || 'Cancelled by user',
      cancelledBy: currentUser.email,
      cancelledAt: now,
      updatedAt: now,
      updatedBy: currentUser.email,
    });

    lineSnaps.forEach((snap) => {
      if (!snap.exists()) return;
      const line = snap.data();
      if (line.status !== 'Fulfilled' && line.status !== 'Cancelled') {
        tx.update(snap.ref, {
          status: 'Cancelled',
          updatedAt: now,
          updatedBy: currentUser.email,
        });
      }
    });
  });

  await logAuditEvent({
    action: 'MATERIAL_REQUEST_CANCELLED',
    module: 'mr',
    performedBy: currentUser,
    docRef: `mr/${mr.mrNumber || mr.id}`,
    previousStatus,
    newStatus: 'Cancelled',
    details: `Cancelled ${mr.mrNumber || mr.id} (WO: ${mr.woNumber}, issued qty kept: ${mr.totalIssuedQty || 0}). Reason: ${reason || 'Cancelled to raise replacement MR'}.`,
  });
}

export async function createMaterialRequest(
  { workOrder, lines, notes = '', replaceOpenMr = false },
  currentUser
) {
  if (!workOrder?.woNumber) throw new Error('Select an active Work Order.');
  const reqLines = (lines || []).filter((l) => Number(l.requestedQty || 0) > 0);
  if (reqLines.length === 0) {
    throw new Error('Enter a requested quantity greater than 0 for at least one item.');
  }

  for (const l of reqLines) {
    const qty = Number(l.requestedQty);
    if (Number.isNaN(qty) || qty <= 0) {
      throw new Error(`Invalid requested quantity for ${l.itemCode}.`);
    }
  }

  // Enforce Section 1.1: one open MR per Work Order
  const openMrs = await findOpenMrsForWorkOrder(workOrder);
  if (openMrs.length > 0 && !replaceOpenMr) {
    const existing = openMrs[0];
    const err = new Error(
      `${workOrder.woNumber} already has ${existing.mrNumber} (${existing.status}). Issue against that MR, or cancel it first.`
    );
    err.code = 'OPEN_MR_EXISTS';
    err.openMr = existing;
    throw err;
  }

  // Preload line items for any open MRs we are atomically replacing
  const oldMrLinesMap = new Map();
  if (openMrs.length > 0 && replaceOpenMr) {
    for (const oldMr of openMrs) {
      oldMrLinesMap.set(oldMr.id, await listMrItemsByMr(oldMr.mrNumber || oldMr.id));
    }
  }

  const now = serverTimestamp();

  const result = await runTransaction(db, async (tx) => {
    // 1. ALL reads first
    const counter = await reserveNextDocNumber(tx, 'MR', COLLECTIONS.MR);
    const oldReads = [];
    for (const oldMr of openMrs) {
      const oldMrRef = doc(db, COLLECTIONS.MR, oldMr.id);
      const oldMrSnap = await tx.get(oldMrRef);
      const linesToCancel = oldMrLinesMap.get(oldMr.id) || [];
      const lineSnaps = await Promise.all(
        linesToCancel.map((l) => tx.get(doc(db, COLLECTIONS.MR_ITEMS, l.id)))
      );
      oldReads.push({ oldMr, oldMrRef, oldMrSnap, lineSnaps });
    }

    // 2. ALL writes atomically
    const cancelledRefs = [];
    for (const entry of oldReads) {
      if (entry.oldMrSnap.exists()) {
        const live = entry.oldMrSnap.data();
        if (live.status === 'Pending' || live.status === 'Partially Fulfilled') {
          tx.update(entry.oldMrRef, {
            status: 'Cancelled',
            cancelReason: `Replaced by ${counter.docNumber}`,
            cancelledBy: currentUser.email,
            cancelledAt: now,
            updatedAt: now,
            updatedBy: currentUser.email,
          });
          entry.lineSnaps.forEach((snap) => {
            if (snap.exists()) {
              const l = snap.data();
              if (l.status !== 'Fulfilled' && l.status !== 'Cancelled') {
                tx.update(snap.ref, {
                  status: 'Cancelled',
                  updatedAt: now,
                  updatedBy: currentUser.email,
                });
              }
            }
          });
          cancelledRefs.push({ mrNumber: live.mrNumber || entry.oldMr.id, prevStatus: live.status });
        }
      }
    }

    counter.commit(now);

    const woRef = doc(db, COLLECTIONS.ORDERS, workOrder.id);
    const woSnap = await tx.get(woRef);

    const totalRequestedQty = reqLines.reduce((s, l) => s + Number(l.requestedQty), 0);

    tx.set(counter.docRef || doc(db, COLLECTIONS.MR, counter.docNumber), {
      mrNumber: counter.docNumber,
      woId: workOrder.id,
      woNumber: workOrder.woNumber,
      finishedProductCode: workOrder.finishedProductCode,
      finishedProductName: workOrder.finishedProductName || workOrder.finishedProductCode,
      department: 'Production',
      lineCount: reqLines.length,
      totalRequestedQty,
      totalIssuedQty: 0,
      notes: String(notes || '').trim(),
      status: 'Pending',
      requestedBy: currentUser.email,
      createdAt: now,
      updatedAt: now,
    });

    if (woSnap.exists()) {
      const curRawStatus = woSnap.data().rawStatus || 'Not Requested';
      if (curRawStatus === 'Not Requested') {
        tx.update(woRef, {
          rawStatus: 'Requested',
          updatedAt: now,
          updatedBy: currentUser.email,
        });
      }
    }

    reqLines.forEach((l, index) => {
      const qty = Number(l.requestedQty);
      const lineNumber = index + 1;
      const itemDocId = makeMrItemId(counter.docNumber, lineNumber);
      tx.set(doc(db, COLLECTIONS.MR_ITEMS, itemDocId), {
        lineNumber,
        mrNumber: counter.docNumber,
        woNumber: workOrder.woNumber,
        itemCode: l.itemCode,
        description: l.description || l.itemCode,
        uom: l.uom || 'NOS',
        requestedQty: qty,
        issuedQty: 0,
        status: 'Pending',
        createdAt: now,
        updatedAt: now,
      });
    });

    return { mrNumber: counter.docNumber, cancelledRefs };
  });

  for (const c of result.cancelledRefs) {
    await logAuditEvent({
      action: 'MATERIAL_REQUEST_CANCELLED',
      module: 'mr',
      performedBy: currentUser,
      docRef: `mr/${c.mrNumber}`,
      previousStatus: c.prevStatus,
      newStatus: 'Cancelled',
      details: `Cancelled ${c.mrNumber} before raising ${result.mrNumber} for ${workOrder.woNumber}.`,
    });
  }

  await logAuditEvent({
    action: 'MR_CREATED',
    module: 'mr',
    performedBy: currentUser,
    docRef: `mr/${result.mrNumber}`,
    newStatus: 'Pending',
    details: `Raised ${result.mrNumber} against ${workOrder.woNumber} (${reqLines.length} material line(s)).`,
  });

  return result.mrNumber;
}

/**
 * Atomic Material Issue against an MR line item:
 * Reduces `rawStock`, updates `mrItems` and `mr`, and appends an immutable
 * `ISSUE` entry in `rawLog` inside a single Firestore transaction.
 */
export async function issueMaterialAgainstMrLine(
  { mrId, mrItemId, stockDocId, issueQty, issuedToEmployee, remarks = '' },
  currentUser
) {
  const qty = Number(issueQty);
  const employee = String(issuedToEmployee || '').trim();

  if (!mrId || !mrItemId) throw new Error('Select a material request line item.');
  if (!stockDocId) throw new Error('Select a batch/bin stock record to issue from.');
  if (Number.isNaN(qty) || qty <= 0) throw new Error('Issue quantity must be greater than 0.');
  if (!employee) throw new Error('Receiving employee name is required.');

  const now = serverTimestamp();

  const result = await runTransaction(db, async (tx) => {
    // 1. ALL reads first (strict Firestore transaction ordering)
    const mrRef = doc(db, COLLECTIONS.MR, mrId);
    const lineRef = doc(db, COLLECTIONS.MR_ITEMS, mrItemId);
    const stockRef = doc(db, COLLECTIONS.RAW_STOCK, stockDocId);

    const [mrSnap, lineSnap, stockSnap] = await Promise.all([
      tx.get(mrRef),
      tx.get(lineRef),
      tx.get(stockRef),
    ]);

    if (!mrSnap.exists()) throw new Error('Material Request not found.');
    if (!lineSnap.exists()) throw new Error('Material Request line item not found.');
    if (!stockSnap.exists()) throw new Error('Selected raw stock batch/bin no longer exists.');

    const mr = mrSnap.data();
    const line = lineSnap.data();
    const stock = stockSnap.data();
    const woRef = mr.woId ? doc(db, COLLECTIONS.ORDERS, mr.woId) : null;
    const woSnap = woRef ? await tx.get(woRef) : null;

    if (mr.status === 'Cancelled' || mr.status === 'Rejected') {
      throw new Error(`${mr.mrNumber} is ${mr.status} and cannot be issued against.`);
    }
    if (stock.itemCode !== line.itemCode) {
      throw new Error(`Stock batch SKU (${stock.itemCode}) does not match requested SKU (${line.itemCode}).`);
    }

    const remainingReq = Number(line.requestedQty || 0) - Number(line.issuedQty || 0);
    if (remainingReq <= 0) {
      throw new Error(`${line.itemCode} on ${mr.mrNumber} is already completely fulfilled.`);
    }
    if (qty > remainingReq) {
      throw new Error(
        `Cannot issue ${qty} ${line.uom}; only ${remainingReq} ${line.uom} pending on ${mr.mrNumber}.`
      );
    }

    const available = Number(stock.qty || 0);
    if (qty > available) {
      throw new Error(
        `Insufficient stock in batch ${stock.batch} / bin ${stock.bin}: available ${available}, tried to issue ${qty}.`
      );
    }

    const nextStockQty = available - qty;
    const nextLineIssued = Number(line.issuedQty || 0) + qty;
    const nextLineStatus = nextLineIssued >= Number(line.requestedQty || 0) ? 'Fulfilled' : 'Partially Fulfilled';

    const prevMrIssued = Number(mr.totalIssuedQty || 0);
    const mrTotalReq = Number(mr.totalRequestedQty || 0);
    const nextMrIssued = prevMrIssued + qty;
    const nextMrStatus =
      mrTotalReq > 0 && nextMrIssued >= mrTotalReq ? 'Fulfilled' : 'Partially Fulfilled';
    const nextWoRawStatus =
      nextMrStatus === 'Fulfilled' ? 'Fully Issued' : 'Partial Issue';

    // 2. ALL writes atomically via unified transactional movement engine
    await applyStockMovementInTx(tx, {
      scope: 'raw',
      lotId: stockDocId,
      preReadSnap: stockSnap,
      direction: 'OUT',
      movementType: MOVEMENT_TYPES.MR_ISSUE,
      subType: 'ISSUE',
      qty,
      location: 'Production Shop Floor',
      referenceDoc: mr.mrNumber || mrId,
      referenceLineId: mrItemId,
      woNumber: mr.woNumber || '',
      grnNumber: stock.grnNumber || stock.sourceGrn || '',
      performedBy: currentUser,
      timestamp: now,
      notes: String(remarks || '').trim() || `Issued against ${mr.mrNumber} (${mr.woNumber}) to ${employee}`,
    });

    tx.update(lineRef, {
      issuedQty: nextLineIssued,
      status: nextLineStatus,
      updatedAt: now,
      updatedBy: currentUser.email,
    });

    tx.update(mrRef, {
      totalIssuedQty: nextMrIssued,
      status: nextMrStatus,
      updatedAt: now,
      updatedBy: currentUser.email,
    });

    if (woRef && woSnap?.exists()) {
      tx.update(woRef, {
        rawStatus: nextWoRawStatus,
        updatedAt: now,
        updatedBy: currentUser.email,
      });
    }

    return {
      mrNumber: mr.mrNumber || mrId,
      woNumber: mr.woNumber || '',
      itemCode: line.itemCode,
      uom: line.uom || 'NOS',
      qty,
      batch: stock.batch || '',
      bin: stock.bin,
      nextStockQty,
      prevMrStatus: mr.status,
      nextMrStatus,
    };
  });

  await logAuditEvent({
    action: 'MATERIAL_ISSUED',
    module: 'material-issue',
    performedBy: currentUser,
    docRef: `mr/${result.mrNumber}`,
    previousStatus: result.prevMrStatus,
    newStatus: result.nextMrStatus,
    details: `Issued ${result.qty} ${result.uom} of ${result.itemCode} (Batch ${result.batch}, Bin ${result.bin}) to ${employee}. Stock remaining: ${result.nextStockQty}.`,
  });

  return result;
}
