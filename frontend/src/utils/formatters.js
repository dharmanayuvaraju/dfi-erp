// =============================================================================
// Shared UI Date, Timestamp & Work Order Label Formatters
// =============================================================================

export function toJsDate(ts) {
  if (!ts) return null;
  if (typeof ts.toDate === 'function') return ts.toDate();
  if (typeof ts === 'object' && typeof ts.seconds === 'number') {
    return new Date(ts.seconds * 1000);
  }
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatShortTime(ts) {
  const d = toJsDate(ts);
  if (!d) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatUpdatedClock(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString(undefined, {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Unique, self-describing Work Order dropdown option label (Section 1.2):
 * "WO-0005 · FG-DFI-BP · 5 units · created 24 Dec 10:51 · WIP"
 */
export function formatWorkOrderLabel(wo) {
  if (!wo) return '';
  const woNum = wo.woNumber || wo.id;
  const sku = wo.finishedProductCode || '—';
  const qty = Number(wo.plannedQty || 0);
  const d = toJsDate(wo.createdAt);
  let createdPart = 'demo seed';
  if (d) {
    const day = String(d.getDate()).padStart(2, '0');
    const mon = d.toLocaleString('en-US', { month: 'short' });
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    createdPart = `created ${day} ${mon} ${hh}:${mm}`;
  }
  const status = wo.status || 'WIP';
  return `${woNum} · ${sku} · ${qty} units · ${createdPart} · ${status}`;
}

export function formatLocalDateKey(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Filters auditLogs rows by time preset (`all` | `1h` | `5h` | `yesterday` | `date`)
 * and optional YYYY-MM-DD `customDate`.
 */
export function filterAuditLogsByTime(logs, { preset = 'all', customDate = '' } = {}) {
  if (!Array.isArray(logs) || preset === 'all') return logs || [];
  const now = new Date();
  const nowMs = now.getTime();

  return logs.filter((entry) => {
    const d = toJsDate(entry?.timestamp);
    if (!d) return false;
    const ms = d.getTime();

    if (preset === '1h') {
      return ms >= nowMs - 3600 * 1000 && ms <= nowMs + 60000;
    }
    if (preset === '5h') {
      return ms >= nowMs - 5 * 3600 * 1000 && ms <= nowMs + 60000;
    }
    if (preset === 'yesterday') {
      const y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      return formatLocalDateKey(d) === formatLocalDateKey(y);
    }
    if (preset === 'date') {
      if (!customDate) return true;
      return formatLocalDateKey(d) === customDate;
    }
    return true;
  });
}

export function describeAuditTimeFilter(preset, customDate) {
  if (preset === '1h') return 'Last 1 hr';
  if (preset === '5h') return 'Last 5 hrs';
  if (preset === 'yesterday') return 'Yesterday';
  if (preset === 'date' && customDate) return customDate;
  return 'All time';
}

/**
 * Formats Indian Rupee currency in Indian grouping (1,725 / 3,24,000),
 * with no decimals unless there are paise (Round 2).
 */
export function formatInr(amount, { showSymbol = true } = {}) {
  if (amount === null || amount === undefined || amount === '') return '—';
  const num = Number(amount);
  if (Number.isNaN(num)) return '—';
  const rounded = Math.round(num * 100) / 100;
  const hasPaise = Math.abs(rounded - Math.trunc(rounded)) > 0.0001;
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: hasPaise ? 2 : 0,
    maximumFractionDigits: hasPaise ? 2 : 0,
  }).format(rounded);
  return showSymbol ? `₹${formatted}` : formatted;
}

export function formatInrUnit(amount, uom = '') {
  const base = formatInr(amount);
  if (base === '—') return '—';
  return uom ? `${base} / ${uom}` : base;
}
