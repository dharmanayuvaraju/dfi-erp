import { NAV_GROUPS } from '../constants/navigation';
import { canProfileAccessModule, ROLES } from '../constants/roles';
import { APP_CONFIG } from '../../../firebase/config';
import DreamflyLogo from './DreamflyLogo';
import Icon from './Icon';

const STAGE_META = {
  Overview: { tag: 'Home', color: '#38bdf8' },
  'Masters & Procurement': { tag: 'Stage 1', color: '#6366f1' },
  'Warehouse & Quality': { tag: 'Stage 2', color: '#10b981' },
  'Manufacturing & Dispatch': { tag: 'Stage 3', color: '#8b5cf6' },
  'Insights & Training': { tag: 'Stage 4', color: '#f59e0b' },
};

export default function Sidebar({ activePage, onSelect, profile, role, open, onClose, onLogout }) {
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
            DFI ERP Training Simulator · {APP_CONFIG.modeLabel} ({APP_CONFIG.projectId})
          </span>
        </div>

        <nav className="sidebar-nav" aria-label="ERP Modules">
          {NAV_GROUPS.map((group, groupIdx) => {
            const visibleItems = group.items.filter((item) =>
              canProfileAccessModule(profile || { role }, item)
            );
            if (visibleItems.length === 0) return null;
            const meta = STAGE_META[group.label] || { tag: `S${groupIdx}`, color: '#818cf8' };

            return (
              <div
                key={group.label}
                className="nav-group nav-group-stage"
                style={{ '--nav-stage-color': meta.color, '--nav-delay': `${groupIdx * 0.08}s` }}
              >
                <div className="nav-group-label nav-group-stage-head">
                  <span className="nav-stage-pill">
                    <span className="nav-stage-dot" />
                    {meta.tag}
                  </span>
                  <span>{group.label}</span>
                </div>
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
          {onLogout && (
            <button
              type="button"
              className="btn btn-outline btn-sm mobile-only drawer-signout-btn"
              onClick={() => {
                onClose();
                onLogout();
              }}
            >
              <Icon name="logout" size={15} />
              <span>Sign Out</span>
            </button>
          )}
        </div>
      </aside>
    </>
  );
}
