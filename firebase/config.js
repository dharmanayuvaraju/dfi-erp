// =============================================================================
// Firebase Configuration (Single Source of Truth)
// =============================================================================
// Default connects directly to Firebase Cloud using Vite environment variables.
// Optional local dev mode activates only if VITE_USE_FIREBASE_EMULATOR=true.
// =============================================================================

import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';

const useEmulatorEnv = String(import.meta.env.VITE_USE_FIREBASE_EMULATOR ?? 'false').toLowerCase();
const useEmulator = useEmulatorEnv === 'true';

const projectId =
  import.meta.env.VITE_FIREBASE_PROJECT_ID ||
  (useEmulator ? 'demo-dfi-erp-training' : '');
const emulatorHost = import.meta.env.VITE_EMULATOR_HOST || '127.0.0.1';
const authPort = Number(import.meta.env.VITE_AUTH_EMULATOR_PORT || 9099);
const firestorePort = Number(import.meta.env.VITE_FIRESTORE_EMULATOR_PORT || 8080);

if (useEmulator && !projectId.startsWith('demo-')) {
  throw new Error(
    `Safety block: local dev mode requires a "demo-" projectId, got "${projectId}".`
  );
}

if (!useEmulator) {
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY || '';
  const appId = import.meta.env.VITE_FIREBASE_APP_ID || '';
  if (!projectId || !apiKey || !appId || apiKey === 'demo-api-key') {
    throw new Error(
      'Firebase Cloud configuration is incomplete. Check VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_API_KEY, and VITE_FIREBASE_APP_ID.'
    );
  }
}

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'demo-api-key',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || `${projectId}.firebaseapp.com`,
  projectId,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || `${projectId}.appspot.com`,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '000000000000',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '1:000000000000:web:demodfierptraining',
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

if (useEmulator && !globalThis.__DFI_ERP_DEV_CONNECTED__) {
  connectAuthEmulator(auth, `http://${emulatorHost}:${authPort}`, {
    disableWarnings: true,
  });
  connectFirestoreEmulator(db, emulatorHost, firestorePort);
  globalThis.__DFI_ERP_DEV_CONNECTED__ = true;
}

export const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.0';

export const APP_CONFIG = {
  useEmulator,
  modeLabel: useEmulator ? 'Local Dev Server' : 'Firebase Cloud',
  projectId,
  version: APP_VERSION,
  consoleUrl: useEmulator
    ? `http://${emulatorHost}:4000`
    : `https://console.firebase.google.com/project/${projectId}/overview`,
  authPort,
  firestorePort,
};

// Backwards-compatible alias for internal imports
export const EMULATOR_INFO = {
  ...APP_CONFIG,
  uiUrl: APP_CONFIG.consoleUrl,
};

export { app, auth, db };
