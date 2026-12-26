// =============================================================================
// IQC (Incoming Quality Control) Service
// =============================================================================
// Standardized Vocabulary (Section 5.2 & 5.3):
// - `iqc.status`: "Completed"
// - `iqc.iqcStatus`: "Completed"
// - `iqc.inwardStatus`: "Pending Inward" | "Inwarded"
// - `iqc.stockImpacted`: boolean (false on IQC; true when Raw Material Inward runs)
// - `iqc.inwardedBy`, `iqc.inwardedAt` when inwarded
// =============================================================================

import {
  collection,
  doc,
  getDocs,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { reserveNextDocNumber, sortDocsByNumberDesc } from './counterService';
import { normalizeGrnRecord } from './grnService';
import { normalizeIqcCloseReason, normalizeIqcStatus } from './productionStatuses';
import { logAuditEvent } from './auditService';

export const REJECTION_REASONS = [
  'Visual / Physical Damage',
  'Dimension / Spec Mismatch',
  'Voltage / Electrical Failure',
  'Solder Bridge / PCB Defect',
  'Expired / Missing COA',
  'Wrong Item Delivered',
  'Short / Packaging Issue',
  'Other',
];

/**
 * Normalizes any IQC document with safe defaults and detects missing stored
 * fields so the history UI can render an "Incomplete record" badge cleanly.
 */
export function normalizeIqcRecord(iqc) {
  const items = Array.isArray(iqc.items) && iqc.items.length > 0
    ? iqc.items.map((l) => ({
        itemCode: l.itemCode,
        description: l.description || l.itemCode,
        uom: l.uom || 'NOS',
        receivedQty: Number(l.receivedQty ?? l.inspectedQty ?? 0),
        acceptedQty: Number(l.acceptedQty || 0),
        rejectedQty: Number(l.rejectedQty || 0),
        rejectionReason: l.rejectionReason || '',
        inwardedQty: Number(l.inwardedQty || 0),
        batch: l.batch || '',
        bin: l.bin || '',
      }))
    : iqc.itemCode
    ? [
        {
          itemCode: iqc.itemCode,
          description: iqc.itemDescription || iqc.itemCode,
          uom: iqc.uom || 'NOS',
          receivedQty: Number(
            iqc.inspectedQty ||
              Number(iqc.acceptedQty || 0) + Number(iqc.rejectedQty || 0)
          ),
          acceptedQty: Number(iqc.acceptedQty || 0),
          rejectedQty: Number(iqc.rejectedQty || 0),
          rejectionReason: iqc.rejectionReason || '',
          inwardedQty: Number(iqc.inwardedQty || 0),
          batch: iqc.batch || '',
          bin: iqc.bin || '',
        },
      ]
    : [];

  const sumInspected = items.reduce((s, l) => s + l.receivedQty, 0);
  const sumAccepted = items.reduce((s, l) => s + l.acceptedQty, 0);
  const sumRejected = items.reduce((s, l) => s + l.rejectedQty, 0);

  const totalInspected =
    iqc.totalInspected !== undefined && iqc.totalInspected !== null
      ? Number(iqc.totalInspected)
      : sumInspected;
  const totalAccepted =
    iqc.totalAccepted !== undefined && iqc.totalAccepted !== null
      ? Number(iqc.totalAccepted)
      : sumAccepted;
  const totalRejected =
    iqc.totalRejected !== undefined && iqc.totalRejected !== null
      ? Number(iqc.totalRejected)
      : sumRejected;

  const inwardStatus = iqc.inwardStatus || 'Pending Inward';
  const stockImpacted = Boolean(iqc.stockImpacted);
  const status = normalizeIqcStatus(iqc);
  const closeReason = normalizeIqcCloseReason(iqc);
  const iqcStatus = iqc.iqcStatus || 'Completed';

  const hasItemGaps =
    items.length === 0 ||
    items.some((l) => l.acceptedQty === undefined || l.rejectedQty === undefined);
  const missingInwardAudit =
    inwardStatus === 'Inwarded' &&
    totalAccepted > 0 &&
    (!iqc.inwardedBy || !iqc.inwardedAt);
  const isIncomplete = Boolean(
    !iqc.status ||
      !iqc.iqcStatus ||
      !iqc.inwardStatus ||
      iqc.totalAccepted === undefined ||
      iqc.totalRejected === undefined ||
      !iqc.inspectedBy ||
      hasItemGaps ||
      missingInwardAudit
  );

  return {
    ...iqc,
    items,
    status,
    closeReason,
    iqcStatus,
    inwardStatus,
    stockImpacted,
    totalInspected,
    totalAccepted,
    totalRejected,
    isIncomplete,
  };
}

export async function listIqcs() {
  const q = query(collection(db, COLLECTIONS.IQC), orderBy('createdAt', 'desc'));
  const snap = await getDocs(q);
  const rows = snap.docs.map((d) => normalizeIqcRecord({ id: d.id, ...d.data() }));
  return sortDocsByNumberDesc(rows, (r) => r.grnNumber || r.iqcNumber || r.id);
}

export async function submitIqcInspection({ grnId, lines, notes = '' }, currentUser) {
  if (!grnId) throw new Error('Select a pending GRN to inspect.');
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error('No line items found for inspection.');
  }

  const lineMap = {};
  for (const line of lines) {
    const accepted = Number(line.acceptedQty ?? 0);
    const rejected = Number(line.rejectedQty ?? 0);
    const received = Number(line.receivedQty ?? 0);
    const reason = String(line.rejectionReason || '').trim();

    if (Number.isNaN(accepted) || accepted < 0 || Number.isNaN(rejected) || rejected < 0) {
      throw new Error(`Invalid quantities for ${line.itemCode}. Values cannot be negative.`);
    }
    if (accepted + rejected !== received) {
      throw new Error(
        `For ${line.itemCode}: Accepted (${accepted}) + Rejected (${rejected}) must equal Received (${received}).`
      );
    }
    if (rejected > 0 && !reason) {
      throw new Error(`Rejection reason is required for ${line.itemCode} (${rejected} rejected).`);
    }
    lineMap[line.itemCode] = { accepted, rejected, reason };
  }

  const now = serverTimestamp();

  const result = await runTransaction(db, async (tx) => {
    // 1. ALL reads first (Round 1 Item 2: IQC document ID EQUALS its GRN number!)
    const grnRef = doc(db, COLLECTIONS.GRN, grnId);
    const grnSnap = await tx.get(grnRef);

    if (!grnSnap.exists()) {
      throw new Error('Selected GRN was not found.');
    }

    const grn = normalizeGrnRecord({ id: grnSnap.id, ...grnSnap.data() });
    const targetGrnNumber = grn.grnNumber || grn.id;
    const iqcRef = doc(db, COLLECTIONS.IQC, targetGrnNumber);
    const existingIqcSnap = await tx.get(iqcRef);
    if (existingIqcSnap.exists()) {
      throw new Error(`IQC record ${targetGrnNumber} already exists.`);
    }
    if (grn.status !== 'Pending IQC' && grn.iqcStatus !== 'Pending IQC') {
      throw new Error(`${targetGrnNumber} has already been inspected (status: ${grn.status}).`);
    }

    const rejectedLinesCount = grn.items.filter(
      (item) => (lineMap[item.itemCode]?.rejected || 0) > 0
    ).length;

    let rejCounter = null;
    if (rejectedLinesCount > 0) {
      rejCounter = await reserveNextDocNumber(tx, 'REJ', COLLECTIONS.REJECTED, {
        count: rejectedLinesCount,
      });
    }

    let totalAccepted = 0;
    let totalRejected = 0;
    let totalInspected = 0;

    const iqcItems = [];
    const updatedGrnItems = grn.items.map((item) => {
      const check = lineMap[item.itemCode];
      if (!check) {
        throw new Error(`Missing inspection data for GRN line ${item.itemCode}.`);
      }
      if (check.accepted + check.rejected !== item.receivedQty) {
        throw new Error(
          `Inspection mismatch for ${item.itemCode}: received ${item.receivedQty}, got ${check.accepted + check.rejected}.`
        );
      }

      totalInspected += item.receivedQty;
      totalAccepted += check.accepted;
      totalRejected += check.rejected;

      iqcItems.push({
        itemCode: item.itemCode,
        description: item.description,
        uom: item.uom,
        receivedQty: item.receivedQty,
        acceptedQty: check.accepted,
        rejectedQty: check.rejected,
        rejectionReason: check.reason,
        inwardedQty: 0,
        batch: '',
        bin: '',
      });

      return {
        ...item,
        acceptedQty: check.accepted,
        rejectedQty: check.rejected,
        rejectionReason: check.reason,
        iqcStatus: 'Inspected',
      };
    });

    const inwardStatus = totalAccepted > 0 ? 'Pending Inward' : 'Inwarded';
    const closeReason =
      totalAccepted === 0
        ? 'Manual-WriteOff'
        : totalRejected > 0
          ? 'Resolved'
          : 'All Passed';
    const nextGrnStatus = totalAccepted > 0 ? 'IQC Passed' : 'IQC Failed';

    // 2. ALL writes (Rule #2: rawStock and rawLog are NEVER touched here!)
    tx.set(iqcRef, {
      iqcNumber: targetGrnNumber,
      grnId: grn.id,
      grnNumber: targetGrnNumber,
      poNumber: grn.poNumber || '',
      supplierCode: grn.supplierCode || '',
      supplierName: grn.supplierName || '',
      items: iqcItems,
      totalInspected,
      totalAccepted,
      totalRejected,
      notes: String(notes || '').trim(),
      status: 'Closed',
      closeReason,
      iqcStatus: 'Completed',
      inwardStatus,
      stockImpacted: false,
      inspectedBy: currentUser.email,
      ...(totalAccepted === 0 ? { inwardedBy: currentUser.email, inwardedAt: now } : {}),
      createdAt: now,
      updatedAt: now,
    });

    tx.update(grnRef, {
      items: updatedGrnItems,
      iqcStatus: totalAccepted > 0 ? 'IQC Passed' : 'IQC Failed',
      iqcNumber: targetGrnNumber,
      status: nextGrnStatus,
      stockImpacted: false,
      updatedAt: now,
      updatedBy: currentUser.email,
    });

    const createdRejections = [];
    if (rejCounter) {
      let idx = 0;
      for (const item of iqcItems) {
        if (item.rejectedQty > 0) {
          const rejNumber = rejCounter.docNumbers[idx];
          const rejRef = rejCounter.docRefs[idx] || doc(db, COLLECTIONS.REJECTED, rejNumber);
          idx += 1;
          createdRejections.push(rejNumber);
          tx.set(rejRef, {
            rejectionNumber: rejNumber,
            type: 'IQC_REJECTION',
            sourceType: 'IQC',
            iqcId: targetGrnNumber,
            iqcNumber: targetGrnNumber,
            grnId: grn.id,
            grnNumber: targetGrnNumber,
            poNumber: grn.poNumber || '',
            supplierName: grn.supplierName || '',
            itemCode: item.itemCode,
            description: item.description,
            uom: item.uom,
            qty: item.rejectedQty,
            activeBalance: item.rejectedQty,
            location: 'IQC',
            reference: targetGrnNumber,
            outwardSegments: [],
            reason: item.rejectionReason,
            status: 'Open',
            dispositionNote: '',
            reportedBy: currentUser.email,
            createdAt: now,
            updatedAt: now,
          });
        }
      }
      rejCounter.commit(now);
    }

    return {
      iqcNumber: targetGrnNumber,
      grnNumber: targetGrnNumber,
      totalAccepted,
      totalRejected,
      inwardStatus,
      createdRejections,
    };
  });

  await logAuditEvent({
    action: 'IQC_COMPLETED',
    module: 'iqc',
    performedBy: currentUser,
    docRef: `iqc/${result.iqcNumber}`,
    previousStatus: 'Pending IQC',
    newStatus: result.inwardStatus,
    details: `Inspected ${result.grnNumber}: Accepted ${result.totalAccepted}, Rejected ${result.totalRejected}. Stock NOT increased yet.`,
  });

  if (result.createdRejections.length > 0) {
    await logAuditEvent({
      action: 'REJECTION_LOGGED',
      module: 'rejections',
      performedBy: currentUser,
      docRef: result.createdRejections.join(', '),
      newStatus: 'Open',
      details: `Auto-created ${result.createdRejections.length} rejection record(s) from ${result.iqcNumber}.`,
    });
  }

  return result;
}
