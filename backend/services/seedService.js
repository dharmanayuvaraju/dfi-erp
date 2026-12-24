// =============================================================================
// Consistent, Idempotent Fictional Demo Data Seeder (v2.1.0)
// =============================================================================
// Guarantees:
// - Standardized status vocabulary (iqc.iqcStatus = "Completed",
//   grn.iqcStatus in {Pending IQC, Completed}, grn.items[].iqcStatus in
//   {Pending IQC, Inspected, Completed}).
// - Pure payload builder (`buildSeedDataset`) allows staging & running full
//   diagnostics BEFORE any Firestore writes occur during Reset Demo Data.
// - Sets ALL 10 counters to max(seeded, highest doc number).
// =============================================================================

import { doc, getDoc, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { logAuditEvent } from './auditService';
import { evaluateDiagnostics, runFullDiagnostics } from './diagnosticsService';

export const SEED_VERSION = 'v2.1.0';

/**
 * Builds the entire consistent demo dataset in memory using plain objects so
 * diagnostics can validate it BEFORE committing to Firestore.
 */
export function buildSeedDataset(userEmail, nowToken = new Date()) {
  const base = { isDemoData: true, createdAt: nowToken, updatedAt: nowToken };

  const suppliers = [
    { id: 'SUP-001', code: 'SUP-001', name: 'VoltCore Cells Pvt Ltd', category: 'Battery Cells', contact: 'R. Sundaram', email: 'voltcore.demo@gmail.com', phone: '98000-11101', city: 'Pune', leadTimeDays: 7, active: true, ...base },
    { id: 'SUP-002', code: 'SUP-002', name: 'Apex Copper Industries', category: 'Cables & Harness', contact: 'N. Desai', email: 'apexcable.demo@gmail.com', phone: '98000-11102', city: 'Ahmedabad', leadTimeDays: 5, active: true, ...base },
    { id: 'SUP-003', code: 'SUP-003', name: 'NexGen PCB Systems', category: 'Electronics', contact: 'S. Iyer', email: 'nexgenpcb.demo@gmail.com', phone: '98000-11103', city: 'Bengaluru', leadTimeDays: 10, active: true, ...base },
    { id: 'SUP-004', code: 'SUP-004', name: 'ShieldMold Enclosures', category: 'Mechanical', contact: 'M. Kapoor', email: 'shieldmold.demo@gmail.com', phone: '98000-11104', city: 'Chennai', leadTimeDays: 6, active: true, ...base },
  ];

  const items = [
    { id: 'CEL-001', code: 'CEL-001', description: 'Battery Cell (Li-ion 3.7V 5000mAh)', category: 'Raw Material', uom: 'NOS', reorderLevel: 200, unitCost: 145, active: true, ...base },
    { id: 'CBL-001', code: 'CBL-001', description: 'Copper Cable (12 AWG Insulated)', category: 'Raw Material', uom: 'MTR', reorderLevel: 80, unitCost: 42, active: true, ...base },
    { id: 'PCB-001', code: 'PCB-001', description: 'Circuit Board (BMS Protection PCB)', category: 'Raw Material', uom: 'NOS', reorderLevel: 30, unitCost: 520, active: true, ...base },
    { id: 'CASE-001', code: 'CASE-001', description: 'Battery Case (ABS Flame Retardant)', category: 'Raw Material', uom: 'NOS', reorderLevel: 25, unitCost: 310, active: true, ...base },
    { id: 'FG-DFI-BP', code: 'FG-DFI-BP', description: 'DFI Battery Pack (Finished Product)', category: 'Finished Goods', uom: 'SET', reorderLevel: 10, unitCost: 2950, active: true, ...base },
  ];

  const boms = [
    {
      id: 'BOM-DFI-BP',
      finishedProductCode: 'FG-DFI-BP',
      finishedProductName: 'DFI Battery Pack',
      version: 'v1.0',
      active: true,
      components: [
        { itemCode: 'CEL-001', description: 'Battery Cell', qty: 10, uom: 'NOS' },
        { itemCode: 'PCB-001', description: 'Circuit Board', qty: 1, uom: 'NOS' },
        { itemCode: 'CBL-001', description: 'Copper Cable', qty: 2, uom: 'MTR' },
        { itemCode: 'CASE-001', description: 'Battery Case', qty: 1, uom: 'NOS' },
      ],
      ...base,
    },
  ];

  const rawStock = [
    { id: 'RS-CEL-001-B101', itemCode: 'CEL-001', description: 'Battery Cell', batch: 'B-CEL-101', bin: 'A-01', qty: 120, uom: 'NOS', ...base },
    { id: 'RS-CBL-001-B204', itemCode: 'CBL-001', description: 'Copper Cable', batch: 'B-CBL-204', bin: 'B-03', qty: 140, uom: 'MTR', ...base },
    { id: 'RS-PCB-001-B309', itemCode: 'PCB-001', description: 'Circuit Board', batch: 'B-PCB-309', bin: 'C-02', qty: 18, uom: 'NOS', ...base },
    { id: 'RS-CASE-001-B401', itemCode: 'CASE-001', description: 'Battery Case', batch: 'B-CASE-401', bin: 'D-01', qty: 0, uom: 'NOS', ...base },
  ];

  const rawLog = rawStock
    .filter((s) => s.qty > 0)
    .map((s) => ({
      id: `RL-OPEN-${s.itemCode}`,
      itemCode: s.itemCode,
      description: s.description,
      batch: s.batch,
      bin: s.bin,
      uom: s.uom,
      type: 'INWARD',
      qtyChange: s.qty,
      balanceBefore: 0,
      balanceAfter: s.qty,
      referenceDoc: 'OPENING-DEMO',
      reason: 'Demo opening stock balance',
      performedBy: userEmail,
      timestamp: nowToken,
    }));

  const seededSerials = Array.from(
    { length: 14 },
    (_, i) => `FG-DFI-BP-${String(i + 1).padStart(4, '0')}`
  );
  const fgStock = [
    {
      id: 'FG-DFI-BP-LOT1',
      itemCode: 'FG-DFI-BP',
      description: 'DFI Battery Pack',
      lot: 'LOT-2026-01',
      bin: 'FG-01',
      qty: 14,
      uom: 'SET',
      serialNumbers: seededSerials,
      ...base,
    },
  ];

  const fgLog = [
    {
      id: 'FL-OPEN-FG-DFI-BP',
      itemCode: 'FG-DFI-BP',
      description: 'DFI Battery Pack',
      lot: 'LOT-2026-01',
      bin: 'FG-01',
      uom: 'SET',
      type: 'INWARD',
      qtyChange: 14,
      balanceBefore: 0,
      balanceAfter: 14,
      serialNumbers: seededSerials,
      referenceDoc: 'OPENING-DEMO',
      reason: 'Demo opening finished goods stock',
      performedBy: userEmail,
      timestamp: nowToken,
    },
  ];

  const rawGrns = [
    {
      id: 'GR-0001',
      grnNumber: 'GR-0001',
      poId: 'PO-0001',
      poNumber: 'PO-0001',
      supplierCode: 'SUP-001',
      supplierName: 'VoltCore Cells Pvt Ltd',
      invoiceNumber: 'VC-INV-8841',
      items: [
        {
          itemCode: 'CEL-001',
          description: 'Battery Cell (Li-ion 3.7V 5000mAh)',
          uom: 'NOS',
          orderedQty: 300,
          receivedQty: 150,
          acceptedQty: 0,
          rejectedQty: 0,
          iqcStatus: 'Pending IQC',
        },
      ],
      totalReceivedQty: 150,
      stockImpacted: false,
      receivedBy: userEmail,
    },
    {
      id: 'GR-0002',
      grnNumber: 'GR-0002',
      poId: 'PO-0003',
      poNumber: 'PO-0003',
      supplierCode: 'SUP-003',
      supplierName: 'NexGen PCB Systems',
      invoiceNumber: 'NG-INV-3309',
      items: [
        {
          itemCode: 'PCB-001',
          description: 'Circuit Board (BMS Protection PCB)',
          uom: 'NOS',
          orderedQty: 20,
          receivedQty: 20,
          acceptedQty: 18,
          rejectedQty: 2,
          rejectionReason: 'Solder Bridge / PCB Defect',
          iqcStatus: 'Inspected',
        },
      ],
      totalReceivedQty: 20,
      stockImpacted: false,
      receivedBy: userEmail,
    },
  ];

  const iqc = [
    {
      id: 'IQC-0001',
      iqcNumber: 'IQC-0001',
      grnId: 'GR-0002',
      grnNumber: 'GR-0002',
      poNumber: 'PO-0003',
      supplierCode: 'SUP-003',
      supplierName: 'NexGen PCB Systems',
      items: [
        {
          itemCode: 'PCB-001',
          description: 'Circuit Board (BMS Protection PCB)',
          uom: 'NOS',
          receivedQty: 20,
          acceptedQty: 18,
          rejectedQty: 2,
          rejectionReason: 'Solder Bridge / PCB Defect',
          inwardedQty: 0,
          batch: '',
          bin: '',
        },
      ],
      totalInspected: 20,
      totalAccepted: 18,
      totalRejected: 2,
      status: 'Completed',
      iqcStatus: 'Completed',
      inwardStatus: 'Pending Inward',
      stockImpacted: false,
      inspectedBy: userEmail,
      ...base,
    },
  ];

  const iqcByGrn = new Map(iqc.map((q) => [q.grnId, q]));
  const grn = rawGrns.map((g) => {
    const linked = iqcByGrn.get(g.grnNumber);
    const iqcStatus = linked ? 'Completed' : 'Pending IQC';
    const status = linked
      ? linked.totalAccepted > 0
        ? 'IQC Completed (Pending Inward)'
        : 'IQC Rejected'
      : 'Pending IQC';
    return {
      ...g,
      iqcStatus,
      iqcNumber: linked?.iqcNumber || null,
      status,
      ...base,
    };
  });

  const rejections = [];
  let rejSeq = 0;
  iqc.forEach((q) => {
    q.items.forEach((line) => {
      if (line.rejectedQty > 0) {
        rejSeq += 1;
        const rejNumber = `REJ-${String(rejSeq).padStart(4, '0')}`;
        rejections.push({
          id: rejNumber,
          rejectionNumber: rejNumber,
          sourceType: 'IQC',
          iqcId: q.iqcNumber,
          iqcNumber: q.iqcNumber,
          grnId: q.grnId,
          grnNumber: q.grnNumber,
          poNumber: q.poNumber,
          supplierName: q.supplierName,
          itemCode: line.itemCode,
          description: line.description,
          uom: line.uom,
          qty: line.rejectedQty,
          reason: line.rejectionReason,
          status: 'Open',
          dispositionNote: '',
          reportedBy: userEmail,
          ...base,
        });
      }
    });
  });

  const poDefinitions = [
    {
      poNumber: 'PO-0001',
      supplierCode: 'SUP-001',
      supplierName: 'VoltCore Cells Pvt Ltd',
      items: [{ itemCode: 'CEL-001', description: 'Battery Cell (Li-ion 3.7V 5000mAh)', uom: 'NOS', orderedQty: 300, rate: 145 }],
    },
    {
      poNumber: 'PO-0002',
      supplierCode: 'SUP-004',
      supplierName: 'ShieldMold Enclosures',
      items: [{ itemCode: 'CASE-001', description: 'Battery Case (ABS Flame Retardant)', uom: 'NOS', orderedQty: 50, rate: 310 }],
    },
    {
      poNumber: 'PO-0003',
      supplierCode: 'SUP-003',
      supplierName: 'NexGen PCB Systems',
      items: [{ itemCode: 'PCB-001', description: 'Circuit Board (BMS Protection PCB)', uom: 'NOS', orderedQty: 20, rate: 520 }],
    },
  ];

  const purchaseOrders = poDefinitions.map((def) => {
    const grnsForPo = grn.filter((g) => g.poId === def.poNumber);
    const itemsWithReceipts = def.items.map((line) => {
      const receivedQty = grnsForPo.reduce((sum, g) => {
        const match = g.items.find((gl) => gl.itemCode === line.itemCode);
        return sum + (match ? Number(match.receivedQty || 0) : 0);
      }, 0);
      return { ...line, receivedQty, amount: line.orderedQty * line.rate };
    });
    const totalOrderedQty = itemsWithReceipts.reduce((s, l) => s + l.orderedQty, 0);
    const totalReceivedQty = itemsWithReceipts.reduce((s, l) => s + l.receivedQty, 0);
    const totalAmount = itemsWithReceipts.reduce((s, l) => s + l.amount, 0);
    const status =
      totalReceivedQty <= 0
        ? 'Pending'
        : totalReceivedQty >= totalOrderedQty
        ? 'Completed'
        : 'Partially Received';

    return {
      id: def.poNumber,
      poNumber: def.poNumber,
      supplierCode: def.supplierCode,
      supplierName: def.supplierName,
      items: itemsWithReceipts,
      totalOrderedQty,
      totalReceivedQty,
      totalAmount,
      status,
      ...base,
    };
  });

  const productionOrders = [
    {
      id: 'WO-0001',
      woNumber: 'WO-0001',
      bomId: 'BOM-DFI-BP',
      finishedProductCode: 'FG-DFI-BP',
      finishedProductName: 'DFI Battery Pack',
      plannedQty: 10,
      completedQty: 0,
      fgInwardedQty: 0,
      requiredMaterials: [
        { itemCode: 'CEL-001', description: 'Battery Cell', uom: 'NOS', qtyPerUnit: 10, requiredQty: 100 },
        { itemCode: 'PCB-001', description: 'Circuit Board', uom: 'NOS', qtyPerUnit: 1, requiredQty: 10 },
        { itemCode: 'CBL-001', description: 'Copper Cable', uom: 'MTR', qtyPerUnit: 2, requiredQty: 20 },
        { itemCode: 'CASE-001', description: 'Battery Case', uom: 'NOS', qtyPerUnit: 1, requiredQty: 10 },
      ],
      status: 'WIP',
      ...base,
    },
  ];

  const mr = [
    {
      id: 'MR-0001',
      mrNumber: 'MR-0001',
      woId: 'WO-0001',
      woNumber: 'WO-0001',
      finishedProductCode: 'FG-DFI-BP',
      finishedProductName: 'DFI Battery Pack',
      department: 'Production',
      lineCount: 4,
      totalRequestedQty: 140,
      totalIssuedQty: 0,
      status: 'Pending',
      ...base,
    },
  ];

  const mrItems = [
    { itemCode: 'CEL-001', description: 'Battery Cell', uom: 'NOS', requestedQty: 100 },
    { itemCode: 'PCB-001', description: 'Circuit Board', uom: 'NOS', requestedQty: 10 },
    { itemCode: 'CBL-001', description: 'Copper Cable', uom: 'MTR', requestedQty: 20 },
    { itemCode: 'CASE-001', description: 'Battery Case', uom: 'NOS', requestedQty: 10 },
  ].map((mi) => ({
    id: `MR-0001-${mi.itemCode}`,
    mrNumber: 'MR-0001',
    woNumber: 'WO-0001',
    ...mi,
    issuedQty: 0,
    status: 'Pending',
    ...base,
  }));

  const salesDispatch = [
    {
      id: 'DSP-0001',
      dispatchNumber: 'DSP-0001',
      customerName: 'MetroFleet EV Solutions',
      itemCode: 'FG-DFI-BP',
      requestedQty: 5,
      status: 'Pending',
      ...base,
    },
  ];

  const gdn = [];

  const counters = [
    { id: 'PO', prefix: 'PO', current: purchaseOrders.length, updatedAt: nowToken },
    { id: 'GR', prefix: 'GR', current: grn.length, updatedAt: nowToken },
    { id: 'IQC', prefix: 'IQC', current: iqc.length, updatedAt: nowToken },
    { id: 'REJ', prefix: 'REJ', current: rejSeq, updatedAt: nowToken },
    { id: 'RET', prefix: 'RET', current: 0, updatedAt: nowToken },
    { id: 'WO', prefix: 'WO', current: productionOrders.length, updatedAt: nowToken },
    { id: 'MR', prefix: 'MR', current: mr.length, updatedAt: nowToken },
    { id: 'DSP', prefix: 'DSP', current: salesDispatch.length, updatedAt: nowToken },
    { id: 'GD', prefix: 'GD', current: gdn.length, updatedAt: nowToken },
    { id: 'FG_SERIAL', prefix: 'FG_SERIAL', current: seededSerials.length, updatedAt: nowToken },
  ];

  return {
    suppliers,
    items,
    boms,
    rawStock,
    rawLog,
    fgStock,
    fgLog,
    purchaseOrders,
    grn,
    iqc,
    rejections,
    productionOrders,
    mr,
    mrItems,
    salesDispatch,
    gdn,
    counters,
  };
}

export async function seedPhase1DemoData(currentUser, { force = false } = {}) {
  const versionRef = doc(db, COLLECTIONS.META, 'seedVersion');
  if (!force) {
    const existingVersion = await getDoc(versionRef);
    if (existingVersion.exists() && existingVersion.data().version === SEED_VERSION) {
      return { skipped: true, version: SEED_VERSION };
    }
  }

  const staged = buildSeedDataset(currentUser.email, serverTimestamp());

  // Validate staged dataset in memory BEFORE committing
  const preCheck = evaluateDiagnostics(staged);
  if (preCheck.issues.length > 0) {
    throw new Error(
      `Seed dataset failed pre-check: ${preCheck.issues[0].doc} — ${preCheck.issues[0].message}`
    );
  }

  const batch = writeBatch(db);
  const writeList = (colName, rows) => {
    rows.forEach(({ id, ...rest }) => {
      batch.set(doc(db, colName, id), rest);
    });
  };

  writeList(COLLECTIONS.SUPPLIERS, staged.suppliers);
  writeList(COLLECTIONS.ITEMS, staged.items);
  writeList(COLLECTIONS.BOMS, staged.boms);
  writeList(COLLECTIONS.RAW_STOCK, staged.rawStock);
  writeList(COLLECTIONS.FG_STOCK, staged.fgStock);
  writeList(COLLECTIONS.PURCHASE_ORDERS, staged.purchaseOrders);
  writeList(COLLECTIONS.GRN, staged.grn);
  writeList(COLLECTIONS.IQC, staged.iqc);
  writeList(COLLECTIONS.REJECTIONS, staged.rejections);
  writeList(COLLECTIONS.PRODUCTION_ORDERS, staged.productionOrders);
  writeList(COLLECTIONS.MR, staged.mr);
  writeList(COLLECTIONS.MR_ITEMS, staged.mrItems);
  writeList(COLLECTIONS.SALES_DISPATCH, staged.salesDispatch);
  writeList(COLLECTIONS.COUNTERS, staged.counters);

  for (const l of staged.rawLog) {
    const ref = doc(db, COLLECTIONS.RAW_LOG, l.id);
    const snap = await getDoc(ref);
    if (!snap.exists() || force) {
      const rest = { ...l };
      delete rest.id;
      batch.set(ref, rest);
    }
  }

  for (const l of staged.fgLog) {
    const ref = doc(db, COLLECTIONS.FG_LOG, l.id);
    const snap = await getDoc(ref);
    if (!snap.exists() || force) {
      const rest = { ...l };
      delete rest.id;
      batch.set(ref, rest);
    }
  }

  await batch.commit();

  const liveCheck = await runFullDiagnostics();
  const criticalErrors = liveCheck.issues.filter((i) => i.severity === 'error');
  if (criticalErrors.length > 0) {
    throw new Error(
      `Seed verification failed (${criticalErrors.length} error(s)): ${criticalErrors[0].doc} — ${criticalErrors[0].message}`
    );
  }

  await setDoc(versionRef, {
    version: SEED_VERSION,
    seededAt: serverTimestamp(),
    seededBy: currentUser.email,
    checksPassed: true,
  });

  await logAuditEvent({
    action: 'DEMO_DATA_SEEDED',
    module: 'admin',
    performedBy: currentUser,
    docRef: `meta/seedVersion (${SEED_VERSION})`,
    newStatus: 'verified',
    details:
      'Seeded consistent v2.1 demo dataset (PO-0001..0003, GR-0001..0002, IQC-0001→GR-0002, REJ-0001→IQC-0001, WO-0001, MR-0001, DSP-0001, all counters). Diagnostics passed with 0 errors.',
  });

  return { skipped: false, version: SEED_VERSION, checksPassed: true };
}
