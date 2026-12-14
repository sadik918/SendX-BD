import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLAIM_WINDOW_MS,
  MAX_APK_FILE_SIZE_BYTES,
  buildApkStorageObjectPath,
  canUnlinkGoogleProvider,
  evaluateUnclaimedClaimEligibility,
  formatApkFileSize,
  formatLinkedProvidersSummaryBn,
  isSameEmailCaseInsensitive,
  isValidTrxId,
  matchesBuyerContact,
  normalizeTrxId,
  validateApkFileSelection,
  validateAppVersionPayload,
  validateEmailChangeInput,
  validateGuestCheckoutInput,
} from './checkoutRecoveryRules';

test('validateAppVersionPayload accepts valid semver + https APK URL', () => {
  const res = validateAppVersionPayload({
    latestVersion: '1.2.0',
    latestVersionCode: 12,
    apkUrl: 'https://downloads.sendxbd.com/sendx-v1.2.0.apk',
    releaseNotesBn: 'বাগ ফিক্স এবং উন্নত SIM সিঙ্ক',
    mandatory: true,
  });
  assert.equal(res.valid, true);
  assert.equal(res.data?.latestVersion, '1.2.0');
  assert.equal(res.data?.latestVersionCode, 12);
  assert.equal(res.data?.mandatory, true);
});

test('validateAppVersionPayload rejects http, blob:, localhost, invalid semver, and non-positive versionCode', () => {
  assert.equal(
    validateAppVersionPayload({
      latestVersion: '1.2.0',
      latestVersionCode: 12,
      apkUrl: 'http://downloads.sendxbd.com/app.apk',
    }).valid,
    false
  );
  assert.equal(
    validateAppVersionPayload({
      latestVersion: '1.2.0',
      latestVersionCode: 12,
      apkUrl: 'blob:https://sendxbd.web.app/1234-5678',
    }).valid,
    false
  );
  assert.equal(
    validateAppVersionPayload({
      latestVersion: '1.2.0',
      latestVersionCode: 12,
      apkUrl: 'https://127.0.0.1/app.apk',
    }).valid,
    false
  );
  assert.equal(
    validateAppVersionPayload({
      latestVersion: 'invalid',
      latestVersionCode: 12,
      apkUrl: 'https://downloads.sendxbd.com/app.apk',
    }).valid,
    false
  );
  assert.equal(
    validateAppVersionPayload({
      latestVersion: '1.2.0',
      latestVersionCode: 0,
      apkUrl: 'https://downloads.sendxbd.com/app.apk',
    }).valid,
    false
  );
});

test('APK upload helpers validate .apk extension, size limit, formatting, and safe storage path', () => {
  assert.equal(
    validateApkFileSelection({ name: 'sendx-gateway-v1.2.0.apk', size: 12_500_000 }).valid,
    true
  );
  assert.equal(
    validateApkFileSelection({ name: 'SendX.APK', size: 1024 }).valid,
    true
  );
  assert.equal(
    validateApkFileSelection({ name: 'archive.zip', size: 1024 }).valid,
    false
  );
  assert.equal(
    validateApkFileSelection({ name: 'empty.apk', size: 0 }).valid,
    false
  );
  assert.equal(
    validateApkFileSelection({ name: 'huge.apk', size: MAX_APK_FILE_SIZE_BYTES + 1 }).valid,
    false
  );

  assert.equal(formatApkFileSize(512), '512 B');
  assert.equal(formatApkFileSize(2048), '2.0 KB');
  assert.equal(formatApkFileSize(10 * 1024 * 1024), '10.00 MB');

  const path = buildApkStorageObjectPath('SendX Gateway (final).apk', '1.2.0', 1700000000000);
  assert.match(path, /^app-releases\/v1\.2\.0-1700000000000-SendX-Gateway-final\.apk$/);
});

test('validateGuestCheckoutInput normalizes BD phone and validates email & planId', () => {
  const ok = validateGuestCheckoutInput({
    buyerName: '  Rafi   Ahmed ',
    buyerPhone: '+8801712345678',
    buyerEmail: 'Rafi@Example.com ',
    planId: 'starter',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.data?.buyerName, 'Rafi Ahmed');
  assert.equal(ok.data?.buyerPhone, '01712345678');
  assert.equal(ok.data?.buyerEmailLower, 'rafi@example.com');

  const badPhone = validateGuestCheckoutInput({
    buyerName: 'Rafi',
    buyerPhone: '12345',
    buyerEmail: 'rafi@example.com',
    planId: 'starter',
  });
  assert.equal(badPhone.valid, false);

  const badEmail = validateGuestCheckoutInput({
    buyerName: 'Rafi',
    buyerPhone: '01712345678',
    buyerEmail: 'not-an-email',
    planId: 'starter',
  });
  assert.equal(badEmail.valid, false);
});

test('normalizeTrxId, isValidTrxId, and matchesBuyerContact enforce exact match', () => {
  assert.equal(normalizeTrxId('  ab 12 cd 99 '), 'AB12CD99');
  assert.equal(isValidTrxId('BKD9X2345'), true);
  assert.equal(isValidTrxId('12'), false);
  assert.equal(isValidTrxId('bad!trx'), false);

  assert.equal(
    matchesBuyerContact({
      inputContact: '01712345678',
      buyerEmail: 'buyer@example.com',
      buyerPhone: '+8801712345678',
    }),
    true
  );
  assert.equal(
    matchesBuyerContact({
      inputContact: 'BUYER@example.com',
      buyerEmail: 'buyer@example.com',
      buyerPhone: '8801712345678',
    }),
    true
  );
  assert.equal(
    matchesBuyerContact({
      inputContact: 'other@example.com',
      buyerEmail: 'buyer@example.com',
      buyerPhone: '8801712345678',
    }),
    false
  );
});

test('evaluateUnclaimedClaimEligibility enforces webhook verification, one-time claim, refund block, and 30-day window', () => {
  const now = 1_700_000_000_000;

  assert.equal(
    evaluateUnclaimedClaimEligibility({
      status: 'paid_unclaimed',
      webhookVerified: true,
      claimedByUid: null,
      paidAtMs: now - 1000,
      nowMs: now,
    }).outcome,
    'eligible'
  );

  assert.equal(
    evaluateUnclaimedClaimEligibility({
      status: 'payment_pending',
      webhookVerified: false,
      nowMs: now,
    }).outcome,
    'unverified'
  );

  assert.equal(
    evaluateUnclaimedClaimEligibility({
      status: 'paid_unclaimed',
      webhookVerified: true,
      claimedByUid: 'uid_123',
      nowMs: now,
    }).outcome,
    'already_claimed'
  );

  assert.equal(
    evaluateUnclaimedClaimEligibility({
      status: 'refunded',
      webhookVerified: true,
      nowMs: now,
    }).outcome,
    'refunded'
  );

  assert.equal(
    evaluateUnclaimedClaimEligibility({
      status: 'paid_unclaimed',
      webhookVerified: true,
      paidAtMs: now - CLAIM_WINDOW_MS - 1000,
      nowMs: now,
    }).outcome,
    'expired'
  );
});

test('Google linking & email change guards protect account access', () => {
  assert.equal(isSameEmailCaseInsensitive('User@Gmail.com', 'user@gmail.com'), true);
  assert.equal(isSameEmailCaseInsensitive('a@gmail.com', 'b@gmail.com'), false);

  // Must block unlinking Google when no password is set
  assert.equal(canUnlinkGoogleProvider({ hasGoogle: true, hasPassword: false }).allowed, false);
  assert.equal(canUnlinkGoogleProvider({ hasGoogle: true, hasPassword: true }).allowed, true);
  assert.equal(canUnlinkGoogleProvider({ hasGoogle: false, hasPassword: true }).allowed, false);

  // Email change validation
  const okEmail = validateEmailChangeInput({
    currentEmail: 'old@example.com',
    newEmail: 'New@Example.com',
    currentPassword: 'secret123',
    hasPassword: true,
  });
  assert.equal(okEmail.valid, true);
  assert.equal(okEmail.normalizedNewEmail, 'new@example.com');

  assert.equal(
    validateEmailChangeInput({
      currentEmail: 'old@example.com',
      newEmail: 'old@example.com',
      currentPassword: 'secret123',
      hasPassword: true,
    }).valid,
    false
  );

  assert.equal(
    formatLinkedProvidersSummaryBn(['password', 'google.com'], 'owner@gmail.com'),
    'পাসওয়ার্ড + Google (owner@gmail.com)'
  );
  assert.equal(formatLinkedProvidersSummaryBn([]), 'তথ্য নেই');
});
