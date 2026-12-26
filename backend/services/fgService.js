// =============================================================================
// Finished Goods (FG) Inward, Serial Rules & Retest Integration (Rounds 1 & 4)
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
import { applyStockMovementInTx, makeFgLotId } from './stockLedgerService';
import { getSerialRulesConfig } from './configService';
import { MOVEMENT_TYPES } from './productionStatuses';
import { logAuditEvent } from './auditService';

export function makeFgStockDocId(itemCode, lot, bin) {
  return makeFgLotId(itemCode, lot, bin);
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

export async function listFgLog(maxRows = 150) {
  const q = query(
    collection(db, COLLECTIONS.FG_LOG),
    orderBy('timestamp', 'desc'),
    limit(maxRows)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/**
 * Record completed production and inward Finished Goods into `fgStock` +
 * `fgLog` + `fgRetesting` in ONE atomic Firestore transaction.
 * Enforces:
 * - Work Order must be Completed.
 * - Serial uniqueness forever (checked across ALL `fgLog` & `fgRetesting`).
 * - `requireWoSerialList` setting from `config/serialRules`.
 */
export async function inwardFinishedGoods(
  { woId, qty, lot, bin = 'FG-01', notes = '', manualSerials = null },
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

  const [serialRules, allFgStockSnap, allFgLogSnap, allRetestSnap] = await Promise.all([
    getSerialRulesConfig(),
    getDocs(collection(db, COLLECTIONS.FG_STOCK)),
    getDocs(collection(db, COLLECTIONS.FG_LOG)),
    getDocs(collection(db, COLLECTIONS.FG_RETESTING)),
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
  for (const d of allRetestSnap.docs) {
    usedSerials.add(d.id);
    const seq = extractSerialSequence(d.id);
    if (seq > maxExistingSerial) maxExistingSerial = seq;
  }

  const parsedManual = Array.isArray(manualSerials)
    ? manualSerials.map((s) => String(s).trim()).filter(Boolean)
    : typeof manualSerials === 'string' && manualSerials.trim()
      ? manualSerials.split(/[\r\n,;]+/).map((s) => s.trim()).filter(Boolean)
      : null;

  const now = serverTimestamp();

  const result = await runTransaction(db, async (tx) => {
    const woRef = doc(db, COLLECTIONS.ORDERS, woId);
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

    const fgDocId = makeFgLotId(wo.finishedProductCode, cleanLot, cleanBin);
    const fgRef = doc(db, COLLECTIONS.FG_STOCK, fgDocId);
    const fgSnap = await tx.get(fgRef);

    let serialNumbers = null;
    let endSeq = Math.max(serialSnap.exists() ? Number(serialSnap.data().current || 0) : 0, maxExistingSerial);

    if (parsedManual && parsedManual.length > 0) {
      if (parsedManual.length !== numQty) {
        throw new Error(`Expected ${numQty} serial number(s), got ${parsedManual.length}.`);
      }
      if (serialRules.requireWoSerialList) {
        const woAllowed = new Set(wo.allowedSerials || []);
        if (woAllowed.size === 0) {
          throw new Error('Setting "Require serial list for new FG work orders" is ON, and this Work Order has no serial list configured.');
        }
        const notListed = parsedManual.filter((s) => !woAllowed.has(s));
        if (notListed.length > 0) {
          throw new Error(`Serial(s) not on Work Order serial list: ${notListed.join(', ')}.`);
        }
      }
      const dupes = parsedManual.filter((s) => usedSerials.has(s));
      if (dupes.length > 0) {
        throw new Error(
          `Serial uniqueness is forever: ${dupes.join(', ')} already exist in fgLog. Use GDN Returns for returned units.`
        );
      }
      serialNumbers = parsedManual;
    } else if (serialRules.requireWoSerialList && Array.isArray(wo.allowedSerials) && wo.allowedSerials.length > 0) {
      const availableListed = wo.allowedSerials.filter((s) => !usedSerials.has(s));
      if (availableListed.length < numQty) {
        throw new Error(`Only ${availableListed.length} unused serial(s) left on Work Order serial list.`);
      }
      serialNumbers = availableListed.slice(0, numQty);
    } else if (serialRules.requireWoSerialList) {
      throw new Error('Setting "Require serial list for new FG work orders" is ON: add a serial list to this Work Order first.');
    } else {
      let startSeq = endSeq;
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
          endSeq = startSeq + numQty;
          break;
        }
      }
    }

    if (!serialNumbers) {
      throw new Error('Could not allocate unique serial numbers, please retry.');
    }

    // Check doc existence of every fgRetesting/{serial} inside same transaction
    const retSnaps = await Promise.all(
      serialNumbers.map(async (ser) => ({
        ser,
        ref: doc(db, COLLECTIONS.FG_RETESTING, ser),
        snap: await tx.get(doc(db, COLLECTIONS.FG_RETESTING, ser)),
      }))
    );
    const existingRet = retSnaps.filter((r) => r.snap.exists()).map((r) => r.ser);
    if (existingRet.length > 0) {
      throw new Error(
        `Serial uniqueness violation: ${existingRet.join(', ')} already exist in fgRetesting.`
      );
    }

    const nextInwarded = alreadyInwarded + numQty;

    // Writes
    tx.set(
      serialCounterRef,
      { prefix: 'FG_SERIAL', current: endSeq, updatedAt: now },
      { merge: true }
    );

    await applyStockMovementInTx(tx, {
      scope: 'fg',
      lotId: fgDocId,
      preReadSnap: fgSnap,
      lotInitData: {
        itemCode: wo.finishedProductCode,
        description: wo.finishedProductName || wo.finishedProductCode,
        uom: 'SET',
        lot: cleanLot,
        bin: cleanBin,
        sourceWo: wo.woNumber,
        woNumber: wo.woNumber,
        serialNumbers: [],
      },
      direction: 'IN',
      movementType: MOVEMENT_TYPES.FG_INWARD,
      subType: 'INWARD',
      qty: numQty,
      location: cleanBin,
      referenceDoc: wo.woNumber,
      woNumber: wo.woNumber,
      serialNumbers,
      performedBy: currentUser,
      timestamp: now,
      notes: String(notes || '').trim() || `Completed production inward from ${wo.woNumber}`,
    });

    for (const r of retSnaps) {
      tx.set(r.ref, {
        serial: r.ser,
        itemCode: wo.finishedProductCode,
        description: wo.finishedProductName || wo.finishedProductCode,
        woNumber: wo.woNumber,
        lot: cleanLot,
        bin: cleanBin,
        status: 'IN',
        lastAgingDate: now,
        retestCount: 0,
        createdAt: now,
        createdBy: currentUser.email,
        updatedAt: now,
      });
    }

    tx.update(woRef, {
      completedQty: nextInwarded,
      fgInwardedQty: nextInwarded,
      status: 'Completed',
      updatedAt: now,
      updatedBy: currentUser.email,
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
    docRef: `orders/${result.woNumber}`,
    previousStatus: result.prevWoStatus,
    newStatus: result.nextWoStatus,
    details: `Inwarded ${result.numQty} × ${result.itemCode} into ${result.bin} (Lot ${result.lot}). Serials: ${result.serialNumbers.join(', ')}.`,
  });

  return result;
}
