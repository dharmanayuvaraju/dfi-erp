// =============================================================================
// Test Data Flagging & One-Click Audited Deletion Helpers
// =============================================================================

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { logAuditEvent } from './auditService';

export async function toggleTestDataFlag(
  { collectionName, docId, label, isTestData },
  currentUser
) {
  if (!collectionName || !docId) throw new Error('Invalid document reference.');
  const nextFlag = Boolean(isTestData);
  const ref = doc(db, collectionName, docId);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    throw new Error(`Document ${collectionName}/${docId} no longer exists.`);
  }

  await updateDoc(ref, {
    isTestData: nextFlag,
    updatedAt: serverTimestamp(),
    updatedBy: currentUser.email,
  });

  await logAuditEvent({
    action: 'TEST_DATA_FLAGGED',
    module: collectionName,
    performedBy: currentUser,
    docRef: `${collectionName}/${docId}`,
    previousStatus: snap.data().isTestData ? 'test-data' : 'standard',
    newStatus: nextFlag ? 'test-data' : 'standard',
    details: `${nextFlag ? 'Marked' : 'Unmarked'} ${label || docId} as test data (${
      nextFlag ? 'excluded from ERP totals' : 'restored to ERP totals'
    }).`,
  });

  return nextFlag;
}

/**
 * Safely deletes a test document (Admin only per firestore.rules) after verifying
 * no active downstream documents depend on it, and logs TEST_DATA_DELETED.
 */
export async function deleteTestDocument({ collectionName, docId, label }, currentUser) {
  if (!collectionName || !docId) throw new Error('Invalid document reference.');
  if (currentUser?.role !== 'admin') {
    throw new Error('Only Admin can permanently delete test documents.');
  }

  const ref = doc(db, collectionName, docId);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    throw new Error(`Document ${collectionName}/${docId} does not exist.`);
  }
  const data = snap.data();

  if (collectionName === COLLECTIONS.PURCHASE_ORDERS) {
    const grnSnap = await getDocs(collection(db, COLLECTIONS.GRN));
    const linked = grnSnap.docs.find(
      (g) =>
        !g.data().isTestData &&
        (g.data().poId === docId || g.data().poNumber === (data.poNumber || docId))
    );
    if (linked) {
      throw new Error(
        `Cannot delete ${data.poNumber || docId} because ${linked.id} references it. Mark it as Test Data instead.`
      );
    }
  } else if (collectionName === COLLECTIONS.SUPPLIERS) {
    const supCode = data.code || docId;
    const [poSnap, grnSnap] = await Promise.all([
      getDocs(collection(db, COLLECTIONS.PURCHASE_ORDERS)),
      getDocs(collection(db, COLLECTIONS.GRN)),
    ]);
    const usedInPo = poSnap.docs.find((p) => !p.data().isTestData && p.data().supplierCode === supCode);
    const usedInGrn = grnSnap.docs.find((g) => !g.data().isTestData && g.data().supplierCode === supCode);
    if (usedInPo || usedInGrn) {
      const refDoc = usedInPo ? usedInPo.id : usedInGrn.id;
      throw new Error(
        `Cannot delete supplier ${supCode} because ${refDoc} references it. Mark it as Test Data instead.`
      );
    }
  } else if (collectionName === COLLECTIONS.ITEMS) {
    const sku = data.code || docId;
    const [rawSnap, fgSnap, poSnap, mrItemSnap] = await Promise.all([
      getDocs(collection(db, COLLECTIONS.RAW_STOCK)),
      getDocs(collection(db, COLLECTIONS.FG_STOCK)),
      getDocs(collection(db, COLLECTIONS.PURCHASE_ORDERS)),
      getDocs(collection(db, COLLECTIONS.MR_ITEMS)),
    ]);
    const inStock =
      rawSnap.docs.find((d) => d.data().itemCode === sku && Number(d.data().qty || 0) > 0) ||
      fgSnap.docs.find((d) => d.data().itemCode === sku && Number(d.data().qty || 0) > 0);
    if (inStock) {
      throw new Error(`Cannot delete item ${sku} while stock exists on ${inStock.id}. Mark it as Test Data instead.`);
    }
    const inPo = poSnap.docs.find(
      (p) =>
        !p.data().isTestData &&
        ((Array.isArray(p.data().items) && p.data().items.some((l) => l.itemCode === sku)) ||
          p.data().itemCode === sku)
    );
    const inMr = mrItemSnap.docs.find((m) => m.data().itemCode === sku);
    if (inPo || inMr) {
      const refDoc = inPo ? inPo.id : inMr.id;
      throw new Error(
        `Cannot delete item ${sku} because ${refDoc} references it. Mark it as Test Data instead.`
      );
    }
  }

  await deleteDoc(ref);

  await logAuditEvent({
    action: 'TEST_DATA_DELETED',
    module: collectionName,
    performedBy: currentUser,
    docRef: `${collectionName}/${docId}`,
    previousStatus: data.isTestData ? 'test-data' : data.status || 'active',
    newStatus: 'deleted',
    details: `Deleted test entry ${label || docId} from ${collectionName}.`,
  });
}
