import {
  collection,
  doc,
  getDocs,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { logAuditEvent } from './auditService';

export async function listBoms() {
  const q = query(collection(db, COLLECTIONS.BOMS), orderBy('finishedProductCode', 'asc'));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export function calculateBomRequirements(bom, productionQty) {
  const qty = Number(productionQty || 0);
  if (!bom || !Array.isArray(bom.components) || Number.isNaN(qty) || qty <= 0) {
    return [];
  }
  return bom.components.map((comp) => ({
    itemCode: comp.itemCode,
    description: comp.description || comp.itemCode,
    uom: comp.uom || 'NOS',
    qtyPerUnit: Number(comp.qty || 0),
    requiredQty: Number((Number(comp.qty || 0) * qty).toFixed(4)),
  }));
}

export async function saveBom(
  { finishedProduct, version = 'v1.0', components, active = true },
  currentUser
) {
  if (!finishedProduct?.code) {
    throw new Error('Select a Finished Goods product.');
  }
  if (!Array.isArray(components) || components.length === 0) {
    throw new Error('Add at least one component to the BOM.');
  }

  const seen = new Set();
  const normalized = components.map((c) => {
    const qty = Number(c.qty);
    if (!c.itemCode) throw new Error('Every BOM row must have a component selected.');
    if (seen.has(c.itemCode)) {
      throw new Error(`Duplicate component "${c.itemCode}" in BOM.`);
    }
    seen.add(c.itemCode);
    if (Number.isNaN(qty) || qty <= 0) {
      throw new Error(`Quantity per unit for ${c.itemCode} must be greater than 0.`);
    }
    return {
      itemCode: c.itemCode,
      description: c.description || c.itemCode,
      uom: c.uom || 'NOS',
      qty,
    };
  });

  const bomId = `BOM-${finishedProduct.code}`;
  const now = serverTimestamp();

  await setDoc(
    doc(db, COLLECTIONS.BOMS, bomId),
    {
      finishedProductCode: finishedProduct.code,
      finishedProductName: finishedProduct.description || finishedProduct.code,
      version: String(version || 'v1.0').trim(),
      active: Boolean(active),
      components: normalized,
      updatedAt: now,
      updatedBy: currentUser.email,
      createdAt: now,
    },
    { merge: true }
  );

  await logAuditEvent({
    action: 'BOM_SAVED',
    module: 'bom',
    performedBy: currentUser,
    docRef: `boms/${bomId}`,
    newStatus: active ? 'active' : 'inactive',
    details: `Saved BOM ${bomId} (${finishedProduct.code}) with ${normalized.length} component(s).`,
  });

  return bomId;
}
