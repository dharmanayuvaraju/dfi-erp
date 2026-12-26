import { useCallback, useEffect, useState } from 'react';
import { limit, orderBy } from 'firebase/firestore';
import { COLLECTIONS } from '../../../firebase/collections';
import { subscribeQuery } from '../../../firebase/realtime';
import { ROLE_LIST } from '../constants/roles';
import {
  browseCollection,
  listAllUsers,
  listAuditLogs,
  listCounters,
  repairCancelMr,
  repairFgSerialLists,
  repairInspectionStatuses,
  repairReassignMrWorkOrder,
  resetMutableDemoData,
  runStockReconciliation,
  updateUserRoleAndStatus,
} from '../../../backend/services/adminService';
import { listMaterialRequests } from '../../../backend/services/mrService';
import { listWorkOrders } from '../../../backend/services/productionService';
import { sortDocsByNumberDesc } from '../../../backend/services/counterService';
import { listPurchaseOrders } from '../../../backend/services/poService';
import { listSuppliers } from '../../../backend/services/supplierService';
import { listItems } from '../../../backend/services/itemService';
import {
  deleteTestDocument,
  toggleTestDataFlag,
} from '../../../backend/services/testDataService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import {
  filterAuditLogsByTime,
  formatShortTime,
  formatUpdatedClock,
  formatWorkOrderLabel,
} from '../utils/formatters';
import AuditTimeFilter from '../components/AuditTimeFilter';
import ConfirmDialog from '../components/ConfirmDialog';
import Icon from '../components/Icon';
import {
  AccountabilityAndIntegrityPanel,
  BulkExportNotifyPanel,
  PcaReconciliationPanel,
  RawLogEditorPanel,
  UserPermissionsMatrix,
} from '../components/AdminAdvancedTools';

const ALL_COLLECTIONS = Object.values(COLLECTIONS);

export default function AdminPage() {
  const { profile } = useAuth();
  const { showToast } = useToast();

  const [tab, setTab] = useState('reconciliation'); // reconciliation | repairs | users | counters | browser | audit
  const [users, setUsers] = useState([]);
  const [counters, setCounters] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [mrs, setMrs] = useState([]);
  const [workOrders, setWorkOrders] = useState([]);
  const [reconciliation, setReconciliation] = useState({ reconciliationRows: [], issues: [] });

  const [browseName, setBrowseName] = useState(COLLECTIONS.ITEMS);
  const [browseDocs, setBrowseDocs] = useState([]);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditPreset, setAuditPreset] = useState('all');
  const [auditDate, setAuditDate] = useState('');
  const [testSearch, setTestSearch] = useState('');
  const [testCandidates, setTestCandidates] = useState([]);
  const [deleteTestTarget, setDeleteTestTarget] = useState(null);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState('');
  const [error, setError] = useState('');

  // Reset Demo Data modal + abort findings display (2.3 & 2.5)
  const [showResetModal, setShowResetModal] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetAbortIssues, setResetAbortIssues] = useState([]);

  // Data Repair state (Section 4)
  const [reassignTargets, setReassignTargets] = useState({});
  const [cancelMrTarget, setCancelMrTarget] = useState(null);
  const [repairBusy, setRepairBusy] = useState('');
  const [serialRepairReport, setSerialRepairReport] = useState(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [u, c, a, rec, docs, mrRows, woRows, poRows, supRows, itemRows] = await Promise.all([
        listAllUsers(),
        listCounters(),
        listAuditLogs(300),
        runStockReconciliation(),
        browseCollection(browseName, 40),
        listMaterialRequests(),
        listWorkOrders(),
        listPurchaseOrders(),
        listSuppliers(),
        listItems(),
      ]);
      setUsers(u);
      setCounters(c);
      setAuditLogs(a);
      setReconciliation(rec);
      setBrowseDocs(docs);
      setMrs(sortDocsByNumberDesc(mrRows, 'mrNumber'));
      setWorkOrders(sortDocsByNumberDesc(woRows, 'woNumber'));
      setTestCandidates([
        ...poRows.map((p) => ({
          collectionName: COLLECTIONS.PURCHASE_ORDERS,
          docId: p.id,
          code: p.poNumber || p.id,
          label: `${p.poNumber || p.id} — ${p.supplierName || ''} (₹${Number(p.totalAmount || 0).toLocaleString()})`,
          isTestData: Boolean(p.isTestData),
        })),
        ...supRows.map((s) => ({
          collectionName: COLLECTIONS.SUPPLIERS,
          docId: s.id,
          code: s.code || s.id,
          label: `Supplier ${s.code || s.id} — ${s.name || ''}`,
          isTestData: Boolean(s.isTestData),
        })),
        ...itemRows.map((it) => ({
          collectionName: COLLECTIONS.ITEMS,
          docId: it.id,
          code: it.code || it.id,
          label: `Item ${it.code || it.id} — ${it.description || ''}`,
          isTestData: Boolean(it.isTestData),
        })),
      ]);
      setLastUpdated(formatUpdatedClock());
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, [browseName]);

  useEffect(() => {
    const unsubs = [];
    const onErr = (err) => {
      setError(formatFirebaseError(err));
      setLoading(false);
    };

    const refreshDiagnostics = () => {
      runStockReconciliation()
        .then((rec) => {
          setReconciliation(rec);
          setLastUpdated(formatUpdatedClock());
        })
        .catch(onErr);
    };

    unsubs.push(
      subscribeQuery(COLLECTIONS.USERS, [], (rows) => {
        setUsers(rows.map((r) => ({ uid: r.id, ...r })));
        setLastUpdated(formatUpdatedClock());
      }, onErr)
    );
    unsubs.push(
      subscribeQuery(COLLECTIONS.COUNTERS, [], (rows) => {
        setCounters(rows);
        refreshDiagnostics();
      }, onErr)
    );
    unsubs.push(
      subscribeQuery(COLLECTIONS.AUDIT_LOGS, [orderBy('timestamp', 'desc'), limit(300)], (rows) => {
        setAuditLogs(rows);
        setLastUpdated(formatUpdatedClock());
      }, onErr)
    );
    unsubs.push(
      subscribeQuery(COLLECTIONS.MR, [orderBy('createdAt', 'desc')], (rows) => {
        setMrs(sortDocsByNumberDesc(rows, 'mrNumber'));
        refreshDiagnostics();
      }, onErr)
    );
    unsubs.push(
      subscribeQuery(COLLECTIONS.PRODUCTION_ORDERS, [orderBy('createdAt', 'desc')], (rows) => {
        setWorkOrders(sortDocsByNumberDesc(rows, 'woNumber'));
        refreshDiagnostics();
      }, onErr)
    );
    unsubs.push(
      subscribeQuery(COLLECTIONS.IQC, [], () => refreshDiagnostics(), onErr)
    );
    unsubs.push(
      subscribeQuery(COLLECTIONS.GRN, [], () => refreshDiagnostics(), onErr)
    );
    unsubs.push(
      subscribeQuery(COLLECTIONS.FG_STOCK, [], () => refreshDiagnostics(), onErr)
    );
    unsubs.push(
      subscribeQuery(COLLECTIONS.RAW_STOCK, [], () => refreshDiagnostics(), onErr)
    );

    // Initial full load + collection browser sync
    Promise.all([
      runStockReconciliation(),
      browseCollection(browseName, 40),
      listPurchaseOrders(),
      listSuppliers(),
      listItems(),
    ])
      .then(([rec, docs, poRows, supRows, itemRows]) => {
        setReconciliation(rec);
        setBrowseDocs(docs);
        setTestCandidates([
          ...poRows.map((p) => ({
            collectionName: COLLECTIONS.PURCHASE_ORDERS,
            docId: p.id,
            code: p.poNumber || p.id,
            label: `${p.poNumber || p.id} — ${p.supplierName || ''} (₹${Number(p.totalAmount || 0).toLocaleString()})`,
            isTestData: Boolean(p.isTestData),
          })),
          ...supRows.map((s) => ({
            collectionName: COLLECTIONS.SUPPLIERS,
            docId: s.id,
            code: s.code || s.id,
            label: `Supplier ${s.code || s.id} — ${s.name || ''}`,
            isTestData: Boolean(s.isTestData),
          })),
          ...itemRows.map((it) => ({
            collectionName: COLLECTIONS.ITEMS,
            docId: it.id,
            code: it.code || it.id,
            label: `Item ${it.code || it.id} — ${it.description || ''}`,
            isTestData: Boolean(it.isTestData),
          })),
        ]);
        setError('');
        setLastUpdated(formatUpdatedClock());
      })
      .catch(onErr)
      .finally(() => setLoading(false));

    return () => unsubs.forEach((u) => u());
  }, [browseName]);

  async function handleRoleChange(user, nextRole) {
    try {
      await updateUserRoleAndStatus(
        user,
        { role: nextRole, active: user.active !== false },
        profile
      );
      showToast(`Updated ${user.email} to role "${nextRole}".`, 'success');
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleToggleUserActive(user) {
    const nextActive = !(user.active !== false);
    try {
      await updateUserRoleAndStatus(user, { role: user.role, active: nextActive }, profile);
      showToast(`${user.email} marked ${nextActive ? 'Active' : 'Inactive'}.`, 'success');
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleConfirmReset() {
    setShowResetModal(false);
    setResetting(true);
    setResetAbortIssues([]);
    try {
      const res = await resetMutableDemoData(profile);
      showToast(
        `Reset complete: cleared ${res.totalDeleted} docs, re-based ledgers & synced counters.`,
        'success'
      );
      await loadOverview();
    } catch (err) {
      if (err?.code === 'RESET_DIAGNOSTICS_FAILED' && Array.isArray(err.issues)) {
        setResetAbortIssues(err.issues);
      }
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setResetting(false);
    }
  }

  async function handleReassignMr(mrDoc) {
    const targetWoId = reassignTargets[mrDoc.id] || mrDoc.woId || mrDoc.woNumber;
    const targetWo = workOrders.find((w) => w.id === targetWoId);
    if (!targetWo) {
      showToast('Select a valid Work Order first.', 'error');
      return;
    }
    setRepairBusy(`reassign-${mrDoc.id}`);
    try {
      const res = await repairReassignMrWorkOrder(mrDoc, targetWo, profile);
      showToast(
        `Reassigned ${res.mrNumber} → ${targetWo.woNumber} (${res.mrItemsUpdated} mrItems, ${res.rawLogUpdated} rawLog row(s) updated).`,
        'success'
      );
      await loadOverview();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setRepairBusy('');
    }
  }

  async function handleConfirmCancelMr() {
    if (!cancelMrTarget) return;
    const target = cancelMrTarget;
    setCancelMrTarget(null);
    setRepairBusy(`cancel-${target.id}`);
    try {
      const res = await repairCancelMr(target, profile);
      showToast(
        `Cancelled ${res.mrNumber} (${res.cancelledLines} pending line(s)). Logged DATA_REPAIR.`,
        'success'
      );
      await loadOverview();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setRepairBusy('');
    }
  }

  async function handleRepairInspections() {
    setRepairBusy('iqc-status');
    try {
      const res = await repairInspectionStatuses(profile);
      if (res.repairedPaths.length === 0) {
        showToast('All inspection and GRN statuses are already clean.', 'info');
      } else {
        showToast(
          `Repaired ${res.repairedPaths.length} document(s): ${res.repairedPaths.join(', ')}`,
          'success'
        );
        await loadOverview();
      }
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setRepairBusy('');
    }
  }

  async function handleRepairSerials() {
    setRepairBusy('fg-serials');
    setSerialRepairReport(null);
    try {
      const res = await repairFgSerialLists(profile);
      setSerialRepairReport(res);
      if (res.repaired.length === 0 && res.unresolved.length === 0) {
        showToast('All FG lot serial counts already match quantities.', 'info');
      } else {
        showToast(
          `Repaired ${res.repaired.length} lot(s); ${res.unresolved.length} unresolved.`,
          res.unresolved.length > 0 ? 'error' : 'success'
        );
        await loadOverview();
      }
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setRepairBusy('');
    }
  }

  async function handleToggleTestEntry(entry) {
    setRepairBusy(`test-flag-${entry.collectionName}-${entry.docId}`);
    try {
      const nextFlag = await toggleTestDataFlag(
        {
          collectionName: entry.collectionName,
          docId: entry.docId,
          label: entry.label,
          isTestData: !entry.isTestData,
        },
        profile
      );
      showToast(
        `${entry.code} ${nextFlag ? 'marked as test data (excluded from totals)' : 'restored to standard records'}.`,
        'success'
      );
      await loadOverview();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setRepairBusy('');
    }
  }

  async function handleConfirmDeleteTest() {
    if (!deleteTestTarget) return;
    const target = deleteTestTarget;
    setDeleteTestTarget(null);
    setRepairBusy(`test-del-${target.collectionName}-${target.docId}`);
    try {
      await deleteTestDocument(target, profile);
      showToast(`Deleted test record ${target.code} and logged TEST_DATA_DELETED.`, 'success');
      await loadOverview();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setRepairBusy('');
    }
  }

  const timeFilteredLogs = filterAuditLogsByTime(auditLogs, {
    preset: auditPreset,
    customDate: auditDate,
  });

  const filteredLogs = timeFilteredLogs.filter((l) => {
    if (!auditSearch.trim()) return true;
    const q = auditSearch.toLowerCase();
    return (
      (l.action || '').toLowerCase().includes(q) ||
      (l.module || '').toLowerCase().includes(q) ||
      (l.docRef || '').toLowerCase().includes(q) ||
      (l.details || '').toLowerCase().includes(q) ||
      (l.performedBy?.email || '').toLowerCase().includes(q)
    );
  });

  const issueCount = reconciliation.issues.length;

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Admin diagnostics, audited data repairs, stock reconciliation, document counters,
            read-only Firestore browser, and audit logs.
          </p>
        </div>
        <div className="toolbar-actions">
          <button
            type="button"
            className="btn btn-outline"
            disabled={profile?.role !== 'admin' || resetting || loading}
            title={profile?.role !== 'admin' ? 'Admin role required to reset demo data' : undefined}
            onClick={() => setShowResetModal(true)}
          >
            <Icon name="refresh" size={15} />
            <span>{resetting ? 'Resetting...' : 'Reset Demo Data'}</span>
          </button>
          <button type="button" className="btn btn-primary" onClick={loadOverview} disabled={loading}>
            <Icon name="refresh" size={15} />
            <span>Run Diagnostics</span>
          </button>
          {lastUpdated && <span className="updated-stamp">Updated {lastUpdated}</span>}
        </div>
      </div>

      {resetAbortIssues.length > 0 && (
        <section className="panel" style={{ borderColor: '#fecaca' }}>
          <div className="alert-banner alert-danger" role="alert">
            <Icon name="alert" size={18} />
            <div>
              <strong>Reset aborted: the dataset would not reconcile. Nothing was changed.</strong>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {resetAbortIssues.map((i, idx) => (
                  <li key={idx}>
                    <code>{i.doc}</code>: {i.message}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      )}

      {profile?.role !== 'admin' && (
        <div className="alert-banner alert-warning" role="status">
          <Icon name="shield" size={18} />
          <div>
            <strong>Mode vs Role Guard (Round 6.6):</strong> You opened Settings via the{' '}
            <code>Admin</code> mode (current role: <code>{profile?.role || 'unknown'}</code>). Saving{' '}
            <code>users</code>, <code>config</code>, <code>bulkImports</code>, or editing{' '}
            <code>rawLog</code> requires the <strong>admin role</strong> — Firestore rules will reject non-admin writes.
          </div>
        </div>
      )}

      <div className="subtabs">
        <button
          type="button"
          className={`tab-btn ${tab === 'reconciliation' ? 'active' : ''}`}
          onClick={() => setTab('reconciliation')}
        >
          Reconciliation &amp; Health {issueCount > 0 ? `(${issueCount})` : '✓'}
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'rawlog' ? 'active' : ''}`}
          onClick={() => setTab('rawlog')}
        >
          Raw Log Editor
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'pca' ? 'active' : ''}`}
          onClick={() => setTab('pca')}
        >
          PCA Reconciliation
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'accountability' ? 'active' : ''}`}
          onClick={() => setTab('accountability')}
        >
          Accountability &amp; Serial Trail
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'importexport' ? 'active' : ''}`}
          onClick={() => setTab('importexport')}
        >
          Import / Export / Notify
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'repairs' ? 'active' : ''}`}
          onClick={() => setTab('repairs')}
        >
          Data Repairs
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'users' ? 'active' : ''}`}
          onClick={() => setTab('users')}
        >
          Users &amp; Modes ({users.length})
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'counters' ? 'active' : ''}`}
          onClick={() => setTab('counters')}
        >
          Counters ({counters.length})
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'browser' ? 'active' : ''}`}
          onClick={() => setTab('browser')}
        >
          Firestore Browser
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'audit' ? 'active' : ''}`}
          onClick={() => setTab('audit')}
        >
          Audit Logs ({auditLogs.length})
        </button>
      </div>

      {error && (
        <div className="alert-banner alert-danger" role="alert">
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      )}

      {/* TAB: Stock Reconciliation & Full Integrity Checks */}
      {tab === 'reconciliation' && (
        <div className="dashboard-stack">
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2>Data Integrity &amp; Business Rule Checks</h2>
                <p className="muted small">
                  Checks reference integrity, supplier identity, MR/ledger agreement, IQC/GRN
                  status drift, all 10 counters (including <code>FG_SERIAL</code>), serial counts,
                  and non-negative stock
                </p>
              </div>
              <span className={`badge ${issueCount === 0 ? 'badge-emerald' : 'badge-rose'}`}>
                {issueCount === 0 ? 'All Checks Passed' : `${issueCount} Finding(s)`}
              </span>
            </div>
            {issueCount === 0 ? (
              <div className="alert-banner alert-info">
                <Icon name="checkCircle" size={18} />
                <span>No invalid records or reconciliation differences detected.</span>
              </div>
            ) : (
              <>
                <div className="alert-banner alert-danger" style={{ marginBottom: 12 }}>
                  <Icon name="alert" size={18} />
                  <span>
                    {issueCount} integrity issue(s) found. Use the <strong>Data Repairs</strong>{' '}
                    tab or fix the source documents before trusting reports.
                  </span>
                </div>
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Severity</th>
                        <th>Area</th>
                        <th>Document Path</th>
                        <th>Plain-English Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reconciliation.issues.map((issue, idx) => (
                        <tr key={idx}>
                          <td>
                            <span
                              className={`badge ${
                                issue.severity === 'error' ? 'badge-rose' : 'badge-amber'
                              }`}
                            >
                              {issue.severity}
                            </span>
                          </td>
                          <td><code className="code-pill">{issue.area}</code></td>
                          <td><code className="code-pill">{issue.doc}</code></td>
                          <td>{issue.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          <section className="panel">
            <div className="panel-header">
              <div>
                <h2>Stock Balance vs Ledger Reconciliation</h2>
                <p className="muted small">
                  Compares current <code>rawStock</code>/<code>fgStock</code> against the sum of{' '}
                  <code>rawLog</code>/<code>fgLog</code>
                </p>
              </div>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Scope</th>
                    <th>SKU</th>
                    <th>Batch / Lot</th>
                    <th>Bin</th>
                    <th className="num">Live Balance</th>
                    <th className="num">Ledger Sum</th>
                    <th className="num">Diff</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {reconciliation.reconciliationRows.length === 0 ? (
                    <tr>
                      <td colSpan="8" className="table-empty">No stock balances to reconcile yet.</td>
                    </tr>
                  ) : (
                    reconciliation.reconciliationRows.map((r, i) => (
                      <tr key={`${r.scope}-${r.itemCode}-${r.batchOrLot}-${r.bin}-${i}`}>
                        <td><span className="badge badge-slate">{r.scope}</span></td>
                        <td><code className="code-pill">{r.itemCode}</code></td>
                        <td><code className="code-pill">{r.batchOrLot}</code></td>
                        <td><code className="code-pill">{r.bin}</code></td>
                        <td className="num">{r.stockQty}</td>
                        <td className="num">{r.ledgerSum}</td>
                        <td className={`num font-semibold ${r.diff === 0 ? 'text-emerald' : 'text-rose'}`}>
                          {r.diff}
                        </td>
                        <td>
                          <span className={`badge ${r.diff === 0 ? 'badge-emerald' : 'badge-rose'}`}>
                            {r.diff === 0 ? 'Matched' : 'Mismatch'}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel">
            <div className="panel-header">
              <div>
                <h2>Test Data Management (Exclude or Delete Test Entries)</h2>
                <p className="muted small">
                  Mark documents as test data to exclude them from KPI/report totals, or permanently
                  delete unreferenced test records.
                </p>
              </div>
              <input
                type="search"
                className="search-input"
                placeholder="Search PO, supplier, item (e.g. PO-0012, dyd, YU054)..."
                value={testSearch}
                onChange={(e) => setTestSearch(e.target.value)}
              />
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Collection</th>
                    <th>Document</th>
                    <th>Classification</th>
                    <th className="num">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {testCandidates
                    .filter((item) => {
                      if (!testSearch.trim()) return item.isTestData;
                      const q = testSearch.toLowerCase();
                      return (
                        item.code.toLowerCase().includes(q) ||
                        item.label.toLowerCase().includes(q) ||
                        item.collectionName.toLowerCase().includes(q)
                      );
                    })
                    .slice(0, 25)
                    .map((entry) => (
                      <tr
                        key={`${entry.collectionName}-${entry.docId}`}
                        className={entry.isTestData ? 'row-test-data' : ''}
                      >
                        <td><code className="code-pill">{entry.collectionName}</code></td>
                        <td>{entry.label}</td>
                        <td>
                          <span className={`badge ${entry.isTestData ? 'badge-test' : 'badge-slate'}`}>
                            {entry.isTestData ? 'Test Data (Excluded)' : 'Standard'}
                          </span>
                        </td>
                        <td className="num nowrap">
                          <div className="row-actions">
                            <button
                              type="button"
                              className="btn btn-outline btn-xs"
                              disabled={repairBusy !== ''}
                              onClick={() => handleToggleTestEntry(entry)}
                            >
                              {entry.isTestData ? 'Unmark Test' : 'Mark Test'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-xs"
                              disabled={repairBusy !== ''}
                              onClick={() => setDeleteTestTarget(entry)}
                            >
                              <Icon name="trash" size={12} /> Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  {testCandidates.filter((item) =>
                    testSearch.trim()
                      ? item.code.toLowerCase().includes(testSearch.toLowerCase()) ||
                        item.label.toLowerCase().includes(testSearch.toLowerCase())
                      : item.isTestData
                  ).length === 0 && (
                    <tr>
                      <td colSpan="4" className="table-empty">
                        {testSearch.trim()
                          ? 'No matching documents found.'
                          : 'No records marked as test data. Type in the search box above to find any PO, Supplier, or Item.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB: Section 4 Audited Data Repairs */}
      {tab === 'repairs' && (
        <div className="dashboard-stack">
          <div className="alert-banner alert-info">
            <Icon name="shield" size={18} />
            <div>
              <strong>Explicit Audited Repairs:</strong> None of these run automatically. Every
              action below writes a <code>DATA_REPAIR</code> entry into <code>auditLogs</code>.
            </div>
          </div>

          <section className="panel">
            <div className="panel-header">
              <div>
                <h2>Repair Inspection Statuses &amp; FG Serial Lists</h2>
                <p className="muted small">
                  Normalize legacy IQC/GRN status drift or rebuild FG serial lists from{' '}
                  <code>fgLog</code> inward minus <code>gdn</code> dispatches
                </p>
              </div>
              <div className="toolbar-actions">
                <button
                  type="button"
                  className="btn btn-outline"
                  disabled={repairBusy !== ''}
                  onClick={handleRepairInspections}
                >
                  {repairBusy === 'iqc-status'
                    ? 'Repairing Statuses...'
                    : 'Repair Inspection Status'}
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={repairBusy !== ''}
                  onClick={handleRepairSerials}
                >
                  {repairBusy === 'fg-serials'
                    ? 'Rebuilding Serials...'
                    : 'Repair FG Serial Lists'}
                </button>
              </div>
            </div>

            {serialRepairReport && (
              <div className="stack-form">
                {serialRepairReport.repaired.length > 0 && (
                  <div className="alert-banner alert-info">
                    <Icon name="checkCircle" size={16} />
                    <div>
                      Rebuilt:{' '}
                      {serialRepairReport.repaired
                        .map((r) => `${r.docPath} (${r.beforeCount} → ${r.afterCount})`)
                        .join(', ')}
                    </div>
                  </div>
                )}
                {serialRepairReport.unresolved.length > 0 && (
                  <div className="alert-banner alert-danger">
                    <Icon name="alert" size={16} />
                    <div>
                      History cannot account for the serial count (not guessed):{' '}
                      {serialRepairReport.unresolved
                        .map(
                          (u) =>
                            `${u.docPath} (qty ${u.qty}, rebuilt ${u.rebuiltCount}, stored ${u.currentCount})`
                        )
                        .join('; ')}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-header">
              <div>
                <h2>Material Request Repairs (Reassign Work Order / Cancel)</h2>
                <p className="muted small">
                  Reassigning updates <code>mr</code>, <code>mrItems</code>, and{' '}
                  <code>rawLog</code> (where <code>referenceDoc === mrNumber</code>) in one batch
                </p>
              </div>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>MR Number</th>
                    <th>Current WO Ref</th>
                    <th>Status</th>
                    <th className="num">Issued / Req</th>
                    <th>Target Work Order</th>
                    <th className="num">Repairs</th>
                  </tr>
                </thead>
                <tbody>
                  {mrs.length === 0 ? (
                    <tr>
                      <td colSpan="6" className="table-empty">No material requests found.</td>
                    </tr>
                  ) : (
                    mrs.map((m) => {
                      const chosenWo = reassignTargets[m.id] ?? (m.woId || m.woNumber || '');
                      return (
                        <tr key={m.id}>
                          <td><code className="code-pill">{m.mrNumber || m.id}</code></td>
                          <td>
                            <code className="code-pill">{m.woNumber || '—'}</code>
                            {m.woId && m.woNumber && m.woId !== m.woNumber && (
                              <div className="muted small">woId: {m.woId}</div>
                            )}
                          </td>
                          <td><span className="badge badge-slate">{m.status}</span></td>
                          <td className="num">
                            {m.totalIssuedQty || 0} / {m.totalRequestedQty || 0}
                          </td>
                          <td>
                            <select
                              className="search-input"
                              value={chosenWo}
                              onChange={(e) =>
                                setReassignTargets((prev) => ({
                                  ...prev,
                                  [m.id]: e.target.value,
                                }))
                              }
                            >
                              <option value="">Select target WO...</option>
                              {workOrders.map((w) => (
                                <option key={w.id} value={w.id}>
                                  {formatWorkOrderLabel(w)}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="num nowrap">
                            <div className="row-actions">
                              <button
                                type="button"
                                className="btn btn-outline btn-xs"
                                disabled={repairBusy !== '' || !chosenWo}
                                onClick={() => handleReassignMr(m)}
                              >
                                Reassign WO
                              </button>
                              {m.status !== 'Cancelled' && (
                                <button
                                  type="button"
                                  className="btn btn-danger btn-xs"
                                  disabled={repairBusy !== ''}
                                  onClick={() => setCancelMrTarget(m)}
                                >
                                  Cancel MR
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="panel">
            <div className="panel-header">
              <div>
                <h2>Test Data Management (Exclude or Delete Test Entries)</h2>
                <p className="muted small">
                  Mark documents as test data to exclude them from KPI/report totals, or permanently
                  delete unreferenced test records.
                </p>
              </div>
              <input
                type="search"
                className="search-input"
                placeholder="Search PO, supplier, item (e.g. PO-0012, dyd, YU054)..."
                value={testSearch}
                onChange={(e) => setTestSearch(e.target.value)}
              />
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Collection</th>
                    <th>Document</th>
                    <th>Classification</th>
                    <th className="num">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {testCandidates
                    .filter((item) => {
                      if (!testSearch.trim()) return item.isTestData;
                      const q = testSearch.toLowerCase();
                      return (
                        item.code.toLowerCase().includes(q) ||
                        item.label.toLowerCase().includes(q) ||
                        item.collectionName.toLowerCase().includes(q)
                      );
                    })
                    .slice(0, 25)
                    .map((entry) => (
                      <tr
                        key={`${entry.collectionName}-${entry.docId}`}
                        className={entry.isTestData ? 'row-test-data' : ''}
                      >
                        <td><code className="code-pill">{entry.collectionName}</code></td>
                        <td>{entry.label}</td>
                        <td>
                          <span className={`badge ${entry.isTestData ? 'badge-test' : 'badge-slate'}`}>
                            {entry.isTestData ? 'Test Data (Excluded)' : 'Standard'}
                          </span>
                        </td>
                        <td className="num nowrap">
                          <div className="row-actions">
                            <button
                              type="button"
                              className="btn btn-outline btn-xs"
                              disabled={repairBusy !== ''}
                              onClick={() => handleToggleTestEntry(entry)}
                            >
                              {entry.isTestData ? 'Unmark Test' : 'Mark Test'}
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger btn-xs"
                              disabled={repairBusy !== ''}
                              onClick={() => setDeleteTestTarget(entry)}
                            >
                              <Icon name="trash" size={12} /> Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  {testCandidates.filter((item) =>
                    testSearch.trim()
                      ? item.code.toLowerCase().includes(testSearch.toLowerCase()) ||
                        item.label.toLowerCase().includes(testSearch.toLowerCase())
                      : item.isTestData
                  ).length === 0 && (
                    <tr>
                      <td colSpan="4" className="table-empty">
                        {testSearch.trim()
                          ? 'No matching documents found.'
                          : 'No records marked as test data. Type in the search box above to find any PO, Supplier, or Item.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB: Users & Modes */}
      {tab === 'users' && (
        <div className="dashboard-stack">
          <section className="panel">
            <div className="panel-header">
              <div>
                <h2>Registered Users, Roles &amp; Active Status</h2>
                <p className="muted small">
                  Every change writes <code>users/{'{uid}'}</code> and appends an <code>auditLogs</code> entry.{' '}
                  <code>role</code> is separate from <code>allowedModes</code> (only seeds when never saved).
                </p>
              </div>
              {profile?.role !== 'admin' && (
                <span className="badge badge-rose">Admin Role Required to Save</span>
              )}
            </div>
            {profile?.role !== 'admin' && (
              <div className="alert-banner alert-warning" style={{ marginBottom: 12 }}>
                <Icon name="lock" size={16} />
                <span>
                  Viewing users in read-only mode because your role is <strong>{profile?.role}</strong>. Saving users or config requires role <strong>admin</strong>.
                </span>
              </div>
            )}
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Email</th>
                    <th>Role</th>
                    <th>Modes</th>
                    <th>Status</th>
                    <th>Last Login</th>
                    <th className="num">Toggle Active</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.uid}>
                      <td className="font-semibold">{u.displayName}</td>
                      <td>{u.email}</td>
                      <td>
                        <select
                          className="search-input"
                          style={{ minWidth: 130 }}
                          value={u.role}
                          disabled={profile?.role !== 'admin'}
                          onChange={(e) => handleRoleChange(u, e.target.value)}
                        >
                          {ROLE_LIST.map((r) => (
                            <option key={r.id} value={r.id}>{r.label}</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <span className="badge badge-indigo">
                          {Array.isArray(u.allowedModes) ? `${u.allowedModes.length} saved` : 'template (unset)'}
                        </span>
                      </td>
                      <td>
                        <span className={`badge ${u.active !== false ? 'badge-emerald' : 'badge-slate'}`}>
                          {u.active !== false ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="muted small">{formatShortTime(u.lastLoginAt)}</td>
                      <td className="num">
                        <button
                          type="button"
                          className="btn btn-outline btn-xs"
                          disabled={profile?.role !== 'admin' || u.uid === profile?.uid}
                          onClick={() => handleToggleUserActive(u)}
                        >
                          {u.active !== false ? 'Disable' : 'Enable'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <UserPermissionsMatrix users={users} onReload={loadOverview} />
        </div>
      )}

      {tab === 'rawlog' && <RawLogEditorPanel />}
      {tab === 'pca' && <PcaReconciliationPanel />}
      {tab === 'accountability' && <AccountabilityAndIntegrityPanel />}
      {tab === 'importexport' && <BulkExportNotifyPanel />}

      {/* TAB: Document Counters */}
      {tab === 'counters' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>
                Sequential Document Counters (<code>counters</code>)
              </h2>
              <p className="muted small">
                Updated only inside atomic Firestore transactions to prevent duplicate numbers
              </p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Counter ID</th>
                  <th>Prefix</th>
                  <th className="num">Current Number</th>
                  <th>Next Document</th>
                  <th>Last Updated</th>
                </tr>
              </thead>
              <tbody>
                {counters.length === 0 ? (
                  <tr>
                    <td colSpan="5" className="table-empty">No counters created yet.</td>
                  </tr>
                ) : (
                  counters.map((c) => {
                    const nextNum = `${c.prefix || c.id}-${String(Number(c.current || 0) + 1).padStart(4, '0')}`;
                    return (
                      <tr key={c.id}>
                        <td><code className="code-pill">{c.id}</code></td>
                        <td>{c.prefix || c.id}</td>
                        <td className="num"><strong>{c.current ?? 0}</strong></td>
                        <td><code className="code-pill">{nextNum}</code></td>
                        <td className="muted small">{formatShortTime(c.updatedAt)}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB: Read-Only Firestore Browser */}
      {tab === 'browser' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Read-Only Firestore Collection Browser</h2>
              <p className="muted small">
                Inspect live records safely (no unrestricted editing or ledger deletion)
              </p>
            </div>
            <select
              className="search-input"
              value={browseName}
              onChange={(e) => setBrowseName(e.target.value)}
            >
              {ALL_COLLECTIONS.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          </div>
          {browseDocs.length === 0 ? (
            <p className="table-empty">No documents in <code>{browseName}</code>.</p>
          ) : (
            <div className="json-list">
              {browseDocs.map((docItem) => (
                <details key={docItem.id} className="json-item">
                  <summary>
                    <code className="code-pill">{browseName}/{docItem.id}</code>
                  </summary>
                  <pre>{JSON.stringify(docItem, null, 2)}</pre>
                </details>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB: Audit Logs */}
      {tab === 'audit' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>
                Immutable Audit Trail (<code>auditLogs</code>)
              </h2>
              <p className="muted small">Append-only record of every action across ERP modules</p>
            </div>
            <div className="toolbar-actions">
              <AuditTimeFilter
                preset={auditPreset}
                customDate={auditDate}
                onChangePreset={setAuditPreset}
                onChangeDate={setAuditDate}
              />
              <input
                type="search"
                className="search-input"
                placeholder="Search action, doc, user..."
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
              />
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Action</th>
                  <th>Module</th>
                  <th>Performed By</th>
                  <th>Document</th>
                  <th>Status Change</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {filteredLogs.length === 0 ? (
                  <tr>
                    <td colSpan="7" className="table-empty">No matching audit logs found.</td>
                  </tr>
                ) : (
                  filteredLogs.map((l) => (
                    <tr key={l.id}>
                      <td className="muted small nowrap">{formatShortTime(l.timestamp)}</td>
                      <td className="font-semibold small">{l.action}</td>
                      <td><span className="badge badge-slate">{l.module}</span></td>
                      <td className="small">
                        <div>{l.performedBy?.displayName || l.performedBy?.email}</div>
                        <div className="muted">{l.performedBy?.role}</div>
                      </td>
                      <td><code className="code-pill">{l.docRef || '—'}</code></td>
                      <td className="small nowrap">
                        {l.previousStatus || l.newStatus
                          ? `${l.previousStatus || '—'} → ${l.newStatus || '—'}`
                          : '—'}
                      </td>
                      <td className="small">{l.details || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <ConfirmDialog
        open={showResetModal}
        title="Reset Demo Data?"
        message="This deletes all training documents and stock history in this dataset and re-seeds the demo data. It cannot be undone."
        requireText="RESET"
        danger
        confirmLabel="Reset Demo Data"
        onConfirm={handleConfirmReset}
        onCancel={() => setShowResetModal(false)}
      />

      <ConfirmDialog
        open={Boolean(cancelMrTarget)}
        title={`Cancel ${cancelMrTarget?.mrNumber || ''}?`}
        message={`This marks ${cancelMrTarget?.mrNumber || ''} and its pending lines as Cancelled. Issued quantities (${cancelMrTarget?.totalIssuedQty || 0}) stay recorded and stock already issued is NOT reversed automatically — a Material Return may be needed for any unused material.`}
        danger
        confirmLabel="Cancel Material Request"
        onConfirm={handleConfirmCancelMr}
        onCancel={() => setCancelMrTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteTestTarget)}
        title={`Delete ${deleteTestTarget?.code || 'test entry'}?`}
        message={`This permanently deletes ${deleteTestTarget?.collectionName}/${deleteTestTarget?.docId} and writes a TEST_DATA_DELETED audit record. Deletion is blocked automatically if active downstream documents still reference it.`}
        danger
        confirmLabel="Delete Permanently"
        onConfirm={handleConfirmDeleteTest}
        onCancel={() => setDeleteTestTarget(null)}
      />
    </div>
  );
}
