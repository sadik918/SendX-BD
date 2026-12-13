import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ApiUnavailableError,
  apiUrl,
  FRIENDLY_API_UNAVAILABLE_BN,
  FRIENDLY_API_UNAVAILABLE_EN,
  getFriendlyApiErrorMessage,
  isHtmlPayload,
  isLikelyRawParseOrNetworkError,
  isStaticHostingWithoutApiBase,
  normalizeApiBaseUrl,
  readApiJson,
} from '../config/apiConfig';
import {
  evaluatePasswordStrength,
  isValidEmailAddress,
  validateMerchantAuthForm,
  validateOptionalBdPhone,
} from './authFormRules';
import { isValidPublicContactValue, resolvePortalFromLocation } from './portalRules';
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
