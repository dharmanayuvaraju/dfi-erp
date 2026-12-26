// =============================================================================
// Round 3 Returns, Rejections Register, GDN Returns/Recalls & Returnables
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
import { reserveNextDocNumber } from './counterService';
import {
  applyStockMovementInTx,
  makeFgLotId,
  makeRawLotId,
} from './stockLedgerService';
import {
  GDN_RETURN_TYPES,
  LOAN_STATUSES,
  MOVEMENT_TYPES,
  ORDER_RETURN_KINDS,
} from './productionStatuses';
import { logAuditEvent } from './auditService';

export async function listRejectedRegister() {
  const q = query(collection(db, COLLECTIONS.REJECTED), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({
    id: d.id,
    ...d.data(),
    activeBalance: Number(d.data().activeBalance ?? d.data().qty ?? 0),
    outwardSegments: Array.isArray(d.data().outwardSegments) ? d.data().outwardSegments : [],
  }));
}

/**
 * Outward quantity from a Rejected register row in segments (never deletes row).
 */
export async function outwardFromRejected(
  { rejId, qty, recipient, disposition = 'Returned to Vendor', notes = '' },
  currentUser
) {
  const moveQty = Number(qty);
  if (Number.isNaN(moveQty) || moveQty <= 0) {
    throw new Error('Outward quantity must be greater than 0.');
  }
  const who = String(recipient || '').trim();
  if (!who) {
    throw new Error('Recipient / taken-by party is required for rejected outward.');
  }

  const ref = doc(db, COLLECTIONS.REJECTED, rejId);
  const nowIso = new Date().toISOString();

  const res = await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error(`Rejected record ${rejId} not found.`);
    const d = snap.data();
    const activeBal = Number(d.activeBalance ?? d.qty ?? 0);
    if (moveQty > activeBal) {
      throw new Error(`Cannot outward ${moveQty}; activeBalance is only ${activeBal}.`);
    }
    const nextBalance = Number((activeBal - moveQty).toFixed(4));
    const segments = [
      ...(Array.isArray(d.outwardSegments) ? d.outwardSegments : []),
      {
        qty: moveQty,
        recipient: who,
        disposition,
        notes: String(notes || '').trim(),
        at: nowIso,
        by: currentUser.email,
      },
    ];
    const nextStatus =
      nextBalance === 0
        ? disposition === 'Disposed'
          ? 'Disposed'
          : 'Returned to Vendor'
        : 'Partially Dispatched';

    tx.update(ref, {
      activeBalance: nextBalance,
      outwardSegments: segments,
      status: nextStatus,
      updatedAt: serverTimestamp(),
      updatedBy: currentUser.email,
    });

    return { nextBalance, nextStatus, docNumber: d.rejectionNumber || rejId };
  });

  await logAuditEvent({
    action: 'REJECTED_OUTWARD_SEGMENT',
    module: 'rejected',
    performedBy: currentUser,
    docRef: `rejected/${rejId}`,
    newStatus: res.nextStatus,
    details: `Outward ${moveQty} from ${rejId} to ${who} (${disposition}). Remaining balance: ${res.nextBalance}.`,
  });

  return res;
}

/**
 * Reject from Stock (Round 3 Item 2):
 * Writes OUT ledger row with location='Rejection' AND a rejected register row
 * whose activeBalance equals that quantity, in ONE Firestore transaction.
 */
export async function rejectFromStock(
  { scope = 'raw', lotId, qty, reason, serialNumbers = [] },
  currentUser
) {
  const moveQty = Number(qty);
  if (Number.isNaN(moveQty) || moveQty <= 0) {
    throw new Error('Reject quantity must be greater than 0.');
  }
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    throw new Error('Rejection reason is mandatory.');
  }

  const stockCol = scope === 'fg' ? COLLECTIONS.FG_STOCK : COLLECTIONS.RAW_STOCK;
  const lotRef = doc(db, stockCol, lotId);

  const res = await runTransaction(db, async (tx) => {
    const lotSnap = await tx.get(lotRef);
    if (!lotSnap.exists()) throw new Error(`Lot ${lotId} not found.`);
    const lotData = lotSnap.data();

    const reservation = await reserveNextDocNumber(tx, 'REJ', COLLECTIONS.REJECTED);
    const now = serverTimestamp();

    const cleanSerials =
      scope === 'fg'
        ? (Array.isArray(serialNumbers) && serialNumbers.length > 0
            ? serialNumbers
            : (lotData.serialNumbers || []).slice(0, moveQty))
        : [];

    if (scope === 'fg' && cleanSerials.length !== moveQty) {
      throw new Error(`Select exactly ${moveQty} FG serial number(s) to reject from stock.`);
    }

    const retestSnaps = [];
    for (const ser of cleanSerials) {
      const rRef = doc(db, COLLECTIONS.FG_RETESTING, ser);
      retestSnaps.push({ ser, ref: rRef, snap: await tx.get(rRef) });
    }

    const movementResult = await applyStockMovementInTx(tx, {
      scope,
      lotId,
      preReadSnap: lotSnap,
      direction: 'OUT',
      movementType: MOVEMENT_TYPES.REJECT_FROM_STOCK,
      subType: 'REJECT_FROM_STOCK',
      qty: moveQty,
      location: 'Rejection',
      referenceDoc: reservation.docNumber,
      grnNumber: lotData.grnNumber || lotData.sourceGrn || null,
      serialNumbers: cleanSerials,
      performedBy: currentUser,
      timestamp: now,
      notes: `Reject from stock: ${cleanReason}`,
    });

    const rejPayload = {
      rejectionNumber: reservation.docNumber,
      type: 'STOCK_REJECTION',
      sourceType: scope === 'fg' ? 'FG Stock' : 'Raw Stock',
      itemCode: lotData.itemCode,
      description: lotData.description || lotData.itemCode,
      uom: lotData.uom || 'NOS',
      qty: moveQty,
      activeBalance: moveQty,
      location: 'Rejection',
      reference: lotId,
      lotId,
      bin: lotData.bin || '',
      grnNumber: lotData.grnNumber || lotData.sourceGrn || null,
      serialNumbers: cleanSerials,
      reason: cleanReason,
      status: 'Open',
      outwardSegments: [],
      createdAt: now,
      createdBy: currentUser.email,
      performedBy: {
        uid: currentUser.uid,
        email: currentUser.email,
        displayName: currentUser.displayName || currentUser.email,
      },
    };

    tx.set(reservation.docRef, rejPayload);
    reservation.commit(now);

    for (const { ser, ref: rRef, snap: rSnap } of retestSnaps) {
      if (rSnap.exists()) {
        tx.update(rRef, {
          status: 'REJECTED',
          rejectedRef: reservation.docNumber,
          updatedAt: now,
        });
      } else {
        tx.set(rRef, {
          serial: ser,
          itemCode: lotData.itemCode,
          lot: lotData.lot || '',
          bin: lotData.bin || '',
          status: 'REJECTED',
          lastAgingDate: now,
          retestCount: 0,
          rejectedRef: reservation.docNumber,
          updatedAt: now,
          createdAt: now,
        });
      }
    }

    return {
      rejectionNumber: reservation.docNumber,
      logId: movementResult.logId,
      itemCode: lotData.itemCode,
      qty: moveQty,
    };
  });

  await logAuditEvent({
    action: 'REJECT_FROM_STOCK',
    module: 'rejected',
    performedBy: currentUser,
    docRef: `rejected/${res.rejectionNumber}`,
    newStatus: 'Open',
    details: `Rejected ${moveQty} ${res.itemCode} from ${lotId} into ${res.rejectionNumber}. Reason: ${cleanReason}`,
  });

  return res;
}

/**
 * List & Create Return (MR) in `orderReturns` (Pending — reserves nothing!).
 */
export async function listOrderReturns() {
  const q = query(collection(db, COLLECTIONS.ORDER_RETURNS), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function createOrderReturnRequest(
  {
    kind = 'Excess',
    woNumber,
    mrNumber = '',
    itemCode,
    description = '',
    uom = 'NOS',
    lotId = '',
    bin = '',
    grnNumber = '',
    rejId = '',
    qty,
    reason,
  },
  currentUser
) {
  if (!ORDER_RETURN_KINDS.includes(kind)) {
    throw new Error(`Invalid return kind "${kind}". Must be Excess or Rejection.`);
  }
  const reqQty = Number(qty);
  if (Number.isNaN(reqQty) || reqQty <= 0) {
    throw new Error('Return quantity must be greater than 0.');
  }
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw new Error('Return reason is required.');

  const res = await runTransaction(db, async (tx) => {
    const reservation = await reserveNextDocNumber(tx, 'RET', COLLECTIONS.ORDER_RETURNS);
    const now = serverTimestamp();

    const payload = {
      returnNumber: reservation.docNumber,
      kind, // 'Excess' | 'Rejection'
      woNumber: woNumber || '',
      mrNumber: mrNumber || '',
      itemCode,
      description,
      uom,
      lotId: lotId || '',
      bin: bin || '',
      grnNumber: grnNumber || '',
      rejId: rejId || '',
      qty: reqQty,
      reason: cleanReason,
      status: 'Pending',
      reservesStock: false,
      createdAt: now,
      createdBy: currentUser.email,
      performedBy: {
        uid: currentUser.uid,
        email: currentUser.email,
        displayName: currentUser.displayName || currentUser.email,
      },
    };

    tx.set(reservation.docRef, payload);
    reservation.commit(now);
    return payload;
  });

  await logAuditEvent({
    action: 'ORDER_RETURN_REQUESTED',
    module: 'orderReturns',
    performedBy: currentUser,
    docRef: `orderReturns/${res.returnNumber}`,
    newStatus: 'Pending',
    details: `Raised ${kind} MR return ${res.returnNumber} for ${reqQty} ${itemCode} (no stock moved until approval).`,
  });

  return res;
}

export async function decideOrderReturn(
  { returnId, decision, notes = '' },
  currentUser
) {
  if (!['Approved', 'Rejected'].includes(decision)) {
    throw new Error('Decision must be Approved or Rejected.');
  }

  const reqRef = doc(db, COLLECTIONS.ORDER_RETURNS, returnId);

  const res = await runTransaction(db, async (tx) => {
    const reqSnap = await tx.get(reqRef);
    if (!reqSnap.exists()) throw new Error(`Return request ${returnId} not found.`);
    const reqData = reqSnap.data();
    if (reqData.status !== 'Pending') {
      throw new Error(`Return request ${returnId} is already ${reqData.status}.`);
    }

    const now = serverTimestamp();

    if (decision === 'Rejected') {
      tx.update(reqRef, {
        status: 'Rejected',
        decisionNotes: String(notes || '').trim(),
        decidedBy: currentUser.email,
        decidedAt: now,
        updatedAt: now,
      });
      return { returnId, kind: reqData.kind, status: 'Rejected' };
    }

    // Approved
    if (reqData.kind === 'Excess') {
      const targetLotId =
        reqData.lotId ||
        makeRawLotId(reqData.itemCode, reqData.grnNumber || 'OB-NA', reqData.bin || 'R-01');
      const lotRef = doc(db, COLLECTIONS.RAW_STOCK, targetLotId);
      const lotSnap = await tx.get(lotRef);

      await applyStockMovementInTx(tx, {
        scope: 'raw',
        lotId: targetLotId,
        preReadSnap: lotSnap,
        lotInitData: {
          itemCode: reqData.itemCode,
          description: reqData.description || reqData.itemCode,
          uom: reqData.uom || 'NOS',
          grnNumber: reqData.grnNumber || '',
          sourceGrn: reqData.grnNumber || '',
          bin: reqData.bin || 'R-01',
        },
        direction: 'IN',
        movementType: MOVEMENT_TYPES.EXCESS_RETURN,
        subType: 'EXCESS_RETURN',
        qty: Number(reqData.qty),
        location: reqData.bin || 'Stores Return',
        referenceDoc: returnId,
        woNumber: reqData.woNumber || null,
        grnNumber: reqData.grnNumber || null,
        performedBy: currentUser,
        timestamp: now,
        notes: `Excess MR return approved (${returnId}): ${reqData.reason}`,
      });
    } else {
      // Rejection approved: writes rejected row ONLY, moves NO stock!
      if (reqData.rejId) {
        const rejRef = doc(db, COLLECTIONS.REJECTED, reqData.rejId);
        const rejSnap = await tx.get(rejRef);
        if (rejSnap.exists()) {
          const rData = rejSnap.data();
          const activeBal = Number(rData.activeBalance ?? rData.qty ?? 0);
          const nextBal = Math.max(0, Number((activeBal - Number(reqData.qty)).toFixed(4)));
          tx.update(rejRef, {
            activeBalance: nextBal,
            status: nextBal === 0 ? 'Closed' : rData.status,
            outwardSegments: [
              ...(rData.outwardSegments || []),
              {
                qty: Number(reqData.qty),
                recipient: 'Return (MR) Closed',
                disposition: 'Rejection Approved',
                notes: `Order Return ${returnId}`,
                at: new Date().toISOString(),
                by: currentUser.email,
              },
            ],
            updatedAt: now,
          });
        }
      } else {
        const rejRes = await reserveNextDocNumber(tx, 'REJ', COLLECTIONS.REJECTED);
        tx.set(rejRes.docRef, {
          rejectionNumber: rejRes.docNumber,
          type: 'ORDER_REJECTION_RETURN',
          sourceType: 'Order Return',
          itemCode: reqData.itemCode,
          description: reqData.description || reqData.itemCode,
          uom: reqData.uom || 'NOS',
          qty: Number(reqData.qty),
          activeBalance: 0,
          location: 'Rejection',
          reference: returnId,
          reason: reqData.reason,
          status: 'Closed',
          outwardSegments: [],
          createdAt: now,
          createdBy: currentUser.email,
        });
        rejRes.commit(now);
      }
    }

    tx.update(reqRef, {
      status: 'Approved',
      decisionNotes: String(notes || '').trim(),
      decidedBy: currentUser.email,
      decidedAt: now,
      updatedAt: now,
    });

    return { returnId, kind: reqData.kind, status: 'Approved', qty: reqData.qty, itemCode: reqData.itemCode };
  });

  await logAuditEvent({
    action: `ORDER_RETURN_${decision.toUpperCase()}`,
    module: 'orderReturns',
    performedBy: currentUser,
    docRef: `orderReturns/${returnId}`,
    previousStatus: 'Pending',
    newStatus: decision,
    details: `${decision} ${res.kind} return ${returnId}${decision === 'Approved' && res.kind === 'Rejection' ? ' (zero stock movement per rejection return rule)' : ''}.`,
  });

  return res;
}

/**
 * GDN Return & Recall (Round 3 Item 4 & 5):
 * Pending reserves nothing; Approval adds returned serials back into fgStock + fgLog IN
 * with reference = GDN number, updates line returnedQty/cancelledQty & GDN status,
 * and sets fgRetesting status = 'IN'.
 */
export async function listGdnReturns() {
  const q = query(collection(db, COLLECTIONS.GDN_RETURNS), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function createGdnReturnRequest(
  { gdnId, lineId, type = 'Return', serialNumbers = [], reason },
  currentUser
) {
  if (!GDN_RETURN_TYPES.includes(type)) {
    throw new Error(`Invalid GDN return type "${type}".`);
  }
  const cleanSerials = (Array.isArray(serialNumbers) ? serialNumbers : [])
    .map((s) => String(s).trim())
    .filter(Boolean);
  if (cleanSerials.length === 0) {
    throw new Error('Select at least one dispatched serial number.');
  }
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw new Error('Reason is required.');

  const res = await runTransaction(db, async (tx) => {
    const reservation = await reserveNextDocNumber(tx, 'RET', COLLECTIONS.GDN_RETURNS);
    const now = serverTimestamp();

    const payload = {
      gdnReturnNumber: reservation.docNumber,
      gdnId,
      gdnNumber: gdnId,
      lineId: lineId || `${gdnId}-L1`,
      type,
      serialNumbers: cleanSerials,
      qty: cleanSerials.length,
      reason: cleanReason,
      status: 'Pending',
      reservesStock: false,
      createdAt: now,
      createdBy: currentUser.email,
      performedBy: {
        uid: currentUser.uid,
        email: currentUser.email,
        displayName: currentUser.displayName || currentUser.email,
      },
    };

    tx.set(reservation.docRef, payload);
    reservation.commit(now);
    return payload;
  });

  await logAuditEvent({
    action: 'GDN_RETURN_REQUESTED',
    module: 'gdnReturns',
    performedBy: currentUser,
    docRef: `gdnReturns/${res.gdnReturnNumber}`,
    newStatus: 'Pending',
    details: `Raised Pending GDN ${type} (${res.gdnReturnNumber}) on ${gdnId} for ${cleanSerials.length} serial(s).`,
  });

  return res;
}

export async function decideGdnReturn(
  { gdnReturnId, decision, notes = '' },
  currentUser
) {
  if (!['Approved', 'Rejected'].includes(decision)) {
    throw new Error('Decision must be Approved or Rejected.');
  }

  const reqRef = doc(db, COLLECTIONS.GDN_RETURNS, gdnReturnId);

  const res = await runTransaction(db, async (tx) => {
    const reqSnap = await tx.get(reqRef);
    if (!reqSnap.exists()) throw new Error(`GDN Return ${gdnReturnId} not found.`);
    const reqData = reqSnap.data();
    if (reqData.status !== 'Pending') {
      throw new Error(`GDN Return ${gdnReturnId} is already ${reqData.status}.`);
    }

    const now = serverTimestamp();
    if (decision === 'Rejected') {
      tx.update(reqRef, {
        status: 'Rejected',
        decisionNotes: String(notes || '').trim(),
        decidedBy: currentUser.email,
        decidedAt: now,
        updatedAt: now,
      });
      return { gdnReturnId, status: 'Rejected' };
    }

    const gdnRef = doc(db, COLLECTIONS.GDN, reqData.gdnId);
    const gdnSnap = await tx.get(gdnRef);
    if (!gdnSnap.exists()) throw new Error(`GDN ${reqData.gdnId} does not exist.`);
    const gdn = gdnSnap.data();

    const serials = reqData.serialNumbers || [];
    const targetLotId = makeFgLotId(gdn.itemCode, gdn.lot, gdn.bin);
    const altLotRef = doc(db, COLLECTIONS.FG_STOCK, gdn.fgStockId || targetLotId);
    const canonLotRef = doc(db, COLLECTIONS.FG_STOCK, targetLotId);

    const altSnap = gdn.fgStockId && gdn.fgStockId !== targetLotId ? await tx.get(altLotRef) : null;
    const canonSnap = await tx.get(canonLotRef);
    const chosenSnap = altSnap?.exists() ? altSnap : canonSnap;
    const chosenLotId = chosenSnap.exists() ? chosenSnap.id : targetLotId;

    // Duplicate-request safety check (Round 3.5): block if ANY serial is already back in fgStock!
    if (chosenSnap.exists()) {
      const presentSet = new Set(chosenSnap.data().serialNumbers || []);
      const alreadyPresent = serials.filter((s) => presentSet.has(s));
      if (alreadyPresent.length > 0) {
        throw new Error(
          `Approval blocked: serial(s) ${alreadyPresent.join(', ')} are already back in FG stock (another request already returned them).`
        );
      }
    }

    const lines = Array.isArray(gdn.lines) && gdn.lines.length > 0
      ? gdn.lines
      : [
          {
            lineId: `${gdn.gdnNumber || gdn.id}-L1`,
            itemCode: gdn.itemCode,
            description: gdn.description,
            qty: Number(gdn.dispatchedQty || 0),
            returnedQty: 0,
            cancelledQty: 0,
            lot: gdn.lot,
            bin: gdn.bin,
            serialNumbers: gdn.serialNumbers || [],
          },
        ];

    const lineIdx = lines.findIndex((l) => l.lineId === reqData.lineId);
    const targetLine = lineIdx >= 0 ? lines[lineIdx] : lines[0];
    const alreadyReturnedOrCancelled =
      Number(targetLine.returnedQty || 0) + Number(targetLine.cancelledQty || 0);
    if (alreadyReturnedOrCancelled + serials.length > Number(targetLine.qty || 0)) {
      throw new Error(
        `Cannot return ${serials.length} unit(s); line ${targetLine.lineId} only has ${
          Number(targetLine.qty || 0) - alreadyReturnedOrCancelled
        } unit(s) remaining.`
      );
    }

    const retestSnaps = [];
    for (const ser of serials) {
      const rRef = doc(db, COLLECTIONS.FG_RETESTING, ser);
      retestSnaps.push({ ser, ref: rRef, snap: await tx.get(rRef) });
    }

    // Add FG stock back via GDN_RETURN_RECALL (fgLog IN referenced to GDN number)
    await applyStockMovementInTx(tx, {
      scope: 'fg',
      lotId: chosenLotId,
      preReadSnap: chosenSnap,
      lotInitData: {
        itemCode: gdn.itemCode,
        description: gdn.description || gdn.itemCode,
        uom: 'NOS',
        lot: gdn.lot,
        bin: gdn.bin,
        serialNumbers: [],
      },
      direction: 'IN',
      movementType: MOVEMENT_TYPES.GDN_RETURN_RECALL,
      subType: reqData.type === 'Recall' ? 'GDN_RECALL' : 'GDN_RETURN',
      qty: serials.length,
      location: gdn.bin || 'FG-01',
      referenceDoc: gdn.gdnNumber || reqData.gdnId,
      referenceLineId: targetLine.lineId,
      serialNumbers: serials,
      performedBy: currentUser,
      timestamp: now,
      notes: `GDN ${reqData.type} approved (${gdnReturnId}): ${reqData.reason}`,
    });

    const updatedLines = lines.map((l, idx) => {
      if (idx !== (lineIdx >= 0 ? lineIdx : 0)) return l;
      if (reqData.type === 'Cancel') {
        return { ...l, cancelledQty: Number(l.cancelledQty || 0) + serials.length };
      }
      return { ...l, returnedQty: Number(l.returnedQty || 0) + serials.length };
    });

    const totalOriginal = updatedLines.reduce((s, l) => s + Number(l.qty || 0), 0);
    const totalReturned = updatedLines.reduce((s, l) => s + Number(l.returnedQty || 0), 0);
    const totalCancelled = updatedLines.reduce((s, l) => s + Number(l.cancelledQty || 0), 0);

    let nextGdnStatus = 'Dispatched';
    if (totalReturned + totalCancelled >= totalOriginal && reqData.type === 'Cancel') {
      nextGdnStatus = 'Cancelled';
    } else if (reqData.type === 'Recall') {
      nextGdnStatus = 'Part recalled';
    } else if (totalReturned > 0) {
      nextGdnStatus = 'Part returned';
    }

    tx.update(gdnRef, {
      lines: updatedLines,
      status: nextGdnStatus,
      updatedAt: now,
      updatedBy: currentUser.email,
    });

    for (const { ser, ref: rRef, snap: rSnap } of retestSnaps) {
      if (rSnap.exists()) {
        tx.update(rRef, {
          status: 'IN',
          lastGdnReturnRef: gdnReturnId,
          updatedAt: now,
        });
      } else {
        tx.set(rRef, {
          serial: ser,
          itemCode: gdn.itemCode,
          lot: gdn.lot,
          bin: gdn.bin,
          status: 'IN',
          lastAgingDate: now,
          retestCount: 0,
          updatedAt: now,
          createdAt: now,
        });
      }
    }

    tx.update(reqRef, {
      status: 'Approved',
      decisionNotes: String(notes || '').trim(),
      decidedBy: currentUser.email,
      decidedAt: now,
      updatedAt: now,
    });

    return {
      gdnReturnId,
      gdnId: reqData.gdnId,
      status: 'Approved',
      nextGdnStatus,
      returnedQty: serials.length,
    };
  });

  await logAuditEvent({
    action: `GDN_RETURN_${decision.toUpperCase()}`,
    module: 'gdnReturns',
    performedBy: currentUser,
    docRef: `gdnReturns/${gdnReturnId}`,
    previousStatus: 'Pending',
    newStatus: decision,
    details: `${decision} GDN return/recall ${gdnReturnId}.`,
  });

  return res;
}

/**
 * Returnable Loans (Round 3 Item 6): issue & receive, statuses Out / Partially Returned /
 * Returned / Lost or Damaged (writes a rejected row).
 */
export async function listReturnableLoans() {
  const q = query(collection(db, COLLECTIONS.RETURNABLE_LOANS), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function issueReturnableLoan(
  {
    scope = 'raw',
    lotId,
    qty,
    borrower,
    expectedReturnDate = '',
    notes = '',
    serialNumbers = [],
  },
  currentUser
) {
  const issueQty = Number(qty);
  if (Number.isNaN(issueQty) || issueQty <= 0) {
    throw new Error('Loan quantity must be greater than 0.');
  }
  const cleanBorrower = String(borrower || '').trim();
  if (!cleanBorrower) throw new Error('Borrower / vendor / technician name is required.');

  const stockCol = scope === 'fg' ? COLLECTIONS.FG_STOCK : COLLECTIONS.RAW_STOCK;
  const lotRef = doc(db, stockCol, lotId);

  const res = await runTransaction(db, async (tx) => {
    const lotSnap = await tx.get(lotRef);
    if (!lotSnap.exists()) throw new Error(`Lot ${lotId} not found.`);
    const lotData = lotSnap.data();

    const cleanSerials =
      scope === 'fg'
        ? (Array.isArray(serialNumbers) && serialNumbers.length > 0
            ? serialNumbers
            : (lotData.serialNumbers || []).slice(0, issueQty))
        : [];
    if (scope === 'fg' && cleanSerials.length !== issueQty) {
      throw new Error(`Select exactly ${issueQty} serial(s) for FG returnable loan.`);
    }

    const reservation = await reserveNextDocNumber(tx, 'LOAN', COLLECTIONS.RETURNABLE_LOANS);
    const now = serverTimestamp();

    const retestSnaps = [];
    for (const ser of cleanSerials) {
      const rRef = doc(db, COLLECTIONS.FG_RETESTING, ser);
      retestSnaps.push({ ser, ref: rRef, snap: await tx.get(rRef) });
    }

    await applyStockMovementInTx(tx, {
      scope,
      lotId,
      preReadSnap: lotSnap,
      direction: 'OUT',
      movementType: MOVEMENT_TYPES.RETURNABLE_ISSUE,
      subType: 'RETURNABLE_ISSUE',
      qty: issueQty,
      location: `Loan: ${cleanBorrower}`,
      referenceDoc: reservation.docNumber,
      grnNumber: lotData.grnNumber || lotData.sourceGrn || null,
      serialNumbers: cleanSerials,
      performedBy: currentUser,
      timestamp: now,
      notes: `Returnable issued to ${cleanBorrower}: ${notes}`,
    });

    const loanPayload = {
      loanNumber: reservation.docNumber,
      scope,
      lotId,
      itemCode: lotData.itemCode,
      description: lotData.description || lotData.itemCode,
      uom: lotData.uom || 'NOS',
      bin: lotData.bin || '',
      grnNumber: lotData.grnNumber || lotData.sourceGrn || null,
      issuedQty: issueQty,
      returnedQty: 0,
      lostQty: 0,
      serialNumbers: cleanSerials,
      returnedSerials: [],
      borrower: cleanBorrower,
      expectedReturnDate,
      status: 'Out',
      notes: String(notes || '').trim(),
      createdAt: now,
      createdBy: currentUser.email,
    };

    tx.set(reservation.docRef, loanPayload);
    reservation.commit(now);

    for (const { ref: rRef, snap: rSnap } of retestSnaps) {
      if (rSnap.exists()) {
        tx.update(rRef, { status: 'OUT', lastLoanNumber: reservation.docNumber, updatedAt: now });
      }
    }

    return loanPayload;
  });

  await logAuditEvent({
    action: 'RETURNABLE_ISSUED',
    module: 'returnableLoans',
    performedBy: currentUser,
    docRef: `returnableLoans/${res.loanNumber}`,
    newStatus: 'Out',
    details: `Issued ${issueQty} ${res.itemCode} as returnable loan ${res.loanNumber} to ${cleanBorrower}.`,
  });

  return res;
}

export async function receiveReturnableLoan(
  { loanId, returnQty, serialNumbers = [], markLost = false, reason = '' },
  currentUser
) {
  const qtyNum = Number(returnQty);
  if (Number.isNaN(qtyNum) || qtyNum <= 0) {
    throw new Error('Quantity must be greater than 0.');
  }

  const loanRef = doc(db, COLLECTIONS.RETURNABLE_LOANS, loanId);

  const res = await runTransaction(db, async (tx) => {
    const loanSnap = await tx.get(loanRef);
    if (!loanSnap.exists()) throw new Error(`Loan ${loanId} not found.`);
    const loan = loanSnap.data();

    const outstanding =
      Number(loan.issuedQty || 0) - Number(loan.returnedQty || 0) - Number(loan.lostQty || 0);
    if (qtyNum > outstanding) {
      throw new Error(`Quantity ${qtyNum} exceeds outstanding loan balance (${outstanding}).`);
    }

    const now = serverTimestamp();

    if (markLost) {
      const cleanReason = String(reason || '').trim() || 'Lost / Damaged on returnable loan';
      const rejRes = await reserveNextDocNumber(tx, 'REJ', COLLECTIONS.REJECTED);
      const nextLost = Number(loan.lostQty || 0) + qtyNum;
      const nextOutstanding = outstanding - qtyNum;
      const nextStatus = nextOutstanding === 0 && Number(loan.returnedQty || 0) === 0
        ? 'Lost or Damaged'
        : nextOutstanding === 0
          ? 'Lost or Damaged'
          : 'Partially Returned';

      tx.set(rejRes.docRef, {
        rejectionNumber: rejRes.docNumber,
        type: 'RETURNABLE_LOST_DAMAGED',
        sourceType: 'Returnable Loan',
        itemCode: loan.itemCode,
        description: loan.description,
        uom: loan.uom || 'NOS',
        qty: qtyNum,
        activeBalance: qtyNum,
        location: 'Rejection',
        reference: loanId,
        reason: cleanReason,
        status: 'Open',
        outwardSegments: [],
        createdAt: now,
        createdBy: currentUser.email,
      });
      rejRes.commit(now);

      tx.update(loanRef, {
        lostQty: nextLost,
        status: LOAN_STATUSES.includes(nextStatus) ? nextStatus : 'Lost or Damaged',
        updatedAt: now,
        updatedBy: currentUser.email,
      });

      return { loanId, status: nextStatus, rejectionNumber: rejRes.docNumber };
    }

    // Receive back into lot
    const lotCol = loan.scope === 'fg' ? COLLECTIONS.FG_STOCK : COLLECTIONS.RAW_STOCK;
    const lotRef = doc(db, lotCol, loan.lotId);
    const lotSnap = await tx.get(lotRef);

    const recSerials =
      loan.scope === 'fg'
        ? (Array.isArray(serialNumbers) && serialNumbers.length > 0
            ? serialNumbers
            : (loan.serialNumbers || [])
                .filter((s) => !(loan.returnedSerials || []).includes(s))
                .slice(0, qtyNum))
        : [];

    const retestSnaps = [];
    for (const ser of recSerials) {
      const rRef = doc(db, COLLECTIONS.FG_RETESTING, ser);
      retestSnaps.push({ ser, ref: rRef, snap: await tx.get(rRef) });
    }

    await applyStockMovementInTx(tx, {
      scope: loan.scope || 'raw',
      lotId: loan.lotId,
      preReadSnap: lotSnap,
      lotInitData: {
        itemCode: loan.itemCode,
        description: loan.description,
        uom: loan.uom || 'NOS',
        grnNumber: loan.grnNumber || '',
        bin: loan.bin || 'R-01',
      },
      direction: 'IN',
      movementType: MOVEMENT_TYPES.RETURNABLE_RECEIVE,
      subType: 'RETURNABLE_RECEIVE',
      qty: qtyNum,
      location: loan.bin || 'Stores Return',
      referenceDoc: loanId,
      grnNumber: loan.grnNumber || null,
      serialNumbers: recSerials,
      performedBy: currentUser,
      timestamp: now,
      notes: `Returnable received from ${loan.borrower}`,
    });

    const nextReturned = Number(loan.returnedQty || 0) + qtyNum;
    const remaining = Number(loan.issuedQty || 0) - nextReturned - Number(loan.lostQty || 0);
    const nextStatus =
      remaining <= 0
        ? Number(loan.lostQty || 0) > 0
          ? 'Lost or Damaged'
          : 'Returned'
        : 'Partially Returned';

    tx.update(loanRef, {
      returnedQty: nextReturned,
      returnedSerials: [...(loan.returnedSerials || []), ...recSerials],
      status: nextStatus,
      updatedAt: now,
      updatedBy: currentUser.email,
    });

    for (const { ref: rRef, snap: rSnap } of retestSnaps) {
      if (rSnap.exists()) {
        tx.update(rRef, { status: 'IN', updatedAt: now });
      }
    }

    return { loanId, status: nextStatus, returnedQty: qtyNum };
  });

  await logAuditEvent({
    action: markLost ? 'RETURNABLE_LOST_DAMAGED' : 'RETURNABLE_RECEIVED',
    module: 'returnableLoans',
    performedBy: currentUser,
    docRef: `returnableLoans/${loanId}`,
    newStatus: res.status,
    details: markLost
      ? `Marked ${qtyNum} unit(s) Lost/Damaged on ${loanId} (created ${res.rejectionNumber}).`
      : `Received ${qtyNum} unit(s) back into stock from loan ${loanId}. Status: ${res.status}.`,
  });

  return res;
}

/**
 * Sales Order Cancel — Pooled Raw Return (Round 3 Item 7):
 * Returns issued raw quantity pooled per item (not per GRN batch, since sales
 * dispatch/GDN cannot distinguish which raw batch was still waiting).
 */
export async function cancelSalesOrderPooledReturn(
  { dispatchId, itemCode, returnQty, reason = 'Sales order cancelled' },
  currentUser
) {
  const qtyNum = Number(returnQty);
  if (Number.isNaN(qtyNum) || qtyNum <= 0) {
    throw new Error('Pooled return quantity must be greater than 0.');
  }

  const rawSnap = await getDocs(collection(db, COLLECTIONS.RAW_STOCK));
  const candidateLot = rawSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .find((l) => l.itemCode === itemCode);

  const targetLotId = candidateLot?.id || makeRawLotId(itemCode, 'OB-POOL', 'R-01');
  const dispRef = doc(db, COLLECTIONS.SALES_DISPATCH, dispatchId);
  const lotRef = doc(db, COLLECTIONS.RAW_STOCK, targetLotId);

  await runTransaction(db, async (tx) => {
    const [dispSnap, lotSnap] = await Promise.all([tx.get(dispRef), tx.get(lotRef)]);
    if (!dispSnap.exists()) throw new Error(`Sales Dispatch ${dispatchId} not found.`);
    const now = serverTimestamp();

    await applyStockMovementInTx(tx, {
      scope: 'raw',
      lotId: targetLotId,
      preReadSnap: lotSnap,
      lotInitData: {
        itemCode,
        description: candidateLot?.description || itemCode,
        uom: candidateLot?.uom || 'NOS',
        grnNumber: candidateLot?.grnNumber || 'OB-POOL',
        bin: candidateLot?.bin || 'R-01',
      },
      direction: 'IN',
      movementType: MOVEMENT_TYPES.EXCESS_RETURN,
      subType: 'SALES_CANCEL_POOLED',
      qty: qtyNum,
      location: candidateLot?.bin || 'Pooled Item Bin',
      referenceDoc: dispatchId,
      grnNumber: candidateLot?.grnNumber || 'OB-POOL',
      performedBy: currentUser,
      timestamp: now,
      notes: `Sales order cancel pooled per item (batch unknown): ${reason}`,
    });

    tx.update(dispRef, {
      status: 'Cancelled',
      cancelReason: reason,
      pooledReturnQty: qtyNum,
      pooledReturnItem: itemCode,
      updatedAt: now,
      updatedBy: currentUser.email,
    });
  });

  await logAuditEvent({
    action: 'SALES_ORDER_CANCEL_POOLED_RETURN',
    module: 'salesDispatch',
    performedBy: currentUser,
    docRef: `salesDispatch/${dispatchId}`,
    newStatus: 'Cancelled',
    details: `Cancelled ${dispatchId} & pooled ${qtyNum} ${itemCode} back to ${targetLotId} (pooled per item, not per GRN batch). Reason: ${reason}`,
  });

  return { dispatchId, targetLotId, qtyNum };
}
