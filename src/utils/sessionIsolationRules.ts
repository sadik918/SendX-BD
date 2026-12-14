// =============================================================================
// Pure Per-Portal & Per-Tab Session Isolation, Device Parsing & Login History
// Helpers (Zero External Dependencies — Browser & Node Test Safe)
// =============================================================================

import type { UserSessionRecord } from '../types/models';
import { isSessionIdleExpired, parseDeviceBrowserSummary } from './prompt11Rules';

export type AuthPortalScope = 'merchant' | 'admin';

export const FIREBASE_PORTAL_APP_NAMES: Readonly<Record<AuthPortalScope, string>> = {
  merchant: 'sendx-merchant',
  admin: 'sendx-admin',
};

export const PORTAL_SESSION_STORAGE_KEYS: Readonly<Record<AuthPortalScope, string>> = {
  merchant: 'sendx_session_id_merchant',
  admin: 'sendx_session_id_admin',
};

export const PORTAL_TAB_STORAGE_KEYS: Readonly<Record<AuthPortalScope, readonly string[]>> = {
  merchant: [
    'sendx_session_id_merchant',
    'sendx_customer_tab',
    'sendx_merchant_next',
    'sendx_merchant_auth_email',
    'sendx_view',
  ],
  admin: [
    'sendx_session_id_admin',
    'sendx_admin_tab',
    'sendx_admin_next',
    'sendx_admin_auth_email',
  ],
};

export const SESSION_REVOKED_WINDOW_EVENT = 'sendx:session-revoked';

export function resolveAuthPortalScopeFromPath(pathname: string): AuthPortalScope {
  const normalized = (pathname || '/').trim().toLowerCase();
  if (
    normalized === '/admin' ||
    normalized.startsWith('/admin/') ||
    normalized === '/setup' ||
    normalized.startsWith('/setup/')
  ) {
    return 'admin';
  }
  // Tenant-prefixed admin routes: /t/:slug/admin or /t/:slug/admin/*
  const tenantAdminMatch = /^\/t\/[a-z0-9-]+\/admin(?:\/|$)/.test(normalized);
  if (tenantAdminMatch) {
    return 'admin';
  }
  return 'merchant';
}

export function getPortalFirebaseAppName(portal: AuthPortalScope): string {
  return FIREBASE_PORTAL_APP_NAMES[portal];
}

export function getPortalSessionStorageKey(portal: AuthPortalScope): string {
  return PORTAL_SESSION_STORAGE_KEYS[portal];
}

export interface ParsedDeviceDetails {
  deviceLabel: string;
  browser: string;
  os: string;
  deviceType: 'mobile' | 'tablet' | 'desktop';
  fingerprintKey: string;
}

export function parseDeviceDetails(userAgent: string | null | undefined): ParsedDeviceDetails {
  const ua = (userAgent ?? '').trim();
  const deviceLabel = parseDeviceBrowserSummary(ua);

  const browser = !ua
    ? 'Unknown'
    : /Edg\//i.test(ua)
      ? 'Edge'
      : /OPR\/|Opera/i.test(ua)
        ? 'Opera'
        : /Chrome\//i.test(ua) && !/Chromium/i.test(ua)
          ? 'Chrome'
          : /Firefox\//i.test(ua)
            ? 'Firefox'
            : /Safari\//i.test(ua) && !/Chrome/i.test(ua)
              ? 'Safari'
              : 'Browser';

  const os = !ua
    ? 'Unknown'
    : /Android/i.test(ua)
      ? 'Android'
      : /iPhone|iPad|iPod/i.test(ua)
        ? 'iOS'
        : /Windows/i.test(ua)
          ? 'Windows'
          : /Mac OS X|Macintosh/i.test(ua)
            ? 'macOS'
            : /Linux/i.test(ua)
              ? 'Linux'
              : 'OS';

  const deviceType: 'mobile' | 'tablet' | 'desktop' = /iPad|Tablet/i.test(ua)
    ? 'tablet'
    : /Mobile|Android|iPhone|iPod/i.test(ua)
      ? 'mobile'
      : 'desktop';

  const fingerprintKey = `${browser.toLowerCase()}|${os.toLowerCase()}|${deviceType}`;
  return {
    deviceLabel,
    browser,
    os,
    deviceType,
    fingerprintKey,
  };
}

function cleanLocationSegment(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let value = raw.trim();
  if (!value) return '';
  try {
    value = decodeURIComponent(value);
  } catch {
    // keep raw if not URI-encoded
  }
  return value
    .replace(/[<>\r\n\t]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48);
}

export function extractLocationSummary(
  headers: Record<string, string | string[] | undefined>
): string | null {
  const pick = (names: string[]): string => {
    for (const name of names) {
      const val = headers[name] ?? headers[name.toLowerCase()];
      const first = Array.isArray(val) ? val[0] : val;
      const cleaned = cleanLocationSegment(first);
      if (cleaned && cleaned.toLowerCase() !== 'unknown' && cleaned !== 'XX') {
        return cleaned;
      }
    }
    return '';
  };

  const city = pick(['cf-ipcity', 'x-vercel-ip-city', 'x-appengine-city', 'x-geo-city']);
  const country = pick(['cf-ipcountry', 'x-vercel-ip-country', 'x-appengine-country', 'x-geo-country']);

  if (city && country) return `${city}, ${country}`;
  if (city) return city;
  if (country) return country;
  return null;
}

export interface PriorSessionFingerprint {
  deviceFingerprint?: string | null;
  deviceLabel?: string | null;
  maskedIp?: string | null;
}

/**
 * Returns true if the account already has at least one prior login record
 * AND neither the device fingerprint/label nor the masked IP matches any prior record.
 * First-ever login for a brand-new account returns false to avoid false alarms.
 */
export function detectNewDeviceLogin(
  priorSessions: readonly PriorSessionFingerprint[],
  incoming: {
    deviceFingerprint: string;
    deviceLabel: string;
    maskedIp: string;
  }
): boolean {
  if (!priorSessions || priorSessions.length === 0) return false;
  const incomingFp = incoming.deviceFingerprint.trim().toLowerCase();
  const incomingLabel = incoming.deviceLabel.trim().toLowerCase();
  const incomingIp = incoming.maskedIp.trim().toLowerCase();

  for (const prev of priorSessions) {
    const prevFp = (prev.deviceFingerprint ?? '').trim().toLowerCase();
    const prevLabel = (prev.deviceLabel ?? '').trim().toLowerCase();
    const prevIp = (prev.maskedIp ?? '').trim().toLowerCase();

    if (incomingFp && prevFp && incomingFp === prevFp) {
      return false;
    }
    if (incomingLabel && prevLabel && incomingLabel === prevLabel && incomingIp && prevIp && incomingIp === prevIp) {
      return false;
    }
  }
  return true;
}

export function partitionSessionsAndHistory(params: {
  records: readonly UserSessionRecord[];
  currentSessionId: string;
  nowMs: number;
  merchantIdleTimeoutHours: number;
  adminIdleTimeoutHours: number;
  maxHistory?: number;
}): {
  activeSessions: UserSessionRecord[];
  loginHistory: UserSessionRecord[];
} {
  const {
    records,
    currentSessionId,
    nowMs,
    merchantIdleTimeoutHours,
    adminIdleTimeoutHours,
    maxHistory = 40,
  } = params;

  const activeSessions: UserSessionRecord[] = [];
  const loginHistory: UserSessionRecord[] = [];

  for (const rec of records) {
    const portal: AuthPortalScope = rec.portal === 'admin' ? 'admin' : 'merchant';
    const idleHours = portal === 'admin' ? adminIdleTimeoutHours : merchantIdleTimeoutHours;
    const isRevoked = typeof rec.revokedAtMs === 'number' && rec.revokedAtMs > 0;
    const isExpired = !isRevoked && isSessionIdleExpired(rec.lastActiveAtMs, idleHours, nowMs);
    const status: 'active' | 'revoked' | 'expired' = isRevoked
      ? 'revoked'
      : isExpired
        ? 'expired'
        : 'active';

    const enriched: UserSessionRecord = {
      ...rec,
      portal,
      status,
      isCurrent: Boolean(currentSessionId && rec.id === currentSessionId),
    };

    loginHistory.push(enriched);
    if (status === 'active') {
      activeSessions.push(enriched);
    }
  }

  activeSessions.sort((a, b) => {
    if (a.isCurrent && !b.isCurrent) return -1;
    if (!a.isCurrent && b.isCurrent) return 1;
    return b.lastActiveAtMs - a.lastActiveAtMs;
  });

  loginHistory.sort((a, b) => b.createdAtMs - a.createdAtMs);

  return {
    activeSessions,
    loginHistory: loginHistory.slice(0, maxHistory),
  };
}
