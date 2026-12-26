// =============================================================================
// Modes, Role Templates, Per-User Permissions & Report Access (Round 6)
// =============================================================================

import { formatInr, formatInrUnit } from '../../frontend/src/utils/formatters';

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

  // Existing demo training role presets mapped cleanly into 28-mode templates
  purchase: ['SKU', 'Procurement', 'PO-GRN Update', 'GRN', 'Inward Pipeline', 'BOM Viewer', 'Reports'],
  stores: [
    'SKU',
    'GRN',
    'PO-GRN Update',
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
    'MR Analytics',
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
  if (profile.role === 'admin') return [...ALL_MODES];
  if (Array.isArray(profile.allowedModes) && profile.accessV2) {
    return profile.allowedModes.filter((m) => ALL_MODES.includes(m));
  }
  if (Array.isArray(profile.allowedModes) && profile.allowedModes.length > 0) {
    return profile.allowedModes.filter((m) => ALL_MODES.includes(m));
  }
  return getTemplateModesForRole(profile.role);
}

export function hasModeAccess(profile, requiredMode) {
  if (!profile) return false;
  if (profile.role === 'admin') return true;
  if (!requiredMode || requiredMode === 'ALL') return true;
  const modes = getEffectiveModes(profile);
  if (Array.isArray(requiredMode)) {
    return requiredMode.some((m) => modes.includes(m));
  }
  return modes.includes(requiredMode);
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
  if (profile.role === 'admin') return ALL_REPORT_KEYS.map((r) => r.key);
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
    attentionCards: Array.isArray(attentionCards) ? attentionCards : modes.slice(0, 8),
    accessV2: true,
    active: true,
  };
}

export { formatInr, formatInrUnit };
