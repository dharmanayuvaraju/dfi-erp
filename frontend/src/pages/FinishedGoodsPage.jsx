import { useCallback, useEffect, useState } from 'react';
import { limit, orderBy } from 'firebase/firestore';
import { COLLECTIONS } from '../../../firebase/collections';
import { subscribeQuery } from '../../../firebase/realtime';
import { listWorkOrders } from '../../../backend/services/productionService';
import { inwardFinishedGoods, listFgLog, listFgStock } from '../../../backend/services/fgService';
import { getSerialRulesConfig } from '../../../backend/services/configService';
import { listGrns } from '../../../backend/services/grnService';
import { listRawLog } from '../../../backend/services/inventoryService';
import { computeFgLotValue } from '../../../backend/services/costingService';
import { canUserCost } from '../../../backend/services/accessControlService';
import { sortDocsByNumberDesc } from '../../../backend/services/counterService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { canRoleAccess } from '../constants/roles';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import {
  formatInr,
  formatShortTime,
  formatUpdatedClock,
  formatWorkOrderLabel,
} from '../utils/formatters';
import Icon from '../components/Icon';

export default function FinishedGoodsPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const canInward = canRoleAccess(role, ['production', 'stores']);
  const canViewLog = canRoleAccess(role, ['production', 'stores', 'dispatch', 'accounts']);
  const canViewWo = canRoleAccess(role, ['production', 'stores', 'quality', 'dispatch', 'accounts']);
  const showCost = canUserCost(profile);

  const [tab, setTab] = useState('stock');
  const [fgStock, setFgStock] = useState([]);
  const [fgLog, setFgLog] = useState([]);
  const [workOrders, setWorkOrders] = useState([]);
  const [allWosMap, setAllWosMap] = useState(new Map());
  const [grnMap, setGrnMap] = useState(new Map());
  const [rawLogs, setRawLogs] = useState([]);
  const [serialRules, setSerialRules] = useState({ requireWoSerialList: false });
  const [manualSerials, setManualSerials] = useState('');
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState('');
  const [error, setError] = useState('');

  const [woId, setWoId] = useState('');
  const [qty, setQty] = useState('');
  const [lot, setLot] = useState('LOT-2026-02');
  const [bin, setBin] = useState('FG-01');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [stockRows, logRows, woRows, grnRows, rawLogRows, sRules] = await Promise.all([
        listFgStock(),
        canViewLog ? listFgLog(100) : Promise.resolve([]),
        canViewWo ? listWorkOrders() : Promise.resolve([]),
        listGrns(),
        listRawLog(250),
        getSerialRulesConfig(),
      ]);
      setFgStock(stockRows);
      setFgLog(logRows);
      setAllWosMap(new Map(woRows.map((w) => [w.woNumber || w.id, w])));
      setGrnMap(new Map(grnRows.map((g) => [g.id, g])));
      setRawLogs(rawLogRows);
      setSerialRules(sRules);
      setWorkOrders(
        woRows.filter(
          (w) =>
            w.status === 'Completed' &&
            Number(w.fgInwardedQty || w.completedQty || 0) < Number(w.plannedQty || 0)
        )
      );
      setLastUpdated(formatUpdatedClock());
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, [canViewLog, canViewWo]);

  useEffect(() => {
    const unsubs = [];
    const onErr = (err) => {
      setError(formatFirebaseError(err));
      setLoading(false);
    };

    unsubs.push(
      subscribeQuery(
        COLLECTIONS.FG_STOCK,
        [orderBy('itemCode', 'asc')],
        (rows) => {
          setFgStock(rows);
          setLoading(false);
          setError('');
          setLastUpdated(formatUpdatedClock());
        },
        onErr
      )
    );

    if (canViewLog) {
      unsubs.push(
        subscribeQuery(
          COLLECTIONS.FG_LOG,
          [orderBy('timestamp', 'desc'), limit(100)],
          (rows) => {
            setFgLog(rows);
            setLastUpdated(formatUpdatedClock());
          },
          onErr
        )
      );
    }

    if (canViewWo) {
      getSerialRulesConfig().then(setSerialRules).catch(() => {});
      listGrns().then((gs) => setGrnMap(new Map(gs.map((g) => [g.id, g])))).catch(() => {});
      listRawLog(250).then(setRawLogs).catch(() => {});
      unsubs.push(
        subscribeQuery(
          COLLECTIONS.PRODUCTION_ORDERS,
          [orderBy('createdAt', 'desc')],
          (rows) => {
            setAllWosMap(new Map(rows.map((w) => [w.woNumber || w.id, w])));
            setWorkOrders(
              sortDocsByNumberDesc(
                rows.filter(
                  (w) =>
                    w.status === 'Completed' &&
                    Number(w.fgInwardedQty || w.completedQty || 0) < Number(w.plannedQty || 0)
                ),
                'woNumber'
              )
            );
            setLastUpdated(formatUpdatedClock());
          },
          onErr
        )
      );
    }

    return () => unsubs.forEach((u) => u());
  }, [canViewLog, canViewWo]);

  const selectedWo = workOrders.find((w) => w.id === woId);
  const woRemaining = selectedWo
    ? Math.max(
        0,
        Number(selectedWo.plannedQty || 0) -
          Number(selectedWo.fgInwardedQty || selectedWo.completedQty || 0)
      )
    : 0;

  function handleSelectWo(nextWoId) {
    setWoId(nextWoId);
    const wo = workOrders.find((w) => w.id === nextWoId);
    if (wo) {
      const rem = Math.max(
        0,
        Number(wo.plannedQty || 0) - Number(wo.fgInwardedQty || wo.completedQty || 0)
      );
      setQty(String(rem));
    } else {
      setQty('');
    }
  }

  async function handleInward(e) {
    e.preventDefault();
    if (selectedWo && selectedWo.status !== 'Completed') {
      showToast('Work order must be Completed before FG inward.', 'error');
      return;
    }
    setSaving(true);
    try {
      const res = await inwardFinishedGoods(
        { woId, qty, lot, bin, notes, manualSerials },
        profile
      );
      showToast(
        `Inwarded ${res.numQty} × ${res.itemCode}. Serials: ${res.serialNumbers[0]}${
          res.serialNumbers.length > 1
            ? ` … ${res.serialNumbers[res.serialNumbers.length - 1]}`
            : ''
        }`,
        'success'
      );
      setWoId('');
      setQty('');
      setNotes('');
      setTab('stock');
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  const totalFg = fgStock.reduce((s, r) => s + Number(r.qty || 0), 0);

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Total Finished Goods Stock: <strong>{totalFg}</strong> unit(s). Completing production
            generates unique sequential serial numbers and appends immutable <code>fgLog</code>{' '}
            entries.
          </p>
        </div>
        <div className="toolbar-actions">
          <button type="button" className="btn btn-outline" onClick={loadAll} disabled={loading}>
            <Icon name="refresh" size={15} />
            <span>Refresh</span>
          </button>
          {lastUpdated && <span className="updated-stamp">Updated {lastUpdated}</span>}
        </div>
      </div>

      <div className="subtabs">
        <button
          type="button"
          className={`tab-btn ${tab === 'stock' ? 'active' : ''}`}
          onClick={() => setTab('stock')}
        >
          FG Inventory ({fgStock.length})
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'inward' ? 'active' : ''}`}
          onClick={() => setTab('inward')}
        >
          Production Completion / Inward ({workOrders.length})
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'ledger' ? 'active' : ''}`}
          onClick={() => setTab('ledger')}
        >
          FG Ledger — fgLog ({fgLog.length})
        </button>
      </div>

      {error && (
        <div className="alert-banner alert-danger" role="alert">
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      )}

      {tab === 'stock' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>
                Finished Goods Stock (<code>fgStock</code>)
              </h2>
              <p className="muted small">Tracked by product, lot, bin, and unique serial numbers</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Product</th>
                  <th>Lot</th>
                  <th>Bin</th>
                  <th className="num">Available Qty</th>
                  {showCost && <th className="num">Build Cost (₹)</th>}
                  {showCost && <th className="num">Lot Value (₹)</th>}
                  <th>Serial Numbers</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={showCost ? 8 : 6} className="table-empty">Loading finished goods...</td>
                  </tr>
                ) : fgStock.length === 0 ? (
                  <tr>
                    <td colSpan={showCost ? 8 : 6} className="table-empty">No finished goods in stock yet.</td>
                  </tr>
                ) : (
                  fgStock.map((row) => {
                    const val = computeFgLotValue(row, allWosMap, rawLogs, grnMap);
                    return (
                      <tr key={row.id}>
                        <td><code className="code-pill">{row.itemCode}</code></td>
                        <td className="font-semibold">{row.description}</td>
                        <td><code className="code-pill">{row.lot}</code></td>
                        <td><code className="code-pill">{row.bin}</code></td>
                        <td className="num">
                          <strong>{row.qty}</strong> <span className="muted small">{row.uom || 'SET'}</span>
                        </td>
                        {showCost && <td className="num">{formatInr(val.unitCost)}</td>}
                        {showCost && <td className="num">{formatInr(val.totalValue)}</td>}
                        <td>
                        {Array.isArray(row.serialNumbers) && row.serialNumbers.length > 0 ? (
                          <div className="chip-list">
                            {row.serialNumbers.slice(0, 6).map((sn) => (
                              <span key={sn} className="badge badge-indigo">{sn}</span>
                            ))}
                            {row.serialNumbers.length > 6 && (
                              <span className="badge badge-slate">
                                +{row.serialNumbers.length - 6} more
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="muted small">No serials tracked</span>
                        )}
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === 'inward' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Inward Completed Production into Finished Goods</h2>
              <p className="muted small">
                Only <strong>Completed</strong> work orders with remaining quantity can be inwarded
                into <code>fgStock</code>.
              </p>
            </div>
          </div>

          {!canInward ? (
            <div className="info-callout">
              <Icon name="info" size={16} />
              <span>
                Only <strong>Production</strong>, <strong>Stores</strong>, or <strong>Admin</strong>{' '}
                can record finished goods inward.
              </span>
            </div>
          ) : workOrders.length === 0 ? (
            <div className="alert-banner alert-info">
              <Icon name="info" size={18} />
              <span>
                No <strong>Completed</strong> work orders have remaining quantity for FG inward.
                Mark a work order as <strong>Completed</strong> in Production first.
              </span>
            </div>
          ) : (
            <form onSubmit={handleInward} className="form-grid">
              <label className="field field-span-2">
                <span>Completed Work Order *</span>
                <select required value={woId} onChange={(e) => handleSelectWo(e.target.value)}>
                  <option value="">Select completed work order...</option>
                  {workOrders.map((w) => {
                    const rem = Math.max(
                      0,
                      Number(w.plannedQty || 0) - Number(w.fgInwardedQty || w.completedQty || 0)
                    );
                    return (
                      <option key={w.id} value={w.id}>
                        {formatWorkOrderLabel(w)} · {rem} remaining
                      </option>
                    );
                  })}
                </select>
              </label>
              <label className="field">
                <span>Completed Qty {selectedWo ? `(Max ${woRemaining})` : ''} *</span>
                <input
                  type="number"
                  min="1"
                  max={woRemaining || undefined}
                  step="1"
                  required
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                />
              </label>
              <label className="field">
                <span>FG Lot Number *</span>
                <input
                  type="text"
                  required
                  value={lot}
                  onChange={(e) => setLot(e.target.value.toUpperCase())}
                />
              </label>
              <label className="field">
                <span>FG Storage Bin *</span>
                <input
                  type="text"
                  required
                  value={bin}
                  onChange={(e) => setBin(e.target.value.toUpperCase())}
                />
              </label>
              <label className="field">
                <span>Notes</span>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Final QA passed"
                />
              </label>
              <label className="field field-span-full">
                <span>
                  Manual / Scanned Serials{' '}
                  {serialRules.requireWoSerialList
                    ? '(WO Serial List Required — auto-picks from WO list if blank)'
                    : '(Optional — leave blank to auto-generate unique FG serials)'}
                </span>
                <input
                  type="text"
                  value={manualSerials}
                  onChange={(e) => setManualSerials(e.target.value)}
                  placeholder="Comma-separated serials (uniqueness forever checked against fgLog)"
                />
              </label>
              <div className="form-actions field-span-full">
                <button type="submit" className="btn btn-primary" disabled={saving || !woId}>
                  {saving ? 'Generating Serials & Inwarding...' : 'Complete & Inward FG (+Stock)'}
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {tab === 'ledger' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>
                Finished Goods Ledger (<code>fgLog</code>)
              </h2>
              <p className="muted small">Inward &amp; dispatch history</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Type</th>
                  <th>SKU</th>
                  <th>Lot / Bin</th>
                  <th className="num">Change</th>
                  <th className="num">Balance After</th>
                  <th>Ref Doc</th>
                  <th>Serials / Details</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan="8" className="table-empty">Loading FG ledger...</td>
                  </tr>
                ) : fgLog.length === 0 ? (
                  <tr>
                    <td colSpan="8" className="table-empty">No FG ledger entries yet.</td>
                  </tr>
                ) : (
                  fgLog.map((l) => (
                    <tr key={l.id}>
                      <td className="muted small nowrap">{formatShortTime(l.timestamp)}</td>
                      <td>
                        <span className={`badge ${l.type === 'INWARD' ? 'badge-emerald' : 'badge-rose'}`}>
                          {l.type}
                        </span>
                      </td>
                      <td><code className="code-pill">{l.itemCode}</code></td>
                      <td className="small"><code>{l.lot}</code> / <code>{l.bin}</code></td>
                      <td className={`num font-semibold ${Number(l.qtyChange) >= 0 ? 'text-emerald' : 'text-rose'}`}>
                        {Number(l.qtyChange) >= 0 ? `+${l.qtyChange}` : l.qtyChange}
                      </td>
                      <td className="num">{l.balanceAfter}</td>
                      <td><code className="code-pill">{l.referenceDoc}</code></td>
                      <td className="small">
                        {Array.isArray(l.serialNumbers) && l.serialNumbers.length > 0
                          ? l.serialNumbers.join(', ')
                          : l.reason || '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
