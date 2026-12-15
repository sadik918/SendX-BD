// =============================================================================
// Pure TEST / PRODUCTION Environment Resolution & Dual-Config Isolation Rules
// Zero External Dependencies — Shared by Browser, Node Server & Unit Tests
// =============================================================================

export type AppEnvironment = 'production' | 'test';

export interface AppFirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
}

export interface SeedTestPlanDefinition {
  id: string;
  name: string;
  smsCount: number;
  priceBdt: number;
  isPopular: boolean;
  isActive: boolean;
  sortOrder: number;
  isTestSeed: true;
  environment: 'test';
}

export interface SeedTestRechargePackageDefinition {
  id: string;
  name: string;
  smsCount: number;
  priceBdt: number;
  offerLabel: string | null;
  validityLabel: string | null;
  isPopular: boolean;
  isActive: boolean;
  sortOrder: number;
  isTestSeed: true;
  environment: 'test';
}

/**
 * Default production hostnames for SendX BD.
 * Any hostname NOT strictly matching this allowlist (or explicit PROD_HOSTNAMES)
 * automatically fail-safes to 'test'.
 */
export const PRODUCTION_HOSTNAMES: readonly string[] = Object.freeze([
  'sendxbd.web.app',
  'sendxbd.firebaseapp.com',
]);

export const DEFAULT_PRODUCTION_WORKER_URL = 'https://sendxbd.sadikulislam45974.workers.dev';
export const DEFAULT_PRODUCTION_FRONTEND_URL = 'https://sendxbd.web.app';
export const DEFAULT_TEST_FRONTEND_URL = 'https://sendx-bd-test.web.app';
export const TEST_TITLE_PREFIX = '[TEST] ';
export const SENDX_ENV_HEADER = 'X-SendX-Env';

const PLACEHOLDER_TOKENS = [
  'your_',
  'replace_',
  'change_me',
  'placeholder',
  'my_',
  'example',
  'xxx',
];

/**
 * Extracts a clean lowercase hostname from a raw hostname, host:port, or full URL.
 */
export function normalizeHostname(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  let value = raw.trim().toLowerCase();
  if (!value) return '';

  // Handle full URLs safely
  if (value.includes('://')) {
    try {
      value = new URL(value).hostname.toLowerCase();
    } catch {
      return '';
    }
  } else {
    // Strip path/query/hash and optional :port
    value = value.split('/')[0].split('?')[0].split('#')[0].replace(/:\d+$/, '');
  }

  return value.replace(/\.+$/, '').trim();
}

/**
 * Parses a comma-separated list of extra production hostnames (e.g. custom production domain).
 * Wildcards and malformed entries are ignored.
 */
export function parseExtraProductionHostnames(raw?: string | null): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const clean = normalizeHostname(part);
    if (!clean || clean.includes('*') || clean.includes(' ')) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

/**
 * Hostname decides environment — STRICTLY fail-safe to 'test' for any unknown,
 * local, preview, or test hostname.
 * Never uses substring matching so 'sendx-bd-test.web.app' or 'sendxbd.web.app.evil.com'
 * can never match production.
 */
export function resolveEnvironmentFromHostname(
  hostname: string | null | undefined,
  extraProdHostnames?: readonly string[] | string | null
): AppEnvironment {
  const normalized = normalizeHostname(hostname);
  if (!normalized) return 'test';

  const allowlist = new Set<string>(PRODUCTION_HOSTNAMES);
  if (typeof extraProdHostnames === 'string') {
    for (const host of parseExtraProductionHostnames(extraProdHostnames)) {
      allowlist.add(host);
    }
  } else if (Array.isArray(extraProdHostnames)) {
    for (const host of extraProdHostnames) {
      const clean = normalizeHostname(host);
      if (clean && !clean.includes('*')) allowlist.add(clean);
    }
  }

  return allowlist.has(normalized) ? 'production' : 'test';
}

/**
 * Resolves the Express/Node server environment.
 * Priority:
 *   1. Explicit APP_ENV / SENDX_ENV ('production' | 'test')
 *   2. APP_URL hostname (when set and not the default 'MY_APP_URL' placeholder)
 *   3. Optional hostHeader
 *   4. Fail-safe to 'test'
 */
export function resolveServerEnvironment(params: {
  explicitEnv?: string | null;
  appUrl?: string | null;
  hostHeader?: string | null;
  extraProdHostnames?: readonly string[] | string | null;
}): AppEnvironment {
  const explicit = (params.explicitEnv ?? '').trim().toLowerCase();
  if (explicit === 'production' || explicit === 'prod') return 'production';
  if (explicit === 'test' || explicit === 'staging' || explicit === 'development' || explicit === 'dev') {
    return 'test';
  }

  const appUrl = (params.appUrl ?? '').trim();
  if (appUrl && appUrl !== 'MY_APP_URL') {
    return resolveEnvironmentFromHostname(appUrl, params.extraProdHostnames);
  }

  if (params.hostHeader) {
    return resolveEnvironmentFromHostname(params.hostHeader, params.extraProdHostnames);
  }

  return 'test';
}

/**
 * Validates that a Firebase Web Config object contains real non-placeholder values.
 */
export function validateFirebaseWebConfig(
  cfg: Partial<AppFirebaseWebConfig> | null | undefined
): cfg is AppFirebaseWebConfig {
  if (!cfg || typeof cfg !== 'object') return false;
  const requiredFields: Array<keyof AppFirebaseWebConfig> = [
    'apiKey',
    'authDomain',
    'projectId',
    'storageBucket',
    'messagingSenderId',
    'appId',
  ];

  for (const field of requiredFields) {
    const val = cfg[field];
    if (typeof val !== 'string') return false;
    const trimmed = val.trim();
    if (trimmed.length < 4) return false;
    const lower = trimmed.toLowerCase();
    if (PLACEHOLDER_TOKENS.some((tok) => lower.includes(tok))) {
      return false;
    }
  }

  return true;
}

export interface DualFirebaseConfigSelection {
  env: AppEnvironment;
  config: AppFirebaseWebConfig;
  isTestProjectConfigured: boolean;
  isIsolated: boolean;
  warningReasonBn: string | null;
}

/**
 * Dual-config selector:
 * - Production strictly uses prodConfig (never touches testConfig).
 * - Test strictly uses testConfig when configured with a distinct projectId.
 * - If Test config is not yet provided or accidentally reuses prodConfig.projectId,
 *   marks isTestProjectConfigured=false & isIsolated=false so test seeding is blocked
 *   and the amber TEST bar shows a clear setup warning without crashing preview.
 */
export function selectDualFirebaseConfig(params: {
  env: AppEnvironment;
  prodConfig: AppFirebaseWebConfig;
  testConfig?: Partial<AppFirebaseWebConfig> | null;
}): DualFirebaseConfigSelection {
  const { env, prodConfig, testConfig } = params;

  if (env === 'production') {
    return {
      env: 'production',
      config: prodConfig,
      isTestProjectConfigured: true,
      isIsolated: true,
      warningReasonBn: null,
    };
  }

  if (validateFirebaseWebConfig(testConfig)) {
    const testProjectId = testConfig.projectId.trim().toLowerCase();
    const prodProjectId = prodConfig.projectId.trim().toLowerCase();
    if (testProjectId === prodProjectId) {
      return {
        env: 'test',
        config: prodConfig,
        isTestProjectConfigured: false,
        isIsolated: false,
        warningReasonBn:
          'টেস্ট কনফিগে প্রোডাকশন প্রোজেক্ট (sendxbd) ব্যবহার করা যাবে না — আলাদা টেস্ট Firebase প্রোজেক্ট (যেমন sendx-bd-test) দিন।',
      };
    }

    return {
      env: 'test',
      config: {
        apiKey: testConfig.apiKey.trim(),
        authDomain: testConfig.authDomain.trim(),
        projectId: testConfig.projectId.trim(),
        storageBucket: testConfig.storageBucket.trim(),
        messagingSenderId: testConfig.messagingSenderId.trim(),
        appId: testConfig.appId.trim(),
        ...(testConfig.measurementId?.trim()
          ? { measurementId: testConfig.measurementId.trim() }
          : {}),
      },
      isTestProjectConfigured: true,
      isIsolated: true,
      warningReasonBn: null,
    };
  }

  return {
    env: 'test',
    config: prodConfig,
    isTestProjectConfigured: false,
    isIsolated: false,
    warningReasonBn:
      'টেস্ট Firebase প্রোজেক্ট কনফিগ (যেমন sendx-bd-test) এখনো যুক্ত করা হয়নি।',
  };
}

/**
 * Formats document.title per environment:
 * - Production: exact baseTitle with NO [TEST] prefix.
 * - Test: guaranteed single '[TEST] ' prefix.
 */
export function formatEnvironmentDocumentTitle(
  baseTitle: string,
  env: AppEnvironment
): string {
  const trimmed = (baseTitle || '').trim();
  const stripped = trimmed.replace(/^(\[TEST\]\s*)+/i, '').trim();
  if (env === 'production') {
    return stripped || trimmed;
  }
  return stripped ? `${TEST_TITLE_PREFIX}${stripped}` : '[TEST] SendX BD';
}

export function isLocalOrPreviewHostname(hostname: string | null | undefined): boolean {
  const clean = normalizeHostname(hostname);
  if (!clean) return false;
  return clean === 'localhost' || clean === '127.0.0.1' || clean.endsWith('.run.app');
}

/**
 * Resolves the ordered API/Worker base URLs for the current environment.
 * - Production: prodApiBaseUrls -> genericApiBaseUrls -> defaultProdApiBaseUrls.
 * - Test: testApiBaseUrls -> non-prod genericApiBaseUrls -> same-origin '' on local/preview -> [] fail-closed on static test hosting.
 *   NEVER silently falls back to the production Cloudflare Worker when running in TEST.
 */
export function resolveEnvironmentApiBaseUrls(params: {
  env: AppEnvironment;
  isBrowser: boolean;
  hostname?: string | null;
  prodApiBaseUrls?: readonly string[];
  testApiBaseUrls?: readonly string[];
  genericApiBaseUrls?: readonly string[];
  defaultProdApiBaseUrls?: readonly string[];
}): readonly string[] {
  const {
    env,
    isBrowser,
    hostname,
    prodApiBaseUrls = [],
    testApiBaseUrls = [],
    genericApiBaseUrls = [],
    defaultProdApiBaseUrls = [DEFAULT_PRODUCTION_WORKER_URL],
  } = params;

  const dedupe = (items: readonly string[]): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of items) {
      const clean = item.trim().replace(/\/+$/, '');
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    return out;
  };

  // Non-browser runtime (Node unit tests / SSR helpers): preserve generic -> defaultProd behavior
  if (!isBrowser) {
    return Object.freeze(dedupe([...genericApiBaseUrls, ...defaultProdApiBaseUrls]));
  }

  if (env === 'production') {
    return Object.freeze(
      dedupe([...prodApiBaseUrls, ...genericApiBaseUrls, ...defaultProdApiBaseUrls])
    );
  }

  // TEST environment in browser:
  const explicitTest = dedupe(testApiBaseUrls);
  if (explicitTest.length > 0) {
    return Object.freeze(explicitTest);
  }

  // Allow VITE_API_BASE_URL(S) in TEST ONLY if it is NOT the production worker URL
  const prodWorkerSet = new Set(dedupe(defaultProdApiBaseUrls).map((u) => u.toLowerCase()));
  const nonProdGeneric = dedupe(genericApiBaseUrls).filter(
    (u) => !prodWorkerSet.has(u.toLowerCase())
  );
  if (nonProdGeneric.length > 0) {
    return Object.freeze(nonProdGeneric);
  }

  // Local dev / AI Studio preview runs Express on the same origin: use relative '/api/*'
  if (isLocalOrPreviewHostname(hostname)) {
    return Object.freeze(['']);
  }

  // Static TEST hosting without a TEST Worker URL configured: fail-closed (never call prod worker)
  return Object.freeze([]);
}

/**
 * Determines whether X-SendX-Env should be attached to an outgoing fetch request.
 * - Same-origin requests ('/api/...' or matching window.location.origin): attach header
 *   so same-origin Express /api middleware enforces TEST/PROD parity.
 * - Cross-origin requests (e.g. sendxbd.web.app -> Cloudflare Worker): do NOT attach
 *   extra custom headers that trigger CORS preflight rejections when a Worker's
 *   Access-Control-Allow-Headers allowlist excludes X-SendX-Env.
 */
export function shouldAttachEnvHeader(
  targetUrl: string,
  isBrowser: boolean,
  currentOrigin?: string | null
): boolean {
  const trimmed = (targetUrl || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return true;
  if (!isBrowser || !currentOrigin) return false;

  try {
    const parsedTarget = new URL(trimmed);
    const parsedCurrent = new URL(currentOrigin);
    return parsedTarget.origin.toLowerCase() === parsedCurrent.origin.toLowerCase();
  } catch {
    return false;
  }
}

/**
 * Returns true if an incoming client environment header conflicts with the server environment.
 */
export function isEnvironmentHeaderMismatch(
  serverEnv: AppEnvironment,
  clientEnvHeader: string | null | undefined
): boolean {
  const clean = (clientEnvHeader ?? '').trim().toLowerCase();
  if (!clean) return false;
  if (clean !== 'production' && clean !== 'test') return false;
  return clean !== serverEnv;
}

/**
 * Returns true if a stored purchase's environment tag conflicts with the server environment,
 * ensuring a TEST payment can NEVER credit a PRODUCTION account and vice versa.
 */
export function isPurchaseEnvironmentMismatch(
  serverEnv: AppEnvironment,
  purchaseEnv: unknown
): boolean {
  if (typeof purchaseEnv !== 'string') return false;
  const clean = purchaseEnv.trim().toLowerCase();
  if (clean !== 'production' && clean !== 'test') return false;
  return clean !== serverEnv;
}

/**
 * Guard ensuring test seed data is ONLY written into a genuinely isolated TEST Firebase project.
 */
export function canAutoSeedTestData(selection: Pick<
  DualFirebaseConfigSelection,
  'env' | 'isTestProjectConfigured' | 'isIsolated'
>): boolean {
  return (
    selection.env === 'test' &&
    selection.isTestProjectConfigured === true &&
    selection.isIsolated === true
  );
}

/**
 * Returns environment-scoped Firebase app name so TEST and PRODUCTION never share
 * named app instances or sessionStorage auth keys.
 * Production keeps exact legacy names ('sendx-merchant', 'sendx-admin').
 */
export function getEnvironmentPortalAppName(
  baseAppName: string,
  env: AppEnvironment
): string {
  return env === 'test' ? `${baseAppName}-test` : baseAppName;
}

/**
 * Clearly labeled TEST seed plans matching the production schema.
 * Written ONLY to an isolated TEST Firebase project when its `plans` collection is empty.
 */
export const TEST_SEED_PLANS: readonly SeedTestPlanDefinition[] = Object.freeze([
  {
    id: 'starter',
    name: 'Starter [TEST]',
    smsCount: 500,
    priceBdt: 149,
    isPopular: false,
    isActive: true,
    sortOrder: 1,
    isTestSeed: true,
    environment: 'test',
  },
  {
    id: 'growth',
    name: 'Growth [TEST]',
    smsCount: 2000,
    priceBdt: 499,
    isPopular: true,
    isActive: true,
    sortOrder: 2,
    isTestSeed: true,
    environment: 'test',
  },
  {
    id: 'business',
    name: 'Business [TEST]',
    smsCount: 5000,
    priceBdt: 999,
    isPopular: false,
    isActive: true,
    sortOrder: 3,
    isTestSeed: true,
    environment: 'test',
  },
]);

/**
 * Clearly labeled TEST seed recharge packages matching the production schema.
 * Written ONLY to an isolated TEST Firebase project when its `rechargePackages` collection is empty.
 */
export const TEST_SEED_RECHARGE_PACKAGES: readonly SeedTestRechargePackageDefinition[] =
  Object.freeze([
    {
      id: 'test_rpkg_250',
      name: '২৫০ SMS প্যাক [TEST]',
      smsCount: 250,
      priceBdt: 30,
      offerLabel: 'টেস্ট অফার',
      validityLabel: null,
      isPopular: false,
      isActive: true,
      sortOrder: 1,
      isTestSeed: true,
      environment: 'test',
    },
    {
      id: 'test_rpkg_1000',
      name: '১,০০০ SMS প্যাক [TEST]',
      smsCount: 1000,
      priceBdt: 110,
      offerLabel: 'টেস্ট জনপ্রিয়',
      validityLabel: null,
      isPopular: true,
      isActive: true,
      sortOrder: 2,
      isTestSeed: true,
      environment: 'test',
    },
  ]);

/**
 * Default non-secret baseline settings seeded ONLY into the isolated TEST project
 * (`sendx-bd-test`) when those documents do not yet exist.
 * Never touches production (`sendxbd`) and never pre-seeds `settings/bootstrap`.
 */
export const TEST_SEED_SETTINGS = Object.freeze({
  public: Object.freeze({
    contactPhone: '+880 1700-000000',
    contactWhatsapp: '+880 1700-000000',
    contactEmail: 'test-support@sendxbd.com',
    contactAddress: 'ঢাকা, বাংলাদেশ (Test Environment)',
  }),
  branding: Object.freeze({
    brandName: 'SendX BD',
    logoUrl: null as string | null,
    logoSavedAt: null as string | null,
    accentColor: '#0E6B5C',
    accentHover: '#0B564A',
    accentSoft: '#EEF6F4',
    supportPhone: '+880 1700-000000',
    supportEmail: 'test-support@sendxbd.com',
    minAppVersion: '',
    latestVersion: '',
    seoTitle: null as string | null,
    seoDescription: null as string | null,
    ogImageUrl: null as string | null,
    isTestSeed: true as const,
    environment: 'test' as const,
  }),
  edition: Object.freeze({
    mode: 'provider' as const,
    ownerUid: null as string | null,
    updatedBy: 'test-seed',
    isTestSeed: true as const,
    environment: 'test' as const,
  }),
  simAlerts: Object.freeze({
    thresholdHigh: 200,
    thresholdMedium: 100,
    thresholdLow: 50,
    hardStopOnEmptyStock: true,
  }),
  paymentPublic: Object.freeze({
    topUpRateBdt: 0.4,
    minTopUpSms: 50,
    payverifyConfigured: false,
    payverifyConnected: false,
    lastTestOk: null as boolean | null,
    lastTestedAt: null as string | null,
    lastTestMessageBn: null as string | null,
    paymentMethods: Object.freeze(['bKash', 'Nagad', 'Rocket']),
    isTestSeed: true as const,
    environment: 'test' as const,
  }),
});

/**
 * Returns true if the given hostname or URL points to Cloudflare Workers (`*.workers.dev`).
 * Buyer redirect URLs (successUrl / failUrl / cancelUrl / returnUrl) must NEVER point to a Worker.
 */
export function isWorkersDevHostname(hostnameOrUrl: string | null | undefined): boolean {
  const clean = normalizeHostname(hostnameOrUrl);
  if (!clean) return false;
  return clean === 'workers.dev' || clean.endsWith('.workers.dev');
}

/**
 * Returns true if the given hostname or URL belongs to a PayVerify payment gateway host
 * (`pay-verify.*`, `payverify.*`, or the configured PayVerify baseUrl host).
 * Shop canonical / checkout return URLs must NEVER point back to the payment gateway.
 */
export function isPayVerifyDomainHost(
  hostnameOrUrl: string | null | undefined,
  payVerifyBaseUrl?: string | null
): boolean {
  const clean = normalizeHostname(hostnameOrUrl);
  if (!clean) return false;

  if (/(^|[.-])pay-?verify([.-]|$)/i.test(clean)) {
    return true;
  }

  const configuredPvHost = normalizeHostname(payVerifyBaseUrl);
  if (configuredPvHost && (clean === configuredPvHost || clean.endsWith(`.${configuredPvHost}`))) {
    return true;
  }

  return false;
}

export function isForbiddenCheckoutReturnHost(
  hostnameOrUrl: string | null | undefined,
  payVerifyBaseUrl?: string | null
): boolean {
  return isWorkersDevHostname(hostnameOrUrl) || isPayVerifyDomainHost(hostnameOrUrl, payVerifyBaseUrl);
}

function isKnownTestHostingHost(hostname: string): boolean {
  return (
    hostname === 'sendx-bd-test.web.app' ||
    hostname === 'sendx-bd-test.firebaseapp.com' ||
    hostname.endsWith('-test.web.app') ||
    hostname.endsWith('-test.firebaseapp.com')
  );
}

/**
 * Resolves the effective checkout environment on the server when `APP_ENV`/`SENDX_ENV` is unset
 * (for example, an unconfigured Worker or Node server serving both web.app origins).
 * If an explicit env flag IS set, it is always respected strictly.
 */
export function resolveCheckoutEnvironmentOverride(params: {
  serverEnv: AppEnvironment;
  explicitEnvRaw?: string | null;
  explicitOrigin?: string | null;
  requestOriginHeader?: string | null;
  refererHeader?: string | null;
  extraProdHostnames?: readonly string[] | string | null;
}): AppEnvironment {
  const explicitFlag = (params.explicitEnvRaw ?? '').trim().toLowerCase();
  if (explicitFlag === 'production' || explicitFlag === 'prod') return 'production';
  if (
    explicitFlag === 'test' ||
    explicitFlag === 'staging' ||
    explicitFlag === 'development' ||
    explicitFlag === 'dev'
  ) {
    return 'test';
  }

  if (params.serverEnv === 'production') {
    return 'production';
  }

  const prodHosts = new Set<string>(PRODUCTION_HOSTNAMES);
  if (typeof params.extraProdHostnames === 'string') {
    for (const h of parseExtraProductionHostnames(params.extraProdHostnames)) prodHosts.add(h);
  } else if (Array.isArray(params.extraProdHostnames)) {
    for (const h of params.extraProdHostnames) {
      const clean = normalizeHostname(h);
      if (clean && !clean.includes('*')) prodHosts.add(clean);
    }
  }

  for (const candidate of [params.explicitOrigin, params.requestOriginHeader, params.refererHeader]) {
    const h = normalizeHostname(candidate);
    if (!h) continue;
    if (isKnownTestHostingHost(h)) return 'test';
    if (prodHosts.has(h)) return 'production';
  }

  return params.serverEnv;
}

/**
 * Resolves the safe public frontend origin for PayVerify buyer return URLs
 * (`successUrl`, `failUrl`, `cancelUrl`, `returnUrl`).
 * - Strictly rejects any `*.workers.dev` or PayVerify gateway domain.
 * - Strictly blocks cross-environment origins (never sends a TEST buyer to prod or vice versa).
 * - Only trusts explicit/header origins that match known environment hosts, local/preview hosts,
 *   or an already-trusted canonical/custom domain host (preventing open redirects).
 * - Always fails safe to `https://sendxbd.web.app` (prod) or `https://sendx-bd-test.web.app` (test).
 */
export function resolveFrontendOriginForCheckout(params: {
  env: AppEnvironment;
  explicitOrigin?: string | null;
  requestOriginHeader?: string | null;
  refererHeader?: string | null;
  canonicalUrl?: string | null;
  appUrl?: string | null;
  payVerifyBaseUrl?: string | null;
  requestHost?: string | null;
  requestProto?: string | null;
  extraProdHostnames?: readonly string[] | string | null;
}): string {
  const { env, extraProdHostnames, payVerifyBaseUrl } = params;
  const fallbackDefault =
    env === 'production' ? DEFAULT_PRODUCTION_FRONTEND_URL : DEFAULT_TEST_FRONTEND_URL;

  const prodHosts = new Set<string>(PRODUCTION_HOSTNAMES);
  if (typeof extraProdHostnames === 'string') {
    for (const h of parseExtraProductionHostnames(extraProdHostnames)) prodHosts.add(h);
  } else if (Array.isArray(extraProdHostnames)) {
    for (const h of extraProdHostnames) {
      const clean = normalizeHostname(h);
      if (clean && !clean.includes('*')) prodHosts.add(clean);
    }
  }

  // Gather server-trusted custom domain hosts (canonicalUrl / appUrl) if non-worker, non-PayVerify & env-compatible
  const trustedCustomHosts = new Set<string>();
  for (const trustedRaw of [params.canonicalUrl, params.appUrl]) {
    if (!trustedRaw || typeof trustedRaw !== 'string') continue;
    const trimmed = trustedRaw.trim();
    if (!trimmed || trimmed === 'MY_APP_URL') continue;
    try {
      const u = new URL(trimmed);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
      const h = normalizeHostname(u.hostname);
      if (!h || isForbiddenCheckoutReturnHost(h, payVerifyBaseUrl)) continue;
      if (env === 'production' && isKnownTestHostingHost(h)) continue;
      if (env === 'test' && prodHosts.has(h)) continue;
      trustedCustomHosts.add(h);
    } catch {
      // ignore invalid URL
    }
  }

  const normalizeOriginCandidate = (
    raw: string | null | undefined,
    requireAllowlistedHost: boolean
  ): string | null => {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === 'MY_APP_URL') return null;
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = normalizeHostname(parsed.hostname);
    if (!host || isForbiddenCheckoutReturnHost(host, payVerifyBaseUrl)) return null;

    if (env === 'production') {
      if (isKnownTestHostingHost(host)) return null;
      if (requireAllowlistedHost) {
        const allowed =
          prodHosts.has(host) ||
          trustedCustomHosts.has(host) ||
          isLocalOrPreviewHostname(host);
        if (!allowed) return null;
      }
      return parsed.origin;
    }

    // Test / preview / local
    if (prodHosts.has(host)) return null;
    if (requireAllowlistedHost) {
      const allowed =
        isKnownTestHostingHost(host) ||
        trustedCustomHosts.has(host) ||
        isLocalOrPreviewHostname(host);
      if (!allowed) return null;
    }
    return parsed.origin;
  };

  const requestHostOrigin = (() => {
    const rawHost = (params.requestHost ?? '').trim();
    if (!rawHost) return null;
    const rawProto = (params.requestProto ?? '').split(',')[0].trim().toLowerCase();
    const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : 'https';
    return `${proto}://${rawHost}`;
  })();

  const candidates: Array<{ raw: string | null | undefined; requireAllowlisted: boolean }> = [
    { raw: params.explicitOrigin, requireAllowlisted: true },
    { raw: params.requestOriginHeader, requireAllowlisted: true },
    { raw: params.refererHeader, requireAllowlisted: true },
    { raw: params.canonicalUrl, requireAllowlisted: false },
    { raw: params.appUrl, requireAllowlisted: false },
    { raw: requestHostOrigin, requireAllowlisted: true },
  ];

  for (const item of candidates) {
    const resolved = normalizeOriginCandidate(item.raw, item.requireAllowlisted);
    if (resolved) return resolved;
  }

  return fallbackDefault;
}

/**
 * Builds frontend-hosted PayVerify checkout return URLs (`/checkout/return?ref=...`).
 * Guarantees distinct `successUrl`, `failUrl`, `cancelUrl`, and `returnUrl` pointing to
 * the shop frontend (and tenant path `/t/:slug/checkout/return` when scoped), never `workers.dev`
 * and never a PayVerify gateway domain.
 */
export function buildCheckoutReturnUrls(params: {
  frontendOrigin: string;
  reference: string;
  tenantSlug?: string | null;
  fallbackOrigin?: string;
}): {
  returnUrl: string;
  successUrl: string;
  failUrl: string;
  cancelUrl: string;
} {
  const safeFallback =
    params.fallbackOrigin && !isForbiddenCheckoutReturnHost(params.fallbackOrigin)
      ? params.fallbackOrigin.trim().replace(/\/+$/, '')
      : DEFAULT_PRODUCTION_FRONTEND_URL;
  const rawOrigin = params.frontendOrigin.trim().replace(/\/+$/, '');
  const cleanOrigin =
    rawOrigin && !isForbiddenCheckoutReturnHost(rawOrigin) ? rawOrigin : safeFallback;
  const slug = (params.tenantSlug ?? '').trim().toLowerCase();
  const basePath = slug
    ? `/t/${encodeURIComponent(slug)}/checkout/return`
    : '/checkout/return';
  const encRef = encodeURIComponent(params.reference.trim());
  const base = `${cleanOrigin}${basePath}?ref=${encRef}`;
  return {
    returnUrl: `${base}&payment=return`,
    successUrl: `${base}&payment=success`,
    failUrl: `${base}&payment=fail`,
    cancelUrl: `${base}&payment=cancelled`,
  };
}

