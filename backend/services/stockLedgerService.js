// =============================================================================
// Transactional Stock Movement Engine & Ledger Integrity Report (Rounds 1–5)
// =============================================================================
// Guarantees:
// - Every stock mutation writes BOTH the lot balance update AND the immutable
//   ledger entry (`rawLog` or `fgLog`) in ONE Firestore `runTransaction`.
// - Lot values are NEVER stored on `rawStock` or `fgStock` (computed on read).
// - Strict Movement Table compliance (nothing outside `ALLOWED_MOVEMENT_TYPES`).
// - Ledger Integrity Check verifies `lot.qty === sum(IN) - sum(OUT)` for every lot
//   and ensures no cost action ever changed a lot quantity.
// =============================================================================

import { collection, doc, getDocs } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { ALLOWED_MOVEMENT_TYPES, MOVEMENT_TYPES } from './productionStatuses';

export function sanitizeIdSegment(val, fallback = 'NA') {
  const cleaned = String(val || fallback)
    .trim()
    .replace(/\//g, '-')
    .replace(/~/g, '-');
  return cleaned || fallback;
}

/**
 * Production `rawStock` document ID: `item~grn~bin` (Round 1 Item 2).
 */
export function makeRawLotId(itemCode, grnNumber, bin) {
  const item = sanitizeIdSegment(String(itemCode || '').toUpperCase(), 'ITEM');
  const grn = sanitizeIdSegment(String(grnNumber || 'OB-NA').toUpperCase(), 'OB-NA');
  const binSafe = sanitizeIdSegment(bin, 'BIN');
  return `${item}~${grn}~${binSafe}`;
}

/**
 * Production `fgStock` document ID: `item~lot~bin`.
 */
export function makeFgLotId(itemCode, lot, bin) {
  const item = sanitizeIdSegment(String(itemCode || '').toUpperCase(), 'FG');
  const lotSafe = sanitizeIdSegment(String(lot || 'LOT').toUpperCase(), 'LOT');
  const binSafe = sanitizeIdSegment(bin, 'FG-01');
  return `${item}~${lotSafe}~${binSafe}`;
}

/**
 * Production `mrItems` document ID: `MR-number~line` (Round 1 Item 2).
 */
export function makeMrItemId(mrNumber, lineNumber) {
  return `${String(mrNumber || '').trim()}~${Number(lineNumber || 1)}`;
}

/**
 * Production `gdn` line ID: `GD-NNNN-Ln` (Round 1 Item 2).
 */
export function makeGdnLineId(gdnNumber, lineIndex) {
  return `${String(gdnNumber || '').trim()}-L${Number(lineIndex || 1)}`;
}

/**
 * Validates and applies ONE transactional stock movement inside an open Firestore tx.
 * IMPORTANT: If caller already performed `tx.get(lotRef)`, pass `preReadSnap` so
 * all Firestore reads happen strictly before any writes inside `runTransaction`.
 */
export async function applyStockMovementInTx(
  tx,
  {
    scope = 'raw', // 'raw' | 'fg'
    lotId,
    preReadSnap = null,
    lotInitData = {},
    direction, // 'IN' | 'OUT'
    movementType,
    subType = null,
    qty,
    location = '',
    referenceDoc = '',
    referenceLineId = null,
    woNumber = null,
    grnNumber = null,
    serialNumbers = null, // array for FG IN/OUT
    unitCostSnapshot = null, // ONLY copied into ledger for audit/reference; never written as stored lot value on stock
    performedBy,
    timestamp,
    notes = '',
    customLogId = null,
  }
) {
  if (!['IN', 'OUT'].includes(direction)) {
    throw new Error(`Invalid stock movement direction "${direction}".`);
  }
  if (!ALLOWED_MOVEMENT_TYPES.includes(movementType)) {
    throw new Error(`Movement type "${movementType}" is outside the production movement table.`);
  }
  if (movementType === MOVEMENT_TYPES.REJECTION_RETURN) {
    throw new Error('REJECTION_RETURN writes to rejected register only and never moves stock.');
  }

  const moveQty = Number(qty);
  if (Number.isNaN(moveQty) || moveQty <= 0) {
    throw new Error(`Movement quantity must be greater than 0 (received ${qty}).`);
  }

  const stockCol = scope === 'fg' ? COLLECTIONS.FG_STOCK : COLLECTIONS.RAW_STOCK;
  const logCol = scope === 'fg' ? COLLECTIONS.FG_LOG : COLLECTIONS.RAW_LOG;

  const lotRef = doc(db, stockCol, lotId);
  const lotSnap = preReadSnap || (await tx.get(lotRef));
  const currentData = lotSnap.exists() ? lotSnap.data() : { ...lotInitData, qty: 0 };

  const currentQty = Number(currentData.qty || 0);
  const delta = direction === 'IN' ? moveQty : -moveQty;
  const balanceAfter = Number((currentQty + delta).toFixed(4));

  if (balanceAfter < 0) {
    throw new Error(
      `Insufficient stock on lot ${lotId}: available ${currentQty}, requested ${moveQty}.`
    );
  }

  const nextLotPayload = {
    ...currentData,
    itemCode: currentData.itemCode || lotInitData.itemCode || '',
    description: currentData.description || lotInitData.description || '',
    uom: currentData.uom || lotInitData.uom || 'NOS',
    grnNumber: currentData.grnNumber || grnNumber || lotInitData.grnNumber || currentData.sourceGrn || '',
    sourceGrn: currentData.sourceGrn || grnNumber || lotInitData.sourceGrn || currentData.grnNumber || '',
    batch: currentData.batch || lotInitData.batch || '',
    lot: currentData.lot || lotInitData.lot || currentData.batch || '',
    bin: currentData.bin || lotInitData.bin || location || 'DEFAULT',
    qty: balanceAfter,
    updatedAt: timestamp,
    updatedBy: performedBy?.email || 'system',
  };

  if (!lotSnap.exists()) {
    nextLotPayload.createdAt = timestamp;
    nextLotPayload.createdBy = performedBy?.email || 'system';
  }

  // Strictly enforce "Lot value is never stored" (Round 2 Item 2)
  delete nextLotPayload.totalValue;
  delete nextLotPayload.lotValue;
  delete nextLotPayload.storedValue;

  if (scope === 'fg') {
    const existingSerials = Array.isArray(currentData.serialNumbers)
      ? [...currentData.serialNumbers]
      : [];
    const reqSerials = Array.isArray(serialNumbers) ? serialNumbers.filter(Boolean) : [];

    if (direction === 'IN' && reqSerials.length > 0) {
      const merged = new Set(existingSerials);
      reqSerials.forEach((s) => merged.add(s));
      nextLotPayload.serialNumbers = Array.from(merged);
    } else if (direction === 'OUT' && reqSerials.length > 0) {
      const existingSet = new Set(existingSerials);
      const missing = reqSerials.filter((s) => !existingSet.has(s));
      if (missing.length > 0) {
        throw new Error(
          `Serial integrity error: serial(s) ${missing.join(', ')} are not present in FG lot ${lotId}.`
        );
      }
      const removeSet = new Set(reqSerials);
      nextLotPayload.serialNumbers = existingSerials.filter((s) => !removeSet.has(s));
      if (nextLotPayload.serialNumbers.length !== balanceAfter) {
        throw new Error(
          `Serial count mismatch on FG lot ${lotId}: ${nextLotPayload.serialNumbers.length} serials vs ${balanceAfter} qty.`
        );
      }
    }
  }

  const logRef = customLogId
    ? doc(db, logCol, customLogId)
    : doc(collection(db, logCol));

  const logPayload = {
    ledgerScope: scope,
    lotId,
    itemCode: nextLotPayload.itemCode,
    description: nextLotPayload.description,
    uom: nextLotPayload.uom,
    grnNumber: nextLotPayload.grnNumber || null,
    batch: nextLotPayload.batch || null,
    lot: nextLotPayload.lot || null,
    bin: nextLotPayload.bin || null,
    movementType,
    type: subType || movementType,
    direction,
    qty: moveQty,
    qtyChange: delta,
    balanceBefore: currentQty,
    balanceAfter,
    location: location || nextLotPayload.bin || '',
    referenceDoc: referenceDoc || null,
    referenceLineId: referenceLineId || null,
    woNumber: woNumber || null,
    serialNumbers: Array.isArray(serialNumbers) ? serialNumbers : [],
    unitCostSnapshot: unitCostSnapshot !== null && unitCostSnapshot !== undefined ? Number(unitCostSnapshot) : null,
    notes: notes || '',
    createdAt: timestamp,
    performedBy: performedBy
      ? {
          uid: performedBy.uid,
          email: performedBy.email,
          displayName: performedBy.displayName || performedBy.email,
          role: performedBy.role || 'unknown',
        }
      : { uid: 'system', email: 'system', displayName: 'System', role: 'admin' },
  };

  tx.set(lotRef, nextLotPayload, { merge: false });
  tx.set(logRef, logPayload);

  return {
    lotId,
    logId: logRef.id,
    balanceBefore: currentQty,
    balanceAfter,
    nextLot: nextLotPayload,
    logEntry: logPayload,
  };
}

/**
 * Generates the Live Ledger Integrity Report (Round 1 Item 4 & Round 2 Item 8).
 * Invariant checked across EVERY raw and FG lot:
 *   lot.qty === sum(IN in ledger) - sum(OUT in ledger)
 * Also checks:
 *   - No orphan ledger lot IDs (unless explicitly zero-balanced)
 *   - No ledger row outside `ALLOWED_MOVEMENT_TYPES`
 *   - No GRN costHistory entry ever coincided with a lot quantity change
 *   - No FG lot has serialNumbers.length !== lot.qty
 */
export function computeLedgerIntegrity({
  rawStock = [],
  rawLog = [],
  fgStock = [],
  fgLog = [],
  grnList = [],
  auditLogs = [],
}) {
  const rawByLot = new Map();
  const fgByLot = new Map();
  const invalidMovements = [];
  const costingViolations = [];

  for (const row of rawLog) {
    if (row.movementType && !ALLOWED_MOVEMENT_TYPES.includes(row.movementType)) {
      invalidMovements.push({
        collection: COLLECTIONS.RAW_LOG,
        docPath: `${COLLECTIONS.RAW_LOG}/${row.id}`,
        movementType: row.movementType,
        reason: `Unrecognized movementType "${row.movementType}" outside movement table.`,
      });
    }
    const key =
      row.lotId ||
      makeRawLotId(
        row.itemCode,
        row.grnNumber || row.sourceGrn || row.referenceDoc || row.batch,
        row.bin
      );
    const cur = rawByLot.get(key) || { inQty: 0, outQty: 0, rows: 0 };
    if (row.direction === 'IN' || Number(row.qtyChange) > 0) {
      cur.inQty += Math.abs(Number(row.qty ?? row.qtyChange ?? 0));
    } else if (row.direction === 'OUT' || Number(row.qtyChange) < 0) {
      cur.outQty += Math.abs(Number(row.qty ?? row.qtyChange ?? 0));
    }
    cur.rows += 1;
    rawByLot.set(key, cur);
  }

  for (const row of fgLog) {
    if (row.movementType && !ALLOWED_MOVEMENT_TYPES.includes(row.movementType)) {
      invalidMovements.push({
        collection: COLLECTIONS.FG_LOG,
        docPath: `${COLLECTIONS.FG_LOG}/${row.id}`,
        movementType: row.movementType,
        reason: `Unrecognized movementType "${row.movementType}" outside movement table.`,
      });
    }
    const key = row.lotId || makeFgLotId(row.itemCode, row.lot, row.bin);
    const cur = fgByLot.get(key) || { inQty: 0, outQty: 0, rows: 0 };
    if (row.direction === 'IN' || Number(row.qtyChange) > 0) {
      cur.inQty += Math.abs(Number(row.qty ?? row.qtyChange ?? 0));
    } else if (row.direction === 'OUT' || Number(row.qtyChange) < 0) {
      cur.outQty += Math.abs(Number(row.qty ?? row.qtyChange ?? 0));
    }
    cur.rows += 1;
    fgByLot.set(key, cur);
  }

  const rawDrift = [];
  const rawLotIds = new Set();
  for (const lot of rawStock) {
    rawLotIds.add(lot.id);
    const ledger = rawByLot.get(lot.id) || { inQty: 0, outQty: 0, rows: 0 };
    const netLedger = Number((ledger.inQty - ledger.outQty).toFixed(4));
    const lotQty = Number(lot.qty || 0);
    const diff = Number((lotQty - netLedger).toFixed(4));
    if (Math.abs(diff) > 0.0001) {
      rawDrift.push({
        scope: 'rawStock',
        lotId: lot.id,
        itemCode: lot.itemCode,
        grnNumber: lot.grnNumber || lot.sourceGrn || '',
        bin: lot.bin,
        lotQty,
        sumIn: Number(ledger.inQty.toFixed(4)),
        sumOut: Number(ledger.outQty.toFixed(4)),
        expectedQty: netLedger,
        diff,
        docPath: `${COLLECTIONS.RAW_STOCK}/${lot.id}`,
        reason: `Raw lot ${lot.id} balance is ${lotQty}, but ledger IN (${ledger.inQty}) - OUT (${ledger.outQty}) = ${netLedger}.`,
      });
    }
  }

  const fgDrift = [];
  const fgLotIds = new Set();
  for (const lot of fgStock) {
    fgLotIds.add(lot.id);
    const ledger = fgByLot.get(lot.id) || { inQty: 0, outQty: 0, rows: 0 };
    const netLedger = Number((ledger.inQty - ledger.outQty).toFixed(4));
    const lotQty = Number(lot.qty || 0);
    const diff = Number((lotQty - netLedger).toFixed(4));
    const serialCount = Array.isArray(lot.serialNumbers) ? lot.serialNumbers.length : 0;
    if (Math.abs(diff) > 0.0001 || serialCount !== lotQty) {
      fgDrift.push({
        scope: 'fgStock',
        lotId: lot.id,
        itemCode: lot.itemCode,
        lot: lot.lot,
        bin: lot.bin,
        lotQty,
        sumIn: Number(ledger.inQty.toFixed(4)),
        sumOut: Number(ledger.outQty.toFixed(4)),
        expectedQty: netLedger,
        diff,
        serialCount,
        docPath: `${COLLECTIONS.FG_STOCK}/${lot.id}`,
        reason:
          Math.abs(diff) > 0.0001
            ? `FG lot ${lot.id} balance is ${lotQty}, but fgLog IN (${ledger.inQty}) - OUT (${ledger.outQty}) = ${netLedger}.`
            : `FG lot ${lot.id} has qty ${lotQty} but ${serialCount} serial number(s).`,
      });
    }
  }

  const orphanLedgers = [];
  for (const [lotId, ledger] of rawByLot.entries()) {
    const net = Number((ledger.inQty - ledger.outQty).toFixed(4));
    if (!rawLotIds.has(lotId) && Math.abs(net) > 0.0001) {
      orphanLedgers.push({
        scope: 'rawLog',
        lotId,
        expectedQty: net,
        reason: `rawLog references missing rawStock lot ${lotId} with non-zero balance ${net}.`,
      });
    }
  }
  for (const [lotId, ledger] of fgByLot.entries()) {
    const net = Number((ledger.inQty - ledger.outQty).toFixed(4));
    if (!fgLotIds.has(lotId) && Math.abs(net) > 0.0001) {
      orphanLedgers.push({
        scope: 'fgLog',
        lotId,
        expectedQty: net,
        reason: `fgLog references missing fgStock lot ${lotId} with non-zero balance ${net}.`,
      });
    }
  }

  // Round 2 Item 8: Fail loudly if any cost action touched quantity or created ledger entries
  for (const g of grnList) {
    for (const h of g.costHistory || []) {
      if (Number(h.qtyDelta || 0) !== 0 || h.stockMoved === true) {
        costingViolations.push({
          docPath: `${COLLECTIONS.GRN}/${g.id}`,
          reason: `Cost update on ${g.id} by ${h.by || 'unknown'} recorded a non-zero quantity mutation.`,
        });
      }
    }
  }
  for (const log of [...rawLog, ...fgLog]) {
    if (/COST/i.test(String(log.movementType || log.type || ''))) {
      costingViolations.push({
        docPath: `${log.ledgerScope === 'fg' ? COLLECTIONS.FG_LOG : COLLECTIONS.RAW_LOG}/${log.id}`,
        reason: `Stock ledger entry ${log.id} has a costing movement type "${log.movementType || log.type}".`,
      });
    }
  }
  for (const a of auditLogs) {
    if (
      ['GRN_COST_UPDATED', 'PO_COST_UPDATED', 'OB_COST_UPDATED'].includes(a.action) &&
      Number(a.qtyDelta || 0) !== 0
    ) {
      costingViolations.push({
        docPath: `auditLogs/${a.id}`,
        reason: `Costing audit ${a.action} reported non-zero quantity delta ${a.qtyDelta}.`,
      });
    }
  }

  const allDrift = [...rawDrift, ...fgDrift];
  return {
    totalRawLots: rawStock.length,
    totalFgLots: fgStock.length,
    rawLogCount: rawLog.length,
    fgLogCount: fgLog.length,
    driftRows: allDrift,
    orphanLedgers,
    invalidMovements,
    costingViolations,
    passed:
      allDrift.length === 0 &&
      orphanLedgers.length === 0 &&
      invalidMovements.length === 0 &&
      costingViolations.length === 0,
    checkedAt: new Date().toISOString(),
  };
}

export async function generateLedgerIntegrityReport() {
  const [rawStockSnap, rawLogSnap, fgStockSnap, fgLogSnap, grnSnap] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.RAW_STOCK)),
    getDocs(collection(db, COLLECTIONS.RAW_LOG)),
    getDocs(collection(db, COLLECTIONS.FG_STOCK)),
    getDocs(collection(db, COLLECTIONS.FG_LOG)),
    getDocs(collection(db, COLLECTIONS.GRN)),
  ]);

  return computeLedgerIntegrity({
    rawStock: rawStockSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    rawLog: rawLogSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    fgStock: fgStockSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    fgLog: fgLogSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    grnList: grnSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
  });
}
