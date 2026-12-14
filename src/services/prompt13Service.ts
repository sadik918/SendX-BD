import { getActiveAuthPortal, getPortalAuth } from '../lib/firebase';
import type {
  AdminAuditRecord,
  BrandingSettings,
  LicenceLimitsConfig,
  LicencePaymentRecord,
  MaintenanceSettings,
  PlanRecord,
  PublicSettings,
  PublicSiteContent,
  PaymentPublicSettings,
  TenantOwnerAggregateRow,
  TenantSetupStepState,
  TenantStatus,
} from '../types/models';
import type { LicenceEdition } from '../utils/prompt04Rules';
import type { LicenceLifecycleState } from '../utils/prompt13Rules';
import { apiFetch } from '../config/apiConfig';
import { getStoredSessionId } from './prompt11Service';

// =============================================================================
// Active Tenant Context (Synced by App/Router, Injected on All /api Calls)
// =============================================================================

let activeTenantId: string | null = null;
let activeTenantSlug: string | null = null;

export function setActiveTenantRequestContext(ctx: {
  tenantId?: string | null;
  tenantSlug?: string | null;
}): void {
  activeTenantId = ctx.tenantId ? String(ctx.tenantId).trim() || null : null;
  activeTenantSlug = ctx.tenantSlug ? String(ctx.tenantSlug).trim().toLowerCase() || null : null;
}

export function getActiveTenantRequestContext(): {
  tenantId: string | null;
  tenantSlug: string | null;
} {
  return {
    tenantId: activeTenantId,
    tenantSlug: activeTenantSlug,
  };
}

export function getTenantRequestHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  if (activeTenantId) headers['x-sendx-tenant'] = activeTenantId;
  if (activeTenantSlug) headers['x-sendx-tenant-slug'] = activeTenantSlug;
  return headers;
}

async function getAuthHeaders(includeJson: boolean = true): Promise<Record<string, string>> {
  const portal = getActiveAuthPortal();
  const user = getPortalAuth(portal).currentUser;
  if (!user) throw new Error('লগইন সেশন পাওয়া যায়নি।');
  const token = await user.getIdToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    ...getTenantRequestHeaders(),
  };
  const sid = getStoredSessionId(portal);
  if (sid) headers['x-sendx-session'] = sid;
  if (includeJson) headers['Content-Type'] = 'application/json';
  return headers;
}

// =============================================================================
// Public Tenant Context
// =============================================================================

export interface PublicTenantContextResponse {
  ok: boolean;
  isTenant: boolean;
  notFoundSlug?: boolean;
  tenantId: string | null;
  tenantSlug: string | null;
  brandName?: string;
  edition?: LicenceEdition;
  status?: TenantStatus;
  setupCompleted?: boolean;
  comingSoon?: boolean;
  setupSteps?: TenantSetupStepState;
  branding?: Omit<BrandingSettings, 'logoSavedAt' | 'updatedAt'>;
  publicSettings?: PublicSettings;
  publicSite?: Omit<PublicSiteContent, 'updatedAt'>;
  paymentPublic?: PaymentPublicSettings;
  maintenance?: Omit<MaintenanceSettings, 'updatedAt'>;
  plans?: PlanRecord[];
  lifecycle?: {
    phase: string;
    allowNewRegistrations: boolean;
    allowNewPurchases: boolean;
    bannerBn: string | null;
    bannerEn: string | null;
  };
}

export async function fetchPublicTenantContextApi(params?: {
  tenantSlug?: string | null;
  tenantId?: string | null;
}): Promise<PublicTenantContextResponse> {
  const headers: Record<string, string> = {};
  const qs = new URLSearchParams();
  if (params?.tenantId) {
    headers['x-sendx-tenant'] = params.tenantId;
    qs.set('tenantId', params.tenantId);
  }
  if (params?.tenantSlug) {
    headers['x-sendx-tenant-slug'] = params.tenantSlug;
    qs.set('tenantSlug', params.tenantSlug);
  }
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const res = await apiFetch(`/api/public/tenant-context${suffix}`, { headers });
  if (res.status === 404) {
    return {
      ok: false,
      isTenant: false,
      notFoundSlug: true,
      tenantId: null,
      tenantSlug: params?.tenantSlug ?? null,
    };
  }
  const data = (await res.json()) as Partial<PublicTenantContextResponse>;
  if (!res.ok) {
    return {
      ok: false,
      isTenant: false,
      tenantId: null,
      tenantSlug: null,
    };
  }
  return {
    ok: data.ok !== false,
    isTenant: Boolean(data.isTenant),
    tenantId: data.tenantId ?? null,
    tenantSlug: data.tenantSlug ?? null,
    ...data,
  };
}

// =============================================================================
// Guided Provider Setup Wizard (/setup/:token)
// =============================================================================

export interface TenantSetupInfo {
  ok: boolean;
  tenantId: string;
  slug: string;
  brandName: string;
  edition: LicenceEdition;
  boundDomain: string;
  allowedDomains: string[];
  ownerClaimed: boolean;
  ownerEmailMasked: string | null;
  setupCompleted: boolean;
  setupSteps: TenantSetupStepState;
  branding: {
    brandName: string;
    logoUrl?: string | null;
    accentColor: string;
    supportPhone: string;
    supportEmail: string;
  };
  payverifyStatus: {
    configured: boolean;
    baseUrl: string;
    storeKeyMasked: string | null;
    webhookSecretMasked: string | null;
  };
  activePhonesCount: number;
  plansCount: number;
}

export async function fetchTenantSetupInfoApi(token: string): Promise<TenantSetupInfo> {
  const res = await apiFetch(`/api/public/tenant-setup/${encodeURIComponent(token)}`);
  const data = (await res.json()) as TenantSetupInfo & { message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'সেটআপ লিংকটি সঠিক নয় বা মেয়াদ শেষ হয়েছে।');
  }
  return data;
}

export async function submitTenantSetupStepApi(
  token: string,
  body: Record<string, unknown>
): Promise<{
  ok: boolean;
  setupSteps?: TenantSetupStepState;
  setupCompleted?: boolean;
  allowedDomains?: string[];
  hasPhone?: boolean;
  hasTestSent?: boolean;
  planId?: string;
  message?: string;
}> {
  const user = getPortalAuth('admin').currentUser;
  if (!user) throw new Error('অনুগ্রহ করে প্রথমে লগইন বা সাইন-আপ করুন।');
  const idToken = await user.getIdToken();
  const res = await apiFetch(`/api/public/tenant-setup/${encodeURIComponent(token)}/step`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    setupSteps?: TenantSetupStepState;
    setupCompleted?: boolean;
    allowedDomains?: string[];
    hasPhone?: boolean;
    hasTestSent?: boolean;
    planId?: string;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'সেটআপ ধাপটি সংরক্ষণ করা যায়নি।');
  }
  return {
    ok: true,
    setupSteps: data.setupSteps,
    setupCompleted: data.setupCompleted,
    allowedDomains: data.allowedDomains,
    hasPhone: data.hasPhone,
    hasTestSent: data.hasTestSent,
    planId: data.planId,
    message: data.message,
  };
}

// =============================================================================
// Tenant Admin Self-Service Licence, Usage & Support-Access
// =============================================================================

export interface TenantLicenceStatusResponse {
  ok: boolean;
  isPlatform: boolean;
  tenantId?: string;
  slug?: string;
  brandName?: string;
  edition?: LicenceEdition;
  status?: TenantStatus;
  setupCompleted?: boolean;
  maskedLicenceKey?: string | null;
  isLifetime?: boolean;
  expiresAtMs?: number | null;
  limits?: LicenceLimitsConfig;
  usage?: {
    customerCount: number;
    onlinePhonesCount: number;
    totalPhonesCount: number;
    monthlySmsUsed: number;
  };
  lifecycle: LicenceLifecycleState;
  supportAccess?: {
    enabled: boolean;
    expiresAtMs: number | null;
    remainingHours: number | null;
    lastOwnerInspectionAtMs: number | null;
    lastOwnerEmailMasked: string | null;
  };
  ownerAccessLogs?: Array<AdminAuditRecord & { createdAtMs?: number | null }>;
}

export async function fetchTenantLicenceStatusApi(): Promise<TenantLicenceStatusResponse> {
  const headers = await getAuthHeaders(false);
  const res = await apiFetch('/api/admin/tenant-licence-status', { method: 'GET', headers });
  const data = (await res.json()) as TenantLicenceStatusResponse & { message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'লাইসেন্স ও সীমা তথ্য লোড করা যায়নি।');
  }
  return data;
}

export async function toggleTenantSupportAccessApi(
  enabled: boolean,
  durationHours: number = 24
): Promise<{ enabled: boolean; expiresAtMs: number | null; message: string }> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch('/api/admin/support-access', {
    method: 'POST',
    headers,
    body: JSON.stringify({ enabled, durationHours }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    enabled?: boolean;
    expiresAtMs?: number | null;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'সাপোর্ট-অ্যাক্সেস পরিবর্তন করা যায়নি।');
  }
  return {
    enabled: Boolean(data.enabled),
    expiresAtMs: data.expiresAtMs ?? null,
    message: data.message || 'আপডেট হয়েছে।',
  };
}

export async function seedTenantPlansApi(): Promise<{ seeded: boolean; message: string }> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch('/api/admin/tenant-plans/seed', {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as { ok?: boolean; seeded?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'প্যাকেজ যোগ করা যায়নি।');
  }
  return { seeded: Boolean(data.seeded), message: data.message || 'সম্পন্ন হয়েছে।' };
}

// =============================================================================
// Platform Owner Provider Oversight ("প্রোভাইডার")
// =============================================================================

export interface CreateProviderPayload {
  brandName: string;
  buyerName?: string;
  buyerContact?: string;
  slug?: string;
  edition: LicenceEdition;
  boundDomain: string;
  allowedDomains?: string;
  isLifetime: boolean;
  expiryDate?: string;
  allowedPhones: number;
  maxCustomers: number;
  maxWebsitesPerCustomer: number;
  monthlySmsCap: number;
  supportLevelNote?: string;
  pricePaidBdt?: number | null;
}

export interface CreatedProviderResponse {
  ok: boolean;
  tenantId: string;
  slug: string;
  licenceId: string;
  licenceKey: string;
  maskedKey: string;
  setupUrl: string;
  message: string;
}

export async function fetchPlatformProvidersApi(): Promise<{
  providers: TenantOwnerAggregateRow[];
  licenceRevenueSummary: { totalLicenceRevenueBdt: number; paymentCount: number };
}> {
  const headers = await getAuthHeaders(false);
  const res = await apiFetch('/api/admin/providers', { method: 'GET', headers });
  const data = (await res.json()) as {
    ok?: boolean;
    providers?: TenantOwnerAggregateRow[];
    licenceRevenueSummary?: { totalLicenceRevenueBdt: number; paymentCount: number };
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'প্রোভাইডার তালিকা লোড করা যায়নি।');
  }
  return {
    providers: data.providers ?? [],
    licenceRevenueSummary: data.licenceRevenueSummary ?? {
      totalLicenceRevenueBdt: 0,
      paymentCount: 0,
    },
  };
}

export async function createProviderTenantApi(
  payload: CreateProviderPayload
): Promise<CreatedProviderResponse> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch('/api/admin/providers', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as CreatedProviderResponse & { message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'প্রোভাইডার তৈরি করা যায়নি।');
  }
  return data;
}

export async function updateProviderLimitsApi(
  tenantId: string,
  payload: {
    reason: string;
    edition: LicenceEdition;
    allowedPhones: number;
    maxCustomers: number;
    maxWebsitesPerCustomer: number;
    monthlySmsCap: number;
    boundDomain?: string;
    allowedDomains?: string;
    supportLevelNote?: string;
    isLifetime?: boolean;
    expiryDate?: string;
  }
): Promise<string> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch(`/api/admin/providers/${encodeURIComponent(tenantId)}/limits`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'সীমা ও মেয়াদ হালনাগাদ করা যায়নি।');
  }
  return data.message || 'আপডেট হয়েছে।';
}

export async function suspendProviderApi(tenantId: string, reason: string): Promise<string> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch(`/api/admin/providers/${encodeURIComponent(tenantId)}/suspend`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ reason }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) throw new Error(data.message || 'স্থগিত করা যায়নি।');
  return data.message || 'স্থগিত হয়েছে।';
}

export async function reactivateProviderApi(tenantId: string, reason?: string): Promise<string> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch(`/api/admin/providers/${encodeURIComponent(tenantId)}/reactivate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ reason }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) throw new Error(data.message || 'পুনরায় চালু করা যায়নি।');
  return data.message || 'পুনরায় চালু হয়েছে।';
}

export async function resetProviderBindingApi(tenantId: string, reason: string): Promise<string> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch(`/api/admin/providers/${encodeURIComponent(tenantId)}/reset-binding`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ reason }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) throw new Error(data.message || 'ফোন বাইন্ডিং রিসেট করা যায়নি।');
  return data.message || 'রিসেট হয়েছে।';
}

export async function fetchLicencePaymentsApi(): Promise<LicencePaymentRecord[]> {
  const headers = await getAuthHeaders(false);
  const res = await apiFetch('/api/admin/licence-payments', { method: 'GET', headers });
  const data = (await res.json()) as { ok?: boolean; items?: LicencePaymentRecord[]; message?: string };
  if (!res.ok || !data.ok) throw new Error(data.message || 'লাইসেন্স পেমেন্ট লোড করা যায়নি।');
  return data.items ?? [];
}

export async function recordProviderPaymentApi(
  tenantId: string,
  payload: { amountBdt: number; paymentMethod?: string; reference?: string; note?: string }
): Promise<{ payment: LicencePaymentRecord; message: string }> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch(`/api/admin/providers/${encodeURIComponent(tenantId)}/payments`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { ok?: boolean; payment?: LicencePaymentRecord; message?: string };
  if (!res.ok || !data.ok || !data.payment) {
    throw new Error(data.message || 'পেমেন্ট রেকর্ড করা যায়নি।');
  }
  return { payment: data.payment, message: data.message || 'সংরক্ষিত হয়েছে।' };
}

export async function exportProviderMetadataApi(tenantId: string, slug: string): Promise<void> {
  const headers = await getAuthHeaders(false);
  const res = await apiFetch(`/api/admin/providers/${encodeURIComponent(tenantId)}/export`, {
    method: 'GET',
    headers,
  });
  const data = (await res.json()) as { ok?: boolean; exportData?: unknown; message?: string };
  if (!res.ok || !data.ok || !data.exportData) {
    throw new Error(data.message || 'টেন্যান্ট এক্সপোর্ট তৈরি করা যায়নি।');
  }
  const blob = new Blob([JSON.stringify(data.exportData, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `sendx-provider-${slug || tenantId}-metadata.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function softDeleteProviderApi(
  tenantId: string,
  reason: string,
  confirmText: string
): Promise<string> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch(`/api/admin/providers/${encodeURIComponent(tenantId)}/soft-delete`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ reason, confirmText }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) throw new Error(data.message || 'সফট-ডিলিট করা যায়নি।');
  return data.message || 'সফট-ডিলিট হয়েছে।';
}

export async function restoreProviderApi(tenantId: string): Promise<string> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch(`/api/admin/providers/${encodeURIComponent(tenantId)}/restore`, {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) throw new Error(data.message || 'পুনরুদ্ধার করা যায়নি।');
  return data.message || 'পুনরুদ্ধার হয়েছে।';
}

export async function purgeProviderApi(tenantId: string): Promise<string> {
  const headers = await getAuthHeaders(true);
  const res = await apiFetch(`/api/admin/providers/${encodeURIComponent(tenantId)}/purge`, {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) throw new Error(data.message || 'স্থায়ীভাবে মুছে ফেলা যায়নি।');
  return data.message || 'স্থায়ীভাবে মুছে ফেলা হয়েছে।';
}

export interface ProviderSupportInspection {
  tenantId: string;
  brandName: string;
  remainingHours: number | null;
  queueDepth: number;
  devices: Array<{
    deviceId: string;
    deviceName: string;
    status: string;
    paused: boolean;
    lastSeenMs: number | null;
  }>;
  recentFailures: Array<{
    id: string;
    maskedRecipient: string;
    failureReason: string;
    smsType: string;
    createdAtMs: number | null;
  }>;
}

export async function inspectProviderDiagnosticsApi(
  tenantId: string
): Promise<ProviderSupportInspection> {
  const headers = await getAuthHeaders(false);
  const res = await apiFetch(
    `/api/admin/providers/${encodeURIComponent(tenantId)}/support-inspect`,
    { method: 'GET', headers }
  );
  const data = (await res.json()) as {
    ok?: boolean;
    inspection?: ProviderSupportInspection;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.inspection) {
    throw new Error(data.message || 'সাপোর্ট-অ্যাক্সেস ডায়াগনস্টিকস লোড করা যায়নি।');
  }
  return data.inspection;
}
