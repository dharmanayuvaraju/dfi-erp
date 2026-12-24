// =============================================================================
// Full ERP Diagnostics Engine (Section 3)
// =============================================================================
// Pure evaluation over snapshot arrays (`evaluateDiagnostics`) so the exact
// same checks run BOTH:
//   1. Before Reset Demo Data commits (on the staged in-memory dataset).
//   2. Live in Admin & Diagnostics (`runFullDiagnostics`).
// =============================================================================

import { collection, getDocs } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { extractDocSequence } from './counterService';
import { extractSerialSequence } from './fgService';

const ALLOWED_GRN_DOC_IQC_STATUSES = new Set(['Pending IQC', 'Completed']);
const ALLOWED_GRN_LINE_IQC_STATUSES = new Set(['Pending IQC', 'Inspected', 'Completed']);

export function evaluateDiagnostics({
  items = [],
  boms = [],
  purchaseOrders = [],
  grn = [],
  iqc = [],
  rejections = [],
  productionOrders = [],
  mr = [],
  mrItems = [],
  rawStock = [],
  rawLog = [],
  fgStock = [],
  fgLog = [],
  salesDispatch = [],
  gdn = [],
  counters = [],
}) {
  const itemIds = new Set(items.map((d) => d.id || d.code));
  const bomByProduct = new Map(boms.map((b) => [b.finishedProductCode, b]));
  const poMap = new Map(purchaseOrders.map((d) => [d.id, d]));
  const grnMap = new Map(grn.map((d) => [d.id, d]));
  const iqcMap = new Map(iqc.map((d) => [d.id, d]));
  const woMap = new Map(productionOrders.map((d) => [d.id, d]));
  const mrMap = new Map(mr.map((d) => [d.id, d]));
  const mrByNumber = new Map(mr.map((d) => [d.mrNumber || d.id, d]));
  const dispatchMap = new Map(salesDispatch.map((d) => [d.id, d]));
  const counterMap = new Map(counters.map((d) => [d.id, Number(d.current || 0)]));

  const issues = [];
  const pushIssue = (severity, area, docPath, message) => {
    issues.push({ severity, area, doc: docPath, message });
  };

  // ---------------------------------------------------------------------------
  // 1. REFERENCE INTEGRITY & SUPPLIER IDENTITY (3.2)
  // ---------------------------------------------------------------------------
  for (const g of grn) {
    const poKey = g.poId || g.poNumber;
    const po = poKey ? poMap.get(poKey) : null;
    if (!po) {
      pushIssue('error', 'grn', `grn/${g.id}`, `References missing Purchase Order "${poKey || '(empty)'}".`);
    } else if (
      (g.supplierCode && po.supplierCode && g.supplierCode !== po.supplierCode) ||
      (!g.supplierCode && g.supplierName && po.supplierName && g.supplierName !== po.supplierName)
    ) {
      pushIssue(
        'error',
        'grn',
        `grn/${g.id}`,
        `Supplier mismatch with ${po.id}: GRN has "${g.supplierCode || g.supplierName}" while PO has "${po.supplierCode || po.supplierName}".`
      );
    }

    if (g.iqcStatus === 'Pending IQC' && g.stockImpacted === true) {
      pushIssue('error', 'grn', `grn/${g.id}`, 'GRN is Pending IQC but has stockImpacted=true (violates Rule #1).');
    }
  }

  for (const q of iqc) {
    const grnKey = q.grnId || q.grnNumber;
    const linkedGrn = grnKey ? grnMap.get(grnKey) : null;
    if (!linkedGrn) {
      pushIssue('error', 'iqc', `iqc/${q.id}`, `References missing GRN "${grnKey || '(empty)'}".`);
    } else if (
      (q.supplierCode && linkedGrn.supplierCode && q.supplierCode !== linkedGrn.supplierCode) ||
      (!q.supplierCode && q.supplierName && linkedGrn.supplierName && q.supplierName !== linkedGrn.supplierName)
    ) {
      pushIssue(
        'error',
        'iqc',
        `iqc/${q.id}`,
        `Supplier mismatch with ${linkedGrn.id}: IQC has "${q.supplierCode || q.supplierName}" while GRN has "${linkedGrn.supplierCode || linkedGrn.supplierName}".`
      );
    }
  }

  for (const r of rejections) {
    if (r.sourceType === 'IQC') {
      const iqcKey = r.iqcId || r.iqcNumber;
      if (!iqcKey || !iqcMap.has(iqcKey)) {
        pushIssue('error', 'rejections', `rejections/${r.id}`, `IQC rejection references missing IQC "${iqcKey || '(empty)'}".`);
      }
    }
  }

  for (const m of mr) {
    const woKey = m.woId || m.woNumber;
    const wo = woKey ? woMap.get(woKey) : null;
    if (!wo) {
      pushIssue('error', 'mr', `mr/${m.id}`, `References missing Work Order "${woKey || '(empty)'}".`);
    } else {
      if (m.woId && m.woNumber && m.woId !== m.woNumber) {
        pushIssue(
          'error',
          'mr',
          `mr/${m.id}`,
          `Reference mismatch: mr.woId ("${m.woId}") disagrees with mr.woNumber ("${m.woNumber}").`
        );
      }
      if (m.finishedProductCode && wo.finishedProductCode && m.finishedProductCode !== wo.finishedProductCode) {
        pushIssue(
          'error',
          'mr',
          `mr/${m.id}`,
          `Product mismatch: MR has "${m.finishedProductCode}" while ${wo.id} has "${wo.finishedProductCode}".`
        );
      }
    }
  }

  for (const line of mrItems) {
    if (!line.itemCode || !itemIds.has(line.itemCode)) {
      pushIssue('error', 'mrItems', `mrItems/${line.id}`, `SKU "${line.itemCode || '(empty)'}" does not exist in items.`);
    }
    const parentMr = mrByNumber.get(line.mrNumber);
    if (!parentMr) {
      pushIssue('error', 'mrItems', `mrItems/${line.id}`, `Parent MR "${line.mrNumber || '(empty)'}" does not exist.`);
    } else {
      if (line.mrNumber !== (parentMr.mrNumber || parentMr.id)) {
        pushIssue('error', 'mrItems', `mrItems/${line.id}`, `Line mrNumber "${line.mrNumber}" disagrees with parent "${parentMr.mrNumber}".`);
      }
      if (line.woNumber !== parentMr.woNumber) {
        pushIssue(
          'error',
          'mrItems',
          `mrItems/${line.id}`,
          `Line woNumber ("${line.woNumber}") disagrees with parent ${parentMr.mrNumber} ("${parentMr.woNumber}").`
        );
      }
    }
  }

  for (const dsp of salesDispatch) {
    if (!dsp.itemCode || !itemIds.has(dsp.itemCode)) {
      pushIssue('error', 'salesDispatch', `salesDispatch/${dsp.id}`, `Product SKU "${dsp.itemCode || '(empty)'}" does not exist in items.`);
    }
  }

  for (const g of gdn) {
    const dspKey = g.dispatchId || g.dispatchNumber;
    if (!dspKey || !dispatchMap.has(dspKey)) {
      pushIssue('error', 'gdn', `gdn/${g.id}`, `References missing Sales Dispatch "${dspKey || '(empty)'}".`);
    }
  }

  // ---------------------------------------------------------------------------
  // 2. COMPLETENESS
  // ---------------------------------------------------------------------------
  for (const q of iqc) {
    const rejected =
      Number(q.totalRejected ?? 0) ||
      (Array.isArray(q.items) ? q.items.reduce((s, l) => s + Number(l.rejectedQty || 0), 0) : 0);
    if (rejected > 0) {
      const linkedRej = rejections.filter(
        (r) =>
          (r.iqcId === q.id || r.iqcNumber === (q.iqcNumber || q.id)) &&
          r.sourceType !== 'Material Return'
      );
      if (linkedRej.length === 0) {
        pushIssue('error', 'iqc', `iqc/${q.id}`, `IQC has ${rejected} rejected unit(s) but no matching record in rejections.`);
      }
    }
  }

  for (const po of purchaseOrders) {
    const recQty =
      Number(po.totalReceivedQty ?? 0) ||
      (Array.isArray(po.items) ? po.items.reduce((s, l) => s + Number(l.receivedQty || 0), 0) : 0);
    if (recQty > 0) {
      const linkedGrn = grn.filter((g) => g.poId === po.id || g.poNumber === (po.poNumber || po.id));
      if (linkedGrn.length === 0) {
        pushIssue('error', 'purchaseOrders', `purchaseOrders/${po.id}`, `PO shows ${recQty} received unit(s) but no GRN document exists.`);
      }
    }
  }

  for (const g of gdn) {
    const dspKey = g.dispatchId || g.dispatchNumber;
    const dsp = dspKey ? dispatchMap.get(dspKey) : null;
    if (dsp && dsp.status !== 'Dispatched') {
      pushIssue('error', 'gdn', `gdn/${g.id}`, `Linked dispatch "${dsp.id}" has status "${dsp.status}" instead of "Dispatched".`);
    }
  }

  // ---------------------------------------------------------------------------
  // 3. REQUEST & LEDGER AGREEMENT (3.3)
  // ---------------------------------------------------------------------------
  for (const log of rawLog) {
    if (log.type === 'ISSUE') {
      const refMr = log.referenceDoc ? mrByNumber.get(log.referenceDoc) || mrMap.get(log.referenceDoc) : null;
      if (!refMr) {
        pushIssue('error', 'rawLog', `rawLog/${log.id}`, `ISSUE ledger row references missing MR "${log.referenceDoc || '(empty)'}".`);
      } else if (log.woNumber !== refMr.woNumber) {
        pushIssue(
          'error',
          'rawLog',
          `rawLog/${log.id}`,
          `ISSUE row woNumber ("${log.woNumber || '(empty)'}") disagrees with ${refMr.mrNumber} ("${refMr.woNumber}").`
        );
      }
    }
  }

  // Duplicate open MRs on WIP / Hold Work Orders
  for (const wo of productionOrders) {
    if (wo.status === 'WIP' || wo.status === 'Hold') {
      const openForWo = mr.filter(
        (m) =>
          (m.status === 'Pending' || m.status === 'Partially Fulfilled') &&
          (m.woId === wo.id || m.woNumber === (wo.woNumber || wo.id))
      );
      if (openForWo.length > 1) {
        pushIssue(
          'error',
          'mr',
          `productionOrders/${wo.id}`,
          `Work order has ${openForWo.length} open Material Requests (${openForWo.map((m) => m.mrNumber || m.id).join(', ')}). Only one open MR is allowed.`
        );
      }
    }
  }

  // Requested quantities vs WO plannedQty * BOM qtyPerUnit
  for (const m of mr) {
    if (m.status === 'Cancelled') continue;
    const wo = woMap.get(m.woId) || woMap.get(m.woNumber);
    const bom = wo ? bomByProduct.get(wo.finishedProductCode) : null;
    if (wo && bom && Array.isArray(bom.components)) {
      const planned = Number(wo.plannedQty || 0);
      const totalBomPerUnit = bom.components.reduce((s, c) => s + Number(c.qty || 0), 0);
      const maxTotalAllowed = planned * totalBomPerUnit;
      if (Number(m.totalRequestedQty || 0) > maxTotalAllowed) {
        pushIssue(
          'error',
          'mr',
          `mr/${m.id}`,
          `totalRequestedQty (${m.totalRequestedQty}) exceeds ${wo.woNumber} BOM limit (${planned} × ${totalBomPerUnit} = ${maxTotalAllowed}).`
        );
      }
      const lines = mrItems.filter((l) => l.mrNumber === (m.mrNumber || m.id));
      for (const line of lines) {
        const comp = bom.components.find((c) => c.itemCode === line.itemCode);
        if (comp) {
          const maxComp = planned * Number(comp.qty || 0);
          if (Number(line.requestedQty || 0) > maxComp) {
            pushIssue(
              'error',
              'mrItems',
              `mrItems/${line.id}`,
              `Requested ${line.requestedQty} ${line.uom} of ${line.itemCode} exceeds ${wo.woNumber} BOM limit (${maxComp}).`
            );
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 4. INSPECTION STATUS DRIFT & INWARD LEDGER MATCH (3.4)
  // ---------------------------------------------------------------------------
  for (const q of iqc) {
    const missingFields = [];
    if (!q.status) missingFields.push('status');
    if (!q.iqcStatus) missingFields.push('iqcStatus');
    if (!q.inwardStatus) missingFields.push('inwardStatus');
    if (q.totalAccepted === undefined || q.totalAccepted === null) missingFields.push('totalAccepted');
    if (q.totalRejected === undefined || q.totalRejected === null) missingFields.push('totalRejected');
    if (!q.inspectedBy) missingFields.push('inspectedBy');
    if (Array.isArray(q.items)) {
      q.items.forEach((l, idx) => {
        if (l.acceptedQty === undefined || l.rejectedQty === undefined) {
          missingFields.push(`items[${idx}].acceptedQty/rejectedQty`);
        }
      });
    }
    if (missingFields.length > 0) {
      pushIssue(
        'error',
        'iqc',
        `iqc/${q.id}`,
        `Missing required field(s): ${missingFields.join(', ')}.`
      );
    }

    const linkedGrn = grnMap.get(q.grnId || q.grnNumber);
    if (linkedGrn) {
      if (Boolean(linkedGrn.stockImpacted) !== Boolean(q.stockImpacted)) {
        pushIssue(
          'error',
          'iqc/grn',
          `grn/${linkedGrn.id}`,
          `grn.stockImpacted (${Boolean(linkedGrn.stockImpacted)}) disagrees with ${q.iqcNumber || q.id}.stockImpacted (${Boolean(q.stockImpacted)}).`
        );
      }
      if (q.inwardStatus === 'Inwarded' && q.stockImpacted && linkedGrn.status !== 'Inwarded') {
        pushIssue(
          'error',
          'iqc/grn',
          `grn/${linkedGrn.id}`,
          `${q.iqcNumber || q.id} is Inwarded, but GRN status is still "${linkedGrn.status}" instead of "Inwarded".`
        );
      }
      if (q.inwardStatus === 'Pending Inward' && linkedGrn.status === 'Inwarded') {
        pushIssue(
          'error',
          'iqc/grn',
          `grn/${linkedGrn.id}`,
          `GRN status is "Inwarded" while ${q.iqcNumber || q.id} inwardStatus is still "Pending Inward".`
        );
      }
      if (Array.isArray(linkedGrn.items)) {
        for (const gl of linkedGrn.items) {
          if (q.inwardStatus === 'Inwarded' && q.stockImpacted && gl.iqcStatus === 'Inspected') {
            pushIssue(
              'error',
              'grn',
              `grn/${linkedGrn.id}`,
              `GRN line ${gl.itemCode} has iqcStatus "Inspected" while parent inspection ${q.iqcNumber || q.id} is already Inwarded (should be "Completed").`
            );
          }
        }
      }
    }

    // Every inwarded IQC item must have a matching rawLog INWARD row with same batch & bin
    if (Array.isArray(q.items)) {
      for (const l of q.items) {
        if (Number(l.inwardedQty || 0) > 0) {
          const matchLog = rawLog.find(
            (rl) =>
              rl.type === 'INWARD' &&
              rl.referenceDoc === (q.iqcNumber || q.id) &&
              rl.itemCode === l.itemCode &&
              (!l.batch || rl.batch === l.batch) &&
              (!l.bin || rl.bin === l.bin)
          );
          if (!matchLog) {
            pushIssue(
              'error',
              'iqc/rawLog',
              `iqc/${q.id}`,
              `Item ${l.itemCode} has inwardedQty=${l.inwardedQty} (Batch ${l.batch || '—'} / Bin ${l.bin || '—'}) with no matching INWARD entry in rawLog.`
            );
          }
        }
      }
    }
  }

  for (const g of grn) {
    if (!ALLOWED_GRN_DOC_IQC_STATUSES.has(g.iqcStatus)) {
      pushIssue(
        'error',
        'grn',
        `grn/${g.id}`,
        `GRN iqcStatus "${g.iqcStatus || '(empty)'}" is not an allowed value (Pending IQC | Completed).`
      );
    }
    if (Array.isArray(g.items)) {
      for (const l of g.items) {
        if (!ALLOWED_GRN_LINE_IQC_STATUSES.has(l.iqcStatus)) {
          pushIssue(
            'error',
            'grn',
            `grn/${g.id}`,
            `GRN line ${l.itemCode} iqcStatus "${l.iqcStatus || '(empty)'}" is not allowed (Pending IQC | Inspected | Completed).`
          );
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 5. NUMBERING & FG_SERIAL COUNTER (3.1)
  // ---------------------------------------------------------------------------
  const checkPrefix = (prefix, docs, field, collectionName) => {
    let maxSeq = 0;
    const seen = new Set();
    for (const d of docs) {
      const num = d[field] || d.id;
      if (seen.has(num)) {
        pushIssue('error', collectionName, `${collectionName}/${d.id}`, `Duplicate document number "${num}".`);
      }
      seen.add(num);
      const seq = extractDocSequence(num, prefix);
      if (seq > maxSeq) maxSeq = seq;
    }
    const currentCounter = counterMap.has(prefix) ? counterMap.get(prefix) : 0;
    if (maxSeq > 0 && currentCounter < maxSeq) {
      pushIssue(
        'error',
        'counters',
        `counters/${prefix}`,
        `Counter is ${currentCounter}, lower than highest ${prefix} document number (${maxSeq}).`
      );
    }
  };

  checkPrefix('PO', purchaseOrders, 'poNumber', 'purchaseOrders');
  checkPrefix('GR', grn, 'grnNumber', 'grn');
  checkPrefix('IQC', iqc, 'iqcNumber', 'iqc');
  checkPrefix('REJ', rejections.filter((r) => (r.rejectionNumber || r.id).startsWith('REJ-')), 'rejectionNumber', 'rejections');
  checkPrefix('RET', rejections.filter((r) => (r.rejectionNumber || r.id).startsWith('RET-')), 'rejectionNumber', 'rejections');
  checkPrefix('WO', productionOrders, 'woNumber', 'productionOrders');
  checkPrefix('MR', mr, 'mrNumber', 'mr');
  checkPrefix('DSP', salesDispatch, 'dispatchNumber', 'salesDispatch');
  checkPrefix('GD', gdn, 'gdnNumber', 'gdn');

  // Check FG_SERIAL against highest serial in fgStock
  let maxFgSerial = 0;
  for (const row of fgStock) {
    for (const sn of row.serialNumbers || []) {
      const seq = extractSerialSequence(sn);
      if (seq > maxFgSerial) maxFgSerial = seq;
    }
  }
  const fgSerialCounter = counterMap.has('FG_SERIAL') ? counterMap.get('FG_SERIAL') : 0;
  if (maxFgSerial > 0 && fgSerialCounter < maxFgSerial) {
    pushIssue(
      'error',
      'counters',
      'counters/FG_SERIAL',
      `Counter is ${fgSerialCounter}, lower than highest FG serial in use (${String(maxFgSerial).padStart(4, '0')}).`
    );
  }

  // ---------------------------------------------------------------------------
  // 6. LEDGER RECONCILIATION & ORPHAN LEDGER ROWS
  // ---------------------------------------------------------------------------
  const makeKey = (item, batch, bin) => `${item || ''}|${batch || ''}|${bin || ''}`.toUpperCase();
  const rawStockKeys = new Set(rawStock.map((r) => makeKey(r.itemCode, r.batch, r.bin)));
  const fgStockKeys = new Set(fgStock.map((r) => makeKey(r.itemCode, r.lot, r.bin)));

  const rawMap = new Map();
  for (const row of rawStock) {
    const key = makeKey(row.itemCode, row.batch, row.bin);
    const entry = rawMap.get(key) || {
      scope: 'RAW',
      itemCode: row.itemCode,
      batchOrLot: row.batch || '—',
      bin: row.bin || '—',
      stockQty: 0,
      ledgerSum: 0,
    };
    entry.stockQty += Number(row.qty || 0);
    rawMap.set(key, entry);
  }
  for (const log of rawLog) {
    const key = makeKey(log.itemCode, log.batch, log.bin);
    if (!rawStockKeys.has(key)) {
      pushIssue(
        'error',
        'rawLog',
        `rawLog/${log.id}`,
        `Ledger entry references batch/bin "${log.itemCode} / ${log.batch} / ${log.bin}" that does not exist in rawStock.`
      );
    }
    const entry = rawMap.get(key) || {
      scope: 'RAW',
      itemCode: log.itemCode,
      batchOrLot: log.batch || '—',
      bin: log.bin || '—',
      stockQty: 0,
      ledgerSum: 0,
    };
    entry.ledgerSum += Number(log.qtyChange || 0);
    rawMap.set(key, entry);
  }

  const fgMap = new Map();
  for (const row of fgStock) {
    const key = makeKey(row.itemCode, row.lot, row.bin);
    const entry = fgMap.get(key) || {
      scope: 'FG',
      itemCode: row.itemCode,
      batchOrLot: row.lot || '—',
      bin: row.bin || '—',
      stockQty: 0,
      ledgerSum: 0,
    };
    entry.stockQty += Number(row.qty || 0);
    fgMap.set(key, entry);
  }
  for (const log of fgLog) {
    const key = makeKey(log.itemCode, log.lot, log.bin);
    if (!fgStockKeys.has(key)) {
      pushIssue(
        'error',
        'fgLog',
        `fgLog/${log.id}`,
        `Ledger entry references lot/bin "${log.itemCode} / ${log.lot} / ${log.bin}" that does not exist in fgStock.`
      );
    }
    const entry = fgMap.get(key) || {
      scope: 'FG',
      itemCode: log.itemCode,
      batchOrLot: log.lot || '—',
      bin: log.bin || '—',
      stockQty: 0,
      ledgerSum: 0,
    };
    entry.ledgerSum += Number(log.qtyChange || 0);
    fgMap.set(key, entry);
  }

  const reconciliationRows = [...rawMap.values(), ...fgMap.values()].map((r) => ({
    ...r,
    diff: Number((r.stockQty - r.ledgerSum).toFixed(4)),
  }));

  for (const rec of reconciliationRows) {
    if (rec.diff !== 0) {
      pushIssue(
        'error',
        rec.scope === 'RAW' ? 'rawStock/rawLog' : 'fgStock/fgLog',
        `${rec.scope}: ${rec.itemCode} (${rec.batchOrLot}/${rec.bin})`,
        `Live balance (${rec.stockQty}) differs from ledger sum (${rec.ledgerSum}) by ${rec.diff}.`
      );
    }
  }

  // ---------------------------------------------------------------------------
  // 7. SERIAL COUNT EQUALS QUANTITY & NO DUPLICATE SERIALS (3.5)
  // ---------------------------------------------------------------------------
  const seenSerials = new Map();
  for (const row of fgStock) {
    const serials = Array.isArray(row.serialNumbers) ? row.serialNumbers : [];
    const qty = Number(row.qty || 0);
    if (serials.length !== qty) {
      pushIssue(
        'error',
        'fgStock',
        `fgStock/${row.id}`,
        `Serial list has ${serials.length} item(s) while lot quantity is ${qty}.`
      );
    }
    for (const sn of serials) {
      if (seenSerials.has(sn)) {
        pushIssue(
          'error',
          'fgStock',
          `fgStock/${row.id}`,
          `Duplicate serial number "${sn}" (also in fgStock/${seenSerials.get(sn)}).`
        );
      } else {
        seenSerials.set(sn, row.id);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 8. NON-NEGATIVE STOCK & MISSING SKUs
  // ---------------------------------------------------------------------------
  for (const row of rawStock) {
    if (Number(row.qty || 0) < 0) {
      pushIssue('error', 'rawStock', `rawStock/${row.id}`, `Negative raw stock quantity (${row.qty}).`);
    }
    if (row.itemCode && !itemIds.has(row.itemCode)) {
      pushIssue('error', 'rawStock', `rawStock/${row.id}`, `SKU "${row.itemCode}" missing from Item Master.`);
    }
  }
  for (const row of fgStock) {
    if (Number(row.qty || 0) < 0) {
      pushIssue('error', 'fgStock', `fgStock/${row.id}`, `Negative finished goods stock quantity (${row.qty}).`);
    }
    if (row.itemCode && !itemIds.has(row.itemCode)) {
      pushIssue('error', 'fgStock', `fgStock/${row.id}`, `FG SKU "${row.itemCode}" missing from Item Master.`);
    }
  }

  return { reconciliationRows, issues };
}

export async function runFullDiagnostics() {
  const [
    itemsSnap,
    bomSnap,
    poSnap,
    grnSnap,
    iqcSnap,
    rejSnap,
    woSnap,
    mrSnap,
    mrItemsSnap,
    rawStockSnap,
    rawLogSnap,
    fgStockSnap,
    fgLogSnap,
    dispatchSnap,
    gdnSnap,
    countersSnap,
  ] = await Promise.all([
    getDocs(collection(db, COLLECTIONS.ITEMS)),
    getDocs(collection(db, COLLECTIONS.BOMS)),
    getDocs(collection(db, COLLECTIONS.PURCHASE_ORDERS)),
    getDocs(collection(db, COLLECTIONS.GRN)),
    getDocs(collection(db, COLLECTIONS.IQC)),
    getDocs(collection(db, COLLECTIONS.REJECTIONS)),
    getDocs(collection(db, COLLECTIONS.PRODUCTION_ORDERS)),
    getDocs(collection(db, COLLECTIONS.MR)),
    getDocs(collection(db, COLLECTIONS.MR_ITEMS)),
    getDocs(collection(db, COLLECTIONS.RAW_STOCK)),
    getDocs(collection(db, COLLECTIONS.RAW_LOG)),
    getDocs(collection(db, COLLECTIONS.FG_STOCK)),
    getDocs(collection(db, COLLECTIONS.FG_LOG)),
    getDocs(collection(db, COLLECTIONS.SALES_DISPATCH)),
    getDocs(collection(db, COLLECTIONS.GDN)),
    getDocs(collection(db, COLLECTIONS.COUNTERS)),
  ]);

  const toList = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

  return evaluateDiagnostics({
    items: toList(itemsSnap),
    boms: toList(bomSnap),
    purchaseOrders: toList(poSnap),
    grn: toList(grnSnap),
    iqc: toList(iqcSnap),
    rejections: toList(rejSnap),
    productionOrders: toList(woSnap),
    mr: toList(mrSnap),
    mrItems: toList(mrItemsSnap),
    rawStock: toList(rawStockSnap),
    rawLog: toList(rawLogSnap),
    fgStock: toList(fgStockSnap),
    fgLog: toList(fgLogSnap),
    salesDispatch: toList(dispatchSnap),
    gdn: toList(gdnSnap),
    counters: toList(countersSnap),
  });
}
