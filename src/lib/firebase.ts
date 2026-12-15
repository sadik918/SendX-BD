import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  browserPopupRedirectResolver,
  browserSessionPersistence,
  getAuth,
  initializeAuth,
  type Auth,
} from 'firebase/auth';
import { getFirestore, setLogLevel, type Firestore } from 'firebase/firestore';
import { getStorage, type FirebaseStorage } from 'firebase/storage';
import firebaseConfig, { APP_ENVIRONMENT } from '../config/firebaseConfig';
import { getEnvironmentPortalAppName } from '../utils/environmentRules';
import {
  getPortalFirebaseAppName,
  resolveAuthPortalScopeFromPath,
  type AuthPortalScope,
} from '../utils/sessionIsolationRules';

export type { AuthPortalScope };

// Silence verbose Firestore network warnings in browser console
setLogLevel('silent');

function initNamedPortalApp(portal: AuthPortalScope): {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  storage: FirebaseStorage;
} {
  const appName = getEnvironmentPortalAppName(getPortalFirebaseAppName(portal), APP_ENVIRONMENT);
  const existing = getApps().find((a) => a.name === appName);
  const app = existing ?? initializeApp(firebaseConfig, appName);

  // Strict per-portal + per-tab session isolation:
  // browserSessionPersistence binds Firebase Auth strictly to window.sessionStorage
  // under firebase:authUser:<apiKey>:<appName>, so:
  //   1. Admin (/admin) and Merchant (/login) use completely separate named apps & storage keys.
  //   2. Different browser tabs never share or overwrite each other's auth state.
  //   3. Zero cross-tab storage sync; refreshing a tab preserves that tab's login, closing ends it.
  let portalAuth: Auth;
  try {
    portalAuth = initializeAuth(app, {
      persistence: browserSessionPersistence,
      popupRedirectResolver: browserPopupRedirectResolver,
    });
  } catch {
    // Already initialized (e.g., module reload) — reuse existing isolated instance
    portalAuth = getAuth(app);
  }

  // Pair each portal's Firestore client with its own named FirebaseApp so every Firestore
  // query/listener carries ONLY that portal+tab's Auth token.
  const portalDb = getFirestore(app);
  const portalStorage = getStorage(app);

  return { app, auth: portalAuth, db: portalDb, storage: portalStorage };
}

const merchantFirebase = initNamedPortalApp('merchant');
const adminFirebase = initNamedPortalApp('admin');

export const merchantApp: FirebaseApp = merchantFirebase.app;
export const merchantAuth: Auth = merchantFirebase.auth;
export const merchantDb: Firestore = merchantFirebase.db;

export const adminApp: FirebaseApp = adminFirebase.app;
export const adminAuth: Auth = adminFirebase.auth;
export const adminDb: Firestore = adminFirebase.db;
export const adminStorage: FirebaseStorage = adminFirebase.storage;

let activeAuthPortal: AuthPortalScope =
  typeof window !== 'undefined'
    ? resolveAuthPortalScopeFromPath(window.location.pathname)
    : 'merchant';

export function setActiveAuthPortal(portal: AuthPortalScope): void {
  activeAuthPortal = portal;
}

export function getActiveAuthPortal(): AuthPortalScope {
  return activeAuthPortal;
}

export function getPortalAuth(portal?: AuthPortalScope): Auth {
  const resolved = portal ?? activeAuthPortal;
  return resolved === 'admin' ? adminAuth : merchantAuth;
}

export function getPortalDb(portal?: AuthPortalScope): Firestore {
  const resolved = portal ?? activeAuthPortal;
  return resolved === 'admin' ? adminDb : merchantDb;
}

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
  portal: AuthPortalScope;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
  portal?: AuthPortalScope
): never {
  const activePortal = portal ?? activeAuthPortal;
  const portalAuth = getPortalAuth(activePortal);
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    portal: activePortal,
    authInfo: {
      userId: portalAuth.currentUser?.uid,
      email: portalAuth.currentUser?.email,
      emailVerified: portalAuth.currentUser?.emailVerified,
      isAnonymous: portalAuth.currentUser?.isAnonymous,
      tenantId: portalAuth.currentUser?.tenantId,
      providerInfo:
        portalAuth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  throw new Error(JSON.stringify(errInfo));
}
