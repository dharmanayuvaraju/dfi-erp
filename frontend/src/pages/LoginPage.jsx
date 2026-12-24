import { useState } from 'react';
import { DEMO_ACCOUNTS, ROLES } from '../constants/roles';
import { APP_CONFIG } from '../../../firebase/config';
import { useAuth } from '../context/useAuth';
import { useToast } from '../context/useToast';
import { formatFirebaseError } from '../../../backend/services/authService';
import DreamflyLogo from '../components/DreamflyLogo';
import Icon from '../components/Icon';

const FLOW_STEPS = [
  'PO',
  'GRN',
  'IQC',
  'Raw Stock',
  'WO / MR',
  'Issue',
  'FG Stock',
  'GDN',
];

// Self-registration is restricted to non-admin roles only.
const SELF_REGISTER_ROLES = Object.values(ROLES).filter((r) => r.id !== 'admin');

export default function LoginPage() {
  const { login, loginWithDemoAccount, register, authError, setAuthError } = useAuth();
  const { showToast } = useToast();

  const [mode, setMode] = useState('login'); // 'login' | 'register'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [role, setRole] = useState('purchase');
  const [submitting, setSubmitting] = useState(false);
  const [activeDemoRole, setActiveDemoRole] = useState(null);

  async function handleSubmit(e) {
    e.preventDefault();
    setSubmitting(true);
    setAuthError('');
    try {
      if (mode === 'login') {
        await login(email, password);
        showToast(`Signed in to ${APP_CONFIG.modeLabel}.`, 'success');
      } else {
        await register({ email, password, displayName, role });
        showToast(`Created training account with role: ${ROLES[role].label}.`, 'success');
      }
    } catch (err) {
      setAuthError(formatFirebaseError(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDemoLogin(account) {
    setActiveDemoRole(account.role);
    setAuthError('');
    try {
      await loginWithDemoAccount(account);
      showToast(`Signed in as ${account.displayName} (${ROLES[account.role].label}).`, 'success');
    } catch (err) {
      setAuthError(formatFirebaseError(err));
    } finally {
      setActiveDemoRole(null);
    }
  }

  async function handleEnterDemo() {
    // Signs in with a safe non-admin training account without exposing passwords.
    const starter = DEMO_ACCOUNTS.find((a) => a.role === 'purchase') || DEMO_ACCOUNTS[1];
    await handleDemoLogin(starter);
  }

  return (
    <div className="login-shell">
      <div className="login-panel-left">
        <div className="login-brand">
          <DreamflyLogo size={54} badge />
          <div>
            <div className="login-brand-name">DFI ERP Training Simulator</div>
            <div className="login-brand-sub">Company Workflow Training · v{APP_CONFIG.version}</div>
          </div>
        </div>

        <h1 className="login-hero-title">
          Learn how real factory ERP departments move data & stock.
        </h1>
        <p className="login-hero-text">
          Practice end-to-end procurement, quality inspection, raw material inventory,
          production planning, material issue, and dispatch — safely using completely
          fictional training data.
        </p>

        <div className="workflow-preview">
          <div className="workflow-preview-title">End-to-End ERP Workflow</div>
          <div className="workflow-chip-row">
            {FLOW_STEPS.map((step, i) => (
              <span key={step} className="workflow-chip-wrap">
                <span className="workflow-chip">{step}</span>
                {i < FLOW_STEPS.length - 1 && <span className="workflow-arrow">→</span>}
              </span>
            ))}
          </div>
        </div>

        <div className="cloud-status-box">
          <div className="cloud-status-header">
            <span className="env-dot" />
            <strong>Connected to {APP_CONFIG.modeLabel}</strong>
          </div>
          <div className="cloud-status-grid">
            <div>
              <span className="muted">Project ID:</span> <code>{APP_CONFIG.projectId}</code>
            </div>
            <div>
              <span className="muted">Mode:</span> <code>{APP_CONFIG.modeLabel}</code>
            </div>
          </div>
          <p className="cloud-status-note">
            Connected to {APP_CONFIG.modeLabel}, project <code>{APP_CONFIG.projectId}</code>.
            Fictional training data only.
          </p>
        </div>
      </div>

      <div className="login-panel-right">
        <div className="login-card">
          <div className="login-tabs">
            <button
              type="button"
              className={`tab-btn ${mode === 'login' ? 'active' : ''}`}
              onClick={() => {
                setMode('login');
                setAuthError('');
              }}
            >
              Sign In
            </button>
            <button
              type="button"
              className={`tab-btn ${mode === 'register' ? 'active' : ''}`}
              onClick={() => {
                setMode('register');
                setAuthError('');
              }}
            >
              Create Test User
            </button>
          </div>

          {authError && (
            <div className="alert-banner alert-danger" role="alert">
              <Icon name="alert" size={18} />
              <span>{authError}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="stack-form">
            {mode === 'register' && (
              <>
                <label className="field">
                  <span>Full Name (Fictional)</span>
                  <input
                    type="text"
                    required
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="e.g., Arjun Patel"
                  />
                </label>
                <label className="field">
                  <span>Department Role</span>
                  <select value={role} onChange={(e) => setRole(e.target.value)}>
                    {SELF_REGISTER_ROLES.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label} — {r.department}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="muted small">
                  Admin access can only be granted by an existing Administrator in Users &amp; Roles.
                </p>
              </>
            )}

            <label className="field">
              <span>Email Address</span>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="purchase.erp.demo@gmail.com"
              />
            </label>

            <label className="field">
              <span>Password</span>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
              />
            </label>

            <button
              type="submit"
              className="btn btn-primary btn-block"
              disabled={submitting || activeDemoRole !== null}
            >
              {submitting
                ? 'Connecting to Firebase Auth...'
                : mode === 'login'
                ? 'Sign In'
                : 'Create Account & Sign In'}
            </button>
          </form>

          <button
            type="button"
            className="btn btn-outline btn-block"
            disabled={submitting || activeDemoRole !== null}
            onClick={handleEnterDemo}
          >
            {activeDemoRole === 'purchase' && !email ? 'Entering training demo...' : 'Enter training demo'}
          </button>

          <div className="divider-label">
            <span>Quick Demo Role Cards</span>
          </div>

          <div className="demo-role-grid">
            {DEMO_ACCOUNTS.map((acc) => {
              const info = ROLES[acc.role];
              const isBusy = activeDemoRole === acc.role;
              return (
                <button
                  key={acc.role}
                  type="button"
                  className="demo-role-card"
                  disabled={submitting || activeDemoRole !== null}
                  onClick={() => handleDemoLogin(acc)}
                >
                  <div className="demo-role-top">
                    <span className={`badge badge-${info.color}`}>{info.label}</span>
                    {isBusy && <span className="spinner-xs" />}
                  </div>
                  <div className="demo-role-name">{acc.displayName}</div>
                  <div className="demo-role-email">{acc.email}</div>
                </button>
              );
            })}
          </div>

          <p className="login-footnote">
            Shared training environment — use fictional data only.
          </p>
        </div>
      </div>
    </div>
  );
}
