// =============================================================================
// Admin Diagnostics, Full Reset Demo Data (Section 2) & Audited Data Repairs (Section 4)
// =============================================================================

import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { extractDocSequence } from './counterService';
import { extractSerialSequence } from './fgService';
import { evaluateDiagnostics, runFullDiagnostics } from './diagnosticsService';
import { buildSeedDataset, SEED_VERSION } from './seedService';
import { logAuditEvent } from './auditService';

export async function listAllUsers() {
  const snap = await getDocs(collection(db, COLLECTIONS.USERS));
  return snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
}

export async function updateUserRoleAndStatus(targetUser, { role, active }, currentUser) {
  if (!targetUser?.uid) throw new Error('Invalid user.');
  await updateDoc(doc(db, COLLECTIONS.USERS, targetUser.uid), {
    role,
    active: Boolean(active),
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.email,
  });

  await logAuditEvent({
    action: 'USER_ROLE_UPDATED',
    module: 'admin',
    performedBy: currentUser,
    docRef: `users/${targetUser.uid}`,
    previousStatus: `${targetUser.role}/${targetUser.active ? 'active' : 'inactive'}`,
    newStatus: `${role}/${active ? 'active' : 'inactive'}`,
    details: `Updated ${targetUser.email} role to "${role}" and active=${Boolean(active)}.`,
  });
}

export async function listCounters() {
  const snap = await getDocs(collection(db, COLLECTIONS.COUNTERS));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function listAuditLogs(maxRows = 100) {
  const q = query(
    collection(db, COLLECTIONS.AUDIT_LOGS),
    orderBy('timestamp', 'desc'),
    limit(maxRows)
  );
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function browseCollection(collectionName, maxRows = 50) {
  const valid = Object.values(COLLECTIONS);
  if (!valid.includes(collectionName)) {
    throw new Error(`Unknown collection: ${collectionName}`);
  }
  const q = query(collection(db, collectionName), limit(maxRows));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function runStockReconciliation() {
  return runFullDiagnostics();
}

/**
 * Helper to execute an arbitrary array of Firestore operations in safe chunks
 * of <= 450 operations per batch (below Firestore's 500-op hard limit).
 */
async function commitInChunks(ops) {
  const CHUNK_SIZE = 420;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const batch = writeBatch(db);
    const slice = ops.slice(i, i + CHUNK_SIZE);
    for (const op of slice) {
      if (op.type === 'delete') batch.delete(op.ref);
      else if (op.type === 'set') batch.set(op.ref, op.data);
      else if (op.type === 'update') batch.update(op.ref, op.data);
    }
    await batch.commit();
  }
}

/**
 * Section 2 — Complete, Verified Reset Demo Data:
 * 1. Stages the full reset dataset in memory & computes max counters.
 * 2. Runs full diagnostics BEFORE deleting or writing anything; aborts cleanly
 *    without modifying Firestore if any finding exists.
 * 3. Deletes ALL docs across all 16 business + ledger collections (including
 *    user-created docs without `isDemoData`) and `meta`.
 * 4. Writes fresh seeded docs, opening `rawLog`/`fgLog`, synced `counters`,
 *    and `meta/seedVersion`.
 * 5. Writes one `DEMO_DATA_RESET` audit entry with deleted counts & counter diff.
 */
export async function resetMutableDemoData(currentUser) {
  const resetCollections = [
    COLLECTIONS.SUPPLIERS,
    COLLECTIONS.ITEMS,
    COLLECTIONS.BOMS,
    COLLECTIONS.PURCHASE_ORDERS,
    COLLECTIONS.GRN,
    COLLECTIONS.IQC,
    COLLECTIONS.REJECTIONS,
    COLLECTIONS.RAW_STOCK,
    COLLECTIONS.RAW_LOG,
    COLLECTIONS.PRODUCTION_ORDERS,
    COLLECTIONS.MR,
    COLLECTIONS.MR_ITEMS,
    COLLECTIONS.FG_STOCK,
    COLLECTIONS.FG_LOG,
    COLLECTIONS.SALES_DISPATCH,
    COLLECTIONS.GDN,
    COLLECTIONS.META,
  ];

  // 1. Build staged target dataset in memory
  const now = serverTimestamp();
  const staged = buildSeedDataset(currentUser.email, now);

  // Compute exact max sequence numbers present in staged dataset (2.2)
  const maxSeqFor = (prefix, docs, field) =>
    docs.reduce((max, d) => Math.max(max, extractDocSequence(d[field] || d.id, prefix)), 0);

  let maxSerial = 0;
  for (const row of staged.fgStock) {
    for (const sn of row.serialNumbers || []) {
      maxSerial = Math.max(maxSerial, extractSerialSequence(sn));
    }
  }

  const counterTargets = {
    PO: Math.max(3, maxSeqFor('PO', staged.purchaseOrders, 'poNumber')),
    GR: Math.max(2, maxSeqFor('GR', staged.grn, 'grnNumber')),
    IQC: Math.max(1, maxSeqFor('IQC', staged.iqc, 'iqcNumber')),
    REJ: Math.max(1, maxSeqFor('REJ', staged.rejections.filter((r) => r.id.startsWith('REJ-')), 'rejectionNumber')),
    RET: Math.max(0, maxSeqFor('RET', staged.rejections.filter((r) => r.id.startsWith('RET-')), 'rejectionNumber')),
    WO: Math.max(1, maxSeqFor('WO', staged.productionOrders, 'woNumber')),
    MR: Math.max(1, maxSeqFor('MR', staged.mr, 'mrNumber')),
    DSP: Math.max(1, maxSeqFor('DSP', staged.salesDispatch, 'dispatchNumber')),
    GD: Math.max(0, maxSeqFor('GD', staged.gdn, 'gdnNumber')),
    FG_SERIAL: Math.max(14, maxSerial),
  };

  staged.counters = Object.entries(counterTargets).map(([id, current]) => ({
    id,
    prefix: id,
    current,
    updatedAt: now,
  }));

  // 2. Run diagnostics BEFORE writing anything to Firestore (Section 2.3)
  const preCheck = evaluateDiagnostics(staged);
  if (preCheck.issues.length > 0) {
    const err = new Error('Reset aborted: the dataset would not reconcile. Nothing was changed.');
    err.code = 'RESET_DIAGNOSTICS_FAILED';
    err.issues = preCheck.issues;
    throw err;
  }

  // 3. Snapshot current docs & counters for cleanup and audit trail
  const [counterSnaps, ...colSnaps] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.COUNTERS)),
    ...resetCollections.map((c) => getDocs(collection(db, c))),
  ]);

  const countersBefore = {};
  counterSnaps.docs.forEach((d) => {
    countersBefore[d.id] = Number(d.data().current || 0);
  });

  const deletedPerCollection = {};
  const deleteOps = [];
  resetCollections.forEach((colName, idx) => {
    const snap = colSnaps[idx];
    deletedPerCollection[colName] = snap.size;
    snap.docs.forEach((d) => {
      deleteOps.push({ type: 'delete', ref: d.ref });
    });
  });

  // 4. Execute deletes, then write fresh seeded dataset
  if (deleteOps.length > 0) {
    await commitInChunks(deleteOps);
  }

  const writeOps = [];
  const pushWrites = (colName, rows) => {
    rows.forEach(({ id, ...rest }) => {
      writeOps.push({ type: 'set', ref: doc(db, colName, id), data: rest });
    });
  };

  pushWrites(COLLECTIONS.SUPPLIERS, staged.suppliers);
  pushWrites(COLLECTIONS.ITEMS, staged.items);
  pushWrites(COLLECTIONS.BOMS, staged.boms);
  pushWrites(COLLECTIONS.RAW_STOCK, staged.rawStock);
  pushWrites(COLLECTIONS.RAW_LOG, staged.rawLog);
  pushWrites(COLLECTIONS.FG_STOCK, staged.fgStock);
  pushWrites(COLLECTIONS.FG_LOG, staged.fgLog);
  pushWrites(COLLECTIONS.PURCHASE_ORDERS, staged.purchaseOrders);
  pushWrites(COLLECTIONS.GRN, staged.grn);
  pushWrites(COLLECTIONS.IQC, staged.iqc);
  pushWrites(COLLECTIONS.REJECTIONS, staged.rejections);
  pushWrites(COLLECTIONS.PRODUCTION_ORDERS, staged.productionOrders);
  pushWrites(COLLECTIONS.MR, staged.mr);
  pushWrites(COLLECTIONS.MR_ITEMS, staged.mrItems);
  pushWrites(COLLECTIONS.SALES_DISPATCH, staged.salesDispatch);
  pushWrites(COLLECTIONS.COUNTERS, staged.counters);

  writeOps.push({
    type: 'set',
    ref: doc(db, COLLECTIONS.META, 'seedVersion'),
    data: {
      version: SEED_VERSION,
      seededAt: now,
      seededBy: currentUser.email,
      checksPassed: true,
    },
  });

  await commitInChunks(writeOps);

  const liveVerify = await runFullDiagnostics();
  const totalDeleted = Object.values(deletedPerCollection).reduce((s, n) => s + n, 0);

  // 5. Audit entry detailing deleted counts, re-based collections, and counters before/after (2.4)
  await logAuditEvent({
    action: 'DEMO_DATA_RESET',
    module: 'admin',
    performedBy: currentUser,
    docRef: `meta/seedVersion (${SEED_VERSION})`,
    newStatus: liveVerify.issues.length === 0 ? 'verified' : 'warning',
    details: JSON.stringify({
      deletedPerCollection,
      rebasedCollections: ['rawLog', 'fgLog', 'rawStock', 'fgStock'],
      countersBefore,
      countersAfter: counterTargets,
      postResetIssues: liveVerify.issues.length,
    }),
  });

  return {
    totalDeleted,
    deletedPerCollection,
    countersBefore,
    countersAfter: counterTargets,
    postResetIssues: liveVerify.issues,
  };
}

// =============================================================================
// Section 4 — Explicit, Audited Admin Data Repairs
// =============================================================================

/**
 * 4.1 Reassign a Material Request to the selected Work Order across:
 *   - `mr/{mrId}` (woId, woNumber, finishedProductCode, finishedProductName)
 *   - `mrItems` matching mrNumber (woNumber)
 *   - `rawLog` rows whose referenceDoc === mrNumber (woNumber)
 */
export async function repairReassignMrWorkOrder(mrDoc, targetWo, currentUser) {
  if (!mrDoc?.id) throw new Error('Invalid Material Request.');
  if (!targetWo?.id) throw new Error('Select a target Work Order.');

  const mrNum = mrDoc.mrNumber || mrDoc.id;
  const oldWoRef = `${mrDoc.woId || '—'} / ${mrDoc.woNumber || '—'}`;
  const newWoNum = targetWo.woNumber || targetWo.id;

  const [mrItemSnap, rawLogSnap] = await Promise.all([
    getDocs(query(collection(db, COLLECTIONS.MR_ITEMS), where('mrNumber', '==', mrNum))),
    getDocs(query(collection(db, COLLECTIONS.RAW_LOG), where('referenceDoc', '==', mrNum))),
  ]);

  const batch = writeBatch(db);
  const now = serverTimestamp();

  batch.update(doc(db, COLLECTIONS.MR, mrDoc.id), {
    woId: targetWo.id,
    woNumber: newWoNum,
    finishedProductCode: targetWo.finishedProductCode || mrDoc.finishedProductCode || '',
    finishedProductName: targetWo.finishedProductName || mrDoc.finishedProductName || '',
    updatedAt: now,
    updatedBy: currentUser.email,
  });

  mrItemSnap.docs.forEach((d) => {
    batch.update(d.ref, {
      woNumber: newWoNum,
      updatedAt: now,
      updatedBy: currentUser.email,
    });
  });

  rawLogSnap.docs.forEach((d) => {
    batch.update(d.ref, {
      woNumber: newWoNum,
      repairedAt: now,
      repairedBy: currentUser.email,
    });
  });

  await batch.commit();

  await logAuditEvent({
    action: 'DATA_REPAIR',
    module: 'admin',
    performedBy: currentUser,
    docRef: `mr/${mrNum}`,
    previousStatus: oldWoRef,
    newStatus: `${targetWo.id} / ${newWoNum}`,
    details: `Reassigned ${mrNum} from WO (${oldWoRef}) to ${newWoNum}. Updated ${mrItemSnap.size} mrItems and ${rawLogSnap.size} rawLog row(s).`,
  });

  return {
    mrNumber: mrNum,
    mrItemsUpdated: mrItemSnap.size,
    rawLogUpdated: rawLogSnap.size,
  };
}

/**
 * 4.2 Admin Cancel Request (keeps issued quantities; does not auto-reverse stock).
 */
export async function repairCancelMr(mrDoc, currentUser) {
  if (!mrDoc?.id) throw new Error('Invalid Material Request.');
  const mrNum = mrDoc.mrNumber || mrDoc.id;
  const mrItemSnap = await getDocs(
    query(collection(db, COLLECTIONS.MR_ITEMS), where('mrNumber', '==', mrNum))
  );

  const batch = writeBatch(db);
  const now = serverTimestamp();

  batch.update(doc(db, COLLECTIONS.MR, mrDoc.id), {
    status: 'Cancelled',
    cancelReason: 'Cancelled via Admin Data Repair',
    cancelledBy: currentUser.email,
    cancelledAt: now,
    updatedAt: now,
    updatedBy: currentUser.email,
  });

  let cancelledLines = 0;
  mrItemSnap.docs.forEach((d) => {
    const line = d.data();
    if (line.status !== 'Fulfilled' && line.status !== 'Cancelled') {
      cancelledLines += 1;
      batch.update(d.ref, {
        status: 'Cancelled',
        updatedAt: now,
        updatedBy: currentUser.email,
      });
    }
  });

  await batch.commit();

  await logAuditEvent({
    action: 'DATA_REPAIR',
    module: 'admin',
    performedBy: currentUser,
    docRef: `mr/${mrNum}`,
    previousStatus: mrDoc.status,
    newStatus: 'Cancelled',
    details: `Cancelled ${mrNum} and ${cancelledLines} pending line(s). Issued qty (${mrDoc.totalIssuedQty || 0}) kept; stock not auto-reversed (use Material Return if unused).`,
  });

  return { mrNumber: mrNum, cancelledLines };
}

/**
 * 4.3 Repair Inspection Statuses:
 * - Sets `iqcStatus: "Completed"` on any IQC missing it.
 * - Updates GRN to `stockImpacted: true`, `status: "Inwarded"`, `iqcStatus: "Completed"`
 *   when its linked inspection is already `Inwarded` (with stockImpacted).
 * - Normalizes any GRN line `iqcStatus: "Inspected"` -> `"Completed"` when
 *   parent inspection is `Inwarded`.
 */
export async function repairInspectionStatuses(currentUser) {
  const [iqcSnap, grnSnap] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.IQC)),
    getDocs(collection(db, COLLECTIONS.GRN)),
  ]);

  const iqcs = iqcSnap.docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data() }));
  const grns = grnSnap.docs.map((d) => ({ id: d.id, ref: d.ref, ...d.data() }));
  const grnById = new Map(grns.map((g) => [g.id, g]));

  const batch = writeBatch(db);
  const now = serverTimestamp();
  const repairedPaths = [];

  for (const q of iqcs) {
    const iqcPatch = {};
    if (!q.iqcStatus) iqcPatch.iqcStatus = 'Completed';
    if (!q.status) iqcPatch.status = 'Completed';

    if (Object.keys(iqcPatch).length > 0) {
      batch.update(q.ref, { ...iqcPatch, updatedAt: now, updatedBy: currentUser.email });
      repairedPaths.push(`iqc/${q.id}`);
    }

    const linkedGrn = grnById.get(q.grnId || q.grnNumber);
    if (linkedGrn) {
      const isInwarded = q.inwardStatus === 'Inwarded' && Boolean(q.stockImpacted);
      let grnNeedsUpdate = false;
      const nextGrn = {};

      if (linkedGrn.iqcNumber !== (q.iqcNumber || q.id)) {
        nextGrn.iqcNumber = q.iqcNumber || q.id;
        grnNeedsUpdate = true;
      }
      if (linkedGrn.iqcStatus !== 'Completed') {
        nextGrn.iqcStatus = 'Completed';
        grnNeedsUpdate = true;
      }
      if (isInwarded) {
        if (!linkedGrn.stockImpacted) {
          nextGrn.stockImpacted = true;
          grnNeedsUpdate = true;
        }
        if (linkedGrn.status !== 'Inwarded') {
          nextGrn.status = 'Inwarded';
          grnNeedsUpdate = true;
        }
        if (Array.isArray(linkedGrn.items)) {
          const hasInspectedLine = linkedGrn.items.some((l) => l.iqcStatus === 'Inspected');
          if (hasInspectedLine) {
            nextGrn.items = linkedGrn.items.map((l) =>
              l.iqcStatus === 'Inspected' ? { ...l, iqcStatus: 'Completed' } : l
            );
            grnNeedsUpdate = true;
          }
        }
      }

      if (grnNeedsUpdate) {
        batch.update(linkedGrn.ref, { ...nextGrn, updatedAt: now, updatedBy: currentUser.email });
        repairedPaths.push(`grn/${linkedGrn.id}`);
      }
    }
  }

  if (repairedPaths.length === 0) {
    return { repairedPaths: [] };
  }

  await batch.commit();

  for (const path of repairedPaths) {
    await logAuditEvent({
      action: 'DATA_REPAIR',
      module: 'admin',
      performedBy: currentUser,
      docRef: path,
      newStatus: 'Normalized',
      details: `Normalized inspection/GRN status vocabulary on ${path}.`,
    });
  }

  return { repairedPaths };
}

/**
 * 4.4 Repair FG Serial Lists:
 * Rebuilds `fgStock.serialNumbers` ONLY from recorded `fgLog` INWARD history
 * minus `gdn` delivery notes that left that lot. Never invents serials!
 */
export async function repairFgSerialLists(currentUser) {
  const [fgStockSnap, fgLogSnap, gdnSnap] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.FG_STOCK)),
    getDocs(collection(db, COLLECTIONS.FG_LOG)),
    getDocs(collection(db, COLLECTIONS.GDN)),
  ]);

  const fgLogs = fgLogSnap.docs.map((d) => d.data());
  const gdns = gdnSnap.docs.map((d) => d.data());

  const repaired = [];
  const unresolved = [];
  const batch = writeBatch(db);
  const now = serverTimestamp();

  for (const d of fgStockSnap.docs) {
    const fg = d.data();
    const currentSerials = Array.isArray(fg.serialNumbers) ? fg.serialNumbers : [];
    const targetQty = Number(fg.qty || 0);

    if (currentSerials.length === targetQty) continue;

    // Collect all inwarded serials for this exact SKU + Lot + Bin from fgLog
    const inwardSerials = [];
    const seenInward = new Set();
    for (const log of fgLogs) {
      if (
        log.type === 'INWARD' &&
        log.itemCode === fg.itemCode &&
        log.lot === fg.lot &&
        (!log.bin || log.bin === fg.bin)
      ) {
        for (const sn of log.serialNumbers || []) {
          if (!seenInward.has(sn)) {
            seenInward.add(sn);
            inwardSerials.push(sn);
          }
        }
      }
    }

    // Subtract all dispatched serials on GDNs that left this SKU + Lot (+ Bin if set)
    const dispatchedSet = new Set();
    for (const g of gdns) {
      if (
        g.itemCode === fg.itemCode &&
        g.lot === fg.lot &&
        (!g.bin || g.bin === fg.bin)
      ) {
        for (const sn of g.serialNumbers || []) {
          dispatchedSet.add(sn);
        }
      }
    }

    const rebuilt = inwardSerials.filter((sn) => !dispatchedSet.has(sn));

    if (rebuilt.length === targetQty) {
      batch.update(d.ref, {
        serialNumbers: rebuilt,
        updatedAt: now,
        updatedBy: currentUser.email,
      });
      repaired.push({
        docPath: `fgStock/${d.id}`,
        lot: fg.lot,
        beforeCount: currentSerials.length,
        afterCount: rebuilt.length,
      });
    } else {
      unresolved.push({
        docPath: `fgStock/${d.id}`,
        lot: fg.lot,
        qty: targetQty,
        currentCount: currentSerials.length,
        rebuiltCount: rebuilt.length,
      });
    }
  }

  if (repaired.length > 0) {
    await batch.commit();
    for (const item of repaired) {
      await logAuditEvent({
        action: 'DATA_REPAIR',
        module: 'admin',
        performedBy: currentUser,
        docRef: item.docPath,
        previousStatus: `${item.beforeCount} serials`,
        newStatus: `${item.afterCount} serials`,
        details: `Rebuilt serialNumbers on ${item.docPath} (${item.lot}) from fgLog inward minus GDN dispatches: ${item.beforeCount} → ${item.afterCount}.`,
      });
    }
  }

  return { repaired, unresolved };
}
