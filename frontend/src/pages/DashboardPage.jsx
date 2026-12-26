import { useCallback, useEffect, useState } from 'react';
import { fetchDashboardData } from '../../../backend/services/dashboardService';
import { seedPhase1DemoData } from '../../../backend/services/seedService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { APP_CONFIG } from '../../../firebase/config';
import { ROLES } from '../constants/roles';
import { filterAuditLogsByTime, formatUpdatedClock } from '../utils/formatters';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import AuditTimeFilter from '../components/AuditTimeFilter';
import ConfirmDialog from '../components/ConfirmDialog';
import ErpStages3DScene from '../components/ErpStages3DScene';
import Icon from '../components/Icon';

function formatTimestamp(ts) {
  if (!ts) return 'Just now';
  const date = typeof ts.toDate === 'function' ? ts.toDate() : new Date(ts);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function KpiCard({ title, value, subtitle, icon, accent, restricted }) {
  return (
    <div className="kpi-card">
      <div className="kpi-top">
        <span className="kpi-title">{title}</span>
        <span className={`kpi-icon-wrap kpi-${accent}`}>
          <Icon name={icon} size={18} />
        </span>
      </div>
      <div className="kpi-value">
        {restricted ? (
          <span className="kpi-restricted" title="Restricted for current role">
            <Icon name="lock" size={16} /> Role-limited
          </span>
        ) : (
          value
        )}
      </div>
      <div className="kpi-sub">{subtitle}</div>
    </div>
  );
}

export default function DashboardPage({ onNavigate }) {
  const { profile, role } = useAuth();
  const { showToast } = useToast();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [lastUpdated, setLastUpdated] = useState(null);
  const [seeding, setSeeding] = useState(false);
  const [showSeedModal, setShowSeedModal] = useState(false);
  const [searchAlert, setSearchAlert] = useState('');
  const [showSignIns, setShowSignIns] = useState(false);
  const [auditPreset, setAuditPreset] = useState('all');
  const [auditDate, setAuditDate] = useState('');

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await fetchDashboardData(profile);
      setData(result);
      setLastUpdated(new Date());
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, [profile]);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      fetchDashboardData(profile)
        .then((result) => {
          if (active) {
            setData(result);
            setError('');
            setLastUpdated(new Date());
          }
        })
        .catch((err) => {
          if (active) setError(formatFirebaseError(err));
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [profile]);

  async function handleConfirmSeed() {
    setShowSeedModal(false);
    setSeeding(true);
    try {
      const result = await seedPhase1DemoData(profile);
      if (result?.skipped) {
        showToast(`Demo dataset (${result.version}) is already seeded — no duplicates created.`, 'info');
      } else {
        showToast('Consistent demo dataset seeded and passed all diagnostics checks.', 'success');
      }
      await loadDashboard();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSeeding(false);
    }
  }

  const kpis = data?.kpis || {};
  const filteredAlerts = (data?.stockAlerts || []).filter((item) => {
    if (!searchAlert.trim()) return true;
    const q = searchAlert.toLowerCase();
    return (
      item.code.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      item.status.toLowerCase().includes(q)
    );
  });

  const lowAlertCount = (data?.stockAlerts || []).filter(
    (item) => item.status === 'low' || item.status === 'critical'
  ).length;

  const SIGN_IN_ACTIONS = new Set(['USER_LOGIN', 'USER_LOGOUT', 'USER_PROFILE_CREATED']);
  const docFilteredActivities = (data?.recentActivities || []).filter(
    (log) => showSignIns || !SIGN_IN_ACTIONS.has(log.action)
  );
  const visibleActivities = filterAuditLogsByTime(docFilteredActivities, {
    preset: auditPreset,
    customDate: auditDate,
  }).slice(0, 15);

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Signed in as <strong>{profile?.displayName}</strong> ({ROLES[role]?.department}). All
            numbers below are fetched live from {APP_CONFIG.modeLabel} (project{' '}
            <code>{APP_CONFIG.projectId}</code>).
          </p>
        </div>
        <div className="toolbar-actions">
          {role === 'admin' && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={seeding}
              onClick={() => setShowSeedModal(true)}
            >
              <Icon name="sparkles" size={16} />
              <span>{seeding ? 'Seeding...' : 'Seed Sample Demo Data'}</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-outline"
            disabled={loading}
            onClick={loadDashboard}
          >
            <Icon name="refresh" size={15} />
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </button>
          {lastUpdated && (
            <span className="updated-stamp">Updated {formatUpdatedClock(lastUpdated)}</span>
          )}
        </div>
      </div>

      {error && (
        <div className="alert-banner alert-danger" role="alert">
          <Icon name="alert" size={18} />
          <div>
            <strong>Firestore connection error:</strong> {error}
          </div>
        </div>
      )}

      {!loading && !error && data?.isEmpty && (
        <div className="alert-banner alert-info">
          <Icon name="info" size={18} />
          <div>
            <strong>Your Firestore database is empty.</strong>{' '}
            {role === 'admin'
              ? 'Click "Seed Sample Demo Data" above to populate fictional items (CEL-001, CBL-001, PCB-001, CASE-001), stock balances, BOM, POs, GRNs, IQC, Rejection, WO, MR, and Dispatch records.'
              : 'Sign in as Admin and click "Seed Sample Demo Data" to populate fictional training records.'}
          </div>
        </div>
      )}

      {/* Next Step Guidance Line above KPI Grid (Item 3) */}
      {!loading && !error && !data?.isEmpty && data?.nextStep && (
        <div
          className={`next-step-bar ${data.nextStep.moduleId ? '' : 'next-step-bar-ok'}`}
          role="status"
        >
          <span>
            <strong>Next step:</strong>{' '}
            {data.nextStep.moduleId ? (
              <button
                type="button"
                className="next-step-link"
                onClick={() => onNavigate(data.nextStep.moduleId)}
              >
                {data.nextStep.text} →
              </button>
            ) : (
              <span>{data.nextStep.text}</span>
            )}
          </span>
        </div>
      )}

      {/* KPI Cards */}
      <section className="kpi-grid" aria-label="Manufacturing ERP Metrics">
        <KpiCard
          title="Total Raw Material Stock"
          value={loading ? '—' : `${kpis.totalRawStock ?? 0}`}
          restricted={!loading && kpis.totalRawStock === null}
          subtitle={`${data?.counts?.rawStockBatches ?? 0} tracked stock batches`}
          icon="database"
          accent="indigo"
        />
        <KpiCard
          title="Total Finished Goods"
          value={loading ? '—' : `${kpis.totalFgStock ?? 0}`}
          restricted={!loading && kpis.totalFgStock === null}
          subtitle="Available DFI Battery Packs"
          icon="checkCircle"
          accent="emerald"
        />
        <KpiCard
          title="Pending Purchase Orders"
          value={loading ? '—' : kpis.pendingPOs}
          restricted={!loading && kpis.pendingPOs === null}
          subtitle="Open or partially received"
          icon="cart"
          accent="blue"
        />
        <KpiCard
          title="Pending GRNs"
          value={loading ? '—' : kpis.pendingGRNs}
          restricted={!loading && kpis.pendingGRNs === null}
          subtitle="Waiting for IQC inspection"
          icon="truck"
          accent="amber"
        />
        <KpiCard
          title="Pending IQC Inspections"
          value={loading ? '—' : kpis.pendingIQCs}
          restricted={!loading && kpis.pendingIQCs === null}
          subtitle="Inspection / inward pending"
          icon="shield"
          accent="amber"
        />
        <KpiCard
          title="Active Production Orders"
          value={loading ? '—' : kpis.activeWOs}
          restricted={!loading && kpis.activeWOs === null}
          subtitle="WIP, Hold, or Planned WOs"
          icon="factory"
          accent="violet"
        />
        <KpiCard
          title="Pending Material Requests"
          value={loading ? '—' : kpis.pendingMRs}
          restricted={!loading && kpis.pendingMRs === null}
          subtitle="Awaiting raw material issue"
          icon="clipboard"
          accent="cyan"
        />
        <KpiCard
          title="Pending Dispatches"
          value={loading ? '—' : kpis.pendingDispatches}
          restricted={!loading && kpis.pendingDispatches === null}
          subtitle="Ready for GDN creation"
          icon="send"
          accent="rose"
        />
      </section>

      {/* Live Battery Inventory / Ready-to-Deliver Snapshot */}
      {!loading && !error && !data?.isEmpty && data?.liveDelivery && (
        <section className="panel live-delivery-panel">
          <div className="panel-header">
            <div>
              <h2>
                Live Inventory — {data.liveDelivery.productName}{' '}
                <code className="code-pill">{data.liveDelivery.productCode}</code>
              </h2>
              <p className="muted small">
                Real-time breakdown of finished batteries in stock vs pending customer orders vs
                raw-material build capacity
              </p>
            </div>
            <div className="toolbar-actions">
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => onNavigate('finished-goods')}
              >
                Open FG Lots
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onNavigate('dispatch')}
              >
                Open Dispatch / GDN
              </button>
            </div>
          </div>

          <div className="delivery-grid">
            <div className="delivery-stat">
              <span className="muted small">In Warehouse (fgStock)</span>
              <strong>{data.liveDelivery.fgOnHand}</strong>
              <span className="small muted">
                Across {data.liveDelivery.fgLots.length} active lot(s)
              </span>
            </div>
            <div className="delivery-stat">
              <span className="muted small">Reserved for Pending Orders</span>
              <strong className="text-amber">
                {data.liveDelivery.pendingDispatchQty === null
                  ? 'Role-limited'
                  : data.liveDelivery.pendingDispatchQty}
              </strong>
              <span className="small muted">Open sales dispatch requests</span>
            </div>
            <div className="delivery-stat delivery-stat-highlight">
              <span className="small">Ready to Deliver (Free)</span>
              <strong className="text-emerald">{data.liveDelivery.readyToDeliver}</strong>
              <span className="small muted">In stock minus pending orders</span>
            </div>
            <div className="delivery-stat">
              <span className="muted small">Can Build More (from Raw Stock)</span>
              <strong>
                {data.liveDelivery.buildableFromRaw === null
                  ? '—'
                  : data.liveDelivery.buildableFromRaw}
              </strong>
              <span className="small muted">
                {data.liveDelivery.bottleneckItem
                  ? `Limited by ${data.liveDelivery.bottleneckItem.code} (${data.liveDelivery.bottleneckItem.available} avail)`
                  : 'No active BOM'}
              </span>
            </div>
          </div>
        </section>
      )}

      {/* Interactive Floating Stages & Stock Movement Rules */}
      <section className="panel panel-3d-stages">
        <div className="panel-header">
          <div>
            <h2>Company Workflow & Stock Movement Rules</h2>
            <p className="muted small">
              Highlighted modules belong to your current role (
              <strong>{ROLES[role]?.label}</strong>). Select any stage to open its module.
            </p>
          </div>
        </div>
        <ErpStages3DScene profile={profile} role={role} onNavigate={onNavigate} />
      </section>

      {/* Tables Grid: Low-Stock Alerts & Recent Activities */}
      <div className="two-col-grid">
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>
                Low-Stock Alerts{' '}
                {lowAlertCount > 0 && (
                  <span className="badge badge-rose">{lowAlertCount} action needed</span>
                )}
              </h2>
              <p className="muted small">Raw material balances compared against reorder level</p>
            </div>
            <input
              type="search"
              className="search-input"
              placeholder="Filter SKU or status..."
              value={searchAlert}
              onChange={(e) => setSearchAlert(e.target.value)}
            />
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Item</th>
                  <th className="num">Available</th>
                  <th className="num">Reorder</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan="5" className="table-empty">
                      Loading stock levels from Firestore...
                    </td>
                  </tr>
                ) : filteredAlerts.length === 0 ? (
                  <tr>
                    <td colSpan="5" className="table-empty">
                      No matching raw material items found.
                    </td>
                  </tr>
                ) : (
                  filteredAlerts.map((item) => (
                    <tr key={item.code}>
                      <td>
                        <code className="code-pill">{item.code}</code>
                      </td>
                      <td>{item.description}</td>
                      <td className="num">
                        {item.available} <span className="muted small">{item.uom}</span>
                      </td>
                      <td className="num">{item.reorderLevel}</td>
                      <td>
                        {item.status === 'critical' ? (
                          <span className="badge badge-rose">Out of Stock</span>
                        ) : item.status === 'low' ? (
                          <span className="badge badge-amber">Low Stock</span>
                        ) : (
                          <span className="badge badge-emerald">Healthy</span>
                        )}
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
              <h2>Recent Activities</h2>
              <p className="muted small">
                {showSignIns
                  ? 'All recent audit events including sign-ins & sign-outs'
                  : 'Document & stock events only (use toggle to show sign-ins)'}
              </p>
            </div>
            <div className="toolbar-actions">
              <label className="checkbox-inline small">
                <input
                  type="checkbox"
                  checked={showSignIns}
                  onChange={(e) => setShowSignIns(e.target.checked)}
                />
                <span>Show sign-ins</span>
              </label>
              <AuditTimeFilter
                preset={auditPreset}
                customDate={auditDate}
                onChangePreset={setAuditPreset}
                onChangeDate={setAuditDate}
              />
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Action</th>
                  <th>User & Role</th>
                  <th>Document</th>
                  <th>Time</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan="4" className="table-empty">
                      Loading audit logs...
                    </td>
                  </tr>
                ) : visibleActivities.length === 0 ? (
                  <tr>
                    <td colSpan="4" className="table-empty">
                      No matching audit activity recorded.
                    </td>
                  </tr>
                ) : (
                  visibleActivities.map((log) => (
                    <tr key={log.id}>
                      <td>
                        <div className="activity-action">{log.action}</div>
                        <div className="muted small">{log.details || log.module}</div>
                      </td>
                      <td>
                        <div>{log.performedBy?.displayName || log.performedBy?.email}</div>
                        <span className="badge badge-slate">{log.performedBy?.role || 'user'}</span>
                      </td>
                      <td>
                        <code className="code-pill">{log.docRef || '—'}</code>
                      </td>
                      <td className="muted small nowrap">{formatTimestamp(log.timestamp)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <ConfirmDialog
        open={showSeedModal}
        title="Seed Fictional Demo Data?"
        message={`This writes a consistent training dataset (4 suppliers, 5 items including CEL-001/CBL-001/PCB-001/CASE-001, DFI Battery Pack BOM, raw/FG stock, PO-0001..0003, GR-0001..0002, IQC-0001, REJ-0001, WO-0001, MR-0001, DSP-0001, and all counters) to ${APP_CONFIG.modeLabel} (${APP_CONFIG.projectId}) and runs Diagnostics automatically.`}
        confirmLabel="Seed Demo Data"
        onConfirm={handleConfirmSeed}
        onCancel={() => setShowSeedModal(false)}
      />
    </div>
  );
}
