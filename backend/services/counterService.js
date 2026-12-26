// =============================================================================
// Atomic, Collision-Proof Period & Sequential Document Counter Service
// =============================================================================
// Counters are keyed per series and period (e.g., GR-26, OB-26, ADJ-26,
// SA-26, JW-26, WO-2612, PO-26, MR-26, DSP-26, PCA-2612, GD, FG_SERIAL).
// Allocates inside a Firestore transaction with collision verification & retry.
// =============================================================================

import { doc } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';

export function getPeriodParts(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const yy = String(d.getFullYear()).slice(-2);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return { yy, mm, yymm: `${yy}${mm}` };
}

/**
 * Resolves counter document key (`counters/<key>`) and formatted document prefix
 * per series and period (Round 1 Item 2):
 * - GR -> counter key `GR-YY`, formatted `GR-YYC-NNNN`
 * - OB/ADJ/SA/JW -> counter key `<PREFIX>-YY`, formatted `<PREFIX>-YYC-NNNN`
 * - WO -> counter key `WO-YYMM`, formatted `WO-YYMM-NNNN`
 * - PCA -> counter key `PCA-YYMM`, formatted `PCA-YYMM-NNNN`
 * - GD -> counter key `GD`, formatted `GD-NNNN`
 * - PO/MR/DSP/REJ/RET/LOAN/BULK -> counter key `<PREFIX>-YY`, formatted `<PREFIX>-NNNN`
 */
export function getSeriesConfig(series, date = new Date()) {
  const key = String(series || '').trim().toUpperCase();
  const { yy, yymm } = getPeriodParts(date);

  if (key === 'GR' || key === 'OB' || key === 'ADJ' || key === 'SA' || key === 'JW') {
    return {
      series: key,
      counterKey: `${key}-${yy}`,
      docPrefix: `${key}-${yy}C`,
      padLength: 4,
    };
  }
  if (key === 'WO') {
    return {
      series: 'WO',
      counterKey: `WO-${yymm}`,
      docPrefix: `WO-${yymm}`,
      padLength: 4,
    };
  }
  if (key === 'PCA') {
    return {
      series: 'PCA',
      counterKey: `PCA-${yymm}`,
      docPrefix: `PCA-${yymm}`,
      padLength: 4,
    };
  }
  if (key === 'GD') {
    return {
      series: 'GD',
      counterKey: 'GD',
      docPrefix: 'GD',
      padLength: 4,
    };
  }
  if (key === 'FG_SERIAL') {
    return {
      series: 'FG_SERIAL',
      counterKey: 'FG_SERIAL',
      docPrefix: 'FG_SERIAL',
      padLength: 4,
    };
  }
  return {
    series: key,
    counterKey: `${key}-${yy}`,
    docPrefix: key,
    padLength: 4,
  };
}

export function formatDocNumber(prefix, num, padLength = 4) {
  return `${prefix}-${String(num).padStart(padLength, '0')}`;
}

export function extractDocSequence(docId, seriesOrPrefix) {
  if (!docId || typeof docId !== 'string') return 0;
  const s = String(docId).trim();
  const key = String(seriesOrPrefix || '').trim().toUpperCase();
  if (key) {
    // Handles PO-0001, GR-26C-0001, OB-26C-0001, WO-2612-0001, WO-0001, etc.
    const rx = new RegExp(`^${key}(?:-\\d+C?)?-(\\d+)$`, 'i');
    const match = s.match(rx);
    if (match) return Number(match[1]);
  }
  const generic = s.match(/-(\d+)$/);
  return generic ? Number(generic[1]) : 0;
}

export function parseDocNumber(value) {
  const str = String(value || '').trim();
  // Match GDN line or MR line or period doc numbers cleanly
  const mrLine = str.match(/^(.+?)~(\d+)$/);
  if (mrLine) {
    const parent = parseDocNumber(mrLine[1]);
    return { prefix: parent.prefix, num: parent.num * 1000 + Number(mrLine[2]), raw: str };
  }
  const gdnLine = str.match(/^(.+?)-L(\d+)$/i);
  if (gdnLine) {
    const parent = parseDocNumber(gdnLine[1]);
    return { prefix: parent.prefix, num: parent.num * 1000 + Number(gdnLine[2]), raw: str };
  }
  const periodMatch = str.match(/^([A-Z]+-\d+[A-Z]?)-(\d+)$/i);
  if (periodMatch) {
    return { prefix: periodMatch[1].toUpperCase(), num: Number(periodMatch[2]), raw: str };
  }
  const match = str.match(/^(.*?)-(\d+)$/i);
  if (match) {
    return { prefix: match[1].toUpperCase(), num: Number(match[2]), raw: str };
  }
  const trailing = str.match(/(\d+)$/);
  return { prefix: '', num: trailing ? Number(trailing[1]) : 0, raw: str };
}

/**
 * Sorts document rows numerically descending by document number (newest first).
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
  series,
  collectionName = null,
  { padLength = null, maxAttempts = 5, count = 1, date = new Date(), customDocPrefix = null } = {}
) {
  const cfg = getSeriesConfig(series, date);
  const counterId = cfg.counterKey;
  const docPrefix = customDocPrefix || cfg.docPrefix;
  const effectivePad = padLength || cfg.padLength;

  const counterRef = doc(db, COLLECTIONS.COUNTERS, counterId);
  const counterSnap = await tx.get(counterRef);
  let candidate = (counterSnap.exists() ? Number(counterSnap.data().current || 0) : 0) + 1;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const docNumbers = [];
    const docRefs = [];
    let collision = false;

    for (let i = 0; i < count; i += 1) {
      const seq = candidate + i;
      const num = formatDocNumber(docPrefix, seq, effectivePad);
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
        counterId,
        docPrefix,
        next: candidate,
        end: finalCounterValue,
        docNumber: docNumbers[0],
        docNumbers,
        docRef: docRefs[0] || null,
        docRefs,
        commit(timestamp) {
          tx.set(
            counterRef,
            {
              prefix: counterId,
              series: cfg.series,
              current: finalCounterValue,
              updatedAt: timestamp,
            },
            { merge: true }
          );
        },
      };
    }
  }

  throw new Error('Could not allocate a document number, please retry.');
}
