// =============================================================================
// User Roles, Permissions & Fictional Training Accounts
// =============================================================================
// Every account uses a fictional dummy "@gmail.com" address for training only.
// Never use real production credentials or company data.
// =============================================================================

export const DEMO_PASSWORD = 'Training@123';

export const ROLES = {
  admin: {
    id: 'admin',
    label: 'Admin',
    department: 'Administration & IT',
    color: 'indigo',
    summary: 'Complete access across all ERP modules, users, audit logs, and diagnostics.',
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
    summary: 'Read-only access to purchase costs, stock valuation, and ERP reports.',
  },
};

export const ROLE_LIST = Object.values(ROLES);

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
