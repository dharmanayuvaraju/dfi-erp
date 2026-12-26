import { useCallback, useEffect, useState } from 'react';
import { orderBy } from 'firebase/firestore';
import { COLLECTIONS } from '../../../firebase/collections';
import { subscribeQuery } from '../../../firebase/realtime';
import { calculateBomRequirements, listBoms } from '../../../backend/services/bomService';
import { listRawStock } from '../../../backend/services/inventoryService';
import { listMaterialRequests } from '../../../backend/services/mrService';
import {
  WO_STATUSES,
  createWorkOrder,
  getPendingMrLinesForWo,
  listWorkOrders,
  updateWorkOrderStatus,
} from '../../../backend/services/productionService';
import { recountWorkOrderFromFgStock } from '../../../backend/services/retestingService';
import { getSerialRulesConfig } from '../../../backend/services/configService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { sortDocsByNumberDesc } from '../../../backend/services/counterService';
import { canRoleAccess } from '../constants/roles';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatShortTime, formatUpdatedClock } from '../utils/formatters';
import ConfirmDialog from '../components/ConfirmDialog';
import Icon from '../components/Icon';

function statusBadge(status) {
  if (status === 'Completed') return 'badge-emerald';
  if (status === 'WIP') return 'badge-blue';
  if (status === 'Hold') return 'badge-amber';
  if (status === 'Cancelled') return 'badge-rose';
  return 'badge-slate';
}

export default function ProductionPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const canManage = canRoleAccess(role, ['production']);

  const [workOrders, setWorkOrders] = useState([]);
  const [boms, setBoms] = useState([]);
  const [rawStock, setRawStock] = useState([]);
  const [mrs, setMrs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState('');
  const [error, setError] = useState('');

  const [statusFilter, setStatusFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [selectedWo, setSelectedWo] = useState(null);
  const [overridePrompt, setOverridePrompt] = useState(null);

  const [showForm, setShowForm] = useState(false);
  const [bomId, setBomId] = useState('');
  const [plannedQty, setPlannedQty] = useState('5');
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [allowedSerialsText, setAllowedSerialsText] = useState('');
  const [requireWoSerialList, setRequireWoSerialList] = useState(false);
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [woRows, bomRows, stockRows, mrRows] = await Promise.all([
        listWorkOrders(),
        listBoms(),
        listRawStock(),
        canRoleAccess(role, ['production', 'stores', 'accounts'])
          ? listMaterialRequests()
          : Promise.resolve([]),
      ]);
      setWorkOrders(woRows);
      const activeBoms = bomRows.filter((b) => b.active !== false);
      setBoms(activeBoms);
      setBomId((prev) => prev || activeBoms[0]?.id || '');
      setRawStock(stockRows);
      setMrs(mrRows);
      setLastUpdated(formatUpdatedClock());
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, [role]);

  useEffect(() => {
    getSerialRulesConfig()
      .then((c) => setRequireWoSerialList(Boolean(c.requireWoSerialList)))
      .catch(() => {});
    const unsubs = [];
    const onErr = (err) => {
      setError(formatFirebaseError(err));
      setLoading(false);
    };

    unsubs.push(
      subscribeQuery(
        COLLECTIONS.PRODUCTION_ORDERS,
        [orderBy('createdAt', 'desc')],
        (rows) => {
          setWorkOrders(sortDocsByNumberDesc(rows, 'woNumber'));
          setLoading(false);
          setError('');
          setLastUpdated(formatUpdatedClock());
        },
        onErr
      )
    );

    unsubs.push(
      subscribeQuery(
        COLLECTIONS.BOMS,
        [orderBy('finishedProductCode', 'asc')],
        (rows) => {
          const activeBoms = rows.filter((b) => b.active !== false);
          setBoms(activeBoms);
          setBomId((prev) => prev || activeBoms[0]?.id || '');
          setLastUpdated(formatUpdatedClock());
        },
        onErr
      )
    );

    unsubs.push(
      subscribeQuery(
        COLLECTIONS.RAW_STOCK,
        [orderBy('itemCode', 'asc')],
        (rows) => {
          setRawStock(rows);
          setLastUpdated(formatUpdatedClock());
        },
        onErr
      )
    );

    if (canRoleAccess(role, ['production', 'stores', 'accounts'])) {
      unsubs.push(
        subscribeQuery(
          COLLECTIONS.MR,
          [orderBy('createdAt', 'desc')],
          (rows) => {
            setMrs(sortDocsByNumberDesc(rows, 'mrNumber'));
            setLastUpdated(formatUpdatedClock());
          },
          onErr
        )
      );
    }

    return () => unsubs.forEach((u) => u());
  }, [role]);

  const rawByItem = rawStock.reduce((acc, r) => {
    acc[r.itemCode] = (acc[r.itemCode] || 0) + Number(r.qty || 0);
    return acc;
  }, {});

  // Map each Work Order to its open MR (Section 1.1)
  const openMrByWo = {};
  for (const m of mrs) {
    if (m.status === 'Pending' || m.status === 'Partially Fulfilled') {
      if (m.woNumber) openMrByWo[m.woNumber] = m;
      if (m.woId) openMrByWo[m.woId] = m;
    }
  }

  const selectedBom = boms.find((b) => b.id === bomId);
  const previewReqs = calculateBomRequirements(selectedBom, plannedQty);

  async function handleCreateWo(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const woNumber = await createWorkOrder(
        { bom: selectedBom, plannedQty, dueDate, notes, allowedSerials: allowedSerialsText },
        profile
      );
      showToast(
        `Created Work Order ${woNumber} (${plannedQty} × ${selectedBom.finishedProductCode}).`,
        'success'
      );
      setShowForm(false);
      setPlannedQty('5');
      setDueDate('');
      setNotes('');
      setAllowedSerialsText('');
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function applyStatusUpdate(wo, nextStatus, overrideLines = null) {
    try {
      await updateWorkOrderStatus(
        wo,
        nextStatus,
        overrideLines ? 'Completed with pending MR override' : `Changed status to ${nextStatus}`,
        profile,
        overrideLines
      );
      showToast(
        overrideLines
          ? `${wo.woNumber} completed with override logged to auditLogs.`
          : `${wo.woNumber} updated to ${nextStatus}.`,
        'success'
      );
      if (selectedWo?.id === wo.id) {
        setSelectedWo({ ...selectedWo, status: nextStatus });
      }
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleChangeStatus(wo, nextStatus) {
    if (nextStatus === 'Completed' && wo.status !== 'Completed') {
      try {
        const pendingLines = await getPendingMrLinesForWo(wo.woNumber);
        if (pendingLines.length > 0) {
          setOverridePrompt({ wo, pendingLines });
          return;
        }
      } catch (err) {
        showToast(formatFirebaseError(err), 'error');
        return;
      }
    }
    await applyStatusUpdate(wo, nextStatus);
  }

  const filtered = workOrders.filter((w) => {
    if (statusFilter !== 'All' && w.status !== statusFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      (w.woNumber || '').toLowerCase().includes(q) ||
      (w.finishedProductCode || '').toLowerCase().includes(q) ||
      (w.finishedProductName || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Plan manufacturing runs with atomic Work Order numbers (<code>WO-0001</code>) and
            automatic BOM material calculation.
          </p>
        </div>
        <div className="toolbar-actions">
          {canManage && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowForm((v) => !v)}
            >
              <Icon name="plus" size={16} />
              <span>{showForm ? 'Close Form' : 'New Work Order'}</span>
            </button>
          )}
          <button type="button" className="btn btn-outline" onClick={loadAll} disabled={loading}>
            <Icon name="refresh" size={15} />
            <span>Refresh</span>
          </button>
          {lastUpdated && <span className="updated-stamp">Updated {lastUpdated}</span>}
        </div>
      </div>

      {!canManage && (
        <div className="info-callout">
          <Icon name="info" size={16} />
          <span>
            Read-only view for <strong>{role}</strong>. Only <strong>Production</strong> or{' '}
            <strong>Admin</strong> can create or update Work Orders.
          </span>
        </div>
      )}

      {error && (
        <div className="alert-banner alert-danger" role="alert">
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      )}

      {showForm && (
        <section className="panel">
          <div className="panel-header">
            <h2>Create Production / Work Order</h2>
            <p className="muted small">Calculates required components from BOM automatically</p>
          </div>
          <form onSubmit={handleCreateWo} className="stack-form">
            <div className="form-grid">
              <label className="field field-span-2">
                <span>Finished Product (Active BOM) *</span>
                <select required value={bomId} onChange={(e) => setBomId(e.target.value)}>
                  <option value="">Select product...</option>
                  {boms.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.finishedProductCode} — {b.finishedProductName} ({b.version || 'v1.0'})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Production Qty *</span>
                <input
                  type="number"
                  min="1"
                  step="1"
                  required
                  value={plannedQty}
                  onChange={(e) => setPlannedQty(e.target.value)}
                />
              </label>
              <label className="field">
                <span>Target Due Date</span>
                <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              </label>
              <label className="field field-span-2">
                <span>Production Notes</span>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g., Assembly Line 1 — Batch Q4"
                />
              </label>
              <label className="field field-span-full">
                <span>
                  Allowed FG Serials List {requireWoSerialList ? '(REQUIRED by Serial Rules)' : '(Optional)'}
                </span>
                <input
                  type="text"
                  value={allowedSerialsText}
                  onChange={(e) => setAllowedSerialsText(e.target.value)}
                  placeholder="Comma-separated serials, e.g., FG-DFI-BP-0101, FG-DFI-BP-0102"
                />
              </label>
            </div>

            {previewReqs.length > 0 && (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>SKU</th>
                      <th>Component</th>
                      <th className="num">Required Qty</th>
                      <th className="num">Live Raw Stock</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewReqs.map((r) => {
                      const avail = rawByItem[r.itemCode] || 0;
                      const ok = avail >= r.requiredQty;
                      return (
                        <tr key={r.itemCode}>
                          <td><code className="code-pill">{r.itemCode}</code></td>
                          <td>{r.description}</td>
                          <td className="num"><strong>{r.requiredQty}</strong> {r.uom}</td>
                          <td className="num">{avail} {r.uom}</td>
                          <td>
                            <span className={`badge ${ok ? 'badge-emerald' : 'badge-rose'}`}>
                              {ok ? 'In Stock' : `Short by ${r.requiredQty - avail}`}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="form-actions">
              <button type="button" className="btn btn-outline" onClick={() => setShowForm(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving || !bomId}>
                {saving ? 'Creating WO...' : 'Create Work Order (WO)'}
              </button>
            </div>
          </form>
        </section>
      )}

      {selectedWo && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>
                <code className="code-pill">{selectedWo.woNumber}</code> —{' '}
                {selectedWo.finishedProductName}
                <span className={`badge ${statusBadge(selectedWo.status)}`}>{selectedWo.status}</span>
              </h2>
              <p className="muted small">
                Planned Qty: <strong>{selectedWo.plannedQty}</strong> · Completed:{' '}
                <strong>{selectedWo.completedQty || 0}</strong> · Created:{' '}
                <strong>{formatShortTime(selectedWo.createdAt)}</strong>
              </p>
            </div>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => setSelectedWo(null)}
            >
              Close
            </button>
          </div>
          {Array.isArray(selectedWo.requiredMaterials) && selectedWo.requiredMaterials.length > 0 ? (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>Component</th>
                    <th className="num">Qty / Unit</th>
                    <th className="num">Total Required</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedWo.requiredMaterials.map((m) => (
                    <tr key={m.itemCode}>
                      <td><code className="code-pill">{m.itemCode}</code></td>
                      <td>{m.description}</td>
                      <td className="num">{m.qtyPerUnit} {m.uom}</td>
                      <td className="num"><strong>{m.requiredQty}</strong> {m.uom}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="muted small">No BOM snapshot stored on this work order.</p>
          )}
        </section>
      )}

      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>
              Work Orders <span className="badge badge-slate">{filtered.length}</span>
            </h2>
          </div>
          <div className="toolbar-actions">
            <select
              className="search-input"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="All">All Statuses</option>
              {WO_STATUSES.map((st) => (
                <option key={st} value={st}>{st}</option>
              ))}
            </select>
            <input
              type="search"
              className="search-input"
              placeholder="Search WO or product..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>WO Number</th>
                <th>Product</th>
                <th className="num">Planned Qty</th>
                <th className="num">Completed</th>
                <th>Open MR</th>
                <th>Raw Status</th>
                <th>Status</th>
                <th>Change Status</th>
                <th className="num">Details</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="9" className="table-empty">Loading work orders...</td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan="9" className="table-empty">No work orders found.</td>
                </tr>
              ) : (
                filtered.map((wo) => {
                  const openMr = openMrByWo[wo.woNumber] || openMrByWo[wo.id];
                  return (
                    <tr key={wo.id}>
                      <td>
                        <code className="code-pill">{wo.woNumber}</code>
                        <div className="muted small">{formatShortTime(wo.createdAt)}</div>
                      </td>
                      <td>
                        <div className="font-semibold">{wo.finishedProductName}</div>
                        <div className="muted small">{wo.finishedProductCode}</div>
                      </td>
                      <td className="num">{wo.plannedQty}</td>
                      <td className="num">{wo.completedQty || 0}</td>
                      <td>
                        {openMr ? (
                          <code className="code-pill">{openMr.mrNumber || openMr.id}</code>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td><span className="badge badge-blue">{wo.rawStatus || 'Not Requested'}</span></td>
                      <td><span className={`badge ${statusBadge(wo.status)}`}>{wo.status}</span></td>
                      <td>
                        {canManage ? (
                          <select
                            className="search-input"
                            style={{ minWidth: 130 }}
                            value={wo.status}
                            onChange={(e) => handleChangeStatus(wo, e.target.value)}
                          >
                            {WO_STATUSES.map((st) => (
                              <option key={st} value={st}>{st}</option>
                            ))}
                          </select>
                        ) : (
                          <span className="muted small">View only</span>
                        )}
                      </td>
                      <td className="num nowrap">
                        <div className="row-actions">
                          {canManage && (
                            <button
                              type="button"
                              className="btn btn-outline btn-xs"
                              title="Recount completed qty from FG stock & reopen if short"
                              onClick={async () => {
                                try {
                                  const res = await recountWorkOrderFromFgStock(wo.id, profile);
                                  showToast(`Recounted ${res.woNumber}: ${res.completedQty}/${wo.plannedQty} (${res.status})`, 'success');
                                } catch (err) {
                                  showToast(formatFirebaseError(err), 'error');
                                }
                              }}
                            >
                              Recount
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-outline btn-xs"
                            onClick={() => setSelectedWo(wo)}
                          >
                            <Icon name="eye" size={13} /> BOM
                          </button>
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

      <ConfirmDialog
        open={Boolean(overridePrompt)}
        title={`Unissued Material on ${overridePrompt?.wo?.woNumber || ''}`}
        message={
          overridePrompt
            ? `This work order still has unissued material request lines: ${overridePrompt.pendingLines
                .map((l) => `${l.mrNumber} · ${l.itemCode}: ${l.pendingQty} ${l.uom} pending`)
                .join(' | ')}. Completing now will log an override in auditLogs.`
            : ''
        }
        confirmLabel="Complete anyway"
        onConfirm={async () => {
          const target = overridePrompt;
          setOverridePrompt(null);
          if (target) {
            await applyStatusUpdate(target.wo, 'Completed', target.pendingLines);
          }
        }}
        onCancel={() => setOverridePrompt(null)}
      />
    </div>
  );
}
