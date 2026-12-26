import { useCallback, useEffect, useState } from 'react';
import { limit, orderBy } from 'firebase/firestore';
import { COLLECTIONS } from '../../../firebase/collections';
import { subscribeQuery } from '../../../firebase/realtime';
import {
  issueMaterialAgainstMrLine,
  listAllMrItems,
  listMaterialRequests,
} from '../../../backend/services/mrService';
import { listRawLog, listRawStock } from '../../../backend/services/inventoryService';
import { listWorkOrders } from '../../../backend/services/productionService';
import { sortDocsByNumberDesc } from '../../../backend/services/counterService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { hasModeAccess } from '../../../backend/services/accessControlService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatShortTime, formatUpdatedClock } from '../utils/formatters';
import Icon from '../components/Icon';

export default function MaterialIssuePage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const canIssue = role !== 'accounts' && hasModeAccess(profile, ['MR Fulfilment', 'Admin']);

  const [openMrs, setOpenMrs] = useState([]);
  const [mrItems, setMrItems] = useState([]);
  const [workOrders, setWorkOrders] = useState([]);
  const [rawStock, setRawStock] = useState([]);
  const [issueHistory, setIssueHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState('');
  const [error, setError] = useState('');

  const [selectedMrId, setSelectedMrId] = useState('');
  const [selectedLineId, setSelectedLineId] = useState('');
  const [stockDocId, setStockDocId] = useState('');
  const [issueQty, setIssueQty] = useState('');
  const [employee, setEmployee] = useState('');
  const [remarks, setRemarks] = useState('');
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [mrRows, lineRows, stockRows, logRows, woRows] = await Promise.all([
        listMaterialRequests(),
        listAllMrItems(),
        listRawStock(),
        listRawLog(100),
        listWorkOrders(),
      ]);
      setOpenMrs(
        mrRows.filter((m) => m.status === 'Pending' || m.status === 'Partially Fulfilled')
      );
      setMrItems(lineRows);
      setRawStock(stockRows.filter((s) => Number(s.qty || 0) > 0));
      setIssueHistory(logRows.filter((l) => l.type === 'ISSUE'));
      setWorkOrders(woRows);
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
          setOpenMrs(
            sortDocsByNumberDesc(
              rows.filter((m) => m.status === 'Pending' || m.status === 'Partially Fulfilled'),
              'mrNumber'
            )
          );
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
        COLLECTIONS.RAW_STOCK,
        [orderBy('itemCode', 'asc')],
        (rows) => {
          setRawStock(rows.filter((s) => Number(s.qty || 0) > 0));
          setLastUpdated(formatUpdatedClock());
        },
        onErr
      )
    );

    unsubs.push(
      subscribeQuery(
        COLLECTIONS.RAW_LOG,
        [orderBy('timestamp', 'desc'), limit(100)],
        (rows) => {
          setIssueHistory(rows.filter((l) => l.type === 'ISSUE'));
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
          setWorkOrders(sortDocsByNumberDesc(rows, 'woNumber'));
          setLastUpdated(formatUpdatedClock());
        },
        onErr
      )
    );

    return () => unsubs.forEach((u) => u());
  }, []);

  const woById = new Map(workOrders.map((w) => [w.id, w]));
  const woByNumber = new Map(workOrders.map((w) => [w.woNumber || w.id, w]));

  function describeMrOption(m) {
    const lines = mrItems.filter((l) => l.mrNumber === (m.mrNumber || m.id));
    const totalReq = lines.length
      ? lines.reduce((s, l) => s + Number(l.requestedQty || 0), 0)
      : Number(m.totalRequestedQty || 0);
    const totalIssued = lines.length
      ? lines.reduce((s, l) => s + Number(l.issuedQty || 0), 0)
      : Number(m.totalIssuedQty || 0);
    const remaining = Math.max(0, totalReq - totalIssued);

    const wo = (m.woId ? woById.get(m.woId) : null) || (m.woNumber ? woByNumber.get(m.woNumber) : null);
    const hasRefMismatch =
      (m.woId && m.woNumber && m.woId !== m.woNumber) ||
      !wo ||
      (m.finishedProductCode && wo.finishedProductCode && m.finishedProductCode !== wo.finishedProductCode);

    if (hasRefMismatch) {
      return {
        mismatch: true,
        label: `reference mismatch · ${m.mrNumber} (woId: ${m.woId || '—'}, woNumber: ${m.woNumber || '—'})`,
      };
    }

    const productName = m.finishedProductName || wo.finishedProductName || wo.finishedProductCode;
    const plannedQty = wo.plannedQty || 0;
    return {
      mismatch: false,
      label: `${m.mrNumber} · ${m.woNumber} · ${productName} ×${plannedQty} · ${remaining} of ${totalReq} units still to issue · ${m.status}`,
    };
  }

  const selectedMr = openMrs.find((m) => m.id === selectedMrId);
  const selectedMrMeta = selectedMr ? describeMrOption(selectedMr) : null;
  const mismatchedMrs = openMrs.filter((m) => describeMrOption(m).mismatch);

  const pendingLines = selectedMr
    ? mrItems.filter(
        (l) =>
          l.mrNumber === selectedMr.mrNumber &&
          Number(l.requestedQty || 0) - Number(l.issuedQty || 0) > 0
      )
    : [];
  const selectedLine = pendingLines.find((l) => l.id === selectedLineId);
  const matchingBatches = selectedLine
    ? rawStock.filter((s) => s.itemCode === selectedLine.itemCode)
    : [];
  const selectedBatch = matchingBatches.find((b) => b.id === stockDocId);

  function handleSelectMr(mrId) {
    setSelectedMrId(mrId);
    setSelectedLineId('');
    setStockDocId('');
    setIssueQty('');
  }

  function handleSelectLine(lineId) {
    setSelectedLineId(lineId);
    const line = pendingLines.find((l) => l.id === lineId);
    const batches = line ? rawStock.filter((s) => s.itemCode === line.itemCode) : [];
    const firstBatch = batches[0];
    setStockDocId(firstBatch?.id || '');
    if (line && firstBatch) {
      const remaining = Number(line.requestedQty) - Number(line.issuedQty || 0);
      setIssueQty(String(Math.min(remaining, Number(firstBatch.qty || 0))));
    } else {
      setIssueQty('');
    }
  }

  async function handleIssue(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await issueMaterialAgainstMrLine(
        {
          mrId: selectedMrId,
          mrItemId: selectedLineId,
          stockDocId,
          issueQty,
          issuedToEmployee: employee,
          remarks,
        },
        profile
      );
      showToast(
        `Issued ${res.qty} ${res.uom} of ${res.itemCode} from ${res.bin}. MR status: ${res.nextMrStatus}.`,
        'success'
      );
      setIssueQty('');
      setRemarks('');
      setSelectedLineId('');
      setStockDocId('');
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Issue raw materials against Material Requests using atomic Firestore transactions.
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

      <div className="alert-banner alert-warning">
        <Icon name="shield" size={18} />
        <div>
          <strong>Atomic Transaction Guarantees (Rules #4, #8, #9, #11):</strong> Issuing atomically
          decreases <code>rawStock</code>, prevents double issuing and negative stock, updates{' '}
          <code>mr</code> / <code>mrItems</code>, and appends an immutable <code>ISSUE</code> entry
          to <code>rawLog</code>. FG issued through an MR or as a Returnable is deliberately NOT retest-gated.
        </div>
      </div>

      {mismatchedMrs.length > 0 && (
        <div className="alert-banner alert-danger" role="alert">
          <Icon name="alert" size={18} />
          <div>
            <strong>Reference mismatch detected:</strong>{' '}
            {mismatchedMrs.map((m) => (
              <span key={m.id} style={{ marginRight: 8 }}>
                <code className="code-pill">{m.mrNumber}</code>{' '}
                <span className="badge badge-rose">reference mismatch</span>
              </span>
            ))}
            Repair the work order reference in <strong>Admin &amp; Diagnostics</strong>.
          </div>
        </div>
      )}

      {!canIssue ? (
        <div className="info-callout">
          <Icon name="info" size={16} />
          <span>
            Read-only view for <strong>{role}</strong>. Only <strong>Stores</strong> or{' '}
            <strong>Admin</strong> can issue raw materials.
          </span>
        </div>
      ) : (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Issue Raw Material Against MR</h2>
            </div>
            {selectedMrMeta?.mismatch && (
              <span className="badge badge-rose">reference mismatch</span>
            )}
          </div>
          <form onSubmit={handleIssue} className="stack-form">
            <div className="form-grid">
              <label className="field field-span-2">
                <span>Pending Material Request *</span>
                <select
                  required
                  value={selectedMrId}
                  onChange={(e) => handleSelectMr(e.target.value)}
                >
                  <option value="">Select MR...</option>
                  {openMrs.map((m) => {
                    const meta = describeMrOption(m);
                    return (
                      <option key={m.id} value={m.id}>
                        {meta.label}
                      </option>
                    );
                  })}
                </select>
              </label>

              <label className="field">
                <span>Pending Line Item *</span>
                <select
                  required
                  disabled={!selectedMrId}
                  value={selectedLineId}
                  onChange={(e) => handleSelectLine(e.target.value)}
                >
                  <option value="">
                    {selectedMrId ? 'Select SKU line...' : 'Select MR first'}
                  </option>
                  {pendingLines.map((l) => {
                    const rem = Number(l.requestedQty) - Number(l.issuedQty || 0);
                    return (
                      <option key={l.id} value={l.id}>
                        {l.itemCode} — Pending: {rem} {l.uom}
                      </option>
                    );
                  })}
                </select>
              </label>

              <label className="field">
                <span>Batch / Storage Bin *</span>
                <select
                  required
                  disabled={!selectedLineId}
                  value={stockDocId}
                  onChange={(e) => setStockDocId(e.target.value)}
                >
                  <option value="">
                    {selectedLineId
                      ? matchingBatches.length === 0
                        ? 'No stock available!'
                        : 'Select batch/bin...'
                      : 'Select SKU line first'}
                  </option>
                  {matchingBatches.map((b) => (
                    <option key={b.id} value={b.id}>
                      Batch {b.batch} · Bin {b.bin} (Avail: {b.qty} {b.uom})
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>
                  Issue Qty{' '}
                  {selectedBatch
                    ? `(Max: ${Math.min(
                        Number(selectedBatch.qty),
                        Number(selectedLine?.requestedQty || 0) -
                          Number(selectedLine?.issuedQty || 0)
                      )})`
                    : ''}{' '}
                  *
                </span>
                <input
                  type="number"
                  min="1"
                  step="1"
                  required
                  disabled={!stockDocId}
                  value={issueQty}
                  onChange={(e) => setIssueQty(e.target.value)}
                />
              </label>

              <label className="field">
                <span>Receiving Employee *</span>
                <input
                  type="text"
                  required
                  value={employee}
                  onChange={(e) => setEmployee(e.target.value)}
                  placeholder="e.g., Suresh (Assembly Line 1)"
                />
              </label>

              <label className="field field-span-full">
                <span>Remarks (Optional)</span>
                <input
                  type="text"
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  placeholder="Optional handover note"
                />
              </label>
            </div>

            <div className="form-actions">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={saving || !stockDocId}
              >
                {saving ? 'Issuing Atomically...' : 'Issue Material (−Raw Stock)'}
              </button>
            </div>
          </form>
        </section>
      )}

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
              Material Issue History (from <code>rawLog</code>)
            </h2>
            <p className="muted small">{issueHistory.length} issue transaction(s)</p>
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>MR Ref</th>
                <th>WO Ref</th>
                <th>SKU</th>
                <th>Batch / Bin</th>
                <th className="num">Issued Qty</th>
                <th className="num">Balance After</th>
                <th>Received By</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="8" className="table-empty">Loading issue history...</td>
                </tr>
              ) : issueHistory.length === 0 ? (
                <tr>
                  <td colSpan="8" className="table-empty">No materials issued yet.</td>
                </tr>
              ) : (
                issueHistory.map((row) => (
                  <tr key={row.id}>
                    <td className="muted small nowrap">{formatShortTime(row.timestamp)}</td>
                    <td><code className="code-pill">{row.referenceDoc}</code></td>
                    <td><code className="code-pill">{row.woNumber || '—'}</code></td>
                    <td><code className="code-pill">{row.itemCode}</code></td>
                    <td className="small">
                      <code>{row.batch}</code> / <code>{row.bin}</code>
                    </td>
                    <td className="num font-semibold">
                      {Math.abs(Number(row.qtyChange || 0))} {row.uom}
                    </td>
                    <td className="num">{row.balanceAfter}</td>
                    <td>{row.issuedToEmployee || row.performedBy}</td>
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
