import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { getDownloadURL, ref, uploadBytesResumable } from 'firebase/storage';
import { apiFetch, getActiveUiLanguage } from '../config/apiConfig';
import {
  adminAuth,
  adminStorage,
  getActiveAuthPortal,
  getPortalAuth,
  getPortalDb,
  type AuthPortalScope,
} from '../lib/firebase';
import type { AppVersionConfigDto, UnclaimedPaymentItem } from '../types/models';
import {
  buildApkStorageObjectPath,
  validateApkFileSelection,
} from '../utils/checkoutRecoveryRules';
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
// 1. Android App Update Settings & Firebase Storage APK Upload
// =============================================================================

function mapApkStorageUploadErrorBn(err: unknown): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  if (code === 'storage/canceled') {
    return 'APK আপলোড বাতিল করা হয়েছে।';
  }
  if (code === 'storage/unauthorized' || code === 'storage/unauthenticated') {
    return 'Firebase Storage-এ আপলোডের অনুমতি পাওয়া যায়নি। অনুগ্রহ করে Firebase Console থেকে Storage চালু ও storage.rules প্রকাশ করুন অথবা সরাসরি HTTPS লিংক ব্যবহার করুন।';
  }
  if (code === 'storage/bucket-not-found' || code === 'storage/project-not-found') {
    return 'Firebase Storage বাকেট এখনও সক্রিয় নয়। Firebase Console থেকে Storage চালু করে আবার চেষ্টা করুন।';
  }
  if (code === 'storage/quota-exceeded') {
    return 'Firebase Storage কোটা পূর্ণ হয়ে গেছে।';
  }
  if (code === 'storage/retry-limit-exceeded') {
    return 'নেটওয়ার্ক সমস্যার কারণে APK আপলোড সম্পন্ন হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।';
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return 'APK ফাইল আপলোড করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন অথবা সরাসরি HTTPS লিংক বসান।';
}

export async function uploadApkToFirebaseStorage(params: {
  file: File;
  version?: string;
  onProgress?: (percent: number) => void;
  onTaskReady?: (cancel: () => void) => void;
}): Promise<{ downloadUrl: string; storagePath: string }> {
  const check = validateApkFileSelection(params.file);
  if (!check.valid) {
    throw new Error(check.errorBn || 'সঠিক .apk ফাইল বেছে নিন।');
  }

  if (!adminAuth.currentUser) {
    throw new Error('অ্যাডমিন সেশন পাওয়া যায়নি। পুনরায় লগইন করে চেষ্টা করুন।');
  }

  const storagePath = buildApkStorageObjectPath(params.file.name, params.version);
  const storageRef = ref(adminStorage, storagePath);

  return new Promise<{ downloadUrl: string; storagePath: string }>((resolve, reject) => {
    const task = uploadBytesResumable(storageRef, params.file, {
      contentType: 'application/vnd.android.package-archive',
    });

    params.onTaskReady?.(() => {
      task.cancel();
    });

    task.on(
      'state_changed',
      (snapshot) => {
        if (snapshot.totalBytes > 0) {
          const pct = Math.min(
            100,
            Math.max(0, Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100))
          );
          params.onProgress?.(pct);
        }
      },
      (error) => {
        reject(new Error(mapApkStorageUploadErrorBn(error)));
      },
      () => {
        void (async () => {
          try {
            const downloadUrl = await getDownloadURL(task.snapshot.ref);
            if (!downloadUrl || !downloadUrl.startsWith('https://') || downloadUrl.startsWith('blob:')) {
              reject(new Error('স্থায়ী HTTPS ডাউনলোড লিংক তৈরি করা যায়নি।'));
              return;
            }
            params.onProgress?.(100);
            resolve({ downloadUrl, storagePath });
          } catch (urlErr) {
            reject(new Error(mapApkStorageUploadErrorBn(urlErr)));
          }
        })();
      }
    );
  });
}

function isEndpointNotImplementedOnWorker(
  status: number,
  data?: { errorCode?: string; message?: string } | null
): boolean {
  if (status === 501 || status === 404) return true;
  if (data?.errorCode === 'NOT_IMPLEMENTED_ON_WORKER') return true;
  const msg = typeof data?.message === 'string' ? data.message : '';
  return msg.includes('Worker-এ আসেনি') || msg.includes('ওয়ার্কারে আসেনি');
}

function normalizeAppVersionDto(raw: Partial<AppVersionConfigDto> & {
  updatedAt?: { toDate?: () => Date } | string | null;
}): AppVersionConfigDto {
  const latestVersion =
    typeof raw.latestVersion === 'string' ? raw.latestVersion.trim() : '';
  const latestVersionCode = Number(raw.latestVersionCode || 0);
  const apkUrl = typeof raw.apkUrl === 'string' ? raw.apkUrl.trim() : '';
  const releaseNotesBn =
    typeof raw.releaseNotesBn === 'string' ? raw.releaseNotesBn : '';
  const mandatory = Boolean(raw.mandatory);
  const configured =
    typeof raw.configured === 'boolean'
      ? raw.configured
      : Boolean(latestVersion && latestVersionCode > 0 && apkUrl);

  let updatedAtIso: string | null =
    typeof raw.updatedAtIso === 'string' && raw.updatedAtIso.trim()
      ? raw.updatedAtIso
      : null;
  if (!updatedAtIso && raw.updatedAt) {
    if (typeof raw.updatedAt === 'string') {
      updatedAtIso = raw.updatedAt;
    } else if (typeof raw.updatedAt.toDate === 'function') {
      const d = raw.updatedAt.toDate();
      if (!Number.isNaN(d.getTime())) updatedAtIso = d.toISOString();
    }
  }

  return {
    configured,
    latestVersion,
    latestVersionCode: Number.isFinite(latestVersionCode) ? latestVersionCode : 0,
    apkUrl,
    releaseNotesBn,
    mandatory,
    updatedAtIso,
    updatedByName: typeof raw.updatedByName === 'string' ? raw.updatedByName : null,
  };
}

async function readAppVersionFromFirestore(): Promise<AppVersionConfigDto | null> {
  try {
    const snap = await getDoc(doc(getPortalDb(), 'settings', 'appVersion'));
    if (!snap.exists()) return null;
    return normalizeAppVersionDto(
      snap.data() as Partial<AppVersionConfigDto> & { updatedAt?: { toDate?: () => Date } }
    );
  } catch {
    return null;
  }
}

export async function fetchAdminAppVersionApi(): Promise<AppVersionConfigDto> {
  const headers = await getBearerHeaders(false, 'admin');
  const res = await apiFetch('/api/admin/app-version', { method: 'GET', headers });
  const data = (await res.json()) as Partial<AppVersionConfigDto> & {
    ok?: boolean;
    errorCode?: string;
    message?: string;
  };

  if (res.ok && data.ok !== false) {
    return normalizeAppVersionDto(data);
  }

  if (isEndpointNotImplementedOnWorker(res.status, data)) {
    try {
      const pubRes = await apiFetch('/api/public/app-version', { method: 'GET' });
      const pubData = (await pubRes.json()) as Partial<AppVersionConfigDto> & {
        ok?: boolean;
      };
      if (pubRes.ok && pubData.ok !== false) {
        const pubDto = normalizeAppVersionDto(pubData);
        if (pubDto.configured) return pubDto;
      }
    } catch {
      // Fall through to Firestore settings/appVersion check
    }

    const fsDto = await readAppVersionFromFirestore();
    if (fsDto) return fsDto;

    return {
      configured: false,
      latestVersion: '',
      latestVersionCode: 0,
      apkUrl: '',
      releaseNotesBn: '',
      mandatory: false,
      updatedAtIso: null,
      updatedByName: null,
    };
  }

  throw new Error(data.message || 'অ্যাপ আপডেট তথ্য লোড করা যায়নি।');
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
  const data = (await res.json()) as Partial<AppVersionConfigDto> & {
    ok?: boolean;
    errorCode?: string;
    message?: string;
  };

  if (res.ok && data.ok !== false) {
    const normalized = normalizeAppVersionDto({
      configured: true,
      latestVersion: data.latestVersion ?? payload.latestVersion,
      latestVersionCode: data.latestVersionCode ?? payload.latestVersionCode,
      apkUrl: data.apkUrl ?? payload.apkUrl,
      releaseNotesBn: data.releaseNotesBn ?? payload.releaseNotesBn,
      mandatory: data.mandatory ?? payload.mandatory,
      updatedAtIso: data.updatedAtIso ?? new Date().toISOString(),
      updatedByName: data.updatedByName ?? null,
    });
    return {
      ...normalized,
      message: data.message || 'অ্যাপ আপডেট তথ্য সফলভাবে সংরক্ষণ করা হয়েছে।',
    };
  }

  if (isEndpointNotImplementedOnWorker(res.status, data)) {
    const updatedByName =
      adminAuth.currentUser?.displayName ||
      adminAuth.currentUser?.email ||
      'অ্যাডমিন';
    await setDoc(doc(getPortalDb(), 'settings', 'appVersion'), {
      latestVersion: payload.latestVersion,
      latestVersionCode: payload.latestVersionCode,
      apkUrl: payload.apkUrl,
      releaseNotesBn: payload.releaseNotesBn,
      mandatory: payload.mandatory,
      updatedAt: serverTimestamp(),
      updatedByName,
    });
    return {
      configured: true,
      latestVersion: payload.latestVersion,
      latestVersionCode: payload.latestVersionCode,
      apkUrl: payload.apkUrl,
      releaseNotesBn: payload.releaseNotesBn,
      mandatory: payload.mandatory,
      updatedAtIso: new Date().toISOString(),
      updatedByName,
      message: 'অ্যাপ আপডেট তথ্য সফলভাবে সংরক্ষণ করা হয়েছে।',
    };
  }

  throw new Error(data.message || 'অ্যাপ আপডেট তথ্য সংরক্ষণ করা যায়নি।');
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
  const data = (await res.json()) as GuestCheckoutCreateResponse & {
    ok?: boolean;
    errorCode?: string;
    message?: string;
  };
  if (isEndpointNotImplementedOnWorker(res.status, data)) {
    throw new Error('প্ল্যান কিনতে অনুগ্রহ করে আগে লগইন বা নতুন অ্যাকাউন্ট তৈরি করুন।');
  }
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
