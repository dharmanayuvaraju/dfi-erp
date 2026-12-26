import { collection, getDocs, limit, orderBy, query } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { canViewAttentionCard, hasModeAccess } from './accessControlService';
import { normalizePoRecord } from './poService';
import { normalizeIqcRecord } from './iqcService';

/**
 * Reads dashboard collections when permitted by the user's `allowedModes`
 * (or Firestore rules — any signed-in user may read in Round 6).
 */
async function safeGetDocs(collectionName, profile, requiredModes, constraints = []) {
  if (requiredModes && !hasModeAccess(profile, requiredModes)) {
    return { docs: [], restricted: true };
  }
  try {
    const q = constraints.length
      ? query(collection(db, collectionName), ...constraints)
      : collection(db, collectionName);
    const snapshot = await getDocs(q);
    return {
      docs: snapshot.docs.map((d) => ({ id: d.id, ...d.data() })),
      restricted: false,
    };
  } catch (err) {
    if (err?.code === 'permission-denied') {
      return { docs: [], restricted: true };
    }
    throw err;
  }
}

/**
 * Load all Dashboard metrics, low-stock alerts, and recent activity.
 * Accepts a user profile object (or falls back gracefully if role string passed).
 */
export async function fetchDashboardData(profileOrRole) {
  const profile =
    typeof profileOrRole === 'string'
      ? { role: profileOrRole }
      : profileOrRole || { role: 'user' };

  const [
    itemsRes,
    rawStockRes,
    fgStockRes,
    bomRes,
    poRes,
    grnRes,
    iqcRes,
    woRes,
    mrRes,
    dispatchRes,
    auditRes,
  ] = await Promise.all([
    safeGetDocs(COLLECTIONS.ITEMS, profile, null),
    safeGetDocs(COLLECTIONS.RAW_STOCK, profile, null),
    safeGetDocs(COLLECTIONS.FG_STOCK, profile, null),
    safeGetDocs(COLLECTIONS.BOMS, profile, null),
    safeGetDocs(COLLECTIONS.PURCHASE_ORDERS, profile, ['Procurement', 'PO-GRN Update', 'GRN', 'Inward Pipeline', 'Admin']),
    safeGetDocs(COLLECTIONS.GRN, profile, ['GRN', 'IQC', 'Raw Material', 'Inward Pipeline', 'PO-GRN Update', 'Admin']),
    safeGetDocs(COLLECTIONS.IQC, profile, ['IQC', 'Raw Material', 'Inward Pipeline', 'GRN', 'Admin']),
    safeGetDocs(COLLECTIONS.PRODUCTION_ORDERS, profile, ['MR Work Order', 'Material Request', 'Finished Goods', 'Projection', 'Admin']),
    safeGetDocs(COLLECTIONS.MR, profile, ['Material Request', 'MR Fulfilment', 'MR Work Order', 'MR Analytics', 'Admin']),
    safeGetDocs(COLLECTIONS.SALES_DISPATCH, profile, ['Sales Dispatch', 'GDN', 'Order Allocation', 'GDN Returns', 'Admin']),
    safeGetDocs(COLLECTIONS.AUDIT_LOGS, profile, null, [
      orderBy('timestamp', 'desc'),
      limit(150),
    ]),
  ]);

  // Exclude marked test records from active stock/KPI/workflow calculations
  const activeItems = itemsRes.docs.filter((item) => !item.isTestData);
  const activePos = poRes.docs.filter((d) => !d.isTestData).map(normalizePoRecord);
  const activeGrns = grnRes.docs.filter((d) => !d.isTestData);
  const activeIqcs = iqcRes.docs.filter((d) => !d.isTestData).map(normalizeIqcRecord);
  const activeWos = woRes.docs.filter((d) => !d.isTestData);
  const activeMrs = mrRes.docs.filter((d) => !d.isTestData);
  const activeDispatches = dispatchRes.docs.filter((d) => !d.isTestData);

  // Aggregate raw material stock by itemCode
  const rawQtyByItem = {};
  let totalRawStock = 0;
  for (const row of rawStockRes.docs) {
    if (row.isTestData) continue;
    const qty = Number(row.qty || 0);
    totalRawStock += qty;
    if (row.itemCode) {
      rawQtyByItem[row.itemCode] = (rawQtyByItem[row.itemCode] || 0) + qty;
    }
  }

  // Finished goods total
  const totalFgStock = fgStockRes.docs
    .filter((row) => !row.isTestData)
    .reduce((sum, row) => sum + Number(row.qty || 0), 0);

  // Low-stock alerts (only for active raw material items)
  const stockAlerts = activeItems
    .filter((item) => item.category !== 'Finished Goods')
    .map((item) => {
      const available = rawQtyByItem[item.code] || 0;
      const reorderLevel = Number(item.reorderLevel || 0);
      let status = 'healthy';
      if (available <= 0) status = 'critical';
      else if (available <= reorderLevel) status = 'low';
      return {
        code: item.code,
        description: item.description,
        uom: item.uom || 'NOS',
        available,
        reorderLevel,
        shortfall: Math.max(0, reorderLevel - available),
        status,
      };
    })
    .sort((a, b) => {
      const weight = { critical: 0, low: 1, healthy: 2 };
      return weight[a.status] - weight[b.status] || a.available - b.available;
    });

  const pendingPOs =
    poRes.restricted || !canViewAttentionCard(profile, 'pendingPOs')
      ? null
      : activePos.filter((d) =>
          ['Open', 'Partly received', 'Received - replacement awaited', 'Pending', 'Partially Received'].includes(d.status)
        ).length;

  const posWaitingGrn = poRes.restricted
    ? 0
    : activePos.filter(
        (d) =>
          !['Cancelled', 'Received', 'Short-closed', 'Completed'].includes(d.status) &&
          d.totalOrderedQty > 0 &&
          d.totalReceivedQty === 0
      ).length;

  const pendingGRNs =
    grnRes.restricted || !canViewAttentionCard(profile, 'pendingGRNs')
      ? null
      : activeGrns.filter((d) => d.iqcStatus === 'Pending IQC' || d.status === 'Pending IQC').length;

  const iqcsPendingInward = iqcRes.restricted
    ? 0
    : activeIqcs.filter(
        (d) =>
          (d.inwardStatus === 'Pending Inward' || !d.stockImpacted) &&
          Number(d.totalAccepted || 0) > 0
      ).length;

  const pendingIQCs =
    iqcRes.restricted || !canViewAttentionCard(profile, 'pendingIQCs')
      ? null
      : activeIqcs.filter((d) => d.status === 'Pending' || d.inwardStatus === 'Pending Inward').length;

  const activeWOs =
    woRes.restricted || !canViewAttentionCard(profile, 'activeWOs')
      ? null
      : activeWos.filter((d) => ['WIP', 'Hold', 'Planned'].includes(d.status)).length;

  const openMrList = mrRes.restricted
    ? []
    : activeMrs.filter((d) => ['Pending', 'Partially Fulfilled'].includes(d.status));

  const pendingMRs =
    mrRes.restricted || !canViewAttentionCard(profile, 'pendingMRs')
      ? null
      : openMrList.length;

  const wosWithOpenMrCount = (() => {
    if (woRes.restricted || mrRes.restricted) return 0;
    const activeWoSet = new Set(
      activeWos
        .filter((w) => w.status !== 'Completed' && w.status !== 'Cancelled')
        .map((w) => w.woNumber || w.id)
    );
    const matched = new Set();
    for (const m of openMrList) {
      const ref = m.woNumber || m.woId;
      if (ref && activeWoSet.has(ref)) matched.add(ref);
    }
    return matched.size;
  })();

  const pendingDispatches =
    dispatchRes.restricted || !canViewAttentionCard(profile, 'pendingDispatches')
      ? null
      : activeDispatches.filter((d) => d.status !== 'Dispatched' && d.status !== 'Cancelled').length;

  // Next step priority banner (Item 3):
  // 1) POs with nothing received
  // 2) GRNs with IQC pending
  // 3) IQCs accepted but not inwarded
  // 4) WOs with an open MR
  // 5) FG available with a pending dispatch
  let nextStep = { text: 'Everything is up to date', moduleId: null };
  if (posWaitingGrn > 0) {
    nextStep = {
      text:
        posWaitingGrn === 1
          ? '1 PO is waiting for a GRN'
          : `${posWaitingGrn} POs are waiting for a GRN`,
      moduleId: 'grn',
    };
  } else if (pendingGRNs > 0) {
    nextStep = {
      text:
        pendingGRNs === 1
          ? '1 GRN is waiting for IQC inspection'
          : `${pendingGRNs} GRNs are waiting for IQC inspection`,
      moduleId: 'iqc',
    };
  } else if (iqcsPendingInward > 0) {
    nextStep = {
      text:
        iqcsPendingInward === 1
          ? '1 inspected lot is ready for Raw Material Inward'
          : `${iqcsPendingInward} inspected lots are ready for Raw Material Inward`,
      moduleId: 'raw-stock',
    };
  } else if (wosWithOpenMrCount > 0) {
    nextStep = {
      text:
        wosWithOpenMrCount === 1
          ? '1 Work Order has an open Material Request to issue'
          : `${wosWithOpenMrCount} Work Orders have open Material Requests to issue`,
      moduleId: 'material-issue',
    };
  } else if (totalFgStock > 0 && pendingDispatches > 0) {
    nextStep = {
      text:
        pendingDispatches === 1
          ? '1 pending dispatch is ready for GDN'
          : `${pendingDispatches} pending dispatches are ready for GDN`,
      moduleId: 'dispatch',
    };
  }

  // Live Ready-to-Deliver & Buildable Battery Pack summary
  const pendingDispatchQty = dispatchRes.restricted
    ? 0
    : activeDispatches
        .filter((d) => d.status !== 'Dispatched' && d.status !== 'Cancelled')
        .reduce((sum, d) => sum + Number(d.requestedQty || 0), 0);

  const fgLots = fgStockRes.docs
    .filter((row) => !row.isTestData && Number(row.qty || 0) > 0)
    .map((row) => ({
      id: row.id,
      itemCode: row.itemCode,
      description: row.description || row.itemCode,
      lot: row.lot || '—',
      bin: row.bin || '—',
      qty: Number(row.qty || 0),
    }));

  const primaryBom = bomRes.docs.find((b) => b.active !== false) || bomRes.docs[0] || null;
  let buildableFromRaw = null;
  let bottleneckItem = null;
  if (primaryBom && Array.isArray(primaryBom.components) && primaryBom.components.length > 0) {
    let minUnits = Infinity;
    for (const comp of primaryBom.components) {
      const need = Number(comp.qty || 0);
      if (need <= 0) continue;
      const have = rawQtyByItem[comp.itemCode] || 0;
      const possible = Math.floor(have / need);
      if (possible < minUnits) {
        minUnits = possible;
        bottleneckItem = {
          code: comp.itemCode,
          description: comp.description || comp.itemCode,
          available: have,
          requiredPerPack: need,
        };
      }
    }
    buildableFromRaw = minUnits === Infinity ? 0 : minUnits;
  }

  const readyToDeliver = dispatchRes.restricted
    ? totalFgStock
    : Math.max(0, totalFgStock - pendingDispatchQty);

  const isEmpty =
    activeItems.length === 0 &&
    rawStockRes.docs.length === 0 &&
    fgStockRes.docs.length === 0;

  return {
    nextStep,
    kpis: {
      totalRawStock: canViewAttentionCard(profile, 'totalRawStock') ? totalRawStock : null,
      totalFgStock: canViewAttentionCard(profile, 'totalFgStock') ? totalFgStock : null,
      pendingPOs,
      pendingGRNs,
      pendingIQCs,
      activeWOs,
      pendingMRs,
      pendingDispatches,
    },
    liveDelivery: {
      productName: primaryBom?.finishedProductName || 'DFI Battery Pack',
      productCode: primaryBom?.finishedProductCode || 'FG-DFI-BP',
      fgOnHand: totalFgStock,
      pendingDispatchQty: dispatchRes.restricted ? null : pendingDispatchQty,
      readyToDeliver,
      buildableFromRaw,
      bottleneckItem,
      fgLots,
    },
    stockAlerts,
    recentActivities: auditRes.docs,
    isEmpty,
    counts: {
      items: activeItems.length,
      rawStockBatches: rawStockRes.docs.length,
      fgStockBatches: fgStockRes.docs.length,
    },
  };
}
