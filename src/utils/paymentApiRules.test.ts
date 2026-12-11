import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRechargeButtonSnippet,
  calculateBulkSmsCost,
  calculateTopUpAmountBdt,
  dispatchSignedWebhookWithRetries,
  isExactBdtAmountMatch,
  isPurchaseExpired,
  maskSecretValue,
  prepareBulkRecipients,
  PURCHASE_EXPIRY_MS,
  resolveSmsPriority,
  signWebhookPayload,
  validateSafeExternalUrl,
  verifyIncomingWebhookSecret,
} from './paymentApiRules';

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
