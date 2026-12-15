import rawTestFirebaseConfig from '../../firebase-test-config.json';
import {
  resolveEnvironmentFromHostname,
  resolveServerEnvironment,
  selectDualFirebaseConfig,
  type AppEnvironment,
  type AppFirebaseWebConfig,
  type DualFirebaseConfigSelection,
} from '../utils/environmentRules';

export type AppFirebaseConfig = AppFirebaseWebConfig;
export type { AppEnvironment, DualFirebaseConfigSelection };

/**
 * Production Firebase config (sendxbd) — strictly bound to production hostnames.
 */
export const PRODUCTION_FIREBASE_CONFIG: AppFirebaseConfig = {
  apiKey: 'AIzaSyCS_JSoOqH9hJ0FB_itd_1GlsvPaZauw4c',
  authDomain: 'sendxbd.firebaseapp.com',
  projectId: 'sendxbd',
  storageBucket: 'sendxbd.firebasestorage.app',
  messagingSenderId: '323613703920',
  appId: '1:323613703920:web:1017879f28b47c7d338c35',
  measurementId: 'G-N8C2PM13SZ',
};

function readViteEnv(): Record<string, string | undefined> {
  try {
    const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
    return meta?.env ?? {};
  } catch {
    return {};
  }
}

function readNodeEnv(): Record<string, string | undefined> {
  if (typeof process !== 'undefined' && process?.env) {
    return process.env;
  }
  return {};
}

function resolveCandidateTestConfig(): Partial<AppFirebaseConfig> {
  const viteEnv = readViteEnv();
  const nodeEnv = readNodeEnv();
  const fileCfg = rawTestFirebaseConfig as Partial<AppFirebaseConfig>;

  const pick = (viteKey: string, nodeKey: string, fileVal?: string): string => {
    const fromVite = viteEnv[viteKey]?.trim();
    if (fromVite) return fromVite;
    const fromNode = nodeEnv[nodeKey]?.trim();
    if (fromNode) return fromNode;
    return typeof fileVal === 'string' ? fileVal.trim() : '';
  };

  return {
    apiKey: pick('VITE_TEST_FIREBASE_API_KEY', 'TEST_FIREBASE_API_KEY', fileCfg.apiKey),
    authDomain: pick(
      'VITE_TEST_FIREBASE_AUTH_DOMAIN',
      'TEST_FIREBASE_AUTH_DOMAIN',
      fileCfg.authDomain
    ),
    projectId: pick('VITE_TEST_FIREBASE_PROJECT_ID', 'TEST_FIREBASE_PROJECT_ID', fileCfg.projectId),
    storageBucket: pick(
      'VITE_TEST_FIREBASE_STORAGE_BUCKET',
      'TEST_FIREBASE_STORAGE_BUCKET',
      fileCfg.storageBucket
    ),
    messagingSenderId: pick(
      'VITE_TEST_FIREBASE_MESSAGING_SENDER_ID',
      'TEST_FIREBASE_MESSAGING_SENDER_ID',
      fileCfg.messagingSenderId
    ),
    appId: pick('VITE_TEST_FIREBASE_APP_ID', 'TEST_FIREBASE_APP_ID', fileCfg.appId),
    measurementId: pick(
      'VITE_TEST_FIREBASE_MEASUREMENT_ID',
      'TEST_FIREBASE_MEASUREMENT_ID',
      fileCfg.measurementId
    ),
  };
}

function detectRuntimeEnvironment(): AppEnvironment {
  const viteEnv = readViteEnv();
  const nodeEnv = readNodeEnv();

  if (typeof window !== 'undefined' && window.location) {
    const hostCandidate =
      window.location.hostname || window.location.host || window.location.href;
    return resolveEnvironmentFromHostname(hostCandidate, viteEnv.VITE_PROD_HOSTNAMES);
  }

  return resolveServerEnvironment({
    explicitEnv: nodeEnv.APP_ENV || nodeEnv.SENDX_ENV,
    appUrl: nodeEnv.APP_URL,
    extraProdHostnames: nodeEnv.PROD_HOSTNAMES || viteEnv.VITE_PROD_HOSTNAMES,
  });
}

export const APP_ENVIRONMENT: AppEnvironment = detectRuntimeEnvironment();
export const IS_TEST_ENVIRONMENT: boolean = APP_ENVIRONMENT === 'test';
export const IS_PRODUCTION_ENVIRONMENT: boolean = APP_ENVIRONMENT === 'production';

export const FIREBASE_ENV_SELECTION: DualFirebaseConfigSelection = selectDualFirebaseConfig({
  env: APP_ENVIRONMENT,
  prodConfig: PRODUCTION_FIREBASE_CONFIG,
  testConfig: resolveCandidateTestConfig(),
});

export const firebaseConfig: AppFirebaseConfig = FIREBASE_ENV_SELECTION.config;

export default firebaseConfig;
