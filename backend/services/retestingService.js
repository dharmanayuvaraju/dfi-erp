// =============================================================================
// Round 4 FG Retesting, Aging Computation & Serial Uniqueness/Removal Service
// =============================================================================
// Rules enforced:
// 1. `fgRetesting`: 1 doc per serial (`IN` | `OUT` | `REJECTED`), `lastAgingDate`, `retestCount`.
// 2. Retest status is COMPUTED on read (never saved as static flag!):
//    OK (< criticalDays) | Critical (>= criticalDays) | Retest needed (>= retestDays).
//    Defaults: critical = 10 days, retest = 30 days, overridden by `erpSkuSettings/{itemCode}`.
// 3. Serial uniqueness is FOREVER: checks `fgLog` before any FG inward.
// 4. Deleting a wrongly inwarded serial removes it from fgLog IN, fgStock, and
//    fgRetesting (blocked if it ever went OUT) and recounts + reopens WO if short.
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
import {
  DEFAULT_FG_SERIAL_MAX_LEN,
  DEFAULT_RETEST_CRITICAL_DAYS,
  DEFAULT_RETEST_NEEDED_DAYS,
} from './productionStatuses';
import { getRetestConfig, getSerialRulesConfig, listSkuSettings } from './configService';
import { logAuditEvent } from './auditService';
import { toJsDate } from '../../frontend/src/utils/formatters';

/**
 * Pure computed retest status helper (NEVER stored as a flag on fgRetesting).
 */
export function computeSerialRetestStatus(
  retestDoc,
  skuSettingsMap = new Map(),
  globalRetest = {
    criticalDays: DEFAULT_RETEST_CRITICAL_DAYS,
    retestDays: DEFAULT_RETEST_NEEDED_DAYS,
  },
  nowDate = new Date()
) {
  const sku = retestDoc?.itemCode;
  const skuCfg = sku ? skuSettingsMap.get(sku) : null;
  const criticalDays = Number(
    skuCfg?.criticalDays ?? globalRetest.criticalDays ?? DEFAULT_RETEST_CRITICAL_DAYS
  );
  const retestDays = Number(
    skuCfg?.retestDays ?? globalRetest.retestDays ?? DEFAULT_RETEST_NEEDED_DAYS
  );

  const agingDate = toJsDate(retestDoc?.lastAgingDate || retestDoc?.createdAt) || nowDate;
  const diffMs = Math.max(0, nowDate.getTime() - agingDate.getTime());
  const ageDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  let computedStatus = 'OK';
  if (ageDays >= retestDays) {
    computedStatus = 'Retest needed';
  } else if (ageDays >= criticalDays) {
    computedStatus = 'Critical';
  }

  return {
    computedStatus,
    ageDays,
    criticalDays,
    retestDays,
    needsWarning: computedStatus === 'Critical' || computedStatus === 'Retest needed',
  };
}

export async function listFgRetestingEnriched() {
  const [retSnap, skuSettings, globalRetest, serialRules] = await Promise.all([
    getDocs(query(collection(db, COLLECTIONS.FG_RETESTING), orderBy('serial', 'asc'))),
    listSkuSettings(),
    getRetestConfig(),
    getSerialRulesConfig(),
  ]);

  const skuMap = new Map(skuSettings.map((s) => [s.itemCode || s.id, s]));
  const maxLen = Number(serialRules.fgSerialMaxLength || DEFAULT_FG_SERIAL_MAX_LEN);

  return retSnap.docs.map((d) => {
    const data = d.data();
    const retestEval = computeSerialRetestStatus(data, skuMap, globalRetest);
    const skuMaxLen = Number(skuMap.get(data.itemCode)?.serialMaxLength || maxLen);
    return {
      id: d.id,
      serial: data.serial || d.id,
      ...data,
      ...retestEval,
      exceedsMaxLength: String(data.serial || d.id).length > skuMaxLen,
      maxLengthLimit: skuMaxLen,
    };
  });
}

export async function recordFgRetest({ serial, notes = '' }, currentUser) {
  const cleanSerial = String(serial || '').trim();
  if (!cleanSerial) throw new Error('Serial is required.');
  const ref = doc(db, COLLECTIONS.FG_RETESTING, cleanSerial);

  const res = await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) {
      throw new Error(`Retesting record fgRetesting/${cleanSerial} not found.`);
    }
    const d = snap.data();
    if (d.status !== 'IN') {
      throw new Error(`Serial ${cleanSerial} is currently "${d.status}". Only IN serials can be retested.`);
    }
    const nextCount = Number(d.retestCount || 0) + 1;
    tx.update(ref, {
      lastAgingDate: serverTimestamp(),
      retestCount: nextCount,
      lastRetestedBy: currentUser.email,
      lastRetestNotes: String(notes || '').trim(),
      updatedAt: serverTimestamp(),
    });
    return { serial: cleanSerial, retestCount: nextCount };
  });

  await logAuditEvent({
    action: 'FG_SERIAL_RETESTED',
    module: 'fgRetesting',
    performedBy: currentUser,
    docRef: `fgRetesting/${cleanSerial}`,
    details: `Retested FG serial ${cleanSerial} (retestCount=${res.retestCount}). Aging timer reset.`,
  });

  return res;
}

/**
 * Checks `fgLog` forever uniqueness before any new FG inward (Round 4.4).
 */
export async function findHistoricalFgSerials(serialNumbers = []) {
  const target = new Set(serialNumbers.map((s) => String(s).trim()).filter(Boolean));
  if (target.size === 0) return [];

  const [logSnap, retSnap] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.FG_LOG)),
    getDocs(collection(db, COLLECTIONS.FG_RETESTING)),
  ]);

  const found = new Set();
  for (const d of logSnap.docs) {
    const data = d.data();
    for (const ser of data.serialNumbers || []) {
      if (target.has(ser)) found.add(ser);
    }
  }
  for (const d of retSnap.docs) {
    if (target.has(d.id)) found.add(d.id);
  }
  return Array.from(found);
}

/**
 * Check retest warnings before FG GDN dispatch / direct outward (Round 4.3).
 * MR / Returnable screens explicitly do NOT gate on retest.
 */
export async function inspectSerialsForOutwardWarnings(serialNumbers = []) {
  if (!Array.isArray(serialNumbers) || serialNumbers.length === 0) return [];
  const all = await listFgRetestingEnriched();
  const bySerial = new Map(all.map((r) => [r.serial, r]));
  return serialNumbers
    .map((ser) => bySerial.get(ser))
    .filter((row) => row && row.needsWarning);
}

/**
 * Recounts a Work Order's completedQty from active built FG units (Round 4.8)
 * and reopens to 'WIP' if completedQty < plannedQty.
 */
export async function recountWorkOrderFromFgStock(woId, currentUser) {
  const woRef = doc(db, COLLECTIONS.ORDERS, woId);
  const fgLogSnap = await getDocs(collection(db, COLLECTIONS.FG_LOG));

  const res = await runTransaction(db, async (tx) => {
    const woSnap = await tx.get(woRef);
    if (!woSnap.exists()) throw new Error(`Work Order ${woId} not found.`);
    const wo = woSnap.data();
    const woNum = wo.woNumber || wo.id;

    // Count net INwarded units belonging to this WO from FG log IN entries
    let builtQty = 0;
    for (const d of fgLogSnap.docs) {
      const l = d.data();
      if (
        (l.woNumber === woNum || l.referenceDoc === woNum) &&
        (l.direction === 'IN' || Number(l.qtyChange) > 0) &&
        (l.type === 'INWARD' || l.movementType === 'FG_INWARD')
      ) {
        builtQty += Math.abs(Number(l.qty ?? l.qtyChange ?? 0));
      }
    }

    const planned = Number(wo.plannedQty || 0);
    const nextStatus = builtQty < planned && wo.status === 'Completed' ? 'WIP' : wo.status;

    tx.update(woRef, {
      completedQty: builtQty,
      status: nextStatus,
      updatedAt: serverTimestamp(),
      updatedBy: currentUser.email,
    });

    return {
      woNumber: woNum,
      previousCompleted: Number(wo.completedQty || 0),
      completedQty: builtQty,
      previousStatus: wo.status,
      status: nextStatus,
    };
  });

  await logAuditEvent({
    action: 'WO_RECOUNTED',
    module: 'orders',
    performedBy: currentUser,
    docRef: `orders/${res.woNumber}`,
    previousStatus: res.previousStatus,
    newStatus: res.status,
    details: `Recounted ${res.woNumber}: ${res.previousCompleted} → ${res.completedQty}/${res.status}.`,
  });

  return res;
}

/**
 * Removes a wrongly inwarded serial (Round 4.7):
 * - Refused if serial ever went OUT in `fgLog` or `fgRetesting` status is OUT.
 * - Deletes from `fgLog` IN row, `fgStock`, `fgRetesting`.
 * - Recounts parent Work Order and reopens to `WIP` if short.
 * - Requires Admin (destructive deletion of mistakenly created IN record).
 */
export async function removeWronglyInwardedSerial({ serial, reason }, currentUser) {
  if (currentUser?.role !== 'admin') {
    throw new Error('Only Admin can remove a wrongly inwarded serial.');
  }
  const cleanSerial = String(serial || '').trim();
  const cleanReason = String(reason || '').trim();
  if (!cleanSerial) throw new Error('Serial is required.');
  if (!cleanReason) throw new Error('Reason is mandatory.');

  const [fgLogSnap, fgStockSnap] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.FG_LOG)),
    getDocs(collection(db, COLLECTIONS.FG_STOCK)),
  ]);

  // Refused if serial ever went OUT
  const wentOut = fgLogSnap.docs.find((d) => {
    const l = d.data();
    return (
      (l.direction === 'OUT' || Number(l.qtyChange) < 0) &&
      Array.isArray(l.serialNumbers) &&
      l.serialNumbers.includes(cleanSerial)
    );
  });
  if (wentOut) {
    throw new Error(
      `Cannot remove serial ${cleanSerial}: it went OUT on ${wentOut.data().referenceDoc || wentOut.id}. Use GDN Returns instead.`
    );
  }

  const inLogDoc = fgLogSnap.docs.find((d) => {
    const l = d.data();
    return (
      (l.direction === 'IN' || Number(l.qtyChange) > 0) &&
      Array.isArray(l.serialNumbers) &&
      l.serialNumbers.includes(cleanSerial)
    );
  });

  const stockDoc = fgStockSnap.docs.find((d) =>
    (d.data().serialNumbers || []).includes(cleanSerial)
  );

  const woId = inLogDoc?.data().woNumber || inLogDoc?.data().referenceDoc || null;

  await runTransaction(db, async (tx) => {
    const retRef = doc(db, COLLECTIONS.FG_RETESTING, cleanSerial);
    const retSnap = await tx.get(retRef);
    if (retSnap.exists() && retSnap.data().status === 'OUT') {
      throw new Error(`Cannot remove serial ${cleanSerial}: fgRetesting status is OUT.`);
    }

    let stockSnap = null;
    if (stockDoc) {
      stockSnap = await tx.get(doc(db, COLLECTIONS.FG_STOCK, stockDoc.id));
    }
    let logSnap = null;
    if (inLogDoc) {
      logSnap = await tx.get(doc(db, COLLECTIONS.FG_LOG, inLogDoc.id));
    }

    if (stockSnap?.exists()) {
      const st = stockSnap.data();
      const nextSerials = (st.serialNumbers || []).filter((s) => s !== cleanSerial);
      const nextQty = Math.max(0, Number(st.qty || 0) - 1);
      tx.update(stockSnap.ref, {
        serialNumbers: nextSerials,
        qty: nextQty,
        updatedAt: serverTimestamp(),
        updatedBy: currentUser.email,
      });
    }

    if (logSnap?.exists()) {
      const lg = logSnap.data();
      const remainingSerials = (lg.serialNumbers || []).filter((s) => s !== cleanSerial);
      if (remainingSerials.length === 0 && Number(lg.qty || lg.qtyChange || 0) <= 1) {
        tx.delete(logSnap.ref);
      } else {
        const nextLogQty = Math.max(0, Math.abs(Number(lg.qty ?? lg.qtyChange ?? 1)) - 1);
        tx.update(logSnap.ref, {
          serialNumbers: remainingSerials,
          qty: nextLogQty,
          qtyChange: nextLogQty,
          editedForSerialRemoval: true,
        });
      }
    }

    if (retSnap.exists()) {
      tx.delete(retRef);
    }
  });

  let woRecount = null;
  if (woId && woId !== 'OPENING-DEMO') {
    try {
      woRecount = await recountWorkOrderFromFgStock(woId, currentUser);
    } catch {
      // WO may not exist for opening stock
    }
  }

  await logAuditEvent({
    action: 'WRONG_SERIAL_REMOVED',
    module: 'fgRetesting',
    performedBy: currentUser,
    docRef: `fgRetesting/${cleanSerial}`,
    details: `Removed wrongly inwarded serial ${cleanSerial}. Reason: ${cleanReason}${woRecount ? `. Work order ${woRecount.woNumber} recounted (${woRecount.completedQty}, status ${woRecount.status}).` : ''}`,
  });

  return { serial: cleanSerial, woRecount };
}

export async function updateOrderSerialList(woId, serialList, currentUser) {
  const clean = Array.from(
    new Set(
      String(serialList || '')
        .split(/[\r\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
  await updateDoc(doc(db, COLLECTIONS.ORDERS, woId), {
    allowedSerials: clean,
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.email,
  });
  await logAuditEvent({
    action: 'WO_SERIAL_LIST_UPDATED',
    module: 'orders',
    performedBy: currentUser,
    docRef: `orders/${woId}`,
    details: `Updated Work Order ${woId} serial list (${clean.length} serials).`,
  });
  return clean;
}
