import { useCallback, useEffect, useState } from 'react';
import { orderBy } from 'firebase/firestore';
import { COLLECTIONS } from '../../../firebase/collections';
import { subscribeQuery } from '../../../firebase/realtime';
import { listItems } from '../../../backend/services/itemService';
import { REJECTION_REASONS } from '../../../backend/services/iqcService';
import {
  approveMaterialReturn,
  createManualRejection,
  createReturnRequest,
  listRejections,
  rejectMaterialReturn,
  updateRejectionDisposition,
} from '../../../backend/services/rejectionService';
import { outwardFromRejected } from '../../../backend/services/returnsService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { sortDocsByNumberDesc } from '../../../backend/services/counterService';
import { hasModeAccess } from '../../../backend/services/accessControlService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatUpdatedClock } from '../utils/formatters';
import Icon from '../components/Icon';

function statusBadge(status) {
  if (status === 'Approved' || status === 'Returned to Vendor') return 'badge-emerald';
  if (status === 'Pending Approval' || status === 'Open') return 'badge-amber';
  if (status === 'Rejected' || status === 'Disposed') return 'badge-rose';
  return 'badge-slate';
}

export default function RejectionsPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const canLogRejection = role !== 'accounts' && hasModeAccess(profile, ['Rejections', 'IQC', 'Admin']);
  const canRequestReturn =
    role !== 'accounts' && hasModeAccess(profile, ['Order Returns', 'Rejections', 'Admin']);
  const canApproveReturn = role !== 'accounts' && hasModeAccess(profile, ['Approvals', 'Admin']);

  const [tab, setTab] = useState('rejections');
  const [records, setRecords] = useState([]);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState('');
  const [error, setError] = useState('');

  const [showRejForm, setShowRejForm] = useState(false);
  const [rejForm, setRejForm] = useState({
    itemCode: '',
    qty: '1',
    reason: REJECTION_REASONS[0],
    referenceDoc: '',
  });

  const [showRetForm, setShowRetForm] = useState(false);
  const [retForm, setRetForm] = useState({
    itemCode: '',
    qty: '1',
    batch: '',
    bin: 'A-01',
    woNumber: '',
    reason: '',
  });

  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [rejRows, itemRows] = await Promise.all([listRejections(), listItems()]);
      setRecords(rejRows);
      setItems(itemRows.filter((i) => i.category !== 'Finished Goods'));
      setLastUpdated(formatUpdatedClock());
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let rejReady = false;
    let itemReady = false;

    const markReady = () => {
      if (rejReady && itemReady) setLoading(false);
      setLastUpdated(formatUpdatedClock());
    };

    const unsubRej = subscribeQuery(
      COLLECTIONS.REJECTIONS,
      [orderBy('createdAt', 'desc')],
      (rows) => {
        setRecords(
          sortDocsByNumberDesc(rows, (r) => r.returnNumber || r.rejectionNumber || r.id)
        );
        rejReady = true;
        setError('');
        markReady();
      },
      (err) => {
        setError(formatFirebaseError(err));
        setLoading(false);
      }
    );

    const unsubItems = subscribeQuery(
      COLLECTIONS.ITEMS,
      [orderBy('code', 'asc')],
      (rows) => {
        setItems(rows.filter((i) => !i.isTestData && i.category !== 'Finished Goods'));
        itemReady = true;
        setError('');
        markReady();
      },
      (err) => {
        setError(formatFirebaseError(err));
        setLoading(false);
      }
    );

    return () => {
      unsubRej();
      unsubItems();
    };
  }, []);

  async function handleCreateRejection(e) {
    e.preventDefault();
    const item = items.find((i) => i.code === rejForm.itemCode);
    setSaving(true);
    try {
      const num = await createManualRejection({ ...rejForm, item }, profile);
      showToast(`Logged rejection ${num}.`, 'success');
      setShowRejForm(false);
      setRejForm({ itemCode: '', qty: '1', reason: REJECTION_REASONS[0], referenceDoc: '' });
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateReturn(e) {
    e.preventDefault();
    const item = items.find((i) => i.code === retForm.itemCode);
    setSaving(true);
    try {
      const num = await createReturnRequest({ ...retForm, item }, profile);
      showToast(`${num} submitted for approval. Stock will NOT change until approved.`, 'success');
      setShowRetForm(false);
      setRetForm({ itemCode: '', qty: '1', batch: '', bin: 'A-01', woNumber: '', reason: '' });
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleDisposition(rej, nextStatus) {
    try {
      await updateRejectionDisposition(rej, nextStatus, `Marked ${nextStatus}`, profile);
      showToast(`${rej.rejectionNumber} updated to ${nextStatus}.`, 'success');
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleApproveReturn(ret) {
    try {
      await approveMaterialReturn(ret, profile);
      showToast(
        `Approved ${ret.rejectionNumber}: +${ret.qty} ${ret.uom} added to rawStock & rawLog.`,
        'success'
      );
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleRejectReturn(ret) {
    try {
      await rejectMaterialReturn(ret, 'Rejected during inspection', profile);
      showToast(`Declined ${ret.rejectionNumber}. Stock unchanged.`, 'info');
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  const rejectionRows = records.filter((r) => r.sourceType !== 'Material Return');
  const returnRows = records.filter((r) => r.sourceType === 'Material Return');

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Track IQC-rejected raw materials and manage approval-based returns of unused issued
            materials (Rule #7).
          </p>
        </div>
        <div className="toolbar-actions">
          {tab === 'rejections' && canLogRejection && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowRejForm((v) => !v)}
            >
              <Icon name="plus" size={16} />
              <span>Log Rejection</span>
            </button>
          )}
          {tab === 'returns' && canRequestReturn && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowRetForm((v) => !v)}
            >
              <Icon name="plus" size={16} />
              <span>Request Material Return</span>
            </button>
          )}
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
          className={`tab-btn ${tab === 'rejections' ? 'active' : ''}`}
          onClick={() => setTab('rejections')}
        >
          Rejections ({rejectionRows.length})
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'returns' ? 'active' : ''}`}
          onClick={() => setTab('returns')}
        >
          Material Return Approvals ({returnRows.length})
        </button>
      </div>

      {error && (
        <div className="alert-banner alert-danger" role="alert">
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      )}

      {tab === 'rejections' && (
        <>
          {showRejForm && (
            <section className="panel">
              <div className="panel-header">
                <h2>Log Manual Rejection</h2>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setShowRejForm(false)}
                >
                  Cancel
                </button>
              </div>
              <form onSubmit={handleCreateRejection} className="form-grid">
                <label className="field">
                  <span>SKU *</span>
                  <select
                    required
                    value={rejForm.itemCode}
                    onChange={(e) => setRejForm({ ...rejForm, itemCode: e.target.value })}
                  >
                    <option value="">Select item...</option>
                    {items.map((it) => (
                      <option key={it.code} value={it.code}>
                        {it.code} — {it.description}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Quantity *</span>
                  <input
                    type="number"
                    min="1"
                    required
                    value={rejForm.qty}
                    onChange={(e) => setRejForm({ ...rejForm, qty: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>Reference Doc (Optional)</span>
                  <input
                    type="text"
                    value={rejForm.referenceDoc}
                    onChange={(e) => setRejForm({ ...rejForm, referenceDoc: e.target.value })}
                    placeholder="e.g., GR-0001 or WO-0001"
                  />
                </label>
                <label className="field field-span-full">
                  <span>Rejection Reason *</span>
                  <select
                    value={rejForm.reason}
                    onChange={(e) => setRejForm({ ...rejForm, reason: e.target.value })}
                  >
                    {REJECTION_REASONS.map((r) => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </select>
                </label>
                <div className="form-actions field-span-full">
                  <button type="submit" className="btn btn-primary" disabled={saving}>
                    {saving ? 'Saving...' : 'Save Rejection Record'}
                  </button>
                </div>
              </form>
            </section>
          )}

          <section className="panel">
            <div className="panel-header">
              <h2>Rejected Materials Register</h2>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Ref No.</th>
                    <th>Source / Location</th>
                    <th>SKU</th>
                    <th className="num">Qty / Active Bal</th>
                    <th>Reason</th>
                    <th>Segments Outward</th>
                    <th>Status</th>
                    {canLogRejection && <th className="num">Disposition / Outward</th>}
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={canLogRejection ? 8 : 7} className="table-empty">Loading...</td>
                    </tr>
                  ) : rejectionRows.length === 0 ? (
                    <tr>
                      <td colSpan={canLogRejection ? 8 : 7} className="table-empty">
                        No rejected materials recorded yet.
                      </td>
                    </tr>
                  ) : (
                    rejectionRows.map((r) => {
                      const activeBal = Number(r.activeBalance ?? r.qty ?? 0);
                      const segs = Array.isArray(r.outwardSegments) ? r.outwardSegments : [];
                      return (
                      <tr key={r.id}>
                        <td><code className="code-pill">{r.rejectionNumber || r.id}</code></td>
                        <td>
                          <span className="badge badge-slate">{r.sourceType || r.location}</span>
                          <div className="muted small">{r.reference || r.iqcNumber || r.grnNumber || '—'}</div>
                        </td>
                        <td><code className="code-pill">{r.itemCode}</code></td>
                        <td className="num">
                          <strong>{activeBal}</strong> / {r.qty} {r.uom}
                        </td>
                        <td>{r.reason}</td>
                        <td className="small">
                          {segs.length === 0
                            ? '0 segments'
                            : segs.map((s) => `${s.qty} → ${s.recipient}`).join('; ')}
                        </td>
                        <td><span className={`badge ${statusBadge(r.status)}`}>{r.status}</span></td>
                        {canLogRejection && (
                          <td className="num nowrap">
                            {activeBal > 0 ? (
                              <div className="row-actions">
                                <button
                                  type="button"
                                  className="btn btn-primary btn-xs"
                                  onClick={async () => {
                                    const qStr = window.prompt(
                                      `Outward from rejected activeBalance (max ${activeBal}):`,
                                      String(activeBal)
                                    );
                                    if (!qStr) return;
                                    const who = window.prompt('Who took it (recipient/scrap vendor)?', 'Supplier Return');
                                    if (!who) return;
                                    try {
                                      await outwardFromRejected(
                                        { rejId: r.id, qty: Number(qStr), recipient: who },
                                        profile
                                      );
                                      showToast(`Recorded outward segment for ${r.id} (row retained).`, 'success');
                                    } catch (err) {
                                      showToast(formatFirebaseError(err), 'error');
                                    }
                                  }}
                                >
                                  Outward Segment
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-outline btn-xs"
                                  onClick={() => handleDisposition(r, 'Disposed')}
                                >
                                  Dispose
                                </button>
                              </div>
                            ) : (
                              <span className="muted small">Bal 0 (Closed)</span>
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
        </>
      )}

      {tab === 'returns' && (
        <>
          <div className="alert-banner alert-info">
            <Icon name="info" size={18} />
            <div>
              <strong>Rule #7 — Approval Required:</strong> Submitting a return request does{' '}
              <strong>NOT</strong> change stock. Once approved by <strong>Stores</strong> or{' '}
              <strong>Admin</strong>, an atomic transaction credits <code>rawStock</code> and writes
              a <code>RETURN</code> entry in <code>rawLog</code>.
            </div>
          </div>

          {showRetForm && (
            <section className="panel">
              <div className="panel-header">
                <h2>Request Unused Material Return</h2>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setShowRetForm(false)}
                >
                  Cancel
                </button>
              </div>
              <form onSubmit={handleCreateReturn} className="form-grid">
                <label className="field">
                  <span>SKU *</span>
                  <select
                    required
                    value={retForm.itemCode}
                    onChange={(e) => setRetForm({ ...retForm, itemCode: e.target.value })}
                  >
                    <option value="">Select item...</option>
                    {items.map((it) => (
                      <option key={it.code} value={it.code}>
                        {it.code} — {it.description}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Quantity *</span>
                  <input
                    type="number"
                    min="1"
                    required
                    value={retForm.qty}
                    onChange={(e) => setRetForm({ ...retForm, qty: e.target.value })}
                  />
                </label>
                <label className="field">
                  <span>Work Order Ref (Optional)</span>
                  <input
                    type="text"
                    value={retForm.woNumber}
                    onChange={(e) => setRetForm({ ...retForm, woNumber: e.target.value })}
                    placeholder="e.g., WO-0001"
                  />
                </label>
                <label className="field">
                  <span>Batch Number *</span>
                  <input
                    type="text"
                    required
                    value={retForm.batch}
                    onChange={(e) => setRetForm({ ...retForm, batch: e.target.value.toUpperCase() })}
                    placeholder="e.g., B-CEL-101"
                  />
                </label>
                <label className="field">
                  <span>Return to Bin *</span>
                  <input
                    type="text"
                    required
                    value={retForm.bin}
                    onChange={(e) => setRetForm({ ...retForm, bin: e.target.value.toUpperCase() })}
                    placeholder="e.g., A-01"
                  />
                </label>
                <label className="field">
                  <span>Reason *</span>
                  <input
                    type="text"
                    required
                    value={retForm.reason}
                    onChange={(e) => setRetForm({ ...retForm, reason: e.target.value })}
                    placeholder="e.g., Excess issued for WO-0001"
                  />
                </label>
                <div className="form-actions field-span-full">
                  <button type="submit" className="btn btn-primary" disabled={saving}>
                    {saving ? 'Submitting...' : 'Submit for Approval'}
                  </button>
                </div>
              </form>
            </section>
          )}

          <section className="panel">
            <div className="panel-header">
              <h2>Material Return Approval Queue</h2>
            </div>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Return No.</th>
                    <th>SKU</th>
                    <th className="num">Qty</th>
                    <th>Batch / Bin</th>
                    <th>Reason</th>
                    <th>Status</th>
                    {canApproveReturn && <th className="num">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={canApproveReturn ? 7 : 6} className="table-empty">Loading...</td>
                    </tr>
                  ) : returnRows.length === 0 ? (
                    <tr>
                      <td colSpan={canApproveReturn ? 7 : 6} className="table-empty">
                        No unused material return requests yet.
                      </td>
                    </tr>
                  ) : (
                    returnRows.map((r) => (
                      <tr key={r.id}>
                        <td><code className="code-pill">{r.rejectionNumber || r.id}</code></td>
                        <td><code className="code-pill">{r.itemCode}</code></td>
                        <td className="num">{r.qty} {r.uom}</td>
                        <td className="small"><code>{r.batch}</code> / <code>{r.bin}</code></td>
                        <td>{r.reason}</td>
                        <td><span className={`badge ${statusBadge(r.status)}`}>{r.status}</span></td>
                        {canApproveReturn && (
                          <td className="num nowrap">
                            {r.status === 'Pending Approval' ? (
                              <div className="row-actions">
                                <button
                                  type="button"
                                  className="btn btn-primary btn-xs"
                                  onClick={() => handleApproveReturn(r)}
                                >
                                  Approve (+Stock)
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-outline btn-xs"
                                  onClick={() => handleRejectReturn(r)}
                                >
                                  Reject
                                </button>
                              </div>
                            ) : (
                              <span className="muted small">
                                {r.stockImpacted ? 'Stock Credited' : 'No Stock Change'}
                              </span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
