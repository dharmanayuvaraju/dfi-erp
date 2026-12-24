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
