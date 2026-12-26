// =============================================================================
// Centralized Firestore Collection Names — Production Schema Aligned
// =============================================================================
// 25 aligned production collections + compatibility exports for existing services.
// =============================================================================

export const COLLECTIONS = {
  // 25 Production Collections
  PURCHASE_ORDERS: 'purchaseOrders',
  SUPPLIERS: 'suppliers',
  GRN: 'grn',
  IQC: 'iqc',
  RAW_STOCK: 'rawStock',
  RAW_LOG: 'rawLog',
  RAW_LOG_AUDIT: 'rawLogAudit',
  FG_STOCK: 'fgStock',
  FG_LOG: 'fgLog',
  FG_RETESTING: 'fgRetesting',
  ORDERS: 'orders',
  MR: 'mr',
  MR_ITEMS: 'mrItems',
  ORDER_RETURNS: 'orderReturns',
  SALES_DISPATCH: 'salesDispatch',
  CUSTOMERS: 'customers',
  GDN: 'gdn',
  GDN_RETURNS: 'gdnReturns',
  REJECTED: 'rejected',
  RETURNABLE_LOANS: 'returnableLoans',
  ERP_SKU_SETTINGS: 'erpSkuSettings',
  BULK_IMPORTS: 'bulkImports',
  COUNTERS: 'counters',
  USERS: 'users',
  CONFIG: 'config',

  // Supplemental / Legacy Compatibility Collections (retained during migration, never dropped)
  ITEMS: 'items',
  BOMS: 'boms',
  AUDIT_LOGS: 'auditLogs',
  PRODUCTION_ORDERS: 'orders',
  REJECTIONS: 'rejected',
  META: 'config',
};

export const LEGACY_COLLECTIONS = {
  PRODUCTION_ORDERS: 'productionOrders',
  REJECTIONS: 'rejections',
  META: 'meta',
};

export const PRODUCTION_COLLECTION_NAMES = [
  COLLECTIONS.PURCHASE_ORDERS,
  COLLECTIONS.SUPPLIERS,
  COLLECTIONS.GRN,
  COLLECTIONS.IQC,
  COLLECTIONS.RAW_STOCK,
  COLLECTIONS.RAW_LOG,
  COLLECTIONS.RAW_LOG_AUDIT,
  COLLECTIONS.FG_STOCK,
  COLLECTIONS.FG_LOG,
  COLLECTIONS.FG_RETESTING,
  COLLECTIONS.ORDERS,
  COLLECTIONS.MR,
  COLLECTIONS.MR_ITEMS,
  COLLECTIONS.ORDER_RETURNS,
  COLLECTIONS.SALES_DISPATCH,
  COLLECTIONS.CUSTOMERS,
  COLLECTIONS.GDN,
  COLLECTIONS.GDN_RETURNS,
  COLLECTIONS.REJECTED,
  COLLECTIONS.RETURNABLE_LOANS,
  COLLECTIONS.ERP_SKU_SETTINGS,
  COLLECTIONS.BULK_IMPORTS,
  COLLECTIONS.COUNTERS,
  COLLECTIONS.USERS,
  COLLECTIONS.CONFIG,
];
