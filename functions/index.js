// =============================================================================
// Round 5 Item 7: Scheduled ERP Alert Dispatcher (Every 15 Minutes, IST-aware)
// =============================================================================
// Reads `config/notifications`. Runs every 15 minutes, compares current IST time
// against each enabled alert (`grnAlert`, `gdnAlert`, `reorderAlert`), and posts
// at most once per IST calendar day (`lastSentDate`) to its Google Chat webhook.
// =============================================================================

const { onSchedule } = require('firebase-functions/v2/scheduler');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

initializeApp();
const db = getFirestore();

function getIstClock(now = new Date()) {
  const istString = now.toLocaleString('en-CA', {
    timeZone: 'Asia/Kolkata',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const [datePart, timePart] = istString.split(',').map((s) => s.trim());
  const [hh, mm] = (timePart || '00:00').split(':').map(Number);
  return {
    dateKey: datePart, // YYYY-MM-DD in IST
    minutesOfDay: hh * 60 + mm,
    hhmm: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
  };
}

function parseHhMm(hhmm) {
  const [h, m] = String(hhmm || '09:00').split(':').map(Number);
  return (Number.isNaN(h) ? 9 : h) * 60 + (Number.isNaN(m) ? 0 : m);
}

async function buildDigestMessage(kind) {
  if (kind === 'grnAlert') {
    const snap = await db.collection('grn').where('status', '==', 'Pending IQC').get();
    return `[DFI ERP GRN Digest] ${snap.size} GRN(s) currently in Pending IQC.`;
  }
  if (kind === 'gdnAlert') {
    const snap = await db.collection('salesDispatch').where('status', '!=', 'Dispatched').get();
    return `[DFI ERP GDN Digest] ${snap.size} dispatch order(s) awaiting GDN completion.`;
  }
  // reorderAlert
  const [itemsSnap, stockSnap] = await Promise.all([
    db.collection('items').get(),
    db.collection('rawStock').get(),
  ]);
  const totals = new Map();
  stockSnap.forEach((d) => {
    const s = d.data();
    totals.set(s.itemCode, (totals.get(s.itemCode) || 0) + Number(s.qty || 0));
  });
  const low = [];
  itemsSnap.forEach((d) => {
    const it = d.data();
    if (it.category === 'Finished Goods' || !it.active) return;
    const bal = totals.get(it.code) || 0;
    if (bal <= Number(it.reorderLevel || 0)) {
      low.push(`${it.code} (${bal}/${it.reorderLevel})`);
    }
  });
  return `[DFI ERP Reorder Alert] ${low.length} item(s) at or below reorder level: ${low.slice(0, 8).join(', ') || 'None'}.`;
}

exports.dispatchScheduledErpAlerts = onSchedule('every 15 minutes', async () => {
  const cfgRef = db.collection('config').doc('notifications');
  const cfgSnap = await cfgRef.get();
  if (!cfgSnap.exists) return;

  const cfg = cfgSnap.data();
  if (!cfg.enabled) return;

  const ist = getIstClock();
  const kinds = ['grnAlert', 'gdnAlert', 'reorderAlert'];
  const updates = {};

  for (const kind of kinds) {
    const alertCfg = cfg[kind];
    if (!alertCfg?.enabled || !alertCfg?.webhookUrl) continue;
    if (alertCfg.lastSentDate === ist.dateKey) continue; // At most once per day per kind!

    const targetMins = parseHhMm(alertCfg.timeIst);
    if (ist.minutesOfDay < targetMins) continue;

    const text = await buildDigestMessage(kind);
    await fetch(alertCfg.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ text }),
    });

    updates[`${kind}.lastSentDate`] = ist.dateKey;
    updates[`${kind}.lastSentAt`] = FieldValue.serverTimestamp();
  }

  if (Object.keys(updates).length > 0) {
    await cfgRef.update(updates);
  }
});
