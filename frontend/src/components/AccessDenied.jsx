import { ROLES } from '../constants/roles';
import Icon from './Icon';

export default function AccessDenied({ moduleItem, currentRole, onBack }) {
  const roleLabel = ROLES[currentRole]?.label || currentRole;
  const required = (moduleItem.allowedRoles || [])
    .map((r) => ROLES[r]?.label || r)
    .join(', ');

  return (
    <section className="panel centered-panel">
      <div className="empty-icon-wrap danger">
        <Icon name="lock" size={28} />
      </div>
      <h2>Access Restricted by Role Permissions</h2>
      <p className="muted">
        You are currently signed in as <strong>{roleLabel}</strong> (<code>{currentRole}</code>).
        The <strong>{moduleItem.label}</strong> module is restricted to: <strong>{required}</strong>.
      </p>
      <div className="info-callout">
        <Icon name="info" size={16} />
        <span>
          This demonstrates ERP role-based access control (RBAC) enforced both in the UI and in{' '}
          <code>firestore.rules</code>. Sign out and choose one of the allowed demo roles to test this module.
        </span>
      </div>
      <button type="button" className="btn btn-primary" onClick={onBack}>
        Back to Dashboard
      </button>
    </section>
  );
}
