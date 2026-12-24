// =============================================================================
// Raw Material Inventory & Ledger Service
// =============================================================================
// CRITICAL BUSINESS RULES:
// - Rule #3: Raw Material Inward increases `rawStock` (from IQC accepted qty).
// - Section 5.2: Atomically updates BOTH `iqc` and linked `grn` (setting
//   grn.status='Inwarded', grn.stockImpacted=true, grn.items[].iqcStatus='Completed').
// - Rule #8: Stock can never become negative.
// - Rule #9 & #10: Every stock movement creates an entry in `rawLog`.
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
import { logAuditEvent } from './auditService';

export function makeStockDocId(itemCode, batch, bin) {
  const clean = (v) => String(v || '').trim().toUpperCase().replace(/[^A-Z0-9-]+/g, '-');
  return `RS-${clean(itemCode)}-${clean(batch)}-${clean(bin)}`;
}

export async function listRawStock() {
  const q = query(collection(db, COLLECTIONS.RAW_STOCK), orderBy('itemCode', 'asc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function listRawLog(maxRows = 100) {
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
 * write ledger records into `rawLog`, and update both `iqc` and `grn` in one
 * atomic Firestore transaction.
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
    // 1. Read IQC document first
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

    // 2. Read ALL target rawStock docs before any writes
    const stockReads = [];
    for (const line of eligibleLines) {
      const alloc = allocByCode[line.itemCode];
      if (!alloc) {
        throw new Error(`Missing batch/bin allocation for ${line.itemCode}.`);
      }
      const stockId = makeStockDocId(line.itemCode, alloc.batch, alloc.bin);
      const stockRef = doc(db, COLLECTIONS.RAW_STOCK, stockId);
      const stockSnap = await tx.get(stockRef);
      stockReads.push({ line, alloc, stockId, stockRef, stockSnap });
    }

    // Read linked GRN so we can standardize status, stockImpacted, and line iqcStatus
    let grnRef = null;
    let grnSnap = null;
    if (iqc.grnId || iqc.grnNumber) {
      grnRef = doc(db, COLLECTIONS.GRN, iqc.grnId || iqc.grnNumber);
      grnSnap = await tx.get(grnRef);
    }

    // 3. ALL writes
    let totalInwarded = 0;
    const inwardSummary = [];

    for (const entry of stockReads) {
      const { line, alloc, stockRef, stockSnap } = entry;
      const qtyBefore = stockSnap.exists() ? Number(stockSnap.data().qty || 0) : 0;
      const qtyAfter = qtyBefore + line.acceptedQty;
      totalInwarded += line.acceptedQty;

      if (stockSnap.exists()) {
        tx.update(stockRef, {
          qty: qtyAfter,
          updatedAt: now,
          updatedBy: currentUser.email,
        });
      } else {
        tx.set(stockRef, {
          itemCode: line.itemCode,
          description: line.description,
          batch: alloc.batch,
          bin: alloc.bin,
          qty: qtyAfter,
          uom: line.uom,
          sourceIqc: iqc.iqcNumber,
          sourceGrn: iqc.grnNumber || '',
          createdAt: now,
          updatedAt: now,
          createdBy: currentUser.email,
        });
      }

      const logRef = doc(collection(db, COLLECTIONS.RAW_LOG));
      tx.set(logRef, {
        itemCode: line.itemCode,
        description: line.description,
        batch: alloc.batch,
        bin: alloc.bin,
        uom: line.uom,
        type: 'INWARD',
        qtyChange: line.acceptedQty,
        balanceBefore: qtyBefore,
        balanceAfter: qtyAfter,
        referenceDoc: iqc.iqcNumber,
        grnNumber: iqc.grnNumber || '',
        reason: String(notes || '').trim() || `Raw material inward from ${iqc.iqcNumber}`,
        performedBy: currentUser.email,
        timestamp: now,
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
      status: 'Completed',
      iqcStatus: 'Completed',
      inwardStatus: 'Inwarded',
      stockImpacted: true,
      inwardNotes: String(notes || '').trim(),
      inwardedBy: currentUser.email,
      inwardedAt: now,
      updatedAt: now,
    });

    if (grnRef && grnSnap?.exists()) {
      const grnData = grnSnap.data();
      const updatedGrnItems = Array.isArray(grnData.items)
        ? grnData.items.map((gl) => ({ ...gl, iqcStatus: 'Completed' }))
        : grnData.items;

      tx.update(grnRef, {
        items: updatedGrnItems,
        status: 'Inwarded',
        iqcStatus: 'Completed',
        iqcNumber: iqc.iqcNumber,
        stockImpacted: true,
        updatedAt: now,
        updatedBy: currentUser.email,
      });
    }

    return {
      iqcNumber: iqc.iqcNumber,
      grnNumber: iqc.grnNumber || '',
      totalInwarded,
      inwardSummary,
    };
  });

  await logAuditEvent({
    action: 'RAW_MATERIAL_INWARD',
    module: 'raw-stock',
    performedBy: currentUser,
    docRef: `iqc/${result.iqcNumber}`,
    previousStatus: 'Pending Inward',
    newStatus: 'Inwarded',
    details: `Inwarded ${result.totalInwarded} units into rawStock (${result.inwardSummary.join('; ')}). Updated linked GRN & rawLog.`,
  });

  return result;
}
