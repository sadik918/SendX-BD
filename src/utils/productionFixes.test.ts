import assert from 'node:assert/strict';
import test from 'node:test';
import QRCode from 'qrcode';
import {
  API_BASE_URLS,
  ApiUnavailableError,
  apiFetchWithOptions,
  apiUrl,
  FRIENDLY_API_UNAVAILABLE_BN,
  FRIENDLY_API_UNAVAILABLE_EN,
  getFriendlyApiErrorMessage,
  getPublicApiBaseUrl,
  isHtmlPayload,
  isLikelyRawParseOrNetworkError,
  isStaticHostingWithoutApiBase,
  normalizeApiBaseUrl,
  readApiJson,
} from '../config/apiConfig';
import {
  AUTH_FLOW_TIMEOUT_MS,
  AuthTimeoutError,
  buildFallbackMerchantProfile,
  evaluateAccountLinkState,
  evaluatePasswordStrength,
  isValidEmailAddress,
  normalizeUserProfileData,
  validateAdminAuthForm,
  validateLinkPasswordForm,
  validateMerchantAuthForm,
  validateOptionalBdPhone,
  verifyMerchantSessionWithResilience,
  withAuthTimeout,
} from './authFormRules';
import {
  evaluateServerAdminEligibility,
  isPlatformMainHostname,
  isValidPublicContactValue,
  resolvePortalFromLocation,
  shouldBlockOnTenantContext,
} from './portalRules';
import { evaluateLoginLockout, normalizePublicStatusPayload } from './prompt11Rules';
import { DOCS_API_VERSION, DOCS_LAST_UPDATED_ISO, SENDX_API_ENDPOINTS } from './prompt12Rules';

test('apiConfig normalizes API base URLs and builds safe relative/absolute API paths', () => {
  assert.equal(normalizeApiBaseUrl('https://api.sendxbd.com///'), 'https://api.sendxbd.com');
  assert.equal(normalizeApiBaseUrl('  '), '');
  assert.equal(normalizeApiBaseUrl('javascript:alert(1)'), '');
  assert.equal(apiUrl('/api/v1/health', 'https://api.sendxbd.com/'), 'https://api.sendxbd.com/api/v1/health');
  assert.equal(apiUrl('api/v1/health', ''), '/api/v1/health');
  assert.equal(isStaticHostingWithoutApiBase('sendxbd.web.app', ''), true);
  assert.equal(isStaticHostingWithoutApiBase('sendxbd.web.app', 'https://api.sendxbd.com'), false);
});

test('apiConfig rejects HTML SPA fallback responses with friendly bilingual errors instead of raw JSON syntax errors', async () => {
  assert.equal(isHtmlPayload('<!doctype html><html></html>', 'text/html; charset=utf-8'), true);
  assert.equal(isHtmlPayload('{"ok":true}', 'application/json'), false);
  assert.equal(
    isLikelyRawParseOrNetworkError(`Unexpected token '<', "<!doctype "... is not valid JSON`),
    true
  );

  const htmlRes = new Response('<!doctype html><html><body>SPA</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  });

  await assert.rejects(
    () => readApiJson(htmlRes, 'bn'),
    (err: unknown) => {
      assert.ok(err instanceof ApiUnavailableError);
      assert.equal(err.message, FRIENDLY_API_UNAVAILABLE_BN);
      return true;
    }
  );

  const badJsonRes = new Response('not json at all', {
    status: 502,
    headers: { 'content-type': 'application/json' },
  });

  await assert.rejects(
    () => readApiJson(badJsonRes, 'en'),
    (err: unknown) => {
      assert.ok(err instanceof ApiUnavailableError);
      assert.equal(err.message, FRIENDLY_API_UNAVAILABLE_EN);
      return true;
    }
  );

  const okRes = new Response(JSON.stringify({ ok: true, time: '2026-12-13T00:00:00.000Z' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
  const parsed = await readApiJson<{ ok: boolean; time: string }>(okRes);
  assert.equal(parsed.ok, true);
  assert.equal(getFriendlyApiErrorMessage('bn'), FRIENDLY_API_UNAVAILABLE_BN);
  assert.equal(getFriendlyApiErrorMessage('en'), FRIENDLY_API_UNAVAILABLE_EN);
});

test('portalRules resolves unknown paths to not_found while keeping valid public and portal paths working', () => {
  assert.equal(resolvePortalFromLocation('/').portal, 'public');
  assert.equal(resolvePortalFromLocation('/terms').portal, 'public');
  assert.equal(resolvePortalFromLocation('/privacy').portal, 'public');
  assert.equal(resolvePortalFromLocation('/refund').portal, 'public');
  assert.equal(resolvePortalFromLocation('/login').portal, 'merchant');
  assert.equal(resolvePortalFromLocation('/login/playground', '?endpoint=bulk').merchantTab, 'playground');
  assert.equal(resolvePortalFromLocation('/admin').portal, 'admin');
  assert.equal(resolvePortalFromLocation('/docs').portal, 'docs');
  assert.equal(resolvePortalFromLocation('/status').portal, 'status');
  assert.equal(resolvePortalFromLocation('/some-unknown-route').portal, 'not_found');
  assert.equal(resolvePortalFromLocation('/t/alpha/unknown-page').portal, 'not_found');
});

test('isValidPublicContactValue hides empty and placeholder contact lines', () => {
  assert.equal(isValidPublicContactValue(''), false);
  assert.equal(isValidPublicContactValue('—'), false);
  assert.equal(isValidPublicContactValue('+880 1XXX-XXXXXX'), false);
  assert.equal(isValidPublicContactValue('support@example.com'), false);
  assert.equal(isValidPublicContactValue('+880 1712-345678'), true);
  assert.equal(isValidPublicContactValue('support@sendxbd.com'), true);
  assert.equal(isValidPublicContactValue('Dhaka, Bangladesh'), true);
});

test('authFormRules validates email, optional BD phone, password strength, and terms acceptance', () => {
  assert.equal(isValidEmailAddress('merchant@sendxbd.com'), true);
  assert.equal(isValidEmailAddress('bad-email'), false);

  assert.deepEqual(validateOptionalBdPhone(''), { valid: true, normalized: null });
  assert.deepEqual(validateOptionalBdPhone('+8801712345678'), {
    valid: true,
    normalized: '01712345678',
  });
  assert.equal(validateOptionalBdPhone('12345').valid, false);

  assert.equal(evaluatePasswordStrength('12345').level, 'weak');
  assert.equal(evaluatePasswordStrength('abcdef12').level, 'medium');
  assert.equal(evaluatePasswordStrength('SendX!2026Strong').level, 'strong');

  const invalidReg = validateMerchantAuthForm({
    mode: 'register',
    name: '',
    email: 'invalid',
    password: '123',
    phone: '999',
    acceptedTerms: false,
    language: 'en',
  });
  assert.equal(invalidReg.valid, false);
  assert.ok(invalidReg.errors.name);
  assert.ok(invalidReg.errors.email);
  assert.ok(invalidReg.errors.password);
  assert.ok(invalidReg.errors.phone);
  assert.ok(invalidReg.errors.terms);

  const validReg = validateMerchantAuthForm({
    mode: 'register',
    name: 'Rafi Ahmed',
    email: 'rafi@sendxbd.com',
    password: 'Password123!',
    phone: '01712345678',
    acceptedTerms: true,
    language: 'bn',
  });
  assert.equal(validReg.valid, true);
  assert.deepEqual(validReg.errors, {});
});

test('developer docs catalog exposes API version, last updated ISO date, and all 4 v1 endpoints', () => {
  assert.equal(DOCS_API_VERSION, 'v1');
  assert.match(DOCS_LAST_UPDATED_ISO, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(
    SENDX_API_ENDPOINTS.map((e) => `${e.method} ${e.path}`),
    [
      'POST /api/v1/sms/send',
      'POST /api/v1/sms/bulk',
      'GET /api/v1/sms/status/:id',
      'GET /api/v1/balance',
    ]
  );
});

test('validateAdminAuthForm enforces identical validation rules as merchant auth in Bangla and English', () => {
  const invalidBn = validateAdminAuthForm({
    mode: 'login',
    email: 'not-an-email',
    password: '123',
    language: 'bn',
  });
  assert.equal(invalidBn.valid, false);
  assert.equal(invalidBn.errors.email, 'সঠিক ইমেইল ঠিকানা লিখুন।');
  assert.equal(invalidBn.errors.password, 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।');

  const invalidEn = validateAdminAuthForm({
    mode: 'login',
    email: '',
    password: '',
    language: 'en',
  });
  assert.equal(invalidEn.valid, false);
  assert.equal(invalidEn.errors.email, 'Please enter your email address.');
  assert.equal(invalidEn.errors.password, 'Please enter your password.');

  const validReset = validateAdminAuthForm({
    mode: 'reset',
    email: 'owner@sendxbd.com',
    password: '',
    language: 'bn',
  });
  assert.equal(validReset.valid, true);
  assert.deepEqual(validReset.errors, {});

  const validLogin = validateAdminAuthForm({
    mode: 'login',
    email: 'owner@sendxbd.com',
    password: 'StrongPassword1!',
    language: 'en',
  });
  assert.equal(validLogin.valid, true);
  assert.deepEqual(validLogin.errors, {});
});

test('server-side admin eligibility rejects merchant credentials with clear Bangla and English messages', () => {
  const merchantRes = evaluateServerAdminEligibility({
    email: 'merchant@shop.com',
    storedRole: 'customer',
    superAdminEmails: ['admin@sendxbd.com'],
  });
  assert.equal(merchantRes.allowed, false);
  assert.equal(merchantRes.errorCode, 'NOT_SUPER_ADMIN');
  assert.equal(merchantRes.messageBn, 'এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই');
  assert.equal(merchantRes.messageEn, 'This account does not have admin permission.');

  const adminRes = evaluateServerAdminEligibility({
    email: 'admin@sendxbd.com',
    storedRole: 'super_admin',
    superAdminEmails: ['admin@sendxbd.com'],
  });
  assert.equal(adminRes.allowed, true);
  assert.equal(adminRes.messageBn, null);
  assert.equal(adminRes.messageEn, null);
});

test('Prompt 11 admin login lockout returns calm bilingual Bangla/English cooldown messages', () => {
  const now = 1_750_000_000_000;
  const locked = evaluateLoginLockout({
    emailGuard: {
      failedCount: 5,
      lockedUntilMs: now + 10 * 60_000,
      lastFailedAtMs: now - 1000,
    },
    ipGuard: null,
    nowMs: now,
  });
  assert.equal(locked.allowed, false);
  assert.equal(locked.retryAfterSec, 600);
  assert.ok(locked.messageBn && locked.messageBn.includes('১০') === false && locked.messageBn.includes('10 মিনিট'));
  assert.ok(locked.messageEn && locked.messageEn.includes('10 minute(s)'));
});

test('API_BASE_URLS defaults to Cloudflare Worker and exposes single-source Base URL for docs', () => {
  assert.equal(API_BASE_URLS[0], 'https://sendxbd.sadikulislam45974.workers.dev');
  assert.equal(getPublicApiBaseUrl(), API_BASE_URLS[0]);
  assert.equal(
    apiUrl('/api/v1/health'),
    'https://sendxbd.sadikulislam45974.workers.dev/api/v1/health'
  );
});

test('apiFetchWithOptions fails over to backup URL on network failure, HTML fallback, or timeout', async () => {
  const attempted: string[] = [];

  // 1. Primary returns SPA HTML, backup returns valid JSON
  const htmlThenJsonFetch: typeof fetch = async (input) => {
    const url = String(input);
    attempted.push(url);
    if (url.startsWith('https://primary.example')) {
      return new Response('<!doctype html><html><body>SPA</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }
    return new Response(JSON.stringify({ ok: true, source: 'backup' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const res = await apiFetchWithOptions(
    '/api/v1/health',
    { method: 'GET' },
    {
      bases: ['https://primary.example', 'https://backup.example'],
      fetchImpl: htmlThenJsonFetch,
    }
  );
  const body = (await res.json()) as { ok: boolean; source: string };
  assert.equal(body.ok, true);
  assert.equal(body.source, 'backup');
  assert.deepEqual(attempted, [
    'https://primary.example/api/v1/health',
    'https://backup.example/api/v1/health',
  ]);

  // 2. Primary network error -> fails over to backup
  const netErrThenJson: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith('https://primary.example')) {
      throw new TypeError('Failed to fetch');
    }
    return new Response(JSON.stringify({ ok: true, recovered: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const res2 = await apiFetchWithOptions(
    '/api/public/plans',
    { method: 'GET' },
    {
      bases: ['https://primary.example', 'https://backup.example'],
      fetchImpl: netErrThenJson,
    }
  );
  const body2 = (await res2.json()) as { ok: boolean; recovered: boolean };
  assert.equal(body2.recovered, true);

  // 3. All bases fail -> friendly Bangla ApiUnavailableError (never raw JSON syntax error)
  const alwaysHtml: typeof fetch = async () =>
    new Response('<html>502 Bad Gateway</html>', {
      status: 502,
      headers: { 'content-type': 'text/html' },
    });

  await assert.rejects(
    () =>
      apiFetchWithOptions(
        '/api/v1/health',
        { method: 'GET' },
        {
          bases: ['https://primary.example', 'https://backup.example'],
          language: 'bn',
          fetchImpl: alwaysHtml,
        }
      ),
    (err: unknown) => {
      assert.ok(err instanceof ApiUnavailableError);
      assert.equal(err.message, FRIENDLY_API_UNAVAILABLE_BN);
      return true;
    }
  );

  // 4. Legitimate 401 JSON auth error on primary does NOT fail over to backup
  const authAttempts: string[] = [];
  const auth401Fetch: typeof fetch = async (input) => {
    authAttempts.push(String(input));
    return new Response(
      JSON.stringify({ ok: false, errorCode: 'UNAUTHORIZED', message: 'সেশন যাচাই করা যায়নি।' }),
      { status: 401, headers: { 'content-type': 'application/json' } }
    );
  };
  const res401 = await apiFetchWithOptions(
    '/api/auth/portal-session',
    { method: 'POST' },
    {
      bases: ['https://primary.example', 'https://backup.example'],
      fetchImpl: auth401Fetch,
    }
  );
  assert.equal(res401.status, 401);
  assert.deepEqual(authAttempts, ['https://primary.example/api/auth/portal-session']);
});

test('normalizePublicStatusPayload handles Cloudflare Worker /api/public/status payload cleanly', () => {
  const workerPayload = {
    ok: true,
    updatedAt: '2026-12-13T14:25:34.670Z',
    components: {
      api: 'operational',
      gatewayPhones: 'unknown',
      gatewayPhonesOnline: null,
      queuePending: null,
      database: 'unknown',
      payments: 'unknown',
    },
  };

  const normalized = normalizePublicStatusPayload(workerPayload);
  assert.equal(normalized.ok, true);
  assert.equal(normalized.statusPagePublished, true);
  assert.equal(normalized.websiteApiStatus, 'operational');
  assert.equal(normalized.gatewayCountKnown, false);
  assert.equal(normalized.queueBandKnown, false);
  assert.equal(normalized.checkedAtIso, '2026-12-13T14:25:34.670Z');
  assert.equal(normalized.maintenance.enabled, false);
});

test('browser pairing QR generation produces a valid PNG data URL from Worker qrPayload', async () => {
  const qrPayload = JSON.stringify({
    serverUrl: 'https://sendxbd.sadikulislam45974.workers.dev',
    code: '482910',
  });
  const dataUrl = await QRCode.toDataURL(qrPayload, {
    width: 240,
    margin: 2,
    color: { dark: '#122622', light: '#FFFFFF' },
  });
  assert.ok(dataUrl.startsWith('data:image/png;base64,'));
  assert.ok(dataUrl.length > 200);
});

test('evaluateAccountLinkState and validateLinkPasswordForm enforce same-account Email+Google linking rules', () => {
  assert.deepEqual(evaluateAccountLinkState(['google.com']), {
    hasPassword: false,
    hasGoogle: true,
    bothLinked: false,
  });
  assert.deepEqual(evaluateAccountLinkState(['password']), {
    hasPassword: true,
    hasGoogle: false,
    bothLinked: false,
  });
  assert.deepEqual(evaluateAccountLinkState(['google.com', 'password']), {
    hasPassword: true,
    hasGoogle: true,
    bothLinked: true,
  });

  assert.equal(
    validateLinkPasswordForm({ newPassword: '123', confirmPassword: '123', language: 'bn' }).valid,
    false
  );
  assert.equal(
    validateLinkPasswordForm({
      newPassword: 'Password1!',
      confirmPassword: 'Password2!',
      language: 'en',
    }).error,
    'Passwords do not match.'
  );
  assert.equal(
    validateLinkPasswordForm({
      newPassword: 'Password1!',
      confirmPassword: 'Password1!',
      language: 'bn',
    }).valid,
    true
  );
});

test('withAuthTimeout enforces 15s cap and surfaces localized Bangla/English timeout messages', async () => {
  assert.equal(AUTH_FLOW_TIMEOUT_MS, 15_000);
  const okVal = await withAuthTimeout(Promise.resolve('done'), 1_000, 'bn');
  assert.equal(okVal, 'done');

  await assert.rejects(
    () => withAuthTimeout(new Promise(() => {}), 500, 'bn'),
    (err: unknown) =>
      err instanceof AuthTimeoutError &&
      err.code === 'AUTH_TIMEOUT' &&
      err.getLocalizedMessage('bn').includes('১৫ সেকেন্ড') &&
      err.getLocalizedMessage('en').includes('15 seconds')
  );
});

test('shouldBlockOnTenantContext never blocks main platform hostnames without a tenant slug', () => {
  assert.equal(isPlatformMainHostname('sendxbd.web.app'), true);
  assert.equal(isPlatformMainHostname('sendxbd.firebaseapp.com'), true);
  assert.equal(isPlatformMainHostname('localhost:3000'), true);
  assert.equal(isPlatformMainHostname('sms.myshop.com'), false);

  assert.equal(shouldBlockOnTenantContext('sendxbd.web.app', null), false);
  assert.equal(shouldBlockOnTenantContext('localhost', null), false);
  assert.equal(shouldBlockOnTenantContext('sendxbd.web.app', 'acme'), true);
  assert.equal(shouldBlockOnTenantContext('sms.myshop.com', null), true);
});

test('normalizeUserProfileData and buildFallbackMerchantProfile safely hydrate legacy or missing profiles', () => {
  const normalized = normalizeUserProfileData(
    'uid_123',
    { name: 'Rafi', smsBalance: 'invalid' as unknown as number },
    { email: 'Rafi@Shop.com', displayName: 'Rafi Display' }
  );
  assert.equal(normalized.uid, 'uid_123');
  assert.equal(normalized.email, 'rafi@shop.com');
  assert.equal(normalized.name, 'Rafi');
  assert.equal(normalized.role, 'customer');
  assert.equal(normalized.isActive, true);
  assert.equal(normalized.smsBalance, 0);
  assert.equal(normalized.totalCreditsGiven, 0);

  const fallback = buildFallbackMerchantProfile({
    uid: 'uid_456',
    email: 'test@gmail.com',
    displayName: null,
  });
  assert.equal(fallback.uid, 'uid_456');
  assert.equal(fallback.name, 'test');
  assert.equal(fallback.role, 'customer');
  assert.equal(fallback.isActive, true);
});

test('verifyMerchantSessionWithResilience handles bootstrap errors, stale session IDs, reload, and rejections cleanly', async () => {
  // 1. Bootstrap fails with permission-denied, Worker returns merchantAllowed: true -> enters dashboard
  let bootstrapWarned = false;
  const resAfterBootstrapFail = await verifyMerchantSessionWithResilience({
    bootstrapProfile: async () => {
      const err = new Error('Missing or insufficient permissions.') as Error & { code?: string };
      err.code = 'permission-denied';
      throw err;
    },
    fetchPortalSession: async () => ({
      merchantAllowed: true,
      sessionRevoked: false,
      sessionIdleExpired: false,
    }),
    getStoredSessionId: () => '',
    clearStoredSessionId: () => {},
    hasFreshAuthIntent: true,
    onBootstrapWarning: () => {
      bootstrapWarned = true;
    },
  });
  assert.equal(bootstrapWarned, true);
  assert.equal(resAfterBootstrapFail.status, 'verified');
  assert.equal(resAfterBootstrapFail.profile, null);

  // 2. Stale sendx_session_id causes first portal-session to return sessionRevoked -> clears & retries once -> verified
  let storedSid = 'old_revoked_sid_12345';
  let portalCalls = 0;
  const resStaleSessionRecovered = await verifyMerchantSessionWithResilience({
    bootstrapProfile: async () => ({ uid: 'u1', email: 'test@gmail.com' }),
    fetchPortalSession: async () => {
      portalCalls += 1;
      if (portalCalls === 1 && storedSid) {
        return { merchantAllowed: true, sessionRevoked: true, sessionIdleExpired: false };
      }
      return { merchantAllowed: true, sessionRevoked: false, sessionIdleExpired: false };
    },
    getStoredSessionId: () => storedSid,
    clearStoredSessionId: () => {
      storedSid = '';
    },
    hasFreshAuthIntent: true,
  });
  assert.equal(portalCalls, 2);
  assert.equal(storedSid, '');
  assert.equal(resStaleSessionRecovered.status, 'verified');

  // 3. Reload on dashboard (hasFreshAuthIntent: false) with valid session -> verified with profile
  const resReload = await verifyMerchantSessionWithResilience({
    bootstrapProfile: async () => ({ uid: 'u1', email: 'test@gmail.com' }),
    fetchPortalSession: async () => ({
      merchantAllowed: true,
      sessionRevoked: false,
      sessionIdleExpired: false,
    }),
    getStoredSessionId: () => 'active_sid_12345',
    clearStoredSessionId: () => {},
    hasFreshAuthIntent: false,
  });
  assert.equal(resReload.status, 'verified');
  assert.deepEqual(resReload.profile, { uid: 'u1', email: 'test@gmail.com' });

  // 4. Disabled merchant account -> rejected with exact Bangla & English reason (never silent)
  const resDenied = await verifyMerchantSessionWithResilience({
    bootstrapProfile: async () => ({ uid: 'u2', email: 'disabled@shop.com' }),
    fetchPortalSession: async () => ({
      merchantAllowed: false,
      sessionRevoked: false,
      sessionIdleExpired: false,
      merchantRejectedReasonBn: 'আপনার অ্যাকাউন্টটি নিষ্ক্রিয় করা হয়েছে।',
      merchantRejectedReasonEn: 'Your account has been disabled.',
    }),
    getStoredSessionId: () => '',
    clearStoredSessionId: () => {},
    hasFreshAuthIntent: true,
  });
  assert.equal(resDenied.status, 'rejected');
  assert.equal(resDenied.rejectionKind, 'merchant_denied');
  assert.equal(resDenied.messageBn, 'আপনার অ্যাকাউন্টটি নিষ্ক্রিয় করা হয়েছে।');
  assert.equal(resDenied.messageEn, 'Your account has been disabled.');
});

test('apiFetchWithOptions never injects X-SendX-Env onto cross-origin Worker requests', async () => {
  let seenHeaders: Headers | null = null;
  const captureFetch: typeof fetch = async (_input, init) => {
    seenHeaders = new Headers(init?.headers);
    return new Response(JSON.stringify({ ok: true, allowed: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const res = await apiFetchWithOptions(
    '/api/auth/login-precheck',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@sendxbd.com' }),
    },
    {
      bases: ['https://sendxbd.sadikulislam45974.workers.dev'],
      fetchImpl: captureFetch,
    }
  );
  const body = (await res.json()) as { ok: boolean; allowed: boolean };
  assert.equal(body.ok, true);
  assert.equal(body.allowed, true);
  assert.ok(seenHeaders !== null);
  assert.equal((seenHeaders as Headers).has('X-SendX-Env'), false);
  assert.equal((seenHeaders as Headers).get('Content-Type'), 'application/json');
});
