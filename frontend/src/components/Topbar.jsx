import { ROLES } from '../constants/roles';
import { APP_CONFIG } from '../../../firebase/config';
import Icon from './Icon';

export default function Topbar({ title, profile, onMenuClick, onLogout }) {
  const roleInfo = ROLES[profile?.role] || { label: profile?.role || 'User', color: 'slate' };
  const initials = (profile?.displayName || profile?.email || 'U')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="icon-btn mobile-only"
          onClick={onMenuClick}
          aria-label="Open navigation menu"
        >
          <Icon name="menu" size={20} />
        </button>
        <div>
          <h1 className="topbar-title">{title}</h1>
          <div className="topbar-subtitle">
            DFI ERP Training Simulator · {APP_CONFIG.modeLabel} ({APP_CONFIG.projectId})
          </div>
        </div>
      </div>

      <div className="topbar-right">
        {profile?.role === 'accounts' && (
          <span className="badge badge-slate">Read-Only Mode</span>
        )}
        <a
          href={APP_CONFIG.consoleUrl}
          target="_blank"
          rel="noreferrer"
          className="cloud-pill"
          title={`Open ${APP_CONFIG.modeLabel} Console`}
        >
          <span className="env-dot" />
          <span>
            {APP_CONFIG.modeLabel}: {APP_CONFIG.projectId}
          </span>
        </a>

        <div className="user-chip">
          <div className="user-avatar">{initials}</div>
          <div className="user-meta">
            <div className="user-name">{profile?.displayName || 'ERP Trainee'}</div>
            <div className="user-role-line">
              <span className={`badge badge-${roleInfo.color}`}>{roleInfo.label}</span>
            </div>
          </div>
        </div>

        <button type="button" className="btn btn-outline btn-sm" onClick={onLogout}>
          <Icon name="logout" size={15} />
          <span>Sign Out</span>
        </button>
      </div>
    </header>
  );
}
