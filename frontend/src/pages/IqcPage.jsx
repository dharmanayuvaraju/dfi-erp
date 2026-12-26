import { useCallback, useEffect, useState } from 'react';
import { orderBy } from 'firebase/firestore';
import { COLLECTIONS } from '../../../firebase/collections';
import { subscribeQuery } from '../../../firebase/realtime';
import { listGrns, normalizeGrnRecord } from '../../../backend/services/grnService';
import {
  REJECTION_REASONS,
  listIqcs,
  normalizeIqcRecord,
  submitIqcInspection,
} from '../../../backend/services/iqcService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { sortDocsByNumberDesc } from '../../../backend/services/counterService';
import { hasModeAccess } from '../../../backend/services/accessControlService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatShortTime, formatUpdatedClock } from '../utils/formatters';
import Icon from '../components/Icon';

export default function IqcPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const canInspect = role !== 'accounts' && hasModeAccess(profile, ['IQC', 'Admin']);

  const [iqcs, setIqcs] = useState([]);
  const [pendingGrns, setPendingGrns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState('');
  const [error, setError] = useState('');

  const [search, setSearch] = useState('');
  const [selectedIqc, setSelectedIqc] = useState(null);

  const [showForm, setShowForm] = useState(false);
  const [selectedGrnId, setSelectedGrnId] = useState('');
  const [lines, setLines] = useState([]);
  const [notes, setNotes] = useState('');
  const [reasonErrors, setReasonErrors] = useState({});
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [iqcRows, grnRows] = await Promise.all([listIqcs(), listGrns()]);
      setIqcs(iqcRows);
      setPendingGrns(grnRows.filter((g) => g.iqcStatus === 'Pending IQC'));
      setLastUpdated(formatUpdatedClock());
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let iqcReady = false;
    let grnReady = false;

    const markReady = () => {
      if (iqcReady && grnReady) setLoading(false);
      setLastUpdated(formatUpdatedClock());
    };

    const unsubIqc = subscribeQuery(
      COLLECTIONS.IQC,
      [orderBy('createdAt', 'desc')],
      (rows) => {
        setIqcs(sortDocsByNumberDesc(rows.map(normalizeIqcRecord), 'iqcNumber'));
        iqcReady = true;
        setError('');
        markReady();
      },
      (err) => {
        setError(formatFirebaseError(err));
        setLoading(false);
      }
    );

    const unsubGrn = subscribeQuery(
      COLLECTIONS.GRN,
      [orderBy('createdAt', 'desc')],
      (rows) => {
        setPendingGrns(
          sortDocsByNumberDesc(
            rows.map(normalizeGrnRecord).filter((g) => g.iqcStatus === 'Pending IQC'),
            'grnNumber'
          )
        );
        grnReady = true;
        setError('');
        markReady();
      },
      (err) => {
        setError(formatFirebaseError(err));
        setLoading(false);
      }
    );

    return () => {
      unsubIqc();
      unsubGrn();
    };
  }, []);

  function handleSelectGrn(grnId) {
    setSelectedGrnId(grnId);
    setReasonErrors({});
    const grn = pendingGrns.find((g) => g.id === grnId);
    if (!grn) {
      setLines([]);
      return;
    }
    setLines(
      grn.items.map((l) => ({
        itemCode: l.itemCode,
        description: l.description,
        uom: l.uom,
        receivedQty: l.receivedQty,
        acceptedQty: String(l.receivedQty),
        rejectedQty: '0',
        rejectionReason: '',
      }))
    );
  }

  function updateAccepted(itemCode, value) {
    const acceptedNum = Number(value);
    setLines((prev) =>
      prev.map((l) => {
        if (l.itemCode !== itemCode) return l;
        const autoRejected =
          !Number.isNaN(acceptedNum) && acceptedNum >= 0 && acceptedNum <= l.receivedQty
            ? l.receivedQty - acceptedNum
            : l.rejectedQty;
        return { ...l, acceptedQty: value, rejectedQty: String(autoRejected) };
      })
    );
  }

  function updateRejected(itemCode, value) {
    const rejectedNum = Number(value);
    setLines((prev) =>
      prev.map((l) => {
        if (l.itemCode !== itemCode) return l;
        const autoAccepted =
          !Number.isNaN(rejectedNum) && rejectedNum >= 0 && rejectedNum <= l.receivedQty
            ? l.receivedQty - rejectedNum
            : l.acceptedQty;
        return { ...l, rejectedQty: value, acceptedQty: String(autoAccepted) };
      })
    );
  }

  function updateReason(itemCode, reason) {
    setLines((prev) =>
      prev.map((l) => (l.itemCode === itemCode ? { ...l, rejectionReason: reason } : l))
    );
    if (reason) {
      setReasonErrors((prev) => {
        const next = { ...prev };
        delete next[itemCode];
        return next;
      });
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    const missing = {};
    for (const line of lines) {
      if (Number(line.rejectedQty || 0) > 0 && !String(line.rejectionReason || '').trim()) {
        missing[line.itemCode] = 'Select a rejection reason';
      }
    }
    if (Object.keys(missing).length > 0) {
      setReasonErrors(missing);
      showToast('Select a rejection reason for every rejected line.', 'error');
      return;
    }
    setReasonErrors({});
    setSaving(true);
    try {
      const result = await submitIqcInspection(
        { grnId: selectedGrnId, lines, notes },
        profile
      );
      const rejMsg =
        result.createdRejections.length > 0
          ? ` Logged rejections: ${result.createdRejections.join(', ')}.`
          : '';
      showToast(
        `${result.iqcNumber} completed (Accepted: ${result.totalAccepted}, Rejected: ${result.totalRejected}). Stock NOT increased yet.${rejMsg}`,
        'success'
      );
      setShowForm(false);
      setSelectedGrnId('');
      setLines([]);
      setNotes('');
      setReasonErrors({});
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  const activeGrn = pendingGrns.find((g) => g.id === selectedGrnId);
  const filtered = iqcs.filter((i) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      (i.iqcNumber || '').toLowerCase().includes(q) ||
      (i.grnNumber || '').toLowerCase().includes(q) ||
      (i.supplierName || '').toLowerCase().includes(q) ||
      (i.inwardStatus || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Inspect pending GRNs, split quantities into Accepted vs Rejected, and route defects
            to the <code>rejections</code> module. Live updates enabled.
          </p>
        </div>
        <div className="toolbar-actions">
          {canInspect && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowForm((v) => !v)}
            >
              <Icon name="plus" size={16} />
              <span>{showForm ? 'Close Form' : 'Inspect Pending GRN'}</span>
            </button>
          )}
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
          <strong>Core ERP Rule — IQC Alone ≠ Available Stock:</strong> Passing IQC marks
          accepted quantities as <strong>Pending Inward</strong>. It does <strong>NOT</strong> add
          stock to <code>rawStock</code> or <code>rawLog</code>. Stores must complete{' '}
          <strong>Raw Material Inward</strong> (assigning Batch & Bin) next.
        </div>
      </div>

      {!canInspect && (
        <div className="info-callout">
          <Icon name="info" size={16} />
          <span>
            Read-only view for <strong>{role}</strong>. Only <strong>Quality</strong> or{' '}
            <strong>Admin</strong> can submit IQC inspections.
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
              <h2>Perform Incoming Quality Inspection</h2>
              <p className="muted small">
                Accepted + Rejected must equal Received quantity. Any rejected qty auto-creates a{' '}
                <code>REJ-xxxx</code> record.
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} noValidate className="stack-form">
            <div className="form-grid">
              <label className="field field-span-2">
                <span>Pending GRN *</span>
                <select
                  required
                  value={selectedGrnId}
                  onChange={(e) => handleSelectGrn(e.target.value)}
                >
                  <option value="">Select pending GRN...</option>
                  {pendingGrns.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.grnNumber} — {g.supplierName} (PO: {g.poNumber}, Qty: {g.totalReceivedQty})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Inspection Notes</span>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g., Sample voltage check passed"
                />
              </label>
            </div>

            {activeGrn && lines.length > 0 && (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>SKU</th>
                      <th>Description</th>
                      <th className="num">Received</th>
                      <th className="num">Accepted *</th>
                      <th className="num">Rejected *</th>
                      <th>Rejection Reason (if rejected &gt; 0)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => {
                      const hasRejection = Number(line.rejectedQty || 0) > 0;
                      return (
                        <tr key={line.itemCode}>
                          <td><code className="code-pill">{line.itemCode}</code></td>
                          <td>{line.description}</td>
                          <td className="num">
                            <strong>{line.receivedQty}</strong> {line.uom}
                          </td>
                          <td className="num">
                            <input
                              type="number"
                              className="qty-input"
                              min="0"
                              max={line.receivedQty}
                              step="1"
                              value={line.acceptedQty}
                              onChange={(e) => updateAccepted(line.itemCode, e.target.value)}
                            />
                          </td>
                          <td className="num">
                            <input
                              type="number"
                              className="qty-input"
                              min="0"
                              max={line.receivedQty}
                              step="1"
                              value={line.rejectedQty}
                              onChange={(e) => updateRejected(line.itemCode, e.target.value)}
                            />
                          </td>
                          <td>
                            <select
                              className={`search-input ${reasonErrors[line.itemCode] ? 'input-error' : ''}`}
                              disabled={!hasRejection}
                              value={line.rejectionReason}
                              onChange={(e) => updateReason(line.itemCode, e.target.value)}
                            >
                              <option value="">
                                {hasRejection ? 'Select reason...' : 'Not required'}
                              </option>
                              {REJECTION_REASONS.map((r) => (
                                <option key={r} value={r}>{r}</option>
                              ))}
                            </select>
                            {hasRejection && reasonErrors[line.itemCode] && (
                              <div className="field-error-text">{reasonErrors[line.itemCode]}</div>
                            )}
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
              <button
                type="submit"
                className="btn btn-primary"
                disabled={saving || !selectedGrnId}
              >
                {saving ? 'Saving IQC...' : 'Complete IQC Inspection'}
              </button>
            </div>
          </form>
        </section>
      )}

      {selectedIqc && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>
                <code className="code-pill">{selectedIqc.iqcNumber}</code> — GRN:{' '}
                {selectedIqc.grnNumber}
                <span
                  className={`badge ${
                    selectedIqc.inwardStatus === 'Inwarded' ? 'badge-emerald' : 'badge-amber'
                  }`}
                >
                  {selectedIqc.inwardStatus}
                </span>
                {selectedIqc.isIncomplete && (
                  <span className="badge badge-amber">Incomplete record</span>
                )}
              </h2>
              <p className="muted small">
                Accepted: <strong>{selectedIqc.totalAccepted}</strong> · Rejected:{' '}
                <strong>{selectedIqc.totalRejected}</strong> · Stock Impact:{' '}
                <strong>{selectedIqc.stockImpacted ? 'Inwarded' : 'No (Pending Stores Inward)'}</strong>
                {selectedIqc.inwardedBy ? ` · Inwarded By: ${selectedIqc.inwardedBy}` : ''}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => setSelectedIqc(null)}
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
                  <th className="num">Inspected</th>
                  <th className="num">Accepted</th>
                  <th className="num">Rejected</th>
                  <th>Batch / Bin</th>
                  <th>Rejection Reason</th>
                </tr>
              </thead>
              <tbody>
                {selectedIqc.items.map((l) => (
                  <tr key={l.itemCode}>
                    <td><code className="code-pill">{l.itemCode}</code></td>
                    <td>{l.description}</td>
                    <td className="num">{l.receivedQty} {l.uom}</td>
                    <td className="num text-emerald"><strong>{l.acceptedQty}</strong></td>
                    <td className="num text-rose"><strong>{l.rejectedQty}</strong></td>
                    <td className="small">
                      {l.batch || l.bin ? `${l.batch || '—'} / ${l.bin || '—'}` : '—'}
                    </td>
                    <td>{l.rejectionReason || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>
              IQC Inspection History <span className="badge badge-slate">{filtered.length}</span>
            </h2>
            <p className="muted small">
              {pendingGrns.length} GRN(s) currently waiting for inspection
            </p>
          </div>
          <input
            type="search"
            className="search-input"
            placeholder="Search IQC, GRN, supplier..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>IQC No.</th>
                <th>GRN No.</th>
                <th>Supplier</th>
                <th className="num">Inspected</th>
                <th className="num">Accepted</th>
                <th className="num">Rejected</th>
                <th>Inward Status</th>
                <th>Batch / Bin</th>
                <th>Inwarded At</th>
                <th>Inwarded By</th>
                <th className="num">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="11" className="table-empty">Loading inspections...</td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan="11" className="table-empty">No IQC inspections recorded yet.</td>
                </tr>
              ) : (
                filtered.map((iqc) => {
                  const batchBins = iqc.items
                    .filter((l) => l.batch || l.bin)
                    .map((l) => `${l.batch || '—'} / ${l.bin || '—'}`);
                  return (
                    <tr key={iqc.id}>
                      <td>
                        <code className="code-pill">{iqc.iqcNumber || iqc.id}</code>
                        {iqc.isIncomplete && (
                          <div style={{ marginTop: 4 }}>
                            <span className="badge badge-amber">Incomplete record</span>
                          </div>
                        )}
                      </td>
                      <td><code className="code-pill">{iqc.grnNumber || '—'}</code></td>
                      <td>{iqc.supplierName || '—'}</td>
                      <td className="num">{iqc.totalInspected}</td>
                      <td className="num text-emerald"><strong>{iqc.totalAccepted}</strong></td>
                      <td className="num text-rose"><strong>{iqc.totalRejected}</strong></td>
                      <td>
                        <span
                          className={`badge ${
                            iqc.inwardStatus === 'Inwarded' ? 'badge-emerald' : 'badge-amber'
                          }`}
                        >
                          {iqc.inwardStatus}
                        </span>
                      </td>
                      <td className="small">
                        {batchBins.length > 0 ? batchBins.join(', ') : '—'}
                      </td>
                      <td className="muted small nowrap">{formatShortTime(iqc.inwardedAt)}</td>
                      <td className="small">{iqc.inwardedBy || '—'}</td>
                      <td className="num nowrap">
                        <button
                          type="button"
                          className="btn btn-outline btn-xs"
                          onClick={() => setSelectedIqc(iqc)}
                        >
                          <Icon name="eye" size={13} /> View
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
