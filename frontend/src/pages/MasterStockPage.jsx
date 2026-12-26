import { useEffect, useState } from 'react';
import { listRawLog, listRawStock } from '../../../backend/services/inventoryService';
import { listFgStock } from '../../../backend/services/fgService';
import { listGrns } from '../../../backend/services/grnService';
import { listWorkOrders } from '../../../backend/services/productionService';
import { computeFgLotValue, computeRawLotValue } from '../../../backend/services/costingService';
import { exportRowsToCsv } from '../../../backend/services/reportService';
import { canUserCost, canUserExportStockCsv } from '../../../backend/services/accessControlService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { useAuth } from '../context/useAuth';
import { formatInr } from '../utils/formatters';
import Icon from '../components/Icon';

export default function MasterStockPage() {
  const { profile } = useAuth();
  const showCost = canUserCost(profile);
  const allowCsv = canUserExportStockCsv(profile);

  const [rawLots, setRawLots] = useState([]);
  const [fgLots, setFgLots] = useState([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([listRawStock(), listFgStock(), listGrns(), listWorkOrders(), listRawLog(300)])
      .then(([raw, fg, grns, wos, rawLogs]) => {
        const grnMap = new Map(grns.map((g) => [g.id, g]));
        const woMap = new Map(wos.map((w) => [w.woNumber || w.id, w]));

        setRawLots(
          raw.map((l) => {
            const val = computeRawLotValue(l, grnMap);
            return { ...l, ...val };
          })
        );
        setFgLots(
          fg.map((l) => {
            const val = computeFgLotValue(l, woMap, rawLogs, grnMap);
            return { ...l, ...val };
          })
        );
      })
      .catch((err) => setError(formatFirebaseError(err)))
      .finally(() => setLoading(false));
  }, []);

  const q = search.trim().toLowerCase();
  const filteredRaw = rawLots.filter(
    (l) =>
      !q ||
      (l.itemCode || '').toLowerCase().includes(q) ||
      (l.grnNumber || l.batch || '').toLowerCase().includes(q) ||
      (l.bin || '').toLowerCase().includes(q)
  );
  const filteredFg = fgLots.filter(
    (l) =>
      !q ||
      (l.itemCode || '').toLowerCase().includes(q) ||
      (l.lot || '').toLowerCase().includes(q)
  );

  const rawTotalValue = filteredRaw.reduce((s, r) => s + Number(r.totalValue || 0), 0);
  const fgTotalValue = filteredFg.reduce((s, r) => s + Number(r.totalValue || 0), 0);

  function exportMasterCsv() {
    const combined = [
      ...filteredRaw.map((l) => ({
        scope: 'RAW',
        id: l.id,
        itemCode: l.itemCode,
        ref: l.grnNumber || l.batch,
        bin: l.bin,
        qty: l.qty,
        uom: l.uom,
        ...(showCost ? { unitCost: l.unitCost, totalValue: l.totalValue } : {}),
      })),
      ...filteredFg.map((l) => ({
        scope: 'FG',
        id: l.id,
        itemCode: l.itemCode,
        ref: l.lot,
        bin: l.bin,
        qty: l.qty,
        uom: l.uom,
        ...(showCost ? { unitCost: l.unitCost, totalValue: l.totalValue } : {}),
      })),
    ];
    const cols = [
      { key: 'scope', label: 'Scope' },
      { key: 'id', label: 'Lot ID' },
      { key: 'itemCode', label: 'SKU' },
      { key: 'ref', label: 'GRN / Lot' },
      { key: 'bin', label: 'Bin' },
      { key: 'qty', label: 'Qty' },
      { key: 'uom', label: 'UOM' },
    ];
    if (showCost) {
      cols.push({ key: 'unitCost', label: 'Unit Cost (INR)' }, { key: 'totalValue', label: 'Value (INR)' });
    }
    exportRowsToCsv('master-stock.csv', cols, combined);
  }

  return (
    <div className="page-stack">
      <div className="page-header">
        <div>
          <h2>Master Stock Registry</h2>
          <p className="muted">
            Values are computed dynamically on read (GRN unitCost / WO build cost), never saved on stock docs.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            type="search"
            placeholder="Filter SKU, GRN, bin..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {allowCsv && (
            <button type="button" className="btn btn-outline btn-sm" onClick={exportMasterCsv}>
              <Icon name="download" size={14} /> Export CSV
            </button>
          )}
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      {showCost && (
        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-top"><span className="kpi-title">Raw Valuation (Computed)</span></div>
            <div className="kpi-value">{formatInr(rawTotalValue)}</div>
            <div className="kpi-sub">{filteredRaw.length} raw lots</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-top"><span className="kpi-title">FG Valuation (Computed)</span></div>
            <div className="kpi-value">{formatInr(fgTotalValue)}</div>
            <div className="kpi-sub">{filteredFg.length} FG lots</div>
          </div>
        </div>
      )}

      <section className="panel">
        <h3>Raw Material Lots (`item~grn~bin`)</h3>
        {loading ? (
          <p className="muted">Loading master stock...</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Lot ID</th>
                  <th>SKU</th>
                  <th>GRN</th>
                  <th>Bin</th>
                  <th>Qty</th>
                  {showCost && <th>Unit Cost</th>}
                  {showCost && <th>Lot Value</th>}
                </tr>
              </thead>
              <tbody>
                {filteredRaw.map((l) => (
                  <tr key={l.id}>
                    <td><code>{l.id}</code></td>
                    <td><strong>{l.itemCode}</strong></td>
                    <td>{l.grnNumber || l.sourceGrn || '—'}</td>
                    <td>{l.bin}</td>
                    <td>{l.qty} {l.uom}</td>
                    {showCost && <td>{formatInr(l.unitCost)}</td>}
                    {showCost && <td><strong>{formatInr(l.totalValue)}</strong></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <h3>Finished Goods Lots</h3>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Lot ID</th>
                <th>SKU</th>
                <th>Lot</th>
                <th>Bin</th>
                <th>Qty</th>
                {showCost && <th>Build Unit Cost</th>}
                {showCost && <th>Lot Value</th>}
              </tr>
            </thead>
            <tbody>
              {filteredFg.map((l) => (
                <tr key={l.id}>
                  <td><code>{l.id}</code></td>
                  <td><strong>{l.itemCode}</strong></td>
                  <td>{l.lot}</td>
                  <td>{l.bin}</td>
                  <td>{l.qty} {l.uom}</td>
                  {showCost && <td>{formatInr(l.unitCost)}</td>}
                  {showCost && <td><strong>{formatInr(l.totalValue)}</strong></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
