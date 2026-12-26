import { useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db } from '../../../firebase/config';
import { COLLECTIONS } from '../../../firebase/collections';
import {
  fetchUserProfile,
  formatFirebaseError,
  signInErpUser,
  signInOrCreateDemoAccount,
  signOutErpUser,
  registerErpUser,
} from '../../../backend/services/authService';
import { AuthContext } from './useAuth';

export function AuthProvider({ children, onAuthTransition }) {
  const [firebaseUser, setFirebaseUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState('');

  useEffect(() => {
    let unsubProfile = null;
    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      if (unsubProfile) {
        unsubProfile();
        unsubProfile = null;
      }
      setFirebaseUser(user);
      if (!user) {
        setProfile(null);
        setLoading(false);
        return;
      }
      try {
        const docProfile = await fetchUserProfile(user.uid);
        setProfile(docProfile);
        setAuthError('');
        // Live listener so permission / canCost / allowedModes changes take effect immediately
        unsubProfile = onSnapshot(
          doc(db, COLLECTIONS.USERS, user.uid),
          (snap) => {
            if (snap.exists()) {
              setProfile({ uid: snap.id, ...snap.data() });
            }
          },
          () => {}
        );
      } catch (err) {
        setAuthError(formatFirebaseError(err));
      } finally {
        setLoading(false);
      }
    });
    return () => {
      if (unsubProfile) unsubProfile();
      unsubAuth();
    };
  }, []);

  async function login(email, password) {
    setAuthError('');
    const p = await signInErpUser(email, password);
    setProfile(p);
    return p;
  }

  async function loginWithDemoAccount(account) {
    setAuthError('');
    const p = await signInOrCreateDemoAccount(account);
    setProfile(p);
    return p;
  }

  async function register(payload) {
    setAuthError('');
    const p = await registerErpUser(payload);
    setProfile(p);
    return p;
  }

  async function logout() {
    await signOutErpUser(profile);
    setProfile(null);
    setFirebaseUser(null);
    onAuthTransition?.('signout');
  }

  const value = {
    firebaseUser,
    profile,
    role: profile?.role || null,
    loading,
    authError,
    setAuthError,
    login,
    loginWithDemoAccount,
    register,
    logout,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
