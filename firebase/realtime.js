// =============================================================================
// Realtime Firestore `onSnapshot` Subscription Helper (Section 5.1)
// =============================================================================
// Subscribes cleanly to collections, maps snapshots to `{ id, ...data() }`,
// invokes `onUpdate` immediately as any tab writes, and returns an unsubscribe
// cleanup function for useEffect unmount.
// =============================================================================

import { collection, onSnapshot, query } from 'firebase/firestore';
import { db } from './config';

export function subscribeQuery(collectionName, constraints, onData, onError) {
  const q =
    Array.isArray(constraints) && constraints.length > 0
      ? query(collection(db, collectionName), ...constraints)
      : collection(db, collectionName);

  return onSnapshot(
    q,
    (snapshot) => {
      const rows = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
      onData(rows);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}
