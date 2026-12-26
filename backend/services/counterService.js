// =============================================================================
// Atomic, Collision-Proof Sequential Document Counter Helper
// =============================================================================
// Reads `counters/<PREFIX>`, computes the next number, and verifies inside the
// SAME Firestore transaction that no document with that ID already exists.
// If a collision is detected (e.g., after manual edits or stale counter), it
// increments and retries up to `maxAttempts` (default 5) before failing loudly
// so an existing document can NEVER be silently overwritten.
// =============================================================================

import { doc } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';

export function formatDocNumber(prefix, num, padLength = 4) {
  return `${prefix}-${String(num).padStart(padLength, '0')}`;
}

export function extractDocSequence(docId, prefix) {
  if (!docId || typeof docId !== 'string') return 0;
  const rx = new RegExp(`^${prefix}-(\\d+)$`, 'i');
  const match = docId.match(rx);
  return match ? Number(match[1]) : 0;
}

export function parseDocNumber(value) {
  const str = String(value || '').trim();
  const match = str.match(/^(.*?)-(\d+)$/i);
  if (match) {
    return { prefix: match[1].toUpperCase(), num: Number(match[2]) };
  }
  const trailing = str.match(/(\d+)$/);
  return { prefix: '', num: trailing ? Number(trailing[1]) : 0 };
}

/**
 * Sorts document rows numerically descending by document number (newest first),
 * independent of timestamp drift or string zero-padding differences.
 */
export function sortDocsByNumberDesc(rows, fieldOrGetter = 'id') {
  const getVal =
    typeof fieldOrGetter === 'function'
      ? fieldOrGetter
      : (row) => row?.[fieldOrGetter] || row?.id || '';
  return [...(rows || [])].sort((a, b) => {
    const pa = parseDocNumber(getVal(a));
    const pb = parseDocNumber(getVal(b));
    if (pb.num !== pa.num) return pb.num - pa.num;
    if (pb.prefix !== pa.prefix) return pb.prefix.localeCompare(pa.prefix);
    return String(getVal(b)).localeCompare(String(getVal(a)));
  });
}

/**
 * Call inside `runTransaction(db, async (tx) => { ... })` BEFORE any writes.
 * Checks up to `maxAttempts` candidate IDs against `collectionName` so an
 * existing document is NEVER overwritten.
 */
export async function reserveNextDocNumber(
  tx,
  prefix,
  collectionName = null,
  { padLength = 4, maxAttempts = 5, count = 1 } = {}
) {
  const counterRef = doc(db, COLLECTIONS.COUNTERS, prefix);
  const counterSnap = await tx.get(counterRef);
  let candidate = (counterSnap.exists() ? Number(counterSnap.data().current || 0) : 0) + 1;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const docNumbers = [];
    const docRefs = [];
    let collision = false;

    for (let i = 0; i < count; i += 1) {
      const seq = candidate + i;
      const num = formatDocNumber(prefix, seq, padLength);
      docNumbers.push(num);
      if (collectionName) {
        const targetRef = doc(db, collectionName, num);
        docRefs.push(targetRef);
        const existing = await tx.get(targetRef);
        if (existing.exists()) {
          collision = true;
          candidate = seq + 1;
          break;
        }
      }
    }

    if (!collision) {
      const finalCounterValue = candidate + count - 1;
      return {
        ref: counterRef,
        next: candidate,
        end: finalCounterValue,
        docNumber: docNumbers[0],
        docNumbers,
        docRef: docRefs[0] || null,
        docRefs,
        commit(timestamp) {
          tx.set(
            counterRef,
            { prefix, current: finalCounterValue, updatedAt: timestamp },
            { merge: true }
          );
        },
      };
    }
  }

  throw new Error('Could not allocate a document number, please retry.');
}
