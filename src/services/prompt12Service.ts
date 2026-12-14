import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { getActiveAuthPortal, getPortalAuth, getPortalDb, type AuthPortalScope } from '../lib/firebase';
import type {
  ApiKeyMode,
  CustomerSandboxAdminSummary,
  DeveloperDocsCmsConfig,
  DeveloperFaqItem,
  PlaygroundHistoryRecord,
  SandboxKeyRecord,
  SandboxMessageRecord,
} from '../types/models';
import {
  DEFAULT_DEVELOPER_DOCS_CMS,
  normalizePlaygroundHistoryRecord,
  sanitizeDeveloperDocsCms,
  type ApiEndpointSpec,
  type ApiErrorReferenceItem,
  type PlaygroundEndpointId,
  type SandboxTestNumberRule,
} from '../utils/prompt12Rules';
import { apiFetch, getPublicApiBaseUrl } from '../config/apiConfig';
import { getStoredSessionId } from './prompt11Service';
import { getTenantRequestHeaders } from './prompt13Service';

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

function getTimeMsSafe(item: { createdAtMs?: number; createdAt?: { toMillis?: () => number } | null }): number {
  if (typeof item.createdAtMs === 'number' && Number.isFinite(item.createdAtMs)) {
    return item.createdAtMs;
  }
  if (item.createdAt && typeof item.createdAt.toMillis === 'function') {
    return item.createdAt.toMillis();
  }
  return 0;
}

// =============================================================================
// Customer Real-Time Subscriptions (Prompt 12)
// =============================================================================

export function subscribeSandboxKey(
  uid: string,
  onChange: (key: SandboxKeyRecord | null) => void
): Unsubscribe {
  return onSnapshot(
    doc(getPortalDb('merchant'), 'sandboxKeys', uid),
    (snap) => {
      onChange(snap.exists() ? (snap.data() as SandboxKeyRecord) : null);
    },
    () => {
      onChange(null);
    }
  );
}

export function subscribeSandboxMessages(
  uid: string,
  onChange: (messages: SandboxMessageRecord[]) => void
): Unsubscribe {
  const q = query(
    collection(getPortalDb('merchant'), 'sandboxMessages'),
    where('userId', '==', uid),
    limit(100)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<SandboxMessageRecord, 'id'>),
        }))
        .sort((a, b) => getTimeMsSafe(b) - getTimeMsSafe(a));
      onChange(items);
    },
    () => {
      onChange([]);
    }
  );
}

export async function revokeSandboxKey(uid: string): Promise<void> {
  try {
    await deleteDoc(doc(getPortalDb('merchant'), 'sandboxKeys', uid));
    return;
  } catch (directError) {
    try {
      const headers = await getAuthHeaders(false, 'merchant');
      const res = await apiFetch('/api/customer/sandbox-key', {
        method: 'DELETE',
        headers,
      });
      if (res.ok) return;
    } catch {
      // Fall through to throw direct error
    }
    throw directError;
  }
}

export function subscribePlaygroundHistory(
  uid: string,
  onChange: (items: PlaygroundHistoryRecord[]) => void
): Unsubscribe {
  const q = query(
    collection(getPortalDb('merchant'), 'playgroundHistory'),
    where('userId', '==', uid),
    limit(60)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => normalizePlaygroundHistoryRecord(d.id, d.data() as Record<string, unknown>))
        .sort((a, b) => getTimeMsSafe(b) - getTimeMsSafe(a));
      onChange(items);
    },
    () => {
      onChange([]);
    }
  );
}

export interface CustomerSandboxUsageState {
  sandboxCallsTotal: number;
  sandboxDisabledByAdmin: boolean;
  sandboxDisabledReasonBn: string | null;
  webhookFailuresTotal: number;
  webhooksPaused: boolean;
  pausedReasonBn: string | null;
}

export function subscribeCustomerSandboxUsage(
  uid: string,
  onChange: (usage: CustomerSandboxUsageState | null) => void
): Unsubscribe {
  return onSnapshot(
    doc(getPortalDb('merchant'), 'customerSandboxUsage', uid),
    (snap) => {
      if (!snap.exists()) {
        onChange(null);
        return;
      }
      const d = snap.data();
      onChange({
        sandboxCallsTotal: Number(d.sandboxCallsTotal || 0),
        sandboxDisabledByAdmin: Boolean(d.sandboxDisabledByAdmin),
        sandboxDisabledReasonBn:
          typeof d.sandboxDisabledReasonBn === 'string' ? d.sandboxDisabledReasonBn : null,
        webhookFailuresTotal: Number(d.webhookFailuresTotal || 0),
        webhooksPaused: Boolean(d.webhooksPaused),
        pausedReasonBn: typeof d.pausedReasonBn === 'string' ? d.pausedReasonBn : null,
      });
    },
    () => {
      onChange(null);
    }
  );
}

export function subscribeDeveloperDocsCms(
  onChange: (cms: Omit<DeveloperDocsCmsConfig, 'updatedAt'>) => void,
  tenantId: string | null = null
): Unsubscribe {
  const portalDb = getPortalDb();
  const ref = tenantId
    ? doc(portalDb, 'tenantSettings', `${tenantId}_developerDocs`)
    : doc(portalDb, 'settings', 'developerDocs');
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onChange(DEFAULT_DEVELOPER_DOCS_CMS);
        return;
      }
      onChange(sanitizeDeveloperDocsCms(snap.data() as Partial<DeveloperDocsCmsConfig>));
    },
    () => {
      onChange(DEFAULT_DEVELOPER_DOCS_CMS);
    }
  );
}

// =============================================================================
// Customer Sandbox, Playground & Webhook Resend APIs
// =============================================================================

export async function generateOrReplaceSandboxKeyApi(): Promise<{
  rawKey: string;
  maskedKey: string;
  message: string;
}> {
  const headers = await getAuthHeaders(true, 'merchant');
  const res = await apiFetch('/api/customer/sandbox-key', {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    sandboxKey?: string;
    maskedKey?: string;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.sandboxKey) {
    throw new Error(data.message || 'স্যান্ডবক্স টেস্ট কী তৈরি করা যায়নি।');
  }
  return {
    rawKey: data.sandboxKey,
    maskedKey: data.maskedKey || '',
    message: data.message || 'স্যান্ডবক্স টেস্ট কী তৈরি হয়েছে।',
  };
}

export async function resendCustomerWebhookLogApi(logId: string): Promise<{
  delivered: boolean;
  logId: string;
  eventId: string;
  httpStatus: number | null;
  durationMs: number;
  failureHintBn: string | null;
  failureHintEn: string | null;
  messageBn: string;
}> {
  const headers = await getAuthHeaders(true, 'merchant');
  const res = await apiFetch(`/api/customer/webhook/logs/${encodeURIComponent(logId)}/resend`, {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    delivered?: boolean;
    logId?: string;
    eventId?: string;
    httpStatus?: number | null;
    durationMs?: number;
    failureHintBn?: string | null;
    failureHintEn?: string | null;
    messageBn?: string;
    message?: string;
  };
  if (!res.ok && data.delivered === undefined) {
    throw new Error(data.messageBn || data.message || 'Webhook পুনরায় পাঠানো যায়নি।');
  }
  return {
    delivered: Boolean(data.delivered),
    logId: data.logId || '',
    eventId: data.eventId || '',
    httpStatus: data.httpStatus ?? null,
    durationMs: Number(data.durationMs || 0),
    failureHintBn: data.failureHintBn ?? null,
    failureHintEn: data.failureHintEn ?? null,
    messageBn: data.messageBn || data.message || 'রিসেন্ড সম্পন্ন হয়েছে।',
  };
}

export interface PlaygroundExecuteResponse {
  ok: boolean;
  apiHttpStatus: number;
  apiOk: boolean;
  durationMs: number;
  mode: ApiKeyMode;
  displayedRequest: {
    method: 'GET' | 'POST';
    url: string;
    headers: Record<string, string>;
    body?: Record<string, unknown>;
  };
  responseJson: Record<string, unknown>;
}

export async function executePlaygroundRequestApi(payload: {
  mode: ApiKeyMode;
  endpoint: PlaygroundEndpointId;
  optionalApiKey?: string;
  confirmLiveText?: string;
  payload: Record<string, unknown>;
}): Promise<PlaygroundExecuteResponse> {
  const headers = await getAuthHeaders(true, 'merchant');
  const res = await apiFetch('/api/customer/playground/execute', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as Partial<PlaygroundExecuteResponse> & {
    errorCode?: string;
    message?: string;
  };
  if (!res.ok || !data.displayedRequest) {
    throw new Error(data.message || 'API প্লেগ্রাউন্ড রিকোয়েস্ট ব্যর্থ হয়েছে।');
  }
  return data as PlaygroundExecuteResponse;
}

// =============================================================================
// Public Developer Docs & Owner CMS APIs
// =============================================================================

export interface PublicDeveloperDocsPayload {
  baseUrl: string;
  endpoints: readonly ApiEndpointSpec[];
  errors: readonly ApiErrorReferenceItem[];
  testNumbers: readonly SandboxTestNumberRule[];
  rateLimits: {
    sendApiPerMinPerKey: number;
    sandboxApiPerMinPerKey: number;
    sendApiPerMinPerIp: number;
  };
  cms: Omit<DeveloperDocsCmsConfig, 'updatedAt'>;
}

export async function fetchPublicDeveloperDocsApi(): Promise<PublicDeveloperDocsPayload> {
  const res = await apiFetch('/api/public/developer-docs', {
    headers: { ...getTenantRequestHeaders() },
  });
  const data = (await res.json()) as Partial<PublicDeveloperDocsPayload> & {
    ok?: boolean;
    message?: string;
  };
  if (!res.ok || !data.endpoints) {
    throw new Error(data.message || 'ডেভেলপার ডকুমেন্টেশন লোড করা যায়নি।');
  }
  return {
    baseUrl: getPublicApiBaseUrl(),
    endpoints: data.endpoints,
    errors: data.errors || [],
    testNumbers: data.testNumbers || [],
    rateLimits: data.rateLimits || {
      sendApiPerMinPerKey: 60,
      sandboxApiPerMinPerKey: 20,
      sendApiPerMinPerIp: 120,
    },
    cms: data.cms || DEFAULT_DEVELOPER_DOCS_CMS,
  };
}

export async function saveAdminDeveloperDocsApi(payload: {
  introBn: string;
  introEn: string;
  faqs: DeveloperFaqItem[];
}): Promise<{ cms: Omit<DeveloperDocsCmsConfig, 'updatedAt'>; message: string }> {
  const headers = await getAuthHeaders(true, 'admin');
  const res = await apiFetch('/api/admin/developer-docs', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    cms?: Omit<DeveloperDocsCmsConfig, 'updatedAt'>;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.cms) {
    throw new Error(data.message || 'ডেভেলপার ডক্স সংরক্ষণ করা যায়নি।');
  }
  return {
    cms: data.cms,
    message: data.message || 'সংরক্ষিত হয়েছে।',
  };
}

// =============================================================================
// Admin Sandbox & Webhook Health Controls
// =============================================================================

export async function fetchAdminSandboxWebhooksSummaryApi(): Promise<
  Record<string, CustomerSandboxAdminSummary>
> {
  const headers = await getAuthHeaders(false, 'admin');
  const res = await apiFetch('/api/admin/sandbox-webhooks/summary', { headers });
  const data = (await res.json()) as {
    ok?: boolean;
    items?: CustomerSandboxAdminSummary[];
    message?: string;
  };
  if (!res.ok || !Array.isArray(data.items)) {
    throw new Error(data.message || 'স্যান্ডবক্স ও Webhook তথ্য লোড করা যায়নি।');
  }
  const map: Record<string, CustomerSandboxAdminSummary> = {};
  for (const item of data.items) {
    map[item.userId] = item;
  }
  return map;
}

export async function adminToggleCustomerSandboxApi(
  uid: string,
  disabled: boolean,
  reason: string
): Promise<{ sandboxDisabledByAdmin: boolean; message: string }> {
  const headers = await getAuthHeaders(true, 'admin');
  const res = await apiFetch(`/api/admin/customers/${encodeURIComponent(uid)}/sandbox-toggle`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ disabled, reason }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    sandboxDisabledByAdmin?: boolean;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'স্যান্ডবক্স অবস্থা পরিবর্তন করা যায়নি।');
  }
  return {
    sandboxDisabledByAdmin: Boolean(data.sandboxDisabledByAdmin),
    message: data.message || 'স্যান্ডবক্স অবস্থা আপডেট হয়েছে।',
  };
}

export async function adminToggleCustomerWebhookApi(
  uid: string,
  paused: boolean,
  reason: string
): Promise<{ webhooksPaused: boolean; message: string }> {
  const headers = await getAuthHeaders(true, 'admin');
  const res = await apiFetch(`/api/admin/customers/${encodeURIComponent(uid)}/webhook-toggle`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ paused, reason }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    webhooksPaused?: boolean;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'Webhook অবস্থা পরিবর্তন করা যায়নি।');
  }
  return {
    webhooksPaused: Boolean(data.webhooksPaused),
    message: data.message || 'Webhook অবস্থা আপডেট হয়েছে।',
  };
}
