import { useEffect, useRef, useState } from 'react';
import { describeAuditTimeFilter } from '../utils/formatters';
import Icon from './Icon';

const PRESET_OPTIONS = [
  { id: 'all', label: 'All time' },
  { id: '1h', label: 'Last 1 hr' },
  { id: '5h', label: 'Last 5 hrs' },
  { id: 'yesterday', label: 'Yesterday' },
];

export default function AuditTimeFilter({
  preset,
  customDate,
  onChangePreset,
  onChangeDate,
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const activeLabel = describeAuditTimeFilter(preset, customDate);
  const isFiltered = preset !== 'all' && !(preset === 'date' && !customDate);

  return (
    <div className="audit-filter-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`btn btn-sm ${isFiltered ? 'btn-primary' : 'btn-outline'}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
      >
        <Icon name="filter" size={14} />
        <span>Filter{isFiltered ? `: ${activeLabel}` : ''}</span>
      </button>

      {isFiltered && (
        <button
          type="button"
          className="btn btn-outline btn-xs"
          onClick={() => {
            onChangePreset('all');
            onChangeDate('');
            setOpen(false);
          }}
        >
          Clear
        </button>
      )}

      {open && (
        <div className="audit-filter-menu" role="menu">
          {PRESET_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="menuitem"
              className={`audit-filter-opt ${preset === opt.id ? 'active' : ''}`}
              onClick={() => {
                onChangePreset(opt.id);
                if (opt.id !== 'date') setOpen(false);
              }}
            >
              {opt.label}
            </button>
          ))}

          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8, marginTop: 2 }}>
            <label className="field" style={{ margin: 0 }}>
              <span className="small muted">Particular date</span>
              <input
                type="date"
                value={customDate}
                onChange={(e) => {
                  const val = e.target.value;
                  onChangeDate(val);
                  onChangePreset(val ? 'date' : 'all');
                }}
              />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
