import test from 'node:test';
import assert from 'node:assert/strict';
import {
  enforcePlatformAbuseFloor,
  evaluateCustomerLimit,
  evaluateEditionMigrationEligibility,
  evaluateLicenceExpiryAndGrace,
  evaluateMonthlySmsCap,
  evaluatePhoneLimit,
  evaluateSupportAccessWindow,
  evaluateTenantBoundary,
  evaluateTenantSoftDeleteWindow,
  evaluateWebsiteLimit,
  GRACE_WINDOW_MS,
  TENANT_SOFT_DELETE_MS,
} from './prompt13Rules';
import { DEFAULT_GLOBAL_ABUSE_SETTINGS } from './prompt08Rules';
import { resolvePortalFromLocation } from './portalRules';
import { evaluateDeviceLicenceForClaim } from './prompt04Rules';

test('customer, phone, website, and monthly SMS cap evaluators enforce limits cleanly without deleting lowered records', () => {
  assert.equal(
    evaluateCustomerLimit({ maxCustomers: 0, currentCustomerCount: 999 }).allowed,
    true
  );
  const custBlocked = evaluateCustomerLimit({
    maxCustomers: 10,
    currentCustomerCount: 12,
    supportContact: '01700000000',
  });
  assert.equal(custBlocked.allowed, false);
  assert.equal(custBlocked.errorCode, 'LICENCE_CUSTOMER_LIMIT_REACHED');
  assert.ok(custBlocked.messageBn?.includes('১২') || custBlocked.messageBn?.includes('12'));

  assert.equal(evaluatePhoneLimit({ allowedPhones: 2, currentPhoneCount: 1 }).allowed, true);
  assert.equal(evaluatePhoneLimit({ allowedPhones: 2, currentPhoneCount: 2 }).allowed, false);

  assert.equal(
    evaluateWebsiteLimit({ maxWebsitesPerCustomer: 3, currentWebsiteCount: 3 }).allowed,
    false
  );
  assert.equal(
    evaluateWebsiteLimit({ maxWebsitesPerCustomer: 0, currentWebsiteCount: 100 }).allowed,
    true
  );

  assert.equal(
    evaluateMonthlySmsCap({
      monthlySmsCap: 1000,
      currentMonthSentOrQueuedParts: 950,
      incomingParts: 50,
    }).allowed,
    true
  );
  const capHit = evaluateMonthlySmsCap({
    monthlySmsCap: 1000,
    currentMonthSentOrQueuedParts: 950,
    incomingParts: 51,
  });
  assert.equal(capHit.allowed, false);
  assert.equal(capHit.errorCode, 'LICENCE_MONTHLY_SMS_CAP_REACHED');
});

test('licence expiry warnings (14/7/1 days), 7-day grace window (OTP/alert allowed), and post-grace pause work accurately', () => {
  const now = Date.UTC(2026, 6, 15, 12, 0, 0);
  const day = 24 * 60 * 60 * 1000;

  // Platform owner has NO limits or expiry
  const platform = evaluateLicenceExpiryAndGrace({ isPlatformOwner: true, licence: null, nowMs: now });
  assert.equal(platform.phase, 'platform_unlimited');
  assert.equal(platform.allowCampaignSends, true);

  // 14-day warning
  const w14 = evaluateLicenceExpiryAndGrace({
    licence: { status: 'active', isLifetime: false, expiresAtMs: now + 10 * day },
    nowMs: now,
  });
  assert.equal(w14.warningTier, '14d');
  assert.equal(w14.allowCampaignSends, true);

  // 7-day warning
  const w7 = evaluateLicenceExpiryAndGrace({
    licence: { status: 'active', isLifetime: false, expiresAtMs: now + 5 * day },
    nowMs: now,
  });
  assert.equal(w7.warningTier, '7d');

  // 1-day warning
  const w1 = evaluateLicenceExpiryAndGrace({
    licence: { status: 'active', isLifetime: false, expiresAtMs: now + 12 * 60 * 60 * 1000 },
    nowMs: now,
  });
  assert.equal(w1.warningTier, '1d');

  // Expired by 2 days -> inside 7-day grace window
  const grace = evaluateLicenceExpiryAndGrace({
    licence: { status: 'active', isLifetime: false, expiresAtMs: now - 2 * day },
    nowMs: now,
  });
  assert.equal(grace.phase, 'grace_window');
  assert.equal(grace.allowNewRegistrations, false);
  assert.equal(grace.allowNewPurchases, false);
  assert.equal(grace.allowCampaignSends, false);
  assert.equal(grace.allowOtpAndAlertSends, true);
  assert.equal(grace.allowDataViewAndExport, true);

  // Expired beyond 7 days -> full pause
  const paused = evaluateLicenceExpiryAndGrace({
    licence: { status: 'active', isLifetime: false, expiresAtMs: now - GRACE_WINDOW_MS - 1000 },
    nowMs: now,
  });
  assert.equal(paused.phase, 'expired_paused');
  assert.equal(paused.allowOtpAndAlertSends, false);
  assert.equal(paused.allowDataViewAndExport, true);

  // Suspended tenant -> full pause, data viewable
  const susp = evaluateLicenceExpiryAndGrace({
    tenantStatus: 'suspended',
    suspendedReasonBn: 'বকেয়া লাইসেন্স ফি',
    licence: { status: 'active', isLifetime: true, expiresAtMs: null },
    nowMs: now,
  });
  assert.equal(susp.phase, 'tenant_suspended');
  assert.equal(susp.allowCampaignSends, false);
  assert.equal(susp.allowOtpAndAlertSends, false);
  assert.equal(susp.allowDataViewAndExport, true);
});

test('edition downgrade blocked when customers exist; upgrade always allowed', () => {
  assert.equal(
    evaluateEditionMigrationEligibility({
      fromEdition: 'single_user',
      toEdition: 'provider',
      existingCustomerCount: 0,
    }).ok,
    true
  );
  const blocked = evaluateEditionMigrationEligibility({
    fromEdition: 'provider',
    toEdition: 'single_user',
    existingCustomerCount: 3,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.errorCode, 'DOWNGRADE_BLOCKED_CUSTOMERS_EXIST');

  assert.equal(
    evaluateEditionMigrationEligibility({
      fromEdition: 'provider',
      toEdition: 'single_user',
      existingCustomerCount: 0,
    }).ok,
    true
  );
});

test('platform abuse floor enforces blocked words union and prevents tenant loosening', () => {
  const floor = {
    ...DEFAULT_GLOBAL_ABUSE_SETTINGS,
    defaultMaxCampaignPartsPerDay: 5000,
    defaultMaxOtpPartsPerDay: 2000,
    minAccountAgeDays: 7,
    newCustomerApprovalEnabled: true,
    blockedWords: ['জুয়া', 'বাজি'],
  };

  const loosenedAttempt = enforcePlatformAbuseFloor(floor, {
    defaultMaxCampaignPartsPerDay: 99999,
    defaultMaxOtpPartsPerDay: 1000, // tighter
    minAccountAgeDays: 1, // weaker than floor 7
    newCustomerApprovalEnabled: false,
    blockedWords: ['স্প্যাম'],
  });

  assert.equal(loosenedAttempt.defaultMaxCampaignPartsPerDay, 5000);
  assert.equal(loosenedAttempt.defaultMaxOtpPartsPerDay, 1000);
  assert.equal(loosenedAttempt.minAccountAgeDays, 7);
  assert.equal(loosenedAttempt.newCustomerApprovalEnabled, true);
  assert.deepEqual(loosenedAttempt.blockedWords.sort(), ['জুয়া', 'বাজি', 'স্প্যাম'].sort());
});

test('support-access window, 30-day soft delete, and strict tenant boundary checks', () => {
  const now = 1_700_000_000_000;
  assert.equal(evaluateSupportAccessWindow(null, now).active, false);
  assert.equal(
    evaluateSupportAccessWindow({ enabled: true, expiresAtMs: now - 1000 }, now).active,
    false
  );
  const activeGrant = evaluateSupportAccessWindow({ enabled: true, expiresAtMs: now + 3_600_000 }, now);
  assert.equal(activeGrant.active, true);

  const softDel = evaluateTenantSoftDeleteWindow(
    { status: 'deleted', deletedAtMs: now, purgeAfterMs: now + TENANT_SOFT_DELETE_MS },
    now + 5 * 24 * 60 * 60 * 1000
  );
  assert.equal(softDel.canRestore, true);
  assert.equal(softDel.canPurgePermanently, false);

  const readyPurge = evaluateTenantSoftDeleteWindow(
    { status: 'deleted', deletedAtMs: now, purgeAfterMs: now + TENANT_SOFT_DELETE_MS },
    now + TENANT_SOFT_DELETE_MS + 1000
  );
  assert.equal(readyPurge.canRestore, false);
  assert.equal(readyPurge.canPurgePermanently, true);

  assert.equal(evaluateTenantBoundary(null, '').allowed, true);
  assert.equal(evaluateTenantBoundary('platform', undefined).allowed, true);
  assert.equal(evaluateTenantBoundary('tnt_1', 'tnt_1').allowed, true);
  assert.equal(evaluateTenantBoundary('tnt_1', 'tnt_2').allowed, false);
  assert.equal(evaluateTenantBoundary('tnt_1', null).allowed, false);
  assert.equal(evaluateTenantBoundary(null, 'tnt_1').allowed, false);
});

test('portal routing and gateway licence claim reflect tenant prefix, setup route, and provider edition', () => {
  const tenantAdmin = resolvePortalFromLocation('/t/green-sms/admin/providers');
  assert.equal(tenantAdmin.tenantSlug, 'green-sms');
  assert.equal(tenantAdmin.portal, 'admin');
  assert.equal(tenantAdmin.adminTab, 'providers');

  const setup = resolvePortalFromLocation('/setup/tok_abc123');
  assert.equal(setup.portal, 'setup');
  assert.equal(setup.setupToken, 'tok_abc123');

  const claim = evaluateDeviceLicenceForClaim({
    licenceId: 'lic_1',
    deviceFingerprint: 'fp_1',
    licence: {
      edition: 'provider',
      status: 'active',
      isLifetime: true,
      expiresAtMs: null,
      boundDomain: 'sms.partner.bd',
      allowedPhones: 3,
      boundPhones: [{ fingerprint: 'fp_1', deviceName: 'Phone 1', deviceUid: 'gw_1', boundAtIso: '2026-12-01' }],
    },
  });
  assert.equal(claim.allowed, true);
  assert.equal(claim.licencePayload?.edition, 'provider');
});
