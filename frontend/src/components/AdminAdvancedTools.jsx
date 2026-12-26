import { useCallback, useEffect, useState } from 'react';
import { listItems } from '../../../backend/services/itemService';
import { listGrns } from '../../../backend/services/grnService';
import { listIqcs } from '../../../backend/services/iqcService';
import { listRawLog, listRawStock } from '../../../backend/services/inventoryService';
import { listFgLog, listFgStock } from '../../../backend/services/fgService';
import { listGdns } from '../../../backend/services/dispatchService';
import {
  listRejectedRegister,
  listReturnableLoans,
} from '../../../backend/services/returnsService';
import {
  classifyPcaVariance,
  commitBulkImport,
  commitRawLogChange,
  computeItemAccountability,
  exportAllCollectionsJsonExcludingUsers,
  exportCollectionData,
  EXPORTABLE_COLLECTIONS,
  listBulkImports,
  postPcaReconciliation,
  previewBulkImportRows,
  rebuildRawStockFromLog,
  runReadOnlyDataIntegrityCheck,
  searchSerialTrail,
  simulateRawLogChange,
  testGoogleChatWebhook,
  undoBulkImport,
} from '../../../backend/services/adminToolsService';
import {
  getNotificationsConfig,
  saveNotificationsConfig,
} from '../../../backend/services/configService';
import { updateUserRoleAndStatus } from '../../../backend/services/adminService';
import {
  ALL_ATTENTION_CARDS,
  ALL_MODES,
  ALL_REPORT_KEYS,
  ATTENTION_CARD_KEYS,
  computeDefaultAttentionCards,
  getDefaultCanCostForRole,
  getTemplateModesForRole,
  MODE_PAGE_HINTS,
} from '../../../backend/services/accessControlService';
import { exportRowsToCsv } from '../../../backend/services/reportService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { ROLE_LIST } from '../constants/roles';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatShortTime } from '../utils/formatters';

function downloadBlob(filename, text, mime = 'application/json;charset=utf-8;') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// =============================================================================
// 1. Raw Log Editor & Rebuild Stock from Log (Round 5.1)
// =============================================================================
export function RawLogEditorPanel() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const isAdmin = role === 'admin';

  const [itemFilter, setItemFilter] = useState('');
  const [grnFilter, setGrnFilter] = useState('');
  const [rows, setRows] = useState([]);
  const [selectedRow, setSelectedRow] = useState(null);
  const [editMode, setEditMode] = useState('edit');
  const [newQty, setNewQty] = useState('');
  const [reason, setReason] = useState('');
  const [simResult, setSimResult] = useState(null);
  const [busy, setBusy] = useState(false);

  const loadLogs = useCallback(async () => {
    setBusy(true);
    try {
      const all = await listRawLog(350);
      const qItem = itemFilter.trim().toUpperCase();
      const qGrn = grnFilter.trim().toUpperCase();
      setRows(
        all.filter(
          (r) =>
            (!qItem || (r.itemCode || '').toUpperCase().includes(qItem)) &&
            (!qGrn || (r.grnNumber || r.referenceDoc || '').toUpperCase().includes(qGrn))
        )
      );
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusy(false);
    }
  }, [itemFilter, grnFilter, showToast]);

  useEffect(() => {
    let active = true;
    listRawLog(350)
      .then((all) => {
        if (!active) return;
        const qItem = itemFilter.trim().toUpperCase();
        const qGrn = grnFilter.trim().toUpperCase();
        setRows(
          all.filter(
            (r) =>
              (!qItem || (r.itemCode || '').toUpperCase().includes(qItem)) &&
              (!qGrn || (r.grnNumber || r.referenceDoc || '').toUpperCase().includes(qGrn))
          )
        );
      })
      .catch((err) => {
        if (active) showToast(formatFirebaseError(err), 'error');
      });
    return () => {
      active = false;
    };
  }, [itemFilter, grnFilter, showToast]);

  async function handleSimulate() {
    if (!selectedRow) return;
    try {
      const sim = await simulateRawLogChange({
        mode: editMode,
        logId: selectedRow.id,
        newQty: Number(newQty),
      });
      setSimResult(sim);
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleCommit() {
    if (!selectedRow) return;
    setBusy(true);
    try {
      const res = await commitRawLogChange(
        { mode: editMode, logId: selectedRow.id, newQty: Number(newQty), reason },
        profile
      );
      showToast(
        `Committed ${editMode} on ${res.logId} (${res.lotId} → ${res.projectedLotQty}) + rawLogAudit written.`,
        'success'
      );
      setSimResult(null);
      setSelectedRow(null);
      setReason('');
      await loadLogs();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleRebuildStock() {
    setBusy(true);
    try {
      const res = await rebuildRawStockFromLog(profile);
      showToast(
        `Rebuilt rawStock from rawLog sum(IN)-sum(OUT): ${res.updatedCount} lot(s) updated.`,
        'success'
      );
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <h3>Raw Log Editor &amp; Rebuild Stock from Log</h3>
          <p className="muted">
            Admin only: simulate stock cascade first, require reason, commit row delta + <code>rawLogAudit</code> in one transaction.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          disabled={!isAdmin || busy}
          onClick={handleRebuildStock}
        >
          Rebuild Stock from Log
        </button>
      </div>

      {!isAdmin && (
        <div className="alert alert-danger" style={{ marginTop: 10 }}>
          Admin role required to edit/delete <code>rawLog</code> or rebuild stock from log.
        </div>
      )}

      <div className="form-grid-3" style={{ marginTop: 12 }}>
        <div className="form-group">
          <label>Filter by Item Code</label>
          <input
            type="text"
            placeholder="e.g. CEL-001"
            value={itemFilter}
            onChange={(e) => setItemFilter(e.target.value)}
          />
        </div>
        <div className="form-group">
          <label>Filter by GRN / Ref</label>
          <input
            type="text"
            placeholder="e.g. GR-26C-0001"
            value={grnFilter}
            onChange={(e) => setGrnFilter(e.target.value)}
          />
        </div>
        <div className="form-group" style={{ display: 'flex', alignItems: 'flex-end' }}>
          <button type="button" className="btn btn-primary btn-sm" onClick={loadLogs} disabled={busy}>
            Load Ledger Rows ({rows.length})
          </button>
        </div>
      </div>

      {selectedRow && (
        <div className="panel" style={{ marginTop: 12, background: '#f8fafc' }}>
          <h4>Selected Row: <code>{selectedRow.id}</code> ({selectedRow.lotId || selectedRow.itemCode})</h4>
          <div className="form-grid-3" style={{ marginTop: 8 }}>
            <div className="form-group">
              <label>Operation</label>
              <select value={editMode} onChange={(e) => { setEditMode(e.target.value); setSimResult(null); }}>
                <option value="edit">Edit Quantity</option>
                <option value="delete">Delete Ledger Row</option>
              </select>
            </div>
            {editMode === 'edit' && (
              <div className="form-group">
                <label>New Magnitude (positive)</label>
                <input
                  type="number"
                  step="0.01"
                  value={newQty}
                  onChange={(e) => { setNewQty(e.target.value); setSimResult(null); }}
                />
              </div>
            )}
            <div className="form-group">
              <label>Mandatory Reason (`rawLogAudit`)</label>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Duplicate scan correction / manual key-in error..."
              />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <button type="button" className="btn btn-outline btn-sm" onClick={handleSimulate}>
              1. Simulate Cascade
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!isAdmin || !simResult || simResult.wouldGoNegative || !reason.trim() || busy}
              onClick={handleCommit}
            >
              2. Commit Transaction + Audit
            </button>
          </div>

          {simResult && (
            <div className={`alert ${simResult.wouldGoNegative ? 'alert-danger' : 'alert-info'}`} style={{ marginTop: 10 }}>
              Simulation on <code>{simResult.lotId}</code>: current {simResult.currentLotQty}, delta{' '}
              <strong>{simResult.lotDelta >= 0 ? `+${simResult.lotDelta}` : simResult.lotDelta}</strong> → projected{' '}
              <strong>{simResult.projectedLotQty}</strong>
              {simResult.wouldGoNegative && ' — BLOCKED (would drop below zero!)'}
            </div>
          )}
        </div>
      )}

      <div className="table-scroll" style={{ marginTop: 12 }}>
        <table className="data-table">
          <thead>
            <tr>
              <th>Log ID</th>
              <th>SKU</th>
              <th>Lot ID</th>
              <th>Type</th>
              <th>Qty</th>
              <th>Ref</th>
              <th>When</th>
              <th>Select</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, 60).map((r) => (
              <tr key={r.id}>
                <td><code>{r.id}</code></td>
                <td><strong>{r.itemCode}</strong></td>
                <td><code>{r.lotId || '—'}</code></td>
                <td>{r.movementType || r.type} ({r.direction || (Number(r.qtyChange) >= 0 ? 'IN' : 'OUT')})</td>
                <td>{r.qty ?? r.qtyChange}</td>
                <td>{r.referenceDoc || '—'}</td>
                <td>{formatShortTime(r.timestamp)}</td>
                <td>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => {
                      setSelectedRow(r);
                      setNewQty(String(Math.abs(Number(r.qty ?? r.qtyChange ?? 0))));
                      setSimResult(null);
                    }}
                  >
                    Select
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// =============================================================================
// 2. PCA Stock Reconciliation & Found Stock (ADJ-) (Round 5.2)
// =============================================================================
export function PcaReconciliationPanel() {
  const { profile } = useAuth();
  const { showToast } = useToast();

  const [lots, setLots] = useState([]);
  const [grnMap, setGrnMap] = useState(new Map());
  const [physicalInputs, setPhysicalInputs] = useState({});
  const [reasons, setReasons] = useState({});
  const [addFoundStock, setAddFoundStock] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadAll = useCallback(async () => {
    setBusy(true);
    try {
      const [raw, grns] = await Promise.all([listRawStock(), listGrns()]);
      setLots(raw);
      setGrnMap(new Map(grns.map((g) => [g.id, g])));
      const initPhys = {};
      raw.forEach((l) => {
        initPhys[l.id] = String(l.qty ?? 0);
      });
      setPhysicalInputs(initPhys);
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusy(false);
    }
  }, [showToast]);

  useEffect(() => {
    let active = true;
    Promise.all([listRawStock(), listGrns()])
      .then(([raw, grns]) => {
        if (!active) return;
        setLots(raw);
        setGrnMap(new Map(grns.map((g) => [g.id, g])));
        const initPhys = {};
        raw.forEach((l) => {
          initPhys[l.id] = String(l.qty ?? 0);
        });
        setPhysicalInputs(initPhys);
      })
      .catch((err) => {
        if (active) showToast(formatFirebaseError(err), 'error');
      });
    return () => {
      active = false;
    };
  }, [showToast]);

  const evaluated = lots.map((lot) => {
    const phys = Number(physicalInputs[lot.id] ?? lot.qty ?? 0);
    const grnDoc = grnMap.get(lot.grnNumber || lot.sourceGrn);
    const cls = classifyPcaVariance({ lot, physicalQty: phys, grnDoc });
    return {
      lotId: lot.id,
      itemCode: lot.itemCode,
      description: lot.description,
      uom: lot.uom,
      bin: lot.bin,
      systemQty: Number(lot.qty || 0),
      physicalQty: phys,
      variance: cls.variance,
      status: cls.status,
      needsFoundStock: cls.needsFoundStock,
      reason: reasons[lot.id] || '',
    };
  });

  const changedLines = evaluated.filter((r) => r.variance !== 0);

  async function handlePost() {
    if (!window.confirm(`Post PCA adjustments for ${changedLines.length} varied lot(s)? Stock is updated via immutable ledger rows and cannot be undone.`)) {
      return;
    }
    setBusy(true);
    try {
      const res = await postPcaReconciliation(
        { lines: evaluated, addFoundStock },
        profile
      );
      showToast(
        `Posted ${res.pcaNumber} (${res.adjustmentCount} adjustment(s)${res.adjGrnNumber ? `, Found Stock ${res.adjGrnNumber}` : ''}).`,
        'success'
      );
      setReasons({});
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <h3>Physical Count Reconciliation (`PCA-`)</h3>
          <p className="muted">
            Variances write ledger IN/OUT rows with location <code>Stock Adjustment</code>. Exceeding GRN headroom creates an <code>ADJ-</code> Found Stock GRN at weighted average cost.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <label className="checkbox-pill">
            <input
              type="checkbox"
              checked={addFoundStock}
              onChange={(e) => setAddFoundStock(e.target.checked)}
            />
            <span>Auto-create ADJ Found Stock</span>
          </label>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || changedLines.length === 0}
            onClick={handlePost}
          >
            Post PCA Adjustments ({changedLines.length})
          </button>
        </div>
      </div>

      <div className="table-scroll" style={{ marginTop: 12 }}>
        <table className="data-table">
          <thead>
            <tr>
              <th>Lot ID</th>
              <th>System Qty</th>
              <th>Physical Qty</th>
              <th>Variance</th>
              <th>PCA Status</th>
              <th>Mandatory Reason (if Variance)</th>
            </tr>
          </thead>
          <tbody>
            {evaluated.map((r) => (
              <tr key={r.lotId}>
                <td><code>{r.lotId}</code></td>
                <td>{r.systemQty} {r.uom}</td>
                <td style={{ width: 110 }}>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={physicalInputs[r.lotId] ?? ''}
                    onChange={(e) =>
                      setPhysicalInputs((prev) => ({ ...prev, [r.lotId]: e.target.value }))
                    }
                  />
                </td>
                <td>{r.variance > 0 ? `+${r.variance}` : r.variance}</td>
                <td>
                  <span className={`badge ${r.status === 'Verified' ? 'badge-emerald' : r.status === 'Shortage' ? 'badge-rose' : 'badge-amber'}`}>
                    {r.status}
                  </span>
                </td>
                <td>
                  <input
                    type="text"
                    disabled={r.variance === 0}
                    placeholder={r.variance === 0 ? 'Matched' : 'Mandatory reason...'}
                    value={reasons[r.lotId] || ''}
                    onChange={(e) =>
                      setReasons((prev) => ({ ...prev, [r.lotId]: e.target.value }))
                    }
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// =============================================================================
// 3. Item Accountability & Where Is Serial + Data Integrity Check (Round 5.3 & 5.4)
// =============================================================================
export function AccountabilityAndIntegrityPanel() {
  const { showToast } = useToast();
  const [acc, setAcc] = useState({ rawResults: [], fgResults: [] });
  const [integrity, setIntegrity] = useState(null);
  const [serialQuery, setSerialQuery] = useState('');
  const [serialResult, setSerialResult] = useState(null);
  const [busy, setBusy] = useState(false);

  const loadAll = useCallback(async () => {
    setBusy(true);
    try {
      const [
        items,
        grns,
        iqcs,
        rawStock,
        rawLog,
        fgStock,
        fgLog,
        gdns,
        rejected,
        loans,
        intRes,
      ] = await Promise.all([
        listItems(),
        listGrns(),
        listIqcs(),
        listRawStock(),
        listRawLog(400),
        listFgStock(),
        listFgLog(400),
        listGdns(),
        listRejectedRegister(),
        listReturnableLoans(),
        runReadOnlyDataIntegrityCheck(),
      ]);
      setAcc(
        computeItemAccountability({
          items,
          grnList: grns,
          iqcList: iqcs,
          rawStock,
          rawLog,
          fgStock,
          fgLog,
          gdnList: gdns,
          rejectedList: rejected,
          loans,
        })
      );
      setIntegrity(intRes);
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusy(false);
    }
  }, [showToast]);

  useEffect(() => {
    let active = true;
    Promise.all([
      listItems(),
      listGrns(),
      listIqcs(),
      listRawStock(),
      listRawLog(400),
      listFgStock(),
      listFgLog(400),
      listGdns(),
      listRejectedRegister(),
      listReturnableLoans(),
      runReadOnlyDataIntegrityCheck(),
    ])
      .then(([items, grns, iqcs, rawStock, rawLog, fgStock, fgLog, gdns, rejected, loans, intRes]) => {
        if (!active) return;
        setAcc(
          computeItemAccountability({
            items,
            grnList: grns,
            iqcList: iqcs,
            rawStock,
            rawLog,
            fgStock,
            fgLog,
            gdnList: gdns,
            rejectedList: rejected,
            loans,
          })
        );
        setIntegrity(intRes);
      })
      .catch((err) => {
        if (active) showToast(formatFirebaseError(err), 'error');
      });
    return () => {
      active = false;
    };
  }, [showToast]);

  async function handleSerialLookup(e) {
    e.preventDefault();
    try {
      const res = await searchSerialTrail(serialQuery);
      setSerialResult(res);
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  return (
    <div className="page-stack">
      <section className="panel">
        <div className="panel-header">
          <div>
            <h3>Where is Serial? Full Lifecycle Trail</h3>
            <p className="muted">Trace any FG serial across fgRetesting, fgStock, fgLog, GDN, Returns, Loans &amp; Rejections.</p>
          </div>
          <form onSubmit={handleSerialLookup} style={{ display: 'flex', gap: 8 }}>
            <input
              type="text"
              placeholder="e.g. FG-DFI-BP-0001"
              value={serialQuery}
              onChange={(e) => setSerialQuery(e.target.value)}
            />
            <button type="submit" className="btn btn-primary btn-sm">Trace Serial</button>
          </form>
        </div>

        {serialResult && (
          <div style={{ marginTop: 12 }}>
            <h4>Trail for <code>{serialResult.serial}</code> ({serialResult.events.length} records)</h4>
            {serialResult.events.map((ev, i) => (
              <div key={i} className="info-callout" style={{ marginTop: 6 }}>
                <code>{ev.source}/{ev.id}</code> — <span>{ev.detail}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-header">
          <h3>Raw Material Accountability Equation</h3>
          <button type="button" className="btn btn-outline btn-sm" onClick={loadAll} disabled={busy}>
            Recompute
          </button>
        </div>
        <p className="muted" style={{ fontSize: 12 }}>
          Received + Found + Adj Gain + Opening = Uninspected + Pending + Written Off + Consumed + On Hand + Adj Loss
        </p>
        <div className="table-scroll" style={{ marginTop: 8 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>SKU</th>
                <th>Rcvd+Op+Found+Gain</th>
                <th>Uninsp+Pend+WrittenOff+Cons+OnHand+Loss</th>
                <th>On Hand</th>
                <th>Gap</th>
                <th>Verdict</th>
              </tr>
            </thead>
            <tbody>
              {acc.rawResults.map((r) => (
                <tr key={r.itemCode}>
                  <td><strong>{r.itemCode}</strong></td>
                  <td>{r.sourcesTotal} (R:{r.received} / Op:{r.opening} / F:{r.found} / +:{r.adjGain})</td>
                  <td>{r.usesTotal} (Cons:{r.consumed} / Hand:{r.onHand} / Rej:{r.writtenOff})</td>
                  <td>{r.onHand} {r.uom}</td>
                  <td>{r.gap}</td>
                  <td>
                    <span className={`badge ${r.verdict === 'Clean' ? 'badge-emerald' : r.verdict === 'GAP' ? 'badge-rose' : 'badge-amber'}`}>
                      {r.verdict}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <h3>Finished Goods Accountability Equation</h3>
        <p className="muted" style={{ fontSize: 12 }}>
          Built + Opening + Returned = Dispatched + Issued w/o GDN + Internal + Rejected + Lent + On Hand
        </p>
        <div className="table-scroll" style={{ marginTop: 8 }}>
          <table className="data-table">
            <thead>
              <tr>
                <th>SKU</th>
                <th>Sources Total</th>
                <th>Uses Total</th>
                <th>Dispatched</th>
                <th>On Hand</th>
                <th>Gap</th>
                <th>Verdict</th>
              </tr>
            </thead>
            <tbody>
              {acc.fgResults.map((r) => (
                <tr key={r.itemCode}>
                  <td><strong>{r.itemCode}</strong></td>
                  <td>{r.sourcesTotal}</td>
                  <td>{r.usesTotal}</td>
                  <td>{r.dispatched}</td>
                  <td>{r.onHand}</td>
                  <td>{r.gap}</td>
                  <td>
                    <span className={`badge ${r.verdict === 'Clean' ? 'badge-emerald' : 'badge-rose'}`}>
                      {r.verdict}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {integrity && (
        <section className="panel">
          <h3>Read-Only Data Integrity &amp; Ledger Integrity Check</h3>
          <div className={`alert ${integrity.passed ? 'alert-success' : 'alert-danger'}`} style={{ marginTop: 8 }}>
            {integrity.passed
              ? `All Checks Passed — ${integrity.ledgerIntegrity.totalRawLots} raw lots & ${integrity.ledgerIntegrity.totalFgLots} FG lots reconcile with 0 drift and 0 integrity issues.`
              : `${integrity.findings.length + integrity.ledgerIntegrity.driftRows.length} integrity finding(s) detected.`}
          </div>
          {[...integrity.findings, ...integrity.ledgerIntegrity.driftRows, ...integrity.ledgerIntegrity.costingViolations].map((f, idx) => (
            <div key={idx} className="alert alert-danger" style={{ marginTop: 6 }}>
              <code>{f.docPath}</code> — {f.reason}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

// =============================================================================
// 4. Bulk Import, Export Data & Notifications (Round 5.5, 5.6, 5.7)
// =============================================================================
export function BulkExportNotifyPanel() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const isAdmin = role === 'admin';

  const [scope, setScope] = useState('raw');
  const [collisionMode, setCollisionMode] = useState('Skip');
  const [rawInput, setRawInput] = useState('');
  const [preview, setPreview] = useState([]);
  const [imports, setImports] = useState([]);
  const [exportCol, setExportCol] = useState(EXPORTABLE_COLLECTIONS[0]);
  const [notifyCfg, setNotifyCfg] = useState(null);
  const [busy, setBusy] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [imp, cfg] = await Promise.all([listBulkImports(), getNotificationsConfig()]);
      setImports(imp);
      setNotifyCfg(cfg);
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }, [showToast]);

  useEffect(() => {
    let active = true;
    Promise.all([listBulkImports(), getNotificationsConfig()])
      .then(([imp, cfg]) => {
        if (!active) return;
        setImports(imp);
        setNotifyCfg(cfg);
      })
      .catch((err) => {
        if (active) showToast(formatFirebaseError(err), 'error');
      });
    return () => {
      active = false;
    };
  }, [showToast]);

  function downloadTemplate() {
    if (scope === 'raw') {
      downloadBlob(
        'template-raw-ob.csv',
        'itemCode,batch,bin,qty,unitCost,description,uom\nCEL-001,B-IMP-01,A-02,50,145,Battery Cell,NOS\n',
        'text/csv;charset=utf-8;'
      );
    } else {
      downloadBlob(
        'template-fg-serials.csv',
        'itemCode,lot,bin,qty,serialNumbers\nFG-DFI-BP,LOT-2026-99,FG-01,2,FG-DFI-BP-9001;FG-DFI-BP-9002\n',
        'text/csv;charset=utf-8;'
      );
    }
  }

  async function handlePreview() {
    try {
      const lines = rawInput.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length < 2) throw new Error('Paste CSV with header + at least 1 data row.');
      const headers = lines[0].split(',').map((h) => h.trim());
      const parsed = lines.slice(1).map((line) => {
        const vals = line.split(',').map((v) => v.trim());
        const obj = {};
        headers.forEach((h, i) => { obj[h] = vals[i] ?? ''; });
        return obj;
      });
      const [items, raw, fg] = await Promise.all([listItems(), listRawStock(), listFgStock()]);
      const validItems = new Set(items.map((i) => i.code));
      const existingRawIds = new Set(raw.map((r) => `${r.itemCode}~${r.batch}~${r.bin}`));
      const existingFgSerials = new Set(fg.flatMap((f) => f.serialNumbers || []));
      setPreview(previewBulkImportRows({ scope, rows: parsed, existingRawIds, existingFgSerials, validItems }));
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleCommitImport() {
    setBusy(true);
    try {
      const res = await commitBulkImport({ scope, previewRows: preview, collisionMode }, profile);
      showToast(`Imported batch ${res.batchNumber} (${res.importedCount} row(s)).`, 'success');
      setPreview([]);
      setRawInput('');
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleUndo(batchId) {
    setBusy(true);
    try {
      await undoBulkImport(batchId, profile);
      showToast(`Undid batch ${batchId}.`, 'success');
      await loadAll();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleExportSingle(fmt) {
    try {
      const rows = await exportCollectionData(exportCol);
      if (fmt === 'json') {
        downloadBlob(`${exportCol}.json`, JSON.stringify(rows, null, 2));
      } else {
        const keys = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
        exportRowsToCsv(`${exportCol}.csv`, keys.map((k) => ({ key: k, label: k })), rows);
      }
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleExportAll() {
    try {
      const bundle = await exportAllCollectionsJsonExcludingUsers();
      downloadBlob(`dfi-erp-export-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(bundle, null, 2));
      showToast('Exported All collections JSON (users excluded).', 'success');
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleSaveNotify(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await saveNotificationsConfig(notifyCfg, profile);
      showToast('Saved config/notifications.', 'success');
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function handleTestWebhook(kind, url) {
    const res = await testGoogleChatWebhook({ kind, webhookUrl: url });
    showToast(res.message, res.ok ? 'success' : 'info');
  }

  return (
    <div className="page-stack">
      <section className="panel">
        <div className="panel-header">
          <div>
            <h3>Bulk Import (`bulkImports` &amp; OB Pseudo GRNs)</h3>
            <p className="muted">Upload CSV, preview Ready/Collision/Error, choose Skip or Merge, commit, and Undo only if zero stock moved.</p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <select value={scope} onChange={(e) => { setScope(e.target.value); setPreview([]); }}>
              <option value="raw">Raw OB Stock Import</option>
              <option value="fg">FG Serials Import</option>
            </select>
            <button type="button" className="btn btn-outline btn-sm" onClick={downloadTemplate}>
              Download Template
            </button>
          </div>
        </div>

        {!isAdmin && (
          <div className="alert alert-danger" style={{ marginTop: 10 }}>
            Commit &amp; Undo for <code>bulkImports</code> require the <strong>admin</strong> role (current role: <code>{role || 'unknown'}</code>). You opened Settings via the <code>Admin</code> mode, so Firestore Security Rules block bulk import writes.
          </div>
        )}

        <textarea
          rows={4}
          style={{ width: '100%', marginTop: 10, fontFamily: 'monospace' }}
          placeholder="Paste CSV text here or upload file below..."
          value={rawInput}
          onChange={(e) => setRawInput(e.target.value)}
        />
        <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) f.text().then(setRawInput);
            }}
          />
          <select value={collisionMode} onChange={(e) => setCollisionMode(e.target.value)}>
            <option value="Skip">Skip Collisions</option>
            <option value="Merge">Merge Collisions</option>
          </select>
          <button type="button" className="btn btn-outline btn-sm" onClick={handlePreview}>Preview Rows</button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={!isAdmin || preview.length === 0 || busy}
            onClick={handleCommitImport}
          >
            Confirm Import ({preview.filter((r) => r.status !== 'Error').length})
          </button>
        </div>

        {preview.length > 0 && (
          <div className="table-scroll" style={{ marginTop: 10 }}>
            <table className="data-table">
              <thead>
                <tr><th>#</th><th>SKU</th><th>Batch/Lot</th><th>Qty</th><th>Status</th><th>Details</th></tr>
              </thead>
              <tbody>
                {preview.map((p) => (
                  <tr key={p.rowIndex}>
                    <td>{p.rowIndex}</td>
                    <td>{p.itemCode}</td>
                    <td>{p.batch || p.lot}</td>
                    <td>{p.qty}</td>
                    <td>
                      <span className={`badge ${p.status === 'Ready' ? 'badge-emerald' : p.status === 'Collision' ? 'badge-amber' : 'badge-rose'}`}>
                        {p.status}
                      </span>
                    </td>
                    <td>{p.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {imports.length > 0 && (
          <div className="table-scroll" style={{ marginTop: 14 }}>
            <table className="data-table">
              <thead>
                <tr><th>Batch</th><th>Scope</th><th>Rows</th><th>Status</th><th>By</th><th>Action</th></tr>
              </thead>
              <tbody>
                {imports.map((b) => (
                  <tr key={b.id}>
                    <td><code>{b.batchNumber || b.id}</code></td>
                    <td>{b.scope}</td>
                    <td>{b.rowCount}</td>
                    <td>{b.status}</td>
                    <td>{b.createdBy}</td>
                    <td>
                      {b.status !== 'Undone' && isAdmin && (
                        <button type="button" className="btn btn-outline btn-sm" onClick={() => handleUndo(b.id)}>
                          Undo Batch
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

      <section className="panel">
        <div className="panel-header">
          <div>
            <h3>Export Data (CSV / JSON — Users Excluded)</h3>
            <p className="muted">Download any operational collection or export all non-user collections in one JSON snapshot.</p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <select value={exportCol} onChange={(e) => setExportCol(e.target.value)}>
              {EXPORTABLE_COLLECTIONS.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => handleExportSingle('csv')}>CSV</button>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => handleExportSingle('json')}>JSON</button>
            <button type="button" className="btn btn-primary btn-sm" onClick={handleExportAll}>All JSON (excl. users)</button>
          </div>
        </div>
      </section>

      {notifyCfg && (
        <section className="panel">
          <h3>Scheduled Google Chat Notifications (`config/notifications`)</h3>
          <p className="muted">
            Runs via scheduled Cloud Function every 15 minutes, posting at most once per IST day per alert kind.
          </p>
          {!isAdmin && (
            <div className="alert alert-danger" style={{ marginTop: 8 }}>
              Saving <code>config</code> requires the <strong>admin</strong> role (current role: <code>{role || 'unknown'}</code>). Mode <code>Admin</code> grants read access only.
            </div>
          )}
          <form onSubmit={handleSaveNotify}>
            <label className="checkbox-pill" style={{ marginTop: 8 }}>
              <input
                type="checkbox"
                checked={notifyCfg.enabled}
                disabled={!isAdmin}
                onChange={(e) => setNotifyCfg((p) => ({ ...p, enabled: e.target.checked }))}
              />
              <span>Master Notification Switch ({notifyCfg.enabled ? 'ENABLED' : 'DISABLED'})</span>
            </label>

            {['grnAlert', 'gdnAlert', 'reorderAlert'].map((k) => {
              const row = notifyCfg[k] || {};
              return (
                <div key={k} className="form-grid-3" style={{ marginTop: 10 }}>
                  <label className="checkbox-pill">
                    <input
                      type="checkbox"
                      checked={Boolean(row.enabled)}
                      disabled={!isAdmin}
                      onChange={(e) =>
                        setNotifyCfg((p) => ({ ...p, [k]: { ...p[k], enabled: e.target.checked } }))
                      }
                    />
                    <span>{k}</span>
                  </label>
                  <input
                    type="time"
                    disabled={!isAdmin}
                    value={row.timeIst || '09:00'}
                    onChange={(e) =>
                      setNotifyCfg((p) => ({ ...p, [k]: { ...p[k], timeIst: e.target.value } }))
                    }
                  />
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      type="url"
                      disabled={!isAdmin}
                      placeholder="https://chat.googleapis.com/v1/spaces/..."
                      value={row.webhookUrl || ''}
                      onChange={(e) =>
                        setNotifyCfg((p) => ({ ...p, [k]: { ...p[k], webhookUrl: e.target.value } }))
                      }
                    />
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => handleTestWebhook(k, row.webhookUrl)}
                    >
                      Test
                    </button>
                  </div>
                </div>
              );
            })}

            <div className="form-actions" style={{ marginTop: 12 }}>
              <button type="submit" className="btn btn-primary btn-sm" disabled={!isAdmin || busy}>
                {isAdmin ? 'Save Notifications Config' : 'Admin Role Required to Save Config'}
              </button>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}

// =============================================================================
// 5. Round 6 User Permissions & 28-Mode / Per-Report / canCost / attentionCards Matrix
// =============================================================================
function buildDraftForUser(u) {
  if (!u) return null;
  const hasSavedModes = Array.isArray(u.allowedModes);
  const initialModes = hasSavedModes
    ? [...u.allowedModes]
    : getTemplateModesForRole(u.role);
  const hasSavedCardKeys =
    Array.isArray(u.attentionCards) &&
    (u.attentionCards.length === 0 ||
      u.attentionCards.some((k) => ATTENTION_CARD_KEYS.includes(k)));
  return {
    uid: u.uid,
    role: u.role || 'user',
    active: u.active !== false,
    hasSavedModes,
    canCost: typeof u.canCost === 'boolean' ? u.canCost : getDefaultCanCostForRole(u.role),
    stockCsv: u.stockCsv !== false,
    allowedModes: initialModes,
    restrictReports: Array.isArray(u.allowedReports),
    allowedReports: Array.isArray(u.allowedReports)
      ? [...u.allowedReports]
      : ALL_REPORT_KEYS.map((r) => r.key),
    matchAttentionToModes: !hasSavedCardKeys,
    attentionCards: hasSavedCardKeys
      ? [...u.attentionCards]
      : computeDefaultAttentionCards(initialModes),
  };
}

export function UserPermissionsMatrix({ users, onReload }) {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const isAdmin = role === 'admin';

  const sortedUsers = [...users].sort((a, b) =>
    String(a.role || '').localeCompare(String(b.role || '')) ||
    String(a.email || '').localeCompare(String(b.email || ''))
  );

  const [selectedUid, setSelectedUid] = useState('');
  const [draftState, setDraftState] = useState(null);
  const [saving, setSaving] = useState(false);

  const selectedUser =
    sortedUsers.find((u) => u.uid === selectedUid) || sortedUsers[0] || null;
  const draft =
    draftState && selectedUser && draftState.uid === selectedUser.uid
      ? draftState
      : buildDraftForUser(selectedUser);

  const setDraft = (updater) => {
    setDraftState((prev) => {
      const base =
        prev && selectedUser && prev.uid === selectedUser.uid
          ? prev
          : buildDraftForUser(selectedUser);
      if (!base) return null;
      return typeof updater === 'function' ? updater(base) : updater;
    });
  };

  function handleSelectUser(uid) {
    setSelectedUid(uid);
    const nextUser = sortedUsers.find((u) => u.uid === uid) || null;
    setDraftState(buildDraftForUser(nextUser));
  }

  function handleApplyRoleTemplate() {
    if (!draft) return;
    const templateModes = getTemplateModesForRole(draft.role);
    setDraft((p) => ({
      ...p,
      canCost: getDefaultCanCostForRole(p.role),
      allowedModes: templateModes,
      attentionCards: p.matchAttentionToModes
        ? computeDefaultAttentionCards(templateModes)
        : p.attentionCards,
    }));
  }

  async function handleSave() {
    if (!selectedUser || !draft) return;
    if (!isAdmin) {
      showToast(
        `Cannot save users: your role is "${role}". Saving users/{uid} requires the admin role.`,
        'error'
      );
      return;
    }
    setSaving(true);
    try {
      const nextAttentionCards = draft.matchAttentionToModes
        ? computeDefaultAttentionCards(draft.allowedModes)
        : draft.attentionCards;
      await updateUserRoleAndStatus(
        selectedUser,
        {
          role: draft.role,
          active: draft.active,
          canCost: draft.canCost,
          stockCsv: draft.stockCsv,
          allowedModes: draft.allowedModes,
          allowedReports: draft.restrictReports ? draft.allowedReports : null,
          attentionCards: nextAttentionCards,
        },
        profile
      );
      showToast(
        `Saved permissions (${draft.allowedModes.length} mode(s), canCost=${draft.canCost}) for ${selectedUser.email}.`,
        'success'
      );
      setDraftState(null);
      await onReload();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel" style={{ marginTop: 14 }}>
      <div className="panel-header">
        <div>
          <h3>Users &amp; Modes: 28-Mode Access, Per-Report, `canCost`, `stockCsv` &amp; `attentionCards`</h3>
          <p className="muted">
            <code>users/{'{uid}'}.allowedModes[]</code> is the single source of truth for pages (Sidebar &amp; Route Guard).{' '}
            <code>role</code> only seeds a template when a user&apos;s array has never been saved.
          </p>
        </div>
        {!isAdmin && (
          <span className="badge badge-rose">Admin Role Required (Read-Only View)</span>
        )}
      </div>

      {!isAdmin && (
        <div className="alert alert-danger" style={{ marginTop: 10 }}>
          Settings are visible because you hold the <code>Admin</code> mode, but your role is{' '}
          <strong>{role || 'unknown'}</strong>. Only the <strong>admin</strong> role can write to{' '}
          <code>users/{'{uid}'}</code> or <code>config</code>.
        </div>
      )}

      <div className="form-grid-3" style={{ marginTop: 10 }}>
        <div className="form-group">
          <label>Select User Profile</label>
          <select value={selectedUser?.uid || ''} onChange={(e) => handleSelectUser(e.target.value)}>
            {sortedUsers.map((u) => (
              <option key={u.uid} value={u.uid}>
                {u.displayName} ({u.email}) — {u.role}
              </option>
            ))}
          </select>
        </div>
        {draft && (
          <>
            <div className="form-group">
              <label>Role (separate from modes)</label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <select
                  value={draft.role}
                  disabled={!isAdmin}
                  onChange={(e) => {
                    const r = e.target.value;
                    setDraft((p) => ({
                      ...p,
                      role: r,
                    }));
                  }}
                >
                  {ROLE_LIST.map((r) => (
                    <option key={r.id} value={r.id}>{r.label} ({r.id})</option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-outline btn-xs"
                  disabled={!isAdmin}
                  onClick={handleApplyRoleTemplate}
                  title="Overwrite ticked modes with this role's template"
                >
                  Apply Role Template
                </button>
              </div>
            </div>
            <div className="form-group" style={{ display: 'flex', gap: 10, alignItems: 'center', paddingTop: 18 }}>
              <label className="checkbox-pill">
                <input
                  type="checkbox"
                  checked={draft.canCost}
                  disabled={!isAdmin}
                  onChange={(e) => setDraft((p) => ({ ...p, canCost: e.target.checked }))}
                />
                <span>canCost</span>
              </label>
              <label className="checkbox-pill">
                <input
                  type="checkbox"
                  checked={draft.stockCsv}
                  disabled={!isAdmin}
                  onChange={(e) => setDraft((p) => ({ ...p, stockCsv: e.target.checked }))}
                />
                <span>stockCsv</span>
              </label>
            </div>
          </>
        )}
      </div>

      {draft && (
        <>
          <div style={{ marginTop: 12 }}>
            <strong style={{ fontSize: 12 }}>
              Allowed Modes ({draft.allowedModes.length} / {ALL_MODES.length})
              {!draft.hasSavedModes && ' — seeded from role template (unsaved)'}
            </strong>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
              {ALL_MODES.map((mode) => {
                const hint = MODE_PAGE_HINTS[mode] || '';
                const shortHint =
                  hint && hint.toLowerCase() !== mode.toLowerCase()
                    ? hint.replace(/\s*\([^)]*\)\s*/g, '')
                    : '';
                return (
                  <label key={mode} className="checkbox-pill" title={hint || mode}>
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={draft.allowedModes.includes(mode)}
                      onChange={() =>
                        setDraft((p) => {
                          const nextModes = p.allowedModes.includes(mode)
                            ? p.allowedModes.filter((x) => x !== mode)
                            : [...p.allowedModes, mode];
                          return {
                            ...p,
                            allowedModes: nextModes,
                            attentionCards: p.matchAttentionToModes
                              ? computeDefaultAttentionCards(nextModes)
                              : p.attentionCards,
                          };
                        })
                      }
                    />
                    <span>
                      <strong>{mode}</strong>
                      {shortHint ? (
                        <span className="muted" style={{ fontSize: 11, marginLeft: 4 }}>
                          ({shortHint})
                        </span>
                      ) : null}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <div style={{ marginTop: 14 }}>
            <label className="checkbox-pill">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={draft.restrictReports}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    restrictReports: e.target.checked,
                    allowedReports: e.target.checked ? p.allowedReports : ALL_REPORT_KEYS.map((r) => r.key),
                  }))
                }
              />
              <span>Override Per-Report Permissions (when unchecked: ALL reports allowed)</span>
            </label>
            {draft.restrictReports && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {ALL_REPORT_KEYS.map((rk) => (
                  <label key={rk.key} className="checkbox-pill">
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={draft.allowedReports.includes(rk.key)}
                      onChange={() =>
                        setDraft((p) => ({
                          ...p,
                          allowedReports: p.allowedReports.includes(rk.key)
                            ? p.allowedReports.filter((x) => x !== rk.key)
                            : [...p.allowedReports, rk.key],
                        }))
                      }
                    />
                    <span>{rk.label}</span>
                  </label>
                ))}
              </div>
            )}
          </div>

          <div style={{ marginTop: 14 }}>
            <label className="checkbox-pill">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={draft.matchAttentionToModes}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    matchAttentionToModes: e.target.checked,
                    attentionCards: e.target.checked
                      ? computeDefaultAttentionCards(p.allowedModes)
                      : p.attentionCards,
                  }))
                }
              />
              <span>Dashboard Attention Cards match allowed modes (uncheck to customize KPI cards)</span>
            </label>
            {!draft.matchAttentionToModes && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                {ALL_ATTENTION_CARDS.map((card) => (
                  <label key={card.key} className="checkbox-pill">
                    <input
                      type="checkbox"
                      disabled={!isAdmin}
                      checked={draft.attentionCards.includes(card.key)}
                      onChange={() =>
                        setDraft((p) => ({
                          ...p,
                          attentionCards: p.attentionCards.includes(card.key)
                            ? p.attentionCards.filter((x) => x !== card.key)
                            : [...p.attentionCards, card.key],
                        }))
                      }
                    />
                    <span>{card.label}</span>
                  </label>
                ))}
              </div>
            )}
          </div>

          <div className="form-actions" style={{ marginTop: 12 }}>
            <button type="button" className="btn btn-primary btn-sm" disabled={!isAdmin || saving} onClick={handleSave}>
              {saving ? 'Saving...' : isAdmin ? 'Save User Permissions' : 'Cannot Save: Admin Role Required'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
