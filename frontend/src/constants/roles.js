// =============================================================================
// User Roles, Production Templates & Fictional Training Accounts
// =============================================================================
// Preserves the 7 one-click demo role cards (`DEMO_ACCOUNTS`, `DEMO_PASSWORD`),
// while defining all 6 Round 6 role templates for User Management & RBAC.
// =============================================================================

import {
  canUserCost,
  hasModeAccess,
} from '../../../backend/services/accessControlService';

export const DEMO_PASSWORD = 'Training@123';

export const ROLES = {
  admin: {
    id: 'admin',
    label: 'Admin',
    department: 'Administration & IT',
    color: 'indigo',
    summary: 'Complete access across all 28 modes, users, config, and cost controls.',
  },
  manager: {
    id: 'manager',
    label: 'Manager',
    department: 'Plant Operations',
    color: 'purple',
    summary: 'All operational & costing modes (except Admin user/config writes).',
  },
  operator: {
    id: 'operator',
    label: 'Operator',
    department: 'Shop Floor & Warehouse',
    color: 'teal',
    summary: 'GRN, Order Allocation, IQC, Raw, FG, Stock, GDN & Returns.',
  },
  inventory: {
    id: 'inventory',
    label: 'Inventory',
    department: 'Inventory & Approvals',
    color: 'emerald',
    summary: 'MR Fulfilment, Stock, Raw, FG, Returns, Approvals & Returnables.',
  },
  requester: {
    id: 'requester',
    label: 'Requester',
    department: 'Production Line',
    color: 'violet',
    summary: 'Raise Material Requests only.',
  },
  user: {
    id: 'user',
    label: 'User',
    department: 'Standard Viewer',
    color: 'slate',
    summary: 'Material Request, Stock, BOM Viewer & Reports.',
  },
  purchase: {
    id: 'purchase',
    label: 'Purchase',
    department: 'Procurement',
    color: 'blue',
    summary: 'Suppliers, item master viewing, purchase orders, and PO tracking.',
  },
  stores: {
    id: 'stores',
    label: 'Stores',
    department: 'Warehouse & Inventory',
    color: 'emerald',
    summary: 'GRN creation, raw material inward, stock ledger, and material issue.',
  },
  quality: {
    id: 'quality',
    label: 'Quality',
    department: 'Quality Control (IQC)',
    color: 'amber',
    summary: 'Incoming quality inspection, acceptance/rejection, and rejection tracking.',
  },
  production: {
    id: 'production',
    label: 'Production',
    department: 'Manufacturing Shop Floor',
    color: 'violet',
    summary: 'BOM viewing, work orders (WO), material requests (MR), and FG completion.',
  },
  dispatch: {
    id: 'dispatch',
    label: 'Dispatch',
    department: 'Shipping & Logistics',
    color: 'cyan',
    summary: 'Finished goods stock view, sales dispatch requests, and GDN generation.',
  },
  accounts: {
    id: 'accounts',
    label: 'Accounts',
    department: 'Finance & Costing',
    color: 'slate',
    summary: 'Read-only finance & ERP reporting (canCost configurable per user).',
  },
};

export const ROLE_LIST = Object.values(ROLES);

// Exact 7 preset demo role cards (unchanged)
export const DEMO_ACCOUNTS = [
  {
    role: 'admin',
    displayName: 'Aarav Mehta',
    email: 'admin.erp.demo@gmail.com',
    department: 'Administration & IT',
  },
  {
    role: 'purchase',
    displayName: 'Priya Nair',
    email: 'purchase.erp.demo@gmail.com',
    department: 'Procurement',
  },
  {
    role: 'stores',
    displayName: 'Karthik Rao',
    email: 'stores.erp.demo@gmail.com',
    department: 'Warehouse & Inventory',
  },
  {
    role: 'quality',
    displayName: 'Divya Menon',
    email: 'quality.erp.demo@gmail.com',
    department: 'Quality Control (IQC)',
  },
  {
    role: 'production',
    displayName: 'Rohan Kulkarni',
    email: 'production.erp.demo@gmail.com',
    department: 'Manufacturing Shop Floor',
  },
  {
    role: 'dispatch',
    displayName: 'Sneha Verma',
    email: 'dispatch.erp.demo@gmail.com',
    department: 'Shipping & Logistics',
  },
  {
    role: 'accounts',
    displayName: 'Vikram Joshi',
    email: 'accounts.erp.demo@gmail.com',
    department: 'Finance & Costing',
  },
];

export function canRoleAccess(userRole, allowedRoles) {
  if (!userRole) return false;
  if (userRole === 'admin') return true;
  if (!allowedRoles || allowedRoles.includes('all')) return true;
  return allowedRoles.includes(userRole);
}

export function canProfileAccessModule(profile, moduleItem) {
  if (!profile || !moduleItem) return false;
  if (moduleItem.requiresCanCost && !canUserCost(profile)) {
    return false;
  }
  if (profile.role === 'admin') return true;
  if (!moduleItem.requiredMode || moduleItem.requiredMode === 'ALL') {
    return true;
  }
  return hasModeAccess(profile, moduleItem.requiredMode);
}
