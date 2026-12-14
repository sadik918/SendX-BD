import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRechargeButtonSnippet,
  calculateBulkSmsCost,
  calculateTopUpAmountBdt,
  DEFAULT_PAYVERIFY_BASE_URL_HINT,
  DEFAULT_SENDX_PAYVERIFY_WEBHOOK_URL,
  dispatchSignedWebhookWithRetries,
  isExactBdtAmountMatch,
  isPayVerifyConnected,
  isPurchaseExpired,
  maskSecretValue,
  mergePayVerifySettingsUpdate,
  prepareBulkRecipients,
  PURCHASE_EXPIRY_MS,
  resolveSmsPriority,
  signWebhookPayload,
  validateSafeExternalUrl,
  verifyIncomingWebhookSecret,
} from './paymentApiRules';
import { formatExpiryCountdown, isMaskedSecretPlaceholder, resolvePayVerifyStatus } from './paymentClientUtils';

test('Top-up calculation & exact paisa-level amount verification', () => {
  assert.equal(calculateTopUpAmountBdt(100, 0.3), 30);
  assert.equal(calculateTopUpAmountBdt(333, 0.3), 99.9);
  assert.equal(isExactBdtAmountMatch(149, 149.0), true);
  assert.equal(isExactBdtAmountMatch(149, 148.99), false);
  assert.equal(isExactBdtAmountMatch(99.9, 99.9001), true);
  assert.equal(isExactBdtAmountMatch(99.9, 100), false);
});

test('Purchase 30-minute expiry & SMS type priority mapping', () => {
  const created = 1_700_000_000_000;
  const expiresAt = created + PURCHASE_EXPIRY_MS;
  assert.equal(isPurchaseExpired(expiresAt, created + 29 * 60 * 1000), false);
  assert.equal(isPurchaseExpired(expiresAt, created + 30 * 60 * 1000), true);

  assert.deepEqual(resolveSmsPriority('otp'), { smsType: 'otp', priority: 'high' });
  assert.deepEqual(resolveSmsPriority('alert'), { smsType: 'alert', priority: 'high' });
  assert.deepEqual(resolveSmsPriority('campaign'), { smsType: 'campaign', priority: 'normal' });
  assert.deepEqual(resolveSmsPriority(undefined), { smsType: 'alert', priority: 'high' });
});

test('Webhook HMAC-SHA256 signing & constant-time verification', () => {
  const secret = 'whsec_test_9876543210abcdef';
  const body = JSON.stringify({ reference: 'SXB-123', amount: 499 });
  const sig = signWebhookPayload(body, secret);
  assert.ok(sig.startsWith('sha256='));

  assert.equal(
    verifyIncomingWebhookSecret({ rawBody: body, configuredSecret: secret, signatureHeader: sig }),
    true
  );
  assert.equal(
    verifyIncomingWebhookSecret({ rawBody: body, configuredSecret: secret, signatureHeader: 'sha256=deadbeef' }),
    false
  );
  assert.equal(
    verifyIncomingWebhookSecret({ rawBody: body, configuredSecret: secret, directSecretHeader: secret }),
    true
  );
  assert.equal(
    verifyIncomingWebhookSecret({ rawBody: body, configuredSecret: secret, directSecretHeader: 'wrong' }),
    false
  );
});

test('Bulk recipients normalization, deduplication, invalid rejection, and max 500 cap', () => {
  const res = prepareBulkRecipients(['01712345678', '+8801712345678', '01812345678']);
  assert.equal(res.valid, true);
  assert.deepEqual(res.uniqueRecipients, ['01712345678', '01812345678']);
  assert.equal(res.duplicatesRemoved, 1);

  const bad = prepareBulkRecipients(['01712345678', '12345']);
  assert.equal(bad.valid, false);
  assert.equal(bad.errorCode, 'INVALID_RECIPIENTS');

  const over = prepareBulkRecipients(Array.from({ length: 501 }, () => '01712345678'));
  assert.equal(over.valid, false);
  assert.equal(over.errorCode, 'TOO_MANY_RECIPIENTS');

  // Bangla over 70 chars -> 2 parts per recipient
  const bangla75 = 'আ'.repeat(75);
  const cost = calculateBulkSmsCost(3, bangla75);
  assert.equal(cost.parts, 2);
  assert.equal(cost.totalParts, 6);
});

test('SSRF protection rejects loopback, private IPs, and non-HTTP schemes', () => {
  assert.equal(validateSafeExternalUrl('https://shop.example.com/webhook').valid, true);
  assert.equal(validateSafeExternalUrl('http://127.0.0.1:3000/hook').valid, false);
  assert.equal(validateSafeExternalUrl('http://localhost/hook').valid, false);
  assert.equal(validateSafeExternalUrl('http://169.254.169.254/latest/meta-data').valid, false);
  assert.equal(validateSafeExternalUrl('http://10.0.0.5/internal').valid, false);
  assert.equal(validateSafeExternalUrl('http://192.168.1.10/hook').valid, false);
  assert.equal(validateSafeExternalUrl('javascript:alert(1)').valid, false);
});

test('Webhook retry engine retries failed deliveries max 3 times and stops on success', async () => {
  const slept: number[] = [];
  let calls = 0;
  let capturedSig = '';

  // Dead endpoint: 1 initial + 3 retries = 4 total attempts, then stops
  const failedResult = await dispatchSignedWebhookWithRetries({
    url: 'https://dead.example.com/webhook',
    secret: 'whsec_live_12345',
    payload: { messageId: 'msg_1', status: 'delivered' },
    maxRetries: 3,
    retryDelaysMs: [10, 20, 30],
    sleepFn: async (ms) => {
      slept.push(ms);
    },
    sendFn: async (_url, body, headers) => {
      calls += 1;
      capturedSig = headers['X-SendX-Signature'];
      assert.equal(capturedSig, signWebhookPayload(body, 'whsec_live_12345'));
      return { ok: false, status: 503, error: 'HTTP 503' };
    },
  });

  assert.equal(failedResult.delivered, false);
  assert.equal(calls, 4);
  assert.equal(failedResult.attempts.length, 4);
  assert.deepEqual(slept, [10, 20, 30]);

  // Succeeds on attempt 2 -> stops retrying immediately
  let calls2 = 0;
  const okResult = await dispatchSignedWebhookWithRetries({
    url: 'https://live.example.com/webhook',
    secret: 'whsec_live_12345',
    payload: { messageId: 'msg_2', status: 'sent' },
    maxRetries: 3,
    retryDelaysMs: [5, 10, 15],
    sleepFn: async () => {},
    sendFn: async () => {
      calls2 += 1;
      return calls2 === 2 ? { ok: true, status: 200 } : { ok: false, status: 500 };
    },
  });

  assert.equal(okResult.delivered, true);
  assert.equal(calls2, 2);
  assert.equal(maskSecretValue('pk_live_1234567890abcd'), 'pk_liv••••••abcd');
  assert.ok(buildRechargeButtonSnippet('https://app.test/recharge/tok1', 'MyShop').includes('MyShop'));
});

test('PayVerify connected badge is true ONLY when all 4 fields saved AND last test passed', () => {
  assert.equal(
    DEFAULT_PAYVERIFY_BASE_URL_HINT,
    'https://pay-verify.sadikulislam45974.workers.dev'
  );
  assert.equal(
    DEFAULT_SENDX_PAYVERIFY_WEBHOOK_URL,
    'https://sendxbd.sadikulislam45974.workers.dev/api/payments/payverify/webhook'
  );

  // Connected only when all 4 credentials saved + lastTestOk === true
  assert.equal(
    isPayVerifyConnected({
      baseUrl: DEFAULT_PAYVERIFY_BASE_URL_HINT,
      storeIdSaved: true,
      storeKeySaved: true,
      webhookSecretSaved: true,
      lastTestOk: true,
    }),
    true
  );

  // Never green when test failed, never tested, or any field is missing
  assert.equal(
    isPayVerifyConnected({
      baseUrl: DEFAULT_PAYVERIFY_BASE_URL_HINT,
      storeIdSaved: true,
      storeKeySaved: true,
      webhookSecretSaved: true,
      lastTestOk: false,
    }),
    false
  );
  assert.equal(
    isPayVerifyConnected({
      baseUrl: DEFAULT_PAYVERIFY_BASE_URL_HINT,
      storeIdSaved: true,
      storeKeySaved: true,
      webhookSecretSaved: true,
      lastTestOk: null,
    }),
    false
  );
  assert.equal(
    isPayVerifyConnected({
      baseUrl: DEFAULT_PAYVERIFY_BASE_URL_HINT,
      storeIdSaved: false,
      storeKeySaved: true,
      webhookSecretSaved: true,
      lastTestOk: true,
    }),
    false
  );
  assert.equal(
    isPayVerifyConnected({
      baseUrl: '',
      storeIdSaved: true,
      storeKeySaved: true,
      webhookSecretSaved: true,
      lastTestOk: true,
    }),
    false
  );

  // 3-state resolution returns connected, untested, and disconnected with honest Bangla reasons
  const connectedState = resolvePayVerifyStatus({
    baseUrl: DEFAULT_PAYVERIFY_BASE_URL_HINT,
    storeIdSaved: true,
    storeKeySaved: true,
    webhookSecretSaved: true,
    lastTestOk: true,
  });
  assert.equal(connectedState.status, 'connected');
  assert.equal(connectedState.labelBn, 'সংযুক্ত আছে');
  assert.equal(connectedState.reasonBn, null);

  const untestedState = resolvePayVerifyStatus({
    baseUrl: DEFAULT_PAYVERIFY_BASE_URL_HINT,
    storeIdSaved: true,
    storeKeySaved: true,
    webhookSecretSaved: true,
    lastTestOk: null,
  });
  assert.equal(untestedState.status, 'untested');
  assert.equal(untestedState.labelBn, 'পরীক্ষা করা হয়নি');
  assert.equal(untestedState.connected, false);

  const missingStoreIdState = resolvePayVerifyStatus({
    baseUrl: DEFAULT_PAYVERIFY_BASE_URL_HINT,
    storeIdSaved: false,
    storeKeySaved: true,
    webhookSecretSaved: true,
    lastTestOk: null,
  });
  assert.equal(missingStoreIdState.status, 'disconnected');
  assert.equal(missingStoreIdState.labelBn, 'সংযোগ বিচ্ছিন্ন');
  assert.ok(missingStoreIdState.reasonBn?.includes('Store ID'));

  const failedTestState = resolvePayVerifyStatus({
    baseUrl: DEFAULT_PAYVERIFY_BASE_URL_HINT,
    storeIdSaved: true,
    storeKeySaved: true,
    webhookSecretSaved: true,
    lastTestOk: false,
    lastTestMessageBn: 'API key সঠিক নয়',
  });
  assert.equal(failedTestState.status, 'disconnected');
  assert.equal(failedTestState.reasonBn, 'API key সঠিক নয়');

  assert.equal(isMaskedSecretPlaceholder('st_l••••99'), true);
  assert.equal(isMaskedSecretPlaceholder('সংরক্ষিত আছে'), true);
  assert.equal(isMaskedSecretPlaceholder('store_live_9911'), false);
});

test('PayVerify partial settings edit preserves untouched credentials and never wipes saved values', () => {
  const existing = {
    baseUrl: 'https://pay-verify.sadikulislam45974.workers.dev',
    storeId: 'store_live_9911',
    storeKey: 'sk_live_secret_1234',
    webhookSecret: 'whsec_live_5678',
  };

  // Saving only a new Store ID preserves Base URL, Store Key, and Webhook Secret
  const partial = mergePayVerifySettingsUpdate({
    existing,
    incoming: { storeId: 'store_live_2200', storeKey: '', webhookSecret: '' },
  });
  assert.equal(partial.baseUrl, existing.baseUrl);
  assert.equal(partial.storeId, 'store_live_2200');
  assert.equal(partial.storeKey, existing.storeKey);
  assert.equal(partial.webhookSecret, existing.webhookSecret);
  assert.equal(partial.storeIdChanged, true);
  assert.equal(partial.storeKeyChanged, false);
  assert.equal(partial.webhookSecretChanged, false);
  assert.equal(partial.credentialsChanged, true);

  // Saving with empty/unchanged values keeps everything intact and marks credentialsChanged false
  const noChange = mergePayVerifySettingsUpdate({
    existing,
    incoming: { baseUrl: existing.baseUrl },
  });
  assert.equal(noChange.baseUrl, existing.baseUrl);
  assert.equal(noChange.storeId, existing.storeId);
  assert.equal(noChange.storeKey, existing.storeKey);
  assert.equal(noChange.webhookSecret, existing.webhookSecret);
  assert.equal(noChange.credentialsChanged, false);
});

test('Pending purchase live expiry countdown formats MM:SS cleanly', () => {
  const now = 1_700_000_000_000;
  assert.deepEqual(formatExpiryCountdown(now + 125_000, now), {
    expired: false,
    remainingSec: 125,
    label: '02:05',
  });
  assert.deepEqual(formatExpiryCountdown(now - 5_000, now), {
    expired: true,
    remainingSec: 0,
    label: '00:00',
  });
});

