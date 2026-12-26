// =============================================================================
// Production-Aligned Seed Data Builder (v3.0.0)
// =============================================================================
// Uses production document IDs, exact status vocabularies, period counters,
// OB- pseudo GRNs for opening raw lots, IQC doc ID = GRN number, rawStock ID =
// `item~grn~bin`, mrItems ID = `MR-number~line`, `config/*`, `customers/*`,
// `erpSkuSettings/*`, and `fgRetesting/*`.
// =============================================================================

import { doc, getDoc, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { getPeriodParts } from './counterService';
import {
  DEFAULT_FG_SERIAL_MAX_LEN,
  DEFAULT_GST_MODE,
  DEFAULT_RETEST_CRITICAL_DAYS,
  DEFAULT_RETEST_NEEDED_DAYS,
  MOVEMENT_TYPES,
} from './productionStatuses';
import { makeFgLotId, makeMrItemId, makeRawLotId } from './stockLedgerService';
import { logAuditEvent } from './auditService';
import { evaluateDiagnostics, runFullDiagnostics } from './diagnosticsService';

export const SEED_VERSION = 'v3.0.0';

export function buildSeedDataset(userEmail, nowToken = new Date()) {
  const base = { isDemoData: true, createdAt: nowToken, updatedAt: nowToken };
  const { yy, yymm } = getPeriodParts();

  const suppliers = [
    { id: 'SUP-001', code: 'SUP-001', name: 'VoltCore Cells Pvt Ltd', category: 'Battery Cells', contact: 'R. Sundaram', email: 'voltcore.demo@gmail.com', phone: '98000-11101', city: 'Pune', leadTimeDays: 7, active: true, ...base },
    { id: 'SUP-002', code: 'SUP-002', name: 'Apex Copper Industries', category: 'Cables & Harness', contact: 'N. Desai', email: 'apexcable.demo@gmail.com', phone: '98000-11102', city: 'Ahmedabad', leadTimeDays: 5, active: true, ...base },
    { id: 'SUP-003', code: 'SUP-003', name: 'NexGen PCB Systems', category: 'Electronics', contact: 'S. Iyer', email: 'nexgenpcb.demo@gmail.com', phone: '98000-11103', city: 'Bengaluru', leadTimeDays: 10, active: true, ...base },
    { id: 'SUP-004', code: 'SUP-004', name: 'ShieldMold Enclosures', category: 'Mechanical', contact: 'M. Kapoor', email: 'shieldmold.demo@gmail.com', phone: '98000-11104', city: 'Chennai', leadTimeDays: 6, active: true, ...base },
  ];

  const customers = [
    { id: 'METR0-FLEET', name: 'MetroFleet EV Solutions', contact: 'R. Khanna', city: 'Delhi NCR', gstin: '07AAACM1234A1Z5', active: true, ...base },
    { id: 'SOLAR-GRID', name: 'SolarGrid Storage Systems', contact: 'A. Nair', city: 'Kochi', gstin: '32AAACS9876B1Z2', active: true, ...base },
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

  const erpSkuSettings = items.map((it) => ({
    id: it.code,
    itemCode: it.code,
    description: it.description,
    category: it.category,
    uom: it.uom,
    reorderLevel: it.reorderLevel,
    criticalDays: DEFAULT_RETEST_CRITICAL_DAYS,
    retestDays: DEFAULT_RETEST_NEEDED_DAYS,
    serialMaxLength: DEFAULT_FG_SERIAL_MAX_LEN,
    ...base,
  }));

  // Opening balances backed by OB-YYC-NNNN pseudo GRNs
  const openingDefs = [
    { obNumber: `OB-${yy}C-0001`, itemCode: 'CEL-001', description: 'Battery Cell', batch: 'B-CEL-101', bin: 'A-01', qty: 120, uom: 'NOS', unitCost: 145 },
    { obNumber: `OB-${yy}C-0002`, itemCode: 'CBL-001', description: 'Copper Cable', batch: 'B-CBL-204', bin: 'B-03', qty: 140, uom: 'MTR', unitCost: 42 },
    { obNumber: `OB-${yy}C-0003`, itemCode: 'PCB-001', description: 'Circuit Board', batch: 'B-PCB-309', bin: 'C-02', qty: 18, uom: 'NOS', unitCost: 520 },
    { obNumber: `OB-${yy}C-0004`, itemCode: 'CASE-001', description: 'Battery Case', batch: 'B-CASE-401', bin: 'D-01', qty: 0, uom: 'NOS', unitCost: 310 },
  ];

  const rawStock = openingDefs.map((o) => ({
    id: makeRawLotId(o.itemCode, o.obNumber, o.bin),
    itemCode: o.itemCode,
    description: o.description,
    grnNumber: o.obNumber,
    sourceGrn: o.obNumber,
    batch: o.batch,
    bin: o.bin,
    qty: o.qty,
    uom: o.uom,
    ...base,
  }));

  const rawLog = openingDefs
    .filter((s) => s.qty > 0)
    .map((s) => ({
      id: `RL-OPEN-${s.itemCode}`,
      ledgerScope: 'raw',
      lotId: makeRawLotId(s.itemCode, s.obNumber, s.bin),
      itemCode: s.itemCode,
      description: s.description,
      grnNumber: s.obNumber,
      batch: s.batch,
      bin: s.bin,
      uom: s.uom,
      movementType: MOVEMENT_TYPES.OPENING_BALANCE,
      type: 'OPENING_BALANCE',
      direction: 'IN',
      qty: s.qty,
      qtyChange: s.qty,
      balanceBefore: 0,
      balanceAfter: s.qty,
      location: s.bin,
      referenceDoc: 'OPENING-DEMO',
      unitCostSnapshot: s.unitCost,
      reason: 'Demo opening stock balance',
      performedBy: userEmail,
      timestamp: nowToken,
    }));

  const seededSerials = Array.from(
    { length: 14 },
    (_, i) => `FG-DFI-BP-${String(i + 1).padStart(4, '0')}`
  );
  const fgLotId = makeFgLotId('FG-DFI-BP', 'LOT-2026-01', 'FG-01');
  const fgStock = [
    {
      id: fgLotId,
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
      ledgerScope: 'fg',
      lotId: fgLotId,
      itemCode: 'FG-DFI-BP',
      description: 'DFI Battery Pack',
      lot: 'LOT-2026-01',
      bin: 'FG-01',
      uom: 'SET',
      movementType: MOVEMENT_TYPES.OPENING_BALANCE,
      type: 'OPENING_BALANCE',
      direction: 'IN',
      qty: 14,
      qtyChange: 14,
      balanceBefore: 0,
      balanceAfter: 14,
      serialNumbers: seededSerials,
      referenceDoc: 'OPENING-DEMO',
      location: 'FG-01',
      reason: 'Demo opening finished goods stock',
      performedBy: userEmail,
      timestamp: nowToken,
    },
  ];

  const fgRetesting = seededSerials.map((serial) => ({
    id: serial,
    serial,
    itemCode: 'FG-DFI-BP',
    description: 'DFI Battery Pack',
    lot: 'LOT-2026-01',
    bin: 'FG-01',
    status: 'IN',
    lastAgingDate: nowToken,
    retestCount: 0,
    ...base,
  }));

  const gr1Id = `GR-${yy}C-0001`;
  const gr2Id = `GR-${yy}C-0002`;

  const vendorGrns = [
    {
      id: gr1Id,
      grnNumber: gr1Id,
      poId: 'PO-0001',
      poNumber: 'PO-0001',
      supplierCode: 'SUP-001',
      supplierName: 'VoltCore Cells Pvt Ltd',
      invoiceNumber: 'VC-INV-8841',
      unitCost: 145,
      cost: 21750,
      costBreakdown: { material: 21750, charges: 0, gst: 0, freight: 0 },
      costHistory: [],
      items: [
        {
          itemCode: 'CEL-001',
          description: 'Battery Cell (Li-ion 3.7V 5000mAh)',
          uom: 'NOS',
          orderedQty: 300,
          receivedQty: 150,
          acceptedQty: 0,
          rejectedQty: 0,
          unitCost: 145,
          iqcStatus: 'Pending IQC',
        },
      ],
      totalReceivedQty: 150,
      stockImpacted: false,
      receivedBy: userEmail,
    },
    {
      id: gr2Id,
      grnNumber: gr2Id,
      poId: 'PO-0003',
      poNumber: 'PO-0003',
      supplierCode: 'SUP-003',
      supplierName: 'NexGen PCB Systems',
      invoiceNumber: 'NG-INV-3309',
      unitCost: 520,
      cost: 10400,
      costBreakdown: { material: 10400, charges: 0, gst: 0, freight: 0 },
      costHistory: [],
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
          unitCost: 520,
          iqcStatus: 'Inspected',
        },
      ],
      totalReceivedQty: 20,
      stockImpacted: false,
      receivedBy: userEmail,
    },
  ];

  const obGrns = openingDefs.map((o) => ({
    id: o.obNumber,
    grnNumber: o.obNumber,
    isPseudo: true,
    pseudoPrefix: 'OB',
    poId: 'OPENING-BALANCE',
    poNumber: 'OPENING-BALANCE',
    supplierCode: 'OPENING-BALANCE',
    supplierName: 'Opening Stock Balance',
    invoiceNumber: o.obNumber,
    unitCost: o.unitCost,
    cost: o.qty * o.unitCost,
    costBreakdown: { material: o.qty * o.unitCost, charges: 0, gst: 0, freight: 0 },
    costHistory: [],
    obItems: [
      {
        itemCode: o.itemCode,
        description: o.description,
        uom: o.uom,
        batch: o.batch,
        bin: o.bin,
        receivedQty: o.qty,
        acceptedQty: o.qty,
        rejectedQty: 0,
        unitCost: o.unitCost,
        inwardedQty: o.qty,
        iqcStatus: 'Inwarded',
      },
    ],
    items: [
      {
        itemCode: o.itemCode,
        description: o.description,
        uom: o.uom,
        batch: o.batch,
        bin: o.bin,
        receivedQty: o.qty,
        acceptedQty: o.qty,
        rejectedQty: 0,
        unitCost: o.unitCost,
        inwardedQty: o.qty,
        iqcStatus: 'Inwarded',
      },
    ],
    totalReceivedQty: o.qty,
    status: 'Inwarded',
    iqcStatus: 'Inwarded',
    iqcNumber: o.obNumber,
    stockImpacted: true,
    receivedBy: userEmail,
    ...base,
  }));

  // Production rule: IQC doc ID equals its GRN number!
  const iqc = [
    {
      id: gr2Id,
      iqcNumber: gr2Id,
      grnId: gr2Id,
      grnNumber: gr2Id,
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
      status: 'Closed',
      closeReason: 'Resolved',
      iqcStatus: 'Completed',
      inwardStatus: 'Pending Inward',
      stockImpacted: false,
      inspectedBy: userEmail,
      ...base,
    },
    ...obGrns.map((og) => ({
      id: og.grnNumber,
      iqcNumber: og.grnNumber,
      grnId: og.grnNumber,
      grnNumber: og.grnNumber,
      isPseudo: true,
      supplierCode: 'OPENING-BALANCE',
      supplierName: 'Opening Stock Balance',
      items: og.items,
      totalInspected: og.totalReceivedQty,
      totalAccepted: og.totalReceivedQty,
      totalRejected: 0,
      status: 'Closed',
      closeReason: 'Auto-passed',
      iqcStatus: 'Completed',
      inwardStatus: 'Inwarded',
      stockImpacted: true,
      inspectedBy: userEmail,
      inwardedBy: userEmail,
      inwardedAt: nowToken,
      ...base,
    })),
  ];

  const iqcByGrn = new Map(iqc.map((q) => [q.grnId, q]));
  const grn = [
    ...vendorGrns.map((g) => {
      const linked = iqcByGrn.get(g.grnNumber);
      const iqcStatus = linked ? (linked.totalAccepted > 0 ? 'IQC Passed' : 'IQC Failed') : 'Pending IQC';
      const status = linked ? (linked.totalAccepted > 0 ? 'IQC Passed' : 'IQC Failed') : 'Pending IQC';
      return {
        ...g,
        iqcStatus,
        iqcNumber: linked?.iqcNumber || null,
        status,
        ...base,
      };
    }),
    ...obGrns,
  ];

  const rejected = [];
  let rejSeq = 0;
  iqc
    .filter((q) => !q.isPseudo)
    .forEach((q) => {
      q.items.forEach((line) => {
        if (line.rejectedQty > 0) {
          rejSeq += 1;
          const rejNumber = `REJ-${String(rejSeq).padStart(4, '0')}`;
          rejected.push({
            id: rejNumber,
            rejectionNumber: rejNumber,
            type: 'IQC_REJECTION',
            sourceType: 'IQC',
            iqcId: q.id,
            iqcNumber: q.iqcNumber,
            grnId: q.grnId,
            grnNumber: q.grnNumber,
            poNumber: q.poNumber,
            supplierName: q.supplierName,
            itemCode: line.itemCode,
            description: line.description,
            uom: line.uom,
            qty: line.rejectedQty,
            activeBalance: line.rejectedQty,
            location: 'IQC',
            reference: q.grnNumber,
            outwardSegments: [],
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
    const grnsForPo = vendorGrns.filter((g) => g.poId === def.poNumber);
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
        ? 'Open'
        : totalReceivedQty >= totalOrderedQty
          ? 'Received'
          : 'Partly received';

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
      overdue: false,
      ...base,
    };
  });

  const orders = [
    {
      id: `WO-${yymm}-0001`,
      woNumber: `WO-${yymm}-0001`,
      bomId: 'BOM-DFI-BP',
      finishedProductCode: 'FG-DFI-BP',
      finishedProductName: 'DFI Battery Pack',
      plannedQty: 10,
      completedQty: 0,
      fgInwardedQty: 0,
      allowedSerials: [],
      requiredMaterials: [
        { itemCode: 'CEL-001', description: 'Battery Cell', uom: 'NOS', qtyPerUnit: 10, requiredQty: 100 },
        { itemCode: 'PCB-001', description: 'Circuit Board', uom: 'NOS', qtyPerUnit: 1, requiredQty: 10 },
        { itemCode: 'CBL-001', description: 'Copper Cable', uom: 'MTR', qtyPerUnit: 2, requiredQty: 20 },
        { itemCode: 'CASE-001', description: 'Battery Case', uom: 'NOS', qtyPerUnit: 1, requiredQty: 10 },
      ],
      status: 'WIP',
      rawStatus: 'Requested',
      ...base,
    },
  ];

  const mr = [
    {
      id: 'MR-0001',
      mrNumber: 'MR-0001',
      woId: orders[0].id,
      woNumber: orders[0].woNumber,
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
  ].map((mi, idx) => ({
    id: makeMrItemId('MR-0001', idx + 1),
    lineNumber: idx + 1,
    mrNumber: 'MR-0001',
    woNumber: orders[0].woNumber,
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
      status: 'Issued - awaiting GDN',
      ...base,
    },
  ];

  const gdn = [];

  const configDocs = [
    {
      id: 'costing',
      gstMode: DEFAULT_GST_MODE,
      updatedAt: nowToken,
    },
    {
      id: 'retest',
      criticalDays: DEFAULT_RETEST_CRITICAL_DAYS,
      retestDays: DEFAULT_RETEST_NEEDED_DAYS,
      updatedAt: nowToken,
    },
    {
      id: 'serialRules',
      requireWoSerialList: false,
      scanEveryFgSerial: false,
      fgSerialMaxLength: DEFAULT_FG_SERIAL_MAX_LEN,
      updatedAt: nowToken,
    },
    {
      id: 'notifications',
      enabled: false,
      grnAlert: { enabled: false, timeIst: '09:00', webhookUrl: '', lastSentDate: null },
      gdnAlert: { enabled: false, timeIst: '18:00', webhookUrl: '', lastSentDate: null },
      reorderAlert: { enabled: false, timeIst: '10:00', webhookUrl: '', lastSentDate: null },
      updatedAt: nowToken,
    },
  ];

  const counters = [
    { id: `PO-${yy}`, prefix: `PO-${yy}`, series: 'PO', current: purchaseOrders.length, updatedAt: nowToken },
    { id: `GR-${yy}`, prefix: `GR-${yy}`, series: 'GR', current: vendorGrns.length, updatedAt: nowToken },
    { id: `OB-${yy}`, prefix: `OB-${yy}`, series: 'OB', current: openingDefs.length, updatedAt: nowToken },
    { id: `ADJ-${yy}`, prefix: `ADJ-${yy}`, series: 'ADJ', current: 0, updatedAt: nowToken },
    { id: `SA-${yy}`, prefix: `SA-${yy}`, series: 'SA', current: 0, updatedAt: nowToken },
    { id: `JW-${yy}`, prefix: `JW-${yy}`, series: 'JW', current: 0, updatedAt: nowToken },
    { id: `REJ-${yy}`, prefix: `REJ-${yy}`, series: 'REJ', current: rejSeq, updatedAt: nowToken },
    { id: `RET-${yy}`, prefix: `RET-${yy}`, series: 'RET', current: 0, updatedAt: nowToken },
    { id: `WO-${yymm}`, prefix: `WO-${yymm}`, series: 'WO', current: orders.length, updatedAt: nowToken },
    { id: `MR-${yy}`, prefix: `MR-${yy}`, series: 'MR', current: mr.length, updatedAt: nowToken },
    { id: `DSP-${yy}`, prefix: `DSP-${yy}`, series: 'DSP', current: salesDispatch.length, updatedAt: nowToken },
    { id: `LOAN-${yy}`, prefix: `LOAN-${yy}`, series: 'LOAN', current: 0, updatedAt: nowToken },
    { id: `PCA-${yymm}`, prefix: `PCA-${yymm}`, series: 'PCA', current: 0, updatedAt: nowToken },
    { id: `BULK-${yy}`, prefix: `BULK-${yy}`, series: 'BULK', current: 0, updatedAt: nowToken },
    { id: 'GD', prefix: 'GD', series: 'GD', current: gdn.length, updatedAt: nowToken },
    { id: 'FG_SERIAL', prefix: 'FG_SERIAL', series: 'FG_SERIAL', current: seededSerials.length, updatedAt: nowToken },
  ];

  return {
    suppliers,
    customers,
    items,
    boms,
    erpSkuSettings,
    rawStock,
    rawLog,
    fgStock,
    fgLog,
    fgRetesting,
    purchaseOrders,
    grn,
    iqc,
    rejected,
    rejections: rejected,
    orders,
    productionOrders: orders,
    mr,
    mrItems,
    salesDispatch,
    gdn,
    configDocs,
    counters,
  };
}

export async function seedPhase1DemoData(currentUser, { force = false } = {}) {
  const versionRef = doc(db, COLLECTIONS.CONFIG, 'seedVersion');
  if (!force) {
    const existingVersion = await getDoc(versionRef);
    if (existingVersion.exists() && existingVersion.data().version === SEED_VERSION) {
      return { skipped: true, version: SEED_VERSION };
    }
  }

  const staged = buildSeedDataset(currentUser.email, serverTimestamp());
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
  writeList(COLLECTIONS.CUSTOMERS, staged.customers);
  writeList(COLLECTIONS.ITEMS, staged.items);
  writeList(COLLECTIONS.BOMS, staged.boms);
  writeList(COLLECTIONS.ERP_SKU_SETTINGS, staged.erpSkuSettings);
  writeList(COLLECTIONS.RAW_STOCK, staged.rawStock);
  writeList(COLLECTIONS.FG_STOCK, staged.fgStock);
  writeList(COLLECTIONS.FG_RETESTING, staged.fgRetesting);
  writeList(COLLECTIONS.PURCHASE_ORDERS, staged.purchaseOrders);
  writeList(COLLECTIONS.GRN, staged.grn);
  writeList(COLLECTIONS.IQC, staged.iqc);
  writeList(COLLECTIONS.REJECTED, staged.rejected);
  writeList(COLLECTIONS.ORDERS, staged.orders);
  writeList(COLLECTIONS.MR, staged.mr);
  writeList(COLLECTIONS.MR_ITEMS, staged.mrItems);
  writeList(COLLECTIONS.SALES_DISPATCH, staged.salesDispatch);
  writeList(COLLECTIONS.CONFIG, staged.configDocs);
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
    docRef: `config/seedVersion (${SEED_VERSION})`,
    newStatus: 'verified',
    details: 'Seeded consistent production v3.0.0 dataset. Diagnostics & Ledger Integrity passed with 0 errors.',
  });

  return { skipped: false, version: SEED_VERSION, checksPassed: true };
}
