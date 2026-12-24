import { useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from '../../../firebase/config';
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
    const unsub = onAuthStateChanged(auth, async (user) => {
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
      } catch (err) {
        setAuthError(formatFirebaseError(err));
      } finally {
        setLoading(false);
      }
    });
    return unsub;
  }, []);

  async function login(email, password) {
    setAuthError('');
    const p = await signInErpUser(email, password);
    setProfile(p);
    onAuthTransition?.('signin');
    return p;
  }

  async function loginWithDemoAccount(account) {
    setAuthError('');
    const p = await signInOrCreateDemoAccount(account);
    setProfile(p);
    onAuthTransition?.('signin');
    return p;
  }

  async function register(payload) {
    setAuthError('');
    const p = await registerErpUser(payload);
    setProfile(p);
    onAuthTransition?.('signin');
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

