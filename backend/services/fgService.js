// =============================================================================
// Finished Goods (FG) Inward, Serial Numbers & Immutable Ledger Service
// =============================================================================
// CRITICAL BUSINESS RULES:
// - Rule #5: FG Inward increases `fgStock`.
// - Only `Completed` Work Orders can be inwarded into Finished Goods.
// - Rule #8: FG stock can never become negative.
// - Rule #9 & #10: Every FG movement writes an immutable entry in `fgLog`.
// - Generates unique sequential serial numbers via `counters/FG_SERIAL`, guarded
//   against any existing serials in `fgStock` and `fgLog`.
// =============================================================================

import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { logAuditEvent } from './auditService';

export function makeFgStockDocId(itemCode, lot, bin) {
  const clean = (v) => String(v || '').trim().toUpperCase().replace(/[^A-Z0-9-]+/g, '-');
  return `FG-${clean(itemCode)}-${clean(lot)}-${clean(bin)}`;
}

export function extractSerialSequence(serial) {
  if (!serial || typeof serial !== 'string') return 0;
  const match = serial.match(/-(\d+)$/);
  return match ? Number(match[1]) : 0;
}

export async function listFgStock() {
  const q = query(collection(db, COLLECTIONS.FG_STOCK), orderBy('itemCode', 'asc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function listFgLog(maxRows = 100) {
  const q = query(
    collection(db, COLLECTIONS.FG_LOG),
    orderBy('timestamp', 'desc'),
    limit(maxRows)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/**
 * Record completed production and inward Finished Goods into `fgStock` with
 * unique sequential serial numbers inside a single Firestore transaction.
 */
export async function inwardFinishedGoods(
  { woId, qty, lot, bin = 'FG-01', notes = '' },
  currentUser
) {
  const numQty = Number(qty);
  const cleanLot = String(lot || '').trim().toUpperCase();
  const cleanBin = String(bin || '').trim().toUpperCase();

  if (!woId) throw new Error('Select a Work Order.');
  if (Number.isNaN(numQty) || numQty <= 0 || !Number.isInteger(numQty)) {
    throw new Error('Completed quantity must be a whole number greater than 0.');
  }
  if (!cleanLot) throw new Error('Lot number is required.');
  if (!cleanBin) throw new Error('Finished Goods storage bin is required.');

  // Scan existing serials across fgStock & fgLog so we never collide even if a counter drifted
  const [allFgStockSnap, allFgLogSnap] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.FG_STOCK)),
    getDocs(collection(db, COLLECTIONS.FG_LOG)),
  ]);
  const usedSerials = new Set();
  let maxExistingSerial = 0;
  for (const snap of [allFgStockSnap, allFgLogSnap]) {
    for (const d of snap.docs) {
      const serials = d.data().serialNumbers || [];
      for (const sn of serials) {
        usedSerials.add(sn);
        const seq = extractSerialSequence(sn);
        if (seq > maxExistingSerial) maxExistingSerial = seq;
      }
    }
  }

  const now = serverTimestamp();

  const result = await runTransaction(db, async (tx) => {
    // 1. ALL reads first
    const woRef = doc(db, COLLECTIONS.PRODUCTION_ORDERS, woId);
    const serialCounterRef = doc(db, COLLECTIONS.COUNTERS, 'FG_SERIAL');

    const [woSnap, serialSnap] = await Promise.all([
      tx.get(woRef),
      tx.get(serialCounterRef),
    ]);

    if (!woSnap.exists()) throw new Error('Work Order not found.');
    const wo = woSnap.data();

    if (wo.status !== 'Completed') {
      throw new Error('Work order must be Completed before FG inward.');
    }

    const alreadyInwarded = Number(wo.fgInwardedQty || wo.completedQty || 0);
    const planned = Number(wo.plannedQty || 0);
    const remaining = Math.max(0, planned - alreadyInwarded);

    if (remaining <= 0) {
      throw new Error(`${wo.woNumber} is already fully inwarded (${alreadyInwarded}/${planned}).`);
    }
    if (numQty > remaining) {
      throw new Error(
        `Cannot inward ${numQty} unit(s); only ${remaining} remaining on ${wo.woNumber}.`
      );
    }

    const fgDocId = makeFgStockDocId(wo.finishedProductCode, cleanLot, cleanBin);
    const fgRef = doc(db, COLLECTIONS.FG_STOCK, fgDocId);
    const fgSnap = await tx.get(fgRef);

    // Allocate guaranteed-unique sequential serials (retry up to 5 offsets on collision)
    const counterCurrent = serialSnap.exists() ? Number(serialSnap.data().current || 0) : 0;
    let startSeq = Math.max(counterCurrent, maxExistingSerial);
    let serialNumbers = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidateBatch = [];
      let collision = false;
      for (let i = 1; i <= numQty; i += 1) {
        const candidate = `${wo.finishedProductCode}-${String(startSeq + i).padStart(4, '0')}`;
        if (usedSerials.has(candidate)) {
          collision = true;
          startSeq += i;
          break;
        }
        candidateBatch.push(candidate);
      }
      if (!collision) {
        serialNumbers = candidateBatch;
        break;
      }
    }
    if (!serialNumbers) {
      throw new Error('Could not allocate unique serial numbers, please retry.');
    }
    const endSeq = startSeq + numQty;

    const prevFgQty = fgSnap.exists() ? Number(fgSnap.data().qty || 0) : 0;
    const nextFgQty = prevFgQty + numQty;
    const prevSerials = fgSnap.exists() && Array.isArray(fgSnap.data().serialNumbers)
      ? fgSnap.data().serialNumbers
      : [];

    const nextInwarded = alreadyInwarded + numQty;

    // 2. ALL writes atomically
    tx.set(
      serialCounterRef,
      { prefix: 'FG_SERIAL', current: endSeq, updatedAt: now },
      { merge: true }
    );

    if (fgSnap.exists()) {
      tx.update(fgRef, {
        qty: nextFgQty,
        serialNumbers: [...prevSerials, ...serialNumbers],
        updatedAt: now,
        updatedBy: currentUser.email,
      });
    } else {
      tx.set(fgRef, {
        itemCode: wo.finishedProductCode,
        description: wo.finishedProductName || wo.finishedProductCode,
        lot: cleanLot,
        bin: cleanBin,
        qty: nextFgQty,
        uom: 'SET',
        serialNumbers,
        sourceWo: wo.woNumber,
        createdAt: now,
        updatedAt: now,
        createdBy: currentUser.email,
      });
    }

    tx.update(woRef, {
      completedQty: nextInwarded,
      fgInwardedQty: nextInwarded,
      status: 'Completed',
      updatedAt: now,
      updatedBy: currentUser.email,
    });

    // Append-only immutable fgLog record
    tx.set(doc(collection(db, COLLECTIONS.FG_LOG)), {
      itemCode: wo.finishedProductCode,
      description: wo.finishedProductName || wo.finishedProductCode,
      lot: cleanLot,
      bin: cleanBin,
      uom: 'SET',
      type: 'INWARD',
      qtyChange: numQty,
      balanceBefore: prevFgQty,
      balanceAfter: nextFgQty,
      serialNumbers,
      referenceDoc: wo.woNumber,
      reason: String(notes || '').trim() || `Completed production inward from ${wo.woNumber}`,
      performedBy: currentUser.email,
      timestamp: now,
    });

    return {
      woNumber: wo.woNumber,
      itemCode: wo.finishedProductCode,
      numQty,
      lot: cleanLot,
      bin: cleanBin,
      serialNumbers,
      prevWoStatus: wo.status,
      nextWoStatus: 'Completed',
    };
  });

  await logAuditEvent({
    action: 'FG_INWARDED',
    module: 'finished-goods',
    performedBy: currentUser,
    docRef: `productionOrders/${result.woNumber}`,
    previousStatus: result.prevWoStatus,
    newStatus: result.nextWoStatus,
    details: `Inwarded ${result.numQty} × ${result.itemCode} into ${result.bin} (Lot ${result.lot}). Serials: ${result.serialNumbers.join(', ')}.`,
  });

  return result;
}
