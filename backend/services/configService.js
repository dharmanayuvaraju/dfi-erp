// =============================================================================
// Centralized System Config & Per-SKU Settings Service (Rounds 1, 2, 4, 5)
// =============================================================================

import {
  collection,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import {
  ALLOWED_GST_MODES,
  DEFAULT_FG_SERIAL_MAX_LEN,
  DEFAULT_GST_MODE,
  DEFAULT_RETEST_CRITICAL_DAYS,
  DEFAULT_RETEST_NEEDED_DAYS,
} from './productionStatuses';
import { logAuditEvent } from './auditService';

export async function getCostingConfig() {
  const snap = await getDoc(doc(db, COLLECTIONS.CONFIG, 'costing'));
  if (!snap.exists()) {
    return { gstMode: DEFAULT_GST_MODE, updatedAt: null };
  }
  const mode = snap.data().gstMode;
  return {
    ...snap.data(),
    gstMode: ALLOWED_GST_MODES.includes(mode) ? mode : DEFAULT_GST_MODE,
  };
}

export async function saveCostingConfig({ gstMode }, currentUser) {
  if (currentUser?.role !== 'admin') {
    throw new Error('Only Admin can change global costing configuration (config/costing).');
  }
  if (!ALLOWED_GST_MODES.includes(gstMode)) {
    throw new Error(`Invalid gstMode "${gstMode}". Allowed: ${ALLOWED_GST_MODES.join(', ')}.`);
  }
  await setDoc(
    doc(db, COLLECTIONS.CONFIG, 'costing'),
    {
      gstMode,
      updatedAt: serverTimestamp(),
      updatedBy: currentUser.email,
    },
    { merge: true }
  );
  await logAuditEvent({
    action: 'COSTING_CONFIG_UPDATED',
    module: 'config',
    performedBy: currentUser,
    docRef: 'config/costing',
    newStatus: gstMode,
    details: `Set global gstMode = "${gstMode}". Note: changing gstMode does not mutate stock quantities.`,
  });
  return { gstMode };
}

export async function getSerialRulesConfig() {
  const snap = await getDoc(doc(db, COLLECTIONS.CONFIG, 'serialRules'));
  if (!snap.exists()) {
    return {
      requireWoSerialList: false,
      scanEveryFgSerial: false,
      fgSerialMaxLength: DEFAULT_FG_SERIAL_MAX_LEN,
    };
  }
  const d = snap.data();
  return {
    requireWoSerialList: Boolean(d.requireWoSerialList),
    scanEveryFgSerial: Boolean(d.scanEveryFgSerial),
    fgSerialMaxLength: Number(d.fgSerialMaxLength || DEFAULT_FG_SERIAL_MAX_LEN),
    updatedAt: d.updatedAt || null,
  };
}

export async function saveSerialRulesConfig(payload, currentUser) {
  if (currentUser?.role !== 'admin') {
    throw new Error('Only Admin can change serial rules (config/serialRules).');
  }
  const maxLen = Number(payload.fgSerialMaxLength || DEFAULT_FG_SERIAL_MAX_LEN);
  if (Number.isNaN(maxLen) || maxLen < 4 || maxLen > 64) {
    throw new Error('FG serial max length must be between 4 and 64 characters.');
  }
  const next = {
    requireWoSerialList: Boolean(payload.requireWoSerialList),
    scanEveryFgSerial: Boolean(payload.scanEveryFgSerial),
    fgSerialMaxLength: maxLen,
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.email,
  };
  await setDoc(doc(db, COLLECTIONS.CONFIG, 'serialRules'), next, { merge: true });
  await logAuditEvent({
    action: 'SERIAL_RULES_UPDATED',
    module: 'config',
    performedBy: currentUser,
    docRef: 'config/serialRules',
    details: `Updated FG serial rules (requireWoSerialList=${next.requireWoSerialList}, scanEveryFgSerial=${next.scanEveryFgSerial}, maxLen=${maxLen}).`,
  });
  return next;
}

export async function getRetestConfig() {
  const snap = await getDoc(doc(db, COLLECTIONS.CONFIG, 'retest'));
  if (!snap.exists()) {
    return {
      criticalDays: DEFAULT_RETEST_CRITICAL_DAYS,
      retestDays: DEFAULT_RETEST_NEEDED_DAYS,
    };
  }
  const d = snap.data();
  return {
    criticalDays: Number(d.criticalDays || DEFAULT_RETEST_CRITICAL_DAYS),
    retestDays: Number(d.retestDays || DEFAULT_RETEST_NEEDED_DAYS),
  };
}

export async function listSkuSettings() {
  const snap = await getDocs(collection(db, COLLECTIONS.ERP_SKU_SETTINGS));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function saveSkuSettings(itemCode, payload, currentUser) {
  const code = String(itemCode || '').trim().toUpperCase();
  if (!code) throw new Error('SKU code is required.');
  const criticalDays = Number(payload.criticalDays ?? DEFAULT_RETEST_CRITICAL_DAYS);
  const retestDays = Number(payload.retestDays ?? DEFAULT_RETEST_NEEDED_DAYS);
  if (Number.isNaN(criticalDays) || criticalDays < 1) {
    throw new Error('Critical aging days must be at least 1.');
  }
  if (Number.isNaN(retestDays) || retestDays < criticalDays) {
    throw new Error('Retest needed days must be >= critical aging days.');
  }
  const next = {
    itemCode: code,
    criticalDays,
    retestDays,
    serialMaxLength: payload.serialMaxLength ? Number(payload.serialMaxLength) : null,
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.email,
  };
  await setDoc(doc(db, COLLECTIONS.ERP_SKU_SETTINGS, code), next, { merge: true });
  await logAuditEvent({
    action: 'SKU_SETTINGS_UPDATED',
    module: 'erpSkuSettings',
    performedBy: currentUser,
    docRef: `erpSkuSettings/${code}`,
    details: `Saved SKU settings for ${code}: critical=${criticalDays}d, retest=${retestDays}d.`,
  });
  return next;
}

export async function getNotificationsConfig() {
  const snap = await getDoc(doc(db, COLLECTIONS.CONFIG, 'notifications'));
  const defaults = {
    enabled: false,
    grnAlert: { enabled: false, timeIst: '09:00', webhookUrl: '', lastSentDate: null },
    gdnAlert: { enabled: false, timeIst: '18:00', webhookUrl: '', lastSentDate: null },
    reorderAlert: { enabled: false, timeIst: '10:00', webhookUrl: '', lastSentDate: null },
  };
  if (!snap.exists()) return defaults;
  return { ...defaults, ...snap.data() };
}

export async function saveNotificationsConfig(payload, currentUser) {
  if (currentUser?.role !== 'admin') {
    throw new Error('Only Admin can save notifications config (config/notifications).');
  }
  const next = {
    enabled: Boolean(payload.enabled),
    grnAlert: {
      enabled: Boolean(payload.grnAlert?.enabled),
      timeIst: String(payload.grnAlert?.timeIst || '09:00'),
      webhookUrl: String(payload.grnAlert?.webhookUrl || '').trim(),
      lastSentDate: payload.grnAlert?.lastSentDate || null,
    },
    gdnAlert: {
      enabled: Boolean(payload.gdnAlert?.enabled),
      timeIst: String(payload.gdnAlert?.timeIst || '18:00'),
      webhookUrl: String(payload.gdnAlert?.webhookUrl || '').trim(),
      lastSentDate: payload.gdnAlert?.lastSentDate || null,
    },
    reorderAlert: {
      enabled: Boolean(payload.reorderAlert?.enabled),
      timeIst: String(payload.reorderAlert?.timeIst || '10:00'),
      webhookUrl: String(payload.reorderAlert?.webhookUrl || '').trim(),
      lastSentDate: payload.reorderAlert?.lastSentDate || null,
    },
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.email,
  };
  await setDoc(doc(db, COLLECTIONS.CONFIG, 'notifications'), next, { merge: true });
  await logAuditEvent({
    action: 'NOTIFICATIONS_CONFIG_UPDATED',
    module: 'config',
    performedBy: currentUser,
    docRef: 'config/notifications',
    details: `Saved notifications config (master=${next.enabled ? 'ON' : 'OFF'}).`,
  });
  return next;
}
