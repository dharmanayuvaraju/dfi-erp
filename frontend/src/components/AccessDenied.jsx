import { ROLES } from '../constants/roles';
import Icon from './Icon';

export default function AccessDenied({ moduleItem, currentRole, onBack }) {
  const roleLabel = ROLES[currentRole]?.label || currentRole || 'User';
  const requiredMode =
    moduleItem.requiredModeLabel ||
    (Array.isArray(moduleItem.requiredMode)
      ? moduleItem.requiredMode.join(' / ')
      : moduleItem.requiredMode || 'Admin');

  return (
    <section className="panel centered-panel">
      <div className="empty-icon-wrap danger">
        <Icon name="lock" size={28} />
      </div>
      <h2>Access Restricted — Mode Required</h2>
      <p className="muted">
        You are signed in as <strong>{roleLabel}</strong> (<code>{currentRole || 'user'}</code>).
        The <strong>{moduleItem.label}</strong> page requires the mode{' '}
        <code>{requiredMode}</code> in your user profile&apos;s <code>allowedModes</code>.
      </p>
      <div className="info-callout">
        <Icon name="info" size={16} />
        <span>
          Required mode: <strong>{requiredMode}</strong>. Ask an Admin to tick{' '}
          <code>{requiredMode}</code> under <strong>Admin &amp; Diagnostics → Users &amp; Modes</strong>.
        </span>
      </div>
      <button type="button" className="btn btn-primary" onClick={onBack}>
        Back to Dashboard
      </button>
    </section>
  );
}
