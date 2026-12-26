import { useCallback, useEffect, useState } from 'react';
import {
  ITEM_CATEGORIES,
  ITEM_UOMS,
  createItem,
  listItems,
  toggleItemActive,
  updateItem,
} from '../../../backend/services/itemService';
import {
  deleteTestDocument,
  toggleTestDataFlag,
} from '../../../backend/services/testDataService';
import { COLLECTIONS } from '../../../firebase/collections';
import { formatFirebaseError } from '../../../backend/services/authService';
import { canRoleAccess } from '../constants/roles';
import { canUserCost } from '../../../backend/services/accessControlService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatInr } from '../utils/formatters';
import ConfirmDialog from '../components/ConfirmDialog';
import Icon from '../components/Icon';

const EMPTY_FORM = {
  code: '',
  description: '',
  category: 'Raw Material',
  uom: 'NOS',
  reorderLevel: '25',
  unitCost: '0',
  active: true,
};

export default function ItemsPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const canEdit = canRoleAccess(role, ['purchase', 'stores']);
  const showCost = canUserCost(profile);

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [showTestData, setShowTestData] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const [showForm, setShowForm] = useState(false);
  const [editingCode, setEditingCode] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const loadItems = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const rows = await listItems();
      setItems(rows);
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    listItems()
      .then((rows) => {
        if (active) {
          setItems(rows);
          setError('');
        }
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

  function openCreate() {
    setEditingCode(null);
    setForm(EMPTY_FORM);
    setShowForm(true);
  }

  function openEdit(item) {
    setEditingCode(item.code);
    setForm({
      code: item.code,
      description: item.description || '',
      category: item.category || 'Raw Material',
      uom: item.uom || 'NOS',
      reorderLevel: String(item.reorderLevel ?? 0),
      unitCost: String(item.unitCost ?? 0),
      active: item.active !== false,
    });
    setShowForm(true);
  }

  async function handleSave(e) {
    e.preventDefault();
    setSaving(true);
    try {
      if (editingCode) {
        await updateItem(editingCode, form, profile);
        showToast(`Updated SKU ${editingCode}.`, 'success');
      } else {
        const created = await createItem(form, profile);
        showToast(`Created SKU ${created.code}.`, 'success');
      }
      setShowForm(false);
      setEditingCode(null);
      setForm(EMPTY_FORM);
      await loadItems();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(item) {
    try {
      await toggleItemActive(item, profile);
      showToast(`${item.code} marked ${item.active ? 'Inactive' : 'Active'}.`, 'success');
      await loadItems();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleToggleTest(item) {
    try {
      const nextFlag = await toggleTestDataFlag(
        {
          collectionName: COLLECTIONS.ITEMS,
          docId: item.id,
          label: `${item.code} (${item.description})`,
          isTestData: !item.isTestData,
        },
        profile
      );
      showToast(`${item.code} ${nextFlag ? 'marked as Test Data' : 'restored'}.`, 'success');
      await loadItems();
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
          collectionName: COLLECTIONS.ITEMS,
          docId: target.id,
          label: `${target.code} (${target.description})`,
        },
        profile
      );
      showToast(`Deleted test item ${target.code}.`, 'success');
      await loadItems();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  const filtered = items.filter((item) => {
    if (!showTestData && item.isTestData) return false;
    if (categoryFilter !== 'All' && item.category !== categoryFilter) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      (item.code || '').toLowerCase().includes(q) ||
      (item.description || '').toLowerCase().includes(q) ||
      (item.category || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Master SKU catalog in <code>items</code>. Document ID = uppercase item code inside a
            Firestore transaction to prevent duplicate SKUs.
          </p>
        </div>
        <div className="toolbar-actions">
          {canEdit && (
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Icon name="plus" size={16} />
              <span>New Item / SKU</span>
            </button>
          )}
          <button type="button" className="btn btn-outline" onClick={loadItems} disabled={loading}>
            <Icon name="refresh" size={15} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {!canEdit && (
        <div className="info-callout">
          <Icon name="info" size={16} />
          <span>
            Read-only view for <strong>{role}</strong>. Only <strong>Purchase</strong>,{' '}
            <strong>Stores</strong>, or <strong>Admin</strong> can create or modify SKUs.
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
              <h2>{editingCode ? `Edit SKU: ${editingCode}` : 'Create New Item / SKU'}</h2>
              <p className="muted small">Example: CEL-001 (Battery Cell), CBL-001 (Copper Cable)</p>
            </div>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => setShowForm(false)}
            >
              Cancel
            </button>
          </div>
          <form onSubmit={handleSave} className="form-grid">
            <label className="field">
              <span>Item Code (Unique SKU) *</span>
              <input
                type="text"
                required
                disabled={Boolean(editingCode)}
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
                placeholder="e.g., BMS-002"
              />
            </label>
            <label className="field field-span-2">
              <span>Description *</span>
              <input
                type="text"
                required
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="e.g., Smart BMS Module 48V"
              />
            </label>
            <label className="field">
              <span>Category</span>
              <select
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
              >
                {ITEM_CATEGORIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Unit of Measurement (UOM)</span>
              <select value={form.uom} onChange={(e) => setForm({ ...form, uom: e.target.value })}>
                {ITEM_UOMS.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Reorder Level</span>
              <input
                type="number"
                min="0"
                step="1"
                required
                value={form.reorderLevel}
                onChange={(e) => setForm({ ...form, reorderLevel: e.target.value })}
              />
            </label>
            {showCost && (
              <label className="field">
                <span>Reference Unit Cost (₹)</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={form.unitCost}
                  onChange={(e) => setForm({ ...form, unitCost: e.target.value })}
                />
              </label>
            )}
            <label className="field checkbox-field">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(e) => setForm({ ...form, active: e.target.checked })}
              />
              <span>Active SKU (available in PO & BOM)</span>
            </label>
            <div className="form-actions field-span-full">
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Saving...' : editingCode ? 'Save Changes' : 'Create SKU'}
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>
              Item Master <span className="badge badge-slate">{filtered.length} SKUs</span>
            </h2>
            <p className="muted small">Preventing duplicates via atomic Firestore document IDs</p>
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
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="All">All Categories</option>
              {ITEM_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <input
              type="search"
              className="search-input"
              placeholder="Search code or description..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Item Code</th>
                <th>Description</th>
                <th>Category</th>
                <th>UOM</th>
                <th className="num">Reorder Level</th>
                {showCost && <th className="num">Std Cost (₹)</th>}
                <th>Status</th>
                {canEdit && <th className="num">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={canEdit ? 8 : 7} className="table-empty">
                    Loading items...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={canEdit ? 8 : 7} className="table-empty">
                    No items found. Create a SKU or click "Seed Sample Demo Data" on Dashboard.
                  </td>
                </tr>
              ) : (
                filtered.map((item) => (
                  <tr key={item.id} className={item.isTestData ? 'row-test-data' : ''}>
                    <td>
                      <code className="code-pill">{item.code}</code>
                      {item.isTestData && (
                        <div>
                          <span className="badge badge-test">Test Data</span>
                        </div>
                      )}
                    </td>
                    <td>{item.description}</td>
                    <td>
                      <span
                        className={`badge ${
                          item.category === 'Finished Goods' ? 'badge-violet' : 'badge-blue'
                        }`}
                      >
                        {item.category}
                      </span>
                    </td>
                    <td>{item.uom}</td>
                    <td className="num">{item.reorderLevel}</td>
                    {showCost && <td className="num">{formatInr(Number(item.unitCost || 0))}</td>}
                    <td>
                      <span
                        className={`badge ${item.active !== false ? 'badge-emerald' : 'badge-slate'}`}
                      >
                        {item.active !== false ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    {canEdit && (
                      <td className="num nowrap">
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn btn-outline btn-xs"
                            onClick={() => openEdit(item)}
                          >
                            <Icon name="edit" size={13} /> Edit
                          </button>
                          <button
                            type="button"
                            className="btn btn-outline btn-xs"
                            onClick={() => handleToggle(item)}
                          >
                            {item.active !== false ? 'Deactivate' : 'Activate'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-outline btn-xs"
                            onClick={() => handleToggleTest(item)}
                          >
                            {item.isTestData ? 'Unmark Test' : 'Mark Test'}
                          </button>
                          {role === 'admin' && (
                            <button
                              type="button"
                              className="btn btn-danger btn-xs"
                              onClick={() => setDeleteTarget(item)}
                              title="One-click delete test item"
                            >
                              <Icon name="trash" size={12} /> Delete
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete item ${deleteTarget?.code}?`}
        message="This permanently removes this test item SKU and logs TEST_DATA_DELETED. Deletion is blocked if stock or non-test POs/MRs reference it."
        danger
        confirmLabel="Delete Test Item"
        onConfirm={handleConfirmDeleteTest}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
