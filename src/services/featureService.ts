import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { getDownloadURL, ref, uploadBytesResumable } from 'firebase/storage';
import {
  apiFetch,
  apiFetchWithOptions,
  getActiveUiLanguage,
  getFrontendCheckoutReturnPayload,
} from '../config/apiConfig';
import {
  adminAuth,
  adminStorage,
  getActiveAuthPortal,
  getPortalAuth,
  getPortalDb,
  type AuthPortalScope,
} from '../lib/firebase';
import type {
  AppUpdateLogEntry,
  AppVersionConfigDto,
  UnclaimedPaymentItem,
} from '../types/models';
import {
  buildApkStorageObjectPath,
  extractFileNameFromApkUrl,
  inferAppUpdateSourceFields,
  validateApkFileSelection,
} from '../utils/checkoutRecoveryRules';
import { PAYMENT_CLIENT_TIMEOUT_MS } from '../utils/checkoutSessionRules';
import { getPortalSessionStorageKey } from '../utils/sessionIsolationRules';
import { getActiveTenantRequestContext, getTenantRequestHeaders } from './prompt13Service';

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

function parseTimestampToIso(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'object' && value !== null && 'toDate' in value) {
    const fn = (value as { toDate?: unknown }).toDate;
    if (typeof fn === 'function') {
      const d = (fn as () => Date)();
      if (d instanceof Date && !Number.isNaN(d.getTime())) return d.toISOString();
    }
  }
  return null;
}

function normalizeAppVersionDto(raw: Partial<AppVersionConfigDto> & {
  updatedAt?: { toDate?: () => Date } | string | null;
}): AppVersionConfigDto {
  const latestVersion =
    typeof raw.latestVersion === 'string' ? raw.latestVersion.trim() : '';
  const latestVersionCode = Number(raw.latestVersionCode || 0);
  const inferred = inferAppUpdateSourceFields({
    apkUrl: typeof raw.apkUrl === 'string' ? raw.apkUrl : '',
    uploadedApkUrl: typeof raw.uploadedApkUrl === 'string' ? raw.uploadedApkUrl : null,
    backupApkUrl: typeof raw.backupApkUrl === 'string' ? raw.backupApkUrl : null,
    downloadSource: typeof raw.downloadSource === 'string' ? raw.downloadSource : null,
  });
  const releaseNotesBn =
    typeof raw.releaseNotesBn === 'string' ? raw.releaseNotesBn : '';
  const mandatory = Boolean(raw.mandatory);
  const configured =
    typeof raw.configured === 'boolean'
      ? raw.configured && Boolean(latestVersion && inferred.apkUrl)
      : Boolean(latestVersion && latestVersionCode > 0 && inferred.apkUrl);

  const updatedAtIso =
    parseTimestampToIso(raw.updatedAtIso) || parseTimestampToIso(raw.updatedAt);

  const apkFileName =
    typeof raw.apkFileName === 'string' && raw.apkFileName.trim()
      ? raw.apkFileName.trim()
      : inferred.uploadedApkUrl
        ? extractFileNameFromApkUrl(inferred.uploadedApkUrl)
        : null;
  const apkFileSize =
    typeof raw.apkFileSize === 'number' && Number.isFinite(raw.apkFileSize) && raw.apkFileSize > 0
      ? raw.apkFileSize
      : null;

  return {
    configured,
    latestVersion,
    latestVersionCode: Number.isFinite(latestVersionCode) ? latestVersionCode : 0,
    apkUrl: inferred.apkUrl,
    uploadedApkUrl: inferred.uploadedApkUrl,
    backupApkUrl: inferred.backupApkUrl,
    apkFileName,
    apkFileSize,
    downloadSource: inferred.downloadSource,
    releaseNotesBn,
    mandatory,
    updatedAtIso,
    updatedByName: typeof raw.updatedByName === 'string' ? raw.updatedByName : null,
    updatedByEmail: typeof raw.updatedByEmail === 'string' ? raw.updatedByEmail : null,
  };
}

function normalizeAppUpdateLogEntry(
  id: string,
  raw: Record<string, unknown>
): AppUpdateLogEntry {
  const inferred = inferAppUpdateSourceFields({
    apkUrl: typeof raw.apkUrl === 'string' ? raw.apkUrl : '',
    uploadedApkUrl: typeof raw.uploadedApkUrl === 'string' ? raw.uploadedApkUrl : null,
    backupApkUrl: typeof raw.backupApkUrl === 'string' ? raw.backupApkUrl : null,
    downloadSource: typeof raw.downloadSource === 'string' ? raw.downloadSource : null,
  });

  const publishedAtIso =
    parseTimestampToIso(raw.publishedAt) || parseTimestampToIso(raw.publishedAtIso);

  return {
    id,
    latestVersion: typeof raw.latestVersion === 'string' ? raw.latestVersion.trim() : '',
    latestVersionCode: Number(raw.latestVersionCode || 0),
    apkUrl: inferred.apkUrl,
    uploadedApkUrl: inferred.uploadedApkUrl,
    backupApkUrl: inferred.backupApkUrl,
    apkFileName:
      typeof raw.apkFileName === 'string' && raw.apkFileName.trim()
        ? raw.apkFileName.trim()
        : inferred.uploadedApkUrl
          ? extractFileNameFromApkUrl(inferred.uploadedApkUrl)
          : null,
    apkFileSize:
      typeof raw.apkFileSize === 'number' && Number.isFinite(raw.apkFileSize) && raw.apkFileSize > 0
        ? raw.apkFileSize
        : null,
    downloadSource: inferred.downloadSource,
    releaseNotesBn: typeof raw.releaseNotesBn === 'string' ? raw.releaseNotesBn : '',
    mandatory: Boolean(raw.mandatory),
    publishedAtIso,
    publishedByName:
      typeof raw.publishedByName === 'string' && raw.publishedByName.trim()
        ? raw.publishedByName.trim()
        : 'সুপার অ্যাডমিন',
    publishedByEmail: typeof raw.publishedByEmail === 'string' ? raw.publishedByEmail : null,
    isRollback: Boolean(raw.isRollback),
  };
}

async function readAppVersionFromFirestore(
  throwOnError: boolean = false
): Promise<AppVersionConfigDto | null> {
  try {
    const snap = await getDoc(doc(getPortalDb(), 'settings', 'appVersion'));
    if (!snap.exists()) return null;
    return normalizeAppVersionDto(
      snap.data() as Partial<AppVersionConfigDto> & { updatedAt?: { toDate?: () => Date } }
    );
  } catch (err) {
    if (throwOnError) throw err;
    return null;
  }
}

export async function fetchAdminAppVersionApi(): Promise<AppVersionConfigDto> {
  let apiDto: AppVersionConfigDto | null = null;
  let apiErrorMessage: string | null = null;

  try {
    const headers = await getBearerHeaders(false, 'admin');
    const res = await apiFetch('/api/admin/app-version', { method: 'GET', headers });
    const data = (await res.json().catch(() => ({}))) as Partial<AppVersionConfigDto> & {
      ok?: boolean;
      errorCode?: string;
      message?: string;
    };

    if (res.ok && data.ok !== false) {
      apiDto = normalizeAppVersionDto(data);
    } else if (!isEndpointNotImplementedOnWorker(res.status, data)) {
      apiErrorMessage = data.message || null;
    }
  } catch (err) {
    apiErrorMessage = err instanceof Error ? err.message : null;
  }

  // Enrich or fall back via Firestore directly so Worker gaps never block the page
  try {
    const fsDto = await readAppVersionFromFirestore(true);
    if (apiDto && apiDto.configured) {
      if (
        fsDto &&
        fsDto.configured &&
        fsDto.latestVersion === apiDto.latestVersion &&
        fsDto.latestVersionCode === apiDto.latestVersionCode
      ) {
        return {
          ...apiDto,
          uploadedApkUrl: apiDto.uploadedApkUrl ?? fsDto.uploadedApkUrl ?? null,
          backupApkUrl: apiDto.backupApkUrl ?? fsDto.backupApkUrl ?? null,
          apkFileName: apiDto.apkFileName ?? fsDto.apkFileName ?? null,
          apkFileSize: apiDto.apkFileSize ?? fsDto.apkFileSize ?? null,
          downloadSource:
            apiDto.backupApkUrl || fsDto.backupApkUrl
              ? 'both'
              : apiDto.downloadSource || fsDto.downloadSource,
          updatedByEmail: apiDto.updatedByEmail ?? fsDto.updatedByEmail ?? null,
        };
      }
      return apiDto;
    }
    if (fsDto) return fsDto;
  } catch (fsErr) {
    if (apiDto) return apiDto;
    // Also try public endpoint before surfacing a real error
    try {
      const pubRes = await apiFetch('/api/public/app-version', { method: 'GET' });
      const pubData = (await pubRes.json().catch(() => ({}))) as Partial<AppVersionConfigDto> & {
        ok?: boolean;
      };
      if (pubRes.ok && pubData.ok !== false) {
        return normalizeAppVersionDto(pubData);
      }
    } catch {
      // ignore and throw honest error below
    }
    const cleanErr =
      apiErrorMessage && !apiErrorMessage.includes('Worker-এ আসেনি')
        ? apiErrorMessage
        : fsErr instanceof Error && fsErr.message
          ? 'অ্যাপ আপডেট তথ্য লোড করা যায়নি। অনুগ্রহ করে ইন্টারনেট সংযোগ বা অনুমতি যাচাই করে আবার চেষ্টা করুন।'
          : 'অ্যাপ আপডেট তথ্য লোড করা যায়নি।';
    throw new Error(cleanErr);
  }

  if (apiDto) return apiDto;

  try {
    const pubRes = await apiFetch('/api/public/app-version', { method: 'GET' });
    const pubData = (await pubRes.json().catch(() => ({}))) as Partial<AppVersionConfigDto> & {
      ok?: boolean;
    };
    if (pubRes.ok && pubData.ok !== false) {
      return normalizeAppVersionDto(pubData);
    }
  } catch {
    // Return empty unconfigured state
  }

  return {
    configured: false,
    latestVersion: '',
    latestVersionCode: 0,
    apkUrl: '',
    uploadedApkUrl: null,
    backupApkUrl: null,
    apkFileName: null,
    apkFileSize: null,
    downloadSource: 'link',
    releaseNotesBn: '',
    mandatory: false,
    updatedAtIso: null,
    updatedByName: null,
    updatedByEmail: null,
  };
}

export async function fetchAppUpdateLogsApi(): Promise<AppUpdateLogEntry[]> {
  const db = getPortalDb();
  try {
    const q = query(collection(db, 'appUpdateLogs'), orderBy('publishedAt', 'desc'), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) =>
      normalizeAppUpdateLogEntry(d.id, d.data() as Record<string, unknown>)
    );
  } catch (err) {
    // Fallback without orderBy in case an unindexed / missing field causes query error
    try {
      const snap = await getDocs(collection(db, 'appUpdateLogs'));
      const rows = snap.docs.map((d) =>
        normalizeAppUpdateLogEntry(d.id, d.data() as Record<string, unknown>)
      );
      rows.sort((a, b) => {
        const aMs = a.publishedAtIso ? Date.parse(a.publishedAtIso) : 0;
        const bMs = b.publishedAtIso ? Date.parse(b.publishedAtIso) : 0;
        return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
      });
      return rows.slice(0, 50);
    } catch {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      if (code === 'permission-denied') {
        throw new Error(
          'আপডেট ইতিহাস পড়ার অনুমতি পাওয়া যায়নি। অনুগ্রহ করে অ্যাডমিন অ্যাকাউন্টে পুনরায় লগইন করে আবার চেষ্টা করুন।'
        );
      }
      throw new Error('আপডেট প্রকাশের ইতিহাস লোড করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।');
    }
  }
}

export interface SaveAdminAppVersionPayload {
  latestVersion: string;
  latestVersionCode: number;
  apkUrl: string;
  manualApkUrl?: string;
  uploadedApkUrl?: string | null;
  backupApkUrl?: string | null;
  apkFileName?: string | null;
  apkFileSize?: number | null;
  downloadSource?: 'link' | 'apk' | 'both';
  releaseNotesBn: string;
  mandatory: boolean;
  isRollback?: boolean;
  publisherName?: string | null;
  publisherEmail?: string | null;
}

export async function saveAdminAppVersionApi(
  payload: SaveAdminAppVersionPayload
): Promise<AppVersionConfigDto & { message: string; logEntry?: AppUpdateLogEntry | null }> {
  const nowIso = new Date().toISOString();
  const currentUser = adminAuth.currentUser;
  const fallbackActorName =
    (payload.publisherName && payload.publisherName.trim()) ||
    currentUser?.displayName ||
    currentUser?.email ||
    'সুপার অ্যাডমিন';
  const fallbackActorEmail =
    (payload.publisherEmail && payload.publisherEmail.trim()) ||
    currentUser?.email ||
    null;

  const inferred = inferAppUpdateSourceFields({
    apkUrl: payload.apkUrl,
    uploadedApkUrl: payload.uploadedApkUrl ?? null,
    backupApkUrl: payload.backupApkUrl ?? null,
    downloadSource: payload.downloadSource ?? null,
  });

  const cleanFileName =
    typeof payload.apkFileName === 'string' && payload.apkFileName.trim()
      ? payload.apkFileName.trim()
      : inferred.uploadedApkUrl
        ? extractFileNameFromApkUrl(inferred.uploadedApkUrl)
        : null;
  const cleanFileSize =
    typeof payload.apkFileSize === 'number' && Number.isFinite(payload.apkFileSize) && payload.apkFileSize > 0
      ? Math.round(payload.apkFileSize)
      : null;

  const writeFirestoreAppVersionAndLog = async (writeSettingsDoc: boolean): Promise<AppUpdateLogEntry> => {
    const db = getPortalDb();
    if (writeSettingsDoc) {
      await setDoc(
        doc(db, 'settings', 'appVersion'),
        {
          latestVersion: payload.latestVersion,
          latestVersionCode: payload.latestVersionCode,
          apkUrl: inferred.apkUrl,
          uploadedApkUrl: inferred.uploadedApkUrl,
          backupApkUrl: inferred.backupApkUrl,
          apkFileName: cleanFileName,
          apkFileSize: cleanFileSize,
          downloadSource: inferred.downloadSource,
          releaseNotesBn: payload.releaseNotesBn,
          mandatory: payload.mandatory,
          updatedByUid: currentUser?.uid || null,
          updatedByName: fallbackActorName,
          updatedByEmail: fallbackActorEmail,
          updatedAtIso: nowIso,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }

    const logRef = await addDoc(collection(db, 'appUpdateLogs'), {
      latestVersion: payload.latestVersion,
      latestVersionCode: payload.latestVersionCode,
      apkUrl: inferred.apkUrl,
      uploadedApkUrl: inferred.uploadedApkUrl,
      backupApkUrl: inferred.backupApkUrl,
      apkFileName: cleanFileName,
      apkFileSize: cleanFileSize,
      downloadSource: inferred.downloadSource,
      releaseNotesBn: payload.releaseNotesBn,
      mandatory: payload.mandatory,
      publishedByUid: currentUser?.uid || null,
      publishedByName: fallbackActorName,
      publishedByEmail: fallbackActorEmail,
      publishedAtIso: nowIso,
      publishedAt: serverTimestamp(),
      isRollback: Boolean(payload.isRollback),
    });

    return {
      id: logRef.id,
      latestVersion: payload.latestVersion,
      latestVersionCode: payload.latestVersionCode,
      apkUrl: inferred.apkUrl,
      uploadedApkUrl: inferred.uploadedApkUrl,
      backupApkUrl: inferred.backupApkUrl,
      apkFileName: cleanFileName,
      apkFileSize: cleanFileSize,
      downloadSource: inferred.downloadSource,
      releaseNotesBn: payload.releaseNotesBn,
      mandatory: payload.mandatory,
      publishedAtIso: nowIso,
      publishedByName: fallbackActorName,
      publishedByEmail: fallbackActorEmail,
      isRollback: Boolean(payload.isRollback),
    };
  };

  type SaveAppVersionApiResponse = Partial<AppVersionConfigDto> & {
    ok?: boolean;
    errorCode?: string;
    message?: string;
    logWritten?: boolean;
    logEntry?: Record<string, unknown>;
  };

  let res: Response | null = null;
  let data: SaveAppVersionApiResponse | null = null;

  try {
    const headers = await getBearerHeaders(true, 'admin');
    res = await apiFetch('/api/admin/app-version', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    data = (await res.json().catch(() => ({}))) as SaveAppVersionApiResponse;
  } catch {
    res = null;
    data = null;
  }

  if (res && res.ok && data && data.ok !== false) {
    let createdLog: AppUpdateLogEntry | null = null;
    if (data.logWritten && data.logEntry && typeof data.logEntry.id === 'string') {
      createdLog = normalizeAppUpdateLogEntry(data.logEntry.id, data.logEntry);
    } else {
      // Production Worker may not persist downloadSource/backupApkUrl or appUpdateLogs yet — ensure both are saved in Firestore
      try {
        createdLog = await writeFirestoreAppVersionAndLog(true);
      } catch {
        // Primary Worker save succeeded; keep going without breaking save
      }
    }

    const normalized = normalizeAppVersionDto({
      configured: true,
      latestVersion: data.latestVersion ?? payload.latestVersion,
      latestVersionCode: data.latestVersionCode ?? payload.latestVersionCode,
      apkUrl: data.apkUrl ?? inferred.apkUrl,
      uploadedApkUrl: data.uploadedApkUrl ?? inferred.uploadedApkUrl,
      backupApkUrl: data.backupApkUrl ?? inferred.backupApkUrl,
      apkFileName: data.apkFileName ?? cleanFileName,
      apkFileSize: data.apkFileSize ?? cleanFileSize,
      downloadSource: data.downloadSource ?? inferred.downloadSource,
      releaseNotesBn: data.releaseNotesBn ?? payload.releaseNotesBn,
      mandatory: data.mandatory ?? payload.mandatory,
      updatedAtIso: data.updatedAtIso ?? nowIso,
      updatedByName: data.updatedByName ?? fallbackActorName,
      updatedByEmail: data.updatedByEmail ?? fallbackActorEmail,
    });

    return {
      ...normalized,
      logEntry: createdLog,
      message:
        data.message ||
        (payload.isRollback
          ? `v${payload.latestVersion} সফলভাবে আবার প্রকাশ করা হয়েছে।`
          : 'অ্যাপ আপডেট সফলভাবে প্রকাশ করা হয়েছে।'),
    };
  }

  if (!res || isEndpointNotImplementedOnWorker(res.status, data)) {
    const createdLog = await writeFirestoreAppVersionAndLog(true);
    return {
      configured: true,
      latestVersion: payload.latestVersion,
      latestVersionCode: payload.latestVersionCode,
      apkUrl: inferred.apkUrl,
      uploadedApkUrl: inferred.uploadedApkUrl,
      backupApkUrl: inferred.backupApkUrl,
      apkFileName: cleanFileName,
      apkFileSize: cleanFileSize,
      downloadSource: inferred.downloadSource,
      releaseNotesBn: payload.releaseNotesBn,
      mandatory: payload.mandatory,
      updatedAtIso: nowIso,
      updatedByName: fallbackActorName,
      updatedByEmail: fallbackActorEmail,
      logEntry: createdLog,
      message: payload.isRollback
        ? `v${payload.latestVersion} সফলভাবে আবার প্রকাশ করা হয়েছে।`
        : 'অ্যাপ আপডেট সফলভাবে প্রকাশ করা হয়েছে।',
    };
  }

  throw new Error(data?.message || 'অ্যাপ আপডেট তথ্য সংরক্ষণ করা যায়নি।');
}

// =============================================================================
// 2. Guest Plan Checkout (Prompt 21: /api/public/plan-checkout*)
// =============================================================================

export interface PublicPlanCheckoutCreateResponse {
  ok: true;
  reference: string;
  checkoutUrl: string;
  claimToken: string;
  amountBdt: number;
  smsCount: number;
  planName: string;
  planId?: string;
  existingAccount?: boolean;
}

export type PublicPlanCheckoutStatusKind =
  | 'payment_pending'
  | 'paid_unclaimed'
  | 'paid'
  | 'expired'
  | 'amount_mismatch'
  | 'refunded';

export interface PublicPlanCheckoutStatusResponse {
  ok: true;
  reference: string;
  status: PublicPlanCheckoutStatusKind | string;
  type?: string | null;
  planId: string | null;
  planName: string | null;
  packageId?: string | null;
  packageName?: string | null;
  source?: string | null;
  smsCount: number;
  amountBdt: number;
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string;
  transactionId: string | null;
  claimToken: string | null;
  existingAccount: boolean;
  paidAtIso?: string | null;
}

export interface PublicPlanCheckoutClaimResponse {
  ok: true;
  smsAdded: number;
  balanceAfter: number;
  planName: string;
  message: string;
}

export async function createPublicPlanCheckoutApi(payload: {
  planId: string;
  buyerName: string;
  buyerPhone: string;
  buyerEmail: string;
  idempotencyKey?: string;
  retryReference?: string;
}): Promise<PublicPlanCheckoutCreateResponse> {
  const returnUrls = getFrontendCheckoutReturnPayload(getActiveTenantRequestContext().tenantSlug);
  const res = await apiFetchWithOptions(
    '/api/public/plan-checkout',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getTenantRequestHeaders() },
      body: JSON.stringify({
        ...payload,
        ...returnUrls,
      }),
    },
    { timeoutMs: PAYMENT_CLIENT_TIMEOUT_MS }
  );
  const data = (await res.json().catch(() => ({}))) as Partial<PublicPlanCheckoutCreateResponse> & {
    ok?: boolean;
    errorCode?: string;
    message?: string;
    messageBn?: string;
    warningBn?: string;
    error?: string;
    purchaseId?: string;
    canRetry?: boolean;
  };
  const errMsg =
    (typeof data.message === 'string' && data.message.trim()) ||
    (typeof data.messageBn === 'string' && data.messageBn.trim()) ||
    (typeof data.warningBn === 'string' && data.warningBn.trim()) ||
    (typeof data.error === 'string' && data.error.trim()) ||
    'PayVerify পেমেন্ট সেশন তৈরি করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।';

  if (!res.ok || !data.ok) {
    const err = new Error(errMsg) as Error & {
      errorCode?: string;
      reference?: string;
      purchaseId?: string;
    };
    if (typeof data.errorCode === 'string') err.errorCode = data.errorCode;
    if (typeof data.reference === 'string') err.reference = data.reference;
    if (typeof data.purchaseId === 'string') err.purchaseId = data.purchaseId;
    throw err;
  }

  const checkoutUrl = typeof data.checkoutUrl === 'string' ? data.checkoutUrl.trim() : '';
  if (!/^https?:\/\//i.test(checkoutUrl)) {
    const err = new Error(
      (typeof data.warningBn === 'string' && data.warningBn.trim()) ||
        'PayVerify পেমেন্ট লিংক তৈরি হয়নি। পেমেন্ট সেটিংস যাচাই করে আবার চেষ্টা করুন।'
    ) as Error & { reference?: string };
    if (typeof data.reference === 'string') err.reference = data.reference;
    throw err;
  }

  return {
    ok: true,
    reference: String(data.reference || ''),
    checkoutUrl,
    claimToken: String(data.claimToken || ''),
    amountBdt: Number(data.amountBdt || 0),
    smsCount: Number(data.smsCount || 0),
    planName: String(data.planName || ''),
    planId: typeof data.planId === 'string' ? data.planId : payload.planId,
    existingAccount: Boolean(data.existingAccount),
  };
}

export async function fetchPublicPlanCheckoutStatusApi(params: {
  reference?: string;
  contact?: string;
  trxId?: string;
}): Promise<PublicPlanCheckoutStatusResponse> {
  const qs = new URLSearchParams();
  if (params.reference && params.reference.trim()) {
    qs.set('reference', params.reference.trim());
  }
  if (params.contact && params.contact.trim()) {
    qs.set('contact', params.contact.trim());
  }
  if (params.trxId && params.trxId.trim()) {
    qs.set('trxId', params.trxId.trim());
  }
  const res = await apiFetch(`/api/public/plan-checkout/status?${qs.toString()}`, {
    method: 'GET',
    cache: 'no-store',
    headers: { ...getTenantRequestHeaders() },
  });
  const data = (await res.json()) as Partial<PublicPlanCheckoutStatusResponse> & {
    ok?: boolean;
    errorCode?: string;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    const cleanRef = params.reference?.trim();
    if (
      res.status === 404 &&
      cleanRef &&
      !params.contact &&
      !params.trxId &&
      /^SXB-[A-Z0-9-]{6,40}$/i.test(cleanRef)
    ) {
      const fallbackRes = await apiFetch(
        `/api/public/purchases/${encodeURIComponent(cleanRef)}/status`,
        {
          method: 'GET',
          cache: 'no-store',
          headers: { ...getTenantRequestHeaders() },
        }
      ).catch(() => null);
      if (fallbackRes && fallbackRes.ok) {
        const fbData = (await fallbackRes.json().catch(() => ({}))) as Partial<PublicPlanCheckoutStatusResponse> & {
          ok?: boolean;
          paidAt?: string | null;
        };
        if (fbData.ok && fbData.reference) {
          return {
            ok: true,
            reference: String(fbData.reference || cleanRef),
            status: String(fbData.status || 'payment_pending'),
            type: typeof fbData.type === 'string' ? fbData.type : 'plan',
            planId: fbData.planId ?? null,
            planName: fbData.planName ?? null,
            packageId: fbData.packageId ?? null,
            packageName: fbData.packageName ?? null,
            source: typeof fbData.source === 'string' ? fbData.source : null,
            smsCount: Number(fbData.smsCount || 0),
            amountBdt: Number(fbData.amountBdt || 0),
            buyerName: '',
            buyerEmail: '',
            buyerPhone: '',
            transactionId: null,
            claimToken: null,
            existingAccount: false,
            paidAtIso: typeof fbData.paidAt === 'string' ? fbData.paidAt : null,
          };
        }
      }
    }
    throw new Error(data.message || 'অর্ডার তথ্য পাওয়া যায়নি।');
  }
  return {
    ok: true,
    reference: String(data.reference || params.reference || ''),
    status: String(data.status || 'payment_pending'),
    type: typeof data.type === 'string' ? data.type : 'plan',
    planId: data.planId ?? null,
    planName: data.planName ?? null,
    packageId: data.packageId ?? null,
    packageName: data.packageName ?? null,
    source: typeof data.source === 'string' ? data.source : null,
    smsCount: Number(data.smsCount || 0),
    amountBdt: Number(data.amountBdt || 0),
    buyerName: String(data.buyerName || ''),
    buyerEmail: String(data.buyerEmail || ''),
    buyerPhone: String(data.buyerPhone || ''),
    transactionId: data.transactionId ?? null,
    claimToken: typeof data.claimToken === 'string' && data.claimToken ? data.claimToken : null,
    existingAccount: Boolean(data.existingAccount),
    paidAtIso: typeof data.paidAtIso === 'string' ? data.paidAtIso : null,
  };
}

export async function claimPublicPlanCheckoutApi(
  payload: {
    reference: string;
    claimToken?: string | null;
  },
  portal: AuthPortalScope = 'merchant'
): Promise<PublicPlanCheckoutClaimResponse> {
  const headers = await getBearerHeaders(true, portal);
  const res = await apiFetch('/api/public/plan-checkout/claim', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      reference: payload.reference,
      ...(payload.claimToken ? { claimToken: payload.claimToken } : {}),
    }),
  });
  const data = (await res.json()) as Partial<PublicPlanCheckoutClaimResponse> & {
    ok?: boolean;
    errorCode?: string;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'প্ল্যান সক্রিয় করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।');
  }
  return {
    ok: true,
    smsAdded: Number(data.smsAdded || 0),
    balanceAfter: Number(data.balanceAfter || 0),
    planName: String(data.planName || ''),
    message: data.message || 'প্ল্যান সফলভাবে আপনার অ্যাকাউন্টে যুক্ত হয়েছে।',
  };
}

// =============================================================================
// 3. Paid-But-Unclaimed Recovery (/claim + Auto-Claim)
// =============================================================================

export interface VerifiedClaimPayload {
  claimToken: string;
  existingAccount: boolean;
  status: string;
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

function toVerifiedClaimPayload(statusRes: PublicPlanCheckoutStatusResponse): VerifiedClaimPayload {
  return {
    claimToken: statusRes.claimToken || '',
    existingAccount: Boolean(statusRes.existingAccount),
    status: statusRes.status,
    summary: {
      purchaseId: statusRes.reference,
      reference: statusRes.reference,
      planId: statusRes.planId,
      planName: String(statusRes.planName || 'SMS প্ল্যান'),
      smsCount: Number(statusRes.smsCount || 0),
      amountBdt: Number(statusRes.amountBdt || 0),
      transactionId: String(statusRes.transactionId || ''),
      paidAtIso: statusRes.paidAtIso ?? null,
      buyerName: statusRes.buyerName,
      buyerEmail: statusRes.buyerEmail,
      buyerPhone: statusRes.buyerPhone,
    },
  };
}

export async function verifyUnclaimedPaymentApi(payload: {
  contact: string;
  referenceOrTrx: string;
}): Promise<VerifiedClaimPayload> {
  const contact = payload.contact.trim();
  const code = payload.referenceOrTrx.trim();
  const looksLikeRef = /^(SXG-|PAY-|PUR_)/i.test(code);

  const attempts: Array<{ reference?: string; trxId?: string; contact: string }> = looksLikeRef
    ? [
        { reference: code, contact },
        { trxId: code, contact },
      ]
    : [
        { trxId: code, contact },
        { reference: code, contact },
      ];

  let lastStatusRes: PublicPlanCheckoutStatusResponse | null = null;
  let lastError: Error | null = null;

  for (const attempt of attempts) {
    try {
      const res = await fetchPublicPlanCheckoutStatusApi(attempt);
      lastStatusRes = res;
      if (res.status === 'paid_unclaimed') {
        return toVerifiedClaimPayload(res);
      }
      if (res.status === 'paid') {
        throw new Error('এই পেমেন্টটি ইতিমধ্যেই একটি অ্যাকাউন্টে যুক্ত করা হয়েছে। অনুগ্রহ করে লগইন করুন।');
      }
      if (res.status === 'expired') {
        throw new Error('এই অর্ডারটির পেমেন্টের সময়সীমা শেষ হয়ে গেছে এবং কোনো প্ল্যান চালু হয়নি।');
      }
      if (res.status === 'amount_mismatch') {
        throw new Error('পরিশোধিত টাকার পরিমাণ প্ল্যানের মূল্যের সাথে মেলেনি — সাপোর্টে যোগাযোগ করুন।');
      }
      if (res.status === 'refunded') {
        throw new Error('এই পেমেন্টটি রিফান্ড করা হয়েছে — এটি পুনরুদ্ধার করা যাবে না।');
      }
      throw new Error('এই পেমেন্টটি এখনো যাচাই চলছে। পেমেন্ট সম্পন্ন করে একটু পর আবার চেষ্টা করুন।');
    } catch (err) {
      if (lastStatusRes) throw err instanceof Error ? err : new Error('পেমেন্ট যাচাই করা যায়নি।');
      lastError = err instanceof Error ? err : new Error('পেমেন্ট পাওয়া যায়নি।');
    }
  }

  throw lastError || new Error('এই তথ্য অনুযায়ী কোনো পেমেন্ট পাওয়া যায়নি।');
}

export async function claimVerifiedPaymentApi(
  claimToken: string,
  portal: AuthPortalScope = 'merchant',
  reference: string = ''
): Promise<{ smsAdded: number; balanceAfter: number; planName: string; message: string }> {
  return claimPublicPlanCheckoutApi({ reference, claimToken }, portal);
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
