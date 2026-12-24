import { NAV_GROUPS } from '../constants/navigation';
import { canRoleAccess, ROLES } from '../constants/roles';
import { APP_CONFIG } from '../../../firebase/config';
import DreamflyLogo from './DreamflyLogo';
import Icon from './Icon';

export default function Sidebar({ activePage, onSelect, role, open, onClose }) {
  const roleInfo = ROLES[role];

  return (
    <>
      {open && <div className="sidebar-backdrop" onClick={onClose} />}
      <aside className={`sidebar ${open ? 'sidebar-open' : ''}`}>
        <div className="sidebar-brand">
          <DreamflyLogo size={42} badge />
          <div>
            <div className="brand-title">DFI ERP Simulator</div>
            <div className="brand-sub">v{APP_CONFIG.version}</div>
          </div>
        </div>

        <div className="sidebar-env">
          <span className="env-dot" />
          <span>
            {APP_CONFIG.modeLabel}: {APP_CONFIG.projectId}
          </span>
        </div>

        <nav className="sidebar-nav" aria-label="ERP Modules">
          {NAV_GROUPS.map((group) => {
            const visibleItems = group.items.filter((item) =>
              canRoleAccess(role, item.allowedRoles)
            );
            if (visibleItems.length === 0) return null;

            return (
              <div key={group.label} className="nav-group">
                <div className="nav-group-label">{group.label}</div>
                {visibleItems.map((item) => {
                  const isActive = activePage === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`nav-item ${isActive ? 'active' : ''}`}
                      onClick={() => {
                        onSelect(item.id);
                        onClose();
                      }}
                      title={item.description}
                    >
                      <Icon name={item.icon} size={17} className="nav-icon" />
                      <span className="nav-label">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-role-card">
            <div className="sidebar-role-title">Signed in as {roleInfo?.label || role}</div>
            <div className="sidebar-role-desc">{roleInfo?.department || 'Training User'}</div>
          </div>
        </div>
      </aside>
    </>
  );
}
