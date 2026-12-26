import { ROLES } from '../constants/roles';
import { canUserCost } from '../../../backend/services/accessControlService';
import Icon from './Icon';

export default function AccessDenied({ moduleItem, currentRole, profile, onBack }) {
  const roleLabel = ROLES[currentRole]?.label || currentRole;
  const requiredMode =
    moduleItem.requiredModeLabel ||
    (Array.isArray(moduleItem.requiredMode)
      ? moduleItem.requiredMode.join(' / ')
      : moduleItem.requiredMode || 'Admin');
  const blockedByCanCost = Boolean(moduleItem.requiresCanCost && !canUserCost(profile));

  return (
    <section className="panel centered-panel">
      <div className="empty-icon-wrap danger">
        <Icon name="lock" size={28} />
      </div>
      <h2>Access Restricted</h2>
      <p className="muted">
        You are signed in as <strong>{roleLabel}</strong> (<code>{currentRole}</code>).
        The <strong>{moduleItem.label}</strong> page requires mode{' '}
        <code>{requiredMode}</code>
        {blockedByCanCost ? ' and canCost enabled on your profile' : ''}.
      </p>
      <div className="info-callout">
        <Icon name="info" size={16} />
        <span>
          {blockedByCanCost
            ? 'Costing pages and rupee values are blocked because canCost is turned OFF for your user profile.'
            : `Required mode: ${requiredMode}. Ask an Admin to grant "${requiredMode}" under Admin & Diagnostics → Users & Roles.`}
        </span>
      </div>
      <button type="button" className="btn btn-primary" onClick={onBack}>
        Back to Dashboard
      </button>
    </section>
  );
}
