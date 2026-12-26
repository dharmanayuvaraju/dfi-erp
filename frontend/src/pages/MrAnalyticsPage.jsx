import { useEffect, useState } from 'react';
import { listMaterialRequests } from '../../../backend/services/mrService';
import { listRawLog } from '../../../backend/services/inventoryService';
import { listGrns } from '../../../backend/services/grnService';
import { canUserCost } from '../../../backend/services/accessControlService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { useAuth } from '../context/useAuth';
import { formatInr } from '../utils/formatters';

export default function MrAnalyticsPage() {
  const { profile } = useAuth();
  const hasCostPerm = canUserCost(profile);
  const [mrs, setMrs] = useState([]);
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(hasCostPerm);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!hasCostPerm) {
      return;
    }
    let active = true;
    Promise.all([listMaterialRequests(), listRawLog(300), listGrns()])
      .then(([mrList, rawLogs, grnList]) => {
        if (!active) return;
        const grnMap = new Map(grnList.map((g) => [g.id, g]));
        const costByMr = new Map();

        for (const l of rawLogs) {
          if (l.direction === 'OUT' || Number(l.qtyChange) < 0) {
            const ref = l.referenceDoc || 'UNLINKED';
            const grn = grnMap.get(l.grnNumber || '');
            const uc = Number(grn?.unitCost ?? l.unitCostSnapshot ?? 0);
            const qty = Math.abs(Number(l.qty ?? l.qtyChange ?? 0));
            const cur = costByMr.get(ref) || { issuedQty: 0, totalCost: 0, lines: 0 };
            cur.issuedQty += qty;
            cur.totalCost += qty * uc;
            cur.lines += 1;
            costByMr.set(ref, cur);
          }
        }

        setMrs(mrList);
        setRows(
          mrList.map((m) => {
            const stats = costByMr.get(m.mrNumber || m.id) || { issuedQty: 0, totalCost: 0, lines: 0 };
            return {
              ...m,
              ledgerIssuedQty: stats.issuedQty,
              totalCost: Math.round(stats.totalCost * 100) / 100,
              issueEvents: stats.lines,
            };
          })
        );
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
  }, [hasCostPerm]);

  if (!hasCostPerm) {
    return (
      <section className="panel centered-panel">
        <h3>MR Analytics Blocked</h3>
        <p className="muted">canCost is turned OFF for your user profile.</p>
      </section>
    );
  }

  const grandTotal = rows.reduce((s, r) => s + Number(r.totalCost || 0), 0);

  return (
    <div className="page-stack">
      <div className="page-header">
        <div>
          <h2>MR Analytics &amp; Consumption Costing</h2>
          <p className="muted">
            Material issue cost computed live from GRN unitCost (requires <code>canCost</code>).
          </p>
        </div>
        <span className="badge badge-indigo">Total Issued Value: {formatInr(grandTotal)}</span>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      <section className="panel">
        {loading ? (
          <p className="muted">Calculating consumption analytics...</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>MR No.</th>
                  <th>Work Order</th>
                  <th>Product</th>
                  <th>Status</th>
                  <th>Requested</th>
                  <th>Issued</th>
                  <th>Consumption Value</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="empty-cell">No MR records ({mrs.length}).</td>
                  </tr>
                ) : (
                  rows.map((r) => (
                    <tr key={r.id}>
                      <td><code>{r.mrNumber || r.id}</code></td>
                      <td><strong>{r.woNumber}</strong></td>
                      <td>{r.finishedProductCode}</td>
                      <td><span className="badge badge-blue">{r.status}</span></td>
                      <td>{r.totalRequestedQty}</td>
                      <td>{r.totalIssuedQty}</td>
                      <td><strong>{formatInr(r.totalCost)}</strong></td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
