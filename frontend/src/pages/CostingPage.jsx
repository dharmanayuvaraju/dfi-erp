import { useCallback, useEffect, useState } from 'react';
import { listGrns } from '../../../backend/services/grnService';
import { listPurchaseOrders } from '../../../backend/services/poService';
import { listRawStock } from '../../../backend/services/inventoryService';
import { getCostingConfig, saveCostingConfig } from '../../../backend/services/configService';
import {
  applyOpeningStockCosts,
  applyPoLandingCost,
  computeGrnCostSummary,
  countImpactedLotsForGrn,
  listOpeningCostRows,
  updateGrnUnitCost,
} from '../../../backend/services/costingService';
import { canUserCost } from '../../../backend/services/accessControlService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatInr } from '../utils/formatters';
import ConfirmDialog from '../components/ConfirmDialog';
import Icon from '../components/Icon';

export default function CostingPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const isAdmin = role === 'admin';
  const hasCostPerm = canUserCost(profile);

  const [tab, setTab] = useState('grn');
  const [gstMode, setGstMode] = useState('recoverable');
  const [grns, setGrns] = useState([]);
  const [pos, setPos] = useState([]);
  const [rawStock, setRawStock] = useState([]);
  const [obRows, setObRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Tab 1: GRN Cost Update
  const [selectedGrnId, setSelectedGrnId] = useState('');
  const [newUnitCost, setNewUnitCost] = useState('');
  const [costReason, setCostReason] = useState('');
  const [confirmGrnCost, setConfirmGrnCost] = useState(false);

  // Tab 2: Cost this PO
  const [selectedPoId, setSelectedPoId] = useState('');
  const [poMatTotal, setPoMatTotal] = useState('');
  const [poMatGst, setPoMatGst] = useState('0');
  const [poCharges, setPoCharges] = useState('0');
  const [poChargeGst, setPoChargeGst] = useState('0');
  const [poFreight, setPoFreight] = useState('0');
  const [poReason, setPoReason] = useState('PO landing cost spread');

  // Tab 3: OB Sheet
  const [obEdits, setObEdits] = useState({});
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [cfg, gRows, pRows, stRows, obList] = await Promise.all([
        getCostingConfig(),
        listGrns(),
        listPurchaseOrders(),
        listRawStock(),
        listOpeningCostRows(),
      ]);
      setGstMode(cfg.gstMode || 'recoverable');
      setGrns(gRows);
      setPos(pRows);
      setRawStock(stRows);
      setObRows(obList);
      const initOb = {};
      obList.forEach((r) => {
        initOb[r.grnId] = String(r.unitCost ?? 0);
      });
      setObEdits(initOb);
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      getCostingConfig(),
      listGrns(),
      listPurchaseOrders(),
      listRawStock(),
      listOpeningCostRows(),
    ])
      .then(([cfg, gRows, pRows, stRows, obList]) => {
        if (!active) return;
        setGstMode(cfg.gstMode || 'recoverable');
        setGrns(gRows);
        setPos(pRows);
        setRawStock(stRows);
        setObRows(obList);
        const initOb = {};
        obList.forEach((r) => {
          initOb[r.grnId] = String(r.unitCost ?? 0);
        });
        setObEdits(initOb);
      })
      .catch((err) => {
        if (active) setError(formatFirebaseError(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const selectedGrn = grns.find((g) => g.id === selectedGrnId) || null;
  const impactedLots = selectedGrn
    ? countImpactedLotsForGrn(selectedGrn.id, rawStock)
    : [];

  const poGrns = selectedPoId
    ? grns.filter((g) => g.poId === selectedPoId || g.poNumber === selectedPoId)
    : [];
  const poTotalGrnUnits = poGrns.reduce((s, g) => s + Number(g.totalReceivedQty || 0), 0);
  const poPreview = computeGrnCostSummary({
    material: Number(poMatTotal || 0),
    charges: Number(poCharges || 0),
    gst: Number(poMatGst || 0) + Number(poChargeGst || 0),
    freight: Number(poFreight || 0),
    totalUnits: poTotalGrnUnits,
    gstMode,
  });

  async function handleToggleGstMode(nextMode) {
    if (!isAdmin) {
      showToast('Only Admin can change global gstMode in config/costing.', 'error');
      return;
    }
    try {
      await saveCostingConfig({ gstMode: nextMode }, profile);
      setGstMode(nextMode);
      showToast(`Global gstMode switched to "${nextMode}".`, 'success');
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleGrnCostSave() {
    setSaving(true);
    try {
      const res = await updateGrnUnitCost(
        {
          grnId: selectedGrnId,
          newUnitCost: Number(newUnitCost),
          reason: costReason,
        },
        profile
      );
      showToast(
        `Updated ${res.grnId} unit cost to ${formatInr(res.newUnitCost)} (${res.impactedLotsCount} lot(s) re-valued on read).`,
        'success'
      );
      setCostReason('');
      setConfirmGrnCost(false);
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handlePoCostSubmit(e) {
    e.preventDefault();
    if (!selectedPoId) return;
    setSaving(true);
    try {
      const res = await applyPoLandingCost(
        {
          poId: selectedPoId,
          materialTotal: Number(poMatTotal),
          materialGst: Number(poMatGst || 0),
          charges: Number(poCharges || 0),
          chargeGst: Number(poChargeGst || 0),
          freight: Number(poFreight || 0),
          reason: poReason,
        },
        profile
      );
      showToast(
        `Applied landing cost across ${res.grnCount} GRN(s) on ${res.poId}: unit cost ${formatInr(res.unitCost)}.`,
        'success'
      );
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveOpeningCosts() {
    setSaving(true);
    try {
      const edits = obRows.map((r) => ({
        grnId: r.grnId,
        itemCode: r.itemCode,
        unitCost: Number(obEdits[r.grnId] ?? r.unitCost ?? 0),
      }));
      const res = await applyOpeningStockCosts(edits, profile);
      showToast(
        `Updated opening unit cost across ${res.updatedCount} OB pseudo-GRN(s) with zero stock/ledger changes.`,
        'success'
      );
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page-stack">
      <div className="page-header">
        <div>
          <h2>Cost Update, PO Landing Cost &amp; Opening Cost Sheet</h2>
          <p className="muted">
            Cost lives on the GRN, never on the PO or stored on lots. Cost actions never alter stock quantities.
          </p>
        </div>
        <div className="toolbar-actions" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className={`badge ${gstMode === 'landed' ? 'badge-amber' : 'badge-indigo'}`}>
            gstMode: {gstMode} {gstMode === 'recoverable' ? '(GST excluded)' : '(GST included)'}
          </span>
          {isAdmin && (
            <select
              value={gstMode}
              onChange={(e) => handleToggleGstMode(e.target.value)}
              aria-label="Global GST Mode"
            >
              <option value="recoverable">recoverable (default)</option>
              <option value="landed">landed (GST added to cost)</option>
            </select>
          )}
        </div>
      </div>

      {!hasCostPerm && (
        <div className="alert alert-danger">
          Your profile has <strong>canCost = OFF</strong>. Viewing and editing cost values is restricted.
        </div>
      )}

      {error && <div className="alert alert-danger">{error}</div>}

      <div className="tab-strip">
        <button
          type="button"
          className={`tab-btn ${tab === 'grn' ? 'active' : ''}`}
          onClick={() => setTab('grn')}
        >
          Cost Update (GRN)
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'po' ? 'active' : ''}`}
          onClick={() => setTab('po')}
        >
          Cost this PO
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'ob' ? 'active' : ''}`}
          onClick={() => setTab('ob')}
        >
          Opening Stock Cost ({obRows.length})
        </button>
      </div>

      {tab === 'grn' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h3>Update GRN Unit Cost</h3>
              <p className="muted">
                Admin only · mandatory reason · writes <code>costHistory</code> and re-values lots on read.
              </p>
            </div>
            {!isAdmin && <span className="badge badge-rose">Admin Role Required to Save</span>}
          </div>

          <div className="form-grid-3" style={{ marginTop: 12 }}>
            <div className="form-group">
              <label>Select GRN</label>
              <select
                value={selectedGrnId}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedGrnId(id);
                  const found = grns.find((g) => g.id === id);
                  setNewUnitCost(found ? String(found.unitCost ?? 0) : '');
                }}
              >
                <option value="">-- Choose GRN --</option>
                {grns.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.grnNumber || g.id} · {g.supplierName}
                    {hasCostPerm ? ` · current ${formatInr(g.unitCost)}/unit` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label>New Unit Cost (₹ per Base Unit)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={newUnitCost}
                onChange={(e) => setNewUnitCost(e.target.value)}
                disabled={!isAdmin || !selectedGrn}
                placeholder="e.g. 152"
              />
            </div>
            <div className="form-group">
              <label>Mandatory Reason</label>
              <input
                type="text"
                value={costReason}
                onChange={(e) => setCostReason(e.target.value)}
                disabled={!isAdmin || !selectedGrn}
                placeholder="Freight revision / supplier credit note..."
              />
            </div>
          </div>

          {selectedGrn && (
            <div className="info-callout" style={{ marginTop: 12 }}>
              <Icon name="info" size={16} />
              <span>
                Saving this unit cost will dynamically re-value{' '}
                <strong>{impactedLots.length} rawStock lot(s)</strong> (
                {impactedLots.map((l) => l.id).join(', ') || 'none in stock yet'}) on read without modifying quantities.
              </span>
            </div>
          )}

          <div className="form-actions" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!isAdmin || !hasCostPerm || !selectedGrn || !costReason.trim() || saving}
              onClick={() => setConfirmGrnCost(true)}
            >
              Update GRN Cost
            </button>
          </div>

          {hasCostPerm && selectedGrn?.costHistory?.length > 0 && (
            <div className="table-scroll" style={{ marginTop: 16 }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>By</th>
                    <th>Old Unit Cost</th>
                    <th>New Unit Cost</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedGrn.costHistory.map((h, idx) => (
                    <tr key={idx}>
                      <td>{h.at ? new Date(h.at).toLocaleString() : '—'}</td>
                      <td>{h.by}</td>
                      <td>{formatInr(h.oldValue)}</td>
                      <td>{formatInr(h.newValue)}</td>
                      <td>{h.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {tab === 'po' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h3>Cost this PO Across All GRNs</h3>
              <p className="muted">
                PO stores ordered rates only. Enter material &amp; charge totals + GST to spread landed cost across all GRNs on the PO.
              </p>
            </div>
            <span className={`badge ${gstMode === 'landed' ? 'badge-amber' : 'badge-indigo'}`}>
              Active Mode: {gstMode}
            </span>
          </div>

          <form onSubmit={handlePoCostSubmit}>
            <div className="form-grid-3" style={{ marginTop: 12 }}>
              <div className="form-group">
                <label>Purchase Order</label>
                <select
                  value={selectedPoId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSelectedPoId(id);
                    const p = pos.find((x) => x.id === id);
                    setPoMatTotal(p ? String(p.totalAmount || 0) : '');
                  }}
                >
                  <option value="">-- Select PO --</option>
                  {pos.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.poNumber || p.id} · {p.supplierName} ({p.status})
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label>Material Total (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  value={poMatTotal}
                  onChange={(e) => setPoMatTotal(e.target.value)}
                  required
                />
              </div>
              <div className="form-group">
                <label>Material GST (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  value={poMatGst}
                  onChange={(e) => setPoMatGst(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>Additional Charges (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  value={poCharges}
                  onChange={(e) => setPoCharges(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>Charges GST (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  value={poChargeGst}
                  onChange={(e) => setPoChargeGst(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label>Freight (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  value={poFreight}
                  onChange={(e) => setPoFreight(e.target.value)}
                />
              </div>
            </div>

            <div className="form-group" style={{ marginTop: 10 }}>
              <label>Costing Allocation Reason</label>
              <input
                type="text"
                value={poReason}
                onChange={(e) => setPoReason(e.target.value)}
                required
              />
            </div>

            {hasCostPerm && selectedPoId && (
              <div className="info-callout" style={{ marginTop: 12 }}>
                <Icon name="info" size={16} />
                <span>
                  {poGrns.length} GRN(s) linked ({poTotalGrnUnits} units) · Effective total under{' '}
                  <code>{gstMode}</code>: <strong>{formatInr(poPreview.cost)}</strong> →{' '}
                  <strong>{formatInr(poPreview.unitCost)} / unit</strong>
                </span>
              </div>
            )}

            <div className="form-actions" style={{ marginTop: 12 }}>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={!hasCostPerm || !selectedPoId || poGrns.length === 0 || saving}
              >
                Spread Landing Cost Across {poGrns.length} GRN(s)
              </button>
            </div>
          </form>
        </section>
      )}

      {tab === 'ob' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h3>Opening Stock Cost Sheet (`OB-` Pseudo GRNs)</h3>
              <p className="muted">
                Edit unit costs per opening batch. Rewrites opening cost fields on OB records only — never alters stock or ledger.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!hasCostPerm || obRows.length === 0 || saving}
              onClick={handleSaveOpeningCosts}
            >
              Apply Opening Costs
            </button>
          </div>

          {loading ? (
            <p className="muted">Loading OB rows...</p>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>OB Ref</th>
                    <th>SKU</th>
                    <th>Batch</th>
                    <th>Opening Qty</th>
                    <th>Unit Cost (₹)</th>
                    <th>Computed Value</th>
                  </tr>
                </thead>
                <tbody>
                  {obRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="empty-cell">
                        No OB pseudo-GRNs found.
                      </td>
                    </tr>
                  ) : (
                    obRows.map((r) => {
                      const uc = Number(obEdits[r.grnId] ?? r.unitCost ?? 0);
                      return (
                        <tr key={`${r.grnId}-${r.itemCode}`}>
                          <td><code>{r.grnId}</code></td>
                          <td><strong>{r.itemCode}</strong></td>
                          <td>{r.batch}</td>
                          <td>{r.qty} {r.uom}</td>
                          <td style={{ width: 140 }}>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              disabled={!hasCostPerm}
                              value={hasCostPerm ? (obEdits[r.grnId] ?? '') : ''}
                              placeholder={hasCostPerm ? '' : 'canCost OFF'}
                              onChange={(e) =>
                                setObEdits((prev) => ({ ...prev, [r.grnId]: e.target.value }))
                              }
                            />
                          </td>
                          <td>{hasCostPerm ? formatInr(uc * r.qty) : '—'}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <ConfirmDialog
        open={confirmGrnCost}
        title={`Confirm Unit Cost Update on ${selectedGrnId}`}
        message={`This updates ${selectedGrnId} unitCost to ${formatInr(newUnitCost)} and dynamically re-values ${impactedLots.length} rawStock lot(s) on read. Zero stock quantities will change.`}
        confirmLabel="Update GRN Cost"
        onCancel={() => setConfirmGrnCost(false)}
        onConfirm={handleGrnCostSave}
      />
    </div>
  );
}
