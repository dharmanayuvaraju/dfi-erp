import { useCallback, useEffect, useState } from 'react';
import {
  decideGdnReturn,
  decideOrderReturn,
  listGdnReturns,
  listOrderReturns,
} from '../../../backend/services/returnsService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatShortTime } from '../utils/formatters';
import Icon from '../components/Icon';

export default function ApprovalsPage() {
  const { profile } = useAuth();
  const { showToast } = useToast();

  const [orderReturns, setOrderReturns] = useState([]);
  const [gdnReturns, setGdnReturns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [ord, gdn] = await Promise.all([listOrderReturns(), listGdnReturns()]);
      setOrderReturns(ord);
      setGdnReturns(gdn);
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([listOrderReturns(), listGdnReturns()])
      .then(([ord, gdn]) => {
        if (!active) return;
        setOrderReturns(ord);
        setGdnReturns(gdn);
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

  async function handleOrderDecision(ret, decision) {
    setBusyId(ret.id);
    try {
      await decideOrderReturn({ returnId: ret.id, decision }, profile);
      showToast(`${ret.returnNumber || ret.id} ${decision}.`, 'success');
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusyId('');
    }
  }

  async function handleGdnDecision(ret, decision) {
    setBusyId(ret.id);
    try {
      await decideGdnReturn({ gdnReturnId: ret.id, decision }, profile);
      showToast(`${ret.gdnReturnNumber || ret.id} ${decision}.`, 'success');
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusyId('');
    }
  }

  const pendingOrder = orderReturns.filter((r) => r.status === 'Pending');
  const pendingGdn = gdnReturns.filter((r) => r.status === 'Pending');

  return (
    <div className="page-stack">
      <div className="page-header">
        <div>
          <h2>Approvals Inbox — Order Returns &amp; GDN Returns</h2>
          <p className="muted">
            Only approval moves stock. Excess returns credit stock; Rejection returns close the rejected register only; GDN returns restore serials.
          </p>
        </div>
        <button type="button" className="btn btn-outline btn-sm" onClick={loadAll}>
          <Icon name="refresh" size={14} /> Refresh
        </button>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      <section className="panel">
        <h3>Pending Order Returns ({pendingOrder.length})</h3>
        {loading ? (
          <p className="muted">Loading pending approvals...</p>
        ) : pendingOrder.length === 0 ? (
          <p className="muted">No pending Order Return requests.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Return ID</th>
                  <th>Kind</th>
                  <th>SKU</th>
                  <th>Qty</th>
                  <th>Reason</th>
                  <th>Created</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {pendingOrder.map((r) => (
                  <tr key={r.id}>
                    <td><code>{r.returnNumber || r.id}</code></td>
                    <td>
                      <span className={`badge ${r.kind === 'Excess' ? 'badge-emerald' : 'badge-amber'}`}>
                        {r.kind}
                      </span>
                    </td>
                    <td><strong>{r.itemCode}</strong></td>
                    <td>{r.qty} {r.uom}</td>
                    <td>{r.reason}</td>
                    <td>{formatShortTime(r.createdAt)}</td>
                    <td style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busyId === r.id}
                        onClick={() => handleOrderDecision(r, 'Approved')}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={busyId === r.id}
                        onClick={() => handleOrderDecision(r, 'Rejected')}
                      >
                        Reject
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <h3>Pending GDN Return / Recall Requests ({pendingGdn.length})</h3>
        {pendingGdn.length === 0 ? (
          <p className="muted">No pending GDN return requests.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>GDN / Line</th>
                  <th>Type</th>
                  <th>Serials</th>
                  <th>Reason</th>
                  <th>Created</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {pendingGdn.map((r) => (
                  <tr key={r.id}>
                    <td><code>{r.gdnReturnNumber || r.id}</code></td>
                    <td><strong>{r.gdnId}</strong> / <code>{r.lineId}</code></td>
                    <td>{r.type}</td>
                    <td><code>{(r.serialNumbers || []).join(', ')}</code></td>
                    <td>{r.reason}</td>
                    <td>{formatShortTime(r.createdAt)}</td>
                    <td style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={busyId === r.id}
                        onClick={() => handleGdnDecision(r, 'Approved')}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        disabled={busyId === r.id}
                        onClick={() => handleGdnDecision(r, 'Rejected')}
                      >
                        Reject
                      </button>
                    </td>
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
