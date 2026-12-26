// =============================================================================
// Raw Material Inventory & Ledger Service (Production Aligned)
// =============================================================================
// - Canonical rawStock document ID: `item~grn~bin` (`makeRawLotId`).
// - Every inward and direct outward runs via `applyStockMovementInTx` so lot
//   balance and `rawLog` ALWAYS move together inside one Firestore transaction.
// - Lot values are NEVER stored on `rawStock`; computed on read from GRN unitCost.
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
import { normalizeIqcRecord } from './iqcService';
import { applyStockMovementInTx, makeRawLotId } from './stockLedgerService';
import { MOVEMENT_TYPES } from './productionStatuses';
import { logAuditEvent } from './auditService';

export function makeStockDocId(itemCode, grnOrBatch, bin) {
  return makeRawLotId(itemCode, grnOrBatch, bin);
}

export async function listRawStock() {
  const q = query(collection(db, COLLECTIONS.RAW_STOCK), orderBy('itemCode', 'asc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function listRawLog(maxRows = 150) {
  const q = query(
    collection(db, COLLECTIONS.RAW_LOG),
    orderBy('timestamp', 'desc'),
    limit(maxRows)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/**
 * Inward all IQC-accepted quantities into Raw Material Stock (`rawStock`),
 * write RAW_INWARD ledger records into `rawLog`, and update both `iqc` and `grn`
 * atomically inside one transaction.
 */
export async function inwardFromIqc({ iqcId, allocations, notes = '' }, currentUser) {
  if (!iqcId) throw new Error('Select a Pending Inward IQC record.');
  if (!Array.isArray(allocations) || allocations.length === 0) {
    throw new Error('No accepted items available to inward.');
  }

  const allocByCode = {};
  for (const row of allocations) {
    const batch = String(row.batch || '').trim().toUpperCase();
    const bin = String(row.bin || '').trim().toUpperCase();
    if (!batch) throw new Error(`Batch number is required for ${row.itemCode}.`);
    if (!bin) throw new Error(`Storage bin is required for ${row.itemCode}.`);
    allocByCode[row.itemCode] = { batch, bin };
  }

  const now = serverTimestamp();

  const result = await runTransaction(db, async (tx) => {
    const iqcRef = doc(db, COLLECTIONS.IQC, iqcId);
    const iqcSnap = await tx.get(iqcRef);
    if (!iqcSnap.exists()) {
      throw new Error('IQC record not found.');
    }

    const iqc = normalizeIqcRecord({ id: iqcSnap.id, ...iqcSnap.data() });
    if (iqc.inwardStatus !== 'Pending Inward') {
      throw new Error(`${iqc.iqcNumber} is already "${iqc.inwardStatus}" — cannot double inward.`);
    }

    const eligibleLines = iqc.items.filter((l) => l.acceptedQty > 0);
    if (eligibleLines.length === 0) {
      throw new Error(`${iqc.iqcNumber} has zero accepted quantity to inward.`);
    }

    const grnKey = iqc.grnId || iqc.grnNumber || iqc.id;
    const grnRef = doc(db, COLLECTIONS.GRN, grnKey);
    const grnSnap = await tx.get(grnRef);
    const grnData = grnSnap.exists() ? grnSnap.data() : {};

    const stockReads = [];
    for (const line of eligibleLines) {
      const alloc = allocByCode[line.itemCode];
      if (!alloc) {
        throw new Error(`Missing batch/bin allocation for ${line.itemCode}.`);
      }
      const stockId = makeRawLotId(line.itemCode, grnKey, alloc.bin);
      const stockRef = doc(db, COLLECTIONS.RAW_STOCK, stockId);
      const stockSnap = await tx.get(stockRef);
      stockReads.push({ line, alloc, stockId, stockRef, stockSnap });
    }

    let totalInwarded = 0;
    const inwardSummary = [];

    for (const entry of stockReads) {
      const { line, alloc, stockId, stockSnap } = entry;
      totalInwarded += line.acceptedQty;

      await applyStockMovementInTx(tx, {
        scope: 'raw',
        lotId: stockId,
        preReadSnap: stockSnap,
        lotInitData: {
          itemCode: line.itemCode,
          description: line.description,
          uom: line.uom,
          grnNumber: grnKey,
          sourceGrn: grnKey,
          sourceIqc: iqc.iqcNumber,
          batch: alloc.batch,
          bin: alloc.bin,
        },
        direction: 'IN',
        movementType: MOVEMENT_TYPES.RAW_INWARD,
        subType: 'INWARD',
        qty: line.acceptedQty,
        location: alloc.bin,
        referenceDoc: grnKey,
        grnNumber: grnKey,
        unitCostSnapshot: Number(grnData.unitCost || 0),
        performedBy: currentUser,
        timestamp: now,
        notes: String(notes || '').trim() || `Raw material inward from ${grnKey}`,
      });

      inwardSummary.push(`${line.itemCode}: +${line.acceptedQty} ${line.uom} → ${alloc.bin}`);
    }

    const updatedIqcItems = iqc.items.map((l) => ({
      ...l,
      inwardedQty: l.acceptedQty,
      batch: allocByCode[l.itemCode]?.batch || l.batch || '',
      bin: allocByCode[l.itemCode]?.bin || l.bin || '',
    }));

    tx.update(iqcRef, {
      items: updatedIqcItems,
      status: 'Closed',
      iqcStatus: 'Completed',
      inwardStatus: 'Inwarded',
      stockImpacted: true,
      inwardNotes: String(notes || '').trim(),
      inwardedBy: currentUser.email,
      inwardedAt: now,
      updatedAt: now,
    });

    if (grnSnap.exists()) {
      const updatedGrnItems = Array.isArray(grnData.items)
        ? grnData.items.map((gl) => ({ ...gl, iqcStatus: 'Inwarded', inwardedQty: gl.acceptedQty ?? gl.receivedQty }))
        : grnData.items;

      tx.update(grnRef, {
        items: updatedGrnItems,
        status: 'Inwarded',
        iqcStatus: 'Inwarded',
        iqcNumber: grnKey,
        stockImpacted: true,
        updatedAt: now,
        updatedBy: currentUser.email,
      });
    }

    return {
      iqcNumber: iqc.iqcNumber,
      grnNumber: grnKey,
      totalInwarded,
      inwardSummary,
    };
  });

  await logAuditEvent({
    action: 'RAW_INWARD',
    module: 'rawStock',
    performedBy: currentUser,
    docRef: `grn/${result.grnNumber}`,
    previousStatus: 'Pending Inward',
    newStatus: 'Inwarded',
    details: `Inwarded ${result.totalInwarded} accepted units (${result.inwardSummary.join('; ')}).`,
  });

  return result;
}

/**
 * Direct Outward (`DIRECT_OUTWARD` - OUT in movement table).
 */
export async function directRawOutward({ lotId, qty, destination, reason }, currentUser) {
  const moveQty = Number(qty);
  if (Number.isNaN(moveQty) || moveQty <= 0) {
    throw new Error('Outward quantity must be greater than 0.');
  }
  const dest = String(destination || '').trim();
  const cleanReason = String(reason || '').trim();
  if (!dest || !cleanReason) {
    throw new Error('Destination and reason are mandatory for direct outward.');
  }

  const lotRef = doc(db, COLLECTIONS.RAW_STOCK, lotId);
  const res = await runTransaction(db, async (tx) => {
    const lotSnap = await tx.get(lotRef);
    if (!lotSnap.exists()) throw new Error(`Raw lot ${lotId} not found.`);
    const d = lotSnap.data();

    return applyStockMovementInTx(tx, {
      scope: 'raw',
      lotId,
      preReadSnap: lotSnap,
      direction: 'OUT',
      movementType: MOVEMENT_TYPES.DIRECT_OUTWARD,
      subType: 'DIRECT_OUTWARD',
      qty: moveQty,
      location: dest,
      referenceDoc: `DIRECT-${new Date().toISOString().slice(0, 10)}`,
      grnNumber: d.grnNumber || d.sourceGrn || null,
      performedBy: currentUser,
      timestamp: serverTimestamp(),
      notes: `Direct outward to ${dest}: ${cleanReason}`,
    });
  });

  await logAuditEvent({
    action: 'DIRECT_RAW_OUTWARD',
    module: 'rawStock',
    performedBy: currentUser,
    docRef: `rawStock/${lotId}`,
    details: `Direct outward of ${moveQty} unit(s) from ${lotId} to ${dest}. Reason: ${cleanReason}`,
  });

  return res;
}
