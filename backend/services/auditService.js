import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';

/**
 * Append an immutable audit log entry to Cloud Firestore.
 * Note: Firestore security rules block all updates/deletes on `auditLogs`.
 */
export async function logAuditEvent({
  action,
  module,
  performedBy,
  docRef = null,
  previousStatus = null,
  newStatus = null,
  details = '',
}) {
  if (!performedBy?.uid) return null;

  return addDoc(collection(db, COLLECTIONS.AUDIT_LOGS), {
    action,
    module,
    performedBy: {
      uid: performedBy.uid,
      email: performedBy.email || 'unknown',
      role: performedBy.role || 'unknown',
      displayName: performedBy.displayName || performedBy.email || 'User',
    },
    docRef,
    previousStatus,
    newStatus,
    details,
    timestamp: serverTimestamp(),
  });
}
