import { useCallback, useEffect, useState } from 'react';
import {
  createOrderReturnRequest,
  listOrderReturns,
  listRejectedRegister,
} from '../../../backend/services/returnsService';
import { listRawStock } from '../../../backend/services/inventoryService';
import { listWorkOrders } from '../../../backend/services/productionService';
import { listItems } from '../../../backend/services/itemService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatShortTime } from '../utils/formatters';
import Icon from '../components/Icon';

export default function OrderReturnsPage() {
  const { profile } = useAuth();
  const { showToast } = useToast();

  const [kind, setKind] = useState('Excess');
  const [woNumber, setWoNumber] = useState('');
  const [itemCode, setItemCode] = useState('');
  const [lotId, setLotId] = useState('');
  const [rejId, setRejId] = useState('');
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const [returnsList, setReturnsList] = useState([]);
  const [workOrders, setWorkOrders] = useState([]);
  const [rawStock, setRawStock] = useState([]);
  const [rejectedList, setRejectedList] = useState([]);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [ret, wos, rs, rej, it] = await Promise.all([
        listOrderReturns(),
        listWorkOrders(),
        listRawStock(),
        listRejectedRegister(),
        listItems(),
      ]);
      setReturnsList(ret);
      setWorkOrders(wos);
      setRawStock(rs);
      setRejectedList(rej.filter((r) => Number(r.activeBalance || 0) > 0));
      setItems(it);
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      listOrderReturns(),
      listWorkOrders(),
      listRawStock(),
      listRejectedRegister(),
      listItems(),
    ])
      .then(([ret, wos, rs, rej, it]) => {
        if (!active) return;
        setReturnsList(ret);
        setWorkOrders(wos);
        setRawStock(rs);
        setRejectedList(rej.filter((r) => Number(r.activeBalance || 0) > 0));
        setItems(it);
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

  async function handleSubmit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const selectedLot = rawStock.find((l) => l.id === lotId);
      const chosenItemCode = selectedLot?.itemCode || itemCode;
      const itemObj = items.find((i) => i.code === chosenItemCode);

      const created = await createOrderReturnRequest(
        {
          kind,
          woNumber,
          itemCode: chosenItemCode,
          description: itemObj?.description || chosenItemCode,
          uom: itemObj?.uom || 'NOS',
          lotId: kind === 'Excess' ? lotId : '',
          bin: selectedLot?.bin || '',
          grnNumber: selectedLot?.grnNumber || selectedLot?.sourceGrn || '',
          rejId: kind === 'Rejection' ? rejId : '',
          qty: Number(qty),
          reason,
        },
        profile
      );
      showToast(
        `Raised ${kind} MR Return ${created.returnNumber} (Pending approval — no stock moved yet).`,
        'success'
      );
      setQty('');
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
          <h2>Return (MR) — Excess vs Rejection</h2>
          <p className="muted">
            Excess Approved adds stock back (ledger IN); Rejection Approved closes rejected rows with zero stock movement.
          </p>
        </div>
      </div>

      <div className="info-callout">
        <Icon name="info" size={16} />
        <span>
          <strong>Pending requests reserve nothing:</strong> Only approval moves stock, so two pending requests for the same lot or serial can both be raised and the second fails at approval.
        </span>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      <section className="panel">
        <form onSubmit={handleSubmit}>
          <div className="form-grid-3">
            <div className="form-group">
              <label>Return Kind (Required)</label>
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="Excess">Excess Return (Adds stock back on approval)</option>
                <option value="Rejection">Rejection Return (Closes rejected row — NO stock move)</option>
              </select>
            </div>
            <div className="form-group">
              <label>Work Order</label>
              <select value={woNumber} onChange={(e) => setWoNumber(e.target.value)}>
                <option value="">-- Optional WO Ref --</option>
                {workOrders.map((w) => (
                  <option key={w.id} value={w.woNumber || w.id}>
                    {w.woNumber || w.id} · {w.finishedProductCode} ({w.status})
                  </option>
                ))}
              </select>
            </div>
            {kind === 'Excess' ? (
              <div className="form-group">
                <label>Target Raw Stock Lot (`item~grn~bin`)</label>
                <select value={lotId} onChange={(e) => setLotId(e.target.value)} required>
                  <option value="">-- Select Lot --</option>
                  {rawStock.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.id} (Current: {l.qty} {l.uom})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="form-group">
                <label>Open Rejected Record (`rejected`)</label>
                <select
                  value={rejId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setRejId(id);
                    const found = rejectedList.find((r) => r.id === id);
                    if (found) setItemCode(found.itemCode);
                  }}
                >
                  <option value="">-- Select or Log New --</option>
                  {rejectedList.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.id} · {r.itemCode} (Active Bal: {r.activeBalance})
                    </option>
                  ))}
                </select>
              </div>
            )}
            {kind === 'Rejection' && !rejId && (
              <div className="form-group">
                <label>SKU</label>
                <select value={itemCode} onChange={(e) => setItemCode(e.target.value)} required>
                  <option value="">-- Select Item --</option>
                  {items.map((i) => (
                    <option key={i.id} value={i.code}>{i.code} · {i.description}</option>
                  ))}
                </select>
              </div>
            )}
            <div className="form-group">
              <label>Quantity</label>
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                required
              />
            </div>
            <div className="form-group">
              <label>Reason</label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Unused leftovers / shop floor damage..."
                required
              />
            </div>
          </div>
          <div className="form-actions" style={{ marginTop: 12 }}>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              Raise {kind} Return (Pending)
            </button>
          </div>
        </form>
      </section>

      <section className="panel">
        <h3>Order Returns History ({returnsList.length})</h3>
        {loading ? (
          <p className="muted">Loading returns...</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Return No</th>
                  <th>Kind</th>
                  <th>WO Ref</th>
                  <th>SKU</th>
                  <th>Qty</th>
                  <th>Reason</th>
                  <th>Status</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {returnsList.map((r) => (
                  <tr key={r.id}>
                    <td><code>{r.returnNumber || r.id}</code></td>
                    <td>
                      <span className={`badge ${r.kind === 'Excess' ? 'badge-emerald' : 'badge-amber'}`}>
                        {r.kind}
                      </span>
                    </td>
                    <td>{r.woNumber || '—'}</td>
                    <td><strong>{r.itemCode}</strong></td>
                    <td>{r.qty} {r.uom}</td>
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
