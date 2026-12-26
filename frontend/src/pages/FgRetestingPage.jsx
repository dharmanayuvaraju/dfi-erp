import { useCallback, useEffect, useState } from 'react';
import {
  listFgRetestingEnriched,
  recordFgRetest,
  removeWronglyInwardedSerial,
} from '../../../backend/services/retestingService';
import {
  getSerialRulesConfig,
  saveSerialRulesConfig,
  saveSkuSettings,
} from '../../../backend/services/configService';
import { listItems } from '../../../backend/services/itemService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatShortTime } from '../utils/formatters';
import ConfirmDialog from '../components/ConfirmDialog';

export default function FgRetestingPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const isAdmin = role === 'admin';

  const [rows, setRows] = useState([]);
  const [fgItems, setFgItems] = useState([]);
  const [serialRules, setSerialRules] = useState({
    requireWoSerialList: false,
    scanEveryFgSerial: false,
    fgSerialMaxLength: 24,
  });
  const [filterState, setFilterState] = useState('All');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Per-SKU Override Editor
  const [ovrSku, setOvrSku] = useState('FG-DFI-BP');
  const [ovrCrit, setOvrCrit] = useState('10');
  const [ovrRetest, setOvrRetest] = useState('30');
  const [ovrMaxLen, setOvrMaxLen] = useState('24');

  // Wrongly inwarded serial removal confirm
  const [removeTarget, setRemoveTarget] = useState(null);
  const [removeReason, setRemoveReason] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [retRows, rules, items] = await Promise.all([
        listFgRetestingEnriched(),
        getSerialRulesConfig(),
        listItems(),
      ]);
      setRows(retRows);
      setSerialRules(rules);
      setFgItems(items.filter((i) => i.category === 'Finished Goods'));
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([listFgRetestingEnriched(), getSerialRulesConfig(), listItems()])
      .then(([retRows, rules, items]) => {
        if (!active) return;
        setRows(retRows);
        setSerialRules(rules);
        setFgItems(items.filter((i) => i.category === 'Finished Goods'));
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

  async function handleRetest(serial) {
    setBusy(true);
    try {
      const res = await recordFgRetest({ serial, notes: 'Aging bench re-verification passed' }, profile);
      showToast(`Retested ${res.serial} (retestCount = ${res.retestCount}).`, 'success');
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSerialRules(nextPatch) {
    setBusy(true);
    try {
      const saved = await saveSerialRulesConfig({ ...serialRules, ...nextPatch }, profile);
      setSerialRules(saved);
      showToast('Updated serial rules config.', 'success');
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveSkuOverride(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await saveSkuSettings(
        ovrSku,
        {
          criticalDays: Number(ovrCrit),
          retestDays: Number(ovrRetest),
          serialMaxLength: Number(ovrMaxLen),
        },
        profile
      );
      showToast(`Saved per-model retesting overrides for ${ovrSku}.`, 'success');
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function confirmRemoveWrongSerial() {
    if (!removeTarget) return;
    setBusy(true);
    try {
      const res = await removeWronglyInwardedSerial(
        { serial: removeTarget.serial, reason: removeReason },
        profile
      );
      showToast(
        `Removed ${res.serial}${res.woRecount ? ` and recounted ${res.woRecount.woNumber} (${res.woRecount.status})` : ''}.`,
        'success'
      );
      setRemoveTarget(null);
      setRemoveReason('');
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  const q = search.trim().toLowerCase();
  const visible = rows.filter((r) => {
    if (filterState !== 'All' && r.status !== filterState && r.computedStatus !== filterState && !(filterState === 'TOO_LONG' && r.exceedsMaxLength)) {
      return false;
    }
    if (q && !r.serial.toLowerCase().includes(q) && !(r.itemCode || '').toLowerCase().includes(q)) {
      return false;
    }
    return true;
  });

  const criticalCount = rows.filter((r) => r.status === 'IN' && r.computedStatus === 'Critical').length;
  const retestNeededCount = rows.filter((r) => r.status === 'IN' && r.computedStatus === 'Retest needed').length;
  const lengthViolations = rows.filter((r) => r.exceedsMaxLength).length;

  return (
    <div className="page-stack">
      <div className="page-header">
        <div>
          <h2>FG Retesting &amp; Serial Governance (`fgRetesting`)</h2>
          <p className="muted">
            Retest aging status (OK / Critical / Retest needed) is always computed on read from <code>lastAgingDate</code>. Serial uniqueness in <code>fgLog</code> is permanent.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <span className="badge badge-amber">Critical: {criticalCount}</span>
          <span className="badge badge-rose">Retest Needed: {retestNeededCount}</span>
          <span className="badge badge-rose">Length &gt; {serialRules.fgSerialMaxLength}: {lengthViolations}</span>
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      <section className="panel">
        <div className="panel-header">
          <h3>Serial Governance Rules &amp; Per-Model Aging Overrides</h3>
          {!isAdmin && <span className="badge badge-slate">View Only (Admin to edit global config)</span>}
        </div>
        <div className="form-grid-3" style={{ marginTop: 10 }}>
          <label className="checkbox-pill">
            <input
              type="checkbox"
              checked={serialRules.requireWoSerialList}
              disabled={!isAdmin || busy}
              onChange={(e) => handleSaveSerialRules({ requireWoSerialList: e.target.checked })}
            />
            <span>Require serial list on new FG Work Orders</span>
          </label>
          <label className="checkbox-pill">
            <input
              type="checkbox"
              checked={serialRules.scanEveryFgSerial}
              disabled={!isAdmin || busy}
              onChange={(e) => handleSaveSerialRules({ scanEveryFgSerial: e.target.checked })}
            />
            <span>Require scanning every FG serial before dispatch</span>
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <label style={{ fontSize: 12 }}>Max Serial Length:</label>
            <input
              type="number"
              min="4"
              max="64"
              style={{ width: 80 }}
              value={serialRules.fgSerialMaxLength}
              disabled={!isAdmin || busy}
              onChange={(e) =>
                setSerialRules((prev) => ({ ...prev, fgSerialMaxLength: Number(e.target.value) }))
              }
            />
            {isAdmin && (
              <button
                type="button"
                className="btn btn-outline btn-sm"
                onClick={() => handleSaveSerialRules({ fgSerialMaxLength: serialRules.fgSerialMaxLength })}
              >
                Save Limit
              </button>
            )}
          </div>
        </div>

        <form onSubmit={handleSaveSkuOverride} className="form-grid-3" style={{ marginTop: 14 }}>
          <div className="form-group">
            <label>Model SKU (`erpSkuSettings`)</label>
            <select value={ovrSku} onChange={(e) => setOvrSku(e.target.value)}>
              {fgItems.map((it) => (
                <option key={it.id} value={it.code}>{it.code} · {it.description}</option>
              ))}
            </select>
          </div>
          <div className="form-group">
            <label>Critical Days / Retest Needed Days</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="number"
                min="1"
                value={ovrCrit}
                onChange={(e) => setOvrCrit(e.target.value)}
                title="Critical threshold days"
              />
              <input
                type="number"
                min="1"
                value={ovrRetest}
                onChange={(e) => setOvrRetest(e.target.value)}
                title="Retest needed threshold days"
              />
            </div>
          </div>
          <div className="form-group" style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
            <input
              type="number"
              min="4"
              value={ovrMaxLen}
              onChange={(e) => setOvrMaxLen(e.target.value)}
              title="Per-SKU serial max length"
            />
            <button type="submit" className="btn btn-outline btn-sm" disabled={busy}>
              Save Model Override
            </button>
          </div>
        </form>
      </section>

      <section className="panel">
        <div className="panel-header">
          <h3>Tracked Serials ({visible.length})</h3>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              type="search"
              placeholder="Search serial or SKU..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select value={filterState} onChange={(e) => setFilterState(e.target.value)}>
              <option value="All">All Serials</option>
              <option value="IN">State: IN</option>
              <option value="OUT">State: OUT</option>
              <option value="REJECTED">State: REJECTED</option>
              <option value="Critical">Computed: Critical</option>
              <option value="Retest needed">Computed: Retest needed</option>
              <option value="TOO_LONG">Exceeds Length Limit</option>
            </select>
          </div>
        </div>

        {loading ? (
          <p className="muted">Computing aging statuses...</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Serial</th>
                  <th>SKU</th>
                  <th>Lot / Bin</th>
                  <th>Lifecycle</th>
                  <th>Last Aging</th>
                  <th>Age (Days)</th>
                  <th>Computed Retest Status</th>
                  <th>Retests</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <code>{r.serial}</code>
                      {r.exceedsMaxLength && (
                        <span className="badge badge-rose" style={{ marginLeft: 6 }}>
                          Len {r.serial.length} &gt; {r.maxLengthLimit}
                        </span>
                      )}
                    </td>
                    <td>{r.itemCode}</td>
                    <td>{r.lot || '—'} / {r.bin || '—'}</td>
                    <td>
                      <span className={`badge ${r.status === 'IN' ? 'badge-emerald' : r.status === 'REJECTED' ? 'badge-rose' : 'badge-slate'}`}>
                        {r.status}
                      </span>
                    </td>
                    <td>{formatShortTime(r.lastAgingDate)}</td>
                    <td>{r.ageDays}d (crit {r.criticalDays}d / retest {r.retestDays}d)</td>
                    <td>
                      <span className={`badge ${r.computedStatus === 'OK' ? 'badge-emerald' : r.computedStatus === 'Critical' ? 'badge-amber' : 'badge-rose'}`}>
                        {r.computedStatus}
                      </span>
                    </td>
                    <td>{r.retestCount || 0}</td>
                    <td style={{ display: 'flex', gap: 6 }}>
                      {r.status === 'IN' && (
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          disabled={busy}
                          onClick={() => handleRetest(r.serial)}
                        >
                          Record Retest
                        </button>
                      )}
                      {isAdmin && r.status === 'IN' && (
                        <button
                          type="button"
                          className="btn btn-outline btn-sm"
                          style={{ color: '#e11d48', borderColor: '#fecdd3' }}
                          disabled={busy}
                          onClick={() => setRemoveTarget(r)}
                        >
                          Remove Wrong Serial
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(removeTarget)}
        danger
        title={`Remove Wrongly Inwarded Serial ${removeTarget?.serial || ''}`}
        message="This removes the serial from fgLog IN rows, fgStock, and fgRetesting, and recounts/reopens the Work Order if short. Refused if the serial ever went OUT. This cannot be undone."
        confirmLabel="Permanently Remove Serial"
        onCancel={() => {
          setRemoveTarget(null);
          setRemoveReason('');
        }}
        onConfirm={confirmRemoveWrongSerial}
      >
        <div className="form-group" style={{ marginTop: 10 }}>
          <label>Mandatory Reason</label>
          <input
            type="text"
            value={removeReason}
            onChange={(e) => setRemoveReason(e.target.value)}
            placeholder="Wrong barcode prefix inwarded..."
            required
          />
        </div>
      </ConfirmDialog>
    </div>
  );
}
