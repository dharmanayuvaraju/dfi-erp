import { useCallback, useEffect, useState } from 'react';
import { limit, orderBy } from 'firebase/firestore';
import { COLLECTIONS } from '../../../firebase/collections';
import { subscribeQuery } from '../../../firebase/realtime';
import { listIqcs, normalizeIqcRecord } from '../../../backend/services/iqcService';
import { inwardFromIqc, listRawLog, listRawStock } from '../../../backend/services/inventoryService';
import { listGrns } from '../../../backend/services/grnService';
import { computeRawLotValue } from '../../../backend/services/costingService';
import { rejectFromStock } from '../../../backend/services/returnsService';
import { sortDocsByNumberDesc } from '../../../backend/services/counterService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { canRoleAccess } from '../constants/roles';
import { canUserCost } from '../../../backend/services/accessControlService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatInr, formatShortTime, formatUpdatedClock } from '../utils/formatters';
import Icon from '../components/Icon';

export default function RawStockPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const canInward = canRoleAccess(role, ['stores']);
  const canViewIqc = canRoleAccess(role, ['quality', 'stores', 'purchase', 'accounts']);
  const canViewLog = canRoleAccess(role, ['stores', 'quality', 'production', 'accounts', 'purchase']);
  const showCost = canUserCost(profile);
  const [grnMap, setGrnMap] = useState(new Map());

  const [tab, setTab] = useState('stock');
  const [stockRows, setStockRows] = useState([]);
  const [pendingIqcs, setPendingIqcs] = useState([]);
  const [ledgerRows, setLedgerRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState('');
  const [error, setError] = useState('');

  const [searchStock, setSearchStock] = useState('');
  const [searchLog, setSearchLog] = useState('');
  const [logTypeFilter, setLogTypeFilter] = useState('All');

  const [selectedIqcId, setSelectedIqcId] = useState('');
  const [allocations, setAllocations] = useState([]);
  const [inwardNotes, setInwardNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [stock, iqcs, logs, grns] = await Promise.all([
        listRawStock(),
        canViewIqc ? listIqcs() : Promise.resolve([]),
        canViewLog ? listRawLog(120) : Promise.resolve([]),
        listGrns(),
      ]);
      setStockRows(stock);
      setGrnMap(new Map(grns.map((g) => [g.id, g])));
      setPendingIqcs(iqcs.filter((i) => i.inwardStatus === 'Pending Inward' && i.totalAccepted > 0));
      setLedgerRows(logs);
      setLastUpdated(formatUpdatedClock());
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, [canViewIqc, canViewLog]);

  useEffect(() => {
    const unsubs = [];
    const onErr = (err) => {
      setError(formatFirebaseError(err));
      setLoading(false);
    };

    unsubs.push(
      subscribeQuery(
        COLLECTIONS.RAW_STOCK,
        [orderBy('itemCode', 'asc')],
        (rows) => {
          setStockRows(rows);
          setLoading(false);
          setError('');
          setLastUpdated(formatUpdatedClock());
        },
        onErr
      )
    );

    unsubs.push(
      subscribeQuery(
        COLLECTIONS.GRN,
        [],
        (rows) => {
          setGrnMap(new Map(rows.map((g) => [g.id, g])));
        },
        () => {}
      )
    );

    if (canViewIqc) {
      unsubs.push(
        subscribeQuery(
          COLLECTIONS.IQC,
          [orderBy('createdAt', 'desc')],
          (rows) => {
            setPendingIqcs(
              sortDocsByNumberDesc(
                rows
                  .map(normalizeIqcRecord)
                  .filter((i) => i.inwardStatus === 'Pending Inward' && i.totalAccepted > 0),
                'iqcNumber'
              )
            );
            setLastUpdated(formatUpdatedClock());
          },
          onErr
        )
      );
    }

    if (canViewLog) {
      unsubs.push(
        subscribeQuery(
          COLLECTIONS.RAW_LOG,
          [orderBy('timestamp', 'desc'), limit(120)],
          (rows) => {
            setLedgerRows(rows);
            setLastUpdated(formatUpdatedClock());
          },
          onErr
        )
      );
    }

    return () => unsubs.forEach((u) => u());
  }, [canViewIqc, canViewLog]);

  function handleSelectIqc(iqcId) {
    setSelectedIqcId(iqcId);
    const iqc = pendingIqcs.find((i) => i.id === iqcId);
    if (!iqc) {
      setAllocations([]);
      return;
    }
    const suffix = iqc.iqcNumber.replace(/[^A-Z0-9]/gi, '');
    setAllocations(
      iqc.items
        .filter((l) => l.acceptedQty > 0)
        .map((l, idx) => ({
          itemCode: l.itemCode,
          description: l.description,
          uom: l.uom,
          acceptedQty: l.acceptedQty,
          batch: `B-${l.itemCode}-${suffix}`,
          bin: `R-0${idx + 1}`,
        }))
    );
  }

  function updateAlloc(itemCode, field, value) {
    setAllocations((prev) =>
      prev.map((a) => (a.itemCode === itemCode ? { ...a, [field]: value } : a))
    );
  }

  async function handleInward(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const result = await inwardFromIqc(
        { iqcId: selectedIqcId, allocations, notes: inwardNotes },
        profile
      );
      showToast(
        `Inwarded ${result.totalInwarded} units from ${result.iqcNumber} into rawStock and updated GRN & rawLog.`,
        'success'
      );
      setSelectedIqcId('');
      setAllocations([]);
      setInwardNotes('');
      setTab('stock');
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  const totalsByUom = stockRows.reduce((acc, row) => {
    const uom = (row.uom || 'NOS').toUpperCase();
    acc[uom] = (acc[uom] || 0) + Number(row.qty || 0);
    return acc;
  }, {});
  const uomSummaryText =
    Object.keys(totalsByUom).length > 0
      ? Object.entries(totalsByUom)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([uom, qty]) => `${qty} ${uom}`)
          .join(' · ')
      : '0 NOS';

  const filteredStock = stockRows.filter((r) => {
    if (!searchStock.trim()) return true;
    const q = searchStock.toLowerCase();
    return (
      (r.itemCode || '').toLowerCase().includes(q) ||
      (r.description || '').toLowerCase().includes(q) ||
      (r.batch || '').toLowerCase().includes(q) ||
      (r.bin || '').toLowerCase().includes(q)
    );
  });

  async function handleRejectFromStock(lotRow) {
    const qtyStr = window.prompt(
      `Reject from Stock (${lotRow.itemCode} in ${lotRow.bin} — max ${lotRow.qty}):`,
      '1'
    );
    if (qtyStr === null) return;
    const reason = window.prompt('Mandatory rejection reason:', 'Shop floor / storage damage');
    if (!reason) return;
    try {
      const res = await rejectFromStock(
        { scope: 'raw', lotId: lotRow.id, qty: Number(qtyStr), reason },
        profile
      );
      showToast(`Rejected ${res.qty} ${res.itemCode} into ${res.rejectionNumber}.`, 'success');
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  const filteredLog = ledgerRows.filter((l) => {
    if (logTypeFilter !== 'All' && l.type !== logTypeFilter) return false;
    if (!searchLog.trim()) return true;
    const q = searchLog.toLowerCase();
    return (
      (l.itemCode || '').toLowerCase().includes(q) ||
      (l.referenceDoc || '').toLowerCase().includes(q) ||
      (l.batch || '').toLowerCase().includes(q) ||
      (l.bin || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Total Available Raw Stock: <strong>{uomSummaryText}</strong> across{' '}
            <strong>{stockRows.length}</strong> batch/bin record(s).{' '}
            {pendingIqcs.length > 0 && (
              <span className="badge badge-amber">{pendingIqcs.length} IQC pending inward</span>
            )}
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
          Available Stock ({stockRows.length})
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'inward' ? 'active' : ''}`}
          onClick={() => setTab('inward')}
        >
          Raw Material Inward ({pendingIqcs.length})
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'ledger' ? 'active' : ''}`}
          onClick={() => setTab('ledger')}
        >
          Stock Ledger — rawLog ({ledgerRows.length})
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
              <h2>Current Raw Material Stock (by Item, Batch &amp; Bin)</h2>
              <p className="muted small">
                Live balance collection: <code>rawStock</code> (enforced non-negative in security rules)
              </p>
            </div>
            <input
              type="search"
              className="search-input"
              placeholder="Filter SKU, batch, bin..."
              value={searchStock}
              onChange={(e) => setSearchStock(e.target.value)}
            />
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Description</th>
                  <th>GRN / Batch</th>
                  <th>Storage Bin</th>
                  <th className="num">Available Qty</th>
                  {showCost && <th className="num">Unit Cost (₹)</th>}
                  {showCost && <th className="num">Lot Value (₹)</th>}
                  <th>Status</th>
                  {canInward && <th className="num">Action</th>}
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={showCost ? 9 : 7} className="table-empty">Loading raw stock...</td>
                  </tr>
                ) : filteredStock.length === 0 ? (
                  <tr>
                    <td colSpan={showCost ? 9 : 7} className="table-empty">No raw stock batches found.</td>
                  </tr>
                ) : (
                  filteredStock.map((row) => {
                    const val = computeRawLotValue(row, grnMap);
                    return (
                      <tr key={row.id}>
                        <td><code className="code-pill">{row.itemCode}</code></td>
                        <td>{row.description || row.itemCode}</td>
                        <td><code className="code-pill">{row.grnNumber || row.batch || '—'}</code></td>
                        <td><code className="code-pill">{row.bin || '—'}</code></td>
                        <td className="num">
                          <strong>{row.qty}</strong> <span className="muted small">{row.uom}</span>
                        </td>
                        {showCost && <td className="num">{formatInr(val.unitCost)}</td>}
                        {showCost && <td className="num">{formatInr(val.totalValue)}</td>}
                        <td>
                          {Number(row.qty || 0) <= 0 ? (
                            <span className="badge badge-rose">Empty</span>
                          ) : (
                            <span className="badge badge-emerald">Available</span>
                          )}
                        </td>
                        {canInward && (
                          <td className="num">
                            {Number(row.qty || 0) > 0 && (
                              <button
                                type="button"
                                className="btn btn-outline btn-xs"
                                onClick={() => handleRejectFromStock(row)}
                              >
                                Reject
                              </button>
                            )}
                          </td>
                        )}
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
              <h2>Inward IQC-Accepted Material into Raw Stock</h2>
              <p className="muted small">
                Increases <code>rawStock</code>, writes <code>rawLog</code>, and marks both the{' '}
                <code>IQC</code> and <code>GRN</code> as inwarded in one transaction.
              </p>
            </div>
          </div>

          {!canInward ? (
            <div className="info-callout">
              <Icon name="info" size={16} />
              <span>
                Only <strong>Stores</strong> or <strong>Admin</strong> can inward IQC-accepted
                materials into raw stock.
              </span>
            </div>
          ) : pendingIqcs.length === 0 ? (
            <div className="alert-banner alert-info">
              <Icon name="info" size={18} />
              <span>
                No IQC records are currently waiting for inward. Complete an inspection in{' '}
                <strong>IQC (Quality Control)</strong> first.
              </span>
            </div>
          ) : (
            <form onSubmit={handleInward} className="stack-form">
              <div className="form-grid">
                <label className="field field-span-2">
                  <span>Pending Inward IQC Record *</span>
                  <select
                    required
                    value={selectedIqcId}
                    onChange={(e) => handleSelectIqc(e.target.value)}
                  >
                    <option value="">Select IQC record...</option>
                    {pendingIqcs.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.iqcNumber} — GRN: {i.grnNumber} (Accepted Qty: {i.totalAccepted})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Inward Remarks</span>
                  <input
                    type="text"
                    value={inwardNotes}
                    onChange={(e) => setInwardNotes(e.target.value)}
                    placeholder="e.g., Putaway verified by Stores"
                  />
                </label>
              </div>

              {allocations.length > 0 && (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>SKU</th>
                        <th>Description</th>
                        <th className="num">Accepted Qty</th>
                        <th>Batch Number *</th>
                        <th>Storage Bin *</th>
                      </tr>
                    </thead>
                    <tbody>
                      {allocations.map((row) => (
                        <tr key={row.itemCode}>
                          <td><code className="code-pill">{row.itemCode}</code></td>
                          <td>{row.description}</td>
                          <td className="num text-emerald">
                            <strong>+{row.acceptedQty}</strong> {row.uom}
                          </td>
                          <td>
                            <input
                              type="text"
                              required
                              className="search-input"
                              value={row.batch}
                              onChange={(e) =>
                                updateAlloc(row.itemCode, 'batch', e.target.value.toUpperCase())
                              }
                            />
                          </td>
                          <td>
                            <input
                              type="text"
                              required
                              className="search-input"
                              value={row.bin}
                              onChange={(e) =>
                                updateAlloc(row.itemCode, 'bin', e.target.value.toUpperCase())
                              }
                              placeholder="e.g., A-01"
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="form-actions">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={saving || !selectedIqcId}
                >
                  {saving ? 'Posting Inward...' : 'Post Raw Material Inward (+Stock)'}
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
                Stock Ledger (<code>rawLog</code>)
              </h2>
              <p className="muted small">
                Append-only movement history — non-admin updates and deletes are blocked by{' '}
                <code>firestore.rules</code>.
              </p>
            </div>
            <div className="toolbar-actions">
              <select
                className="search-input"
                value={logTypeFilter}
                onChange={(e) => setLogTypeFilter(e.target.value)}
              >
                <option value="All">All Movements</option>
                <option value="INWARD">INWARD (+)</option>
                <option value="ISSUE">ISSUE (−)</option>
                <option value="RETURN">RETURN (+)</option>
              </select>
              <input
                type="search"
                className="search-input"
                placeholder="Search SKU, doc, bin..."
                value={searchLog}
                onChange={(e) => setSearchLog(e.target.value)}
              />
            </div>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Type</th>
                  <th>SKU</th>
                  <th>Batch / Bin</th>
                  <th className="num">Change</th>
                  <th className="num">Balance After</th>
                  <th>Reference</th>
                  <th>User &amp; Reason</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan="8" className="table-empty">Loading stock ledger...</td>
                  </tr>
                ) : filteredLog.length === 0 ? (
                  <tr>
                    <td colSpan="8" className="table-empty">No stock ledger entries yet.</td>
                  </tr>
                ) : (
                  filteredLog.map((l) => (
                    <tr key={l.id}>
                      <td className="muted small nowrap">{formatShortTime(l.timestamp)}</td>
                      <td>
                        <span
                          className={`badge ${
                            l.type === 'INWARD'
                              ? 'badge-emerald'
                              : l.type === 'RETURN'
                              ? 'badge-blue'
                              : 'badge-rose'
                          }`}
                        >
                          {l.type}
                        </span>
                      </td>
                      <td><code className="code-pill">{l.itemCode}</code></td>
                      <td className="small">
                        <code>{l.batch}</code> / <code>{l.bin}</code>
                      </td>
                      <td
                        className={`num font-semibold ${
                          Number(l.qtyChange) >= 0 ? 'text-emerald' : 'text-rose'
                        }`}
                      >
                        {Number(l.qtyChange) >= 0 ? `+${l.qtyChange}` : l.qtyChange}
                      </td>
                      <td className="num">{l.balanceAfter}</td>
                      <td><code className="code-pill">{l.referenceDoc || '—'}</code></td>
                      <td>
                        <div className="small">{l.reason || '—'}</div>
                        <div className="muted small">{l.performedBy}</div>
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
