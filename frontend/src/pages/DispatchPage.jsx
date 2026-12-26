import { useCallback, useEffect, useState } from 'react';
import { orderBy } from 'firebase/firestore';
import { COLLECTIONS } from '../../../firebase/collections';
import { subscribeQuery } from '../../../firebase/realtime';
import { listItems } from '../../../backend/services/itemService';
import { listFgStock } from '../../../backend/services/fgService';
import {
  createDispatchRequest,
  issueGdnForDispatch,
  listDispatchRequests,
  listGdns,
} from '../../../backend/services/dispatchService';
import { cancelSalesOrderPooledReturn } from '../../../backend/services/returnsService';
import { getSerialRulesConfig } from '../../../backend/services/configService';
import { inspectSerialsForOutwardWarnings } from '../../../backend/services/retestingService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { sortDocsByNumberDesc } from '../../../backend/services/counterService';
import { hasModeAccess } from '../../../backend/services/accessControlService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatUpdatedClock } from '../utils/formatters';
import Icon from '../components/Icon';

export default function DispatchPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const canDispatch =
    role !== 'accounts' &&
    hasModeAccess(profile, ['Sales Dispatch', 'GDN', 'Order Allocation', 'Admin']);

  const [tab, setTab] = useState('requests');
  const [requests, setRequests] = useState([]);
  const [gdns, setGdns] = useState([]);
  const [fgStock, setFgStock] = useState([]);
  const [fgItems, setFgItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState('');
  const [error, setError] = useState('');

  const [showReqForm, setShowReqForm] = useState(false);
  const [reqForm, setReqForm] = useState({
    customerName: '',
    customerRef: '',
    itemCode: '',
    requestedQty: '1',
    notes: '',
  });

  const [activeDispatch, setActiveDispatch] = useState(null);
  const [selectedLotId, setSelectedLotId] = useState('');
  const [scanSerialsText, setScanSerialsText] = useState('');
  const [scanEveryFgSerial, setScanEveryFgSerial] = useState(false);
  const [retestWarnings, setRetestWarnings] = useState([]);
  const [vehicleNo, setVehicleNo] = useState('');
  const [transporter, setTransporter] = useState('');
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [reqRows, gdnRows, stockRows, itemRows] = await Promise.all([
        listDispatchRequests(),
        listGdns(),
        listFgStock(),
        listItems(),
      ]);
      setRequests(reqRows);
      setGdns(gdnRows);
      setFgStock(stockRows);
      const fgs = itemRows.filter(
        (i) => i.category === 'Finished Goods' && i.active !== false && !i.isTestData
      );
      setFgItems(fgs);
      if (fgs.length > 0) setReqForm((f) => ({ ...f, itemCode: f.itemCode || fgs[0].code }));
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
        COLLECTIONS.SALES_DISPATCH,
        [orderBy('createdAt', 'desc')],
        (rows) => {
          setRequests(sortDocsByNumberDesc(rows, 'dispatchNumber'));
          setLoading(false);
          setError('');
          setLastUpdated(formatUpdatedClock());
        },
        onErr
      )
    );

    unsubs.push(
      subscribeQuery(
        COLLECTIONS.GDN,
        [orderBy('createdAt', 'desc')],
        (rows) => {
          setGdns(sortDocsByNumberDesc(rows, 'gdnNumber'));
          setLastUpdated(formatUpdatedClock());
        },
        onErr
      )
    );

    unsubs.push(
      subscribeQuery(
        COLLECTIONS.FG_STOCK,
        [orderBy('itemCode', 'asc')],
        (rows) => {
          setFgStock(rows);
          setLastUpdated(formatUpdatedClock());
        },
        onErr
      )
    );

    unsubs.push(
      subscribeQuery(
        COLLECTIONS.ITEMS,
        [orderBy('code', 'asc')],
        (rows) => {
          const fgs = rows.filter((i) => i.category === 'Finished Goods' && i.active !== false);
          setFgItems(fgs);
          if (fgs.length > 0) setReqForm((f) => ({ ...f, itemCode: f.itemCode || fgs[0].code }));
          setLastUpdated(formatUpdatedClock());
        },
        onErr
      )
    );

    getSerialRulesConfig()
      .then((c) => setScanEveryFgSerial(Boolean(c.scanEveryFgSerial)))
      .catch(() => {});

    return () => unsubs.forEach((u) => u());
  }, []);

  const fgQtyByItem = fgStock.reduce((acc, r) => {
    acc[r.itemCode] = (acc[r.itemCode] || 0) + Number(r.qty || 0);
    return acc;
  }, {});

  async function handleCreateRequest(e) {
    e.preventDefault();
    const item = fgItems.find((i) => i.code === reqForm.itemCode);
    setSaving(true);
    try {
      const num = await createDispatchRequest({ ...reqForm, item }, profile);
      showToast(`Created dispatch request ${num}. Ready for GDN generation.`, 'success');
      setShowReqForm(false);
      setReqForm({
        customerName: '',
        customerRef: '',
        itemCode: fgItems[0]?.code || '',
        requestedQty: '1',
        notes: '',
      });
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  function openGdnDrawer(dsp) {
    setActiveDispatch(dsp);
    const matching = fgStock.filter(
      (s) => s.itemCode === dsp.itemCode && Number(s.qty || 0) >= Number(dsp.requestedQty || 0)
    );
    setSelectedLotId(matching[0]?.id || '');
    setScanSerialsText('');
    setRetestWarnings([]);
    setVehicleNo('');
    setTransporter('');
  }

  const eligibleLots = activeDispatch
    ? fgStock.filter(
        (s) =>
          s.itemCode === activeDispatch.itemCode &&
          Number(s.qty || 0) >= Number(activeDispatch.requestedQty || 0)
      )
    : [];

  const chosenLot = eligibleLots.find((s) => s.id === selectedLotId);
  const parsedScanSerials = scanSerialsText
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const previewSerials =
    scanEveryFgSerial && parsedScanSerials.length > 0
      ? parsedScanSerials
      : chosenLot && activeDispatch
        ? (chosenLot.serialNumbers || []).slice(0, Number(activeDispatch.requestedQty || 0))
        : [];
  const previewSerialKey = previewSerials.join('|');

  useEffect(() => {
    let active = true;
    const serialList = previewSerialKey ? previewSerialKey.split('|') : [];
    const task =
      serialList.length === 0
        ? Promise.resolve([])
        : inspectSerialsForOutwardWarnings(serialList);
    task
      .then((res) => {
        if (active) setRetestWarnings(res);
      })
      .catch(() => {
        if (active) setRetestWarnings([]);
      });
    return () => {
      active = false;
    };
  }, [previewSerialKey]);

  async function handleIssueGdn(e) {
    e.preventDefault();
    if (!activeDispatch) return;
    setSaving(true);
    try {
      const res = await issueGdnForDispatch(
        {
          dispatchId: activeDispatch.id,
          fgStockDocId: selectedLotId,
          selectedSerials: scanEveryFgSerial ? null : previewSerials,
          scannedSerials: scanEveryFgSerial ? parsedScanSerials : null,
          vehicleNo,
          transporter,
        },
        profile
      );
      showToast(
        `Generated ${res.gdnNumber} for ${res.customerName}. Deducted ${res.dispatchedQty} × ${res.itemCode} from fgStock & logged fgLog.`,
        'success'
      );
      setActiveDispatch(null);
      setTab('gdn');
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
            Create customer dispatch requests and generate atomic Goods Dispatch Notes (
            <code>GD-0001</code>) that deduct <code>fgStock</code> and remove dispatched serials.
          </p>
        </div>
        <div className="toolbar-actions">
          {canDispatch && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowReqForm((v) => !v)}
            >
              <Icon name="plus" size={16} />
              <span>{showReqForm ? 'Close Form' : 'New Dispatch Request'}</span>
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
          className={`tab-btn ${tab === 'requests' ? 'active' : ''}`}
          onClick={() => setTab('requests')}
        >
          Dispatch Requests ({requests.length})
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'gdn' ? 'active' : ''}`}
          onClick={() => setTab('gdn')}
        >
          GDN History ({gdns.length})
        </button>
      </div>

      {error && (
        <div className="alert-banner alert-danger" role="alert">
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      )}

      {showReqForm && (
        <section className="panel">
          <div className="panel-header">
            <h2>Create Customer Dispatch Request</h2>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => setShowReqForm(false)}
            >
              Cancel
            </button>
          </div>
          <form onSubmit={handleCreateRequest} className="form-grid">
            <label className="field field-span-2">
              <span>Customer Name *</span>
              <input
                type="text"
                required
                value={reqForm.customerName}
                onChange={(e) => setReqForm({ ...reqForm, customerName: e.target.value })}
                placeholder="e.g., MetroFleet EV Solutions"
              />
            </label>
            <label className="field">
              <span>Customer PO / Ref</span>
              <input
                type="text"
                value={reqForm.customerRef}
                onChange={(e) => setReqForm({ ...reqForm, customerRef: e.target.value })}
                placeholder="e.g., CUST-PO-78"
              />
            </label>
            <label className="field field-span-2">
              <span>Finished Goods Product *</span>
              <select
                required
                value={reqForm.itemCode}
                onChange={(e) => setReqForm({ ...reqForm, itemCode: e.target.value })}
              >
                <option value="">Select product...</option>
                {fgItems.map((it) => (
                  <option key={it.code} value={it.code}>
                    {it.code} — {it.description} (Available: {fgQtyByItem[it.code] || 0})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Requested Qty *</span>
              <input
                type="number"
                min="1"
                step="1"
                required
                value={reqForm.requestedQty}
                onChange={(e) => setReqForm({ ...reqForm, requestedQty: e.target.value })}
              />
            </label>
            <div className="form-actions field-span-full">
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Creating...' : 'Create Dispatch Request'}
              </button>
            </div>
          </form>
        </section>
      )}

      {activeDispatch && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>
                Issue GDN for <code className="code-pill">{activeDispatch.dispatchNumber}</code> —{' '}
                {activeDispatch.customerName}
              </h2>
              <p className="muted small">
                <strong>Rule #6:</strong> Deducts <strong>{activeDispatch.requestedQty}</strong> ×{' '}
                <code>{activeDispatch.itemCode}</code> from <code>fgStock</code>, removes the exact
                dispatched serials, and writes <code>fgLog</code> atomically.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => setActiveDispatch(null)}
            >
              Cancel
            </button>
          </div>
          <form onSubmit={handleIssueGdn} className="form-grid">
            <label className="field field-span-2">
              <span>Select FG Lot / Bin *</span>
              <select
                required
                value={selectedLotId}
                onChange={(e) => setSelectedLotId(e.target.value)}
              >
                <option value="">
                  {eligibleLots.length === 0
                    ? 'Insufficient stock in any single lot!'
                    : 'Select lot/bin...'}
                </option>
                {eligibleLots.map((s) => (
                  <option key={s.id} value={s.id}>
                    Lot {s.lot} · Bin {s.bin} (Available: {s.qty}, Serials:{' '}
                    {(s.serialNumbers || []).length})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Vehicle No.</span>
              <input
                type="text"
                value={vehicleNo}
                onChange={(e) => setVehicleNo(e.target.value)}
                placeholder="e.g., KA-01-AB-1234"
              />
            </label>
            <label className="field field-span-2">
              <span>Transporter / Courier</span>
              <input
                type="text"
                value={transporter}
                onChange={(e) => setTransporter(e.target.value)}
                placeholder="e.g., SwiftLogistics Demo"
              />
            </label>
            <div className="form-actions" style={{ alignItems: 'end' }}>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={saving || !selectedLotId}
              >
                {saving ? 'Generating GDN...' : 'Generate GDN (−FG Stock)'}
              </button>
            </div>
            {scanEveryFgSerial && (
              <label className="field field-span-full">
                <span>
                  Scan Required FG Serials ({parsedScanSerials.length} / {activeDispatch.requestedQty}) *
                </span>
                <input
                  type="text"
                  required
                  value={scanSerialsText}
                  onChange={(e) => setScanSerialsText(e.target.value)}
                  placeholder="Scan/paste comma-separated serials from the selected lot..."
                />
              </label>
            )}
            {retestWarnings.length > 0 && (
              <div className="alert-banner alert-warning field-span-full">
                <Icon name="alert" size={16} />
                <span>
                  <strong>FG Retest Warning:</strong> Serial(s){' '}
                  {retestWarnings.map((w) => `${w.serial} (${w.computedStatus}, ${w.ageDays}d)`).join(', ')}{' '}
                  require retesting before outward.
                </span>
              </div>
            )}
            {previewSerials.length > 0 && (
              <div className="field-span-full small">
                <span className="muted">Serials that will be removed from lot &amp; recorded on GDN: </span>
                <span className="chip-list" style={{ marginTop: 4 }}>
                  {previewSerials.map((sn) => (
                    <span key={sn} className="badge badge-indigo">{sn}</span>
                  ))}
                </span>
              </div>
            )}
          </form>
        </section>
      )}

      {tab === 'requests' && (
        <section className="panel">
          <div className="panel-header">
            <h2>Customer Dispatch Requests</h2>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Dispatch No.</th>
                  <th>Customer</th>
                  <th>Product</th>
                  <th className="num">Req Qty</th>
                  <th className="num">Available FG</th>
                  <th>GDN Ref</th>
                  <th>Status</th>
                  {canDispatch && <th className="num">Action</th>}
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan={canDispatch ? 8 : 7} className="table-empty">Loading...</td>
                  </tr>
                ) : requests.length === 0 ? (
                  <tr>
                    <td colSpan={canDispatch ? 8 : 7} className="table-empty">
                      No dispatch requests yet.
                    </td>
                  </tr>
                ) : (
                  requests.map((d) => {
                    const avail = fgQtyByItem[d.itemCode] || 0;
                    return (
                      <tr key={d.id}>
                        <td><code className="code-pill">{d.dispatchNumber}</code></td>
                        <td className="font-semibold">{d.customerName}</td>
                        <td><code className="code-pill">{d.itemCode}</code></td>
                        <td className="num">{d.requestedQty}</td>
                        <td className="num">{avail}</td>
                        <td>
                          {d.gdnNumber ? <code className="code-pill">{d.gdnNumber}</code> : '—'}
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              d.status === 'Dispatched' ? 'badge-emerald' : 'badge-amber'
                            }`}
                          >
                            {d.status}
                          </span>
                        </td>
                        {canDispatch && (
                          <td className="num nowrap">
                            {d.status !== 'Dispatched' && d.status !== 'Cancelled' ? (
                              <div className="row-actions">
                                <button
                                  type="button"
                                  className="btn btn-primary btn-xs"
                                  onClick={() => openGdnDrawer(d)}
                                >
                                  Generate GDN
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-outline btn-xs"
                                  title="Cancel & pool raw item qty back per item (not per GRN batch)"
                                  onClick={async () => {
                                    const rawSku = window.prompt(
                                      `Sales Order Cancel Limitation: raw qty comes back POOLED PER ITEM (not per GRN batch because GDN list cannot tell which batch was still waiting).\n\nEnter raw item code to pool back (e.g. CEL-001):`,
                                      'CEL-001'
                                    );
                                    if (!rawSku) return;
                                    const q = window.prompt(`Enter raw qty to pool back for ${rawSku}:`, '1');
                                    if (!q) return;
                                    try {
                                      await cancelSalesOrderPooledReturn(
                                        { dispatchId: d.id, itemCode: rawSku.trim().toUpperCase(), returnQty: Number(q), reason: 'Customer order cancelled' },
                                        profile
                                      );
                                      showToast(`Cancelled ${d.dispatchNumber} & pooled ${q} ${rawSku} per item.`, 'success');
                                    } catch (err) {
                                      showToast(formatFirebaseError(err), 'error');
                                    }
                                  }}
                                >
                                  Cancel Order
                                </button>
                              </div>
                            ) : (
                              <span className="muted small">{d.status}</span>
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

      {tab === 'gdn' && (
        <section className="panel">
          <div className="panel-header">
            <h2>Goods Dispatch Notes (GDN History)</h2>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>GDN No.</th>
                  <th>Dispatch Ref</th>
                  <th>Customer</th>
                  <th>SKU</th>
                  <th className="num">Dispatched</th>
                  <th>Lot / Bin</th>
                  <th>Serials / Vehicle</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr>
                    <td colSpan="7" className="table-empty">Loading GDNs...</td>
                  </tr>
                ) : gdns.length === 0 ? (
                  <tr>
                    <td colSpan="7" className="table-empty">No GDNs generated yet.</td>
                  </tr>
                ) : (
                  gdns.map((g) => (
                    <tr key={g.id}>
                      <td><code className="code-pill">{g.gdnNumber}</code></td>
                      <td><code className="code-pill">{g.dispatchNumber}</code></td>
                      <td className="font-semibold">{g.customerName}</td>
                      <td><code className="code-pill">{g.itemCode}</code></td>
                      <td className="num">{g.dispatchedQty} {g.uom || 'SET'}</td>
                      <td className="small"><code>{g.lot}</code> / <code>{g.bin}</code></td>
                      <td className="small">
                        {Array.isArray(g.serialNumbers) && g.serialNumbers.length > 0 && (
                          <div>{g.serialNumbers.join(', ')}</div>
                        )}
                        {(g.vehicleNo || g.transporter) && (
                          <div className="muted">
                            {[
                              g.vehicleNo && `Vehicle: ${g.vehicleNo}`,
                              g.transporter && `Transporter: ${g.transporter}`,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        )}
                        {(!Array.isArray(g.serialNumbers) || g.serialNumbers.length === 0) &&
                          !g.vehicleNo &&
                          !g.transporter &&
                          '—'}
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
