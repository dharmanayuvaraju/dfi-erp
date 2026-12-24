import { useCallback, useEffect, useState } from 'react';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../../firebase/config';
import { COLLECTIONS } from '../../../firebase/collections';
import { resetMutableDemoData } from '../../../backend/services/adminService';
import { formatFirebaseError } from '../../../backend/services/authService';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatUpdatedClock } from '../utils/formatters';
import ConfirmDialog from '../components/ConfirmDialog';
import Icon from '../components/Icon';

const EXERCISES = [
  {
    step: 1,
    key: 'po',
    title: 'Create a Purchase Order (PO)',
    page: 'procurement',
    department: 'Purchase',
    whatToDo: 'Select an active supplier and order raw material SKUs (e.g., 50 × CASE-001 from ShieldMold).',
    collections: 'purchaseOrders, counters/PO, auditLogs',
    stockImpact: 'No stock change',
    nextModule: 'GRN (Goods Receipt Note)',
  },
  {
    step: 2,
    key: 'grn',
    title: 'Receive Material Through GRN',
    page: 'grn',
    department: 'Stores',
    whatToDo: 'Open GRN, pick a pending PO, enter a supplier invoice number, and record received quantities.',
    collections: 'grn, purchaseOrders, counters/GR, auditLogs',
    stockImpact: 'No stock change (GRN ≠ Stock)',
    nextModule: 'IQC (Incoming Quality Control)',
  },
  {
    step: 3,
    key: 'iqc',
    title: 'Inspect Material Through IQC',
    page: 'iqc',
    department: 'Quality',
    whatToDo: 'Select a Pending IQC GRN, split received qty into Accepted and Rejected, and choose a rejection reason if any units fail.',
    collections: 'iqc, grn, rejections (if rejected > 0), counters/IQC, auditLogs',
    stockImpact: 'No stock change (IQC ≠ Stock)',
    nextModule: 'Raw Material Inward (Stores)',
  },
  {
    step: 4,
    key: 'rawInward',
    title: 'Inward Accepted Material into Raw Stock',
    page: 'raw-stock',
    department: 'Stores',
    whatToDo: 'Go to Raw Material Inventory → Raw Material Inward, pick your Pending Inward IQC, assign a Batch and Storage Bin, and post inward.',
    collections: 'rawStock, rawLog (INWARD), iqc, grn, auditLogs',
    stockImpact: '+ Raw Material Stock',
    nextModule: 'Production / Work Orders',
  },
  {
    step: 5,
    key: 'wo',
    title: 'Create a Production / Work Order',
    page: 'production',
    department: 'Production',
    whatToDo: 'Select DFI Battery Pack (FG-DFI-BP), enter a build quantity, and review the auto-calculated BOM requirements.',
    collections: 'productionOrders, counters/WO, auditLogs',
    stockImpact: 'No stock change yet',
    nextModule: 'Material Request (MR)',
  },
  {
    step: 6,
    key: 'mr',
    title: 'Raise a Material Request (MR)',
    page: 'mr',
    department: 'Production',
    whatToDo: 'Select a WIP Work Order and submit a Material Request listing required raw materials and live available stock.',
    collections: 'mr, mrItems, counters/MR, auditLogs',
    stockImpact: 'No stock change yet',
    nextModule: 'Material Issue (Stores)',
  },
  {
    step: 7,
    key: 'issue',
    title: 'Issue Raw Materials Against MR',
    page: 'material-issue',
    department: 'Stores',
    whatToDo: 'Pick a Pending MR, select a pending SKU line, choose a batch/bin with enough qty, enter receiving employee, and issue atomically.',
    collections: 'rawStock, rawLog (ISSUE), mr, mrItems, auditLogs',
    stockImpact: '− Raw Material Stock',
    nextModule: 'Complete Production',
  },
  {
    step: 8,
    key: 'fgInward',
    title: 'Complete WO & Inward Finished Goods',
    page: 'finished-goods',
    department: 'Production / Stores',
    whatToDo: 'Mark the Work Order as Completed, then inward finished goods with lot, bin FG-01, and auto-generated serial numbers.',
    collections: 'fgStock, fgLog (INWARD), productionOrders, counters/FG_SERIAL, auditLogs',
    stockImpact: '+ Finished Goods Stock',
    nextModule: 'Sales Dispatch / GDN',
  },
  {
    step: 9,
    key: 'gdn',
    title: 'Dispatch Finished Goods Through GDN',
    page: 'dispatch',
    department: 'Dispatch',
    whatToDo: 'Create a customer Dispatch Request (or pick DSP-0001), choose an eligible FG lot/bin, and generate a sequential GDN (GD-0001).',
    collections: 'salesDispatch, gdn, fgStock, fgLog (DISPATCH), counters/GD, auditLogs',
    stockImpact: '− Finished Goods Stock',
    nextModule: 'Reports & CSV Export',
  },
  {
    step: 10,
    key: 'report',
    title: 'Export a Report to CSV',
    page: 'reports',
    department: 'Accounts / All Roles',
    whatToDo: 'Open Reports & CSV Export, filter any report table, and click Export CSV.',
    collections: 'Read-only across ERP collections',
    stockImpact: 'No stock change',
    nextModule: 'Admin Diagnostics',
  },
];

async function checkLiveProgress() {
  const safeHas = async (colName, ...constraints) => {
    try {
      const q = constraints.length
        ? query(collection(db, colName), ...constraints)
        : collection(db, colName);
      const snap = await getDocs(q);
      return snap.size > 0;
    } catch {
      return false;
    }
  };

  const [po, grn, iqc, rawInward, wo, mr, issue, fgInward, gdn] = await Promise.all([
    safeHas(COLLECTIONS.PURCHASE_ORDERS),
    safeHas(COLLECTIONS.GRN),
    safeHas(COLLECTIONS.IQC),
    safeHas(COLLECTIONS.RAW_LOG, where('type', '==', 'INWARD')),
    safeHas(COLLECTIONS.PRODUCTION_ORDERS),
    safeHas(COLLECTIONS.MR),
    safeHas(COLLECTIONS.RAW_LOG, where('type', '==', 'ISSUE')),
    safeHas(COLLECTIONS.FG_LOG, where('type', '==', 'INWARD')),
    safeHas(COLLECTIONS.GDN),
  ]);

  let report;
  try {
    report = localStorage.getItem('dfi_erp_report_exported') === 'true';
  } catch {
    report = false;
  }

  return { po, grn, iqc, rawInward, wo, mr, issue, fgInward, gdn, report };
}

export default function TrainingPage({ onNavigate }) {
  const { profile, role } = useAuth();
  const { showToast } = useToast();

  const [progress, setProgress] = useState({});
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState('');
  const [showResetModal, setShowResetModal] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetAbortIssues, setResetAbortIssues] = useState([]);

  const loadProgress = useCallback(async () => {
    setLoading(true);
    try {
      setProgress(await checkLiveProgress());
      setLastUpdated(formatUpdatedClock());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    checkLiveProgress()
      .then((res) => {
        if (active) {
          setProgress(res);
          setLastUpdated(formatUpdatedClock());
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleConfirmReset() {
    setShowResetModal(false);
    setResetting(true);
    setResetAbortIssues([]);
    try {
      const res = await resetMutableDemoData(profile);
      showToast(
        `Reset complete: cleared ${res.totalDeleted} docs, re-based ledgers & synced counters.`,
        'success'
      );
      await loadProgress();
    } catch (err) {
      if (err?.code === 'RESET_DIAGNOSTICS_FAILED' && Array.isArray(err.issues)) {
        setResetAbortIssues(err.issues);
      }
      showToast(formatFirebaseError(err), 'error');
    } finally {
      setResetting(false);
    }
  }

  const doneCount = EXERCISES.filter((ex) => Boolean(progress[ex.key])).length;
  const pct = Math.round((doneCount / EXERCISES.length) * 100);

  return (
    <div className="dashboard-stack">
      <div className="dashboard-toolbar">
        <div>
          <p className="muted">
            Live workflow progress computed directly from Firestore documents:{' '}
            <strong>{loading ? '—' : `${doneCount} / ${EXERCISES.length} (${pct}%)`}</strong>
          </p>
        </div>
        <div className="toolbar-actions">
          <button type="button" className="btn btn-outline" onClick={loadProgress} disabled={loading}>
            <Icon name="refresh" size={15} />
            <span>Refresh Progress</span>
          </button>
          {lastUpdated && <span className="updated-stamp">Updated {lastUpdated}</span>}
          {role === 'admin' && (
            <button
              type="button"
              className="btn btn-outline"
              disabled={resetting}
              onClick={() => setShowResetModal(true)}
            >
              <Icon name="refresh" size={15} />
              <span>{resetting ? 'Resetting...' : 'Reset Demo Data'}</span>
            </button>
          )}
        </div>
      </div>

      {resetAbortIssues.length > 0 && (
        <div className="alert-banner alert-danger" role="alert">
          <Icon name="alert" size={18} />
          <div>
            <strong>Reset aborted: the dataset would not reconcile. Nothing was changed.</strong>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {resetAbortIssues.map((i, idx) => (
                <li key={idx}>
                  <code>{i.doc}</code>: {i.message}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      <div className="progress-track" aria-label={`Training progress ${pct}%`}>
        <div className="progress-fill" style={{ width: `${pct}%` }} />
      </div>

      <div className="exercise-grid">
        {EXERCISES.map((ex) => {
          const isDone = Boolean(progress[ex.key]);
          return (
            <article key={ex.step} className={`panel exercise-card ${isDone ? 'exercise-done' : ''}`}>
              <div className="exercise-header">
                <div className="exercise-title-row">
                  <span className={`badge ${isDone ? 'badge-emerald' : 'badge-indigo'}`}>
                    {isDone ? `✓ Step ${ex.step}` : `Step ${ex.step}`}
                  </span>
                  <span className="badge badge-slate">{ex.department}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-outline btn-xs"
                  onClick={() => onNavigate(ex.page)}
                >
                  Open Module →
                </button>
              </div>
              <h3>{ex.title}</h3>
              <p className="muted small">{ex.whatToDo}</p>
              <div className="exercise-meta">
                <div>
                  <span className="meta-label">Firestore Collections:</span>{' '}
                  <code className="code-pill">{ex.collections}</code>
                </div>
                <div>
                  <span className="meta-label">Stock Impact:</span>{' '}
                  <span
                    className={`badge ${
                      ex.stockImpact.startsWith('+')
                        ? 'badge-emerald'
                        : ex.stockImpact.startsWith('−')
                        ? 'badge-rose'
                        : 'badge-amber'
                    }`}
                  >
                    {ex.stockImpact}
                  </span>
                </div>
                <div>
                  <span className="meta-label">Next Module:</span> <strong>{ex.nextModule}</strong>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      <ConfirmDialog
        open={showResetModal}
        title="Reset Demo Data?"
        message="This deletes all training documents and stock history in this dataset and re-seeds the demo data. It cannot be undone."
        requireText="RESET"
        danger
        confirmLabel="Reset Demo Data"
        onConfirm={handleConfirmReset}
        onCancel={() => setShowResetModal(false)}
      />
    </div>
  );
}
