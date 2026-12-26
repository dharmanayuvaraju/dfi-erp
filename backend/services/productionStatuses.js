// =============================================================================
// Production Status Vocabularies, Movement Table & Mode Constants (Rounds 1–6)
// =============================================================================
// Exact status sets per module (no invented values).
// Exact 11 stock movement entries per production movement table.
// =============================================================================

export const PO_STATUSES = [
  'Open',
  'Partly received',
  'Received - replacement awaited',
  'Received',
  'Short-closed',
  'Cancelled',
];

export const GRN_STATUSES = [
  'Pending IQC',
  'IQC Passed',
  'IQC Failed',
  'Inwarded',
];

export const PSEUDO_GRN_PREFIXES = ['OB', 'ADJ', 'SA', 'JW'];

export const IQC_STATUSES = [
  'Open-Pending',
  'Open-Awaiting Resolution',
  'Closed',
];

export const IQC_CLOSE_REASONS = [
  'All Passed',
  'Resolved',
  'Manual-WriteOff',
  'Auto-passed',
];

export const ORDER_STATUSES = ['WIP', 'Completed', 'Hold', 'Cancelled'];

export const ORDER_RAW_STATUSES = [
  'Not Requested',
  'Requested',
  'Partial Issue',
  'Fully Issued',
];

export const MR_HEADER_STATUSES = [
  'Pending',
  'Partially Fulfilled',
  'Fulfilled',
  'Partially Fulfilled and Closed',
  'Rejected',
  'Cancelled',
];

export const MR_LINE_STATUSES = [
  'Pending',
  'Partially Fulfilled',
  'Fulfilled',
  'Closed Short',
  'Cancelled',
  'Rejected',
];

export const GDN_STATUSES = [
  'Dispatched',
  'Part returned',
  'Part recalled',
  'Cancelled',
];

export const SALES_DISPATCH_STATUSES = [
  'MR not raised',
  'MR failed',
  'MR raised',
  'Partly issued',
  'Issued - awaiting GDN',
  'Closed short - awaiting GDN',
  'Partly dispatched',
  'Dispatched',
  'MR rejected',
  'Cancelled',
];

export const ORDER_RETURN_STATUSES = ['Pending', 'Approved', 'Rejected'];
export const ORDER_RETURN_KINDS = ['Excess', 'Rejection'];

export const GDN_RETURN_TYPES = ['Return', 'Recall', 'Cancel'];
export const GDN_RETURN_STATUSES = ['Pending', 'Approved', 'Rejected'];

export const LOAN_STATUSES = [
  'Out',
  'Partially Returned',
  'Returned',
  'Lost or Damaged',
];

export const RETEST_STATES = ['IN', 'OUT', 'REJECTED'];

// Exact 11-entry Movement Table (Round 1 Item 5)
export const MOVEMENT_TYPES = {
  RAW_INWARD: 'RAW_INWARD',
  MR_ISSUE: 'MR_ISSUE',
  DIRECT_OUTWARD: 'DIRECT_OUTWARD',
  FG_INWARD: 'FG_INWARD',
  EXCESS_RETURN: 'EXCESS_RETURN',
  REJECTION_RETURN: 'REJECTION_RETURN',
  GDN_RETURN_RECALL: 'GDN_RETURN_RECALL',
  REJECT_FROM_STOCK: 'REJECT_FROM_STOCK',
  RETURNABLE_ISSUE: 'RETURNABLE_ISSUE',
  RETURNABLE_RECEIVE: 'RETURNABLE_RECEIVE',
  STOCK_ADJUSTMENT: 'STOCK_ADJUSTMENT',
  FOUND_STOCK: 'FOUND_STOCK',
  OPENING_BALANCE: 'OPENING_BALANCE',
};

export const ALLOWED_MOVEMENT_TYPES = Object.values(MOVEMENT_TYPES);

// Default Costing, Retesting & Serial Rule Configs (Rounds 2 & 4)
export const DEFAULT_GST_MODE = 'recoverable';
export const ALLOWED_GST_MODES = ['recoverable', 'landed'];

export const DEFAULT_RETEST_CRITICAL_DAYS = 10;
export const DEFAULT_RETEST_NEEDED_DAYS = 30;
export const DEFAULT_FG_SERIAL_MAX_LEN = 24;

// -----------------------------------------------------------------------------
// Legacy Status Normalizers (keeps migrated & legacy docs 100% compliant)
// -----------------------------------------------------------------------------
export function normalizePoStatus(status) {
  const s = String(status || '').trim();
  if (PO_STATUSES.includes(s)) return s;
  if (s === 'Pending') return 'Open';
  if (s === 'Partially Received') return 'Partly received';
  if (s === 'Completed') return 'Received';
  if (s === 'Short Closed') return 'Short-closed';
  return 'Open';
}

export function normalizeGrnStatus(status, doc = {}) {
  const s = String(status || '').trim();
  if (GRN_STATUSES.includes(s)) return s;
  if (doc.stockImpacted) return 'Inwarded';
  const iqcS = String(doc.iqcStatus || '').trim();
  if (iqcS === 'Completed' || iqcS === 'Inspected') {
    if (Number(doc.totalAccepted ?? doc.acceptedQty ?? 1) > 0) return 'IQC Passed';
    return 'IQC Failed';
  }
  if (s === 'Draft' || s === 'Pending IQC' || !s) return 'Pending IQC';
  return 'Pending IQC';
}

export function normalizeIqcStatus(doc = {}) {
  const s = String(doc.status || '').trim();
  if (IQC_STATUSES.includes(s)) return s;
  if (s === 'Completed' || doc.iqcStatus === 'Completed' || doc.isPseudo) {
    return 'Closed';
  }
  if (s === 'Awaiting Resolution') return 'Open-Awaiting Resolution';
  return 'Open-Pending';
}

export function normalizeIqcCloseReason(doc = {}) {
  const r = String(doc.closeReason || '').trim();
  if (IQC_CLOSE_REASONS.includes(r)) return r;
  if (doc.isPseudo || String(doc.grnNumber || doc.id || '').startsWith('OB-') || String(doc.grnNumber || doc.id || '').startsWith('ADJ-')) {
    return 'Auto-passed';
  }
  if (Number(doc.totalRejected || 0) > 0) return 'Resolved';
  return 'All Passed';
}

export function normalizeOrderStatus(status) {
  const s = String(status || '').trim();
  if (ORDER_STATUSES.includes(s)) return s;
  return 'WIP';
}

export function normalizeOrderRawStatus(rawStatus, totalRequested = 0, totalIssued = 0) {
  const s = String(rawStatus || '').trim();
  if (ORDER_RAW_STATUSES.includes(s)) return s;
  if (totalRequested <= 0) return 'Not Requested';
  if (totalIssued <= 0) return 'Requested';
  if (totalIssued >= totalRequested) return 'Fully Issued';
  return 'Partial Issue';
}

export function normalizeMrHeaderStatus(status) {
  const s = String(status || '').trim();
  if (MR_HEADER_STATUSES.includes(s)) return s;
  if (s === 'Partial') return 'Partially Fulfilled';
  if (s === 'Closed') return 'Partially Fulfilled and Closed';
  return 'Pending';
}

export function normalizeMrLineStatus(status) {
  const s = String(status || '').trim();
  if (MR_LINE_STATUSES.includes(s)) return s;
  if (s === 'Short Closed') return 'Closed Short';
  return 'Pending';
}

export function normalizeGdnStatus(status) {
  const s = String(status || '').trim();
  if (GDN_STATUSES.includes(s)) return s;
  return 'Dispatched';
}

export function normalizeSalesDispatchStatus(status, doc = {}) {
  const s = String(status || '').trim();
  if (SALES_DISPATCH_STATUSES.includes(s)) return s;
  if (doc.gdnNumber || s === 'Dispatched') return 'Dispatched';
  if (s === 'Pending' || s === 'Allocated') return 'Issued - awaiting GDN';
  return 'MR not raised';
}
