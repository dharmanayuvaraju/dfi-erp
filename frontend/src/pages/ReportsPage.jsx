import { useCallback, useEffect, useState } from 'react';
import { listPurchaseOrders } from '../../../backend/services/poService';
import { listGrns } from '../../../backend/services/grnService';
import { listIqcs } from '../../../backend/services/iqcService';
import { listRawLog, listRawStock } from '../../../backend/services/inventoryService';
import { listWorkOrders } from '../../../backend/services/productionService';
import { listFgStock } from '../../../backend/services/fgService';
import { listGdns } from '../../../backend/services/dispatchService';
import { listRejections } from '../../../backend/services/rejectionService';
import { exportRowsToCsv, formatReportDate } from '../../../backend/services/reportService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { canRoleAccess } from '../constants/roles';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import Icon from '../components/Icon';

const REPORT_DEFS = [
  {
    id: 'po',
    label: 'Purchase History',
    roles: ['purchase', 'stores', 'quality', 'accounts'],
    loader: listPurchaseOrders,
    columns: [
      { key: 'poNumber', label: 'PO Number' },
      { key: 'supplierName', label: 'Supplier' },
      { key: 'totalOrderedQty', label: 'Ordered Qty' },
      { key: 'totalReceivedQty', label: 'Received Qty' },
      { key: 'totalPendingQty', label: 'Pending Qty' },
      { key: 'totalAmount', label: 'Total (₹)' },
      { key: 'status', label: 'Status' },
      { key: 'createdAt', label: 'Created', value: (r) => formatReportDate(r.createdAt) },
    ],
  },
  {
    id: 'grn',
    label: 'GRN History',
    roles: ['purchase', 'stores', 'quality', 'accounts'],
    loader: listGrns,
    columns: [
      { key: 'grnNumber', label: 'GRN Number' },
      { key: 'poNumber', label: 'PO Number' },
      { key: 'supplierName', label: 'Supplier' },
      { key: 'invoiceNumber', label: 'Invoice No' },
      { key: 'totalReceivedQty', label: 'Received Qty' },
      { key: 'iqcStatus', label: 'IQC Status' },
      { key: 'stockImpacted', label: 'Stock Added?' },
      { key: 'createdAt', label: 'Created', value: (r) => formatReportDate(r.createdAt) },
    ],
  },
  {
    id: 'iqc',
    label: 'IQC Reports',
    roles: ['quality', 'stores', 'purchase', 'accounts'],
    loader: listIqcs,
    columns: [
      { key: 'iqcNumber', label: 'IQC Number' },
      { key: 'grnNumber', label: 'GRN Number' },
      { key: 'supplierName', label: 'Supplier' },
      { key: 'totalInspected', label: 'Inspected' },
      { key: 'totalAccepted', label: 'Accepted' },
      { key: 'totalRejected', label: 'Rejected' },
      { key: 'inwardStatus', label: 'Inward Status' },
      { key: 'createdAt', label: 'Created', value: (r) => formatReportDate(r.createdAt) },
    ],
  },
  {
    id: 'rawStock',
    label: 'Raw Stock',
    roles: ['all'],
    loader: listRawStock,
    columns: [
      { key: 'itemCode', label: 'SKU' },
      { key: 'description', label: 'Description' },
      { key: 'batch', label: 'Batch' },
      { key: 'bin', label: 'Storage Bin' },
      { key: 'qty', label: 'Available Qty' },
      { key: 'uom', label: 'UOM' },
    ],
  },
  {
    id: 'issue',
    label: 'Material Issue',
    roles: ['stores', 'quality', 'production', 'accounts', 'purchase'],
    loader: async () => (await listRawLog(250)).filter((l) => l.type === 'ISSUE'),
    columns: [
      { key: 'referenceDoc', label: 'MR Ref' },
      { key: 'woNumber', label: 'WO Ref' },
      { key: 'itemCode', label: 'SKU' },
      { key: 'batch', label: 'Batch' },
      { key: 'bin', label: 'Bin' },
      { key: 'qtyChange', label: 'Qty Change' },
      { key: 'balanceAfter', label: 'Balance After' },
      { key: 'issuedToEmployee', label: 'Issued To' },
      { key: 'timestamp', label: 'Time', value: (r) => formatReportDate(r.timestamp) },
    ],
  },
  {
    id: 'production',
    label: 'Production Orders',
    roles: ['production', 'stores', 'quality', 'dispatch', 'accounts'],
    loader: listWorkOrders,
    columns: [
      { key: 'woNumber', label: 'WO Number' },
      { key: 'finishedProductCode', label: 'Product SKU' },
      { key: 'finishedProductName', label: 'Product Name' },
      { key: 'plannedQty', label: 'Planned Qty' },
      { key: 'completedQty', label: 'Completed Qty' },
      { key: 'status', label: 'Status' },
      { key: 'createdAt', label: 'Created', value: (r) => formatReportDate(r.createdAt) },
    ],
  },
  {
    id: 'fg',
    label: 'Finished Goods',
    roles: ['all'],
    loader: listFgStock,
    columns: [
      { key: 'itemCode', label: 'SKU' },
      { key: 'description', label: 'Product' },
      { key: 'lot', label: 'Lot' },
      { key: 'bin', label: 'Bin' },
      { key: 'qty', label: 'Available Qty' },
      { key: 'serialNumbers', label: 'Serial Numbers' },
    ],
  },
  {
    id: 'dispatch',
    label: 'Dispatch / GDN',
    roles: ['dispatch', 'stores', 'accounts'],
    loader: listGdns,
    columns: [
      { key: 'gdnNumber', label: 'GDN Number' },
      { key: 'dispatchNumber', label: 'Dispatch Ref' },
      { key: 'customerName', label: 'Customer' },
      { key: 'itemCode', label: 'SKU' },
      { key: 'dispatchedQty', label: 'Dispatched Qty' },
      { key: 'lot', label: 'Lot' },
      { key: 'bin', label: 'Bin' },
      { key: 'vehicleNo', label: 'Vehicle' },
      { key: 'createdAt', label: 'Created', value: (r) => formatReportDate(r.createdAt) },
    ],
  },
  {
    id: 'rejection',
    label: 'Rejections & Returns',
    roles: ['quality', 'stores', 'purchase', 'production', 'accounts'],
    loader: listRejections,
    columns: [
      { key: 'rejectionNumber', label: 'Ref No' },
      { key: 'sourceType', label: 'Source' },
      { key: 'itemCode', label: 'SKU' },
      { key: 'qty', label: 'Qty' },
      { key: 'reason', label: 'Reason' },
      { key: 'status', label: 'Status' },
      { key: 'reportedBy', label: 'Reported By' },
      { key: 'createdAt', label: 'Created', value: (r) => formatReportDate(r.createdAt) },
    ],
  },
];

export default function ReportsPage() {
  const { role } = useAuth();
  const { showToast } = useToast();

  const availableReports = REPORT_DEFS.filter((def) => canRoleAccess(role, def.roles));
  const [selectedId, setSelectedId] = useState(availableReports[0]?.id || 'rawStock');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [includeTestData, setIncludeTestData] = useState(false);

  const activeDef =
    availableReports.find((d) => d.id === selectedId) || availableReports[0] || REPORT_DEFS[3];

  const loadReport = useCallback(async (def) => {
    setLoading(true);
    setError('');
    try {
      const data = await def.loader();
      setRows(data);
    } catch (err) {
      setError(formatFirebaseError(err));
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    activeDef
      .loader()
      .then((data) => {
        if (active) {
          setRows(data);
          setError('');
        }
      })
      .catch((err) => {
        if (active) {
          setError(formatFirebaseError(err));
          setRows([]);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeDef]);

  const filtered = rows.filter((row) => {
    if (!includeTestData && row.isTestData) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return activeDef.columns.some((c) => {
      const v = typeof c.value === 'function' ? c.value(row) : row[c.key];
      return String(Array.isArray(v) ? v.join(' ') : v ?? '').toLowerCase().includes(q);
    });
  });

  function handleExportCsv() {
    if (filtered.length === 0) {
      showToast('No rows to export.', 'info');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    exportRowsToCsv(`dfi-erp-${activeDef.id}-${stamp}.csv`, activeDef.columns, filtered);
    try {
      localStorage.setItem('dfi_erp_report_exported', 'true');
    } catch {
      // ignore storage errors
    }
    showToast(`Exported ${filtered.length} row(s) to CSV.`, 'success');
  }

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Operational ERP reports scoped to your role (<strong>{role}</strong>). Export any
            report to CSV for offline practice and auditing.
          </p>
        </div>
        <div className="toolbar-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={loading || filtered.length === 0}
            onClick={handleExportCsv}
          >
            Export CSV ({filtered.length})
          </button>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => loadReport(activeDef)}
            disabled={loading}
          >
            <Icon name="refresh" size={15} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      <div className="subtabs">
        {availableReports.map((def) => (
          <button
            key={def.id}
            type="button"
            className={`tab-btn ${activeDef.id === def.id ? 'active' : ''}`}
            onClick={() => {
              setSelectedId(def.id);
              setSearch('');
              setLoading(true);
            }}
          >
            {def.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="alert-banner alert-danger" role="alert">
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      )}

      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>
              {activeDef.label} <span className="badge badge-slate">{filtered.length} rows</span>
            </h2>
          </div>
          <div className="toolbar-actions">
            <label className="checkbox-inline small">
              <input
                type="checkbox"
                checked={includeTestData}
                onChange={(e) => setIncludeTestData(e.target.checked)}
              />
              <span>Include test data</span>
            </label>
            <input
              type="search"
              className="search-input"
              placeholder="Filter report rows..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                {activeDef.columns.map((col) => (
                  <th key={col.key}>{col.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={activeDef.columns.length} className="table-empty">
                    Loading {activeDef.label}...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={activeDef.columns.length} className="table-empty">
                    No records match this report.
                  </td>
                </tr>
              ) : (
                filtered.map((row, idx) => (
                  <tr key={row.id || idx}>
                    {activeDef.columns.map((col) => {
                      const val = typeof col.value === 'function' ? col.value(row) : row[col.key];
                      const display = Array.isArray(val)
                        ? val.length > 4
                          ? `${val.slice(0, 4).join(', ')} (+${val.length - 4})`
                          : val.join(', ')
                        : val === true
                        ? 'Yes'
                        : val === false
                        ? 'No'
                        : val ?? '—';
                      return (
                        <td key={col.key} className="small">
                          {display}
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
