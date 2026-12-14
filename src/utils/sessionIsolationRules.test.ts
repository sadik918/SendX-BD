import assert from 'node:assert/strict';
import test from 'node:test';
import type { UserSessionRecord } from '../types/models';
import {
  FIREBASE_PORTAL_APP_NAMES,
  PORTAL_SESSION_STORAGE_KEYS,
  PORTAL_TAB_STORAGE_KEYS,
  detectNewDeviceLogin,
  extractLocationSummary,
  getPortalFirebaseAppName,
  getPortalSessionStorageKey,
  parseDeviceDetails,
  partitionSessionsAndHistory,
  resolveAuthPortalScopeFromPath,
} from './sessionIsolationRules';

test('portal Firebase app names and storage keys never overlap between merchant and admin', () => {
  assert.notEqual(FIREBASE_PORTAL_APP_NAMES.merchant, FIREBASE_PORTAL_APP_NAMES.admin);
  assert.equal(getPortalFirebaseAppName('merchant'), 'sendx-merchant');
  assert.equal(getPortalFirebaseAppName('admin'), 'sendx-admin');

  assert.notEqual(PORTAL_SESSION_STORAGE_KEYS.merchant, PORTAL_SESSION_STORAGE_KEYS.admin);
  assert.equal(getPortalSessionStorageKey('merchant'), 'sendx_session_id_merchant');
  assert.equal(getPortalSessionStorageKey('admin'), 'sendx_session_id_admin');

  const merchantSet = new Set(PORTAL_TAB_STORAGE_KEYS.merchant);
  for (const adminKey of PORTAL_TAB_STORAGE_KEYS.admin) {
    assert.equal(
      merchantSet.has(adminKey),
      false,
      `Admin tab key "${adminKey}" must not overlap with merchant tab keys`
    );
  }
});

test('resolveAuthPortalScopeFromPath cleanly routes merchant vs admin paths including tenant prefixes', () => {
  assert.equal(resolveAuthPortalScopeFromPath('/'), 'merchant');
  assert.equal(resolveAuthPortalScopeFromPath('/login'), 'merchant');
  assert.equal(resolveAuthPortalScopeFromPath('/login?mode=register'), 'merchant');
  assert.equal(resolveAuthPortalScopeFromPath('/dashboard'), 'merchant');
  assert.equal(resolveAuthPortalScopeFromPath('/t/acme-shop/login'), 'merchant');
  assert.equal(resolveAuthPortalScopeFromPath('/t/acme-shop'), 'merchant');

  assert.equal(resolveAuthPortalScopeFromPath('/admin'), 'admin');
  assert.equal(resolveAuthPortalScopeFromPath('/admin/customers'), 'admin');
  assert.equal(resolveAuthPortalScopeFromPath('/ADMIN/reports'), 'admin');
  assert.equal(resolveAuthPortalScopeFromPath('/setup/token123'), 'admin');
  assert.equal(resolveAuthPortalScopeFromPath('/t/acme-shop/admin'), 'admin');
  assert.equal(resolveAuthPortalScopeFromPath('/t/acme-shop/admin/payments'), 'admin');
});

test('parseDeviceDetails identifies browser, OS, deviceType, and stable fingerprintKey', () => {
  const winChrome = parseDeviceDetails(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
  );
  assert.equal(winChrome.browser, 'Chrome');
  assert.equal(winChrome.os, 'Windows');
  assert.equal(winChrome.deviceType, 'desktop');
  assert.equal(winChrome.fingerprintKey, 'chrome|windows|desktop');

  const iosSafari = parseDeviceDetails(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
  );
  assert.equal(iosSafari.browser, 'Safari');
  assert.equal(iosSafari.os, 'iOS');
  assert.equal(iosSafari.deviceType, 'mobile');
  assert.equal(iosSafari.fingerprintKey, 'safari|ios|mobile');

  const androidFirefox = parseDeviceDetails(
    'Mozilla/5.0 (Android 14; Mobile; rv:128.0) Gecko/128.0 Firefox/128.0'
  );
  assert.equal(androidFirefox.browser, 'Firefox');
  assert.equal(androidFirefox.os, 'Android');
  assert.equal(androidFirefox.deviceType, 'mobile');

  const macEdge = parseDeviceDetails(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0'
  );
  assert.equal(macEdge.browser, 'Edge');
  assert.equal(macEdge.os, 'macOS');
  assert.equal(macEdge.deviceType, 'desktop');

  const ipad = parseDeviceDetails(
    'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
  );
  assert.equal(ipad.deviceType, 'tablet');

  const empty = parseDeviceDetails('');
  assert.equal(empty.browser, 'Unknown');
  assert.equal(empty.os, 'Unknown');
  assert.equal(empty.deviceType, 'desktop');
});

test('extractLocationSummary decodes city/country headers and strips unsafe characters', () => {
  assert.equal(
    extractLocationSummary({ 'cf-ipcity': 'Dhaka', 'cf-ipcountry': 'BD' }),
    'Dhaka, BD'
  );
  assert.equal(
    extractLocationSummary({ 'x-vercel-ip-city': 'Chattogram%20Division', 'x-vercel-ip-country': 'BD' }),
    'Chattogram Division, BD'
  );
  assert.equal(extractLocationSummary({ 'cf-ipcountry': 'BD' }), 'BD');
  assert.equal(extractLocationSummary({ 'cf-ipcity': 'unknown', 'cf-ipcountry': 'XX' }), null);
  assert.equal(extractLocationSummary({}), null);
  assert.equal(
    extractLocationSummary({ 'cf-ipcity': '<b>Dhaka</b>\r\n', 'cf-ipcountry': 'BD' }),
    'bDhaka/b, BD'
  );
});

test('detectNewDeviceLogin avoids false alarm on first login and flags unseen browser+OS+IP', () => {
  // Brand-new account with zero prior logins should NOT trigger a new-device alert
  assert.equal(
    detectNewDeviceLogin([], {
      deviceFingerprint: 'chrome|windows|desktop',
      deviceLabel: 'Chrome · Windows',
      maskedIp: '103.4.145.*',
    }),
    false
  );

  const prior = [
    {
      deviceFingerprint: 'chrome|windows|desktop',
      deviceLabel: 'Chrome · Windows',
      maskedIp: '103.4.145.*',
    },
  ];

  // Same device fingerprint -> known device
  assert.equal(
    detectNewDeviceLogin(prior, {
      deviceFingerprint: 'chrome|windows|desktop',
      deviceLabel: 'Chrome · Windows',
      maskedIp: '103.4.146.*',
    }),
    false
  );

  // Legacy prior record without deviceFingerprint but matching label + IP -> known device
  assert.equal(
    detectNewDeviceLogin(
      [{ deviceLabel: 'Safari · iOS', maskedIp: '103.4.145.*' }],
      {
        deviceFingerprint: 'safari|ios|mobile',
        deviceLabel: 'Safari · iOS',
        maskedIp: '103.4.145.*',
      }
    ),
    false
  );

  // Unseen device + IP -> new device alert!
  assert.equal(
    detectNewDeviceLogin(prior, {
      deviceFingerprint: 'safari|ios|mobile',
      deviceLabel: 'Safari · iOS',
      maskedIp: '118.179.22.*',
    }),
    true
  );
});

test('partitionSessionsAndHistory separates active, revoked, and expired sessions and sorts properly', () => {
  const now = 1_750_000_000_000;
  const hour = 60 * 60 * 1000;
  const records: UserSessionRecord[] = [
    {
      id: 'sess-other-active',
      uid: 'u1',
      portal: 'merchant',
      deviceLabel: 'Firefox · Linux',
      maskedIp: '103.1.2.*',
      createdAtMs: now - 3 * hour,
      lastActiveAtMs: now - 1 * hour,
      revokedAtMs: null,
      totpVerified: false,
    },
    {
      id: 'sess-current',
      uid: 'u1',
      portal: 'merchant',
      deviceLabel: 'Chrome · Windows',
      maskedIp: '103.1.2.*',
      createdAtMs: now - 5 * hour,
      lastActiveAtMs: now - 2 * hour,
      revokedAtMs: null,
      totpVerified: false,
    },
    {
      id: 'sess-revoked',
      uid: 'u1',
      portal: 'merchant',
      deviceLabel: 'Safari · iOS',
      maskedIp: '118.1.2.*',
      createdAtMs: now - 1 * hour,
      lastActiveAtMs: now - 1 * hour,
      revokedAtMs: now - 30 * 60 * 1000,
      totpVerified: false,
    },
    {
      id: 'sess-admin-expired',
      uid: 'u1',
      portal: 'admin',
      deviceLabel: 'Edge · macOS',
      maskedIp: '103.9.9.*',
      createdAtMs: now - 48 * hour,
      lastActiveAtMs: now - 30 * hour, // > 24h admin idle timeout
      revokedAtMs: null,
      totpVerified: false,
    },
  ];

  const { activeSessions, loginHistory } = partitionSessionsAndHistory({
    records,
    currentSessionId: 'sess-current',
    nowMs: now,
    merchantIdleTimeoutHours: 168,
    adminIdleTimeoutHours: 24,
    maxHistory: 3,
  });

  // Only the 2 active non-expired sessions appear in activeSessions, with current session first
  assert.equal(activeSessions.length, 2);
  assert.equal(activeSessions[0].id, 'sess-current');
  assert.equal(activeSessions[0].isCurrent, true);
  assert.equal(activeSessions[0].status, 'active');
  assert.equal(activeSessions[1].id, 'sess-other-active');
  assert.equal(activeSessions[1].isCurrent, false);

  // loginHistory is sorted newest-first by createdAtMs and capped at maxHistory (3)
  assert.equal(loginHistory.length, 3);
  assert.equal(loginHistory[0].id, 'sess-revoked');
  assert.equal(loginHistory[0].status, 'revoked');
  assert.equal(loginHistory[1].id, 'sess-other-active');
  assert.equal(loginHistory[1].status, 'active');
  assert.equal(loginHistory[2].id, 'sess-current');
  assert.equal(loginHistory[2].isCurrent, true);

  // With larger maxHistory, admin idle-expired session is marked 'expired'
  const full = partitionSessionsAndHistory({
    records,
    currentSessionId: 'sess-current',
    nowMs: now,
    merchantIdleTimeoutHours: 168,
    adminIdleTimeoutHours: 24,
    maxHistory: 10,
  });
  const expired = full.loginHistory.find((r) => r.id === 'sess-admin-expired');
  assert.equal(expired?.status, 'expired');
});
