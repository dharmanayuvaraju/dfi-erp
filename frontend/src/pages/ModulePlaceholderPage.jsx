import Icon from '../components/Icon';

export default function ModulePlaceholderPage({ moduleItem, onBack }) {
  const requiredMode =
    moduleItem.requiredModeLabel ||
    (Array.isArray(moduleItem.requiredMode)
      ? moduleItem.requiredMode.join(' / ')
      : moduleItem.requiredMode || 'All Modes');

  return (
    <section className="panel blueprint-panel">
      <div className="blueprint-header">
        <div className="blueprint-icon">
          <Icon name={moduleItem.icon} size={26} />
        </div>
        <div>
          <div className="blueprint-badges">
            <span className="badge badge-indigo">Scheduled for Phase {moduleItem.phase}</span>
            <span className="badge badge-slate">Blueprint Preview</span>
          </div>
          <h2>{moduleItem.label}</h2>
          <p className="muted">{moduleItem.description}</p>
        </div>
      </div>

      <div className="blueprint-grid">
        <div className="blueprint-card">
          <h3>Required Mode Key</h3>
          <p>{requiredMode}</p>
        </div>
        <div className="blueprint-card">
          <h3>Firestore Collections</h3>
          <div className="chip-list">
            {(moduleItem.collections || []).map((col) => (
              <code key={col} className="code-pill">
                {col}
              </code>
            ))}
          </div>
        </div>
      </div>

      {moduleItem.rules && moduleItem.rules.length > 0 && (
        <div className="blueprint-rules">
          <h3>Core Business Rules Enforced in Phase {moduleItem.phase}</h3>
          <ul>
            {moduleItem.rules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="info-callout">
        <Icon name="info" size={16} />
        <span>
          Phase 1 establishes project setup, Firebase Cloud connection, RBAC login, security
          rules, and the live ERP Dashboard. Say <strong>"Continue to Phase {moduleItem.phase}"</strong>{' '}
          when you are ready to implement this module!
        </span>
      </div>

      <button type="button" className="btn btn-outline" onClick={onBack}>
        Back to Dashboard
      </button>
    </section>
  );
}
