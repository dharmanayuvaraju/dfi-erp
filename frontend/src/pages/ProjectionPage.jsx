import { useEffect, useState } from 'react';
import { listWorkOrders } from '../../../backend/services/productionService';
import { listRawStock } from '../../../backend/services/inventoryService';
import { listItems } from '../../../backend/services/itemService';
import { formatFirebaseError } from '../../../backend/services/authService';

export default function ProjectionPage() {
  const [rows, setRows] = useState([]);
  const [openOrders, setOpenOrders] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([listWorkOrders(), listRawStock(), listItems()])
      .then(([wos, stock, items]) => {
        const active = wos.filter((w) => w.status === 'WIP' || w.status === 'Hold');
        setOpenOrders(active.length);

        const stockBySku = new Map();
        for (const s of stock) {
          stockBySku.set(s.itemCode, (stockBySku.get(s.itemCode) || 0) + Number(s.qty || 0));
        }

        const demandBySku = new Map();
        for (const wo of active) {
          for (const mat of wo.requiredMaterials || []) {
            demandBySku.set(
              mat.itemCode,
              (demandBySku.get(mat.itemCode) || 0) + Number(mat.requiredQty || 0)
            );
          }
        }

        const projected = items
          .filter((i) => i.category !== 'Finished Goods')
          .map((it) => {
            const onHand = stockBySku.get(it.code) || 0;
            const demand = demandBySku.get(it.code) || 0;
            const net = onHand - demand;
            return {
              itemCode: it.code,
              description: it.description,
              uom: it.uom,
              onHand,
              demand,
              shortage: net < 0 ? Math.abs(net) : 0,
              surplus: net > 0 ? net : 0,
            };
          });
        setRows(projected);
      })
      .catch((err) => setError(formatFirebaseError(err)))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="page-stack">
      <div className="page-header">
        <div>
          <h2>Material Requirement Projection</h2>
          <p className="muted">
            Compares active WIP/Hold Work Order BOM demand ({openOrders} order(s)) against live raw stock.
          </p>
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      <section className="panel">
        {loading ? (
          <p className="muted">Calculating MRP projection...</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Description</th>
                  <th>On Hand</th>
                  <th>Active WO Demand</th>
                  <th>Projected Surplus</th>
                  <th>Shortage</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.itemCode}>
                    <td><strong>{r.itemCode}</strong></td>
                    <td>{r.description}</td>
                    <td>{r.onHand} {r.uom}</td>
                    <td>{r.demand} {r.uom}</td>
                    <td>{r.surplus} {r.uom}</td>
                    <td>
                      {r.shortage > 0 ? (
                        <span className="badge badge-rose">{r.shortage} {r.uom} short</span>
                      ) : (
                        <span className="badge badge-emerald">Covered</span>
                      )}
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
