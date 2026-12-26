import { useCallback, useEffect, useState } from 'react';
import { orderBy } from 'firebase/firestore';
import { COLLECTIONS } from '../../../firebase/collections';
import { subscribeQuery } from '../../../firebase/realtime';
import { listPurchaseOrders, normalizePoRecord } from '../../../backend/services/poService';
import { createGrn, listGrns, normalizeGrnRecord } from '../../../backend/services/grnService';
import { sortDocsByNumberDesc } from '../../../backend/services/counterService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { canRoleAccess } from '../constants/roles';
import { canUserCost } from '../../../backend/services/accessControlService';
import { getCostingConfig } from '../../../backend/services/configService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatInr, formatUpdatedClock } from '../utils/formatters';
import Icon from '../components/Icon';

export default function GrnPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const canCreate = canRoleAccess(role, ['stores']);
  const showCost = canUserCost(profile);
  const [gstMode, setGstMode] = useState('recoverable');
  const [charges, setCharges] = useState('0');
  const [gst, setGst] = useState('0');
  const [freight, setFreight] = useState('0');

  const [grns, setGrns] = useState([]);
  const [openPos, setOpenPos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState('');
  const [error, setError] = useState('');

  const [search, setSearch] = useState('');
  const [selectedGrn, setSelectedGrn] = useState(null);

  const [showForm, setShowForm] = useState(false);
  const [selectedPoId, setSelectedPoId] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState('');
  const [notes, setNotes] = useState('');
  const [receiveLines, setReceiveLines] = useState([]);
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [grnRows, poRows, cfg] = await Promise.all([
        listGrns(),
        listPurchaseOrders(),
        getCostingConfig(),
      ]);
      setGstMode(cfg.gstMode || 'recoverable');
      setGrns(grnRows);
      setOpenPos(
        poRows.filter(
          (po) =>
            ['Open', 'Partly received', 'Received - replacement awaited', 'Pending', 'Partially Received'].includes(po.status) &&
            po.totalPendingQty > 0
        )
      );
      setLastUpdated(formatUpdatedClock());
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let grnReady = false;
    let poReady = false;

    const markReady = () => {
      if (grnReady && poReady) setLoading(false);
      setLastUpdated(formatUpdatedClock());
    };

    const unsubGrn = subscribeQuery(
      COLLECTIONS.GRN,
      [orderBy('createdAt', 'desc')],
      (rows) => {
        setGrns(sortDocsByNumberDesc(rows.map(normalizeGrnRecord), 'grnNumber'));
        grnReady = true;
        setError('');
        markReady();
      },
      (err) => {
        setError(formatFirebaseError(err));
        setLoading(false);
      }
    );

    const unsubPo = subscribeQuery(
      COLLECTIONS.PURCHASE_ORDERS,
      [orderBy('createdAt', 'desc')],
      (rows) => {
        setOpenPos(
          sortDocsByNumberDesc(
            rows
              .map(normalizePoRecord)
              .filter(
                (po) =>
                  !po.isTestData &&
                  ['Open', 'Partly received', 'Received - replacement awaited', 'Pending', 'Partially Received'].includes(po.status) &&
                  po.totalPendingQty > 0
              ),
            'poNumber'
          )
        );
        poReady = true;
        setError('');
        markReady();
      },
      (err) => {
        setError(formatFirebaseError(err));
        setLoading(false);
      }
    );

    return () => {
      unsubGrn();
      unsubPo();
    };
  }, []);

  function handleSelectPo(poId) {
    setSelectedPoId(poId);
    const po = openPos.find((p) => p.id === poId);
    if (!po) {
      setReceiveLines([]);
      return;
    }
    setReceiveLines(
      po.items
        .map((line) => {
          const pending = Math.max(0, line.orderedQty - line.receivedQty);
          return {
            itemCode: line.itemCode,
            description: line.description,
            uom: line.uom,
            orderedQty: line.orderedQty,
            alreadyReceived: line.receivedQty,
            pendingQty: pending,
            receiveNow: pending > 0 ? String(pending) : '0',
          };
        })
        .filter((l) => l.pendingQty > 0)
    );
  }

  function updateReceiveQty(itemCode, value) {
    setReceiveLines((prev) =>
      prev.map((l) => (l.itemCode === itemCode ? { ...l, receiveNow: value } : l))
    );
  }

  async function handleSubmitGrn(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const result = await createGrn(
        {
          poId: selectedPoId,
          invoiceNumber,
          invoiceDate,
          receivedLines: receiveLines,
          notes,
          charges: Number(charges || 0),
          gst: Number(gst || 0),
          freight: Number(freight || 0),
        },
        profile
      );
      showToast(
        `Created ${result.grnNumber} (${result.totalReceivedThisGrn} units). Raw stock NOT increased — awaiting IQC.`,
        'success'
      );
      setShowForm(false);
      setSelectedPoId('');
      setInvoiceNumber('');
      setInvoiceDate('');
      setNotes('');
      setReceiveLines([]);
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  const activePo = openPos.find((p) => p.id === selectedPoId);
  const filtered = grns.filter((g) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      (g.grnNumber || '').toLowerCase().includes(q) ||
      (g.poNumber || '').toLowerCase().includes(q) ||
      (g.supplierName || '').toLowerCase().includes(q) ||
      (g.invoiceNumber || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Receive vendor deliveries against open POs and generate sequential GRN numbers (
            <code>GR-0001</code>).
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
              <span>{showForm ? 'Close Form' : 'Create GRN'}</span>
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
          <strong>Core ERP Rule — GRN ≠ Available Stock:</strong> Creating a Goods Receipt Note
          updates the PO received quantity and puts the delivery in <strong>Pending IQC</strong>.
          It does <strong>NOT</strong> touch <code>rawStock</code> or <code>rawLog</code>. Stock
          only increases after Quality approves and Stores performs Raw Material Inward.
        </div>
      </div>

      {!canCreate && (
        <div className="info-callout">
          <Icon name="info" size={16} />
          <span>
            Read-only view for <strong>{role}</strong>. Only <strong>Stores</strong> or{' '}
            <strong>Admin</strong> can create Goods Receipt Notes.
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
              <h2>Receive Material Against Purchase Order</h2>
              <p className="muted small">
                Runs inside a Firestore transaction with <code>counters/GR</code> to prevent
                duplicate GRN numbers or over-receiving.
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmitGrn} className="stack-form">
            <div className="form-grid">
              <label className="field field-span-2">
                <span>Open Purchase Order *</span>
                <select
                  required
                  value={selectedPoId}
                  onChange={(e) => handleSelectPo(e.target.value)}
                >
                  <option value="">Select open PO...</option>
                  {openPos.map((po) => (
                    <option key={po.id} value={po.id}>
                      {po.poNumber} — {po.supplierName} (Pending: {po.totalPendingQty})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Supplier Invoice No. *</span>
                <input
                  type="text"
                  required
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  placeholder="e.g., INV-2026-441"
                />
              </label>
              <label className="field">
                <span>Invoice Date</span>
                <input
                  type="date"
                  value={invoiceDate}
                  onChange={(e) => setInvoiceDate(e.target.value)}
                />
              </label>
              <label className="field field-span-2">
                <span>Receipt Remarks (Optional)</span>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g., Boxes sealed, delivered at Gate 2"
                />
              </label>
              {showCost && (
                <>
                  <label className="field">
                    <span>Charges (₹)</span>
                    <input type="number" step="0.01" min="0" value={charges} onChange={(e) => setCharges(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>GST (₹) · Mode: {gstMode}</span>
                    <input type="number" step="0.01" min="0" value={gst} onChange={(e) => setGst(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Freight (₹)</span>
                    <input type="number" step="0.01" min="0" value={freight} onChange={(e) => setFreight(e.target.value)} />
                  </label>
                </>
              )}
            </div>

            {activePo && receiveLines.length > 0 && (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>SKU</th>
                      <th>Description</th>
                      <th className="num">Ordered</th>
                      <th className="num">Already Rcvd</th>
                      <th className="num">Pending</th>
                      <th className="num">Receive Now *</th>
                    </tr>
                  </thead>
                  <tbody>
                    {receiveLines.map((line) => (
                      <tr key={line.itemCode}>
                        <td><code className="code-pill">{line.itemCode}</code></td>
                        <td>{line.description}</td>
                        <td className="num">{line.orderedQty} {line.uom}</td>
                        <td className="num">{line.alreadyReceived} {line.uom}</td>
                        <td className="num"><strong>{line.pendingQty} {line.uom}</strong></td>
                        <td className="num">
                          <input
                            type="number"
                            className="qty-input"
                            min="0"
                            max={line.pendingQty}
                            step="1"
                            value={line.receiveNow}
                            onChange={(e) => updateReceiveQty(line.itemCode, e.target.value)}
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
                type="button"
                className="btn btn-outline"
                onClick={() => setShowForm(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={saving || !selectedPoId}
              >
                {saving ? 'Recording GRN...' : 'Record GRN (Send to IQC)'}
              </button>
            </div>
          </form>
        </section>
      )}

      {selectedGrn && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>
                <code className="code-pill">{selectedGrn.grnNumber}</code> — {selectedGrn.supplierName}
                <span
                  className={`badge ${
                    selectedGrn.iqcStatus === 'Completed' ? 'badge-emerald' : 'badge-amber'
                  }`}
                >
                  {selectedGrn.iqcStatus}
                </span>
              </h2>
              <p className="muted small">
                Against PO: <strong>{selectedGrn.poNumber}</strong> · Invoice:{' '}
                <strong>{selectedGrn.invoiceNumber}</strong> · Status:{' '}
                <strong>{selectedGrn.status}</strong> · Stock Impact:{' '}
                <strong>{selectedGrn.stockImpacted ? 'Yes (Inwarded)' : 'No'}</strong>
              </p>
            </div>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => setSelectedGrn(null)}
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
                  <th className="num">Received Qty</th>
                  <th>Line IQC Status</th>
                </tr>
              </thead>
              <tbody>
                {selectedGrn.items.map((l) => (
                  <tr key={l.itemCode}>
                    <td><code className="code-pill">{l.itemCode}</code></td>
                    <td>{l.description}</td>
                    <td className="num">{l.receivedQty} {l.uom}</td>
                    <td>
                      <span
                        className={`badge ${
                          l.iqcStatus === 'Completed'
                            ? 'badge-emerald'
                            : l.iqcStatus === 'Inspected'
                            ? 'badge-blue'
                            : 'badge-amber'
                        }`}
                      >
                        {l.iqcStatus || 'Pending IQC'}
                      </span>
                    </td>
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
              GRN History <span className="badge badge-slate">{filtered.length}</span>
            </h2>
            <p className="muted small">Tracks deliveries &amp; inspection status</p>
          </div>
          <input
            type="search"
            className="search-input"
            placeholder="Search GRN, PO, invoice..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>GRN No.</th>
                <th>PO No.</th>
                <th>Supplier</th>
                <th>Invoice No.</th>
                <th>Items</th>
                <th className="num">Total Qty</th>
                {showCost && <th className="num">Unit Cost (₹)</th>}
                {showCost && <th className="num">GRN Cost (₹)</th>}
                <th>IQC Status</th>
                <th>Stock Added?</th>
                <th className="num">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={showCost ? 11 : 9} className="table-empty">Loading GRNs...</td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={showCost ? 11 : 9} className="table-empty">No GRN records yet.</td>
                </tr>
              ) : (
                filtered.map((g) => (
                  <tr key={g.id}>
                    <td><code className="code-pill">{g.grnNumber}</code></td>
                    <td><code className="code-pill">{g.poNumber}</code></td>
                    <td>{g.supplierName}</td>
                    <td>{g.invoiceNumber}</td>
                    <td>
                      <div className="chip-list">
                        {g.items.map((l) => (
                          <span key={l.itemCode} className="badge badge-slate">
                            {l.itemCode} ({l.receivedQty})
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="num">{g.totalReceivedQty}</td>
                    {showCost && <td className="num">{formatInr(g.unitCost)}</td>}
                    {showCost && <td className="num">{formatInr(g.cost)}</td>}
                    <td>
                      <span
                        className={`badge ${
                          g.iqcStatus === 'Completed' ? 'badge-emerald' : 'badge-amber'
                        }`}
                      >
                        {g.iqcStatus}
                      </span>
                    </td>
                    <td>
                      <span className={`badge ${g.stockImpacted ? 'badge-emerald' : 'badge-slate'}`}>
                        {g.stockImpacted ? 'Yes' : 'No (Pending IQC/Inward)'}
                      </span>
                    </td>
                    <td className="num nowrap">
                      <button
                        type="button"
                        className="btn btn-outline btn-xs"
                        onClick={() => setSelectedGrn(g)}
                      >
                        <Icon name="eye" size={13} /> View
                      </button>
                    </td>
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
