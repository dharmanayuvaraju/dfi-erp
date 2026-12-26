// =============================================================================
// Round 5 Admin Tools — Raw Log Editor, PCA Reconciliation, Accountability,
// Read-Only Integrity Check, Bulk Import/Undo, Data Export & Webhook Test
// =============================================================================

import {
  collection,
  doc,
  getDoc,
  getDocs,
  runTransaction,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS, PRODUCTION_COLLECTION_NAMES } from '../../firebase/collections';
import { reserveNextDocNumber } from './counterService';
import {
  applyStockMovementInTx,
  computeLedgerIntegrity,
  makeFgLotId,
  makeRawLotId,
} from './stockLedgerService';
import { MOVEMENT_TYPES } from './productionStatuses';
import { logAuditEvent } from './auditService';

// -----------------------------------------------------------------------------
// 5.1 Raw Log Editor & Rebuild Stock from Log (Admin Only)
// -----------------------------------------------------------------------------
export async function simulateRawLogChange({ mode = 'edit', logId, newQty }) {
  const [logSnap, stockSnap] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.RAW_LOG)),
    getDocs(collection(db, COLLECTIONS.RAW_STOCK)),
  ]);

  const targetDoc = logSnap.docs.find((d) => d.id === logId);
  if (!targetDoc) throw new Error(`rawLog entry ${logId} not found.`);
  const target = { id: targetDoc.id, ...targetDoc.data() };

  const lotId =
    target.lotId ||
    makeRawLotId(
      target.itemCode,
      target.grnNumber || target.sourceGrn || target.referenceDoc || target.batch,
      target.bin
    );

  const stockDoc = stockSnap.docs.find((d) => d.id === lotId);
  const currentLotQty = stockDoc ? Number(stockDoc.data().qty || 0) : 0;

  const isIn = target.direction === 'IN' || Number(target.qtyChange) > 0;
  const oldMag = Math.abs(Number(target.qty ?? target.qtyChange ?? 0));
  const oldSigned = isIn ? oldMag : -oldMag;

  let newSigned = 0;
  if (mode === 'edit') {
    const n = Number(newQty);
    if (Number.isNaN(n) || n <= 0) {
      throw new Error('Edited quantity must be greater than 0 (use Delete to remove row).');
    }
    newSigned = isIn ? n : -n;
  }

  const delta = Number((newSigned - oldSigned).toFixed(4));
  const projectedQty = Number((currentLotQty + delta).toFixed(4));

  return {
    logId,
    mode,
    lotId,
    itemCode: target.itemCode,
    direction: isIn ? 'IN' : 'OUT',
    oldQty: oldMag,
    newQty: mode === 'delete' ? 0 : Math.abs(newSigned),
    lotDelta: delta,
    currentLotQty,
    projectedLotQty: projectedQty,
    wouldGoNegative: projectedQty < 0,
  };
}

export async function commitRawLogChange({ mode = 'edit', logId, newQty, reason }, currentUser) {
  if (currentUser?.role !== 'admin') {
    throw new Error('Raw Log Editor commits require Admin role.');
  }
  const cleanReason = String(reason || '').trim();
  if (!cleanReason) throw new Error('Reason is mandatory before committing rawLog changes.');

  const sim = await simulateRawLogChange({ mode, logId, newQty });
  if (sim.wouldGoNegative) {
    throw new Error(
      `Blocked: changing ${logId} would drop ${sim.lotId} below zero (projected: ${sim.projectedLotQty}).`
    );
  }

  const logRef = doc(db, COLLECTIONS.RAW_LOG, logId);
  const lotRef = doc(db, COLLECTIONS.RAW_STOCK, sim.lotId);
  const auditRef = doc(collection(db, COLLECTIONS.RAW_LOG_AUDIT));

  await runTransaction(db, async (tx) => {
    const [lSnap, stSnap] = await Promise.all([tx.get(logRef), tx.get(lotRef)]);
    if (!lSnap.exists()) throw new Error(`rawLog/${logId} no longer exists.`);
    if (!stSnap.exists()) throw new Error(`rawStock/${sim.lotId} not found.`);

    const curQty = Number(stSnap.data().qty || 0);
    const nextLotQty = Number((curQty + sim.lotDelta).toFixed(4));
    if (nextLotQty < 0) {
      throw new Error(`Transaction blocked: lot ${sim.lotId} would become ${nextLotQty} (< 0).`);
    }

    const now = serverTimestamp();

    if (mode === 'delete') {
      tx.delete(logRef);
    } else {
      const n = Number(newQty);
      const isIn = sim.direction === 'IN';
      tx.update(logRef, {
        qty: n,
        qtyChange: isIn ? n : -n,
        editedByAdminAt: now,
        editedByAdminEmail: currentUser.email,
        lastEditReason: cleanReason,
      });
    }

    tx.update(lotRef, {
      qty: nextLotQty,
      updatedAt: now,
      updatedBy: currentUser.email,
    });

    tx.set(auditRef, {
      auditType: 'RAW_LOG_EDIT',
      mode,
      logId,
      lotId: sim.lotId,
      itemCode: sim.itemCode,
      oldQty: sim.oldQty,
      newQty: sim.newQty,
      lotBefore: curQty,
      lotAfter: nextLotQty,
      lotDelta: sim.lotDelta,
      reason: cleanReason,
      performedBy: currentUser.email,
      uid: currentUser.uid,
      createdAt: now,
    });
  });

  await logAuditEvent({
    action: mode === 'delete' ? 'RAW_LOG_DELETED' : 'RAW_LOG_EDITED',
    module: 'rawLogAudit',
    performedBy: currentUser,
    docRef: `rawLog/${logId}`,
    details: `${mode === 'delete' ? 'Deleted' : 'Edited'} rawLog/${logId} (${sim.lotId} delta ${sim.lotDelta}). Reason: ${cleanReason}`,
  });

  return sim;
}

export async function rebuildRawStockFromLog(currentUser) {
  if (currentUser?.role !== 'admin') {
    throw new Error('Rebuild Stock from Log requires Admin role.');
  }
  const [logSnap, stockSnap] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.RAW_LOG)),
    getDocs(collection(db, COLLECTIONS.RAW_STOCK)),
  ]);

  const netByLot = new Map();
  for (const d of logSnap.docs) {
    const r = d.data();
    const key =
      r.lotId ||
      makeRawLotId(
        r.itemCode,
        r.grnNumber || r.sourceGrn || r.referenceDoc || r.batch,
        r.bin
      );
    const mag = Math.abs(Number(r.qty ?? r.qtyChange ?? 0));
    const signed = r.direction === 'IN' || Number(r.qtyChange) > 0 ? mag : -mag;
    netByLot.set(key, Number(((netByLot.get(key) || 0) + signed).toFixed(4)));
  }

  const batch = writeBatch(db);
  const now = serverTimestamp();
  const changes = [];

  for (const d of stockSnap.docs) {
    const cur = Number(d.data().qty || 0);
    const computed = Math.max(0, Number((netByLot.get(d.id) ?? 0).toFixed(4)));
    if (Math.abs(cur - computed) > 0.0001) {
      batch.update(doc(db, COLLECTIONS.RAW_STOCK, d.id), {
        qty: computed,
        rebuiltAt: now,
        rebuiltBy: currentUser.email,
      });
      changes.push({ lotId: d.id, before: cur, after: computed });
    }
  }

  batch.set(doc(collection(db, COLLECTIONS.RAW_LOG_AUDIT)), {
    auditType: 'REBUILD_STOCK_FROM_LOG',
    updatedCount: changes.length,
    changes,
    performedBy: currentUser.email,
    uid: currentUser.uid,
    createdAt: now,
  });

  await batch.commit();

  await logAuditEvent({
    action: 'RAW_STOCK_REBUILT_FROM_LOG',
    module: 'rawLogAudit',
    performedBy: currentUser,
    docRef: 'rawStock/*',
    details: `Rebuilt rawStock from rawLog sum(IN)-sum(OUT): adjusted ${changes.length} lot(s).`,
  });

  return { updatedCount: changes.length, changes };
}

// -----------------------------------------------------------------------------
// 5.2 Stock Reconciliation (PCA-) & Found Stock (ADJ-)
// -----------------------------------------------------------------------------
export function classifyPcaVariance({ lot, physicalQty, grnDoc }) {
  const systemQty = Number(lot.qty || 0);
  const phys = Number(physicalQty);
  if (Number.isNaN(phys) || phys < 0) {
    return { variance: 0, status: 'Invalid', needsFoundStock: false };
  }
  const variance = Number((phys - systemQty).toFixed(4));
  const unitCost = Number(grnDoc?.unitCost || 0);

  if (unitCost <= 0 && variance === 0) {
    return { variance: 0, status: 'Uncosted', needsFoundStock: false };
  }
  if (variance === 0) {
    return { variance: 0, status: 'Verified', needsFoundStock: false };
  }
  if (variance < 0) {
    return { variance, status: 'Shortage', needsFoundStock: false };
  }
  // Surplus
  const acceptedCap = Number(grnDoc?.totalAccepted ?? grnDoc?.totalReceivedQty ?? systemQty);
  const headroom = Math.max(0, Number((acceptedCap - systemQty).toFixed(4)));
  if (headroom >= variance) {
    return { variance, status: 'Surplus within GRN headroom', needsFoundStock: false, headroom };
  }
  return {
    variance,
    status: 'GRN full (Found stock needed)',
    needsFoundStock: true,
    headroom,
  };
}

export async function postPcaReconciliation(
  { lines = [], addFoundStock = true },
  currentUser
) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error('Select at least one lot for PCA reconciliation.');
  }

  for (const row of lines) {
    if (Number(row.variance || 0) !== 0 && !String(row.reason || '').trim()) {
      throw new Error(`Reason is mandatory for variance on lot ${row.lotId}.`);
    }
  }

  // Compute weighted average unit cost per item from costed GRNs for ADJ Found Stock
  const grnSnap = await getDocs(collection(db, COLLECTIONS.GRN));
  const grns = grnSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const weightedAvgBySku = new Map();
  for (const g of grns) {
    const uc = Number(g.unitCost || 0);
    if (uc <= 0) continue;
    for (const item of g.items || []) {
      const q = Number(item.receivedQty || 0);
      if (q <= 0) continue;
      const cur = weightedAvgBySku.get(item.itemCode) || { costSum: 0, qtySum: 0 };
      cur.costSum += uc * q;
      cur.qtySum += q;
      weightedAvgBySku.set(item.itemCode, cur);
    }
  }

  const res = await runTransaction(db, async (tx) => {
    const pcaRes = await reserveNextDocNumber(tx, 'PCA', null);
    const pcaNumber = pcaRes.docNumber;
    const now = serverTimestamp();

    let adjRes = null;
    const needsAdj = addFoundStock && lines.some((l) => l.needsFoundStock && Number(l.variance) > 0);
    if (needsAdj) {
      adjRes = await reserveNextDocNumber(tx, 'ADJ', COLLECTIONS.GRN);
    }

    const preReads = [];
    for (const l of lines) {
      if (Number(l.variance || 0) === 0) continue;
      if (l.needsFoundStock && addFoundStock) {
        const wAvg = weightedAvgBySku.get(l.itemCode);
        const adjUc = wAvg && wAvg.qtySum > 0 ? Math.round((wAvg.costSum / wAvg.qtySum) * 100) / 100 : 0;
        const foundLotId = makeRawLotId(l.itemCode, adjRes.docNumber, l.bin || 'FOUND');
        const foundSnap = await tx.get(doc(db, COLLECTIONS.RAW_STOCK, foundLotId));
        preReads.push({ l, foundLotId, foundSnap, adjUc });
      } else {
        const lotSnap = await tx.get(doc(db, COLLECTIONS.RAW_STOCK, l.lotId));
        preReads.push({ l, lotSnap });
      }
    }

    if (adjRes) {
      const adjItems = preReads
        .filter((p) => p.l.needsFoundStock)
        .map((p) => ({
          itemCode: p.l.itemCode,
          description: p.l.description || p.l.itemCode,
          uom: p.l.uom || 'NOS',
          receivedQty: Number(p.l.variance),
          acceptedQty: Number(p.l.variance),
          rejectedQty: 0,
          unitCost: p.adjUc,
          inwardedQty: Number(p.l.variance),
          iqcStatus: 'Completed',
        }));
      const totalUnits = adjItems.reduce((s, i) => s + i.receivedQty, 0);
      const totalCost = adjItems.reduce((s, i) => s + i.receivedQty * i.unitCost, 0);

      tx.set(adjRes.docRef, {
        grnNumber: adjRes.docNumber,
        isPseudo: true,
        pseudoPrefix: 'ADJ',
        poId: pcaNumber,
        poNumber: pcaNumber,
        supplierCode: 'INTERNAL-ADJ',
        supplierName: 'Found Stock Adjustment',
        invoiceNumber: pcaNumber,
        receivedDate: new Date().toISOString().slice(0, 10),
        status: 'Inwarded',
        iqcStatus: 'Completed',
        iqcNumber: adjRes.docNumber,
        stockImpacted: true,
        unitCost: totalUnits > 0 ? Math.round((totalCost / totalUnits) * 100) / 100 : 0,
        cost: Math.round(totalCost * 100) / 100,
        costBreakdown: { material: Math.round(totalCost * 100) / 100, charges: 0, gst: 0, freight: 0 },
        items: adjItems,
        totalReceivedQty: totalUnits,
        createdAt: now,
        createdBy: currentUser.email,
      });

      tx.set(doc(db, COLLECTIONS.IQC, adjRes.docNumber), {
        iqcNumber: adjRes.docNumber,
        grnId: adjRes.docNumber,
        grnNumber: adjRes.docNumber,
        isPseudo: true,
        status: 'Closed',
        closeReason: 'Auto-passed',
        inwardStatus: 'Inwarded',
        stockImpacted: true,
        totalAccepted: totalUnits,
        totalRejected: 0,
        inspectedBy: currentUser.email,
        createdAt: now,
      });
      adjRes.commit(now);
    }

    const postedAdjustments = [];
    for (const p of preReads) {
      const { l } = p;
      const absVar = Math.abs(Number(l.variance));
      if (l.needsFoundStock && addFoundStock) {
        const resMove = await applyStockMovementInTx(tx, {
          scope: 'raw',
          lotId: p.foundLotId,
          preReadSnap: p.foundSnap,
          lotInitData: {
            itemCode: l.itemCode,
            description: l.description || l.itemCode,
            uom: l.uom || 'NOS',
            grnNumber: adjRes.docNumber,
            sourceGrn: adjRes.docNumber,
            batch: `FOUND-${pcaNumber}`,
            bin: l.bin || 'FOUND',
          },
          direction: 'IN',
          movementType: MOVEMENT_TYPES.FOUND_STOCK,
          subType: 'FOUND_STOCK',
          qty: absVar,
          location: 'Stock Adjustment',
          referenceDoc: pcaNumber,
          grnNumber: adjRes.docNumber,
          unitCostSnapshot: p.adjUc,
          performedBy: currentUser,
          timestamp: now,
          notes: `Found stock (${adjRes.docNumber} @ ₹${p.adjUc} weighted avg): ${l.reason}`,
        });
        postedAdjustments.push(resMove);
      } else {
        const dir = Number(l.variance) > 0 ? 'IN' : 'OUT';
        const resMove = await applyStockMovementInTx(tx, {
          scope: 'raw',
          lotId: l.lotId,
          preReadSnap: p.lotSnap,
          direction: dir,
          movementType: MOVEMENT_TYPES.STOCK_ADJUSTMENT,
          subType: 'PCA_ADJUSTMENT',
          qty: absVar,
          location: 'Stock Adjustment',
          referenceDoc: pcaNumber,
          grnNumber: p.lotSnap.data()?.grnNumber || null,
          performedBy: currentUser,
          timestamp: now,
          notes: `PCA ${l.status}: ${l.reason}`,
        });
        postedAdjustments.push(resMove);
      }
    }

    pcaRes.commit(now);

    tx.set(doc(collection(db, COLLECTIONS.RAW_LOG_AUDIT)), {
      auditType: 'PCA_RECONCILIATION',
      pcaNumber,
      adjGrnNumber: adjRes?.docNumber || null,
      lineCount: lines.length,
      adjustmentCount: postedAdjustments.length,
      lines: lines.map((l) => ({
        lotId: l.lotId,
        itemCode: l.itemCode,
        systemQty: l.systemQty,
        physicalQty: l.physicalQty,
        variance: l.variance,
        status: l.status,
        reason: l.reason || '',
      })),
      performedBy: currentUser.email,
      createdAt: now,
    });

    return { pcaNumber, adjGrnNumber: adjRes?.docNumber || null, adjustmentCount: postedAdjustments.length };
  });

  await logAuditEvent({
    action: 'PCA_RECONCILIATION_POSTED',
    module: 'rawLogAudit',
    performedBy: currentUser,
    docRef: `pca/${res.pcaNumber}`,
    details: `Posted stock reconciliation ${res.pcaNumber} (${res.adjustmentCount} adjustment ledger rows${res.adjGrnNumber ? `, Found Stock ${res.adjGrnNumber}` : ''}).`,
  });

  return res;
}

// -----------------------------------------------------------------------------
// 5.3 Item Accountability & Where Is Serial
// -----------------------------------------------------------------------------
export function computeItemAccountability({
  items = [],
  grnList = [],
  iqcList = [],
  rawStock = [],
  rawLog = [],
  fgStock = [],
  fgLog = [],
  gdnList = [],
  rejectedList = [],
  loans = [],
}) {
  const iqcByGrn = new Map(iqcList.map((i) => [i.grnNumber || i.id, i]));
  const rawLotsByItem = new Map();
  for (const l of rawStock) {
    const arr = rawLotsByItem.get(l.itemCode) || [];
    arr.push(l);
    rawLotsByItem.set(l.itemCode, arr);
  }

  const rawResults = [];
  for (const item of items.filter((i) => i.category !== 'Finished Goods')) {
    const code = item.code || item.id;
    let received = 0;
    let opening = 0;
    let found = 0;
    let uninspected = 0;
    let pendingInward = 0;
    let writtenOff = 0;
    const lotDetails = [];

    for (const g of grnList) {
      const itemLines = (g.items || []).filter((li) => li.itemCode === code);
      if (itemLines.length === 0) continue;
      const lineQty = itemLines.reduce((s, li) => s + Number(li.receivedQty || 0), 0);
      const isOb = String(g.id).startsWith('OB-');
      const isAdj = String(g.id).startsWith('ADJ-');
      if (isOb) opening += lineQty;
      else if (isAdj) found += lineQty;
      else received += lineQty;

      const iqc = iqcByGrn.get(g.id);
      if (!g.stockImpacted) {
        if (!iqc || iqc.status !== 'Closed') {
          uninspected += lineQty;
        } else {
          pendingInward += itemLines.reduce((s, li) => s + Number(li.acceptedQty ?? lineQty), 0);
        }
      }
      if (iqc) {
        writtenOff += Number(iqc.totalRejected || 0);
      }

      const grnStockLots = (rawLotsByItem.get(code) || []).filter(
        (st) => st.grnNumber === g.id || st.sourceGrn === g.id
      );
      lotDetails.push({
        grnNumber: g.id,
        unitCost: Number(g.unitCost || 0),
        grnQty: lineQty,
        status: g.status,
        onHandQty: grnStockLots.reduce((s, st) => s + Number(st.qty || 0), 0),
      });
    }

    let adjGain = 0;
    let adjLoss = 0;
    let consumed = 0;
    for (const l of rawLog.filter((r) => r.itemCode === code)) {
      const mag = Math.abs(Number(l.qty ?? l.qtyChange ?? 0));
      const mt = l.movementType || l.type;
      if (mt === MOVEMENT_TYPES.STOCK_ADJUSTMENT || mt === 'PCA_ADJUSTMENT') {
        if (l.direction === 'IN' || Number(l.qtyChange) > 0) adjGain += mag;
        else adjLoss += mag;
      } else if (mt === MOVEMENT_TYPES.MR_ISSUE || mt === 'ISSUE' || mt === MOVEMENT_TYPES.DIRECT_OUTWARD) {
        consumed += mag;
      } else if (mt === MOVEMENT_TYPES.EXCESS_RETURN) {
        consumed = Math.max(0, consumed - mag);
      }
    }

    const onHand = (rawLotsByItem.get(code) || []).reduce((s, l) => s + Number(l.qty || 0), 0);
    const rejWritten = rejectedList
      .filter((r) => r.itemCode === code)
      .reduce((s, r) => s + Number(r.qty || 0), 0);
    writtenOff = Math.max(writtenOff, rejWritten);

    const sourcesTotal = Number((received + found + adjGain + opening).toFixed(4));
    const usesTotal = Number((uninspected + pendingInward + writtenOff + consumed + onHand + adjLoss).toFixed(4));
    const gap = Number((sourcesTotal - usesTotal).toFixed(4));

    const hasUncosted = lotDetails.some((d) => d.unitCost <= 0 && d.onHandQty > 0);
    let verdict = 'Clean';
    if (Math.abs(gap) > 0.0001) verdict = 'GAP';
    else if (hasUncosted) verdict = 'Uncosted';
    else if (adjGain > 0 || adjLoss > 0 || writtenOff > 0) verdict = 'Accountable';

    rawResults.push({
      scope: 'RAW',
      itemCode: code,
      description: item.description || code,
      uom: item.uom || 'NOS',
      received,
      found,
      adjGain,
      opening,
      uninspected,
      pending: pendingInward,
      writtenOff,
      consumed,
      onHand,
      adjLoss,
      sourcesTotal,
      usesTotal,
      gap,
      verdict,
      lotDetails,
    });
  }

  const fgResults = [];
  for (const item of items.filter((i) => i.category === 'Finished Goods')) {
    const code = item.code || item.id;
    let built = 0;
    let opening = 0;
    let returned = 0;
    let internal = 0;
    let rejected = 0;

    for (const l of fgLog.filter((r) => r.itemCode === code)) {
      const mag = Math.abs(Number(l.qty ?? l.qtyChange ?? 0));
      const mt = l.movementType || l.type;
      if (mt === MOVEMENT_TYPES.OPENING_BALANCE || l.referenceDoc === 'OPENING-DEMO') {
        opening += mag;
      } else if (mt === MOVEMENT_TYPES.FG_INWARD || l.type === 'INWARD') {
        built += mag;
      } else if (mt === MOVEMENT_TYPES.GDN_RETURN_RECALL) {
        returned += mag;
      } else if (mt === MOVEMENT_TYPES.MR_ISSUE || mt === MOVEMENT_TYPES.DIRECT_OUTWARD) {
        internal += mag;
      } else if (mt === MOVEMENT_TYPES.REJECT_FROM_STOCK) {
        rejected += mag;
      }
    }

    const dispatched = gdnList
      .filter((g) => g.itemCode === code && g.status !== 'Cancelled')
      .reduce((s, g) => s + Number(g.dispatchedQty || 0), 0);
    const issuedWithoutGdn = 0;
    const lent = loans
      .filter((ln) => ln.itemCode === code && ln.scope === 'fg' && (ln.status === 'Out' || ln.status === 'Partially Returned'))
      .reduce((s, ln) => s + Math.max(0, Number(ln.issuedQty || 0) - Number(ln.returnedQty || 0) - Number(ln.lostQty || 0)), 0);
    const onHand = fgStock
      .filter((s) => s.itemCode === code)
      .reduce((sum, s) => sum + Number(s.qty || 0), 0);

    const sourcesTotal = Number((built + opening + returned).toFixed(4));
    const usesTotal = Number((dispatched + issuedWithoutGdn + internal + rejected + lent + onHand).toFixed(4));
    const gap = Number((sourcesTotal - usesTotal).toFixed(4));

    fgResults.push({
      scope: 'FG',
      itemCode: code,
      description: item.description || code,
      uom: item.uom || 'NOS',
      built,
      opening,
      returned,
      dispatched,
      issuedWithoutGdn,
      internal,
      rejected,
      lent,
      onHand,
      sourcesTotal,
      usesTotal,
      gap,
      verdict: Math.abs(gap) > 0.0001 ? 'GAP' : 'Clean',
    });
  }

  return { rawResults, fgResults };
}

export async function searchSerialTrail(serialQuery) {
  const q = String(serialQuery || '').trim().toUpperCase();
  if (!q) return { serial: '', matches: [] };

  const [retSnap, fgStockSnap, fgLogSnap, gdnSnap, gdnRetSnap, rejSnap, loanSnap] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.FG_RETESTING)),
    getDocs(collection(db, COLLECTIONS.FG_STOCK)),
    getDocs(collection(db, COLLECTIONS.FG_LOG)),
    getDocs(collection(db, COLLECTIONS.GDN)),
    getDocs(collection(db, COLLECTIONS.GDN_RETURNS)),
    getDocs(collection(db, COLLECTIONS.REJECTED)),
    getDocs(collection(db, COLLECTIONS.RETURNABLE_LOANS)),
  ]);

  const events = [];
  for (const d of retSnap.docs) {
    if (d.id.toUpperCase() === q) {
      events.push({ source: 'fgRetesting', id: d.id, detail: `Status: ${d.data().status}, Retest count: ${d.data().retestCount || 0}`, data: d.data() });
    }
  }
  for (const d of fgStockSnap.docs) {
    if ((d.data().serialNumbers || []).some((s) => s.toUpperCase() === q)) {
      events.push({ source: 'fgStock', id: d.id, detail: `Currently on hand in ${d.data().lot} / Bin ${d.data().bin}`, data: d.data() });
    }
  }
  for (const d of fgLogSnap.docs) {
    if ((d.data().serialNumbers || []).some((s) => s.toUpperCase() === q)) {
      events.push({ source: 'fgLog', id: d.id, detail: `${d.data().movementType || d.data().type} (${d.data().direction || ''}) ref: ${d.data().referenceDoc || '—'}`, data: d.data() });
    }
  }
  for (const d of gdnSnap.docs) {
    if ((d.data().serialNumbers || []).some((s) => s.toUpperCase() === q)) {
      events.push({ source: 'gdn', id: d.id, detail: `Dispatched to ${d.data().customerName} (${d.data().status})`, data: d.data() });
    }
  }
  for (const d of gdnRetSnap.docs) {
    if ((d.data().serialNumbers || []).some((s) => s.toUpperCase() === q)) {
      events.push({ source: 'gdnReturns', id: d.id, detail: `GDN ${d.data().type} (${d.data().status})`, data: d.data() });
    }
  }
  for (const d of rejSnap.docs) {
    if ((d.data().serialNumbers || []).some((s) => s.toUpperCase() === q)) {
      events.push({ source: 'rejected', id: d.id, detail: `Rejected: ${d.data().reason} (${d.data().status})`, data: d.data() });
    }
  }
  for (const d of loanSnap.docs) {
    if ((d.data().serialNumbers || []).some((s) => s.toUpperCase() === q)) {
      events.push({ source: 'returnableLoans', id: d.id, detail: `Loan to ${d.data().borrower} (${d.data().status})`, data: d.data() });
    }
  }

  return { serial: q, events };
}

// -----------------------------------------------------------------------------
// 5.4 Read-Only Data Integrity Check
// -----------------------------------------------------------------------------
export async function runReadOnlyDataIntegrityCheck() {
  const [
    grnSnap,
    iqcSnap,
    rawStockSnap,
    rawLogSnap,
    fgStockSnap,
    fgLogSnap,
    fgRetSnap,
    rejSnap,
    itemSnap,
  ] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.GRN)),
    getDocs(collection(db, COLLECTIONS.IQC)),
    getDocs(collection(db, COLLECTIONS.RAW_STOCK)),
    getDocs(collection(db, COLLECTIONS.RAW_LOG)),
    getDocs(collection(db, COLLECTIONS.FG_STOCK)),
    getDocs(collection(db, COLLECTIONS.FG_LOG)),
    getDocs(collection(db, COLLECTIONS.FG_RETESTING)),
    getDocs(collection(db, COLLECTIONS.REJECTED)),
    getDocs(collection(db, COLLECTIONS.ITEMS)),
  ]);

  const grnList = grnSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const iqcList = iqcSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const rawStock = rawStockSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const rawLog = rawLogSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const fgStock = fgStockSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const fgLog = fgLogSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const fgRetest = fgRetSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const rejList = rejSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const itemIds = new Set(itemSnap.docs.map((d) => d.data().code || d.id));

  const findings = [];
  const iqcById = new Set(iqcList.map((i) => i.id));
  const rawLotIds = new Set(rawStock.map((l) => l.id));
  const fgRetIds = new Set(fgRetest.map((r) => r.id));

  // 1. GRN without IQC (when inspected/inwarded or missing IQC doc)
  for (const g of grnList) {
    if (!iqcById.has(g.id)) {
      findings.push({
        check: 'GRN without IQC',
        docPath: `grn/${g.id}`,
        reason: `GRN ${g.id} has no matching document at iqc/${g.id}.`,
      });
    }
  }

  // 2. rawLog IN without a matching rawStock lot
  for (const l of rawLog) {
    const isIn = l.direction === 'IN' || Number(l.qtyChange) > 0;
    const lotKey = l.lotId || makeRawLotId(l.itemCode, l.grnNumber || l.batch, l.bin);
    if (isIn && !rawLotIds.has(lotKey)) {
      findings.push({
        check: 'Raw log IN without a lot',
        docPath: `rawLog/${l.id}`,
        reason: `rawLog IN entry ${l.id} points to missing rawStock lot "${lotKey}".`,
      });
    }
  }

  // 3. FG log IN serial missing from fgStock while not OUT/REJECTED
  const fgInStockSerials = new Set();
  for (const st of fgStock) {
    for (const s of st.serialNumbers || []) fgInStockSerials.add(s);
  }
  const retBySerial = new Map(fgRetest.map((r) => [r.id, r]));
  for (const l of fgLog) {
    if (l.direction === 'IN' || Number(l.qtyChange) > 0) {
      for (const s of l.serialNumbers || []) {
        const ret = retBySerial.get(s);
        if (!fgInStockSerials.has(s) && (!ret || ret.status === 'IN')) {
          findings.push({
            check: 'FG log serial missing from stock',
            docPath: `fgLog/${l.id}`,
            reason: `FG serial ${s} logged IN by ${l.id} is neither in fgStock nor marked OUT/REJECTED.`,
          });
        }
      }
    }
  }

  // 4. FG stock serial missing from retest
  for (const st of fgStock) {
    for (const s of st.serialNumbers || []) {
      if (!fgRetIds.has(s)) {
        findings.push({
          check: 'FG stock serial missing from retest',
          docPath: `fgStock/${st.id}`,
          reason: `On-hand serial ${s} in ${st.id} is missing from fgRetesting/${s}.`,
        });
      }
    }
  }

  // 5. Rejection without an item
  for (const r of rejList) {
    if (!r.itemCode || !itemIds.has(r.itemCode)) {
      findings.push({
        check: 'Rejection without an item',
        docPath: `rejected/${r.id}`,
        reason: `Rejected record ${r.id} references missing/empty item "${r.itemCode || '—'}".`,
      });
    }
  }

  const ledgerIntegrity = computeLedgerIntegrity({
    rawStock,
    rawLog,
    fgStock,
    fgLog,
    grnList,
  });

  return {
    findings,
    ledgerIntegrity,
    passed: findings.length === 0 && ledgerIntegrity.passed,
    checkedAt: new Date().toISOString(),
  };
}

// -----------------------------------------------------------------------------
// 5.5 Bulk Import (`bulkImports`) & Undo
// -----------------------------------------------------------------------------
export async function listBulkImports() {
  const snap = await getDocs(collection(db, COLLECTIONS.BULK_IMPORTS));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export function previewBulkImportRows({ scope = 'raw', rows = [], existingRawIds = new Set(), existingFgSerials = new Set(), validItems = new Set() }) {
  return rows.map((row, idx) => {
    const itemCode = String(row.itemCode || '').trim().toUpperCase();
    const bin = String(row.bin || (scope === 'fg' ? 'FG-01' : 'R-01')).trim();
    const qty = Number(row.qty || 0);
    const errors = [];

    if (!itemCode || (validItems.size > 0 && !validItems.has(itemCode))) {
      errors.push(`Unknown or empty SKU "${itemCode}".`);
    }
    if (Number.isNaN(qty) || qty <= 0) {
      errors.push('Qty must be > 0.');
    }

    if (scope === 'raw') {
      const batch = String(row.batch || `BULK-${idx + 1}`).trim();
      const collisionKey = `${itemCode}~${batch}~${bin}`;
      const isCollision = existingRawIds.has(collisionKey);
      return {
        rowIndex: idx + 1,
        ...row,
        itemCode,
        bin,
        batch,
        qty,
        unitCost: Number(row.unitCost || 0),
        status: errors.length > 0 ? 'Error' : isCollision ? 'Collision' : 'Ready',
        message: errors.join(' ') || (isCollision ? 'Matching bin/batch exists (Skip or Merge).' : 'Ready for OB import'),
      };
    }

    // FG serials row
    const serials = Array.isArray(row.serialNumbers)
      ? row.serialNumbers
      : String(row.serials || row.serialNumbers || '')
          .split(/[;\s,|]+/)
          .map((s) => s.trim())
          .filter(Boolean);
    if (serials.length !== qty) {
      errors.push(`Provided ${serials.length} serials for qty ${qty}.`);
    }
    const collided = serials.filter((s) => existingFgSerials.has(s));
    return {
      rowIndex: idx + 1,
      ...row,
      itemCode,
      lot: String(row.lot || `LOT-BULK-${idx + 1}`).trim(),
      bin,
      qty,
      serialNumbers: serials,
      status: errors.length > 0 ? 'Error' : collided.length > 0 ? 'Collision' : 'Ready',
      message:
        errors.join(' ') ||
        (collided.length > 0 ? `Serial collision: ${collided.join(', ')}` : 'Ready for FG import'),
    };
  });
}

export async function commitBulkImport(
  { scope = 'raw', previewRows = [], collisionMode = 'Skip' },
  currentUser
) {
  if (currentUser?.role !== 'admin') {
    throw new Error('Only Admin can commit Bulk Imports.');
  }

  const eligible = previewRows.filter(
    (r) => r.status === 'Ready' || (r.status === 'Collision' && collisionMode === 'Merge')
  );
  if (eligible.length === 0) {
    throw new Error('No eligible rows to import.');
  }

  const createdDocs = { grnIds: [], iqcIds: [], rawLotIds: [], rawLogIds: [], fgLotIds: [], fgLogIds: [], retestSerials: [] };

  const res = await runTransaction(db, async (tx) => {
    const bulkRes = await reserveNextDocNumber(tx, 'BULK', COLLECTIONS.BULK_IMPORTS);
    const now = serverTimestamp();

    if (scope === 'raw') {
      for (const r of eligible) {
        const obRes = await reserveNextDocNumber(tx, 'OB', COLLECTIONS.GRN);
        const lotId = makeRawLotId(r.itemCode, obRes.docNumber, r.bin);
        const lotSnap = await tx.get(doc(db, COLLECTIONS.RAW_STOCK, lotId));

        tx.set(obRes.docRef, {
          grnNumber: obRes.docNumber,
          isPseudo: true,
          pseudoPrefix: 'OB',
          poId: bulkRes.docNumber,
          poNumber: bulkRes.docNumber,
          supplierCode: 'OPENING-BULK',
          supplierName: 'Bulk Import Opening Stock',
          invoiceNumber: bulkRes.docNumber,
          receivedDate: new Date().toISOString().slice(0, 10),
          status: 'Inwarded',
          iqcStatus: 'Completed',
          iqcNumber: obRes.docNumber,
          stockImpacted: true,
          unitCost: Number(r.unitCost || 0),
          cost: Math.round(Number(r.qty) * Number(r.unitCost || 0) * 100) / 100,
          costBreakdown: {
            material: Math.round(Number(r.qty) * Number(r.unitCost || 0) * 100) / 100,
            charges: 0,
            gst: 0,
            freight: 0,
          },
          items: [
            {
              itemCode: r.itemCode,
              description: r.description || r.itemCode,
              uom: r.uom || 'NOS',
              receivedQty: Number(r.qty),
              acceptedQty: Number(r.qty),
              rejectedQty: 0,
              unitCost: Number(r.unitCost || 0),
              inwardedQty: Number(r.qty),
              iqcStatus: 'Completed',
            },
          ],
          totalReceivedQty: Number(r.qty),
          bulkBatchId: bulkRes.docNumber,
          createdAt: now,
          createdBy: currentUser.email,
        });

        tx.set(doc(db, COLLECTIONS.IQC, obRes.docNumber), {
          iqcNumber: obRes.docNumber,
          grnId: obRes.docNumber,
          grnNumber: obRes.docNumber,
          isPseudo: true,
          status: 'Closed',
          closeReason: 'Auto-passed',
          inwardStatus: 'Inwarded',
          stockImpacted: true,
          totalAccepted: Number(r.qty),
          totalRejected: 0,
          inspectedBy: currentUser.email,
          createdAt: now,
        });
        obRes.commit(now);

        const moveRes = await applyStockMovementInTx(tx, {
          scope: 'raw',
          lotId,
          preReadSnap: lotSnap,
          lotInitData: {
            itemCode: r.itemCode,
            description: r.description || r.itemCode,
            uom: r.uom || 'NOS',
            grnNumber: obRes.docNumber,
            sourceGrn: obRes.docNumber,
            batch: r.batch,
            bin: r.bin,
          },
          direction: 'IN',
          movementType: MOVEMENT_TYPES.OPENING_BALANCE,
          subType: 'BULK_IMPORT_OB',
          qty: Number(r.qty),
          location: r.bin,
          referenceDoc: bulkRes.docNumber,
          grnNumber: obRes.docNumber,
          unitCostSnapshot: Number(r.unitCost || 0),
          performedBy: currentUser,
          timestamp: now,
          notes: `Bulk import ${bulkRes.docNumber} (${obRes.docNumber})`,
        });

        createdDocs.grnIds.push(obRes.docNumber);
        createdDocs.iqcIds.push(obRes.docNumber);
        createdDocs.rawLotIds.push(lotId);
        createdDocs.rawLogIds.push(moveRes.logId);
      }
    } else {
      for (const r of eligible) {
        const lotId = makeFgLotId(r.itemCode, r.lot, r.bin);
        const lotSnap = await tx.get(doc(db, COLLECTIONS.FG_STOCK, lotId));

        const moveRes = await applyStockMovementInTx(tx, {
          scope: 'fg',
          lotId,
          preReadSnap: lotSnap,
          lotInitData: {
            itemCode: r.itemCode,
            description: r.description || r.itemCode,
            uom: 'NOS',
            lot: r.lot,
            bin: r.bin,
            serialNumbers: [],
          },
          direction: 'IN',
          movementType: MOVEMENT_TYPES.FG_INWARD,
          subType: 'BULK_IMPORT_FG',
          qty: Number(r.qty),
          location: r.bin,
          referenceDoc: bulkRes.docNumber,
          serialNumbers: r.serialNumbers,
          performedBy: currentUser,
          timestamp: now,
          notes: `Bulk FG import ${bulkRes.docNumber}`,
        });

        for (const ser of r.serialNumbers) {
          tx.set(doc(db, COLLECTIONS.FG_RETESTING, ser), {
            serial: ser,
            itemCode: r.itemCode,
            lot: r.lot,
            bin: r.bin,
            status: 'IN',
            lastAgingDate: now,
            retestCount: 0,
            bulkBatchId: bulkRes.docNumber,
            createdAt: now,
            updatedAt: now,
          });
          createdDocs.retestSerials.push(ser);
        }

        createdDocs.fgLotIds.push(lotId);
        createdDocs.fgLogIds.push(moveRes.logId);
      }
    }

    tx.set(bulkRes.docRef, {
      batchNumber: bulkRes.docNumber,
      scope,
      rowCount: eligible.length,
      collisionMode,
      status: 'Committed',
      createdDocs,
      createdAt: now,
      createdBy: currentUser.email,
    });
    bulkRes.commit(now);

    return { batchNumber: bulkRes.docNumber, importedCount: eligible.length };
  });

  await logAuditEvent({
    action: 'BULK_IMPORT_COMMITTED',
    module: 'bulkImports',
    performedBy: currentUser,
    docRef: `bulkImports/${res.batchNumber}`,
    details: `Committed ${scope.toUpperCase()} bulk import ${res.batchNumber} (${res.importedCount} rows).`,
  });

  return res;
}

export async function undoBulkImport(batchId, currentUser) {
  if (currentUser?.role !== 'admin') {
    throw new Error('Only Admin can undo a Bulk Import batch.');
  }
  const batchRef = doc(db, COLLECTIONS.BULK_IMPORTS, batchId);
  const batchSnap = await getDoc(batchRef);
  if (!batchSnap.exists()) throw new Error(`Bulk import batch ${batchId} not found.`);
  const b = batchSnap.data();
  if (b.status === 'Undone') throw new Error(`Batch ${batchId} was already undone.`);

  const created = b.createdDocs || {};
  const [rawLogSnap, fgLogSnap] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.RAW_LOG)),
    getDocs(collection(db, COLLECTIONS.FG_LOG)),
  ]);

  if (b.scope === 'raw') {
    const lotSet = new Set(created.rawLotIds || []);
    const movedOut = rawLogSnap.docs.find((d) => {
      const r = d.data();
      return (
        lotSet.has(r.lotId) &&
        (r.direction === 'OUT' || Number(r.qtyChange) < 0)
      );
    });
    if (movedOut) {
      throw new Error(
        `Cannot undo ${batchId}: stock from ${movedOut.data().lotId} has already moved OUT (${movedOut.data().referenceDoc || movedOut.id}).`
      );
    }
  } else {
    const serSet = new Set(created.retestSerials || []);
    const movedOut = fgLogSnap.docs.find((d) => {
      const r = d.data();
      return (
        (r.direction === 'OUT' || Number(r.qtyChange) < 0) &&
        (r.serialNumbers || []).some((s) => serSet.has(s))
      );
    });
    if (movedOut) {
      throw new Error(
        `Cannot undo ${batchId}: one or more serials have already moved OUT (${movedOut.data().referenceDoc || movedOut.id}).`
      );
    }
  }

  const batch = writeBatch(db);
  for (const id of created.grnIds || []) batch.delete(doc(db, COLLECTIONS.GRN, id));
  for (const id of created.iqcIds || []) batch.delete(doc(db, COLLECTIONS.IQC, id));
  for (const id of created.rawLotIds || []) batch.delete(doc(db, COLLECTIONS.RAW_STOCK, id));
  for (const id of created.rawLogIds || []) batch.delete(doc(db, COLLECTIONS.RAW_LOG, id));
  for (const id of created.fgLotIds || []) batch.delete(doc(db, COLLECTIONS.FG_STOCK, id));
  for (const id of created.fgLogIds || []) batch.delete(doc(db, COLLECTIONS.FG_LOG, id));
  for (const ser of created.retestSerials || []) batch.delete(doc(db, COLLECTIONS.FG_RETESTING, ser));

  batch.update(batchRef, {
    status: 'Undone',
    undoneAt: serverTimestamp(),
    undoneBy: currentUser.email,
  });

  await batch.commit();

  await logAuditEvent({
    action: 'BULK_IMPORT_UNDONE',
    module: 'bulkImports',
    performedBy: currentUser,
    docRef: `bulkImports/${batchId}`,
    details: `Undid bulk import batch ${batchId} safely (zero subsequent outward movement found).`,
  });

  return { batchId, status: 'Undone' };
}

// -----------------------------------------------------------------------------
// 5.6 Data Export (CSV or JSON per collection, or All JSON excluding users)
// -----------------------------------------------------------------------------
export const EXPORTABLE_COLLECTIONS = PRODUCTION_COLLECTION_NAMES.filter(
  (name) => name !== COLLECTIONS.USERS
).concat([COLLECTIONS.ITEMS, COLLECTIONS.BOMS, COLLECTIONS.AUDIT_LOGS]);

export async function exportCollectionData(collectionName) {
  if (collectionName === COLLECTIONS.USERS) {
    throw new Error('Exporting users collection is excluded by security policy.');
  }
  const snap = await getDocs(collection(db, collectionName));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function exportAllCollectionsJsonExcludingUsers() {
  const bundle = {
    exportedAt: new Date().toISOString(),
    excludedCollections: [COLLECTIONS.USERS],
    collections: {},
  };
  const snaps = await Promise.all(
    EXPORTABLE_COLLECTIONS.map(async (colName) => ({
      colName,
      rows: await exportCollectionData(colName),
    }))
  );
  for (const { colName, rows } of snaps) {
    bundle.collections[colName] = rows;
  }
  return bundle;
}

// -----------------------------------------------------------------------------
// 5.7 Test Google Chat Webhook Notification
// -----------------------------------------------------------------------------
export async function testGoogleChatWebhook({ kind, webhookUrl }) {
  const url = String(webhookUrl || '').trim();
  if (!url) throw new Error('Enter a Google Chat webhook URL first.');
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        text: `[DFI ERP Training] Test ${kind} alert triggered at ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST.`,
      }),
    });
    if (!resp.ok) {
      return { ok: false, status: resp.status, message: `Webhook returned HTTP ${resp.status}.` };
    }
    return { ok: true, status: resp.status, message: `Delivered test ${kind} message to Google Chat.` };
  } catch (err) {
    // CORS in browser on chat.googleapis.com often rejects preflight; return clear diagnostic notice
    return {
      ok: false,
      corsOrNetwork: true,
      message: `Browser webhook post encountered CORS/network restriction (${err.message}). In production the scheduled Cloud Function sends this server-side every 15 minutes.`,
    };
  }
}
