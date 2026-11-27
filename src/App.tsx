import React, { useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import { Dashboard } from './components/Dashboard';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LoginScreen } from './components/LoginScreen';
import { OnboardingModal } from './components/OnboardingModal';
import { SplashScreen } from './components/SplashScreen';
import {
  auth,
  configureDevicePersistence,
  googleProvider,
  trackAnalyticsEvent,
} from './firebase';
import {
  fetchOAuthUserInfo,
  fetchSiteStatus,
  revokeCurrentSessionToken,
  syncOAuthUserInfoProfile,
} from './services/apiV1Client';
import { setDriveAccessToken } from './services/googleDriveService';
import {
  ADMIN_EMAIL,
  ensureUserProfile,
  updateUserProfileFields,
} from './services/pocketStoryService';
import {
  validateSubscriptionStatus,
  verifyCheckoutSession,
} from './services/subscriptionApi';
import type { SiteStatusInfo, SubscriptionEntitlement, UserProfile, UserRole } from './types';

const KEEP_SIGNED_IN_KEY = 'pocket_story_keep_signed_in';
const REMEMBERED_EMAIL_KEY = 'pocket_story_remembered_email';
const CACHED_PROFILE_PREFIX = 'pocket_story_cached_profile_v1_';
const CACHED_ENTITLEMENT_PREFIX = 'pocket_story_cached_entitlement_v1_';

function readCachedProfile(uid: string): UserProfile | null {
  try {
    const raw = localStorage.getItem(`${CACHED_PROFILE_PREFIX}${uid}`);
    return raw ? (JSON.parse(raw) as UserProfile) : null;
  } catch {
    return null;
  }
}

function writeCachedProfile(uid: string, profile: UserProfile): void {
  try {
    localStorage.setItem(`${CACHED_PROFILE_PREFIX}${uid}`, JSON.stringify(profile));
  } catch {
    // Ignore storage quota errors
  }
}

function readCachedEntitlement(uid: string): SubscriptionEntitlement | null {
  try {
    const raw = localStorage.getItem(`${CACHED_ENTITLEMENT_PREFIX}${uid}`);
    return raw ? (JSON.parse(raw) as SubscriptionEntitlement) : null;
  } catch {
    return null;
  }
}

function writeCachedEntitlement(uid: string, entitlement: SubscriptionEntitlement): void {
  try {
    localStorage.setItem(`${CACHED_ENTITLEMENT_PREFIX}${uid}`, JSON.stringify(entitlement));
  } catch {
    // Ignore storage quota errors
  }
}

function clearCachedSession(uid: string): void {
  try {
    localStorage.removeItem(`${CACHED_PROFILE_PREFIX}${uid}`);
    localStorage.removeItem(`${CACHED_ENTITLEMENT_PREFIX}${uid}`);
  } catch {
    // Ignore
  }
}

function buildOfflineFallbackProfile(user: User): UserProfile {
  return {
    uid: user.uid,
    displayName: user.displayName || user.email?.split('@')[0] || 'Leitor',
    email: user.email || '',
    ...(user.photoURL ? { photoUrl: user.photoURL } : {}),
    role: 'leitor',
    favoriteGenres: [],
    followedBookIds: [],
    onboardingCompleted: true,
    subscriptionTier: 'free',
    subscriptionStatus: 'active',
    storageUsedBytes: 0,
    monthlyUploadsCount: 0,
    darkMode: false,
    notificationsEnabled: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

function mapAuthErrorToPtBr(error: unknown): string {
  const code = (error as { code?: string })?.code;
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'E-mail ou senha inválidos.';
    case 'auth/email-already-in-use':
    case 'auth/email-already-exists':
      return 'Este e-mail já está cadastrado. Entre na sua conta ou redefina a senha.';
    case 'auth/account-exists-with-different-credential':
      return 'Este e-mail já possui outra forma de acesso cadastrada (ex.: e-mail e senha). Entre por lá para vincular.';
    case 'auth/weak-password':
      return 'Escolha uma senha com pelo menos 6 caracteres.';
    case 'auth/invalid-email':
      return 'Informe um endereço de e-mail válido.';
    case 'auth/too-many-requests':
      return 'Muitas tentativas seguidas. Aguarde alguns minutos e tente novamente.';
    case 'auth/network-request-failed':
      return 'Sem conexão com a internet no momento. Verifique sua rede e tente novamente.';
    case 'auth/user-disabled':
      return 'Esta conta foi desativada pela moderação. Fale com o suporte pelo ícone de e-mail.';
    case 'auth/operation-not-allowed':
      return 'O método de entrada por e-mail/senha ainda precisa ser ativado no Console do Firebase (Authentication > Sign-in method).';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Entrada cancelada. Tente novamente para acessar sua conta.';
    case 'auth/popup-blocked':
      return 'O navegador bloqueou a janela de login. Permita pop-ups para continuar.';
    case 'auth/unauthorized-domain':
      return 'Este domínio ainda precisa ser autorizado no Console do Firebase (Authentication > Settings > Authorized domains).';
    case 'auth/requires-recent-login':
      return 'Por segurança, entre novamente na sua conta antes de concluir esta alteração.';
    default:
      return error instanceof Error
        ? error.message
        : 'Não foi possível concluir a autenticação. Tente novamente.';
  }
}

function KomaFolioApp() {
  const [authReady, setAuthReady] = useState(false);
  const [sessionHydrating, setSessionHydrating] = useState(false);
  const [splashMinElapsed, setSplashMinElapsed] = useState(false);
  const [splashExiting, setSplashExiting] = useState(false);
  const [splashHidden, setSplashHidden] = useState(false);

  const [authUser, setAuthUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [entitlement, setEntitlement] = useState<SubscriptionEntitlement | null>(null);

  const [keepSignedIn, setKeepSignedIn] = useState<boolean>(() => {
    try {
      return localStorage.getItem(KEEP_SIGNED_IN_KEY) !== 'false';
    } catch {
      return true;
    }
  });
  const [rememberedEmail, setRememberedEmail] = useState<string>(() => {
    try {
      return localStorage.getItem(REMEMBERED_EMAIL_KEY) || '';
    } catch {
      return '';
    }
  });

  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authInfo, setAuthInfo] = useState<string | null>(null);
  const [siteStatus, setSiteStatus] = useState<SiteStatusInfo>({
    isClosed: false,
    closedMessage:
      'O KomaFolio está temporariamente fechado para manutenção pelo administrador. Voltamos em breve!',
    updatedAt: '',
    updatedByEmail: '',
  });
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('pocket_story_dark_mode');
      if (saved === 'true') return true;
      if (saved === 'false') return false;
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    } catch {
      return false;
    }
  });

  const refreshSiteStatus = async () => {
    const status = await fetchSiteStatus();
    setSiteStatus(status);
  };

  useEffect(() => {
    refreshSiteStatus();
    const timer = window.setInterval(refreshSiteStatus, 45_000);
    const onFocus = () => {
      refreshSiteStatus();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      localStorage.setItem('pocket_story_dark_mode', darkMode ? 'true' : 'false');
    } catch {
      // Ignore storage errors
    }
  }, [darkMode]);

  // Mandatory Instagram-style splash duration measured from frame-0 HTML boot
  useEffect(() => {
    const bootStart = (window as { __POCKET_SPLASH_START__?: number }).__POCKET_SPLASH_START__;
    const elapsedSinceBoot = typeof bootStart === 'number' ? Math.max(0, Date.now() - bootStart) : 0;
    const remaining = Math.max(450, 1500 - elapsedSinceBoot);
    const timer = window.setTimeout(() => {
      setSplashMinElapsed(true);
    }, remaining);
    return () => window.clearTimeout(timer);
  }, []);

  // Dismiss splash only after minimum display AND initial auth/session check complete
  useEffect(() => {
    if (splashHidden) return;
    if (!splashMinElapsed || !authReady || sessionHydrating) return;

    setSplashExiting(true);
    const fadeTimer = window.setTimeout(() => {
      setSplashHidden(true);
    }, 280);
    return () => window.clearTimeout(fadeTimer);
  }, [splashHidden, splashMinElapsed, authReady, sessionHydrating]);

  const handleToggleKeepSignedIn = (next: boolean) => {
    setKeepSignedIn(next);
    try {
      localStorage.setItem(KEEP_SIGNED_IN_KEY, next ? 'true' : 'false');
    } catch {
      // Ignore storage error
    }
    configureDevicePersistence(next).catch(() => undefined);
  };

  const rememberUserEmail = (email?: string | null) => {
    if (!email) return;
    setRememberedEmail(email);
    try {
      localStorage.setItem(REMEMBERED_EMAIL_KEY, email);
    } catch {
      // Ignore
    }
  };

  const hydrateVerifiedSession = async (user: User) => {
    rememberUserEmail(user.email);

    const cachedProfile = readCachedProfile(user.uid);
    const cachedEnt = readCachedEntitlement(user.uid);
    if (cachedProfile) {
      setProfile(cachedProfile);
      setDarkMode(Boolean(cachedProfile.darkMode));
    }
    if (cachedEnt) {
      setEntitlement(cachedEnt);
    }

    let userProfile: UserProfile;
    try {
      userProfile = await ensureUserProfile(user, 'leitor');
      setProfile(userProfile);
      setDarkMode(Boolean(userProfile.darkMode));
      writeCachedProfile(user.uid, userProfile);
    } catch (err) {
      // Keep the saved device session active if offline or temporarily unreachable
      if (cachedProfile) {
        userProfile = cachedProfile;
      } else {
        const fallback = buildOfflineFallbackProfile(user);
        setProfile(fallback);
        writeCachedProfile(user.uid, fallback);
        userProfile = fallback;
      }
      if (navigator.onLine) {
        console.warn('Falha ao atualizar perfil remoto, usando sessão local:', err);
      }
    }

    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get('session_id');
    const subReturn = params.get('assinatura');

    const serverEntitlement =
      subReturn === 'sucesso' && sessionId
        ? await verifyCheckoutSession(sessionId).catch(() => null)
        : await validateSubscriptionStatus({
            tier: userProfile.subscriptionTier,
            trialEndsAt: userProfile.trialEndsAt || null,
          }).catch(() => null);

    if (subReturn) {
      window.history.replaceState({}, '', window.location.pathname);
    }

    if (serverEntitlement) {
      setEntitlement(serverEntitlement);
      writeCachedEntitlement(user.uid, serverEntitlement);
      if (
        !serverEntitlement.isAdmin &&
        (serverEntitlement.tier !== userProfile.subscriptionTier ||
          serverEntitlement.status !== userProfile.subscriptionStatus)
      ) {
        await updateUserProfileFields(user.uid, {
          subscriptionTier: serverEntitlement.tier,
          subscriptionStatus: serverEntitlement.status,
          ...(serverEntitlement.trialEndsAt
            ? { trialEndsAt: serverEntitlement.trialEndsAt }
            : {}),
        }).catch(() => undefined);
        const updatedProfile: UserProfile = {
          ...userProfile,
          subscriptionTier: serverEntitlement.tier,
          subscriptionStatus: serverEntitlement.status,
          ...(serverEntitlement.trialEndsAt
            ? { trialEndsAt: serverEntitlement.trialEndsAt }
            : {}),
        };
        setProfile(updatedProfile);
        writeCachedProfile(user.uid, updatedProfile);
      }
    } else if (!cachedEnt && user.email?.toLowerCase() === ADMIN_EMAIL && user.emailVerified) {
      const adminFallback: SubscriptionEntitlement = {
        uid: user.uid,
        email: user.email || ADMIN_EMAIL,
        isAdmin: true,
        exemptFromStripe: true,
        tier: 'premium',
        status: 'active',
        planId: 'admin_unlimited',
        planName: 'Administrador',
        trialEndsAt: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        storageLimitBytes: null,
        maxUploadsPerMonth: null,
        earlyAccess: true,
        paymentWarning: null,
        stripeConfigured: true,
        validatedAt: new Date().toISOString(),
      };
      setEntitlement(adminFallback);
    }

    syncOAuthUserInfoProfile({
      name: userProfile.displayName,
      picture: userProfile.photoUrl,
      bio: userProfile.bio,
      originLocation: userProfile.originLocation,
      currentLocation: userProfile.currentLocation,
      role: userProfile.role,
    }).catch(() => undefined);
    fetchOAuthUserInfo().catch(() => null);
  };

  useEffect(() => {
    let active = true;

    configureDevicePersistence(keepSignedIn).catch(() => undefined);

    const unsub = onAuthStateChanged(auth, async (user) => {
      if (!active) return;

      if (!user) {
        setAuthUser(null);
        setProfile(null);
        setEntitlement(null);
        setDriveAccessToken(null);
        setSessionHydrating(false);
        setAuthReady(true);
        return;
      }

      setAuthUser(user);

      const cached = readCachedProfile(user.uid);
      if (cached) {
        setProfile(cached);
        setDarkMode(Boolean(cached.darkMode));
        const cachedEnt = readCachedEntitlement(user.uid);
        if (cachedEnt) setEntitlement(cachedEnt);
      } else {
        setSessionHydrating(true);
      }

      try {
        await hydrateVerifiedSession(user);
      } catch (err) {
        setAuthError(mapAuthErrorToPtBr(err));
      } finally {
        if (active) {
          setSessionHydrating(false);
          setAuthReady(true);
        }
      }
    });

    const handleOnline = () => {
      const current = auth.currentUser;
      if (current) {
        hydrateVerifiedSession(current).catch(() => undefined);
      }
    };
    window.addEventListener('online', handleOnline);

    return () => {
      active = false;
      unsub();
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  const handleGoogleLogin = async () => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthInfo(null);
    try {
      await configureDevicePersistence(keepSignedIn);
      const result = await signInWithPopup(auth, googleProvider);
      rememberUserEmail(result.user.email);
      trackAnalyticsEvent('login', { method: 'google' });
      const cred = GoogleAuthProvider.credentialFromResult(result);
      if (cred?.accessToken) {
        setDriveAccessToken(cred.accessToken);
      }
    } catch (err) {
      setAuthError(mapAuthErrorToPtBr(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleEmailSignIn = async (email: string, password: string) => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthInfo(null);
    try {
      await configureDevicePersistence(keepSignedIn);
      rememberUserEmail(email);
      const cred = await signInWithEmailAndPassword(auth, email, password);
      trackAnalyticsEvent('login', { method: 'password' });
      setAuthUser(cred.user);
      await hydrateVerifiedSession(cred.user);
    } catch (err) {
      setAuthError(mapAuthErrorToPtBr(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleEmailSignUp = async (name: string, email: string, password: string) => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthInfo(null);
    try {
      await configureDevicePersistence(keepSignedIn);
      rememberUserEmail(email);
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      const cleanName = name.trim() || email.split('@')[0] || 'Leitor';
      await updateProfile(cred.user, { displayName: cleanName }).catch(() => undefined);
      await cred.user.getIdToken(true).catch(() => undefined);
      // Optional verification e-mail sent silently in background without blocking app access
      sendEmailVerification(cred.user).catch(() => undefined);
      trackAnalyticsEvent('sign_up', { method: 'password' });
      setAuthUser(cred.user);
      await hydrateVerifiedSession(cred.user);
    } catch (err) {
      setAuthError(mapAuthErrorToPtBr(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handlePasswordReset = async (email: string) => {
    setAuthBusy(true);
    setAuthError(null);
    setAuthInfo(null);
    try {
      await sendPasswordResetEmail(auth, email);
      setAuthInfo('Enviamos as instruções de redefinição de senha para o seu e-mail.');
    } catch (err) {
      setAuthError(mapAuthErrorToPtBr(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleToggleDarkMode = async () => {
    const next = !darkMode;
    setDarkMode(next);
    if (profile) {
      const updated = { ...profile, darkMode: next };
      setProfile(updated);
      writeCachedProfile(profile.uid, updated);
      await updateUserProfileFields(profile.uid, { darkMode: next }).catch(() => undefined);
    }
  };

  const handleCompleteOnboarding = async (
    role: UserRole,
    favoriteGenres: string[]
  ) => {
    if (!profile) return;
    await updateUserProfileFields(profile.uid, {
      role,
      favoriteGenres,
      onboardingCompleted: true,
    });
    const updated: UserProfile = {
      ...profile,
      role,
      favoriteGenres,
      onboardingCompleted: true,
    };
    setProfile(updated);
    writeCachedProfile(profile.uid, updated);
  };

  const handleLogout = async () => {
    if (authUser?.uid) {
      clearCachedSession(authUser.uid);
    }
    await revokeCurrentSessionToken().catch(() => undefined);
    setDriveAccessToken(null);
    await signOut(auth);
    setProfile(null);
    setEntitlement(null);
  };

  const contentReady = authReady && !sessionHydrating;

  let mainContent: React.ReactNode = null;

  if (contentReady) {
    if (!authUser || !profile) {
      mainContent = (
        <LoginScreen
          onGoogleLogin={handleGoogleLogin}
          onEmailSignIn={handleEmailSignIn}
          onEmailSignUp={handleEmailSignUp}
          onPasswordReset={handlePasswordReset}
          rememberedEmail={rememberedEmail}
          keepSignedIn={keepSignedIn}
          onToggleKeepSignedIn={handleToggleKeepSignedIn}
          onClearAuthFeedback={() => {
            setAuthError(null);
            setAuthInfo(null);
          }}
          isLoading={authBusy}
          errorMessage={authError}
          infoMessage={authInfo}
          darkMode={darkMode}
          onToggleDarkMode={handleToggleDarkMode}
          siteStatus={siteStatus}
          onRefreshSiteStatus={refreshSiteStatus}
        />
      );
    } else if (profile.suspended) {
      mainContent = (
        <div className="min-h-screen bg-[#FAF8FF] dark:bg-[#0B0F17] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white dark:bg-[#141A24] rounded-3xl p-6 border border-[#EAE4F7] dark:border-slate-800 space-y-4">
            <h2 className="font-serif-editorial text-xl font-bold text-[#B11C43] dark:text-[#FF5C82]">
              Conta suspensa pela moderação
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              O acesso à sua conta foi suspenso pelo administrador. Entre em contato com o suporte caso precise de revisão.
            </p>
            <button
              type="button"
              onClick={handleLogout}
              className="w-full min-h-[44px] rounded-2xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-sm font-semibold"
            >
              Sair da conta
            </button>
          </div>
        </div>
      );
    } else {
      mainContent = (
        <>
          <Dashboard
            authUser={authUser}
            profile={profile}
            entitlement={entitlement}
            darkMode={darkMode}
            onToggleDarkMode={handleToggleDarkMode}
            siteStatus={siteStatus}
            onSiteStatusChange={setSiteStatus}
            onRefreshSiteStatus={refreshSiteStatus}
            onProfileUpdated={(updates) =>
              setProfile((prev) => {
                if (!prev) return prev;
                const next = { ...prev, ...updates };
                writeCachedProfile(prev.uid, next);
                return next;
              })
            }
            onEntitlementUpdated={(next) => {
              setEntitlement(next);
              writeCachedEntitlement(profile.uid, next);
            }}
            onLogout={handleLogout}
          />

          {!profile.onboardingCompleted && (
            <OnboardingModal
              initialRole={profile.role}
              displayName={profile.displayName}
              onComplete={handleCompleteOnboarding}
            />
          )}
        </>
      );
    }
  }

  return (
    <>
      {mainContent}
      {!splashHidden && (
        <SplashScreen
          isExiting={splashExiting}
          hasSavedSession={Boolean(authUser || profile)}
        />
      )}
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <KomaFolioApp />
    </ErrorBoundary>
  );
}
