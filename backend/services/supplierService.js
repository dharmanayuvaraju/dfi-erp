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

export function normalizeSupplierCode(code) {
  return String(code || '').trim().toUpperCase().replace(/\s+/g, '-');
}

export async function listSuppliers() {
  const q = query(collection(db, COLLECTIONS.SUPPLIERS), orderBy('code', 'asc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function createSupplier(payload, currentUser) {
  const code = normalizeSupplierCode(payload.code);
  const name = String(payload.name || '').trim();
  const leadTimeDays = Number(payload.leadTimeDays ?? 7);

  if (!code || !/^[A-Z0-9-]+$/.test(code)) {
    throw new Error('Supplier code is required (e.g., SUP-005).');
  }
  if (!name) throw new Error('Supplier name is required.');
  if (Number.isNaN(leadTimeDays) || leadTimeDays < 0) {
    throw new Error('Lead time must be 0 or greater.');
  }

  const ref = doc(db, COLLECTIONS.SUPPLIERS, code);
  const data = {
    code,
    name,
    category: String(payload.category || 'General').trim(),
    contact: String(payload.contact || '').trim(),
    email: String(payload.email || '').trim(),
    phone: String(payload.phone || '').trim(),
    city: String(payload.city || '').trim(),
    leadTimeDays,
    active: payload.active !== false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    createdBy: currentUser.email,
  };

  await runTransaction(db, async (tx) => {
    const existing = await tx.get(ref);
    if (existing.exists()) {
      throw new Error(`Duplicate supplier code "${code}".`);
    }
    tx.set(ref, data);
  });

  await logAuditEvent({
    action: 'SUPPLIER_CREATED',
    module: 'suppliers',
    performedBy: currentUser,
    docRef: `suppliers/${code}`,
    newStatus: data.active ? 'active' : 'inactive',
    details: `Added supplier ${code} — ${name} (${data.city || 'N/A'}).`,
  });

  return { id: code, ...data };
}

export async function updateSupplier(code, payload, currentUser) {
  const name = String(payload.name || '').trim();
  const leadTimeDays = Number(payload.leadTimeDays ?? 7);
  if (!name) throw new Error('Supplier name is required.');
  if (Number.isNaN(leadTimeDays) || leadTimeDays < 0) {
    throw new Error('Lead time must be 0 or greater.');
  }

  await updateDoc(doc(db, COLLECTIONS.SUPPLIERS, code), {
    name,
    category: String(payload.category || 'General').trim(),
    contact: String(payload.contact || '').trim(),
    email: String(payload.email || '').trim(),
    phone: String(payload.phone || '').trim(),
    city: String(payload.city || '').trim(),
    leadTimeDays,
    active: Boolean(payload.active),
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.email,
  });

  await logAuditEvent({
    action: 'SUPPLIER_UPDATED',
    module: 'suppliers',
    performedBy: currentUser,
    docRef: `suppliers/${code}`,
    newStatus: payload.active ? 'active' : 'inactive',
    details: `Updated supplier ${code} — ${name}.`,
  });
}

export async function toggleSupplierActive(supplier, currentUser) {
  const nextActive = !supplier.active;
  await updateDoc(doc(db, COLLECTIONS.SUPPLIERS, supplier.id), {
    active: nextActive,
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.email,
  });

  await logAuditEvent({
    action: nextActive ? 'SUPPLIER_ACTIVATED' : 'SUPPLIER_DEACTIVATED',
    module: 'suppliers',
    performedBy: currentUser,
    docRef: `suppliers/${supplier.id}`,
    previousStatus: supplier.active ? 'active' : 'inactive',
    newStatus: nextActive ? 'active' : 'inactive',
    details: `${nextActive ? 'Activated' : 'Deactivated'} supplier ${supplier.code} (${supplier.name}).`,
  });
}
