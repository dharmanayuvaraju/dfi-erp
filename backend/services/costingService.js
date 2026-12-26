// =============================================================================
// Round 2 Costing Engine — GRN Costing, PO-Wise Landing Cost, OB Cost Sheet
// =============================================================================
// Rules enforced:
// 1. Cost lives ONLY on the GRN (`unitCost`, `cost`, `costBreakdown`, `costHistory`),
//    NEVER on the PO (PO carries ordered `rate` only).
// 2. Lot value is NEVER stored on `rawStock` or `fgStock`; always computed on read:
//    - rawStock value = lot.qty * grn.unitCost
//    - fgStock value  = lot.qty * workOrder.buildCostPerUnit
// 3. `gstMode` in `config/costing` (`'recoverable'` default | `'landed'`).
// 4. NO costing action ever alters a quantity or writes to rawLog/fgLog.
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
import { COLLECTIONS } from '../../firebase/collections';
import { logAuditEvent } from './auditService';
import { canUserCost } from './accessControlService';
import { getCostingConfig } from './configService';

function roundMoney(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

/**
 * Compute GRN cost breakdown & unitCost according to `gstMode`:
 * - recoverable: cost = material + charges + freight (GST excluded as input credit)
 * - landed:      cost = material + charges + freight + gst
 */
export function computeGrnCostSummary({
  material = 0,
  charges = 0,
  gst = 0,
  freight = 0,
  totalUnits = 0,
  gstMode = 'recoverable',
}) {
  const mat = roundMoney(material);
  const chg = roundMoney(charges);
  const tax = roundMoney(gst);
  const frt = roundMoney(freight);
  const baseTotal = mat + chg + frt;
  const effectiveCost = gstMode === 'landed' ? roundMoney(baseTotal + tax) : roundMoney(baseTotal);
  const units = Number(totalUnits || 0);
  const unitCost = units > 0 ? roundMoney(effectiveCost / units) : 0;
  return {
    gstMode,
    cost: effectiveCost,
    unitCost,
    costBreakdown: {
      material: mat,
      charges: chg,
      gst: tax,
      freight: frt,
    },
  };
}

/**
 * Dynamically computes lot value on read (NEVER saved to Firestore stock doc).
 */
export function computeRawLotValue(lot, grnByNumberMap) {
  if (!lot) return { unitCost: 0, totalValue: 0, uncosted: true };
  const grnId = lot.grnNumber || lot.sourceGrn || '';
  const grnDoc = grnByNumberMap?.get(grnId);
  const unitCost = Number(grnDoc?.unitCost ?? 0);
  const qty = Number(lot.qty || 0);
  return {
    unitCost: roundMoney(unitCost),
    totalValue: roundMoney(qty * unitCost),
    uncosted: unitCost <= 0,
  };
}

export function computeWoBuildCostPerUnit(wo, rawLogList, grnByNumberMap) {
  if (!wo) return 0;
  const woNum = wo.woNumber || wo.id;
  const qtyBase = Math.max(Number(wo.completedQty || wo.plannedQty || 0), 1);
  const issues = (rawLogList || []).filter(
    (l) =>
      (l.woNumber === woNum || l.referenceDoc === woNum) &&
      (l.direction === 'OUT' || Number(l.qtyChange) < 0)
  );
  if (issues.length === 0) return 0;
  let totalBuildCost = 0;
  for (const row of issues) {
    const grnDoc = grnByNumberMap?.get(row.grnNumber || '');
    const uc = Number(grnDoc?.unitCost ?? row.unitCostSnapshot ?? 0);
    totalBuildCost += Math.abs(Number(row.qty ?? row.qtyChange ?? 0)) * uc;
  }
  return roundMoney(totalBuildCost / qtyBase);
}

export function computeFgLotValue(lot, woMap, rawLogList, grnByNumberMap) {
  if (!lot) return { unitCost: 0, totalValue: 0, uncosted: true };
  const wo = woMap?.get(lot.woNumber) || woMap?.get(lot.referenceDoc);
  let unitCost = 0;
  if (wo) {
    unitCost = computeWoBuildCostPerUnit(wo, rawLogList, grnByNumberMap);
  }
  const qty = Number(lot.qty || 0);
  return {
    unitCost: roundMoney(unitCost),
    totalValue: roundMoney(qty * unitCost),
    uncosted: unitCost <= 0,
  };
}

/**
 * Counts how many rawStock lots will be dynamically re-valued when GRN unitCost changes.
 */
export function countImpactedLotsForGrn(grnNumber, rawStockList = []) {
  return rawStockList.filter(
    (l) => l.grnNumber === grnNumber || l.sourceGrn === grnNumber
  );
}

/**
 * Cost Update (Admin + canCost only, reason mandatory, writes GRN costHistory only).
 * Never modifies quantities or stock ledgers.
 */
export async function updateGrnUnitCost(
  { grnId, newUnitCost, reason, gst = null, charges = null, freight = null },
  currentUser
) {
  if (currentUser?.role !== 'admin' || !canUserCost(currentUser)) {
    throw new Error('Cost Update requires Admin role with canCost enabled.');
  }
  const trimmedReason = String(reason || '').trim();
  if (!trimmedReason) {
    throw new Error('A reason is mandatory for every GRN cost update.');
  }
  const uc = Number(newUnitCost);
  if (Number.isNaN(uc) || uc < 0) {
    throw new Error('New unit cost must be 0 or greater.');
  }

  const [cfg, rawStockSnap] = await Promise.all([
    getCostingConfig(),
    getDocs(collection(db, COLLECTIONS.RAW_STOCK)),
  ]);
  const impactedLots = countImpactedLotsForGrn(
    grnId,
    rawStockSnap.docs.map((d) => ({ id: d.id, ...d.data() }))
  );

  const grnRef = doc(db, COLLECTIONS.GRN, grnId);
  const nowIso = new Date().toISOString();

  const result = await runTransaction(db, async (tx) => {
    const snap = await tx.get(grnRef);
    if (!snap.exists()) throw new Error(`GRN ${grnId} does not exist.`);
    const g = snap.data();
    const totalUnits = Number(
      g.totalReceivedQty ??
        (g.items || []).reduce((sum, i) => sum + Number(i.receivedQty || 0), 0)
    );
    const oldUnitCost = Number(g.unitCost || 0);
    const oldCost = Number(g.cost || 0);

    const prevBk = g.costBreakdown || {};
    const chgVal = charges !== null && charges !== undefined ? roundMoney(charges) : roundMoney(prevBk.charges || 0);
    const gstVal = gst !== null && gst !== undefined ? roundMoney(gst) : roundMoney(prevBk.gst || 0);
    const frtVal = freight !== null && freight !== undefined ? roundMoney(freight) : roundMoney(prevBk.freight || 0);

    const newTotalCost = roundMoney(uc * Math.max(totalUnits, 1));
    const matVal = roundMoney(
      Math.max(
        0,
        newTotalCost - chgVal - frtVal - (cfg.gstMode === 'landed' ? gstVal : 0)
      )
    );

    const historyEntry = {
      by: currentUser.email,
      at: nowIso,
      oldValue: oldUnitCost,
      newValue: roundMoney(uc),
      oldTotalCost: oldCost,
      newTotalCost,
      gstMode: cfg.gstMode,
      reason: trimmedReason,
      qtyDelta: 0,
      stockMoved: false,
    };

    const nextItems = (g.items || []).map((item) => ({
      ...item,
      unitCost: roundMoney(uc),
      lineCost: roundMoney(Number(item.receivedQty || 0) * uc),
    }));

    tx.update(grnRef, {
      unitCost: roundMoney(uc),
      cost: newTotalCost,
      costBreakdown: {
        material: matVal,
        charges: chgVal,
        gst: gstVal,
        freight: frtVal,
      },
      items: nextItems,
      costHistory: [...(g.costHistory || []), historyEntry],
      costUpdatedAt: serverTimestamp(),
      costUpdatedBy: currentUser.email,
    });

    return {
      grnId,
      oldUnitCost,
      newUnitCost: roundMoney(uc),
      impactedLotsCount: impactedLots.length,
      gstMode: cfg.gstMode,
    };
  });

  await logAuditEvent({
    action: 'GRN_COST_UPDATED',
    module: 'costing',
    performedBy: currentUser,
    docRef: `grn/${grnId}`,
    details: `Updated ${grnId} unit cost ₹${result.oldUnitCost} → ₹${result.newUnitCost} (${result.impactedLotsCount} lot(s) re-valued on read, gstMode=${result.gstMode}). Reason: ${trimmedReason}`,
  });

  return result;
}

/**
 * Cost this PO (Round 2 Item 4):
 * Spreads material cost, charges + charge GST, freight & material GST across all
 * GRNs belonging to a PO proportionally, respecting `config/costing.gstMode`.
 */
export async function applyPoLandingCost(
  {
    poId,
    materialTotal,
    materialGst = 0,
    charges = 0,
    chargeGst = 0,
    freight = 0,
    reason = 'PO landing cost allocation',
  },
  currentUser
) {
  if (!canUserCost(currentUser)) {
    throw new Error('Your profile does not have canCost permission.');
  }
  const trimmedReason = String(reason || '').trim();
  if (!trimmedReason) throw new Error('Reason is mandatory.');

  const cfg = await getCostingConfig();
  const grnSnap = await getDocs(collection(db, COLLECTIONS.GRN));
  const poGrns = grnSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((g) => g.poId === poId || g.poNumber === poId);

  if (poGrns.length === 0) {
    throw new Error(`No GRNs found for PO ${poId}.`);
  }

  const totalPoReceivedUnits = poGrns.reduce(
    (sum, g) =>
      sum +
      Number(
        g.totalReceivedQty ??
          (g.items || []).reduce((s, i) => s + Number(i.receivedQty || 0), 0)
      ),
    0
  );
  if (totalPoReceivedUnits <= 0) {
    throw new Error(`PO ${poId} GRNs have 0 total received units.`);
  }

  const totalMaterial = roundMoney(materialTotal);
  const totalMatGst = roundMoney(materialGst);
  const totalCharges = roundMoney(charges);
  const totalChgGst = roundMoney(chargeGst);
  const totalFreight = roundMoney(freight);
  const totalGst = roundMoney(totalMatGst + totalChgGst);

  const summary = computeGrnCostSummary({
    material: totalMaterial,
    charges: totalCharges,
    gst: totalGst,
    freight: totalFreight,
    totalUnits: totalPoReceivedUnits,
    gstMode: cfg.gstMode,
  });

  const batch = writeBatch(db);
  const nowIso = new Date().toISOString();

  for (const g of poGrns) {
    const grnUnits = Number(
      g.totalReceivedQty ??
        (g.items || []).reduce((s, i) => s + Number(i.receivedQty || 0), 0)
    );
    const share = grnUnits / totalPoReceivedUnits;
    const grnMat = roundMoney(totalMaterial * share);
    const grnChg = roundMoney(totalCharges * share);
    const grnGst = roundMoney(totalGst * share);
    const grnFrt = roundMoney(totalFreight * share);
    const grnCost = roundMoney(summary.cost * share);
    const grnUc = grnUnits > 0 ? roundMoney(grnCost / grnUnits) : 0;

    const historyEntry = {
      by: currentUser.email,
      at: nowIso,
      oldValue: Number(g.unitCost || 0),
      newValue: grnUc,
      gstMode: cfg.gstMode,
      source: 'PO_LANDING_COST',
      poId,
      reason: trimmedReason,
      qtyDelta: 0,
      stockMoved: false,
    };

    const nextItems = (g.items || []).map((item) => ({
      ...item,
      unitCost: grnUc,
      lineCost: roundMoney(Number(item.receivedQty || 0) * grnUc),
    }));

    batch.update(doc(db, COLLECTIONS.GRN, g.id), {
      unitCost: grnUc,
      cost: grnCost,
      costBreakdown: {
        material: grnMat,
        charges: grnChg,
        gst: grnGst,
        freight: grnFrt,
        materialGst: roundMoney(totalMatGst * share),
        chargeGst: roundMoney(totalChgGst * share),
      },
      items: nextItems,
      costHistory: [...(g.costHistory || []), historyEntry],
      costUpdatedAt: serverTimestamp(),
      costUpdatedBy: currentUser.email,
    });
  }

  await batch.commit();

  await logAuditEvent({
    action: 'PO_COST_UPDATED',
    module: 'costing',
    performedBy: currentUser,
    docRef: `purchaseOrders/${poId}`,
    details: `Allocated PO ${poId} landing cost across ${poGrns.length} GRN(s) (gstMode=${cfg.gstMode}, unitCost=₹${summary.unitCost}). Reason: ${trimmedReason}`,
  });

  return { poId, grnCount: poGrns.length, ...summary };
}

/**
 * Opening Stock Cost Sheet (Round 2 Item 7):
 * Built from `OB-` pseudo-GRNs (batch by item). Applying edits rewrites ONLY
 * opening cost fields on the `OB` GRNs / `obItems`, never stock or ledger quantities.
 */
export async function listOpeningCostRows() {
  const snap = await getDocs(collection(db, COLLECTIONS.GRN));
  const obGrns = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((g) => String(g.id).startsWith('OB-') || String(g.grnNumber || '').startsWith('OB-'));

  const rows = [];
  for (const g of obGrns) {
    for (const item of g.items || []) {
      rows.push({
        grnId: g.id,
        itemCode: item.itemCode,
        description: item.description || item.itemCode,
        batch: item.batch || g.batch || g.id,
        qty: Number(item.receivedQty || 0),
        uom: item.uom || 'NOS',
        unitCost: Number(item.unitCost ?? g.unitCost ?? 0),
      });
    }
  }
  return rows;
}

export async function applyOpeningStockCosts(edits, currentUser) {
  if (!canUserCost(currentUser)) {
    throw new Error('Opening stock cost editing requires canCost permission.');
  }
  if (!Array.isArray(edits) || edits.length === 0) {
    throw new Error('No opening cost rows submitted.');
  }

  const cfg = await getCostingConfig();
  const byGrn = new Map();
  for (const e of edits) {
    const uc = Number(e.unitCost);
    if (Number.isNaN(uc) || uc < 0) {
      throw new Error(`Invalid unit cost for ${e.grnId} / ${e.itemCode}.`);
    }
    byGrn.set(e.grnId, roundMoney(uc));
  }

  const batch = writeBatch(db);
  const nowIso = new Date().toISOString();
  let updatedCount = 0;

  for (const [grnId, uc] of byGrn.entries()) {
    const ref = doc(db, COLLECTIONS.GRN, grnId);
    const snap = await getDoc(ref);
    if (!snap.exists()) continue;
    const g = snap.data();
    const totalUnits = (g.items || []).reduce((s, i) => s + Number(i.receivedQty || 0), 0);
    const newCost = roundMoney(uc * Math.max(totalUnits, 1));
    const obItems = (g.items || []).map((i) => ({
      ...i,
      unitCost: uc,
      openingCost: roundMoney(Number(i.receivedQty || 0) * uc),
    }));
    const historyEntry = {
      by: currentUser.email,
      at: nowIso,
      oldValue: Number(g.unitCost || 0),
      newValue: uc,
      gstMode: cfg.gstMode,
      source: 'OPENING_COST_SHEET',
      reason: 'Opening stock cost sheet update',
      qtyDelta: 0,
      stockMoved: false,
    };

    batch.update(ref, {
      unitCost: uc,
      cost: newCost,
      costBreakdown: { material: newCost, charges: 0, gst: 0, freight: 0 },
      obItems,
      items: obItems,
      costHistory: [...(g.costHistory || []), historyEntry],
      costUpdatedAt: serverTimestamp(),
      costUpdatedBy: currentUser.email,
    });
    updatedCount += 1;
  }

  await batch.commit();

  await logAuditEvent({
    action: 'OB_COST_UPDATED',
    module: 'costing',
    performedBy: currentUser,
    docRef: 'grn/OB-*',
    details: `Applied opening stock cost sheet across ${updatedCount} OB pseudo-GRN(s) with 0 stock/ledger changes.`,
  });

  return { updatedCount };
}
