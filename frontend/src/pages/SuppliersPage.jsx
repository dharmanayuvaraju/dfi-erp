import { useCallback, useEffect, useState } from 'react';
import {
  createSupplier,
  listSuppliers,
  toggleSupplierActive,
  updateSupplier,
} from '../../../backend/services/supplierService';
import {
  deleteTestDocument,
  toggleTestDataFlag,
} from '../../../backend/services/testDataService';
import { COLLECTIONS } from '../../../firebase/collections';
import { formatFirebaseError } from '../../../backend/services/authService';
import { hasModeAccess } from '../../../backend/services/accessControlService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import ConfirmDialog from '../components/ConfirmDialog';
import Icon from '../components/Icon';

const EMPTY_FORM = {
  code: '',
  name: '',
  category: 'Battery Cells',
  contact: '',
  email: '',
  phone: '',
  city: '',
  leadTimeDays: '7',
  active: true,
};

export default function SuppliersPage() {
  const { profile, role } = useAuth();
  const { showToast } = useToast();
  const canEdit = role !== 'accounts' && hasModeAccess(profile, ['Procurement', 'Admin']);

  const [suppliers, setSuppliers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [showTestData, setShowTestData] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const [showForm, setShowForm] = useState(false);
  const [editingCode, setEditingCode] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const loadSuppliers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setSuppliers(await listSuppliers());
    } catch (err) {
      setError(formatFirebaseError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    listSuppliers()
      .then((rows) => {
        if (active) {
          setSuppliers(rows);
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

  function openEdit(s) {
    setEditingCode(s.code);
    setForm({
      code: s.code,
      name: s.name || '',
      category: s.category || 'General',
      contact: s.contact || '',
      email: s.email || '',
      phone: s.phone || '',
      city: s.city || '',
      leadTimeDays: String(s.leadTimeDays ?? 7),
      active: s.active !== false,
    });
    setShowForm(true);
  }

  async function handleSave(e) {
    e.preventDefault();
    setSaving(true);
    try {
      if (editingCode) {
        await updateSupplier(editingCode, form, profile);
        showToast(`Updated supplier ${editingCode}.`, 'success');
      } else {
        const created = await createSupplier(form, profile);
        showToast(`Added supplier ${created.code}.`, 'success');
      }
      setShowForm(false);
      setEditingCode(null);
      setForm(EMPTY_FORM);
      await loadSuppliers();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(s) {
    try {
      await toggleSupplierActive(s, profile);
      showToast(`${s.code} marked ${s.active ? 'Inactive' : 'Active'}.`, 'success');
      await loadSuppliers();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  async function handleToggleTest(s) {
    try {
      const nextFlag = await toggleTestDataFlag(
        {
          collectionName: COLLECTIONS.SUPPLIERS,
          docId: s.id,
          label: `${s.code} (${s.name})`,
          isTestData: !s.isTestData,
        },
        profile
      );
      showToast(`${s.code} ${nextFlag ? 'marked as Test Data' : 'restored'}.`, 'success');
      await loadSuppliers();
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
          collectionName: COLLECTIONS.SUPPLIERS,
          docId: target.id,
          label: `${target.code} (${target.name})`,
        },
        profile
      );
      showToast(`Deleted test supplier ${target.code}.`, 'success');
      await loadSuppliers();
    } catch (err) {
      showToast(formatFirebaseError(err), 'error');
    }
  }

  const filtered = suppliers.filter((s) => {
    if (!showTestData && s.isTestData) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      (s.code || '').toLowerCase().includes(q) ||
      (s.name || '').toLowerCase().includes(q) ||
      (s.city || '').toLowerCase().includes(q) ||
      (s.category || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Fictional approved vendor directory stored in <code>suppliers</code>. Only active
            suppliers appear when creating Purchase Orders.
          </p>
        </div>
        <div className="toolbar-actions">
          {canEdit && (
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Icon name="plus" size={16} />
              <span>Add Supplier</span>
            </button>
          )}
          <button
            type="button"
            className="btn btn-outline"
            onClick={loadSuppliers}
            disabled={loading}
          >
            <Icon name="refresh" size={15} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {!canEdit && (
        <div className="info-callout">
          <Icon name="info" size={16} />
          <span>
            Read-only view for <strong>{role}</strong>. Only <strong>Purchase</strong> or{' '}
            <strong>Admin</strong> can manage suppliers.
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
              <h2>{editingCode ? `Edit Supplier: ${editingCode}` : 'Add Fictional Supplier'}</h2>
              <p className="muted small">Use fictional contact details and dummy @gmail.com emails.</p>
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
              <span>Supplier Code *</span>
              <input
                type="text"
                required
                disabled={Boolean(editingCode)}
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
                placeholder="e.g., SUP-005"
              />
            </label>
            <label className="field field-span-2">
              <span>Company Name *</span>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g., BrightPack Components"
              />
            </label>
            <label className="field">
              <span>Category</span>
              <input
                type="text"
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                placeholder="Battery Cells"
              />
            </label>
            <label className="field">
              <span>Contact Person</span>
              <input
                type="text"
                value={form.contact}
                onChange={(e) => setForm({ ...form, contact: e.target.value })}
                placeholder="e.g., R. Sharma"
              />
            </label>
            <label className="field">
              <span>Email (Dummy @gmail.com)</span>
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="vendor.demo@gmail.com"
              />
            </label>
            <label className="field">
              <span>Phone</span>
              <input
                type="text"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="98000-11105"
              />
            </label>
            <label className="field">
              <span>City</span>
              <input
                type="text"
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
                placeholder="Pune"
              />
            </label>
            <label className="field">
              <span>Lead Time (Days)</span>
              <input
                type="number"
                min="0"
                value={form.leadTimeDays}
                onChange={(e) => setForm({ ...form, leadTimeDays: e.target.value })}
              />
            </label>
            <label className="field checkbox-field">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(e) => setForm({ ...form, active: e.target.checked })}
              />
              <span>Active Supplier</span>
            </label>
            <div className="form-actions field-span-full">
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Saving...' : editingCode ? 'Save Changes' : 'Add Supplier'}
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>
              Approved Suppliers <span className="badge badge-slate">{filtered.length}</span>
            </h2>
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
            <input
              type="search"
              className="search-input"
              placeholder="Search supplier or city..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Supplier Name</th>
                <th>Category</th>
                <th>Contact & Email</th>
                <th>City</th>
                <th className="num">Lead Time</th>
                <th>Status</th>
                {canEdit && <th className="num">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={canEdit ? 8 : 7} className="table-empty">
                    Loading suppliers...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={canEdit ? 8 : 7} className="table-empty">
                    No suppliers found.
                  </td>
                </tr>
              ) : (
                filtered.map((s) => (
                  <tr key={s.id} className={s.isTestData ? 'row-test-data' : ''}>
                    <td>
                      <code className="code-pill">{s.code}</code>
                      {s.isTestData && (
                        <div>
                          <span className="badge badge-test">Test Data</span>
                        </div>
                      )}
                    </td>
                    <td className="font-semibold">{s.name}</td>
                    <td>{s.category || '—'}</td>
                    <td>
                      <div>{s.contact || '—'}</div>
                      <div className="muted small">{s.email || s.phone || ''}</div>
                    </td>
                    <td>{s.city || '—'}</td>
                    <td className="num">{s.leadTimeDays ?? '—'} d</td>
                    <td>
                      <span
                        className={`badge ${s.active !== false ? 'badge-emerald' : 'badge-slate'}`}
                      >
                        {s.active !== false ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    {canEdit && (
                      <td className="num nowrap">
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn btn-outline btn-xs"
                            onClick={() => openEdit(s)}
                          >
                            <Icon name="edit" size={13} /> Edit
                          </button>
                          <button
                            type="button"
                            className="btn btn-outline btn-xs"
                            onClick={() => handleToggle(s)}
                          >
                            {s.active !== false ? 'Deactivate' : 'Activate'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-outline btn-xs"
                            onClick={() => handleToggleTest(s)}
                          >
                            {s.isTestData ? 'Unmark Test' : 'Mark Test'}
                          </button>
                          {role === 'admin' && (
                            <button
                              type="button"
                              className="btn btn-danger btn-xs"
                              onClick={() => setDeleteTarget(s)}
                              title="One-click delete test supplier"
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
        title={`Delete supplier ${deleteTarget?.code}?`}
        message="This permanently removes this test supplier and logs TEST_DATA_DELETED. Deletion is blocked if non-test POs or GRNs reference it."
        danger
        confirmLabel="Delete Test Supplier"
        onConfirm={handleConfirmDeleteTest}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
