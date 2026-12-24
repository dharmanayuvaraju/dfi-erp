import {
  collection,
  doc,
  getDocs,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { logAuditEvent } from './auditService';

export const ITEM_CATEGORIES = ['Raw Material', 'Consumable', 'Semi-Finished', 'Finished Goods'];
export const ITEM_UOMS = ['NOS', 'MTR', 'KG', 'SET', 'BOX', 'PCS'];

export function normalizeItemCode(code) {
  return String(code || '').trim().toUpperCase().replace(/\s+/g, '-');
}

export async function listItems() {
  const q = query(collection(db, COLLECTIONS.ITEMS), orderBy('code', 'asc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/**
 * Creates a new SKU using the uppercase item code as the Firestore document ID
 * inside a transaction — guarantees duplicate item codes can never be saved.
 */
export async function createItem(payload, currentUser) {
  const code = normalizeItemCode(payload.code);
  const description = String(payload.description || '').trim();
  const reorderLevel = Number(payload.reorderLevel ?? 0);
  const unitCost = Number(payload.unitCost ?? 0);

  if (!code || !/^[A-Z0-9-]+$/.test(code)) {
    throw new Error('Item code is required and can only contain letters, numbers, and hyphens (e.g., CEL-001).');
  }
  if (!description) throw new Error('Description is required.');
  if (Number.isNaN(reorderLevel) || reorderLevel < 0) {
    throw new Error('Reorder level must be 0 or greater.');
  }
  if (Number.isNaN(unitCost) || unitCost < 0) {
    throw new Error('Unit cost must be 0 or greater.');
  }

  const ref = doc(db, COLLECTIONS.ITEMS, code);
  const data = {
    code,
    description,
    category: payload.category || 'Raw Material',
    uom: payload.uom || 'NOS',
    reorderLevel,
    unitCost,
    active: payload.active !== false,
    updatedAt: serverTimestamp(),
    createdAt: serverTimestamp(),
    createdBy: currentUser.email,
  };

  await runTransaction(db, async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists()) {
      throw new Error(`Duplicate item code "${code}". Every SKU must be unique.`);
    }
    tx.set(ref, data);
  });

  await logAuditEvent({
    action: 'ITEM_CREATED',
    module: 'items',
    performedBy: currentUser,
    docRef: `items/${code}`,
    newStatus: data.active ? 'active' : 'inactive',
    details: `Created SKU ${code} — ${description} (${data.uom}, reorder ${reorderLevel}).`,
  });

  return { id: code, ...data };
}

export async function updateItem(code, payload, currentUser) {
  const description = String(payload.description || '').trim();
  const reorderLevel = Number(payload.reorderLevel ?? 0);
  const unitCost = Number(payload.unitCost ?? 0);

  if (!description) throw new Error('Description is required.');
  if (Number.isNaN(reorderLevel) || reorderLevel < 0) {
    throw new Error('Reorder level must be 0 or greater.');
  }
  if (Number.isNaN(unitCost) || unitCost < 0) {
    throw new Error('Unit cost must be 0 or greater.');
  }

  const ref = doc(db, COLLECTIONS.ITEMS, code);
  await updateDoc(ref, {
    description,
    category: payload.category || 'Raw Material',
    uom: payload.uom || 'NOS',
    reorderLevel,
    unitCost,
    active: Boolean(payload.active),
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.email,
  });

  await logAuditEvent({
    action: 'ITEM_UPDATED',
    module: 'items',
    performedBy: currentUser,
    docRef: `items/${code}`,
    newStatus: payload.active ? 'active' : 'inactive',
    details: `Updated SKU ${code} — ${description} (cost ${unitCost}, reorder ${reorderLevel}).`,
  });
}

export async function toggleItemActive(item, currentUser) {
  const nextActive = !item.active;
  await updateDoc(doc(db, COLLECTIONS.ITEMS, item.id), {
    active: nextActive,
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.email,
  });

  await logAuditEvent({
    action: nextActive ? 'ITEM_ACTIVATED' : 'ITEM_DEACTIVATED',
    module: 'items',
    performedBy: currentUser,
    docRef: `items/${item.id}`,
    previousStatus: item.active ? 'active' : 'inactive',
    newStatus: nextActive ? 'active' : 'inactive',
    details: `${nextActive ? 'Activated' : 'Deactivated'} SKU ${item.code}.`,
  });
}
