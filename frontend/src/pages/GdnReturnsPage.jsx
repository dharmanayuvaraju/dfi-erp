import { useCallback, useEffect, useState } from 'react';
import {
  createGdnReturnRequest,
  listGdnReturns,
} from '../../../backend/services/returnsService';
import { listGdns } from '../../../backend/services/dispatchService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatShortTime } from '../utils/formatters';
import Icon from '../components/Icon';

export default function GdnReturnsPage() {
  const { profile } = useAuth();
  const { showToast } = useToast();

  const [gdns, setGdns] = useState([]);
  const [gdnReturns, setGdnReturns] = useState([]);
  const [gdnId, setGdnId] = useState('');
  const [lineId, setLineId] = useState('');
  const [type, setType] = useState('Return');
  const [selectedSerials, setSelectedSerials] = useState([]);
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [gRows, rRows] = await Promise.all([listGdns(), listGdnReturns()]);
      setGdns(gRows);
      setGdnReturns(rRows);
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([listGdns(), listGdnReturns()])
      .then(([gRows, rRows]) => {
        if (!active) return;
        setGdns(gRows);
        setGdnReturns(rRows);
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

  const activeGdn = gdns.find((g) => g.id === gdnId) || null;
  const gdnLines = activeGdn
    ? (Array.isArray(activeGdn.lines) && activeGdn.lines.length > 0
        ? activeGdn.lines
        : [
            {
              lineId: `${activeGdn.gdnNumber || activeGdn.id}-L1`,
              itemCode: activeGdn.itemCode,
              qty: activeGdn.dispatchedQty,
              serialNumbers: activeGdn.serialNumbers || [],
            },
          ])
    : [];
  const activeLine = gdnLines.find((l) => l.lineId === lineId) || gdnLines[0] || null;
  const lineSerials = activeLine?.serialNumbers || activeGdn?.serialNumbers || [];

  function toggleSerial(ser) {
    setSelectedSerials((prev) =>
      prev.includes(ser) ? prev.filter((s) => s !== ser) : [...prev, ser]
    );
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const created = await createGdnReturnRequest(
        {
          gdnId,
          lineId: activeLine?.lineId || `${gdnId}-L1`,
          type,
          serialNumbers: selectedSerials,
          reason,
        },
        profile
      );
      showToast(
        `Created Pending GDN ${type} (${created.gdnReturnNumber}). Stock updates only upon approval.`,
        'success'
      );
      setSelectedSerials([]);
      setReason('');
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
          <h2>GDN Returns, Recalls &amp; Cancellations</h2>
          <p className="muted">
            Select a GDN line (`GD-NNNN-Ln`) and serials. Approval moves `fgStock` UP (`fgLog IN` ref GDN) and sets `fgRetesting` back to IN.
          </p>
        </div>
      </div>

      <div className="info-callout">
        <Icon name="info" size={16} />
        <span>
          <strong>Pending requests reserve nothing:</strong> Two pending requests naming the same serial can both be raised; the second will fail on approval.
        </span>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      <section className="panel">
        <form onSubmit={handleSubmit}>
          <div className="form-grid-3">
            <div className="form-group">
              <label>GDN Document</label>
              <select
                value={gdnId}
                onChange={(e) => {
                  const id = e.target.value;
                  setGdnId(id);
                  setLineId(`${id}-L1`);
                  setSelectedSerials([]);
                }}
                required
              >
                <option value="">-- Select GDN --</option>
                {gdns.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.gdnNumber || g.id} · {g.customerName} · {g.itemCode} × {g.dispatchedQty} ({g.status})
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label>GDN Line</label>
              <select value={activeLine?.lineId || ''} onChange={(e) => setLineId(e.target.value)}>
                {gdnLines.map((l) => (
                  <option key={l.lineId} value={l.lineId}>
                    {l.lineId} · {l.itemCode} ({l.qty} dispatched, ret {l.returnedQty || 0})
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label>Request Type</label>
              <select value={type} onChange={(e) => setType(e.target.value)}>
                <option value="Return">Return (Part returned)</option>
                <option value="Recall">Recall (Part recalled)</option>
                <option value="Cancel">Cancel Delivery (Cancelled)</option>
              </select>
            </div>
          </div>

          {lineSerials.length > 0 && (
            <div className="form-group" style={{ marginTop: 12 }}>
              <label>Select Dispatched Serial(s) ({selectedSerials.length} chosen)</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
                {lineSerials.map((ser) => (
                  <label key={ser} className="checkbox-pill">
                    <input
                      type="checkbox"
                      checked={selectedSerials.includes(ser)}
                      onChange={() => toggleSerial(ser)}
                    />
                    <code>{ser}</code>
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="form-group" style={{ marginTop: 12 }}>
            <label>Return / Recall Reason</label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Customer transit return / field recall..."
              required
            />
          </div>

          <div className="form-actions" style={{ marginTop: 12 }}>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={saving || !gdnId || selectedSerials.length === 0}
            >
              Submit Pending GDN {type}
            </button>
          </div>
        </form>
      </section>

      <section className="panel">
        <h3>GDN Return / Recall Requests ({gdnReturns.length})</h3>
        {loading ? (
          <p className="muted">Loading GDN return requests...</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Ref</th>
                  <th>GDN / Line</th>
                  <th>Type</th>
                  <th>Serials</th>
                  <th>Reason</th>
                  <th>Status</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {gdnReturns.map((r) => (
                  <tr key={r.id}>
                    <td><code>{r.gdnReturnNumber || r.id}</code></td>
                    <td><strong>{r.gdnId}</strong> / <code>{r.lineId}</code></td>
                    <td>{r.type}</td>
                    <td><code>{(r.serialNumbers || []).join(', ')}</code></td>
                    <td>{r.reason}</td>
                    <td>
                      <span className={`badge ${r.status === 'Approved' ? 'badge-emerald' : r.status === 'Rejected' ? 'badge-rose' : 'badge-amber'}`}>
                        {r.status}
                      </span>
                    </td>
                    <td>{formatShortTime(r.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
