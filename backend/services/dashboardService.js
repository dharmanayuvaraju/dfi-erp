import { collection, getDocs, limit, orderBy, query } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { canRoleAccess } from '../../frontend/src/constants/roles';

/**
 * Safely reads a collection only when the current role is allowed by
 * firestore.rules, preventing avoidable permission-denied noise while
 * keeping strict RBAC enforcement intact.
 */
async function safeGetDocs(collectionName, userRole, allowedRoles, constraints = []) {
  if (!canRoleAccess(userRole, allowedRoles)) {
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
 * Load all Phase 1 Dashboard metrics, low-stock alerts, and recent activity.
 */
export async function fetchDashboardData(userRole) {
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
    safeGetDocs(COLLECTIONS.ITEMS, userRole, ['all']),
    safeGetDocs(COLLECTIONS.RAW_STOCK, userRole, ['all']),
    safeGetDocs(COLLECTIONS.FG_STOCK, userRole, ['all']),
    safeGetDocs(COLLECTIONS.BOMS, userRole, ['all']),
    safeGetDocs(COLLECTIONS.PURCHASE_ORDERS, userRole, ['purchase', 'stores', 'quality', 'accounts']),
    safeGetDocs(COLLECTIONS.GRN, userRole, ['purchase', 'stores', 'quality', 'accounts']),
    safeGetDocs(COLLECTIONS.IQC, userRole, ['quality', 'stores', 'purchase', 'accounts']),
    safeGetDocs(COLLECTIONS.PRODUCTION_ORDERS, userRole, ['production', 'stores', 'quality', 'dispatch', 'accounts']),
    safeGetDocs(COLLECTIONS.MR, userRole, ['production', 'stores', 'accounts']),
    safeGetDocs(COLLECTIONS.SALES_DISPATCH, userRole, ['dispatch', 'stores', 'production', 'accounts']),
    safeGetDocs(COLLECTIONS.AUDIT_LOGS, userRole, ['all'], [
      orderBy('timestamp', 'desc'),
      limit(12),
    ]),
  ]);

  // Aggregate raw material stock by itemCode
  const rawQtyByItem = {};
  let totalRawStock = 0;
  for (const row of rawStockRes.docs) {
    const qty = Number(row.qty || 0);
    totalRawStock += qty;
    if (row.itemCode) {
      rawQtyByItem[row.itemCode] = (rawQtyByItem[row.itemCode] || 0) + qty;
    }
  }

  // Finished goods total
  const totalFgStock = fgStockRes.docs.reduce((sum, row) => sum + Number(row.qty || 0), 0);

  // Low-stock alerts (only for raw material items)
  const stockAlerts = itemsRes.docs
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

  const pendingPOs = poRes.restricted
    ? null
    : poRes.docs.filter((d) => ['Pending', 'Open', 'Partially Received'].includes(d.status)).length;

  const pendingGRNs = grnRes.restricted
    ? null
    : grnRes.docs.filter((d) => d.iqcStatus === 'Pending IQC' || d.status === 'Pending IQC').length;

  const pendingIQCs = iqcRes.restricted
    ? null
    : iqcRes.docs.filter((d) => d.status === 'Pending' || d.inwardStatus === 'Pending Inward').length;

  const activeWOs = woRes.restricted
    ? null
    : woRes.docs.filter((d) => ['WIP', 'Hold', 'Planned'].includes(d.status)).length;

  const pendingMRs = mrRes.restricted
    ? null
    : mrRes.docs.filter((d) => ['Pending', 'Partially Fulfilled'].includes(d.status)).length;

  const pendingDispatches = dispatchRes.restricted
    ? null
    : dispatchRes.docs.filter((d) => ['Pending', 'Ready'].includes(d.status)).length;

  // Live Ready-to-Deliver & Buildable Battery Pack summary
  const pendingDispatchQty = dispatchRes.restricted
    ? 0
    : dispatchRes.docs
        .filter((d) => ['Pending', 'Ready'].includes(d.status))
        .reduce((sum, d) => sum + Number(d.requestedQty || 0), 0);

  const fgLots = fgStockRes.docs
    .filter((row) => Number(row.qty || 0) > 0)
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
    itemsRes.docs.length === 0 &&
    rawStockRes.docs.length === 0 &&
    fgStockRes.docs.length === 0;

  return {
    kpis: {
      totalRawStock,
      totalFgStock,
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
      items: itemsRes.docs.length,
      rawStockBatches: rawStockRes.docs.length,
      fgStockBatches: fgStockRes.docs.length,
    },
  };
}
