import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  BACKUP_SCHEMA_VERSION,
  buildOtpAuthUri,
  buildSecurityHeadersMap,
  computeHotpFromHmacDigest,
  computeRestorePreview,
  counterToEightByteBuffer,
  DEFAULT_SECURITY_SETTINGS,
  encodeBase32,
  evaluateBotGuard,
  evaluateLaunchChecklist,
  evaluateLoginLockout,
  getQueueWaitingBand,
  isBackupOverdue,
  isCustomDomainHostConnected,
  isSessionIdleExpired,
  isStatusDataStale,
  maskIpAddress,
  normalizeCanonicalUrl,
  recordLoginFailureState,
  resolveEffectiveBaseUrl,
  stripSecretsFromBackupDoc,
  validateBackupPayload,
  validateCanonicalShopUrl,
  verifyTotpWithHmac,
} from './prompt11Rules';

function nodeHmacSha1(key: Uint8Array, msg: Uint8Array): Uint8Array {
  return new Uint8Array(crypto.createHmac('sha1', Buffer.from(key)).update(Buffer.from(msg)).digest());
}

describe('Prompt 11: Security Hardening, TOTP, Backup/Restore, Status & Launch Checklist', () => {
  it('enforces progressive delay, lockout after 5 failures, auto-expiry, and never reveals email existence', () => {
    const now = 1_700_000_000_000;
    let state = null;
    for (let i = 1; i <= 4; i += 1) {
      const res = recordLoginFailureState({
        prev: state,
        nowMs: now + i * 1000,
        maxFailedAttempts: 5,
        lockoutMinutes: 15,
      });
      state = res.next;
      assert.equal(res.justLocked, false);
      const evalRes = evaluateLoginLockout({ emailGuard: state, ipGuard: null, nowMs: now + i * 1000 });
      assert.equal(evalRes.allowed, true);
      if (i >= 2) assert.ok(evalRes.delayMs >= 1000);
    }

    const fifth = recordLoginFailureState({
      prev: state,
      nowMs: now + 5000,
      maxFailedAttempts: 5,
      lockoutMinutes: 15,
    });
    assert.equal(fifth.justLocked, true);
    assert.ok(fifth.next.lockedUntilMs && fifth.next.lockedUntilMs > now + 5000);

    const lockedEval = evaluateLoginLockout({
      emailGuard: fifth.next,
      ipGuard: null,
      nowMs: now + 6000,
    });
    assert.equal(lockedEval.allowed, false);
    assert.ok(lockedEval.messageBn && !lockedEval.messageBn.includes('পাওয়া যায়নি'));
    assert.ok(lockedEval.messageEn && !lockedEval.messageEn.toLowerCase().includes('not found'));

    // Auto-expires after 15 minutes so owner is never permanently locked out
    const afterExpiry = evaluateLoginLockout({
      emailGuard: fifth.next,
      ipGuard: null,
      nowMs: now + 5000 + 15 * 60_000 + 1000,
    });
    assert.equal(afterExpiry.allowed, true);
  });

  it('generates and verifies RFC 6238 TOTP codes across ±30s skew and rejects invalid codes', () => {
    const secretBytes = Buffer.from('12345678901234567890', 'utf8');
    const secretB32 = encodeBase32(secretBytes);
    const uri = buildOtpAuthUri({
      issuer: 'SendX BD',
      accountEmail: 'owner@example.com',
      secretBase32: secretB32,
    });
    assert.ok(uri.startsWith('otpauth://totp/'));
    assert.ok(uri.includes(`secret=${secretB32}`));

    const nowMs = 1_700_000_045_000;
    const step = Math.floor(nowMs / 30_000);
    const validCode = computeHotpFromHmacDigest(
      nodeHmacSha1(secretBytes, counterToEightByteBuffer(step))
    );

    assert.equal(
      verifyTotpWithHmac({ secretBase32: secretB32, code: validCode, nowMs, hmacSha1: nodeHmacSha1 }),
      true
    );
    assert.equal(
      verifyTotpWithHmac({
        secretBase32: secretB32,
        code: validCode,
        nowMs: nowMs + 25_000,
        hmacSha1: nodeHmacSha1,
      }),
      true
    );
    assert.equal(
      verifyTotpWithHmac({ secretBase32: secretB32, code: '000000', nowMs, hmacSha1: nodeHmacSha1 }),
      false
    );
  });

  it('masks IP addresses, checks idle session timeout, and catches bot honeypot/fast submits', () => {
    assert.equal(maskIpAddress('103.45.128.99'), '103.45.x.x');
    assert.equal(maskIpAddress('::ffff:192.168.1.12'), '192.168.x.x');

    const now = 1_700_000_000_000;
    assert.equal(isSessionIdleExpired(now - 25 * 3600_000, 24, now), true);
    assert.equal(isSessionIdleExpired(now - 2 * 3600_000, 24, now), false);

    assert.equal(evaluateBotGuard({ honeypotValue: 'http://spam.bot', formLoadedAtMs: now - 5000, nowMs: now }).ok, false);
    assert.equal(evaluateBotGuard({ honeypotValue: '', formLoadedAtMs: now - 200, nowMs: now }).ok, false);
    assert.equal(evaluateBotGuard({ honeypotValue: '', formLoadedAtMs: now - 3000, nowMs: now }).ok, true);
  });

  it('builds strict security headers with explicit frame-ancestors allowlist for /recharge embeds', () => {
    const adminHeaders = buildSecurityHeadersMap({
      pathname: '/admin',
      isHttps: true,
      isProduction: true,
      allowedRechargeFrameOrigins: ['shop.example.com'],
    });
    assert.equal(adminHeaders['X-Content-Type-Options'], 'nosniff');
    assert.equal(adminHeaders['X-Frame-Options'], 'SAMEORIGIN');
    assert.ok(adminHeaders['Strict-Transport-Security']?.includes('max-age=31536000'));
    assert.ok(adminHeaders['Content-Security-Policy'].includes("frame-ancestors 'self'"));

    const rechargeHeaders = buildSecurityHeadersMap({
      pathname: '/recharge/tok_123',
      isHttps: true,
      isProduction: true,
      allowedRechargeFrameOrigins: ['shop.example.com', 'evil://bad'],
    });
    assert.equal(rechargeHeaders['X-Frame-Options'], undefined);
    assert.ok(rechargeHeaders['Content-Security-Policy'].includes('https://shop.example.com'));
    assert.ok(!rechargeHeaders['Content-Security-Policy'].includes('evil'));
  });

  it('strips all plain secrets from backups while keeping licence hashes, rejects corrupt backups, and computes accurate restore previews', () => {
    const cleanedUser = stripSecretsFromBackupDoc('users', {
      name: 'Rafi',
      apiKey: 'sxb_live_secret',
      totpSecret: 'ABCDEF',
      recoveryCodeHashes: ['h1'],
      smsBalance: 100,
    });
    assert.equal(cleanedUser.apiKey, undefined);
    assert.equal(cleanedUser.totpSecret, undefined);
    assert.equal(cleanedUser.recoveryCodeHashes, undefined);
    assert.equal(cleanedUser.smsBalance, 100);

    const cleanedDevice = stripSecretsFromBackupDoc('gatewayDevices', {
      deviceName: 'Redmi',
      deviceKey: 'gw_plain',
      keyHash: 'hash_should_strip_on_device',
    });
    assert.equal(cleanedDevice.deviceKey, undefined);
    assert.equal(cleanedDevice.keyHash, undefined);

    const cleanedLicence = stripSecretsFromBackupDoc('licences', {
      maskedKey: 'SXB-****-1234',
      keyHash: 'sha256_kept_for_licence',
      rawKey: 'NEVER',
    });
    assert.equal(cleanedLicence.keyHash, 'sha256_kept_for_licence');
    assert.equal(cleanedLicence.rawKey, undefined);

    const bad = validateBackupPayload({ schemaVersion: 'wrong', collections: {} });
    assert.equal(bad.ok, false);

    const good = validateBackupPayload({
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAtIso: '2026-12-12T00:00:00Z',
      brandName: 'SendX BD',
      collections: {
        plans: [
          { id: 'p1', data: { name: 'Starter', priceBdt: 500 } },
          { id: 'p2', data: { name: 'Pro', priceBdt: 1200 } },
        ],
      },
    });
    assert.equal(good.ok, true);
    if (good.ok) {
      const preview = computeRestorePreview(good.payload, { plans: new Set(['p1']) });
      assert.equal(preview.length, 1);
      assert.equal(preview[0].incomingCount, 2);
      assert.equal(preview[0].conflictCount, 1);
      assert.equal(preview[0].newCount, 1);
    }

    const now = 1_700_000_000_000;
    assert.equal(isBackupOverdue(now - 8 * 86400_000, 'weekly', now), true);
    assert.equal(isBackupOverdue(now - 3 * 86400_000, 'weekly', now), false);
    assert.equal(isBackupOverdue(null, 'off', now), false);
  });

  it('bands queue depth, detects stale status, resolves canonical URL, and ticks launch checklist strictly from real state', () => {
    assert.equal(getQueueWaitingBand(0), '0');
    assert.equal(getQueueWaitingBand(12), '1–50');
    assert.equal(getQueueWaitingBand(75), '50+');

    const now = 1_700_000_000_000;
    assert.equal(isStatusDataStale(now - 6 * 60_000, now), true);
    assert.equal(isStatusDataStale(now - 30_000, now), false);

    assert.equal(normalizeCanonicalUrl('https://sms.myshop.com/'), 'https://sms.myshop.com');
    assert.equal(normalizeCanonicalUrl('javascript:alert(1)'), '');
    assert.equal(normalizeCanonicalUrl('https://sendxbd.sadikulislam45974.workers.dev'), '');
    assert.equal(normalizeCanonicalUrl('https://pay-verify.example.com'), '');
    assert.equal(normalizeCanonicalUrl('https://pay.gateway.com', 'https://pay.gateway.com'), '');
    assert.equal(resolveEffectiveBaseUrl('https://sms.myshop.com/', 'https://fallback.app'), 'https://sms.myshop.com');
    assert.equal(resolveEffectiveBaseUrl('https://sendxbd.sadikulislam45974.workers.dev', 'https://fallback.app'), 'https://fallback.app');
    assert.equal(resolveEffectiveBaseUrl('', 'https://fallback.app/'), 'https://fallback.app');
    assert.equal(isCustomDomainHostConnected('https://sms.myshop.com', 'sms.myshop.com'), true);
    assert.equal(isCustomDomainHostConnected('https://abc.run.app', 'abc.run.app'), false);

    const workerCheck = validateCanonicalShopUrl('https://sendxbd.sadikulislam45974.workers.dev');
    assert.equal(workerCheck.valid, false);
    assert.equal(workerCheck.isWorkerOrGatewayUrl, true);
    assert.ok(workerCheck.reasonBn?.includes('workers.dev'));

    const gatewayCheck = validateCanonicalShopUrl('https://pay.mygateway.com', 'https://pay.mygateway.com');
    assert.equal(gatewayCheck.valid, false);
    assert.equal(gatewayCheck.isWorkerOrGatewayUrl, true);

    const shopCheck = validateCanonicalShopUrl('https://sendxbd.web.app/');
    assert.equal(shopCheck.valid, true);
    assert.equal(shopCheck.normalized, 'https://sendxbd.web.app');

    const allTrue = evaluateLaunchChecklist({
      brandingConfigured: true,
      hasPricedActivePlan: true,
      payverifyConfiguredAndVerified: true,
      gatewayPairedAndOnline: true,
      simStockEntered: true,
      testSmsDelivered: true,
      separateAdminVerified: true,
      backupTaken: true,
      statusPagePublished: true,
      legalAndFaqFilled: true,
      customDomainConnected: true,
      owner2faEnabled: true,
    });
    assert.equal(allTrue.allComplete, true);
    assert.equal(allTrue.completedCount, 12);

    const brokenOne = evaluateLaunchChecklist({
      brandingConfigured: true,
      hasPricedActivePlan: true,
      payverifyConfiguredAndVerified: true,
      gatewayPairedAndOnline: false, // broken
      simStockEntered: true,
      testSmsDelivered: true,
      separateAdminVerified: true,
      backupTaken: true,
      statusPagePublished: true,
      legalAndFaqFilled: true,
      customDomainConnected: true,
      owner2faEnabled: true,
    });
    assert.equal(brokenOne.allComplete, false);
    assert.equal(brokenOne.completedCount, 11);
    assert.equal(DEFAULT_SECURITY_SETTINGS.maxFailedAttempts, 5);
  });
});
