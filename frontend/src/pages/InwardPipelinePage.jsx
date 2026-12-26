import { useEffect, useState } from 'react';
import { listPurchaseOrders } from '../../../backend/services/poService';
import { listGrns } from '../../../backend/services/grnService';
import { listIqcs } from '../../../backend/services/iqcService';
import { formatFirebaseError } from '../../../backend/services/authService';

export default function InwardPipelinePage() {
  const [pos, setPos] = useState([]);
  const [grns, setGrns] = useState([]);
  const [iqcs, setIqcs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([listPurchaseOrders(), listGrns(), listIqcs()])
      .then(([p, g, q]) => {
        setPos(p);
        setGrns(g);
        setIqcs(q);
      })
      .catch((err) => setError(formatFirebaseError(err)))
      .finally(() => setLoading(false));
  }, []);

  const openPos = pos.filter((p) => !['Received', 'Short-closed', 'Cancelled'].includes(p.status));
  const pendingIqcGrns = grns.filter((g) => g.status === 'Pending IQC');
  const pendingInward = iqcs.filter((i) => i.inwardStatus === 'Pending Inward' && i.totalAccepted > 0);
  const inwardedGrns = grns.filter((g) => g.status === 'Inwarded' && !g.isPseudo);

  return (
    <div className="page-stack">
      <div className="page-header">
        <div>
          <h2>Inward Pipeline</h2>
          <p className="muted">
            End-to-end receipt progress: Open PO → Pending IQC → Accepted (Pending Inward) → Stocked.
          </p>
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-top"><span className="kpi-title">Open / Partly Received POs</span></div>
          <div className="kpi-value">{openPos.length}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top"><span className="kpi-title">GRNs in Pending IQC</span></div>
          <div className="kpi-value">{pendingIqcGrns.length}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top"><span className="kpi-title">IQC Passed Awaiting Inward</span></div>
          <div className="kpi-value">{pendingInward.length}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top"><span className="kpi-title">Completed Inward GRNs</span></div>
          <div className="kpi-value">{inwardedGrns.length}</div>
        </div>
      </div>

      <section className="panel">
        <h3>GRN Pipeline Status ({grns.length} receipts)</h3>
        {loading ? (
          <p className="muted">Loading inward pipeline...</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>GRN</th>
                  <th>PO</th>
                  <th>Party</th>
                  <th>Qty</th>
                  <th>GRN Status</th>
                  <th>Stock Impacted</th>
                </tr>
              </thead>
              <tbody>
                {grns.map((g) => (
                  <tr key={g.id}>
                    <td><code>{g.grnNumber || g.id}</code></td>
                    <td>{g.poNumber}</td>
                    <td>{g.supplierName}</td>
                    <td>{g.totalReceivedQty}</td>
                    <td><span className="badge badge-blue">{g.status}</span></td>
                    <td>{g.stockImpacted ? 'Yes' : 'No'}</td>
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
