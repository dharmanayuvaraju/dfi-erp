import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db, APP_CONFIG } from '../../firebase/config';
import { COLLECTIONS } from '../../firebase/collections';
import { DEMO_ACCOUNTS, DEMO_PASSWORD, ROLES } from '../../frontend/src/constants/roles';
import { buildUserPermissionFields } from './accessControlService';
import { logAuditEvent } from './auditService';

/**
 * Format Firebase Auth / Firestore errors into clear, actionable messages.
 */
export function formatFirebaseError(err) {
  const code = err?.code || '';
  if (code === 'auth/network-request-failed') {
    return `Network error contacting Firebase Authentication (${APP_CONFIG.modeLabel}: ${APP_CONFIG.projectId}). Check your internet connection.`;
  }
  if (code === 'unavailable' || /offline|failed to get document/i.test(err?.message || '')) {
    return `Cannot reach Cloud Firestore (${APP_CONFIG.modeLabel}: ${APP_CONFIG.projectId}). Check your connection and try again.`;
  }
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password') {
    return 'Invalid email or password. Use a demo role card below or enter your credentials.';
  }
  if (code === 'auth/user-not-found') {
    return 'User not found in Firebase Authentication. Use a demo role card or create a test user.';
  }
  if (code === 'auth/email-already-in-use') {
    return 'This email already exists. Try signing in instead.';
  }
  if (code === 'permission-denied') {
    return 'Permission denied by Firestore Security Rules. Verify your role is allowed to perform this action.';
  }
  return err?.message || 'An unexpected Firebase error occurred.';
}

export async function fetchUserProfile(uid) {
  const snap = await getDoc(doc(db, COLLECTIONS.USERS, uid));
  if (!snap.exists()) return null;
  return { uid: snap.id, ...snap.data() };
}

async function ensureUserProfile(firebaseUser, fallbackMeta = {}) {
  const existing = await fetchUserProfile(firebaseUser.uid);
  if (existing) {
    await updateDoc(doc(db, COLLECTIONS.USERS, firebaseUser.uid), {
      lastLoginAt: serverTimestamp(),
    });
    return existing;
  }

  const demoMatch = DEMO_ACCOUNTS.find(
    (acc) => acc.email.toLowerCase() === (firebaseUser.email || '').toLowerCase()
  );

  // Security guard: self-registration cannot assign `admin` role or self-enable `canCost`.
  let role = fallbackMeta.role || demoMatch?.role || 'production';
  if (role === 'admin' && !demoMatch) {
    role = 'production';
  }
  const roleInfo = ROLES[role] || ROLES.production;
  const permissionFields = buildUserPermissionFields({
    role,
    username: (firebaseUser.email || '').split('@')[0],
    email: firebaseUser.email,
    displayName:
      fallbackMeta.displayName || demoMatch?.displayName || firebaseUser.displayName || roleInfo.label,
    department: fallbackMeta.department || demoMatch?.department || roleInfo.department,
    canCost: role === 'admin' && demoMatch ? true : false,
  });
  const profile = {
    ...permissionFields,
    isDemoUser: true,
    createdAt: serverTimestamp(),
    lastLoginAt: serverTimestamp(),
  };

  await setDoc(doc(db, COLLECTIONS.USERS, firebaseUser.uid), profile);

  await logAuditEvent({
    action: 'USER_PROFILE_CREATED',
    module: 'auth',
    performedBy: { uid: firebaseUser.uid, ...profile },
    docRef: `users/${firebaseUser.uid}`,
    newStatus: 'active',
    details: `Initialized training user profile with role "${role}".`,
  });

  return { uid: firebaseUser.uid, ...profile };
}

export async function signInErpUser(email, password) {
  const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
  const profile = await ensureUserProfile(credential.user);

  await logAuditEvent({
    action: 'USER_LOGIN',
    module: 'auth',
    performedBy: profile,
    docRef: `users/${profile.uid}`,
    details: `${profile.displayName} (${ROLES[profile.role]?.label || profile.role}) signed in.`,
  });

  return profile;
}

export async function registerErpUser({ email, password, displayName, role }) {
  if (role === 'admin') {
    throw new Error('Admin accounts can only be assigned by an existing Administrator.');
  }
  const roleInfo = ROLES[role] || ROLES.production;
  const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
  await updateProfile(credential.user, { displayName: displayName.trim() || roleInfo.label });

  const profile = await ensureUserProfile(credential.user, {
    displayName: displayName.trim() || roleInfo.label,
    role,
    department: roleInfo.department,
  });

  return profile;
}

/**
 * One-click helper for the preset training role cards:
 * Signs in with the preset demo account; if it does not exist yet in Firebase
 * Auth, creates it automatically (note: admin profile doc must exist or be
 * allowed by an existing admin in Firestore rules).
 */
export async function signInOrCreateDemoAccount(account) {
  try {
    return await signInErpUser(account.email, DEMO_PASSWORD);
  } catch (err) {
    if (
      err?.code === 'auth/user-not-found' ||
      err?.code === 'auth/invalid-credential'
    ) {
      if (account.role === 'admin') {
        throw new Error(
          'Admin demo account is not initialized in Firebase Auth yet, or password differs. Sign in with an existing admin account or ask your administrator to grant admin role in Users & Roles.',
          { cause: err }
        );
      }
      return await registerErpUser({
        email: account.email,
        password: DEMO_PASSWORD,
        displayName: account.displayName,
        role: account.role,
      });
    }
    throw err;
  }
}

export async function signOutErpUser(currentProfile) {
  if (currentProfile?.uid) {
    try {
      await logAuditEvent({
        action: 'USER_LOGOUT',
        module: 'auth',
        performedBy: currentProfile,
        docRef: `users/${currentProfile.uid}`,
        details: `${currentProfile.displayName} signed out.`,
      });
    } catch {
      // Allow logout even if offline
    }
  }
  await signOut(auth);
}
