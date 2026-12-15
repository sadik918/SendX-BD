import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CLAIM_WINDOW_MS,
  MAX_APK_FILE_SIZE_BYTES,
  MISSING_APK_SOURCE_ERROR_BN,
  buildApkStorageObjectPath,
  buildUnclaimedContactCopyTextBn,
  canUnlinkGoogleProvider,
  evaluateUnclaimedClaimEligibility,
  filterAndSearchUnclaimedRows,
  formatApkFileSize,
  formatLinkedProvidersSummaryBn,
  formatWaitingDurationBn,
  getAppUpdateSourceLabelBn,
  inferAppUpdateSourceFields,
  isSameEmailCaseInsensitive,
  isUnclaimedPaymentRecord,
  isValidTrxId,
  mapPurchaseDocToUnclaimedRow,
  matchesBuyerContact,
  mergeAppUpdateLogsWithCurrent,
  normalizeTrxId,
  validateApkFileSelection,
  validateAppVersionPayload,
  validateEmailChangeInput,
  validateGuestCheckoutInput,
} from './checkoutRecoveryRules';

test('validateAppVersionPayload accepts valid semver + https APK URL (link only)', () => {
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
  assert.equal(res.data?.downloadSource, 'link');
  assert.equal(res.data?.backupApkUrl, null);
});

test('validateAppVersionPayload supports APK upload only, link only, both (upload primary + link backup), and rejects both-empty with Bangla error', () => {
  const bothEmpty = validateAppVersionPayload({
    latestVersion: '1.3.0',
    latestVersionCode: 13,
    manualApkUrl: '',
    uploadedApkUrl: null,
  });
  assert.equal(bothEmpty.valid, false);
  assert.equal(bothEmpty.errorBn, MISSING_APK_SOURCE_ERROR_BN);
  assert.equal(bothEmpty.errorBn, 'APK লিংক দিন অথবা APK ফাইল আপলোড করুন।');

  const apkOnly = validateAppVersionPayload({
    latestVersion: '1.3.0',
    latestVersionCode: 13,
    manualApkUrl: '',
    uploadedApkUrl: 'https://firebasestorage.googleapis.com/v0/b/sendxbd.appspot.com/o/app-releases%2Fv1.3.0.apk?alt=media',
    apkFileName: 'sendx-v1.3.0.apk',
    apkFileSize: 12_345_678,
  });
  assert.equal(apkOnly.valid, true);
  assert.equal(apkOnly.data?.downloadSource, 'apk');
  assert.equal(apkOnly.data?.apkUrl, apkOnly.data?.uploadedApkUrl);
  assert.equal(apkOnly.data?.backupApkUrl, null);
  assert.equal(apkOnly.data?.apkFileName, 'sendx-v1.3.0.apk');

  const bothSources = validateAppVersionPayload({
    latestVersion: '1.4.0',
    latestVersionCode: 14,
    manualApkUrl: 'https://downloads.sendxbd.com/sendx-v1.4.0.apk',
    uploadedApkUrl: 'https://firebasestorage.googleapis.com/v0/b/sendxbd.appspot.com/o/app-releases%2Fv1.4.0.apk?alt=media',
    apkFileName: 'sendx-v1.4.0.apk',
    apkFileSize: 14_000_000,
  });
  assert.equal(bothSources.valid, true);
  assert.equal(bothSources.data?.downloadSource, 'both');
  assert.equal(
    bothSources.data?.apkUrl,
    'https://firebasestorage.googleapis.com/v0/b/sendxbd.appspot.com/o/app-releases%2Fv1.4.0.apk?alt=media'
  );
  assert.equal(bothSources.data?.backupApkUrl, 'https://downloads.sendxbd.com/sendx-v1.4.0.apk');
  assert.equal(getAppUpdateSourceLabelBn('link'), 'লিংক');
  assert.equal(getAppUpdateSourceLabelBn('apk'), 'APK আপলোড');
  assert.equal(getAppUpdateSourceLabelBn('both'), 'দুটোই');
});

test('mergeAppUpdateLogsWithCurrent backfills current published config if log list lacks it and sorts newest first', () => {
  const backfilled = mergeAppUpdateLogsWithCurrent([], {
    configured: true,
    latestVersion: '1.2.0',
    latestVersionCode: 12,
    apkUrl: 'https://downloads.sendxbd.com/sendx-v1.2.0.apk',
    releaseNotesBn: 'প্রাথমিক রিলিজ',
    mandatory: false,
    updatedAtIso: '2026-12-14T10:00:00.000Z',
    updatedByName: 'অ্যাডমিন',
  });
  assert.equal(backfilled.length, 1);
  assert.equal(backfilled[0].latestVersion, '1.2.0');
  assert.equal(backfilled[0].isBackfilledFromCurrent, true);

  const inferred = inferAppUpdateSourceFields({
    apkUrl: 'https://firebasestorage.googleapis.com/v0/b/sendxbd/o/app-releases%2Ftest.apk?alt=media',
  });
  assert.equal(inferred.downloadSource, 'apk');

  const merged = mergeAppUpdateLogsWithCurrent(
    [
      {
        id: 'log-1',
        latestVersion: '1.1.0',
        latestVersionCode: 11,
        apkUrl: 'https://downloads.sendxbd.com/v1.1.0.apk',
        uploadedApkUrl: null,
        backupApkUrl: null,
        apkFileName: null,
        apkFileSize: null,
        downloadSource: 'link',
        releaseNotesBn: 'পুরোনো ভার্সন',
        mandatory: false,
        publishedAtIso: '2026-12-10T10:00:00.000Z',
        publishedByName: 'অ্যাডমিন',
        publishedByEmail: null,
      },
      {
        id: 'log-2',
        latestVersion: '1.2.0',
        latestVersionCode: 12,
        apkUrl: 'https://downloads.sendxbd.com/v1.2.0.apk',
        uploadedApkUrl: null,
        backupApkUrl: null,
        apkFileName: null,
        apkFileSize: null,
        downloadSource: 'link',
        releaseNotesBn: 'নতুন ভার্সন',
        mandatory: true,
        publishedAtIso: '2026-12-14T10:00:00.000Z',
        publishedByName: 'অ্যাডমিন',
        publishedByEmail: null,
      },
    ],
    {
      configured: true,
      latestVersion: '1.2.0',
      latestVersionCode: 12,
      apkUrl: 'https://downloads.sendxbd.com/v1.2.0.apk',
      releaseNotesBn: 'নতুন ভার্সন',
      mandatory: true,
      updatedAtIso: '2026-12-14T10:00:00.000Z',
      updatedByName: 'অ্যাডমিন',
    }
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'log-2');
  assert.equal(merged[1].id, 'log-1');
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

test('isUnclaimedPaymentRecord and mapPurchaseDocToUnclaimedRow detect paid_unclaimed and legacy unclaimed records cleanly', () => {
  const now = 1_700_000_000_000;
  assert.equal(isUnclaimedPaymentRecord({ status: 'paid_unclaimed', claimedByUid: null }), true);
  assert.equal(isUnclaimedPaymentRecord({ status: 'paid_unclaimed', claimedByUid: 'uid_99' }), false);
  assert.equal(isUnclaimedPaymentRecord({ status: 'paid', userId: 'uid_99' }), false);
  assert.equal(isUnclaimedPaymentRecord({ status: 'payment_pending' }), false);
  // Legacy paid-without-owner record
  assert.equal(
    isUnclaimedPaymentRecord({ status: 'verified', userId: '', paidAt: now - 3_600_000 }),
    true
  );

  const row = mapPurchaseDocToUnclaimedRow(
    'pur_101',
    {
      status: 'paid_unclaimed',
      buyerName: 'তানভীর হাসান',
      buyerPhone: '01712345678',
      buyerEmail: 'tanvir@example.com',
      planName: 'স্টার্টার প্ল্যান',
      smsCount: 1000,
      amountBdt: 350,
      paidAmountBdt: 350,
      transactionId: 'BKD9X881',
      paymentMethod: 'bKash',
      reference: 'SX-INV-9001',
      paidAt: { seconds: Math.floor((now - 2 * 60 * 60 * 1000) / 1000), nanoseconds: 0 },
    },
    now
  );

  assert.equal(row.buyerName, 'তানভীর হাসান');
  assert.equal(row.buyerPhone, '01712345678');
  assert.equal(row.paymentMethod, 'bKash');
  assert.equal(row.trxId, 'BKD9X881');
  assert.equal(row.waitingDurationBn, '২ ঘণ্টা আগে');
  assert.equal(formatWaitingDurationBn(now - 3 * 24 * 60 * 60 * 1000, now), '৩ দিন আগে');
  assert.equal(formatWaitingDurationBn(now - 10_000, now), 'এইমাত্র');

  const copyText = buildUnclaimedContactCopyTextBn(row);
  assert.match(copyText, /তানভীর হাসান/);
  assert.match(copyText, /01712345678/);
  assert.match(copyText, /BKD9X881/);
  assert.match(copyText, /SX-INV-9001/);
});

test('filterAndSearchUnclaimedRows filters by today, >7 days, and searches mobile/email/reference/TrxID newest-first', () => {
  const now = Date.UTC(2026, 11, 14, 12, 0, 0); // 6 PM BD time
  const todayRow = mapPurchaseDocToUnclaimedRow(
    'p_today',
    {
      buyerName: 'আজকের ক্রেতা',
      buyerPhone: '01711111111',
      buyerEmail: 'today@example.com',
      reference: 'REF-TODAY',
      transactionId: 'TRX-TODAY',
      paidAt: now - 30 * 60 * 1000,
    },
    now
  );
  const threeDaysRow = mapPurchaseDocToUnclaimedRow(
    'p_3d',
    {
      buyerName: 'তিন দিনের ক্রেতা',
      buyerPhone: '01822222222',
      buyerEmail: 'mid@example.com',
      reference: 'REF-3D',
      transactionId: 'TRX-3D',
      paidAt: now - 3 * 24 * 60 * 60 * 1000,
    },
    now
  );
  const oldRow = mapPurchaseDocToUnclaimedRow(
    'p_old',
    {
      buyerName: 'পুরনো ক্রেতা',
      buyerPhone: '01933333333',
      buyerEmail: 'old@example.com',
      reference: 'REF-OLD',
      transactionId: 'TRX-OLD',
      paidAt: now - 9 * 24 * 60 * 60 * 1000,
    },
    now
  );

  const all = filterAndSearchUnclaimedRows([oldRow, todayRow, threeDaysRow], {
    query: '',
    dateFilter: 'all',
    nowMs: now,
  });
  assert.deepEqual(
    all.map((r) => r.id),
    ['p_today', 'p_3d', 'p_old']
  );

  const todayOnly = filterAndSearchUnclaimedRows(all, {
    query: '',
    dateFilter: 'today',
    nowMs: now,
  });
  assert.deepEqual(
    todayOnly.map((r) => r.id),
    ['p_today']
  );

  const older7d = filterAndSearchUnclaimedRows(all, {
    query: '',
    dateFilter: 'older_7d',
    nowMs: now,
  });
  assert.deepEqual(
    older7d.map((r) => r.id),
    ['p_old']
  );

  assert.deepEqual(
    filterAndSearchUnclaimedRows(all, { query: 'trx-3d', dateFilter: 'all', nowMs: now }).map(
      (r) => r.id
    ),
    ['p_3d']
  );
  assert.deepEqual(
    filterAndSearchUnclaimedRows(all, { query: '0193333', dateFilter: 'all', nowMs: now }).map(
      (r) => r.id
    ),
    ['p_old']
  );
  assert.deepEqual(
    filterAndSearchUnclaimedRows(all, { query: 'today@example.com', dateFilter: 'all', nowMs: now }).map(
      (r) => r.id
    ),
    ['p_today']
  );
});
