import { useCallback, useEffect, useState } from 'react';
import { orderBy } from 'firebase/firestore';
import { COLLECTIONS } from '../../../firebase/collections';
import { subscribeQuery } from '../../../firebase/realtime';
import { calculateBomRequirements, listBoms } from '../../../backend/services/bomService';
import { listRawStock } from '../../../backend/services/inventoryService';
import { listWorkOrders } from '../../../backend/services/productionService';
import {
  cancelMaterialRequest,
  createMaterialRequest,
  listAllMrItems,
  listMaterialRequests,
} from '../../../backend/services/mrService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { sortDocsByNumberDesc } from '../../../backend/services/counterService';
import { hasModeAccess } from '../../../backend/services/accessControlService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatUpdatedClock, formatWorkOrderLabel } from '../utils/formatters';
import ConfirmDialog from '../components/ConfirmDialog';
import Icon from '../components/Icon';

function statusBadge(status) {
  if (status === 'Fulfilled') return 'badge-emerald';
  if (status === 'Partially Fulfilled') return 'badge-blue';
  if (status === 'Cancelled') return 'badge-rose';
  return 'badge-amber';
}

export default function MrPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const canCreate = role !== 'accounts' && hasModeAccess(profile, ['Material Request', 'Admin']);

  const [mrs, setMrs] = useState([]);
  const [mrItems, setMrItems] = useState([]);
  const [workOrders, setWorkOrders] = useState([]);
  const [boms, setBoms] = useState([]);
  const [rawStock, setRawStock] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState('');
  const [error, setError] = useState('');

  const [selectedMr, setSelectedMr] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [woId, setWoId] = useState('');
  const [showWosWithOpenMr, setShowWosWithOpenMr] = useState(false);
  const [lines, setLines] = useState([]);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const [openMrConflict, setOpenMrConflict] = useState(null);
  const [mismatchConfirmOpen, setMismatchConfirmOpen] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [mrRows, itemRows, woRows, bomRows, stockRows] = await Promise.all([
        listMaterialRequests(),
        listAllMrItems(),
        listWorkOrders(),
        listBoms(),
        listRawStock(),
      ]);
      setMrs(mrRows);
      setMrItems(itemRows);
      setWorkOrders(woRows.filter((w) => w.status === 'WIP' || w.status === 'Hold'));
      setBoms(bomRows);
      setRawStock(stockRows);
      setLastUpdated(formatUpdatedClock());
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsubs = [];
    const onErr = (err) => {
      setError(formatFirebaseError(err));
      setLoading(false);
    };

    unsubs.push(
      subscribeQuery(
        COLLECTIONS.MR,
        [orderBy('createdAt', 'desc')],
        (rows) => {
          setMrs(sortDocsByNumberDesc(rows, 'mrNumber'));
          setLoading(false);
          setError('');
          setLastUpdated(formatUpdatedClock());
        },
        onErr
      )
    );

    unsubs.push(
      subscribeQuery(
        COLLECTIONS.MR_ITEMS,
        [],
        (rows) => {
          setMrItems(rows);
          setLastUpdated(formatUpdatedClock());
        },
        onErr
      )
    );

    unsubs.push(
      subscribeQuery(
        COLLECTIONS.PRODUCTION_ORDERS,
        [orderBy('createdAt', 'desc')],
        (rows) => {
          setWorkOrders(
            sortDocsByNumberDesc(
              rows.filter((w) => w.status === 'WIP' || w.status === 'Hold'),
              'woNumber'
            )
          );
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
          setBoms(rows);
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

    return () => unsubs.forEach((u) => u());
  }, []);

  const rawByItem = rawStock.reduce((acc, r) => {
    acc[r.itemCode] = (acc[r.itemCode] || 0) + Number(r.qty || 0);
    return acc;
  }, {});

  const openMrByWo = {};
  for (const m of mrs) {
    if (m.status === 'Pending' || m.status === 'Partially Fulfilled') {
      if (m.woNumber) openMrByWo[m.woNumber] = m;
      if (m.woId) openMrByWo[m.woId] = m;
    }
  }

  const selectedWo = workOrders.find((w) => w.id === woId);
  const selectedOpenMr = selectedWo
    ? openMrByWo[selectedWo.woNumber] || openMrByWo[selectedWo.id] || null
    : null;

  function handleSelectWo(nextWoId) {
    setWoId(nextWoId);
    setOpenMrConflict(null);
    const wo = workOrders.find((w) => w.id === nextWoId);
    if (!wo) {
      setLines([]);
      return;
    }
    let reqs = Array.isArray(wo.requiredMaterials) ? wo.requiredMaterials : [];
    if (reqs.length === 0) {
      const bom = boms.find((b) => b.finishedProductCode === wo.finishedProductCode);
      reqs = calculateBomRequirements(bom, wo.plannedQty);
    }
    setLines(
      reqs.map((r) => ({
        itemCode: r.itemCode,
        description: r.description,
        uom: r.uom,
        expectedQty: Number(r.requiredQty || 0),
        requestedQty: String(r.requiredQty),
      }))
    );
  }

  function hasLineQtyMismatch() {
    if (!selectedWo) return false;
    const bom = boms.find((b) => b.finishedProductCode === selectedWo.finishedProductCode);
    const expectedList = bom
      ? calculateBomRequirements(bom, selectedWo.plannedQty)
      : selectedWo.requiredMaterials || [];
    if (expectedList.length === 0) return false;

    const expectedMap = new Map(expectedList.map((e) => [e.itemCode, Number(e.requiredQty || 0)]));
    return lines.some((l) => {
      const exp = expectedMap.get(l.itemCode);
      return exp !== undefined && Number(l.requestedQty || 0) !== exp;
    });
  }

  async function executeCreate({ replaceOpenMr = false } = {}) {
    if (!selectedWo) return;
    setSaving(true);
    try {
      const mrNumber = await createMaterialRequest(
        { workOrder: selectedWo, lines, notes, replaceOpenMr },
        profile
      );
      showToast(`Raised Material Request ${mrNumber} against ${selectedWo.woNumber}.`, 'success');
      setShowForm(false);
      setWoId('');
      setLines([]);
      setNotes('');
      setOpenMrConflict(null);
    } catch (err) {
      if (err?.code === 'OPEN_MR_EXISTS' && err.openMr) {
        setOpenMrConflict(err.openMr);
        showToast(err.message, 'error');
      } else {
        showToast(formatFirebaseError(err), 'error');
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (!selectedWo) return;

    if (selectedOpenMr) {
      setOpenMrConflict(selectedOpenMr);
      showToast(
        `${selectedWo.woNumber} already has ${selectedOpenMr.mrNumber} (${selectedOpenMr.status}). Issue against that MR, or cancel it first.`,
        'error'
      );
      return;
    }

    if (hasLineQtyMismatch()) {
      setMismatchConfirmOpen(true);
      return;
    }

    await executeCreate({ replaceOpenMr: false });
  }

  async function handleCancelOnly(mr) {
    try {
      await cancelMaterialRequest(mr, 'Cancelled from Material Request screen', profile);
      showToast(`Cancelled ${mr.mrNumber}.`, 'success');
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  const activeMrItems = selectedMr
    ? mrItems.filter((l) => l.mrNumber === selectedMr.mrNumber)
    : [];

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Production raises Material Requests (<code>MR-0001</code>) against open Work Orders
            (one open MR per work order).
          </p>
        </div>
        <div className="toolbar-actions">
          {canCreate && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowForm((v) => !v)}
            >
              <Icon name="plus" size={16} />
              <span>{showForm ? 'Close Form' : 'Raise Material Request'}</span>
            </button>
          )}
          <button type="button" className="btn btn-outline" onClick={loadAll} disabled={loading}>
            <Icon name="refresh" size={15} />
            <span>Refresh</span>
          </button>
          {lastUpdated && <span className="updated-stamp">Updated {lastUpdated}</span>}
        </div>
      </div>

      {!canCreate && (
        <div className="info-callout">
          <Icon name="info" size={16} />
          <span>
            Read-only view for <strong>{role}</strong>. Only <strong>Production</strong> or{' '}
            <strong>Admin</strong> can raise new Material Requests.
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
            <div>
              <h2>Raise Material Request (MR)</h2>
              <p className="muted small">
                Creates header in <code>mr</code> and separate lines in <code>mrItems</code>
              </p>
            </div>
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={showWosWithOpenMr}
                onChange={(e) => setShowWosWithOpenMr(e.target.checked)}
              />
              <span className="small">Show work orders with open MRs</span>
            </label>
          </div>

          <form onSubmit={handleSubmit} className="stack-form">
            <div className="form-grid">
              <label className="field field-span-2">
                <span>Active Work Order (WIP / Hold) *</span>
                <select required value={woId} onChange={(e) => handleSelectWo(e.target.value)}>
                  <option value="">Select work order...</option>
                  {workOrders.map((w) => {
                    const existingOpen = openMrByWo[w.woNumber] || openMrByWo[w.id];
                    const baseLabel = formatWorkOrderLabel(w);
                    const fullLabel = existingOpen
                      ? `${baseLabel} · ${existingOpen.mrNumber} open`
                      : baseLabel;
                    return (
                      <option
                        key={w.id}
                        value={w.id}
                        disabled={Boolean(existingOpen) && !showWosWithOpenMr}
                      >
                        {fullLabel}
                      </option>
                    );
                  })}
                </select>
              </label>
              <label className="field">
                <span>Notes (Optional)</span>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g., Needed for morning shift"
                />
              </label>
            </div>

            {(selectedOpenMr || openMrConflict) && (
              <div className="alert-banner alert-danger" role="alert">
                <Icon name="alert" size={18} />
                <div style={{ flex: 1 }}>
                  <div>
                    <strong>
                      {selectedWo?.woNumber} already has{' '}
                      {(openMrConflict || selectedOpenMr).mrNumber} (
                      {(openMrConflict || selectedOpenMr).status}).
                    </strong>{' '}
                    Issue against that MR, or cancel it first.
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className="btn btn-outline btn-xs"
                      disabled={saving}
                      onClick={() => executeCreate({ replaceOpenMr: true })}
                    >
                      Cancel {(openMrConflict || selectedOpenMr).mrNumber} and raise a new one
                    </button>
                  </div>
                </div>
              </div>
            )}

            {lines.length > 0 && (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>SKU</th>
                      <th>Description</th>
                      <th className="num">Available Raw Stock</th>
                      <th className="num">BOM Qty</th>
                      <th className="num">Request Qty *</th>
                      <th>Stock Check</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((l) => {
                      const avail = rawByItem[l.itemCode] || 0;
                      const req = Number(l.requestedQty || 0);
                      return (
                        <tr key={l.itemCode}>
                          <td><code className="code-pill">{l.itemCode}</code></td>
                          <td>{l.description}</td>
                          <td className="num">{avail} {l.uom}</td>
                          <td className="num muted">{l.expectedQty ?? '—'} {l.uom}</td>
                          <td className="num">
                            <input
                              type="number"
                              min="0"
                              step="1"
                              className="qty-input"
                              value={l.requestedQty}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((row) =>
                                    row.itemCode === l.itemCode
                                      ? { ...row, requestedQty: e.target.value }
                                      : row
                                  )
                                )
                              }
                            />
                          </td>
                          <td>
                            <span
                              className={`badge ${avail >= req ? 'badge-emerald' : 'badge-rose'}`}
                            >
                              {avail >= req ? 'Available' : 'Shortage'}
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
              <button type="submit" className="btn btn-primary" disabled={saving || !woId}>
                {saving
                  ? 'Submitting MR...'
                  : selectedWo
                  ? `Raise MR for ${selectedWo.woNumber}`
                  : 'Raise Material Request'}
              </button>
            </div>
          </form>
        </section>
      )}

      {selectedMr && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>
                <code className="code-pill">{selectedMr.mrNumber}</code> — WO:{' '}
                {selectedMr.woNumber}
                <span className={`badge ${statusBadge(selectedMr.status)}`}>
                  {selectedMr.status}
                </span>
              </h2>
              <p className="muted small">
                Requested: <strong>{selectedMr.totalRequestedQty || 0}</strong> · Issued:{' '}
                <strong>{selectedMr.totalIssuedQty || 0}</strong>
              </p>
            </div>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => setSelectedMr(null)}
            >
              Close
            </button>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Description</th>
                  <th className="num">Requested</th>
                  <th className="num">Issued</th>
                  <th className="num">Pending</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {activeMrItems.length === 0 ? (
                  <tr>
                    <td colSpan="6" className="table-empty">
                      No line items stored in <code>mrItems</code> for this MR.
                    </td>
                  </tr>
                ) : (
                  activeMrItems.map((l) => {
                    const pending = Math.max(0, Number(l.requestedQty || 0) - Number(l.issuedQty || 0));
                    return (
                      <tr key={l.id}>
                        <td><code className="code-pill">{l.itemCode}</code></td>
                        <td>{l.description}</td>
                        <td className="num">{l.requestedQty} {l.uom}</td>
                        <td className="num">{l.issuedQty || 0} {l.uom}</td>
                        <td className="num"><strong>{pending}</strong> {l.uom}</td>
                        <td><span className={`badge ${statusBadge(l.status)}`}>{l.status}</span></td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-header">
          <h2>Material Requests ({mrs.length})</h2>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>MR Number</th>
                <th>Work Order</th>
                <th>Product</th>
                <th className="num">Requested</th>
                <th className="num">Issued</th>
                <th>Status</th>
                <th className="num">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="7" className="table-empty">Loading material requests...</td>
                </tr>
              ) : mrs.length === 0 ? (
                <tr>
                  <td colSpan="7" className="table-empty">No material requests raised yet.</td>
                </tr>
              ) : (
                mrs.map((mr) => (
                  <tr key={mr.id}>
                    <td><code className="code-pill">{mr.mrNumber}</code></td>
                    <td><code className="code-pill">{mr.woNumber}</code></td>
                    <td>{mr.finishedProductName || mr.department}</td>
                    <td className="num">{mr.totalRequestedQty ?? '—'}</td>
                    <td className="num">{mr.totalIssuedQty ?? 0}</td>
                    <td><span className={`badge ${statusBadge(mr.status)}`}>{mr.status}</span></td>
                    <td className="num nowrap">
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-outline btn-xs"
                          onClick={() => setSelectedMr(mr)}
                        >
                          <Icon name="eye" size={13} /> Lines
                        </button>
                        {canCreate && (mr.status === 'Pending' || mr.status === 'Partially Fulfilled') && (
                          <button
                            type="button"
                            className="btn btn-outline btn-xs"
                            onClick={() => handleCancelOnly(mr)}
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <ConfirmDialog
        open={mismatchConfirmOpen}
        title={`Confirm MR Quantities for ${selectedWo?.woNumber || ''}`}
        message="One or more requested quantities differ from the work order's BOM calculation. Do you want to raise this Material Request with the custom quantities?"
        confirmLabel={`Raise MR for ${selectedWo?.woNumber || ''}`}
        onConfirm={() => {
          setMismatchConfirmOpen(false);
          executeCreate({ replaceOpenMr: false });
        }}
        onCancel={() => setMismatchConfirmOpen(false)}
      />
    </div>
  );
}
