import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ACCENT_PRESET,
  REMOTE_COMMAND_TIMEOUT_MS,
  evaluateDeviceLicenceForClaim,
  evaluateLicenceActivation,
  evaluateSingleUserSendGate,
  getEffectiveLicenceStatus,
  getEffectiveRemoteCommandStatus,
  isValidLicenceDomain,
  maskLicenceKey,
  maskPhoneNumberForLog,
  normalizeLicenceDomain,
  resolveAccentPreset,
  validateBrandLogoValue,
} from './prompt04Rules';

test('normalizeLicenceDomain strips scheme, www., and trailing slash only', () => {
  assert.equal(normalizeLicenceDomain('https://www.MyShopBD.com/'), 'myshopbd.com');
  assert.equal(normalizeLicenceDomain('http://myshopbd.com///'), 'myshopbd.com');
  assert.equal(normalizeLicenceDomain('www.sms.example.com'), 'sms.example.com');
  assert.equal(normalizeLicenceDomain('sub.example.com'), 'sub.example.com');
  assert.equal(isValidLicenceDomain('www.example.com'), true);
  assert.equal(isValidLicenceDomain('not a domain'), false);
});

test('maskLicenceKey reveals only first 6 and last 4 characters', () => {
  const masked = maskLicenceKey('SXBLIC_A1B2C3D4E5F6G7H89Z1Q');
  assert.equal(masked, 'SXBLIC••••••9Z1Q');
  assert.equal(masked.includes('A1B2C3'), false);
});

test('evaluateLicenceActivation handles valid, idempotent, already_bound, domain_mismatch, expired, revoked, invalid_key', () => {
  const now = 1_700_000_000_000;
  const baseLicence = {
    status: 'active' as const,
    isLifetime: false,
    expiresAtMs: now + 86_400_000,
    boundDomain: 'shop.example.com',
    allowedPhones: 1,
    boundPhones: [],
  };

  // invalid key
  const inv = evaluateLicenceActivation({
    licence: null,
    domain: 'shop.example.com',
    deviceFingerprint: 'fp_1',
    nowMs: now,
  });
  assert.equal(inv.ok, false);
  if (!inv.ok) assert.equal(inv.errorCode, 'invalid_key');

  // valid first activation (with www. + trailing slash normalization)
  const ok1 = evaluateLicenceActivation({
    licence: baseLicence,
    domain: 'https://www.shop.example.com/',
    deviceFingerprint: 'fp_1',
    nowMs: now,
  });
  assert.equal(ok1.ok, true);
  if (ok1.ok) assert.equal(ok1.alreadyBoundToSamePhone, false);

  // domain mismatch (different subdomain)
  const badDom = evaluateLicenceActivation({
    licence: baseLicence,
    domain: 'other.example.com',
    deviceFingerprint: 'fp_1',
    nowMs: now,
  });
  assert.equal(badDom.ok, false);
  if (!badDom.ok) assert.equal(badDom.errorCode, 'domain_mismatch');

  // bound licence: same fingerprint succeeds idempotently, second phone fails with already_bound
  const boundLicence = {
    ...baseLicence,
    boundPhones: [{ fingerprint: 'fp_1', deviceName: 'Phone 1', deviceUid: 'u1', boundAtIso: new Date(now).toISOString() }],
  };
  const samePhone = evaluateLicenceActivation({
    licence: boundLicence,
    domain: 'shop.example.com',
    deviceFingerprint: 'fp_1',
    nowMs: now,
  });
  assert.equal(samePhone.ok, true);
  if (samePhone.ok) assert.equal(samePhone.alreadyBoundToSamePhone, true);

  const secondPhone = evaluateLicenceActivation({
    licence: boundLicence,
    domain: 'shop.example.com',
    deviceFingerprint: 'fp_2',
    nowMs: now,
  });
  assert.equal(secondPhone.ok, false);
  if (!secondPhone.ok) assert.equal(secondPhone.errorCode, 'already_bound');

  // expired
  const exp = evaluateLicenceActivation({
    licence: { ...baseLicence, expiresAtMs: now - 1000 },
    domain: 'shop.example.com',
    deviceFingerprint: 'fp_1',
    nowMs: now,
  });
  assert.equal(exp.ok, false);
  if (!exp.ok) assert.equal(exp.errorCode, 'expired');

  // revoked
  const rev = evaluateLicenceActivation({
    licence: { ...baseLicence, status: 'revoked' },
    domain: 'shop.example.com',
    deviceFingerprint: 'fp_1',
    nowMs: now,
  });
  assert.equal(rev.ok, false);
  if (!rev.ok) assert.equal(rev.errorCode, 'revoked');
});

test('evaluateDeviceLicenceForClaim leaves unlicensed owner phone completely unaffected', () => {
  const res = evaluateDeviceLicenceForClaim({
    licenceId: null,
    deviceFingerprint: null,
    licence: null,
  });
  assert.equal(res.allowed, true);
  assert.equal(res.licencePayload, undefined);

  // Revoked bound phone is blocked
  const now = 1_700_000_000_000;
  const blocked = evaluateDeviceLicenceForClaim({
    licenceId: 'lic_1',
    deviceFingerprint: 'fp_1',
    licence: {
      status: 'revoked',
      isLifetime: true,
      expiresAtMs: null,
      boundDomain: 'shop.com',
      allowedPhones: 1,
      boundPhones: [{ fingerprint: 'fp_1', deviceName: 'P1', deviceUid: 'u1', boundAtIso: '' }],
    },
    nowMs: now,
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.errorCode, 'LICENCE_REVOKED');

  // Reset binding blocks old phone immediately
  const resetBlocked = evaluateDeviceLicenceForClaim({
    licenceId: 'lic_1',
    deviceFingerprint: 'fp_old',
    licence: {
      status: 'active',
      isLifetime: true,
      expiresAtMs: null,
      boundDomain: 'shop.com',
      allowedPhones: 1,
      boundPhones: [],
    },
    nowMs: now,
  });
  assert.equal(resetBlocked.allowed, false);
  assert.equal(resetBlocked.errorCode, 'LICENCE_UNBOUND');
});

test('branding presets and logo validation reject unsafe SVG/script URLs', () => {
  assert.equal(resolveAccentPreset('#UNKNOWN').primary, DEFAULT_ACCENT_PRESET.primary);
  assert.equal(resolveAccentPreset('#1E3A5F').id, 'royal-navy');
  assert.equal(validateBrandLogoValue('data:image/png;base64,iVBORw0KGgo=').valid, true);
  assert.equal(validateBrandLogoValue('data:image/svg+xml;base64,PHN2Zz4=').valid, false);
  assert.equal(validateBrandLogoValue('javascript:alert(1)').valid, false);
});

test('remote command timeout triggers at 10 minutes and masks recipient phone', () => {
  const start = 1_700_000_000_000;
  assert.equal(
    getEffectiveRemoteCommandStatus({
      status: 'sent',
      createdAtMs: start,
      sentAtMs: start,
      nowMs: start + REMOTE_COMMAND_TIMEOUT_MS - 1000,
    }),
    'sent'
  );
  assert.equal(
    getEffectiveRemoteCommandStatus({
      status: 'sent',
      createdAtMs: start,
      sentAtMs: start,
      nowMs: start + REMOTE_COMMAND_TIMEOUT_MS,
    }),
    'timed_out'
  );
  assert.equal(
    getEffectiveRemoteCommandStatus({
      status: 'completed',
      createdAtMs: start,
      sentAtMs: start,
      nowMs: start + REMOTE_COMMAND_TIMEOUT_MS * 5,
    }),
    'completed'
  );
  assert.equal(maskPhoneNumberForLog('01712345678'), '017••••678');
});

test('Single-User Edition gate skips wallet deduction for owner, blocks non-owners, and enforces bundle hard-stop', () => {
  const nonOwner = evaluateSingleUserSendGate({
    editionMode: 'single_user',
    isOwnerOrAdmin: false,
    hardStopOnEmptyStock: true,
    activePhoneReportedSimsCount: 1,
    activePhoneBundleRemaining: 500,
    simStockRemaining: 500,
    hasManualSimStock: true,
  });
  assert.equal(nonOwner.allowed, false);
  assert.equal(nonOwner.errorCode, 'SINGLE_USER_MODE_ACTIVE');

  const ownerWithStock = evaluateSingleUserSendGate({
    editionMode: 'single_user',
    isOwnerOrAdmin: true,
    hardStopOnEmptyStock: true,
    activePhoneReportedSimsCount: 1,
    activePhoneBundleRemaining: 250,
    simStockRemaining: 0,
    hasManualSimStock: false,
  });
  assert.equal(ownerWithStock.allowed, true);
  assert.equal(ownerWithStock.skipWalletDeduction, true);

  const ownerHardStop = evaluateSingleUserSendGate({
    editionMode: 'single_user',
    isOwnerOrAdmin: true,
    hardStopOnEmptyStock: true,
    activePhoneReportedSimsCount: 1,
    activePhoneBundleRemaining: 0,
    simStockRemaining: 0,
    hasManualSimStock: true,
  });
  assert.equal(ownerHardStop.allowed, false);
  assert.equal(ownerHardStop.errorCode, 'SIM_BUNDLE_EMPTY_HARD_STOP');

  assert.equal(
    getEffectiveLicenceStatus({ status: 'active', isLifetime: true, expiresAtMs: 0 }),
    'active'
  );
});
