// =============================================================================
// Pure Helpers for Admin Tabs (Gateway Phone, Launch Checklist, Alerts,
// Customers Filtering/Pagination, Coupons, Clipboard Fallback)
// =============================================================================

import type {
  AnnouncementRecord,
  AnnouncementTone,
  CouponDiscountType,
  CouponRecord,
  GatewayAlertRecord,
  GatewayDeviceRecord,
  OwnerAlertRecord,
  PlanRecord,
  PublicSettings,
  PurchaseRecord,
  SimStockEntry,
  SmsMessageRecord,
  UserProfile,
  UserSessionRecord,
} from '../types/models';
import {
  computePhoneSyncedBundleSummary,
  extractFlexibleTimestampMs,
  extractGatewayPhoneInfo,
  isDeviceOnline,
} from './gatewayRules';
import type { AdminTabId } from './portalRules';
import { isValidPublicContactValue } from './portalRules';

// =============================================================================
// 1. Gateway Phone Helpers (Real API Error + Relative Last Seen)
// =============================================================================

export interface PairingErrorPresentation {
  messageBn: string;
  guidanceBn: string;
  codeHint?: string;
}

export function buildPairingApiErrorPresentation(params: {
  httpStatus?: number | null;
  apiMessage?: string | null;
  apiError?: string | null;
  errorCode?: string | null;
  fallbackError?: unknown;
}): PairingErrorPresentation {
  const rawMessage =
    (typeof params.apiMessage === 'string' && params.apiMessage.trim()) ||
    (typeof params.apiError === 'string' && params.apiError.trim()) ||
    (params.fallbackError instanceof Error && params.fallbackError.message.trim()) ||
    '';

  const status = typeof params.httpStatus === 'number' && params.httpStatus > 0 ? params.httpStatus : null;
  const code = typeof params.errorCode === 'string' && params.errorCode.trim() ? params.errorCode.trim() : undefined;

  if (status === 401) {
    return {
      messageBn: rawMessage
        ? `অনুমোদন ব্যর্থ (HTTP 401): ${rawMessage}`
        : 'আপনার অ্যাডমিন লগইন সেশন মেয়াদোত্তীর্ণ হয়েছে (HTTP 401)।',
      guidanceBn: 'অনুগ্রহ করে অ্যাডমিন প্যানেল থেকে লগআউট করে আবার লগইন করুন, তারপর পুনরায় চেষ্টা করুন।',
      codeHint: code,
    };
  }

  if (status === 403) {
    return {
      messageBn: rawMessage
        ? `অনুমতি নেই (HTTP 403): ${rawMessage}`
        : 'পেয়ারিং কোড তৈরির অনুমতি এই অ্যাকাউন্টে নেই (HTTP 403)।',
      guidanceBn: 'সুপার অ্যাডমিন বা পেয়ারিং অনুমতিযুক্ত অ্যাকাউন্ট দিয়ে লগইন আছে কিনা নিশ্চিত করুন।',
      codeHint: code,
    };
  }

  if (status === 429) {
    return {
      messageBn: rawMessage
        ? `অতিরিক্ত অনুরোধ (HTTP 429): ${rawMessage}`
        : 'অনেকবার কোড তৈরির চেষ্টা করা হয়েছে (HTTP 429)।',
      guidanceBn: 'অনুগ্রহ করে ১-২ মিনিট অপেক্ষা করে আবার চেষ্টা করুন।',
      codeHint: code,
    };
  }

  if (status === 501) {
    return {
      messageBn: rawMessage
        ? `সার্ভার রুট অপ্রস্তুত (HTTP 501): ${rawMessage}`
        : 'API সার্ভারে পেয়ারিং কোড তৈরির রুট এখনো সক্রিয় নয় (HTTP 501)।',
      guidanceBn: 'Cloudflare Worker বা ব্যাকএন্ড API-তে /api/admin/pairing-code সক্রিয় আছে কিনা পরীক্ষা করুন।',
      codeHint: code,
    };
  }

  if (status && status >= 500) {
    return {
      messageBn: rawMessage
        ? `সার্ভার ত্রুটি (HTTP ${status}): ${rawMessage}`
        : `API সার্ভারে অভ্যন্তরীণ ত্রুটি হয়েছে (HTTP ${status})।`,
      guidanceBn: 'সার্ভারের পরিবেশ ভেরিয়েবল (Firebase credentials) ও ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।',
      codeHint: code,
    };
  }

  if (rawMessage) {
    return {
      messageBn: status ? `পেয়ারিং কোড ত্রুটি (HTTP ${status}): ${rawMessage}` : rawMessage,
      guidanceBn: 'আপনার ইন্টারনেট সংযোগ ও API সার্ভারের অবস্থা যাচাই করে নিচের "আবার চেষ্টা করুন" বাটনে চাপুন।',
      codeHint: code,
    };
  }

  return {
    messageBn: 'API সার্ভারের সাথে সংযোগ স্থাপন করা যায়নি — পেয়ারিং কোড তৈরি হয়নি।',
    guidanceBn: 'ইন্টারনেট সংযোগ ও API সার্ভার চালু আছে কিনা দেখে আবার চেষ্টা করুন।',
    codeHint: code,
  };
}

export function formatRelativeLastSeenBn(
  lastSeenMs: number | null,
  nowMs: number = Date.now()
): string {
  if (!lastSeenMs || !Number.isFinite(lastSeenMs)) {
    return 'এখনও সংকেত আসেনি';
  }
  const diffSec = Math.max(0, Math.floor((nowMs - lastSeenMs) / 1000));
  if (diffSec < 45) return 'এইমাত্র';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} মিনিট আগে`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} ঘণ্টা আগে`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} দিন আগে`;
}

// =============================================================================
// 2. Dashboard Launch Checklist (Real Data, Never Vanishes)
// =============================================================================

export interface ClientLaunchChecklistItem {
  id: string;
  titleBn: string;
  done: boolean;
  detailBn: string;
  actionTab: AdminTabId;
  actionLabelBn: string;
}

export interface ClientLaunchChecklistResult {
  items: ClientLaunchChecklistItem[];
  completedCount: number;
  totalCount: number;
  percentComplete: number;
}

export function buildClientLaunchChecklist(params: {
  plans: readonly PlanRecord[];
  gatewayDevices: readonly GatewayDeviceRecord[];
  paymentConfigured: boolean | null;
  simStockEntries: readonly SimStockEntry[];
  messages: readonly SmsMessageRecord[];
  publicSettings: PublicSettings;
  isSingleUser?: boolean;
  nowMs?: number;
}): ClientLaunchChecklistResult {
  const nowMs = params.nowMs ?? Date.now();
  const activePlans = params.plans.filter((p) => p.isActive !== false);
  const activeDevices = params.gatewayDevices.filter((d) => d.status === 'active');
  const onlineDevices = activeDevices.filter((d) => {
    const ms =
      d.lastSeenAt && typeof d.lastSeenAt.toMillis === 'function' ? d.lastSeenAt.toMillis() : null;
    return isDeviceOnline(d.status, ms, nowMs);
  });

  const hasPhoneReportedSim = activeDevices.some((d) => (d.sims ?? []).length > 0);
  const simReady = params.simStockEntries.length > 0 || hasPhoneReportedSim;
  const firstSmsSent = params.messages.some(
    (m) => m.status === 'sent' || m.status === 'delivered'
  );
  const hasContactInfo =
    isValidPublicContactValue(params.publicSettings.contactPhone) ||
    isValidPublicContactValue(params.publicSettings.contactWhatsapp) ||
    isValidPublicContactValue(params.publicSettings.contactEmail);

  const items: ClientLaunchChecklistItem[] = [];

  if (!params.isSingleUser) {
    items.push({
      id: 'plans_ready',
      titleBn: 'SMS প্ল্যান তৈরি করা',
      done: activePlans.length > 0,
      detailBn:
        activePlans.length > 0
          ? `${activePlans.length}টি সক্রিয় প্ল্যান চালু আছে`
          : 'এখনো কোনো সক্রিয় প্ল্যান নেই — গ্রাহকদের জন্য প্ল্যান যুক্ত করুন',
      actionTab: 'plans',
      actionLabelBn: activePlans.length > 0 ? 'প্ল্যান দেখুন' : 'প্ল্যান যোগ করুন',
    });
  }

  items.push({
    id: 'gateway_online',
    titleBn: 'গেটওয়ে ফোন যুক্ত ও অনলাইন',
    done: onlineDevices.length > 0,
    detailBn:
      onlineDevices.length > 0
        ? `${onlineDevices.length}টি ফোন এখন অনলাইন আছে`
        : activeDevices.length > 0
          ? `${activeDevices.length}টি ফোন যুক্ত আছে, কিন্তু এখন অফলাইন`
          : 'কোনো গেটওয়ে ফোন যুক্ত নেই — অ্যান্ড্রয়েড অ্যাপ পেয়ার করুন',
    actionTab: 'gateway',
    actionLabelBn: activeDevices.length > 0 ? 'ফোন পরীক্ষা করুন' : 'ফোন যোগ করুন',
  });

  if (!params.isSingleUser) {
    items.push({
      id: 'payment_configured',
      titleBn: 'PayVerify পেমেন্ট সেটআপ',
      done: params.paymentConfigured === true,
      detailBn:
        params.paymentConfigured === true
          ? 'PayVerify Base URL, Store Key ও Webhook Secret সংরক্ষিত আছে'
          : params.paymentConfigured === null
            ? 'পেমেন্ট সেটিংস যাচাই করতে পেমেন্ট ট্যাবে দেখুন'
            : 'স্বয়ংক্রিয় পেমেন্ট চালু করতে PayVerify কনফিগার করুন',
      actionTab: 'payments',
      actionLabelBn: 'পেমেন্ট সেটআপ',
    });
  }

  items.push({
    id: 'sim_stock_added',
    titleBn: 'SIM বান্ডেল স্টক যোগ করা',
    done: simReady,
    detailBn: simReady
      ? `${params.simStockEntries.length}টি SIM বান্ডেল এন্ট্রি নথিভুক্ত আছে`
      : 'খরচ ও স্টক ট্র্যাক করতে SIM বান্ডেল যোগ করুন',
    actionTab: 'simstock',
    actionLabelBn: 'SIM স্টক',
  });

  items.push({
    id: 'first_sms_sent',
    titleBn: 'প্রথম SMS সফলভাবে পাঠানো',
    done: firstSmsSent,
    detailBn: firstSmsSent
      ? 'সিস্টেম থেকে সফলভাবে SMS পাঠানো হয়েছে'
      : 'ফোন যুক্ত করে প্রথম টেস্ট বা লাইভ SMS পাঠিয়ে যাচাই করুন',
    actionTab: 'gateway',
    actionLabelBn: 'টেস্ট SMS পাঠান',
  });

  items.push({
    id: 'public_contact',
    titleBn: 'যোগাযোগের তথ্য ও ব্র্যান্ডিং',
    done: hasContactInfo,
    detailBn: hasContactInfo
      ? 'সাপোর্ট ফোন বা ইমেইল কনফিগার করা আছে'
      : 'ওয়েবসাইটে গ্রাহকদের জন্য সাপোর্ট নম্বর বা ইমেইল যোগ করুন',
    actionTab: 'branding',
    actionLabelBn: 'ব্র্যান্ডিং দেখুন',
  });

  const completedCount = items.filter((i) => i.done).length;
  const totalCount = items.length;
  const percentComplete = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  return { items, completedCount, totalCount, percentComplete };
}

// =============================================================================
// 3. Live Gateway Offline Alert Synthesis (Alerts Tab Never Shows False All-OK)
// =============================================================================

export const LIVE_GATEWAY_OFFLINE_ALERT_ID = '__live_gateway_offline__';

export function buildLiveGatewayOfflineAlert(
  devices: readonly GatewayDeviceRecord[],
  existingAlerts: readonly OwnerAlertRecord[],
  nowMs: number = Date.now()
): OwnerAlertRecord | null {
  const activeDevices = devices.filter((d) => d.status === 'active');
  const onlineDevices = activeDevices.filter((d) => {
    const ms =
      d.lastSeenAt && typeof d.lastSeenAt.toMillis === 'function' ? d.lastSeenAt.toMillis() : null;
    return isDeviceOnline(d.status, ms, nowMs);
  });

  if (onlineDevices.length > 0) {
    return null;
  }

  const hasExistingGatewayAlert = existingAlerts.some(
    (a) => a.status === 'active' && a.type === 'gateway_offline'
  );
  if (hasExistingGatewayAlert) {
    return null;
  }

  if (activeDevices.length === 0) {
    return {
      id: LIVE_GATEWAY_OFFLINE_ALERT_ID,
      conditionKey: 'live_no_gateway_paired',
      type: 'gateway_offline',
      severity: 'warning',
      titleBn: 'কোনো গেটওয়ে ফোন যুক্ত নেই',
      messageBn:
        'এখন পর্যন্ত কোনো অ্যান্ড্রয়েড গেটওয়ে ফোন যুক্ত করা হয়নি (০টি অনলাইন)। ফোন যুক্ত না করা পর্যন্ত SMS পাঠানো যাবে না।',
      status: 'active',
      isRead: false,
      targetTab: 'gateway',
      createdAt: null,
      updatedAt: null,
      resolvedAt: null,
    };
  }

  return {
    id: LIVE_GATEWAY_OFFLINE_ALERT_ID,
    conditionKey: 'live_all_gateways_offline',
    type: 'gateway_offline',
    severity: 'critical',
    titleBn: 'সব গেটওয়ে ফোন অফলাইন আছে',
    messageBn: `যুক্ত থাকা ${activeDevices.length}টি গেটওয়ে ফোনের কোনোটিই এখন অনলাইন নেই। ফোনের ইন্টারনেট ও SendX Gateway অ্যাপ চালু আছে কিনা পরীক্ষা করুন।`,
    status: 'active',
    isRead: false,
    targetTab: 'gateway',
    createdAt: null,
    updatedAt: null,
    resolvedAt: null,
  };
}

// =============================================================================
// 4. Customer List Search, Filter & Pagination
// =============================================================================

export interface CustomerFilterOptions {
  search: string;
  planFilter: string;
  statusFilter: 'all' | 'active' | 'inactive';
  page: number;
  pageSize: number;
}

export interface PaginatedCustomersResult {
  filtered: UserProfile[];
  pageItems: UserProfile[];
  totalFiltered: number;
  totalPages: number;
  currentPage: number;
}

export function filterAndPaginateCustomers(
  customers: readonly UserProfile[],
  options: CustomerFilterOptions
): PaginatedCustomersResult {
  const q = options.search.trim().toLowerCase();

  const filtered = customers.filter((c) => {
    if (options.statusFilter === 'active' && !c.isActive) return false;
    if (options.statusFilter === 'inactive' && c.isActive) return false;

    if (options.planFilter === 'none') {
      if (c.planId || c.planName) return false;
    } else if (options.planFilter !== 'all') {
      if (c.planId !== options.planFilter) return false;
    }

    if (q) {
      const nameMatch = (c.name || '').toLowerCase().includes(q);
      const emailMatch = (c.email || '').toLowerCase().includes(q);
      const phoneMatch = (c.phone || '').toLowerCase().includes(q);
      if (!nameMatch && !emailMatch && !phoneMatch) return false;
    }

    return true;
  });

  const safePageSize = Math.max(1, Math.floor(options.pageSize));
  const totalPages = Math.max(1, Math.ceil(filtered.length / safePageSize));
  const currentPage = Math.min(Math.max(1, Math.floor(options.page)), totalPages);
  const start = (currentPage - 1) * safePageSize;
  const pageItems = filtered.slice(start, start + safePageSize);

  return {
    filtered,
    pageItems,
    totalFiltered: filtered.length,
    totalPages,
    currentPage,
  };
}

// =============================================================================
// 5. Coupons Validation & Formatting
// =============================================================================

export function normalizeCouponCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
}

export function validateCouponInput(input: {
  code: string;
  discountType: CouponDiscountType;
  discountValue: number;
  maxUses: number | null;
  expiresAt: string | null;
}): { ok: true; normalizedCode: string } | { ok: false; errorBn: string } {
  const code = normalizeCouponCode(input.code);
  if (code.length < 3) {
    return {
      ok: false,
      errorBn: 'কুপন কোড কমপক্ষে ৩ অক্ষরের হতে হবে (শুধুমাত্র A-Z, 0-9, _ বা -)।',
    };
  }
  if (!Number.isFinite(input.discountValue) || input.discountValue <= 0) {
    return { ok: false, errorBn: 'ছাড়ের পরিমাণ ০-এর বেশি হতে হবে।' };
  }
  if (input.discountType === 'percent' && input.discountValue > 100) {
    return { ok: false, errorBn: 'শতাংশ (%) ছাড় ১০০%-এর বেশি হতে পারবে না।' };
  }
  if (input.discountType === 'flat' && input.discountValue > 1000000) {
    return { ok: false, errorBn: 'সঠিক টাকার পরিমাণ লিখুন।' };
  }
  if (input.maxUses !== null) {
    if (!Number.isInteger(input.maxUses) || input.maxUses < 1 || input.maxUses > 1000000) {
      return { ok: false, errorBn: 'সর্বোচ্চ ব্যবহার সংখ্যা ১ বা তার বেশি পূর্ণসংখ্যা হতে হবে।' };
    }
  }
  if (input.expiresAt !== null && input.expiresAt !== '') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expiresAt)) {
      return { ok: false, errorBn: 'সঠিক মেয়াদের তারিখ (YYYY-MM-DD) নির্বাচন করুন।' };
    }
  }
  return { ok: true, normalizedCode: code };
}

export function isCouponExpired(expiresAt: string | null, todayYmd: string): boolean {
  if (!expiresAt || !/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) return false;
  return expiresAt < todayYmd;
}

export function formatCouponDiscountBn(coupon: Pick<CouponRecord, 'discountType' | 'discountValue'>): string {
  if (coupon.discountType === 'percent') {
    return `${coupon.discountValue}% ছাড়`;
  }
  return `৳${coupon.discountValue.toLocaleString('en-US')} ছাড়`;
}

// =============================================================================
// 6. Resilient Clipboard Copy (Works inside iframes too)
// =============================================================================

export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand textarea fallback
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

// =============================================================================
// 7. Footer Contact BD Phone / WhatsApp Validation & Placeholder Guard
// =============================================================================

const PLACEHOLDER_PHONE_PATTERNS = [
  /x{3,}/i,
  /^01000000000$/,
  /^01111111111$/,
  /^01234567890$/,
  /^01999999999$/,
];

export function validateBdContactPhone(
  raw: string | null | undefined,
  options?: { required?: boolean }
):
  | { ok: true; normalized: string }
  | { ok: false; errorBn: string; errorEn: string } {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    if (options?.required) {
      return {
        ok: false,
        errorBn: 'সঠিক বাংলাদেশি মোবাইল নম্বর দিন (যেমন: 01712345678)।',
        errorEn: 'Enter a valid Bangladeshi mobile number (e.g. 01712345678).',
      };
    }
    return { ok: true, normalized: '' };
  }

  if (PLACEHOLDER_PHONE_PATTERNS.some((re) => re.test(trimmed))) {
    return {
      ok: false,
      errorBn: 'নমুনা/প্লেসহোল্ডার নম্বর গ্রহণযোগ্য নয় — আসল বাংলাদেশি নম্বর দিন।',
      errorEn: 'Placeholder numbers are not allowed — enter a real Bangladeshi number.',
    };
  }

  const digits = trimmed.replace(/[\s\-()]/g, '').replace(/^\+/, '');
  let local = digits;
  if (digits.startsWith('880') && digits.length === 13) {
    local = `0${digits.slice(3)}`;
  }

  if (!/^01[3-9]\d{8}$/.test(local)) {
    return {
      ok: false,
      errorBn: 'সঠিক বাংলাদেশি মোবাইল নম্বর দিন (013–019 দিয়ে শুরু ১১ সংখ্যা বা +8801XXXXXXXXX)।',
      errorEn: 'Enter a valid Bangladeshi mobile number (11 digits starting with 013–019, or +8801XXXXXXXXX).',
    };
  }

  if (PLACEHOLDER_PHONE_PATTERNS.some((re) => re.test(local))) {
    return {
      ok: false,
      errorBn: 'নমুনা/প্লেসহোল্ডার নম্বর গ্রহণযোগ্য নয় — আসল বাংলাদেশি নম্বর দিন।',
      errorEn: 'Placeholder numbers are not allowed — enter a real Bangladeshi number.',
    };
  }

  return { ok: true, normalized: local };
}

export function buildWhatsappUrl(phone: string | null | undefined): string | null {
  const checked = validateBdContactPhone(phone);
  if (!checked.ok || !checked.normalized) return null;
  return `https://wa.me/88${checked.normalized}`;
}

export function hasPlaceholderOrMissingFooterContact(settings: PublicSettings): {
  needsAttention: boolean;
  issuesBn: string[];
  issuesEn: string[];
} {
  const issuesBn: string[] = [];
  const issuesEn: string[] = [];

  const phoneTrim = (settings.contactPhone || '').trim();
  const waTrim = (settings.contactWhatsapp || '').trim();
  const emailTrim = (settings.contactEmail || '').trim();

  if (!phoneTrim) {
    issuesBn.push('ফোন নম্বর ফাঁকা আছে');
    issuesEn.push('Phone number is empty');
  } else {
    const check = validateBdContactPhone(phoneTrim);
    if (!check.ok) {
      issuesBn.push('ফোন নম্বরটি নমুনা বা অবৈধ ফরম্যাটে আছে');
      issuesEn.push('Phone number is a placeholder or invalid format');
    }
  }

  if (!waTrim) {
    issuesBn.push('হোয়াটসঅ্যাপ নম্বর যুক্ত করা হয়নি');
    issuesEn.push('WhatsApp number is not set');
  } else {
    const check = validateBdContactPhone(waTrim);
    if (!check.ok) {
      issuesBn.push('হোয়াটসঅ্যাপ নম্বরটি অবৈধ ফরম্যাটে আছে');
      issuesEn.push('WhatsApp number is invalid');
    }
  }

  if (!isValidPublicContactValue(emailTrim)) {
    issuesBn.push('সাপোর্ট ইমেইল ফাঁকা বা অকার্যকর');
    issuesEn.push('Support email is missing or placeholder');
  }

  return {
    needsAttention: issuesBn.length > 0,
    issuesBn,
    issuesEn,
  };
}

// =============================================================================
// 8. Active Session Current-Device Fallback (Never Shows 0 While Logged In)
// =============================================================================

export function parseBrowserDeviceLabel(userAgent: string | null | undefined): string {
  const ua = (userAgent || '').trim();
  if (!ua) return 'বর্তমান ব্রাউজার';
  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  let os = 'Web';
  if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  return `${browser} · ${os}`;
}

export function ensureCurrentSessionIncluded(params: {
  sessions: readonly UserSessionRecord[];
  portal: 'merchant' | 'admin';
  uid: string | null;
  userAgent?: string | null;
  lastSignInMs?: number | null;
  nowMs?: number;
}): UserSessionRecord[] {
  const nowMs = params.nowMs ?? Date.now();
  const list = [...params.sessions];
  const hasCurrent = list.some((s) => s.isCurrent === true);
  if (hasCurrent || !params.uid) {
    return list;
  }
  const currentRecord: UserSessionRecord = {
    id: `current_${params.portal}_${params.uid.slice(0, 8)}`,
    uid: params.uid,
    portal: params.portal,
    deviceLabel: parseBrowserDeviceLabel(params.userAgent),
    maskedIp: 'বর্তমান সংযোগ',
    totpVerified: false,
    createdAtMs:
      params.lastSignInMs && Number.isFinite(params.lastSignInMs) ? params.lastSignInMs : nowMs,
    lastActiveAtMs: nowMs,
    revokedAtMs: null,
    isCurrent: true,
  };
  return [currentRecord, ...list];
}

// =============================================================================
// 9. Gateway Health Per-Phone & Per-SIM Telemetry + Bundle Days-Left Forecast
// =============================================================================

export interface SimHealthRow {
  simKey: string;
  slotIndex: number;
  simNumber: string;
  operator: string;
  sentCount: number;
  deliveredCount: number;
  failedCount: number;
  deliveryRatePct: number | null;
  bundleRemaining: number | null;
  dailyAvg7d: number;
  estimatedDaysLeft: number | null;
  expiryDate: string | null;
}

export interface PhoneHealthRow {
  deviceId: string;
  deviceName: string;
  model: string;
  online: boolean;
  paused: boolean;
  lastSeenMs: number | null;
  batteryPct: number | null;
  networkType: string | null;
  sentCount: number;
  deliveredCount: number;
  failedCount: number;
  deliveryRatePct: number | null;
  totalBundleRemaining: number | null;
  sims: SimHealthRow[];
}

export interface GatewayHealthTimelineItem {
  id: string;
  timestampMs: number;
  severity: 'critical' | 'warning' | 'info';
  titleBn: string;
  messageBn: string;
  deviceName?: string;
}

export interface GatewayHealthSummary {
  onlinePhonesCount: number;
  totalActivePhonesCount: number;
  overallDeliveryRatePct: number | null;
  totalSentAndDelivered: number;
  totalFailed: number;
  totalSimBundleRemaining: number;
  bundleHasSyncedData: boolean;
  bundleAnyPhoneOnline: boolean;
  bundleLastSyncedMs: number | null;
  phones: PhoneHealthRow[];
  timeline: GatewayHealthTimelineItem[];
}

function getMsgTimestampMs(m: SmsMessageRecord): number {
  const ts = m.sentAt ?? m.createdAt;
  if (ts && typeof ts.toMillis === 'function') return ts.toMillis();
  return 0;
}

export function computeGatewayHealthMetrics(params: {
  devices: readonly GatewayDeviceRecord[];
  messages: readonly SmsMessageRecord[];
  simStockEntries: readonly SimStockEntry[];
  gatewayAlerts: readonly GatewayAlertRecord[];
  ownerAlerts: readonly OwnerAlertRecord[];
  nowMs?: number;
}): GatewayHealthSummary {
  const nowMs = params.nowMs ?? Date.now();
  const sevenDaysAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;
  const activeDevices = params.devices.filter((d) => d.status === 'active');

  const stockBySim = new Map<string, { remaining: number; expiryDate: string | null }>();
  for (const s of params.simStockEntries) {
    const key = (s.simNumber || '').replace(/\D/g, '').slice(-11);
    const rem = Math.max(0, (s.totalSmsBought || 0) - (s.sentSmsCount || 0));
    const prev = stockBySim.get(key);
    stockBySim.set(key, {
      remaining: (prev?.remaining ?? 0) + rem,
      expiryDate: prev?.expiryDate || s.expiryDate || null,
    });
  }

  let totalSentAndDelivered = 0;
  let totalFailed = 0;

  for (const m of params.messages) {
    if (m.status === 'sent' || m.status === 'delivered') totalSentAndDelivered += 1;
    else if (m.status === 'failed') totalFailed += 1;
  }

  const phones: PhoneHealthRow[] = activeDevices.map((dev) => {
    const lastSeenMs =
      dev.lastSeenAt && typeof dev.lastSeenAt.toMillis === 'function'
        ? dev.lastSeenAt.toMillis()
        : null;
    const online = isDeviceOnline(dev.status, lastSeenMs, nowMs);

    const devMsgs = params.messages.filter((m) => m.claimedByDeviceId === dev.deviceId);
    let devSent = 0;
    let devDelivered = 0;
    let devFailed = 0;
    for (const m of devMsgs) {
      if (m.status === 'delivered') devDelivered += 1;
      else if (m.status === 'sent') devSent += 1;
      else if (m.status === 'failed') devFailed += 1;
    }
    const devAttempts = devSent + devDelivered + devFailed;
    const devDeliveryRatePct =
      devAttempts > 0 ? Math.round(((devSent + devDelivered) / devAttempts) * 100) : null;

    const sims: SimHealthRow[] = (dev.sims ?? []).map((sim) => {
      const simDigits = (sim.number || '').replace(/\D/g, '').slice(-11);
      const simMsgs = devMsgs.filter((m) => {
        if (m.simSlot !== null && m.simSlot !== undefined) {
          return m.simSlot === sim.slot;
        }
        const mDigits = (m.simNumber || '').replace(/\D/g, '').slice(-11);
        return Boolean(simDigits && mDigits && simDigits === mDigits);
      });

      let sSent = 0;
      let sDelivered = 0;
      let sFailed = 0;
      let sentLast7d = 0;
      for (const m of simMsgs) {
        if (m.status === 'delivered') {
          sDelivered += 1;
          if (getMsgTimestampMs(m) >= sevenDaysAgoMs) sentLast7d += 1;
        } else if (m.status === 'sent') {
          sSent += 1;
          if (getMsgTimestampMs(m) >= sevenDaysAgoMs) sentLast7d += 1;
        } else if (m.status === 'failed') {
          sFailed += 1;
        }
      }

      const attempts = sSent + sDelivered + sFailed;
      const deliveryRatePct =
        attempts > 0 ? Math.round(((sSent + sDelivered) / attempts) * 100) : null;

      const stockMatch = simDigits ? stockBySim.get(simDigits) : undefined;
      // Single source of truth: remaining SMS comes strictly from phone heartbeat, never web simStock
      const bundleRemaining =
        typeof sim.bundleRemaining === 'number'
          ? Math.max(0, sim.bundleRemaining)
          : null;

      const dailyAvg7d = sentLast7d > 0 ? sentLast7d / 7 : 0;
      const estimatedDaysLeft =
        bundleRemaining !== null && dailyAvg7d > 0
          ? Math.max(0, Math.floor(bundleRemaining / dailyAvg7d))
          : null;

      return {
        simKey: `${dev.deviceId}_slot_${sim.slot}`,
        slotIndex: sim.slot,
        simNumber: sim.number || `SIM ${sim.slot}`,
        operator: sim.operator || 'অজানা',
        sentCount: sSent + sDelivered,
        deliveredCount: sDelivered,
        failedCount: sFailed,
        deliveryRatePct,
        bundleRemaining,
        dailyAvg7d: Number(dailyAvg7d.toFixed(1)),
        estimatedDaysLeft,
        expiryDate: sim.bundleExpiry || stockMatch?.expiryDate || null,
      };
    });

    const info = extractGatewayPhoneInfo(dev);
    const totalBundleRemaining =
      sims.length > 0 && sims.some((s) => s.bundleRemaining !== null)
        ? sims.reduce((acc, s) => acc + (s.bundleRemaining ?? 0), 0)
        : null;

    return {
      deviceId: dev.deviceId,
      deviceName: dev.deviceName || info.model || 'গেটওয়ে ফোন',
      model: info.model || '',
      online,
      paused: Boolean(dev.paused),
      lastSeenMs: dev.lastSeenAtMs ?? extractFlexibleTimestampMs(dev.lastSeenAt),
      batteryPct: info.batteryLevel,
      networkType: info.networkType,
      sentCount: devSent + devDelivered,
      deliveredCount: devDelivered,
      failedCount: devFailed,
      deliveryRatePct: devDeliveryRatePct,
      totalBundleRemaining,
      sims,
    };
  });

  const timeline: GatewayHealthTimelineItem[] = [];
  for (const ga of params.gatewayAlerts) {
    const ts =
      ga.createdAt && typeof ga.createdAt.toMillis === 'function' ? ga.createdAt.toMillis() : 0;
    const severity: 'critical' | 'warning' | 'info' =
      ga.level === 'empty' || ga.level === 'low'
        ? 'critical'
        : ga.level === 'medium'
          ? 'warning'
          : 'info';
    timeline.push({
      id: `ga_${ga.id}`,
      timestampMs: ts,
      severity,
      titleBn: ga.deviceName ? `${ga.deviceName} · বান্ডেল অ্যালার্ট` : 'গেটওয়ে অ্যালার্ট',
      messageBn: ga.messageBn,
      deviceName: ga.deviceName,
    });
  }
  for (const oa of params.ownerAlerts) {
    if (oa.type !== 'gateway_offline' && oa.type !== 'sim_bundle_low') continue;
    const ts =
      oa.updatedAt && typeof oa.updatedAt.toMillis === 'function'
        ? oa.updatedAt.toMillis()
        : oa.createdAt && typeof oa.createdAt.toMillis === 'function'
          ? oa.createdAt.toMillis()
          : 0;
    timeline.push({
      id: `oa_${oa.id}`,
      timestampMs: ts,
      severity: oa.severity === 'critical' ? 'critical' : 'warning',
      titleBn: oa.titleBn,
      messageBn: oa.messageBn,
    });
  }
  timeline.sort((a, b) => b.timestampMs - a.timestampMs);

  const totalAttempts = totalSentAndDelivered + totalFailed;
  const overallDeliveryRatePct =
    totalAttempts > 0 ? Math.round((totalSentAndDelivered / totalAttempts) * 100) : null;

  const phoneBundle = computePhoneSyncedBundleSummary(
    params.devices,
    { thresholdHigh: 200, thresholdMedium: 100, thresholdLow: 50 },
    nowMs
  );

  return {
    onlinePhonesCount: phones.filter((p) => p.online).length,
    totalActivePhonesCount: phones.length,
    overallDeliveryRatePct,
    totalSentAndDelivered,
    totalFailed,
    totalSimBundleRemaining: phoneBundle.remainingSms ?? 0,
    bundleHasSyncedData: phoneBundle.hasSyncedData,
    bundleAnyPhoneOnline: phoneBundle.anyPhoneOnline,
    bundleLastSyncedMs: phoneBundle.lastSyncedMs,
    phones,
    timeline: timeline.slice(0, 30),
  };
}

// =============================================================================
// 10. Live SMS Cost & Margin Widget Calculation (Zero Fake Numbers)
// =============================================================================

export interface LiveCostMarginMetrics {
  avgCostPerSmsBdt: number | null;
  avgRevenuePerSmsBdt: number | null;
  revenueSource: 'paid_purchases' | 'active_plans' | 'none';
  marginPerSmsBdt: number | null;
  marginPct: number | null;
  totalSimSpendBdt: number;
  totalSimSmsBought: number;
  totalPaidRevenueBdt: number;
  totalPaidSmsSold: number;
}

export function computeLiveCostMarginMetrics(params: {
  simStockEntries: readonly SimStockEntry[];
  purchases: readonly PurchaseRecord[];
  plans: readonly PlanRecord[];
}): LiveCostMarginMetrics {
  let totalSimSpendBdt = 0;
  let totalSimSmsBought = 0;

  for (const entry of params.simStockEntries) {
    const price = typeof entry.pricePaidBdt === 'number' && entry.pricePaidBdt > 0 ? entry.pricePaidBdt : 0;
    const sms = typeof entry.totalSmsBought === 'number' && entry.totalSmsBought > 0 ? entry.totalSmsBought : 0;
    if (price > 0 && sms > 0) {
      totalSimSpendBdt += price;
      totalSimSmsBought += sms;
    }
  }

  const avgCostPerSmsBdt =
    totalSimSmsBought > 0 ? Number((totalSimSpendBdt / totalSimSmsBought).toFixed(4)) : null;

  let totalPaidRevenueBdt = 0;
  let totalPaidSmsSold = 0;
  for (const p of params.purchases) {
    if (p.status !== 'paid') continue;
    if ((p.amountBdt || 0) > 0 && (p.smsCount || 0) > 0) {
      totalPaidRevenueBdt += p.amountBdt;
      totalPaidSmsSold += p.smsCount;
    }
  }

  let avgRevenuePerSmsBdt: number | null = null;
  let revenueSource: 'paid_purchases' | 'active_plans' | 'none' = 'none';

  if (totalPaidSmsSold > 0) {
    avgRevenuePerSmsBdt = Number((totalPaidRevenueBdt / totalPaidSmsSold).toFixed(4));
    revenueSource = 'paid_purchases';
  } else {
    const activePlans = params.plans.filter((pl) => pl.isActive !== false && pl.smsCount > 0 && pl.priceBdt > 0);
    if (activePlans.length > 0) {
      const sumBdt = activePlans.reduce((a, p) => a + p.priceBdt, 0);
      const sumSms = activePlans.reduce((a, p) => a + p.smsCount, 0);
      if (sumSms > 0) {
        avgRevenuePerSmsBdt = Number((sumBdt / sumSms).toFixed(4));
        revenueSource = 'active_plans';
      }
    }
  }

  let marginPerSmsBdt: number | null = null;
  let marginPct: number | null = null;
  if (avgCostPerSmsBdt !== null && avgRevenuePerSmsBdt !== null && avgRevenuePerSmsBdt > 0) {
    marginPerSmsBdt = Number((avgRevenuePerSmsBdt - avgCostPerSmsBdt).toFixed(4));
    marginPct = Math.round((marginPerSmsBdt / avgRevenuePerSmsBdt) * 100);
  }

  return {
    avgCostPerSmsBdt,
    avgRevenuePerSmsBdt,
    revenueSource,
    marginPerSmsBdt,
    marginPct,
    totalSimSpendBdt,
    totalSimSmsBought,
    totalPaidRevenueBdt,
    totalPaidSmsSold,
  };
}

// =============================================================================
// 11. Customer 360 7-Day Usage Series
// =============================================================================

export interface DailyUsagePoint {
  dateKey: string;
  labelShort: string;
  sent: number;
  failed: number;
  total: number;
}

export function buildCustomer7DayUsageSeries(
  messages: readonly SmsMessageRecord[],
  nowMs: number = Date.now()
): DailyUsagePoint[] {
  const days: DailyUsagePoint[] = [];
  const map = new Map<string, DailyUsagePoint>();

  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(nowMs - i * 24 * 60 * 60 * 1000);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const key = `${yyyy}-${mm}-${dd}`;
    const point: DailyUsagePoint = {
      dateKey: key,
      labelShort: `${dd}/${mm}`,
      sent: 0,
      failed: 0,
      total: 0,
    };
    days.push(point);
    map.set(key, point);
  }

  for (const m of messages) {
    const ms = getMsgTimestampMs(m);
    if (!ms) continue;
    const d = new Date(ms);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const bucket = map.get(key);
    if (!bucket) continue;
    if (m.status === 'failed') {
      bucket.failed += 1;
    } else if (m.status === 'sent' || m.status === 'delivered') {
      bucket.sent += 1;
    }
    bucket.total = bucket.sent + bucket.failed;
  }

  return days;
}

// =============================================================================
// 12. Announcement Banner Validation & Schedule Visibility
// =============================================================================

export function isAnnouncementCurrentlyVisible(
  a: Pick<AnnouncementRecord, 'isActive' | 'startsAtMs' | 'endsAtMs'>,
  nowMs: number = Date.now()
): boolean {
  if (!a.isActive) return false;
  if (a.startsAtMs !== null && Number.isFinite(a.startsAtMs) && nowMs < a.startsAtMs) {
    return false;
  }
  if (a.endsAtMs !== null && Number.isFinite(a.endsAtMs) && nowMs > a.endsAtMs) {
    return false;
  }
  return true;
}

export function getAnnouncementLifecycleStatus(
  a: Pick<AnnouncementRecord, 'isActive' | 'startsAtMs' | 'endsAtMs'>,
  nowMs: number = Date.now()
): 'live' | 'scheduled' | 'expired' | 'inactive' {
  if (!a.isActive) return 'inactive';
  if (a.startsAtMs !== null && Number.isFinite(a.startsAtMs) && nowMs < a.startsAtMs) {
    return 'scheduled';
  }
  if (a.endsAtMs !== null && Number.isFinite(a.endsAtMs) && nowMs > a.endsAtMs) {
    return 'expired';
  }
  return 'live';
}

export function validateAnnouncementInput(input: {
  title: string;
  message: string;
  tone: AnnouncementTone;
  startsAtMs: number | null;
  endsAtMs: number | null;
  ctaUrl?: string | null;
}): {
  ok: boolean;
  fieldErrors: Partial<Record<'title' | 'message' | 'schedule' | 'ctaUrl', string>>;
} {
  const fieldErrors: Partial<Record<'title' | 'message' | 'schedule' | 'ctaUrl', string>> = {};
  const title = input.title.trim();
  const message = input.message.trim();

  if (title.length < 3 || title.length > 120) {
    fieldErrors.title = 'শিরোনাম কমপক্ষে ৩ এবং সর্বোচ্চ ১২০ অক্ষরের হতে হবে।';
  }
  if (message.length < 5 || message.length > 500) {
    fieldErrors.message = 'ঘোষণার বার্তা কমপক্ষে ৫ এবং সর্বোচ্চ ৫০০ অক্ষরের হতে হবে।';
  }
  if (
    input.startsAtMs !== null &&
    input.endsAtMs !== null &&
    input.endsAtMs <= input.startsAtMs
  ) {
    fieldErrors.schedule = 'শেষের সময় শুরুর সময়ের পরে হতে হবে।';
  }
  const ctaUrl = (input.ctaUrl || '').trim();
  if (ctaUrl && !/^https?:\/\/.+/i.test(ctaUrl) && !ctaUrl.startsWith('/')) {
    fieldErrors.ctaUrl = 'সঠিক লিংক দিন (https://... অথবা /login/...)।';
  }

  return {
    ok: Object.keys(fieldErrors).length === 0,
    fieldErrors,
  };
}

