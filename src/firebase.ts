import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  getAnalytics,
  isSupported as isAnalyticsSupported,
  logEvent,
  type Analytics,
} from 'firebase/analytics';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  browserSessionPersistence,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  setPersistence,
  type Auth,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import firebaseAppletConfig from '../firebase-applet-config.json';

export const firebaseConfig = {
  apiKey: firebaseAppletConfig.apiKey || 'AIzaSyCaU8wvfwa4o1vQBt1SW6NmkxWv3cmoJRM',
  authDomain: firebaseAppletConfig.authDomain || 'komafolio.firebaseapp.com',
  projectId: firebaseAppletConfig.projectId || 'komafolio',
  storageBucket: firebaseAppletConfig.storageBucket || 'komafolio.firebasestorage.app',
  messagingSenderId: firebaseAppletConfig.messagingSenderId || '554595457157',
  appId: firebaseAppletConfig.appId || '1:554595457157:web:ca0f4dd1e727477bfdb1ec',
  ...(firebaseAppletConfig.measurementId
    ? { measurementId: firebaseAppletConfig.measurementId }
    : {}),
  firestoreDatabaseId:
    (firebaseAppletConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
    'ai-studio-6f133b01-896f-4d35-8171-53e2f676b055',
};

// Initialize Firebase
export const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

let analyticsInstance: Analytics | null = null;
export const analyticsPromise: Promise<Analytics | null> =
  typeof window !== 'undefined' && Boolean(firebaseAppletConfig.measurementId)
    ? isAnalyticsSupported()
        .then((supported) => {
          if (!supported) return null;
          analyticsInstance = getAnalytics(app);
          return analyticsInstance;
        })
        .catch(() => null)
    : Promise.resolve(null);

export function trackAnalyticsEvent(
  eventName: string,
  params?: Record<string, string | number | boolean>
): void {
  if (analyticsInstance) {
    try {
      logEvent(analyticsInstance, eventName, params);
    } catch {
      // Non-fatal analytics error
    }
    return;
  }
  analyticsPromise
    .then((instance) => {
      if (instance) {
        logEvent(instance, eventName, params);
      }
    })
    .catch(() => undefined);
}

function createFirestoreDb(): Firestore {
  const databaseId = firebaseConfig.firestoreDatabaseId;
  try {
    return initializeFirestore(
      app,
      {
        experimentalForceLongPolling: true,
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      },
      databaseId
    );
  } catch {
    return getFirestore(app, databaseId);
  }
}

export const db = createFirestoreDb();
export const storage = getStorage(app);

function createPersistentAuth(): Auth {
  try {
    return initializeAuth(app, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence],
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    return getAuth(app);
  }
}

export const auth = createPersistentAuth();

export async function configureDevicePersistence(keepSignedIn: boolean): Promise<void> {
  if (!keepSignedIn) {
    await setPersistence(auth, browserSessionPersistence).catch(() => undefined);
    return;
  }
  try {
    await setPersistence(auth, indexedDBLocalPersistence);
  } catch {
    await setPersistence(auth, browserLocalPersistence).catch(() => undefined);
  }
}

// Primary Google Sign-In provider (profile + verified email)
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// Dedicated Google Drive scope provider (requested on demand for reading and public Drive publishing)
export const googleDriveProvider = new GoogleAuthProvider();
googleDriveProvider.addScope('https://www.googleapis.com/auth/drive.readonly');
googleDriveProvider.addScope('https://www.googleapis.com/auth/drive.file');
googleDriveProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Erro do Firestore: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return false;
  }
  const attemptProbe = async () => {
    await getDocFromServer(doc(db, 'test', 'connection'));
  };
  try {
    await attemptProbe();
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('the client is offline') || message.includes('unavailable')) {
      // Retry once after brief warm-up for cold container/WebView startup
      await new Promise((r) => setTimeout(r, 1200));
      try {
        await attemptProbe();
        return true;
      } catch (retryError) {
        const retryMsg = retryError instanceof Error ? retryError.message : String(retryError);
        if (retryMsg.includes('the client is offline') && navigator.onLine) {
          console.error('Verifique a conexão e a configuração do Firebase.');
        }
        return false;
      }
    }
    return true;
  }
}

testFirestoreConnection();
