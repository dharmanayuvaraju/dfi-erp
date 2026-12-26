import { useCallback, useEffect, useState } from 'react';
import { listItems } from '../../../backend/services/itemService';
import { listRawStock } from '../../../backend/services/inventoryService';
import { calculateBomRequirements, listBoms, saveBom } from '../../../backend/services/bomService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { hasModeAccess } from '../../../backend/services/accessControlService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import Icon from '../components/Icon';

export default function BomPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const canEdit = role !== 'accounts' && hasModeAccess(profile, ['MR Work Order', 'SKU Edit', 'Admin']);

  const [boms, setBoms] = useState([]);
  const [items, setItems] = useState([]);
  const [rawStock, setRawStock] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [selectedBomId, setSelectedBomId] = useState('');
  const [calcQty, setCalcQty] = useState('10');

  const [showForm, setShowForm] = useState(false);
  const [fgCode, setFgCode] = useState('');
  const [version, setVersion] = useState('v1.0');
  const [components, setComponents] = useState([{ itemCode: '', qty: '1' }]);
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [bomRows, itemRows, stockRows] = await Promise.all([
        listBoms(),
        listItems(),
        listRawStock(),
      ]);
      setBoms(bomRows);
      setItems(itemRows);
      setRawStock(stockRows);
      if (bomRows.length > 0 && !selectedBomId) {
        setSelectedBomId(bomRows[0].id);
      }
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, [selectedBomId]);

  useEffect(() => {
    let active = true;
    Promise.all([listBoms(), listItems(), listRawStock()])
      .then(([bomRows, itemRows, stockRows]) => {
        if (!active) return;
        setBoms(bomRows);
        setItems(itemRows);
        setRawStock(stockRows);
        if (bomRows.length > 0) setSelectedBomId(bomRows[0].id);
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

  const rawByItem = rawStock.reduce((acc, row) => {
    acc[row.itemCode] = (acc[row.itemCode] || 0) + Number(row.qty || 0);
    return acc;
  }, {});

  const fgItems = items.filter((i) => !i.isTestData && i.category === 'Finished Goods');
  const rawItems = items.filter((i) => !i.isTestData && i.category !== 'Finished Goods');
  const activeBom = boms.find((b) => b.id === selectedBomId) || boms[0] || null;
  const requirements = calculateBomRequirements(activeBom, calcQty);

  function openEditBom(bom) {
    setFgCode(bom.finishedProductCode);
    setVersion(bom.version || 'v1.0');
    setComponents(
      (bom.components || []).map((c) => ({ itemCode: c.itemCode, qty: String(c.qty) }))
    );
    setShowForm(true);
  }

  function openNewBom() {
    setFgCode(fgItems[0]?.code || '');
    setVersion('v1.0');
    setComponents([{ itemCode: '', qty: '1' }]);
    setShowForm(true);
  }

  async function handleSaveBom(e) {
    e.preventDefault();
    const finishedProduct = fgItems.find((f) => f.code === fgCode);
    const enriched = components.map((c) => {
      const it = rawItems.find((r) => r.code === c.itemCode);
      return {
        itemCode: c.itemCode,
        description: it?.description || c.itemCode,
        uom: it?.uom || 'NOS',
        qty: c.qty,
      };
    });

    setSaving(true);
    try {
      const bomId = await saveBom({ finishedProduct, version, components: enriched }, profile);
      showToast(`Saved BOM ${bomId}.`, 'success');
      setShowForm(false);
      setSelectedBomId(bomId);
      await loadAll();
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
            Define finished-product recipes in <code>boms</code> and calculate exact raw material
            requirements against live stock.
          </p>
        </div>
        <div className="toolbar-actions">
          {canEdit && (
            <button type="button" className="btn btn-primary" onClick={openNewBom}>
              <Icon name="plus" size={16} />
              <span>Create / Update BOM</span>
            </button>
          )}
          <button type="button" className="btn btn-outline" onClick={loadAll} disabled={loading}>
            <Icon name="refresh" size={15} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="alert-banner alert-danger" role="alert">
          <Icon name="alert" size={18} />
          <span>{error}</span>
        </div>
      )}

      {showForm && (
        <section className="panel">
          <div className="panel-header">
            <h2>Save Bill of Materials (BOM)</h2>
            <button type="button" className="btn btn-outline btn-sm" onClick={() => setShowForm(false)}>
              Cancel
            </button>
          </div>
          <form onSubmit={handleSaveBom} className="stack-form">
            <div className="form-grid">
              <label className="field field-span-2">
                <span>Finished Product *</span>
                <select required value={fgCode} onChange={(e) => setFgCode(e.target.value)}>
                  <option value="">Select finished good...</option>
                  {fgItems.map((f) => (
                    <option key={f.code} value={f.code}>
                      {f.code} — {f.description}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>BOM Version</span>
                <input type="text" value={version} onChange={(e) => setVersion(e.target.value)} />
              </label>
            </div>
            <div className="line-items-box">
              <div className="line-items-header">
                <h3>Components Required per 1 Unit</h3>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setComponents((p) => [...p, { itemCode: '', qty: '1' }])}
                >
                  <Icon name="plus" size={14} /> Add Component
                </button>
              </div>
              {components.map((comp, idx) => (
                <div key={idx} className="po-line-row" style={{ gridTemplateColumns: '2.5fr 1fr auto' }}>
                  <label className="field">
                    <span>Raw Material SKU *</span>
                    <select
                      required
                      value={comp.itemCode}
                      onChange={(e) =>
                        setComponents((prev) =>
                          prev.map((c, i) => (i === idx ? { ...c, itemCode: e.target.value } : c))
                        )
                      }
                    >
                      <option value="">Select component...</option>
                      {rawItems.map((r) => (
                        <option key={r.code} value={r.code}>
                          {r.code} — {r.description} ({r.uom})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>Qty / Unit *</span>
                    <input
                      type="number"
                      min="0.01"
                      step="any"
                      required
                      value={comp.qty}
                      onChange={(e) =>
                        setComponents((prev) =>
                          prev.map((c, i) => (i === idx ? { ...c, qty: e.target.value } : c))
                        )
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className="icon-btn"
                    disabled={components.length === 1}
                    onClick={() => setComponents((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label="Remove component"
                  >
                    <Icon name="trash" size={15} />
                  </button>
                </div>
              ))}
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Saving BOM...' : 'Save BOM'}
              </button>
            </div>
          </form>
        </section>
      )}

      {loading ? (
        <section className="panel table-empty">Loading BOMs...</section>
      ) : !activeBom ? (
        <section className="panel table-empty">
          No BOMs defined yet. Click "Seed Sample Demo Data" on Dashboard or create one above.
        </section>
      ) : (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>
                {activeBom.finishedProductName}{' '}
                <code className="code-pill">{activeBom.finishedProductCode}</code>
                <span className="badge badge-indigo">{activeBom.version || 'v1.0'}</span>
              </h2>
              <p className="muted small">
                Material requirement calculator compared against live <code>rawStock</code>
              </p>
            </div>
            <div className="toolbar-actions">
              {boms.length > 1 && (
                <select
                  className="search-input"
                  value={activeBom.id}
                  onChange={(e) => setSelectedBomId(e.target.value)}
                >
                  {boms.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.finishedProductCode} — {b.finishedProductName}
                    </option>
                  ))}
                </select>
              )}
              <label className="inline-calc-field">
                <span className="muted small">Build Qty:</span>
                <input
                  type="number"
                  min="1"
                  className="qty-input"
                  value={calcQty}
                  onChange={(e) => setCalcQty(e.target.value)}
                />
              </label>
              {canEdit && (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => openEditBom(activeBom)}
                >
                  <Icon name="edit" size={14} /> Edit BOM
                </button>
              )}
            </div>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Component SKU</th>
                  <th>Description</th>
                  <th className="num">Qty / Unit</th>
                  <th className="num">Total Required ({calcQty || 0} units)</th>
                  <th className="num">Available Raw Stock</th>
                  <th className="num">Shortfall</th>
                  <th>Readiness</th>
                </tr>
              </thead>
              <tbody>
                {requirements.map((req) => {
                  const avail = rawByItem[req.itemCode] || 0;
                  const shortfall = Math.max(0, req.requiredQty - avail);
                  return (
                    <tr key={req.itemCode}>
                      <td><code className="code-pill">{req.itemCode}</code></td>
                      <td>{req.description}</td>
                      <td className="num">{req.qtyPerUnit} {req.uom}</td>
                      <td className="num"><strong>{req.requiredQty}</strong> {req.uom}</td>
                      <td className="num">{avail} {req.uom}</td>
                      <td className="num">
                        {shortfall > 0 ? (
                          <strong className="text-rose">{shortfall} {req.uom}</strong>
                        ) : (
                          '0'
                        )}
                      </td>
                      <td>
                        {shortfall > 0 ? (
                          <span className="badge badge-rose">Shortage</span>
                        ) : (
                          <span className="badge badge-emerald">Ready</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
