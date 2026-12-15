import {
  EmailAuthProvider,
  GoogleAuthProvider,
  linkWithCredential,
  linkWithPopup,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  unlink,
  updatePassword,
  verifyBeforeUpdateEmail,
} from 'firebase/auth';
import { doc, getDoc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import QRCode from 'qrcode';
import {
  getActiveAuthPortal,
  getPortalAuth,
  getPortalDb,
  type AuthPortalScope,
} from '../lib/firebase';
import { getPortalSessionStorageKey } from '../utils/sessionIsolationRules';
import { evaluateAccountLinkState, type LinkedProviderState } from '../utils/authFormRules';
import {
  canUnlinkGoogleProvider,
  isSameEmailCaseInsensitive,
  validateEmailChangeInput,
} from '../utils/checkoutRecoveryRules';
import { checkEmailChangeAvailableApi, syncAccountProvidersApi } from './featureService';
import type {
  AdminHealthPayload,
  DataDeletionRequestRecord,
  LaunchChecklistResult,
  LockedAccountEntry,
  MaintenanceSettings,
  PublicStatusPayload,
  SecuritySettings,
  UserSessionRecord,
} from '../types/models';
import {
  DEFAULT_MAINTENANCE_SETTINGS,
  DEFAULT_SECURITY_SETTINGS,
  normalizeCanonicalUrl,
  normalizePublicStatusPayload,
  sanitizeSecuritySettings,
  type BackupCollectionName,
  type RestoreCollectionPreview,
} from '../utils/prompt11Rules';
import {
  apiFetch,
  ApiUnavailableError,
  getActiveUiLanguage,
  isTestStaticHostingWithoutApi,
} from '../config/apiConfig';
import { getTenantRequestHeaders } from './prompt13Service';

export class LoginLockoutError extends Error {
  readonly code = 'LOGIN_LOCKED';
  readonly retryAfterSec: number;
  readonly lockedUntilMs: number | null;
  readonly messageBn: string;
  readonly messageEn: string;

  constructor(params: {
    messageBn: string;
    messageEn: string;
    retryAfterSec?: number;
    lockedUntilMs?: number | null;
    language?: 'bn' | 'en';
  }) {
    const lang = params.language ?? getActiveUiLanguage();
    super(lang === 'en' ? params.messageEn : params.messageBn);
    this.name = 'LoginLockoutError';
    this.retryAfterSec = Math.max(0, Number(params.retryAfterSec || 0));
    this.lockedUntilMs = typeof params.lockedUntilMs === 'number' ? params.lockedUntilMs : null;
    this.messageBn = params.messageBn;
    this.messageEn = params.messageEn;
  }

  getLocalizedMessage(language?: 'bn' | 'en'): string {
    const lang = language ?? getActiveUiLanguage();
    return lang === 'en' ? this.messageEn : this.messageBn;
  }
}

/**
 * Per-portal, per-tab session ID stored STRICTLY in window.sessionStorage
 * (never localStorage) so different tabs and different portals (/login vs /admin)
 * never share or overwrite each other's x-sendx-session header.
 */
export function getStoredSessionId(portal?: AuthPortalScope): string {
  try {
    const key = getPortalSessionStorageKey(portal ?? getActiveAuthPortal());
    return sessionStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

export function setStoredSessionId(id: string, portal?: AuthPortalScope) {
  try {
    const key = getPortalSessionStorageKey(portal ?? getActiveAuthPortal());
    if (id) {
      sessionStorage.setItem(key, id);
    } else {
      sessionStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
}

async function getAuthHeaders(
  includeJson: boolean = true,
  portal?: AuthPortalScope
): Promise<Record<string, string>> {
  const activePortal = portal ?? getActiveAuthPortal();
  const user = getPortalAuth(activePortal).currentUser;
  if (!user) throw new Error('লগইন সেশন পাওয়া যায়নি।');
  const token = await user.getIdToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    ...getTenantRequestHeaders(),
  };
  const sid = getStoredSessionId(activePortal);
  if (sid) headers['x-sendx-session'] = sid;
  if (includeJson) headers['Content-Type'] = 'application/json';
  return headers;
}

// =============================================================================
// Public Security Config & Maintenance Subscription
// =============================================================================

export interface PublicSecurityClientConfig {
  captchaEnabled: boolean;
  captchaSiteKey: string;
  canonicalUrl: string;
  maintenance: {
    enabled: boolean;
    messageBn: string;
    messageEn: string;
    estimatedEndIso: string | null;
    plannedBannerActive: boolean;
    plannedBannerBn: string;
    plannedBannerEn: string;
    statusPagePublished: boolean;
  };
}

export async function fetchPublicSecurityClientConfig(): Promise<PublicSecurityClientConfig> {
  const res = await apiFetch('/api/public/security-client-config', {
    headers: { ...getTenantRequestHeaders() },
  });
  const data = (await res.json()) as Partial<PublicSecurityClientConfig>;
  return {
    captchaEnabled: Boolean(data.captchaEnabled),
    captchaSiteKey: typeof data.captchaSiteKey === 'string' ? data.captchaSiteKey : '',
    canonicalUrl: normalizeCanonicalUrl(typeof data.canonicalUrl === 'string' ? data.canonicalUrl : ''),
    maintenance: data.maintenance ?? {
      enabled: false,
      messageBn: DEFAULT_MAINTENANCE_SETTINGS.messageBn,
      messageEn: DEFAULT_MAINTENANCE_SETTINGS.messageEn,
      estimatedEndIso: null,
      plannedBannerActive: false,
      plannedBannerBn: '',
      plannedBannerEn: '',
      statusPagePublished: true,
    },
  };
}

export function subscribeMaintenanceSettings(
  onChange: (settings: MaintenanceSettings) => void,
  tenantId: string | null = null
): () => void {
  const portalDb = getPortalDb();
  const ref = tenantId
    ? doc(portalDb, 'tenantSettings', `${tenantId}_maintenance`)
    : doc(portalDb, 'settings', 'maintenance');
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onChange({ ...DEFAULT_MAINTENANCE_SETTINGS });
        return;
      }
      const d = snap.data() as Partial<MaintenanceSettings>;
      onChange({
        enabled: Boolean(d.enabled),
        messageBn:
          typeof d.messageBn === 'string' && d.messageBn.trim()
            ? d.messageBn
            : DEFAULT_MAINTENANCE_SETTINGS.messageBn,
        messageEn:
          typeof d.messageEn === 'string' && d.messageEn.trim()
            ? d.messageEn
            : DEFAULT_MAINTENANCE_SETTINGS.messageEn,
        estimatedEndIso: typeof d.estimatedEndIso === 'string' ? d.estimatedEndIso : null,
        plannedBannerActive: Boolean(d.plannedBannerActive),
        plannedBannerBn: typeof d.plannedBannerBn === 'string' ? d.plannedBannerBn : '',
        plannedBannerEn: typeof d.plannedBannerEn === 'string' ? d.plannedBannerEn : '',
        statusPagePublished: d.statusPagePublished !== false,
        updatedAt: d.updatedAt ?? null,
      });
    },
    () => {
      onChange({ ...DEFAULT_MAINTENANCE_SETTINGS });
    }
  );
}

// =============================================================================
// Login Brute-Force Precheck, Record & Bot Check
// =============================================================================

export async function loginPrecheckApi(params: {
  email: string;
  website?: string;
  formLoadedAtMs?: number;
  captchaToken?: string;
  language?: 'bn' | 'en';
}): Promise<{ ok: boolean; allowed: boolean; message?: string; messageEn?: string }> {
  const lang = params.language ?? getActiveUiLanguage();
  const res = await apiFetch(
    '/api/auth/login-precheck',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getTenantRequestHeaders() },
      body: JSON.stringify({
        email: params.email,
        website: params.website,
        formLoadedAtMs: params.formLoadedAtMs,
        captchaToken: params.captchaToken,
      }),
    },
    lang
  );
  const data = (await res.json()) as {
    ok?: boolean;
    allowed?: boolean;
    errorCode?: string;
    retryAfterSec?: number;
    lockedUntilMs?: number | null;
    message?: string;
    messageEn?: string;
  };
  if (!res.ok || !data.allowed) {
    const defaultBn = 'একাধিকবার ব্যর্থ লগইন চেষ্টার কারণে সাময়িকভাবে বিরতি দেওয়া হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।';
    const defaultEn = 'Too many failed sign-in attempts. Please wait a moment and try again.';
    const messageBn = data.message || defaultBn;
    const messageEn = data.messageEn || defaultEn;
    if (res.status === 429 || data.errorCode === 'LOGIN_LOCKED' || data.errorCode === 'RATE_LIMITED') {
      throw new LoginLockoutError({
        messageBn,
        messageEn,
        retryAfterSec: data.retryAfterSec,
        lockedUntilMs: data.lockedUntilMs ?? null,
        language: lang,
      });
    }
    throw new Error(lang === 'en' ? messageEn : messageBn);
  }
  return { ok: true, allowed: true };
}

export async function botCheckApi(params: {
  website?: string;
  formLoadedAtMs?: number;
  captchaToken?: string;
  language?: 'bn' | 'en';
}): Promise<void> {
  const lang = params.language ?? getActiveUiLanguage();
  const res = await apiFetch(
    '/api/auth/bot-check',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getTenantRequestHeaders() },
      body: JSON.stringify({
        website: params.website,
        formLoadedAtMs: params.formLoadedAtMs,
        captchaToken: params.captchaToken,
      }),
    },
    lang
  );
  const data = (await res.json()) as { ok?: boolean; message?: string; messageEn?: string };
  if (!res.ok || !data.ok) {
    const fallbackBn = 'অনুরোধটি যাচাই করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।';
    const fallbackEn = 'Could not verify the request. Please try again.';
    throw new Error(lang === 'en' ? data.messageEn || fallbackEn : data.message || fallbackBn);
  }
}

export async function recordLoginFailureApi(params: {
  email: string;
  portal: 'merchant' | 'admin';
}): Promise<{
  locked?: boolean;
  retryAfterSec?: number;
  message?: string | null;
  messageEn?: string | null;
}> {
  try {
    const res = await apiFetch('/api/auth/login-record', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getTenantRequestHeaders() },
      body: JSON.stringify({ outcome: 'failure', ...params }),
    });
    const data = (await res.json()) as {
      locked?: boolean;
      retryAfterSec?: number;
      message?: string | null;
      messageEn?: string | null;
    };
    return data;
  } catch {
    return {};
  }
}

export async function recordLoginSuccessApi(portal: 'merchant' | 'admin'): Promise<{
  sessionId: string;
  previousFailedCount: number;
  totpRequired: boolean;
  isNewDevice: boolean;
  noticeBn: string | null;
  noticeEn: string | null;
}> {
  const headers = await getAuthHeaders(true, portal);
  const res = await apiFetch('/api/auth/login-record', {
    method: 'POST',
    headers,
    body: JSON.stringify({ outcome: 'success', portal }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    sessionId?: string;
    previousFailedCount?: number;
    totpRequired?: boolean;
    isNewDevice?: boolean;
    noticeBn?: string | null;
    noticeEn?: string | null;
  };
  if (res.ok && data.sessionId) {
    setStoredSessionId(data.sessionId, portal);
  }
  return {
    sessionId: res.ok && data.sessionId ? data.sessionId : getStoredSessionId(portal),
    previousFailedCount: Number(data.previousFailedCount || 0),
    totpRequired: Boolean(data.totpRequired),
    isNewDevice: Boolean(data.isNewDevice),
    noticeBn: data.noticeBn ?? null,
    noticeEn: data.noticeEn ?? null,
  };
}

// =============================================================================
// Active Sessions, Login History & In-App Password Change
// =============================================================================

export async function fetchActiveSessionsApi(portal?: AuthPortalScope): Promise<{
  sessions: UserSessionRecord[];
  loginHistory: UserSessionRecord[];
  idleTimeoutHours: { merchant: number; admin: number };
}> {
  const headers = await getAuthHeaders(false, portal);
  const res = await apiFetch('/api/auth/sessions', { method: 'GET', headers });
  const data = (await res.json()) as {
    ok?: boolean;
    sessions?: UserSessionRecord[];
    loginHistory?: UserSessionRecord[];
    idleTimeoutHours?: { merchant: number; admin: number };
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'সক্রিয় সেশন লোড করা যায়নি।');
  }
  const sessions = data.sessions ?? [];
  const loginHistory =
    Array.isArray(data.loginHistory) && data.loginHistory.length > 0
      ? data.loginHistory
      : sessions.map((s) => ({
          ...s,
          status: s.status ?? (s.revokedAtMs ? 'revoked' : 'active'),
        }));
  return {
    sessions,
    loginHistory,
    idleTimeoutHours: data.idleTimeoutHours ?? { merchant: 168, admin: 24 },
  };
}

export async function revokeSessionApi(
  sessionId: string,
  portal?: AuthPortalScope
): Promise<string> {
  const headers = await getAuthHeaders(true, portal);
  const res = await apiFetch('/api/auth/sessions/revoke', {
    method: 'POST',
    headers,
    body: JSON.stringify({ sessionId }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'সেশন বাতিল করা যায়নি।');
  }
  return data.message || 'সেশন বাতিল করা হয়েছে।';
}

export async function revokeOtherSessionsApi(portal?: AuthPortalScope): Promise<{
  revokedCount: number;
  message: string;
}> {
  const activePortal = portal ?? getActiveAuthPortal();
  const headers = await getAuthHeaders(true, activePortal);
  const res = await apiFetch('/api/auth/sessions/revoke-others', {
    method: 'POST',
    headers,
    body: JSON.stringify({ portal: activePortal }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    revokedCount?: number;
    message?: string;
    messageEn?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'অন্যান্য ডিভাইসের সেশন বাতিল করা যায়নি।');
  }
  return {
    revokedCount: Number(data.revokedCount || 0),
    message: data.message || 'অন্যান্য সব ডিভাইস থেকে লগআউট করা হয়েছে। এই ট্যাব চালু রয়েছে।',
  };
}

export async function heartbeatSessionApi(
  portal?: AuthPortalScope
): Promise<{ revoked: boolean; idleExpired: boolean }> {
  try {
    const headers = await getAuthHeaders(true, portal);
    const res = await apiFetch('/api/auth/sessions/heartbeat', {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    if (!res.ok) {
      return { revoked: false, idleExpired: false };
    }
    const data = (await res.json()) as { revoked?: boolean; idleExpired?: boolean };
    return {
      revoked: Boolean(data.revoked),
      idleExpired: Boolean(data.idleExpired),
    };
  } catch {
    return { revoked: false, idleExpired: false };
  }
}

export async function changePasswordAndRevokeOthers(
  currentPassword: string,
  newPassword: string,
  portal?: AuthPortalScope
): Promise<string> {
  const activePortal = portal ?? getActiveAuthPortal();
  const user = getPortalAuth(activePortal).currentUser;
  if (!user || !user.email) {
    throw new Error('লগইন সেশন পাওয়া যায়নি।');
  }
  if (newPassword.length < 6) {
    throw new Error('নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।');
  }
  const cred = EmailAuthProvider.credential(user.email, currentPassword);
  await reauthenticateWithCredential(user, cred);
  await updatePassword(user, newPassword);
  await user.getIdToken(true);

  try {
    const headers = await getAuthHeaders(true, activePortal);
    const res = await apiFetch('/api/auth/password-changed', {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
    });
    if (res.ok) {
      const data = (await res.json()) as { ok?: boolean; message?: string };
      if (data.message) return data.message;
    }
  } catch {
    // Non-fatal: password already updated in Firebase Auth
  }
  return 'পাসওয়ার্ড পরিবর্তন হয়েছে এবং অন্যান্য সব ডিভাইস থেকে লগআউট করা হয়েছে।';
}

export interface ExtendedLinkedProviderState extends LinkedProviderState {
  googleEmail: string | null;
}

export function getLinkedAuthProviders(portal?: AuthPortalScope): ExtendedLinkedProviderState {
  const user = getPortalAuth(portal).currentUser;
  if (!user) {
    return { ...evaluateAccountLinkState([]), googleEmail: null };
  }
  const providerData = user.providerData || [];
  const ids = providerData.map((p) => p?.providerId || '');
  const googleInfo = providerData.find((p) => p?.providerId === 'google.com');
  return {
    ...evaluateAccountLinkState(ids),
    googleEmail: googleInfo?.email ? googleInfo.email.trim().toLowerCase() : null,
  };
}

export async function linkPasswordToCurrentUser(
  newPassword: string,
  language?: 'bn' | 'en',
  portal?: AuthPortalScope
): Promise<string> {
  const lang = language ?? getActiveUiLanguage();
  const isEn = lang === 'en';
  const activePortal = portal ?? getActiveAuthPortal();
  const user = getPortalAuth(activePortal).currentUser;
  if (!user || !user.email) {
    throw new Error(isEn ? 'Active sign-in session not found.' : 'লগইন সেশন পাওয়া যায়নি।');
  }
  if (newPassword.length < 6 || newPassword.length > 128) {
    throw new Error(
      isEn
        ? 'Password must be between 6 and 128 characters.'
        : 'পাসওয়ার্ড ৬ থেকে ১২৮ অক্ষরের মধ্যে হতে হবে।'
    );
  }

  const state = getLinkedAuthProviders(activePortal);
  if (state.hasPassword) {
    throw new Error(
      isEn
        ? 'A password is already linked to this account. Use Change Password instead.'
        : 'এই অ্যাকাউন্টে ইতিমধ্যেই পাসওয়ার্ড যুক্ত আছে। পরিবর্তন করতে "পাসওয়ার্ড পরিবর্তন করুন" ব্যবহার করুন।'
    );
  }

  const credential = EmailAuthProvider.credential(user.email, newPassword);
  try {
    await linkWithCredential(user, credential);
  } catch (err) {
    const code =
      typeof err === 'object' && err && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (code === 'auth/requires-recent-login' && state.hasGoogle) {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({
        login_hint: user.email,
        prompt: 'select_account',
      });
      await reauthenticateWithPopup(user, provider);
      await linkWithCredential(user, credential);
    } else if (code === 'auth/provider-already-linked') {
      return isEn
        ? 'Password sign-in is already linked to this account.'
        : 'এই অ্যাকাউন্টে পাসওয়ার্ড লগইন ইতিমধ্যেই যুক্ত আছে।';
    } else if (code === 'auth/weak-password') {
      throw new Error(
        isEn ? 'Password must be at least 6 characters.' : 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।'
      );
    } else if (code === 'auth/popup-closed-by-user') {
      throw new Error(
        isEn
          ? 'Google verification popup was closed. Please try again.'
          : 'Google যাচাই পপআপ বন্ধ হয়ে গেছে। অনুগ্রহ করে আবার চেষ্টা করুন।'
      );
    } else {
      throw new Error(
        isEn
          ? 'Could not link password right now. Please sign in again and retry.'
          : 'এই মুহূর্তে পাসওয়ার্ড যুক্ত করা যায়নি। পুনরায় লগইন করে চেষ্টা করুন।'
      );
    }
  }

  await user.reload();
  await user.getIdToken(true);
  await syncAccountProvidersApi(activePortal).catch(() => {});

  return isEn
    ? 'Password linked! Both Email/Password and Continue with Google will now open this exact same account.'
    : 'পাসওয়ার্ড যুক্ত হয়েছে! এখন থেকে ইমেইল+পাসওয়ার্ড অথবা একই Gmail দিয়ে Continue with Google — যেভাবেই লগইন করুন, একই অ্যাকাউন্ট খুলবে।';
}

export async function linkGoogleToCurrentUser(
  language?: 'bn' | 'en',
  portal?: AuthPortalScope
): Promise<string> {
  const lang = language ?? getActiveUiLanguage();
  const isEn = lang === 'en';
  const activePortal = portal ?? getActiveAuthPortal();
  const user = getPortalAuth(activePortal).currentUser;
  if (!user || !user.email) {
    throw new Error(isEn ? 'Active sign-in session not found.' : 'লগইন সেশন পাওয়া যায়নি।');
  }

  const state = getLinkedAuthProviders(activePortal);
  if (state.hasGoogle) {
    return isEn
      ? 'Google sign-in is already linked to this account.'
      : 'এই অ্যাকাউন্টে Google লগইন ইতিমধ্যেই যুক্ত আছে।';
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({
    login_hint: user.email,
    prompt: 'select_account',
  });

  try {
    const linkRes = await linkWithPopup(user, provider);
    const linkedGoogleInfo = (linkRes.user.providerData || []).find(
      (p) => p?.providerId === 'google.com'
    );
    const linkedGoogleEmail = linkedGoogleInfo?.email || '';
    if (linkedGoogleEmail && !isSameEmailCaseInsensitive(linkedGoogleEmail, user.email)) {
      // Strictly reject linking a different Gmail address; roll back immediately
      await unlink(linkRes.user, 'google.com').catch(() => {});
      await user.reload().catch(() => {});
      throw new Error(
        isEn
          ? `Google email (${linkedGoogleEmail}) does not match your account email (${user.email}). Please select the same email.`
          : `নির্বাচিত Google ইমেইল (${linkedGoogleEmail}) আপনার অ্যাকাউন্টের ইমেইল (${user.email})-এর সাথে মেলেনি। অনুগ্রহ করে একই ইমেইল নির্বাচন করুন।`
      );
    }
  } catch (err) {
    if (err instanceof Error && !('code' in err)) {
      throw err;
    }
    const code =
      typeof err === 'object' && err && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (code === 'auth/provider-already-linked') {
      return isEn
        ? 'Google sign-in is already linked to this account.'
        : 'এই অ্যাকাউন্টে Google লগইন ইতিমধ্যেই যুক্ত আছে।';
    }
    if (code === 'auth/credential-already-in-use' || code === 'auth/email-already-in-use') {
      throw new Error(
        isEn
          ? 'This Google account is already linked to another account.'
          : 'এই Google অ্যাকাউন্টটি ইতিমধ্যেই অন্য একটি অ্যাকাউন্টে যুক্ত আছে।'
      );
    }
    if (code === 'auth/popup-closed-by-user') {
      throw new Error(
        isEn
          ? 'Google sign-in popup was closed. Please try again.'
          : 'Google পপআপ বন্ধ হয়ে গেছে। অনুগ্রহ করে আবার চেষ্টা করুন।'
      );
    }
    if (code === 'auth/requires-recent-login') {
      throw new Error(
        isEn
          ? 'Please sign out and sign in again before linking Google.'
          : 'নিরাপত্তার জন্য একবার পুনরায় লগইন করে Google যুক্ত করুন।'
      );
    }
    throw new Error(
      isEn
        ? 'Could not link Google account right now. Please try again.'
        : 'এই মুহূর্তে Google অ্যাকাউন্ট যুক্ত করা যায়নি। আবার চেষ্টা করুন।'
    );
  }

  await user.reload();
  await user.getIdToken(true);
  await syncAccountProvidersApi(activePortal).catch(() => {});

  return isEn
    ? 'Google linked! Both Email/Password and Continue with Google will now open this exact same account.'
    : 'Google যুক্ত হয়েছে! এখন থেকে ইমেইল+পাসওয়ার্ড অথবা একই Gmail দিয়ে Continue with Google — যেভাবেই লগইন করুন, একই অ্যাকাউন্ট খুলবে।';
}

export async function unlinkGoogleFromCurrentUser(
  language?: 'bn' | 'en',
  portal?: AuthPortalScope
): Promise<string> {
  const lang = language ?? getActiveUiLanguage();
  const isEn = lang === 'en';
  const activePortal = portal ?? getActiveAuthPortal();
  const user = getPortalAuth(activePortal).currentUser;
  if (!user) {
    throw new Error(isEn ? 'Active sign-in session not found.' : 'লগইন সেশন পাওয়া যায়নি।');
  }

  const state = getLinkedAuthProviders(activePortal);
  const guard = canUnlinkGoogleProvider(state);
  if (!guard.allowed) {
    throw new Error(
      isEn
        ? 'Set a password first before unlinking Google so you never lose account access.'
        : guard.reasonBn || 'Google বিচ্ছিন্ন করার আগে অ্যাকাউন্টে পাসওয়ার্ড সেট করুন।'
    );
  }

  await unlink(user, 'google.com');
  await user.reload();
  await user.getIdToken(true);
  await syncAccountProvidersApi(activePortal).catch(() => {});

  return isEn
    ? 'Google account unlinked. You can continue signing in with Email & Password.'
    : 'Google অ্যাকাউন্ট বিচ্ছিন্ন করা হয়েছে। আপনি ইমেইল ও পাসওয়ার্ড দিয়ে লগইন চালিয়ে যেতে পারবেন।';
}

export async function initiateEmailChangeForCurrentUser(params: {
  newEmail: string;
  currentPassword: string;
  language?: 'bn' | 'en';
  portal?: AuthPortalScope;
}): Promise<{ message: string; pendingEmail: string }> {
  const lang = params.language ?? getActiveUiLanguage();
  const isEn = lang === 'en';
  const activePortal = params.portal ?? getActiveAuthPortal();
  const user = getPortalAuth(activePortal).currentUser;
  if (!user || !user.email) {
    throw new Error(isEn ? 'Active sign-in session not found.' : 'লগইন সেশন পাওয়া যায়নি।');
  }

  const state = getLinkedAuthProviders(activePortal);
  const validation = validateEmailChangeInput({
    currentEmail: user.email,
    newEmail: params.newEmail,
    currentPassword: params.currentPassword,
    hasPassword: state.hasPassword,
    requirePassword: state.hasPassword,
  });
  if (!validation.valid || !validation.normalizedNewEmail) {
    throw new Error(
      validation.errorBn || (isEn ? 'Please enter a valid new email.' : 'সঠিক নতুন ইমেইল দিন।')
    );
  }

  const normalizedNewEmail = validation.normalizedNewEmail;

  // 1. Check uniqueness & log intent on server
  await checkEmailChangeAvailableApi(normalizedNewEmail, activePortal);

  // 2. Reauthenticate user before sensitive email transfer
  try {
    if (state.hasPassword) {
      const cred = EmailAuthProvider.credential(user.email, params.currentPassword);
      await reauthenticateWithCredential(user, cred);
    } else if (state.hasGoogle) {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ login_hint: user.email, prompt: 'select_account' });
      await reauthenticateWithPopup(user, provider);
    }
  } catch (err) {
    const code =
      typeof err === 'object' && err && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
      throw new Error(isEn ? 'Current password is incorrect.' : 'বর্তমান পাসওয়ার্ডটি সঠিক নয়।');
    }
    throw new Error(
      isEn
        ? 'Re-authentication failed. Please verify your password and try again.'
        : 'পরিচয় পুনঃযাচাই ব্যর্থ হয়েছে। সঠিক পাসওয়ার্ড দিয়ে আবার চেষ্টা করুন।'
    );
  }

  // 3. Send verification link to NEW email — email only switches AFTER user clicks the link
  try {
    await verifyBeforeUpdateEmail(user, normalizedNewEmail);
  } catch (err) {
    const code =
      typeof err === 'object' && err && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (code === 'auth/email-already-in-use') {
      throw new Error(
        isEn
          ? 'This email is already in use by another account.'
          : 'এই ইমেইলটি ইতিমধ্যে অন্য একটি অ্যাকাউন্টে ব্যবহৃত হচ্ছে।'
      );
    }
    if (code === 'auth/invalid-email') {
      throw new Error(isEn ? 'Please enter a valid email address.' : 'সঠিক ইমেইল ঠিকানা লিখুন।');
    }
    if (code === 'auth/requires-recent-login') {
      throw new Error(
        isEn
          ? 'Please sign in again and retry changing your email.'
          : 'নিরাপত্তার জন্য আবার লগইন করে ইমেইল পরিবর্তন চেষ্টা করুন।'
      );
    }
    throw new Error(
      isEn
        ? 'Could not send email verification link right now. Please try again.'
        : 'নতুন ইমেইলে যাচাইকরণ লিংক পাঠানো যায়নি। একটু পর আবার চেষ্টা করুন।'
    );
  }

  return {
    pendingEmail: normalizedNewEmail,
    message: isEn
      ? `Verification link sent to ${normalizedNewEmail}. Click the link in your new inbox to complete the transfer — your wallet, plan, and API keys stay untouched.`
      : `নতুন ইমেইলে (${normalizedNewEmail}) যাচাইকরণ লিংক পাঠানো হয়েছে। লিংকে ক্লিক করলেই ইমেইল পরিবর্তিত হবে — আপনার ব্যালেন্স, প্ল্যান ও API Key একই থাকবে।`,
  };
}

// =============================================================================
// Authenticator-App TOTP 2FA
// =============================================================================

export async function fetch2faStatusApi(portal?: AuthPortalScope): Promise<{
  enabled: boolean;
  recoveryCodesRemaining: number;
  enrolledAtIso: string | null;
}> {
  const headers = await getAuthHeaders(false, portal);
  const res = await apiFetch('/api/auth/2fa/status', { method: 'GET', headers });
  const data = (await res.json()) as {
    ok?: boolean;
    enabled?: boolean;
    recoveryCodesRemaining?: number;
    enrolledAtIso?: string | null;
  };
  return {
    enabled: Boolean(data.enabled),
    recoveryCodesRemaining: Number(data.recoveryCodesRemaining || 0),
    enrolledAtIso: data.enrolledAtIso ?? null,
  };
}

export async function start2faSetupApi(portal?: AuthPortalScope): Promise<{
  manualKey: string;
  otpauthUri: string;
  qrDataUrl: string;
}> {
  const headers = await getAuthHeaders(true, portal);
  const res = await apiFetch('/api/auth/2fa/setup/start', {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    manualKey?: string;
    otpauthUri?: string;
    qrDataUrl?: string;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.manualKey) {
    throw new Error(data.message || '2FA সেটআপ শুরু করা যায়নি।');
  }
  const otpauthUri = typeof data.otpauthUri === 'string' ? data.otpauthUri : '';
  let qrDataUrl = typeof data.qrDataUrl === 'string' ? data.qrDataUrl : '';
  if (!qrDataUrl && otpauthUri) {
    qrDataUrl = await QRCode.toDataURL(otpauthUri, { width: 220, margin: 1 });
  }
  if (!qrDataUrl) {
    throw new Error(data.message || '2FA QR তৈরি করা যায়নি।');
  }
  return {
    manualKey: data.manualKey,
    otpauthUri,
    qrDataUrl,
  };
}

export async function confirm2faSetupApi(
  code: string,
  portal?: AuthPortalScope
): Promise<{
  recoveryCodes: string[];
  message: string;
}> {
  const headers = await getAuthHeaders(true, portal);
  const res = await apiFetch('/api/auth/2fa/setup/confirm', {
    method: 'POST',
    headers,
    body: JSON.stringify({ code }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    recoveryCodes?: string[];
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'কোড যাচাই করা যায়নি।');
  }
  return {
    recoveryCodes: data.recoveryCodes ?? [],
    message: data.message || '2FA চালু হয়েছে।',
  };
}

export async function verify2faCodeApi(
  code: string,
  portal: 'merchant' | 'admin'
): Promise<{ sessionId: string; usedRecoveryCode: boolean }> {
  const headers = await getAuthHeaders(true, portal);
  const res = await apiFetch('/api/auth/2fa/verify', {
    method: 'POST',
    headers,
    body: JSON.stringify({ code, portal, sessionId: getStoredSessionId(portal) }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    sessionId?: string;
    usedRecoveryCode?: boolean;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'কোডটি সঠিক নয়।');
  }
  if (data.sessionId) setStoredSessionId(data.sessionId, portal);
  return {
    sessionId: data.sessionId ?? getStoredSessionId(portal),
    usedRecoveryCode: Boolean(data.usedRecoveryCode),
  };
}

export async function disable2faApi(code: string, portal?: AuthPortalScope): Promise<string> {
  const headers = await getAuthHeaders(true, portal);
  const res = await apiFetch('/api/auth/2fa/disable', {
    method: 'POST',
    headers,
    body: JSON.stringify({ code }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || '2FA বন্ধ করা যায়নি।');
  }
  return data.message || '2FA বন্ধ করা হয়েছে।';
}

// =============================================================================
// Owner Security Settings, Unlock & 2FA Reset
// =============================================================================

export async function fetchAdminSecuritySettingsApi(): Promise<{
  settings: SecuritySettings;
  lockedAccounts: LockedAccountEntry[];
  twoFaUserIds: string[];
  staffList: Array<{ uid: string; name: string; maskedEmail: string; totpEnabled: boolean }>;
  recommendedShopUrl?: string;
  payVerifyBaseUrl?: string;
  invalidCanonicalCleared?: { previousUrl: string; reasonBn: string } | null;
}> {
  if (!isTestStaticHostingWithoutApi()) {
    try {
      const headers = await getAuthHeaders(false);
      const res = await apiFetch('/api/admin/security/settings', { method: 'GET', headers });
      const data = (await res.json()) as {
        ok?: boolean;
        settings?: SecuritySettings;
        lockedAccounts?: LockedAccountEntry[];
        twoFaUserIds?: string[];
        staffList?: Array<{ uid: string; name: string; maskedEmail: string; totpEnabled: boolean }>;
        recommendedShopUrl?: string;
        payVerifyBaseUrl?: string;
        invalidCanonicalCleared?: { previousUrl: string; reasonBn: string } | null;
        message?: string;
      };
      if (!res.ok || !data.ok || !data.settings) {
        throw new Error(data.message || 'নিরাপত্তা সেটিংস লোড করা যায়নি।');
      }
      return {
        settings: data.settings,
        lockedAccounts: data.lockedAccounts ?? [],
        twoFaUserIds: data.twoFaUserIds ?? [],
        staffList: data.staffList ?? [],
        recommendedShopUrl: data.recommendedShopUrl,
        payVerifyBaseUrl: data.payVerifyBaseUrl,
        invalidCanonicalCleared: data.invalidCanonicalCleared ?? null,
      };
    } catch (err) {
      if (!(err instanceof ApiUnavailableError) || !isTestStaticHostingWithoutApi()) {
        throw err;
      }
    }
  }

  const snap = await getDoc(doc(getPortalDb(), 'settings', 'security'));
  const settings = sanitizeSecuritySettings(
    snap.exists() ? (snap.data() as Partial<SecuritySettings>) : DEFAULT_SECURITY_SETTINGS
  );
  return {
    settings,
    lockedAccounts: [],
    twoFaUserIds: [],
    staffList: [],
    recommendedShopUrl: undefined,
    payVerifyBaseUrl: undefined,
    invalidCanonicalCleared: null,
  };
}

export async function saveAdminSecuritySettingsApi(
  payload: Record<string, unknown>
): Promise<{ settings: SecuritySettings; message: string }> {
  if (!isTestStaticHostingWithoutApi()) {
    try {
      const headers = await getAuthHeaders(true);
      const res = await apiFetch('/api/admin/security/settings', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        settings?: SecuritySettings;
        message?: string;
      };
      if (!res.ok || !data.ok || !data.settings) {
        throw new Error(data.message || 'সেটিংস সংরক্ষণ করা যায়নি।');
      }
      return { settings: data.settings, message: data.message || 'সংরক্ষিত হয়েছে।' };
    } catch (err) {
      if (!(err instanceof ApiUnavailableError) || !isTestStaticHostingWithoutApi()) {
        throw err;
      }
    }
  }

  const settingsRef = doc(getPortalDb(), 'settings', 'security');
  const existingSnap = await getDoc(settingsRef).catch(() => null);
  const existing = existingSnap?.exists()
    ? (existingSnap.data() as Partial<SecuritySettings>)
    : DEFAULT_SECURITY_SETTINGS;
  const merged = sanitizeSecuritySettings({
    ...existing,
    ...(payload as Partial<SecuritySettings>),
  });
  await setDoc(
    settingsRef,
    {
      ...merged,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
  return { settings: merged, message: 'নিরাপত্তা সেটিংস সংরক্ষিত হয়েছে।' };
}

export async function unlockLoginGuardApi(guardId: string): Promise<string> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch('/api/admin/security/unlock-account', {
    method: 'POST',
    headers,
    body: JSON.stringify({ guardId }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'লক খোলা যায়নি।');
  }
  return data.message || 'লক খোলা হয়েছে।';
}

export async function resetUser2faApi(params: {
  targetUid: string;
  reason: string;
  identityVerified: boolean;
}): Promise<string> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch('/api/admin/security/reset-user-2fa', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || '2FA রিসেট করা যায়নি।');
  }
  return data.message || '2FA রিসেট করা হয়েছে।';
}

// =============================================================================
// Backup, Restore, Merchant Data Export & Deletion Requests
// =============================================================================

export interface BackupMetaPayload {
  lastBackupAtMs: number | null;
  lastBackupAtIso: string | null;
  lastBackupByName: string | null;
  totalBackups: number;
  lastRestoreAtIso: string | null;
  reminderInterval: 'weekly' | 'monthly' | 'off';
  overdue: boolean;
}

export async function fetchBackupMetaApi(): Promise<BackupMetaPayload> {
  const headers = await getAuthHeaders(false);
  const res = await apiFetch('/api/admin/backup/meta', { method: 'GET', headers });
  const data = (await res.json()) as BackupMetaPayload & { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ব্যাকআপ তথ্য লোড করা যায়নি।');
  }
  return data;
}

export async function downloadOwnerBackupApi(): Promise<{ filename: string }> {
  const headers = await getAuthHeaders(false);
  const res = await apiFetch('/api/admin/backup/export', { method: 'GET', headers });
  if (!res.ok) {
    const errJson = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(errJson.message || 'ব্যাকআপ ডাউনলোড করা যায়নি।');
  }
  const text = await res.text();
  const disp = res.headers.get('Content-Disposition') || '';
  const match = /filename="([^"]+)"/.exec(disp);
  const filename = match ? match[1] : `sendx-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return { filename };
}

export async function previewBackupRestoreApi(backup: unknown): Promise<{
  exportedAtIso: string;
  brandName: string;
  secretsReentryNoticeBn: string[];
  secretsReentryNoticeEn: string[];
  preview: RestoreCollectionPreview[];
}> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch('/api/admin/backup/preview', {
    method: 'POST',
    headers,
    body: JSON.stringify({ backup }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    exportedAtIso?: string;
    brandName?: string;
    secretsReentryNoticeBn?: string[];
    secretsReentryNoticeEn?: string[];
    preview?: RestoreCollectionPreview[];
    message?: string;
  };
  if (!res.ok || !data.ok || !data.preview) {
    throw new Error(data.message || 'ব্যাকআপ ফাইলটি বৈধ নয়।');
  }
  return {
    exportedAtIso: data.exportedAtIso || '',
    brandName: data.brandName || 'SendX BD',
    secretsReentryNoticeBn: data.secretsReentryNoticeBn ?? [],
    secretsReentryNoticeEn: data.secretsReentryNoticeEn ?? [],
    preview: data.preview,
  };
}

export async function executeBackupRestoreApi(params: {
  backup: unknown;
  collectionModes: Partial<Record<BackupCollectionName, 'merge' | 'replace' | 'skip'>>;
  confirmText?: string;
}): Promise<{ totalWritten: number; message: string }> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch('/api/admin/backup/restore', {
    method: 'POST',
    headers,
    body: JSON.stringify(params),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    totalWritten?: number;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'রিস্টোর সম্পন্ন করা যায়নি।');
  }
  return {
    totalWritten: Number(data.totalWritten || 0),
    message: data.message || 'রিস্টোর সম্পন্ন হয়েছে।',
  };
}

export async function downloadMyMerchantDataApi(format: 'json' | 'csv'): Promise<void> {
  const headers = await getAuthHeaders(false);
  const res = await apiFetch(`/api/customer/export-my-data?format=${format}`, {
    method: 'GET',
    headers,
  });
  if (!res.ok) {
    throw new Error('আপনার ডেটা এক্সপোর্ট করা যায়নি।');
  }
  const text = await res.text();
  const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `sendx-my-data-${new Date().toISOString().slice(0, 10)}.${format}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function fetchMyDeletionRequestApi(): Promise<DataDeletionRequestRecord | null> {
  const headers = await getAuthHeaders(false);
  const res = await apiFetch('/api/customer/deletion-request', { method: 'GET', headers });
  const data = (await res.json()) as { request?: DataDeletionRequestRecord | null };
  return data.request ?? null;
}

export async function submitMyDeletionRequestApi(reason: string): Promise<string> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch('/api/customer/deletion-request', {
    method: 'POST',
    headers,
    body: JSON.stringify({ reason }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'অনুরোধ পাঠানো যায়নি।');
  }
  return data.message || 'অনুরোধ জমা হয়েছে।';
}

export async function fetchAdminDeletionRequestsApi(): Promise<DataDeletionRequestRecord[]> {
  const headers = await getAuthHeaders(false);
  const res = await apiFetch('/api/admin/deletion-requests', { method: 'GET', headers });
  const data = (await res.json()) as { ok?: boolean; requests?: DataDeletionRequestRecord[] };
  return data.requests ?? [];
}

export async function approveDeletionRequestApi(targetUid: string): Promise<string> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch(`/api/admin/deletion-requests/${encodeURIComponent(targetUid)}/approve`, {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'অনুমোদন করা যায়নি।');
  }
  return data.message || 'অনুমোদিত হয়েছে।';
}

// =============================================================================
// Public Status, Admin Health, Maintenance & Launch Checklist
// =============================================================================

export async function fetchPublicStatusApi(): Promise<PublicStatusPayload> {
  const res = await apiFetch('/api/public/status', {
    headers: { ...getTenantRequestHeaders() },
  });
  const raw = await res.json();
  return normalizePublicStatusPayload(raw);
}

export async function fetchAdminHealthApi(): Promise<AdminHealthPayload> {
  const headers = await getAuthHeaders(false);
  const res = await apiFetch('/api/admin/health', { method: 'GET', headers });
  const data = (await res.json()) as AdminHealthPayload & { message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'হেলথ তথ্য লোড করা যায়নি।');
  }
  return data;
}

export async function saveMaintenanceSettingsApi(
  payload: Partial<MaintenanceSettings>
): Promise<{ maintenance: MaintenanceSettings; message: string }> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch('/api/admin/maintenance', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    maintenance?: MaintenanceSettings;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.maintenance) {
    throw new Error(data.message || 'রক্ষণাবেক্ষণ সেটিংস সংরক্ষণ করা যায়নি।');
  }
  return { maintenance: data.maintenance, message: data.message || 'সংরক্ষিত হয়েছে।' };
}

export interface LaunchChecklistApiResponse {
  checklist: LaunchChecklistResult;
  hiddenWhenComplete: boolean;
  canonicalUrl: string;
  currentHost: string;
  backupOverdue: boolean;
  lastBackupAtIso: string | null;
}

export async function fetchLaunchChecklistApi(): Promise<LaunchChecklistApiResponse> {
  const headers = await getAuthHeaders(false);
  const res = await apiFetch('/api/admin/launch-checklist', { method: 'GET', headers });
  const data = (await res.json()) as LaunchChecklistApiResponse & {
    ok?: boolean;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'লঞ্চ চেকলিস্ট লোড করা যায়নি।');
  }
  return data;
}
