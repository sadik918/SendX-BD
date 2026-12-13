import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildApiCodeSnippet,
  buildPlatformIntegrationGuides,
  buildWebhookVerifySnippet,
  classifyApiKeyPrefix,
  classifySandboxTestNumber,
  classifyWebhookFailure,
  evaluateMerchantGoingLiveChecklist,
  maskPhonePreview,
  maskWebhookSignaturePreview,
  resolveEffectiveSandboxStatus,
  SANDBOX_FIXED_BALANCE,
  SANDBOX_TEST_NUMBERS,
  sanitizeDeveloperDocsCms,
  sanitizeWebhookBodyPreview,
  SENDX_API_ENDPOINTS,
} from './prompt12Rules';
import { resolvePortalFromLocation } from './portalRules';
import { DEFAULT_RATE_LIMITS, sanitizeSecuritySettings } from './prompt11Rules';

test('Sandbox key prefix sxb_test_ never collides with live prefix sxb_', () => {
  assert.equal(classifyApiKeyPrefix('sxb_test_abcdef1234567890'), 'sandbox');
  assert.equal(classifyApiKeyPrefix('sxb_live1234567890abcdef'), 'live');
  assert.equal(classifyApiKeyPrefix('short'), 'invalid');
  assert.equal(classifyApiKeyPrefix('other_prefix_1234567890'), 'invalid');
});

test('Sandbox test numbers trigger documented deterministic behaviors', () => {
  assert.equal(SANDBOX_TEST_NUMBERS.length, 3);
  assert.equal(classifySandboxTestNumber('01700000001'), 'always_delivered');
  assert.equal(classifySandboxTestNumber('01700000002'), 'always_failed');
  assert.equal(classifySandboxTestNumber('01700000003'), 'invalid_number');
  assert.equal(classifySandboxTestNumber('01812345678'), 'normal_simulated');
  assert.equal(SANDBOX_FIXED_BALANCE, 10000);
});

test('Sandbox status progresses pending -> sent -> delivered/failed over time', () => {
  const created = 1_700_000_000_000;
  assert.equal(
    resolveEffectiveSandboxStatus({
      storedStatus: 'pending',
      testScenario: 'always_delivered',
      createdAtMs: created,
      nowMs: created + 300,
    }).status,
    'pending'
  );
  assert.equal(
    resolveEffectiveSandboxStatus({
      storedStatus: 'pending',
      testScenario: 'always_delivered',
      createdAtMs: created,
      nowMs: created + 1200,
    }).status,
    'sent'
  );
  const delivered = resolveEffectiveSandboxStatus({
    storedStatus: 'pending',
    testScenario: 'always_delivered',
    createdAtMs: created,
    nowMs: created + 2500,
  });
  assert.equal(delivered.status, 'delivered');
  assert.equal(delivered.failureReason, null);

  const failed = resolveEffectiveSandboxStatus({
    storedStatus: 'pending',
    testScenario: 'always_failed',
    createdAtMs: created,
    nowMs: created + 2500,
  });
  assert.equal(failed.status, 'failed');
  assert.ok(failed.failureReason && failed.failureReason.includes('01700000002'));
});

test('Webhook failure classifier identifies timeout, 4xx, 5xx, and TLS/network causes', () => {
  assert.equal(classifyWebhookFailure({ ok: true, httpStatus: 200 }).category, null);
  assert.equal(
    classifyWebhookFailure({ ok: false, httpStatus: null, errorMessage: 'The operation was aborted due to timeout' }).category,
    'timeout'
  );
  assert.equal(classifyWebhookFailure({ ok: false, httpStatus: 404 }).category, 'http_4xx');
  assert.equal(classifyWebhookFailure({ ok: false, httpStatus: 502 }).category, 'http_5xx');
  assert.equal(
    classifyWebhookFailure({ ok: false, httpStatus: null, errorMessage: 'CERT_HAS_EXPIRED' }).category,
    'tls_or_network'
  );
});

test('Preview maskers never expose full BD phone numbers or full signatures', () => {
  assert.equal(maskPhonePreview('01712345678'), '01712****78');
  assert.equal(maskPhonePreview('+8801812345678'), '01812****78');
  const maskedBody = sanitizeWebhookBodyPreview('{"to":"01712345678","status":"delivered"}');
  assert.ok(!maskedBody.includes('01712345678'));
  assert.ok(maskedBody.includes('01712****78'));
  const sigPreview = maskWebhookSignaturePreview('sha256=abcdef1234567890abcdef1234567890');
  assert.ok(!sigPreview.includes('1234567890abcdef'));
});

test('Code generators produce all 5 languages using placeholder keys ONLY and real endpoints', () => {
  assert.equal(SENDX_API_ENDPOINTS.length, 4);
  for (const ep of SENDX_API_ENDPOINTS) {
    for (const lang of ['curl', 'php', 'js', 'python', 'node'] as const) {
      const code = buildApiCodeSnippet({
        endpointId: ep.id,
        lang,
        baseUrl: 'https://sms.example.com',
        mode: 'sandbox',
        to: '01700000001',
        message: 'Test code 123',
      });
      assert.ok(code.includes('YOUR_SANDBOX_API_KEY'), `Missing placeholder for ${ep.id}/${lang}`);
      assert.ok(!code.includes('sxb_test_'), `Real key prefix must NOT appear in generated ${lang}`);
      const expectedRoutePart = ep.path.replace(':id', '');
      assert.ok(code.includes(`https://sms.example.com${expectedRoutePart}`));
    }
  }
  assert.ok(buildWebhookVerifySnippet('node').includes('timingSafeEqual'));
  assert.ok(buildWebhookVerifySnippet('php').includes('hash_equals'));
  assert.ok(buildWebhookVerifySnippet('python').includes('compare_digest'));
});

test('Platform guides stay honest on WordPress snippets, OTP responsibility, and SIM identity', () => {
  const guides = buildPlatformIntegrationGuides('https://sms.example.com');
  const wp = guides.find((g) => g.id === 'wordpress');
  assert.ok(wp);
  assert.ok(wp.honestNoteEn.toLowerCase().includes('no') || wp.honestNoteEn.toLowerCase().includes('not'));
  assert.ok(wp.code.includes('/api/v1/sms/send'));

  const otp = guides.find((g) => g.id === 'otp_recipe');
  assert.ok(otp);
  assert.ok(otp.honestNoteEn.includes('NEVER generates or stores OTP'));
  assert.ok(otp.honestNoteBn.includes('তৈরি বা সংরক্ষণ করে না'));
});

test('Going-live checklist ticks purely from real state signals', () => {
  const empty = evaluateMerchantGoingLiveChecklist({
    sandboxMessageCount: 0,
    hasSuccessfulWebhook: false,
    liveSmsBalance: 0,
    totalCreditsGiven: 0,
    totalLiveMessages: 0,
    isSingleUserMode: false,
  });
  assert.equal(empty.completedCount, 0);
  assert.equal(empty.allComplete, false);

  const partial = evaluateMerchantGoingLiveChecklist({
    sandboxMessageCount: 2,
    hasSuccessfulWebhook: true,
    liveSmsBalance: 0,
    totalCreditsGiven: 0,
    totalLiveMessages: 0,
    isSingleUserMode: false,
  });
  assert.equal(partial.completedCount, 2);
  assert.equal(partial.allComplete, false);

  const done = evaluateMerchantGoingLiveChecklist({
    sandboxMessageCount: 1,
    hasSuccessfulWebhook: true,
    liveSmsBalance: 100,
    totalCreditsGiven: 100,
    totalLiveMessages: 1,
    isSingleUserMode: false,
  });
  assert.equal(done.completedCount, 4);
  assert.equal(done.allComplete, true);
});

test('Portal routing supports /docs, /login/playground, /login/sandbox, /login/webhooks strictly isolated from /admin', () => {
  assert.equal(resolvePortalFromLocation('/docs').portal, 'docs');
  const pg = resolvePortalFromLocation('/login/playground');
  assert.equal(pg.portal, 'merchant');
  assert.equal(pg.merchantTab, 'playground');

  const sb = resolvePortalFromLocation('/login/sandbox');
  assert.equal(sb.portal, 'merchant');
  assert.equal(sb.merchantTab, 'sandbox');

  const wh = resolvePortalFromLocation('/login/webhooks');
  assert.equal(wh.portal, 'merchant');
  assert.equal(wh.merchantTab, 'webhooks');
});

test('Security settings sanitize sandbox rate limit alongside live limit', () => {
  assert.equal(DEFAULT_RATE_LIMITS.sandboxApiPerMinPerKey, 20);
  const s = sanitizeSecuritySettings({
    rateLimits: {
      ...DEFAULT_RATE_LIMITS,
      sandboxApiPerMinPerKey: 9999,
    },
  });
  assert.equal(s.rateLimits.sandboxApiPerMinPerKey, 200);
});

test('Developer docs CMS sanitizer preserves custom intro/FAQ without resetting', () => {
  const cleaned = sanitizeDeveloperDocsCms({
    introBn: 'কাস্টম স্বাগতম বার্তা',
    faqs: [
      {
        id: 'f1',
        questionBn: 'প্রশ্ন ১',
        questionEn: 'Q1',
        answerBn: 'উত্তর ১',
        answerEn: 'A1',
      },
    ],
  });
  assert.equal(cleaned.introBn, 'কাস্টম স্বাগতম বার্তা');
  assert.equal(cleaned.faqs.length, 1);
});
