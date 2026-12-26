// =============================================================================
// Modes, Role Templates, Per-User Permissions & Report Access (Round 6)
// =============================================================================

import { formatInr, formatInrUnit } from '../../frontend/src/utils/formatters.js';

export const ALL_MODES = [
  'GRN',
  'SKU',
  'SKU Edit',
  'PO-GRN Update',
  'Order Allocation',
  'IQC',
  'Raw Material',
  'Finished Goods',
  'Stock',
  'GDN',
  'GDN Returns',
  'FG Retesting',
  'Rejections',
  'Reports',
  'Admin',
  'Material Request',
  'MR Work Order',
  'Order Returns',
  'Approvals',
  'BOM Viewer',
  'Returnables',
  'MR Fulfilment',
  'MR Analytics',
  'Projection',
  'Sales Dispatch',
  'Procurement',
  'Inward Pipeline',
  'Master Stock',
];

export const MODE_PAGE_HINTS = {
  GRN: 'GRN (Goods Receipt)',
  SKU: 'Item Master / SKU (View)',
  'SKU Edit': 'Item Master / SKU (Create & Edit)',
  'PO-GRN Update': 'Cost Update & PO Costing',
  'Order Allocation': 'Sales Dispatch Allocation',
  IQC: 'IQC (Quality Control)',
  'Raw Material': 'Raw Material Inventory (Inward & Adjust)',
  'Finished Goods': 'Finished Goods (FG)',
  Stock: 'Raw Material Inventory (Stock View)',
  GDN: 'Sales Dispatch & GDN (Issue GDN)',
  'GDN Returns': 'GDN Returns & Recalls',
  'FG Retesting': 'FG Retesting & Serials',
  Rejections: 'Rejections Register',
  Reports: 'Reports & CSV Export',
  Admin: 'Admin & Diagnostics (View Settings)',
  'Material Request': 'Material Request (MR)',
  'MR Work Order': 'Production / Work Orders & BOM Edit',
  'Order Returns': 'Return (MR)',
  Approvals: 'Approvals Inbox',
  'BOM Viewer': 'Bill of Materials (BOM View)',
  Returnables: 'Returnables & Loans',
  'MR Fulfilment': 'MR Fulfilment / Issue',
  'MR Analytics': 'MR Analytics (Costing)',
  Projection: 'Material Projection (MRP)',
  'Sales Dispatch': 'Sales Dispatch & GDN',
  Procurement: 'Suppliers & Purchase Orders (PO)',
  'Inward Pipeline': 'Inward Pipeline',
  'Master Stock': 'Master Stock (Raw + FG Valuation)',
};

export const ALL_ATTENTION_CARDS = [
  {
    key: 'totalRawStock',
    label: 'Total Raw Material Stock',
    requiredMode: ['Raw Material', 'Stock', 'Master Stock'],
  },
  {
    key: 'totalFgStock',
    label: 'Total Finished Goods',
    requiredMode: ['Finished Goods', 'Master Stock', 'GDN'],
  },
  {
    key: 'pendingPOs',
    label: 'Pending Purchase Orders',
    requiredMode: ['Procurement', 'PO-GRN Update', 'Inward Pipeline'],
  },
  {
    key: 'pendingGRNs',
    label: 'Pending GRNs',
    requiredMode: ['GRN', 'IQC', 'Inward Pipeline'],
  },
  {
    key: 'pendingIQCs',
    label: 'Pending IQC Inspections',
    requiredMode: ['IQC', 'Raw Material', 'Inward Pipeline'],
  },
  {
    key: 'activeWOs',
    label: 'Active Production Orders',
    requiredMode: ['MR Work Order', 'Material Request', 'Finished Goods', 'Projection'],
  },
  {
    key: 'pendingMRs',
    label: 'Pending Material Requests',
    requiredMode: ['Material Request', 'MR Fulfilment', 'MR Work Order'],
  },
  {
    key: 'pendingDispatches',
    label: 'Pending Dispatches',
    requiredMode: ['Sales Dispatch', 'GDN', 'Order Allocation'],
  },
];

export const ATTENTION_CARD_KEYS = ALL_ATTENTION_CARDS.map((c) => c.key);

// Production role templates (Round 6.3) + compatibility mappings for the 7 demo roles.
export const ROLE_TEMPLATES = {
  admin: [...ALL_MODES],
  manager: ALL_MODES.filter((m) => m !== 'Admin'),
  operator: [
    'GRN',
    'Order Allocation',
    'IQC',
    'Raw Material',
    'Finished Goods',
    'Stock',
    'GDN',
    'GDN Returns',
    'Order Returns',
  ],
  inventory: [
    'MR Fulfilment',
    'Stock',
    'Raw Material',
    'Finished Goods',
    'GDN Returns',
    'Order Returns',
    'Approvals',
    'Returnables',
  ],
  requester: ['Material Request'],
  user: ['Material Request', 'Stock', 'BOM Viewer', 'Reports'],

  // Existing demo training role presets mapped to the exact page sets visible for those logins
  purchase: ['SKU', 'SKU Edit', 'Procurement', 'GRN', 'Inward Pipeline', 'BOM Viewer', 'Reports'],
  stores: [
    'SKU',
    'SKU Edit',
    'GRN',
    'Raw Material',
    'Stock',
    'Master Stock',
    'MR Fulfilment',
    'Finished Goods',
    'Order Returns',
    'GDN Returns',
    'Approvals',
    'Returnables',
    'Rejections',
    'BOM Viewer',
    'Inward Pipeline',
    'Reports',
  ],
  quality: [
    'SKU',
    'IQC',
    'GRN',
    'Inward Pipeline',
    'Rejections',
    'FG Retesting',
    'Order Returns',
    'GDN Returns',
    'Raw Material',
    'Finished Goods',
    'Reports',
  ],
  production: [
    'SKU',
    'BOM Viewer',
    'MR Work Order',
    'Material Request',
    'Order Allocation',
    'Finished Goods',
    'FG Retesting',
    'Order Returns',
    'Rejections',
    'Raw Material',
    'Stock',
    'Projection',
    'Reports',
  ],
  dispatch: [
    'Sales Dispatch',
    'Order Allocation',
    'GDN',
    'GDN Returns',
    'Finished Goods',
    'FG Retesting',
    'Stock',
    'Returnables',
    'Reports',
  ],
  accounts: [
    'SKU',
    'BOM Viewer',
    'Procurement',
    'GRN',
    'Raw Material',
    'Finished Goods',
    'Stock',
    'Master Stock',
    'MR Work Order',
    'Sales Dispatch',
    'GDN',
    'Reports',
  ],
};

export const ALL_REPORT_KEYS = [
  { key: 'purchase-history', label: 'Purchase History' },
  { key: 'grn-history', label: 'GRN History' },
  { key: 'iqc-reports', label: 'IQC Reports' },
  { key: 'raw-stock', label: 'Raw Stock Balance' },
  { key: 'material-issue', label: 'Material Issue & Ledger' },
  { key: 'production', label: 'Production Orders' },
  { key: 'finished-goods', label: 'Finished Goods & Serials' },
  { key: 'dispatch', label: 'Sales Dispatch & GDN' },
  { key: 'rejection', label: 'Rejections & Returns' },
  { key: 'ledger-integrity', label: 'Ledger Integrity & Audit' },
];

export function getTemplateModesForRole(role) {
  const key = String(role || 'user').toLowerCase();
  return [...(ROLE_TEMPLATES[key] || ROLE_TEMPLATES.user)];
}

export function getDefaultCanCostForRole(role) {
  const key = String(role || '').toLowerCase();
  return key === 'admin' || key === 'manager';
}

export function getEffectiveModes(profile) {
  if (!profile) return [];
  // Single source of truth: once allowedModes[] has been saved on users/{uid},
  // use it verbatim (even if empty []). Role only seeds when allowedModes was never saved.
  if (Array.isArray(profile.allowedModes)) {
    return profile.allowedModes.filter((m) => ALL_MODES.includes(m));
  }
  return getTemplateModesForRole(profile.role);
}

export function hasModeAccess(profile, requiredMode) {
  if (!profile) return false;
  if (!requiredMode || requiredMode === 'ALL') return true;
  const modes = getEffectiveModes(profile);
  if (Array.isArray(requiredMode)) {
    return requiredMode.some((m) => modes.includes(m));
  }
  return modes.includes(requiredMode);
}

export function computeDefaultAttentionCards(modes = []) {
  const modeSet = new Set(modes || []);
  return ALL_ATTENTION_CARDS.filter((card) =>
    card.requiredMode.some((m) => modeSet.has(m))
  ).map((card) => card.key);
}

export function canViewAttentionCard(profile, cardKey) {
  if (!profile) return false;
  const def = ALL_ATTENTION_CARDS.find((c) => c.key === cardKey);
  if (!def) return false;
  if (Array.isArray(profile.attentionCards)) {
    const hasCardKeys = profile.attentionCards.some((x) => ATTENTION_CARD_KEYS.includes(x));
    if (profile.attentionCards.length === 0 || hasCardKeys) {
      return profile.attentionCards.includes(cardKey);
    }
  }
  return hasModeAccess(profile, def.requiredMode);
}

export function canUserCost(profile) {
  if (!profile) return false;
  if (typeof profile.canCost === 'boolean') return profile.canCost;
  return getDefaultCanCostForRole(profile.role);
}

export function canUserExportStockCsv(profile) {
  if (!profile) return true;
  return profile.stockCsv !== false;
}

/**
 * Per-report permissions (Round 6.4):
 * - If allowedReports is unset (`null` or `undefined`), ALL reports are permitted.
 * - If allowedReports is a saved array (even empty `[]`), ONLY those keys are permitted.
 */
export function getPermittedReports(profile) {
  if (!profile) return [];
  if (Array.isArray(profile.allowedReports)) {
    return profile.allowedReports;
  }
  return ALL_REPORT_KEYS.map((r) => r.key);
}

export function canAccessReport(profile, reportKey) {
  return getPermittedReports(profile).includes(reportKey);
}

export function buildUserPermissionFields({
  role = 'user',
  username = '',
  email = '',
  displayName = '',
  department = '',
  allowedModes = null,
  allowedReports = null,
  canCost = null,
  stockCsv = true,
  attentionCards = null,
}) {
  const modes = Array.isArray(allowedModes)
    ? allowedModes.filter((m) => ALL_MODES.includes(m))
    : getTemplateModesForRole(role);
  return {
    username: username || (email ? email.split('@')[0] : ''),
    email,
    displayName: displayName || username || email,
    role,
    department,
    allowedModes: modes,
    allowedReports: Array.isArray(allowedReports) ? allowedReports : null,
    canCost: typeof canCost === 'boolean' ? canCost : getDefaultCanCostForRole(role),
    stockCsv: stockCsv !== false,
    attentionCards: Array.isArray(attentionCards)
      ? attentionCards
      : computeDefaultAttentionCards(modes),
    accessV2: true,
    active: true,
  };
}

export { formatInr, formatInrUnit };
