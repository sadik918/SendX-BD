import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCheckoutDedupeSignature,
  buildPayVerifySessionEndpoints,
  canReuseFailedCheckoutRecord,
  extractPayVerifyCheckoutUrl,
  getPayVerifyConfigMissingError,
  hasRealPendingCheckoutSession,
  mapPayVerifyHttpFailureToBangla,
  mergeSavedPayVerifyConfig,
} from './checkoutSessionRules';

test('mergeSavedPayVerifyConfig unifies serverSecrets and paymentConfig identically and ignores masked placeholders', () => {
  const resolved = mergeSavedPayVerifyConfig(
    {
      baseUrl: 'https://payverify.example.com',
      storeId: '••••1234',
      storeKey: 'sk_live_secret_key_999',
      webhookSecret: 'whsec_live_123456',
    },
    {
      baseUrl: 'https://ignored.example.com',
      storeId: 'store_sendx_01',
    }
  );

  assert.equal(resolved.baseUrl, 'https://payverify.example.com');
  assert.equal(resolved.storeId, 'store_sendx_01');
  assert.equal(resolved.storeKey, 'sk_live_secret_key_999');
  assert.equal(resolved.webhookSecret, 'whsec_live_123456');
  assert.equal(resolved.isCompleteForCheckout, true);
  assert.equal(resolved.isCompleteForTest, true);
  assert.deepEqual(resolved.missingForCheckoutBn, []);
});

test('getPayVerifyConfigMissingError reports exact missing credential in Bangla', () => {
  const missingStoreId = mergeSavedPayVerifyConfig(
    { baseUrl: 'https://pv.example.com', storeKey: 'sk_test_12345' },
    null
  );
  const errStoreId = getPayVerifyConfigMissingError(missingStoreId);
  assert.equal(errStoreId?.errorCode, 'PAYVERIFY_STORE_ID_MISSING');
  assert.match(errStoreId?.errorBn || '', /Store ID/);

  const missingKey = mergeSavedPayVerifyConfig(
    { baseUrl: 'https://pv.example.com', storeId: 'store_1' },
    null
  );
  const errKey = getPayVerifyConfigMissingError(missingKey);
  assert.equal(errKey?.errorCode, 'PAYVERIFY_STORE_KEY_MISSING');
  assert.match(errKey?.errorBn || '', /Store API Key/);

  const missingUrl = mergeSavedPayVerifyConfig(
    { storeId: 'store_1', storeKey: 'sk_test_12345' },
    null
  );
  const errUrl = getPayVerifyConfigMissingError(missingUrl);
  assert.equal(errUrl?.errorCode, 'PAYVERIFY_BASE_URL_MISSING');
  assert.match(errUrl?.errorBn || '', /Base URL/);

  const missingAll = mergeSavedPayVerifyConfig(null, null);
  const errAll = getPayVerifyConfigMissingError(missingAll);
  assert.equal(errAll?.errorCode, 'PAYVERIFY_NOT_CONFIGURED');
  assert.match(errAll?.errorBn || '', /PayVerify/);
});

test('buildPayVerifySessionEndpoints always prioritizes POST /session/create first', () => {
  const endpoints = buildPayVerifySessionEndpoints('https://payverify.example.com///');
  assert.deepEqual(endpoints, [
    'https://payverify.example.com/session/create',
    'https://payverify.example.com/api/session/create',
    'https://payverify.example.com/api/checkout',
  ]);
  assert.deepEqual(buildPayVerifySessionEndpoints(''), []);
});

test('extractPayVerifyCheckoutUrl extracts absolute and relative URLs and rejects unsafe schemes', () => {
  assert.equal(
    extractPayVerifyCheckoutUrl(
      { checkout_url: 'https://payverify.example.com/pay/sess_abc123' },
      'https://payverify.example.com'
    ),
    'https://payverify.example.com/pay/sess_abc123'
  );

  assert.equal(
    extractPayVerifyCheckoutUrl(
      { data: { session_url: '/pay/sess_nested_456' } },
      'https://payverify.example.com'
    ),
    'https://payverify.example.com/pay/sess_nested_456'
  );

  assert.equal(
    extractPayVerifyCheckoutUrl(
      { checkout_url: 'javascript:alert(1)' },
      'https://payverify.example.com'
    ),
    null
  );

  assert.equal(
    extractPayVerifyCheckoutUrl(
      { ok: true, sessionId: 'sess_no_url' },
      'https://payverify.example.com'
    ),
    null
  );
});

test('mapPayVerifyHttpFailureToBangla maps auth, 404, 400, 5xx, timeout, and network failures honestly', () => {
  const authErr = mapPayVerifyHttpFailureToBangla({ httpStatus: 401 });
  assert.equal(authErr.errorCode, 'PAYVERIFY_AUTH_FAILED');
  assert.equal(authErr.isConfigError, true);
  assert.match(authErr.errorBn, /Store API Key|Store ID/);

  const notFoundErr = mapPayVerifyHttpFailureToBangla({ httpStatus: 404 });
  assert.equal(notFoundErr.errorCode, 'PAYVERIFY_ENDPOINT_NOT_FOUND');
  assert.equal(notFoundErr.isConfigError, true);
  assert.match(notFoundErr.errorBn, /\/session\/create/);

  const badReq = mapPayVerifyHttpFailureToBangla({
    httpStatus: 400,
    upstreamBody: { message: 'Invalid store_id' },
  });
  assert.equal(badReq.errorCode, 'PAYVERIFY_SESSION_REJECTED');
  assert.match(badReq.errorBn, /Invalid store_id/);

  const serverErr = mapPayVerifyHttpFailureToBangla({ httpStatus: 503 });
  assert.equal(serverErr.errorCode, 'PAYVERIFY_UPSTREAM_ERROR');
  assert.match(serverErr.errorBn, /503/);

  const timeoutErr = mapPayVerifyHttpFailureToBangla({ httpStatus: null, isTimeout: true });
  assert.equal(timeoutErr.errorCode, 'PAYVERIFY_TIMEOUT');

  const netErr = mapPayVerifyHttpFailureToBangla({ httpStatus: null, isTimeout: false });
  assert.equal(netErr.errorCode, 'PAYVERIFY_NETWORK_ERROR');
});

test('hasRealPendingCheckoutSession returns false for failed or missing checkoutUrl (no fake pending timer)', () => {
  const now = 1_750_000_000_000;

  // Fake local pending order with null checkoutUrl MUST NOT show as pending
  assert.equal(
    hasRealPendingCheckoutSession(
      { status: 'payment_pending', checkoutUrl: null, expiresAtMs: now + 30 * 60_000 },
      now
    ),
    false
  );

  // Failed status MUST NOT show as pending
  assert.equal(
    hasRealPendingCheckoutSession(
      { status: 'failed', checkoutUrl: 'https://payverify.example.com/pay/1', expiresAtMs: now + 60_000 },
      now
    ),
    false
  );

  // Expired session MUST NOT show as pending
  assert.equal(
    hasRealPendingCheckoutSession(
      { status: 'payment_pending', checkoutUrl: 'https://payverify.example.com/pay/1', expiresAtMs: now - 1000 },
      now
    ),
    false
  );

  // Valid unexpired PayVerify session returns true
  assert.equal(
    hasRealPendingCheckoutSession(
      { status: 'payment_pending', checkoutUrl: 'https://payverify.example.com/pay/sess_1', expiresAtMs: now + 20 * 60_000 },
      now
    ),
    true
  );
});

test('canReuseFailedCheckoutRecord and buildCheckoutDedupeSignature reuse the same order on retry', () => {
  const now = 1_750_000_000_000;
  const planSig = buildCheckoutDedupeSignature({
    scopeId: 'uid_merchant_1',
    type: 'plan',
    planId: 'starter',
  });
  const pkgSig = buildCheckoutDedupeSignature({
    scopeId: 'uid_merchant_1',
    type: 'package',
    packageId: 'pkg_250',
  });
  const topupSig = buildCheckoutDedupeSignature({
    scopeId: 'uid_merchant_1',
    type: 'topup',
    smsCount: 500,
  });

  assert.equal(planSig, 'uid_merchant_1:plan:starter');
  assert.equal(pkgSig, 'uid_merchant_1:package:pkg_250');
  assert.equal(topupSig, 'uid_merchant_1:topup:500');

  // Reuses failed record by retryReference
  assert.equal(
    canReuseFailedCheckoutRecord(
      { status: 'failed', reference: 'SXB-1234-ABCD', updatedAtMs: now - 5_000 },
      { retryReference: 'SXB-1234-ABCD', nowMs: now }
    ),
    true
  );

  // Reuses failed record by idempotencyKey
  assert.equal(
    canReuseFailedCheckoutRecord(
      { status: 'failed', reference: 'SXB-1234-ABCD', idempotencyKey: 'idem_01', updatedAtMs: now - 5_000 },
      { idempotencyKey: 'idem_01', nowMs: now }
    ),
    true
  );

  // Reuses recent failed record by dedupeSignature within 15 min window
  assert.equal(
    canReuseFailedCheckoutRecord(
      { status: 'failed', reference: 'SXB-1234-ABCD', dedupeSignature: planSig, updatedAtMs: now - 60_000 },
      { dedupeSignature: planSig, nowMs: now }
    ),
    true
  );

  // Never reuses a paid or pending record as a failed retry target
  assert.equal(
    canReuseFailedCheckoutRecord(
      { status: 'paid', reference: 'SXB-1234-ABCD', dedupeSignature: planSig, updatedAtMs: now - 5_000 },
      { retryReference: 'SXB-1234-ABCD', dedupeSignature: planSig, nowMs: now }
    ),
    false
  );
});

import {
  getPaymentLoadingCopy,
  isPaymentSessionWaitSlow,
  PAYMENT_CLIENT_TIMEOUT_MS,
  PAYMENT_SLOW_NOTICE_THRESHOLD_MS,
  PAYMENT_UPSTREAM_TIMEOUT_MS,
} from './checkoutSessionRules';

test('getPaymentLoadingCopy and timeout constants enforce 10s slow notice without premature auto-cancel', () => {
  assert.equal(PAYMENT_SLOW_NOTICE_THRESHOLD_MS, 10_000);
  assert.ok(PAYMENT_UPSTREAM_TIMEOUT_MS > PAYMENT_SLOW_NOTICE_THRESHOLD_MS);
  assert.ok(PAYMENT_CLIENT_TIMEOUT_MS > PAYMENT_UPSTREAM_TIMEOUT_MS);

  assert.equal(isPaymentSessionWaitSlow(0), false);
  assert.equal(isPaymentSessionWaitSlow(9_999), false);
  assert.equal(isPaymentSessionWaitSlow(10_000), true);

  const initialBn = getPaymentLoadingCopy('bn', 2_000);
  assert.equal(initialBn.creatingLabel, 'পেমেন্ট পেজ তৈরি হচ্ছে…');
  assert.equal(initialBn.retryLabel, 'আবার চেষ্টা করুন');
  assert.equal(initialBn.slowNotice, null);

  const slowBn = getPaymentLoadingCopy('bn', 10_500);
  assert.equal(slowBn.slowNotice, 'আরেকটু অপেক্ষা করুন…');

  const slowEn = getPaymentLoadingCopy('en', 12_000);
  assert.equal(slowEn.creatingLabel, 'Creating payment page…');
  assert.equal(slowEn.retryLabel, 'Try Again');
  assert.equal(slowEn.slowNotice, 'Please wait a little longer…');
});
