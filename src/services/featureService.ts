import { apiFetch, getActiveUiLanguage } from '../config/apiConfig';
import { getActiveAuthPortal, getPortalAuth, type AuthPortalScope } from '../lib/firebase';
import type { AppVersionConfigDto, UnclaimedPaymentItem } from '../types/models';
import { getPortalSessionStorageKey } from '../utils/sessionIsolationRules';
import { getTenantRequestHeaders } from './prompt13Service';

async function getBearerHeaders(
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
  try {
    const sid = sessionStorage.getItem(getPortalSessionStorageKey(activePortal)) || '';
    if (sid) headers['x-sendx-session'] = sid;
  } catch {
    // ignore storage errors
  }
  if (includeJson) headers['Content-Type'] = 'application/json';
  return headers;
}

// =============================================================================
// 1. Android App Update Settings
// =============================================================================

export async function fetchAdminAppVersionApi(): Promise<AppVersionConfigDto> {
  const headers = await getBearerHeaders(false, 'admin');
  const res = await apiFetch('/api/admin/app-version', { method: 'GET', headers });
  const data = (await res.json()) as AppVersionConfigDto & { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'অ্যাপ আপডেট তথ্য লোড করা যায়নি।');
  }
  return {
    configured: Boolean(data.configured),
    latestVersion: String(data.latestVersion || ''),
    latestVersionCode: Number(data.latestVersionCode || 0),
    apkUrl: String(data.apkUrl || ''),
    releaseNotesBn: String(data.releaseNotesBn || ''),
    mandatory: Boolean(data.mandatory),
    updatedAtIso: data.updatedAtIso ?? null,
    updatedByName: data.updatedByName ?? null,
  };
}

export async function saveAdminAppVersionApi(payload: {
  latestVersion: string;
  latestVersionCode: number;
  apkUrl: string;
  releaseNotesBn: string;
  mandatory: boolean;
}): Promise<AppVersionConfigDto & { message: string }> {
  const headers = await getBearerHeaders(true, 'admin');
  const res = await apiFetch('/api/admin/app-version', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as AppVersionConfigDto & { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'অ্যাপ আপডেট তথ্য সংরক্ষণ করা যায়নি।');
  }
  return {
    configured: Boolean(data.configured),
    latestVersion: String(data.latestVersion || ''),
    latestVersionCode: Number(data.latestVersionCode || 0),
    apkUrl: String(data.apkUrl || ''),
    releaseNotesBn: String(data.releaseNotesBn || ''),
    mandatory: Boolean(data.mandatory),
    updatedAtIso: data.updatedAtIso ?? null,
    updatedByName: data.updatedByName ?? null,
    message: data.message || 'অ্যাপ আপডেট তথ্য সফলভাবে সংরক্ষণ করা হয়েছে।',
  };
}

// =============================================================================
// 2. Guest Plan Checkout
// =============================================================================

export interface GuestCheckoutCreateResponse {
  purchaseId: string;
  reference: string;
  planId: string;
  planName: string;
  smsCount: number;
  amountBdt: number;
  status: string;
  expiresAtMs: number;
  checkoutUrl: string | null;
  warningBn: string | null;
  payVerifyConfigured: boolean;
  paymentInstructionsBn: string | null;
  existingAccount: boolean;
}

export async function createGuestCheckoutApi(payload: {
  buyerName: string;
  buyerPhone: string;
  buyerEmail: string;
  planId: string;
}): Promise<GuestCheckoutCreateResponse> {
  const res = await apiFetch('/api/public/checkout/guest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getTenantRequestHeaders() },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as GuestCheckoutCreateResponse & { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'চেকআউট তৈরি করা যায়নি।');
  }
  return data;
}

export interface GuestTrxSubmitResponse {
  status: string;
  verified: boolean;
  submittedTrxId?: string;
  claimToken?: string;
  existingAccount?: boolean;
  message: string;
}

export async function submitGuestCheckoutTrxApi(payload: {
  reference: string;
  contact: string;
  trxId: string;
}): Promise<GuestTrxSubmitResponse> {
  const res = await apiFetch('/api/public/checkout/submit-trx', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getTenantRequestHeaders() },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as GuestTrxSubmitResponse & { ok?: boolean };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'TrxID জমা দেওয়া যায়নি।');
  }
  return data;
}

export interface GuestCheckoutStatusResponse {
  reference: string;
  status: string;
  verified: boolean;
  planId: string | null;
  planName: string | null;
  smsCount: number;
  amountBdt: number;
  transactionId: string | null;
  submittedTrxId: string | null;
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string;
  claimToken: string | null;
  existingAccount: boolean;
}

export async function fetchGuestCheckoutStatusApi(
  reference: string,
  contact: string
): Promise<GuestCheckoutStatusResponse> {
  const res = await apiFetch(
    `/api/public/checkout/status?ref=${encodeURIComponent(reference)}&contact=${encodeURIComponent(contact)}`,
    {
      method: 'GET',
      headers: { ...getTenantRequestHeaders() },
    }
  );
  const data = (await res.json()) as GuestCheckoutStatusResponse & { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'অর্ডার স্ট্যাটাস পাওয়া যায়নি।');
  }
  return data;
}

// =============================================================================
// 3. Paid-But-Unclaimed Recovery (/claim + Auto-Claim)
// =============================================================================

export interface VerifiedClaimPayload {
  claimToken: string;
  existingAccount: boolean;
  summary: {
    purchaseId: string;
    reference: string;
    planId: string | null;
    planName: string;
    smsCount: number;
    amountBdt: number;
    transactionId: string;
    paidAtIso: string | null;
    buyerName: string;
    buyerEmail: string;
    buyerPhone: string;
  };
}

export async function verifyUnclaimedPaymentApi(payload: {
  contact: string;
  trxId: string;
}): Promise<VerifiedClaimPayload> {
  const res = await apiFetch('/api/public/claim/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getTenantRequestHeaders() },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as VerifiedClaimPayload & { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'যাচাইকৃত পেমেন্ট পাওয়া যায়নি।');
  }
  return data;
}

export async function claimVerifiedPaymentApi(
  claimToken: string,
  portal: AuthPortalScope = 'merchant'
): Promise<{ smsAdded: number; balanceAfter: number; planName: string; message: string }> {
  const headers = await getBearerHeaders(true, portal);
  const res = await apiFetch('/api/auth/claim-payment', {
    method: 'POST',
    headers,
    body: JSON.stringify({ claimToken }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    smsAdded?: number;
    balanceAfter?: number;
    planName?: string;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'পেমেন্ট দাবি সম্পন্ন করা যায়নি।');
  }
  return {
    smsAdded: Number(data.smsAdded || 0),
    balanceAfter: Number(data.balanceAfter || 0),
    planName: String(data.planName || ''),
    message: data.message || 'পেমেন্ট সফলভাবে অ্যাকাউন্টে যুক্ত হয়েছে।',
  };
}

export async function autoClaimUnclaimedPaymentsApi(
  portal: AuthPortalScope = 'merchant'
): Promise<{
  claimedCount: number;
  totalSmsAdded: number;
  planNames: string[];
  messageBn: string | null;
}> {
  const headers = await getBearerHeaders(true, portal);
  const res = await apiFetch('/api/auth/auto-claim-unclaimed', {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    claimedCount?: number;
    totalSmsAdded?: number;
    planNames?: string[];
    messageBn?: string | null;
  };
  if (!res.ok || !data.ok) {
    return { claimedCount: 0, totalSmsAdded: 0, planNames: [], messageBn: null };
  }
  return {
    claimedCount: Number(data.claimedCount || 0),
    totalSmsAdded: Number(data.totalSmsAdded || 0),
    planNames: Array.isArray(data.planNames) ? data.planNames : [],
    messageBn: data.messageBn ?? null,
  };
}

// =============================================================================
// 4. Admin Unclaimed Payments
// =============================================================================

export async function fetchAdminUnclaimedPaymentsApi(params?: {
  q?: string;
  status?: string;
}): Promise<UnclaimedPaymentItem[]> {
  const headers = await getBearerHeaders(false, 'admin');
  const qs = new URLSearchParams();
  if (params?.q) qs.set('q', params.q);
  if (params?.status) qs.set('status', params.status);
  const queryStr = qs.toString() ? `?${qs.toString()}` : '';
  const res = await apiFetch(`/api/admin/unclaimed-payments${queryStr}`, {
    method: 'GET',
    headers,
  });
  const data = (await res.json()) as {
    ok?: boolean;
    items?: UnclaimedPaymentItem[];
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'অদাবিকৃত পেমেন্ট তালিকা লোড করা যায়নি।');
  }
  return data.items ?? [];
}

export async function assignAdminUnclaimedPaymentApi(
  purchaseId: string,
  targetUid: string,
  reason: string
): Promise<string> {
  const headers = await getBearerHeaders(true, 'admin');
  const res = await apiFetch(
    `/api/admin/unclaimed-payments/${encodeURIComponent(purchaseId)}/assign`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ targetUid, reason }),
    }
  );
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'পেমেন্ট অ্যাসাইন করা যায়নি।');
  }
  return data.message || 'পেমেন্ট সফলভাবে অ্যাসাইন করা হয়েছে।';
}

export async function refundAdminUnclaimedPaymentApi(
  purchaseId: string,
  reason: string
): Promise<string> {
  const headers = await getBearerHeaders(true, 'admin');
  const res = await apiFetch(
    `/api/admin/unclaimed-payments/${encodeURIComponent(purchaseId)}/refund`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ reason }),
    }
  );
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'রিফান্ড চিহ্নিত করা যায়নি।');
  }
  return data.message || 'পেমেন্টটি রিফান্ড হিসেবে চিহ্নিত হয়েছে।';
}

// =============================================================================
// 5. Provider Sync & Email Change/Transfer
// =============================================================================

export async function syncAccountProvidersApi(
  portal: AuthPortalScope = 'merchant'
): Promise<{
  synced: boolean;
  emailChanged?: boolean;
  linkedProviders?: string[];
  googleEmail?: string | null;
  mergedDuplicateCount?: number;
}> {
  const headers = await getBearerHeaders(true, portal);
  const res = await apiFetch('/api/auth/sync-providers', {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    synced?: boolean;
    emailChanged?: boolean;
    linkedProviders?: string[];
    googleEmail?: string | null;
    mergedDuplicateCount?: number;
  };
  if (!res.ok || !data.ok) {
    return { synced: false };
  }
  return {
    synced: Boolean(data.synced),
    emailChanged: Boolean(data.emailChanged),
    linkedProviders: data.linkedProviders ?? [],
    googleEmail: data.googleEmail ?? null,
    mergedDuplicateCount: Number(data.mergedDuplicateCount || 0),
  };
}

export async function checkEmailChangeAvailableApi(
  newEmail: string,
  portal?: AuthPortalScope
): Promise<{ newEmail: string; message: string }> {
  const lang = getActiveUiLanguage();
  const headers = await getBearerHeaders(true, portal);
  const res = await apiFetch(
    '/api/account/email-change/check',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ newEmail }),
    },
    lang
  );
  const data = (await res.json()) as { ok?: boolean; newEmail?: string; message?: string };
  if (!res.ok || !data.ok || !data.newEmail) {
    throw new Error(data.message || 'নতুন ইমেইল যাচাই করা যায়নি।');
  }
  return { newEmail: data.newEmail, message: data.message || '' };
}

export async function adminAssistEmailChangeApi(
  targetUid: string,
  newEmail: string,
  reason: string
): Promise<{ pendingEmailChange: string; message: string }> {
  const headers = await getBearerHeaders(true, 'admin');
  const res = await apiFetch(
    `/api/admin/customers/${encodeURIComponent(targetUid)}/assist-email-change`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ newEmail, reason }),
    }
  );
  const data = (await res.json()) as {
    ok?: boolean;
    pendingEmailChange?: string;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ইমেইল পরিবর্তন সহায়তা সংরক্ষণ করা যায়নি।');
  }
  return {
    pendingEmailChange: String(data.pendingEmailChange || newEmail),
    message: data.message || 'ইমেইল পরিবর্তন সহায়তা নথিভুক্ত হয়েছে।',
  };
}
