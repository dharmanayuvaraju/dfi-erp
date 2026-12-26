import { useCallback, useEffect, useState } from 'react';
import { listItems } from '../../../backend/services/itemService';
import { listSuppliers } from '../../../backend/services/supplierService';
import {
  cancelPurchaseOrder,
  createPurchaseOrder,
  listPurchaseOrders,
} from '../../../backend/services/poService';
import {
  deleteTestDocument,
  toggleTestDataFlag,
} from '../../../backend/services/testDataService';
import { COLLECTIONS } from '../../../firebase/collections';
import { formatFirebaseError } from '../../../backend/services/authService';
import { canUserCost, hasModeAccess } from '../../../backend/services/accessControlService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatInr } from '../utils/formatters';
import ConfirmDialog from '../components/ConfirmDialog';
import Icon from '../components/Icon';

function statusBadge(status) {
  if (status === 'Received' || status === 'Completed') return 'badge-emerald';
  if (status === 'Partly received' || status === 'Partially Received' || status === 'Received - replacement awaited') return 'badge-blue';
  if (status === 'Cancelled' || status === 'Short-closed') return 'badge-rose';
  return 'badge-amber';
}

function makeEmptyLine() {
  return { itemCode: '', orderedQty: '10', rate: '' };
}

export default function ProcurementPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const canCreate = role !== 'accounts' && hasModeAccess(profile, ['Procurement', 'Admin']);
  const showCost = canUserCost(profile);

  const [orders, setOrders] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [showTestData, setShowTestData] = useState(false);
  const [selectedPo, setSelectedPo] = useState(null);
  const [cancelTarget, setCancelTarget] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const [showForm, setShowForm] = useState(false);
  const [supplierCode, setSupplierCode] = useState('');
  const [expectedDate, setExpectedDate] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState([makeEmptyLine()]);
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [poRows, supRows, itemRows] = await Promise.all([
        listPurchaseOrders(),
        listSuppliers(),
        listItems(),
      ]);
      setOrders(poRows);
      setSuppliers(supRows.filter((s) => s.active !== false && !s.isTestData));
      setItems(
        itemRows.filter(
          (i) => i.active !== false && !i.isTestData && i.category !== 'Finished Goods'
        )
      );
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([listPurchaseOrders(), listSuppliers(), listItems()])
      .then(([poRows, supRows, itemRows]) => {
        if (!active) return;
        setOrders(poRows);
        setSuppliers(supRows.filter((s) => s.active !== false && !s.isTestData));
        setItems(
          itemRows.filter(
            (i) => i.active !== false && !i.isTestData && i.category !== 'Finished Goods'
          )
        );
        setError('');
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

  function updateLine(idx, patch) {
    setLines((prev) =>
      prev.map((line, i) => {
        if (i !== idx) return line;
        const next = { ...line, ...patch };
        if (patch.itemCode !== undefined) {
          const item = items.find((it) => it.code === patch.itemCode);
          if (item) {
            next.rate = String(item.unitCost ?? 0);
          }
        }
        return next;
      })
    );
  }

  function addLine() {
    setLines((prev) => [...prev, makeEmptyLine()]);
  }

  function removeLine(idx) {
    setLines((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));
  }

  const draftTotal = lines.reduce((sum, l) => {
    const qty = Number(l.orderedQty || 0);
    const rate = Number(l.rate || 0);
    return sum + (Number.isNaN(qty * rate) ? 0 : qty * rate);
  }, 0);

  async function handleCreatePo(e) {
    e.preventDefault();
    const supplier = suppliers.find((s) => s.code === supplierCode);
    const enrichedLines = lines.map((l) => {
      const item = items.find((it) => it.code === l.itemCode);
      return {
        itemCode: l.itemCode,
        description: item?.description || l.itemCode,
        uom: item?.uom || 'NOS',
        orderedQty: l.orderedQty,
        rate: l.rate,
      };
    });

    setSaving(true);
    try {
      const poNumber = await createPurchaseOrder(
        { supplier, lines: enrichedLines, expectedDate, notes },
        profile
      );
      showToast(`Created Purchase Order ${poNumber}.`, 'success');
      setShowForm(false);
      setSupplierCode('');
      setExpectedDate('');
      setNotes('');
      setLines([makeEmptyLine()]);
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmCancel() {
    if (!cancelTarget) return;
    try {
      await cancelPurchaseOrder(cancelTarget, 'Cancelled from Procurement page', profile);
      showToast(`Cancelled ${cancelTarget.poNumber}.`, 'success');
      setCancelTarget(null);
      if (selectedPo?.id === cancelTarget.id) setSelectedPo(null);
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleTogglePoTest(po) {
    try {
      const nextFlag = await toggleTestDataFlag(
        {
          collectionName: COLLECTIONS.PURCHASE_ORDERS,
          docId: po.id,
          label: po.poNumber || po.id,
          isTestData: !po.isTestData,
        },
        profile
      );
      showToast(
        `${po.poNumber} ${nextFlag ? 'marked as Test Data (excluded from totals)' : 'restored'}.`,
        'success'
      );
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleConfirmDeleteTest() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await deleteTestDocument(
        {
          collectionName: COLLECTIONS.PURCHASE_ORDERS,
          docId: target.id,
          label: target.poNumber || target.id,
        },
        profile
      );
      showToast(`Deleted test order ${target.poNumber}.`, 'success');
      if (selectedPo?.id === target.id) setSelectedPo(null);
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  const nonTestTotalSpend = orders
    .filter((po) => !po.isTestData && po.status !== 'Cancelled')
    .reduce((sum, po) => sum + Number(po.totalAmount || 0), 0);

  const filtered = orders.filter((po) => {
    if (!showTestData && po.isTestData) return false;
    if (statusFilter !== 'All' && po.status !== statusFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      (po.poNumber || '').toLowerCase().includes(q) ||
      (po.supplierName || '').toLowerCase().includes(q) ||
      po.items.some((l) => (l.itemCode || '').toLowerCase().includes(q))
    );
  });

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Create Purchase Orders with atomic sequential numbers (<code>PO-0001</code>,{' '}
            <code>PO-0002</code>...) and track ordered vs received vs pending quantities.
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
              <span>{showForm ? 'Close Form' : 'New Purchase Order'}</span>
            </button>
          )}
          <button type="button" className="btn btn-outline" onClick={loadAll} disabled={loading}>
            <Icon name="refresh" size={15} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {!canCreate && (
        <div className="info-callout">
          <Icon name="info" size={16} />
          <span>
            Read-only view for <strong>{role}</strong>. Only <strong>Purchase</strong> or{' '}
            <strong>Admin</strong> can create or cancel Purchase Orders.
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
              <h2>Create Purchase Order</h2>
              <p className="muted small">
                Sequential number is assigned atomically via <code>counters/PO</code> transaction.
              </p>
            </div>
          </div>

          <form onSubmit={handleCreatePo} className="stack-form">
            <div className="form-grid">
              <label className="field field-span-2">
                <span>Active Supplier *</span>
                <select
                  required
                  value={supplierCode}
                  onChange={(e) => setSupplierCode(e.target.value)}
                >
                  <option value="">Select supplier...</option>
                  {suppliers.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.code} — {s.name} ({s.city || 'N/A'})
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Expected Delivery Date</span>
                <input
                  type="date"
                  value={expectedDate}
                  onChange={(e) => setExpectedDate(e.target.value)}
                />
              </label>
            </div>

            <div className="line-items-box">
              <div className="line-items-header">
                <h3>PO Line Items</h3>
                <button type="button" className="btn btn-outline btn-sm" onClick={addLine}>
                  <Icon name="plus" size={14} /> Add Line
                </button>
              </div>
              {lines.map((line, idx) => {
                const itemObj = items.find((i) => i.code === line.itemCode);
                const lineAmt = Number(line.orderedQty || 0) * Number(line.rate || 0);
                return (
                  <div key={idx} className="po-line-row">
                    <label className="field">
                      <span>Item / SKU *</span>
                      <select
                        required
                        value={line.itemCode}
                        onChange={(e) => updateLine(idx, { itemCode: e.target.value })}
                      >
                        <option value="">Select SKU...</option>
                        {items.map((it) => (
                          <option key={it.code} value={it.code}>
                            {it.code} — {it.description} ({it.uom})
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>Qty ({itemObj?.uom || 'UOM'}) *</span>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        required
                        value={line.orderedQty}
                        onChange={(e) => updateLine(idx, { orderedQty: e.target.value })}
                      />
                    </label>
                    {showCost && (
                      <label className="field">
                        <span>Rate (₹) *</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          required
                          value={line.rate}
                          onChange={(e) => updateLine(idx, { rate: e.target.value })}
                        />
                      </label>
                    )}
                    {showCost && (
                      <div className="po-line-total">
                        <span className="muted small">Amount</span>
                        <strong>{formatInr(Number.isNaN(lineAmt) ? 0 : lineAmt)}</strong>
                      </div>
                    )}
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => removeLine(idx)}
                      disabled={lines.length === 1}
                      title="Remove line"
                      aria-label="Remove line item"
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                );
              })}
              {showCost && (
                <div className="po-grand-total">
                  <span>PO Ordered Total</span>
                  <strong>{formatInr(draftTotal)}</strong>
                </div>
              )}
            </div>

            <label className="field">
              <span>Notes / Payment Terms (Optional)</span>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g., Standard 30 days credit, include COA certificate"
              />
            </label>

            <div className="form-actions">
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setShowForm(false)}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Generating PO...' : 'Create Purchase Order'}
              </button>
            </div>
          </form>
        </section>
      )}

      {selectedPo && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>
                <code className="code-pill">{selectedPo.poNumber}</code> — {selectedPo.supplierName}
                <span className={`badge ${statusBadge(selectedPo.status)}`}>
                  {selectedPo.status}
                </span>
              </h2>
              <p className="muted small">
                Pending Qty: <strong>{selectedPo.totalPendingQty}</strong>
                {showCost && (
                  <>
                    {' '}· Total Ordered Value: <strong>{formatInr(selectedPo.totalAmount)}</strong>
                  </>
                )}
                {selectedPo.notes ? ` · ${selectedPo.notes}` : ''}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => setSelectedPo(null)}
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
                  <th className="num">Ordered</th>
                  <th className="num">Received</th>
                  <th className="num">Pending</th>
                  {showCost && <th className="num">Rate (₹)</th>}
                  {showCost && <th className="num">Amount (₹)</th>}
                </tr>
              </thead>
              <tbody>
                {selectedPo.items.map((l) => {
                  const pending = Math.max(0, l.orderedQty - l.receivedQty);
                  return (
                    <tr key={l.itemCode}>
                      <td><code className="code-pill">{l.itemCode}</code></td>
                      <td>{l.description}</td>
                      <td className="num">{l.orderedQty} {l.uom}</td>
                      <td className="num">{l.receivedQty} {l.uom}</td>
                      <td className="num">
                        <strong className={pending > 0 ? 'text-amber' : 'text-emerald'}>
                          {pending} {l.uom}
                        </strong>
                      </td>
                      {showCost && <td className="num">{formatInr(l.rate)}</td>}
                      {showCost && <td className="num">{formatInr(l.amount)}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>
              Purchase Order History <span className="badge badge-slate">{filtered.length}</span>
            </h2>
            <p className="muted small">
              Ordered vs Received quantities across GRNs (cost lives on GRN)
              {showCost && (
                <>
                  {' '}· Active Ordered Spend (excl. test): <strong>{formatInr(nonTestTotalSpend)}</strong>
                </>
              )}
            </p>
          </div>
          <div className="toolbar-actions">
            <label className="checkbox-inline small">
              <input
                type="checkbox"
                checked={showTestData}
                onChange={(e) => setShowTestData(e.target.checked)}
              />
              <span>Show test entries</span>
            </label>
            <select
              className="search-input"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="All">All Statuses</option>
              <option value="Open">Open</option>
              <option value="Partly received">Partly received</option>
              <option value="Received - replacement awaited">Received - replacement awaited</option>
              <option value="Received">Received</option>
              <option value="Short-closed">Short-closed</option>
              <option value="Cancelled">Cancelled</option>
            </select>
            <input
              type="search"
              className="search-input"
              placeholder="Search PO, supplier, SKU..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>PO Number</th>
                <th>Supplier</th>
                <th>Items</th>
                <th className="num">Ordered</th>
                <th className="num">Received</th>
                <th className="num">Pending</th>
                {showCost && <th className="num">Total (₹)</th>}
                <th>Status</th>
                <th className="num">Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="9" className="table-empty">Loading purchase orders...</td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan="9" className="table-empty">No purchase orders found.</td>
                </tr>
              ) : (
                filtered.map((po) => (
                  <tr key={po.id} className={po.isTestData ? 'row-test-data' : ''}>
                    <td>
                      <code className="code-pill">{po.poNumber}</code>
                      {po.isTestData && (
                        <div>
                          <span className="badge badge-test">Test Data</span>
                        </div>
                      )}
                    </td>
                    <td>{po.supplierName}</td>
                    <td>
                      <div className="chip-list">
                        {po.items.map((l) => (
                          <span key={l.itemCode} className="badge badge-slate">
                            {l.itemCode} ({l.orderedQty})
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="num">{po.totalOrderedQty}</td>
                    <td className="num">{po.totalReceivedQty}</td>
                    <td className="num"><strong>{po.totalPendingQty}</strong></td>
                    {showCost && <td className="num">{formatInr(po.totalAmount)}</td>}
                    <td>
                      <span className={`badge ${statusBadge(po.status)}`}>{po.status}</span>
                    </td>
                    <td className="num nowrap">
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-outline btn-xs"
                          onClick={() => setSelectedPo(po)}
                        >
                          <Icon name="eye" size={13} /> View
                        </button>
                        {canCreate && po.status === 'Pending' && po.totalReceivedQty === 0 && (
                          <button
                            type="button"
                            className="btn btn-outline btn-xs"
                            onClick={() => setCancelTarget(po)}
                          >
                            Cancel
                          </button>
                        )}
                        {canCreate && (
                          <button
                            type="button"
                            className="btn btn-outline btn-xs"
                            onClick={() => handleTogglePoTest(po)}
                          >
                            {po.isTestData ? 'Unmark Test' : 'Mark Test'}
                          </button>
                        )}
                        {role === 'admin' && (
                          <button
                            type="button"
                            className="btn btn-danger btn-xs"
                            onClick={() => setDeleteTarget(po)}
                            title="One-click delete test PO"
                          >
                            <Icon name="trash" size={12} /> Delete
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title={`Cancel ${cancelTarget?.poNumber}?`}
        message="This marks the purchase order as Cancelled and records an audit log entry. Only POs with zero GRN receipts can be cancelled."
        confirmLabel="Cancel PO"
        onConfirm={handleConfirmCancel}
        onCancel={() => setCancelTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete ${deleteTarget?.poNumber}?`}
        message="This permanently removes this test purchase order and logs TEST_DATA_DELETED. Deletion is blocked if a non-test GRN references it."
        danger
        confirmLabel="Delete Test PO"
        onConfirm={handleConfirmDeleteTest}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
