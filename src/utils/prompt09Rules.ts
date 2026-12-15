// =============================================================================
// Pure Business Rules for Prompt 09:
// Admin Staff RBAC, Audit Masking & Filtering, Bundle Cost & Profit Engine
// =============================================================================

import type {
  AdminActorSession,
  AdminAuditCategory,
  AdminAuditRecord,
  PlanRecord,
  PurchaseRecord,
  SimStockEntry,
  SmsMessageRecord,
  StaffPermissionKey,
  StaffPermissionsMap,
  StaffRolePreset,
  UserProfile,
} from '../types/models';
import type { AdminTabId } from './portalRules';

export const STAFF_PERMISSION_KEYS: readonly StaffPermissionKey[] = [
  'viewDashboard',
  'viewCustomers',
  'toggleCustomerStatus',
  'adjustCustomerBalance',
  'viewPayments',
  'manualMarkPaid',
  'managePlans',
  'manageCoupons',
  'manageReferrals',
  'viewGatewayPhones',
  'remotePhoneCommands',
  'pairDisconnectPhone',
  'viewReports',
  'campaignApproval',
  'manageBlockedWordsOptOut',
  'replySupportTickets',
  'viewProfitCost',
  'exportData',
  'viewAudits',
] as const;

export interface StaffPermissionMeta {
  key: StaffPermissionKey;
  labelBn: string;
  groupBn: 'ড্যাশবোর্ড ও রিপোর্ট' | 'কাস্টমার ও সাপোর্ট' | 'টাকা, প্ল্যান ও লাভ' | 'গেটওয়ে ও নিরাপত্তা';
  sensitive?: boolean;
}

export const STAFF_PERMISSION_META: readonly StaffPermissionMeta[] = [
  { key: 'viewDashboard', labelBn: 'ড্যাশবোর্ড দেখা', groupBn: 'ড্যাশবোর্ড ও রিপোর্ট' },
  { key: 'viewReports', labelBn: 'রিপোর্ট ও কিউ দেখা', groupBn: 'ড্যাশবোর্ড ও রিপোর্ট' },
  { key: 'exportData', labelBn: 'ডেটা CSV এক্সপোর্ট', groupBn: 'ড্যাশবোর্ড ও রিপোর্ট' },
  { key: 'viewAudits', labelBn: 'অডিট লগ দেখা (শুধু পড়া)', groupBn: 'ড্যাশবোর্ড ও রিপোর্ট' },

  { key: 'viewCustomers', labelBn: 'কাস্টমার তালিকা দেখা', groupBn: 'কাস্টমার ও সাপোর্ট' },
  {
    key: 'toggleCustomerStatus',
    labelBn: 'কাস্টমার চালু/বন্ধ করা',
    groupBn: 'কাস্টমার ও সাপোর্ট',
    sensitive: true,
  },
  {
    key: 'adjustCustomerBalance',
    labelBn: 'ব্যালেন্স যোগ/সমন্বয় করা',
    groupBn: 'কাস্টমার ও সাপোর্ট',
    sensitive: true,
  },
  { key: 'replySupportTickets', labelBn: 'সাপোর্ট টিকেটে উত্তর দেওয়া', groupBn: 'কাস্টমার ও সাপোর্ট' },

  { key: 'viewPayments', labelBn: 'পেমেন্ট ইতিহাস দেখা', groupBn: 'টাকা, প্ল্যান ও লাভ' },
  {
    key: 'manualMarkPaid',
    labelBn: 'ম্যানুয়াল পেইড মার্ক করা',
    groupBn: 'টাকা, প্ল্যান ও লাভ',
    sensitive: true,
  },
  { key: 'managePlans', labelBn: 'প্ল্যান ও মূল্য সম্পাদনা', groupBn: 'টাকা, প্ল্যান ও লাভ' },
  { key: 'manageCoupons', labelBn: 'কুপন পরিচালনা', groupBn: 'টাকা, প্ল্যান ও লাভ' },
  { key: 'manageReferrals', labelBn: 'রেফারেল পরিচালনা', groupBn: 'টাকা, প্ল্যান ও লাভ' },
  { key: 'viewProfitCost', labelBn: 'বান্ডেল খরচ ও লাভের হিসাব', groupBn: 'টাকা, প্ল্যান ও লাভ' },

  { key: 'viewGatewayPhones', labelBn: 'গেটওয়ে ফোন ও SIM স্টক দেখা', groupBn: 'গেটওয়ে ও নিরাপত্তা' },
  {
    key: 'remotePhoneCommands',
    labelBn: 'ফোন রিমোট কমান্ড (বিরতি/চালু/টেস্ট)',
    groupBn: 'গেটওয়ে ও নিরাপত্তা',
    sensitive: true,
  },
  {
    key: 'pairDisconnectPhone',
    labelBn: 'ফোন পেয়ার ও বিচ্ছিন্ন করা',
    groupBn: 'গেটওয়ে ও নিরাপত্তা',
    sensitive: true,
  },
  {
    key: 'campaignApproval',
    labelBn: 'ক্যাম্পেইন অনুমোদন/বাতিল',
    groupBn: 'গেটওয়ে ও নিরাপত্তা',
    sensitive: true,
  },
  {
    key: 'manageBlockedWordsOptOut',
    labelBn: 'ব্লকড শব্দ, অপ্ট-আউট ও লিমিট',
    groupBn: 'গেটওয়ে ও নিরাপত্তা',
    sensitive: true,
  },
] as const;

export const STAFF_ROLE_LABELS_BN: Record<StaffRolePreset, string> = {
  support: 'সাপোর্ট স্টাফ',
  operations: 'অপারেশন স্টাফ',
  accounts: 'হিসাব স্টাফ',
  custom: 'কাস্টম',
};

export function createEmptyStaffPermissions(): StaffPermissionsMap {
  return {
    viewDashboard: false,
    viewCustomers: false,
    toggleCustomerStatus: false,
    adjustCustomerBalance: false,
    viewPayments: false,
    manualMarkPaid: false,
    managePlans: false,
    manageCoupons: false,
    manageReferrals: false,
    viewGatewayPhones: false,
    remotePhoneCommands: false,
    pairDisconnectPhone: false,
    viewReports: false,
    campaignApproval: false,
    manageBlockedWordsOptOut: false,
    replySupportTickets: false,
    viewProfitCost: false,
    exportData: false,
    viewAudits: false,
  };
}

export function createAllStaffPermissions(): StaffPermissionsMap {
  return {
    viewDashboard: true,
    viewCustomers: true,
    toggleCustomerStatus: true,
    adjustCustomerBalance: true,
    viewPayments: true,
    manualMarkPaid: true,
    managePlans: true,
    manageCoupons: true,
    manageReferrals: true,
    viewGatewayPhones: true,
    remotePhoneCommands: true,
    pairDisconnectPhone: true,
    viewReports: true,
    campaignApproval: true,
    manageBlockedWordsOptOut: true,
    replySupportTickets: true,
    viewProfitCost: true,
    exportData: true,
    viewAudits: true,
  };
}

export function getPresetPermissions(preset: StaffRolePreset): StaffPermissionsMap {
  const base = createEmptyStaffPermissions();
  if (preset === 'support') {
    return {
      ...base,
      viewDashboard: true,
      viewCustomers: true,
      replySupportTickets: true,
      viewReports: true,
    };
  }
  if (preset === 'operations') {
    return {
      ...base,
      viewDashboard: true,
      viewCustomers: true,
      viewGatewayPhones: true,
      remotePhoneCommands: true,
      viewReports: true,
      campaignApproval: true,
      manageBlockedWordsOptOut: true,
      replySupportTickets: true,
    };
  }
  if (preset === 'accounts') {
    return {
      ...base,
      viewDashboard: true,
      viewCustomers: true,
      viewPayments: true,
      viewProfitCost: true,
      viewReports: true,
      exportData: true,
    };
  }
  return base;
}

export function sanitizeStaffPermissions(
  input: Partial<Record<string, unknown>> | null | undefined
): StaffPermissionsMap {
  const clean = createEmptyStaffPermissions();
  if (!input || typeof input !== 'object') return clean;
  for (const key of STAFF_PERMISSION_KEYS) {
    clean[key] = input[key] === true;
  }
  return clean;
}

export function createOwnerActorSession(tenantId: string | null = null): AdminActorSession {
  return {
    isOwner: true,
    isStaff: false,
    staffId: null,
    staffName: null,
    staffRole: null,
    permissions: createAllStaffPermissions(),
    tenantId,
    isTenantOwner: Boolean(tenantId),
  };
}

// Strictly OWNER-ONLY sections and audit categories (NEVER grantable to staff)
export const OWNER_ONLY_ADMIN_TABS: readonly AdminTabId[] = [
  'providers',
  'announcements',
  'staff',
  'licences',
  'branding',
  'security',
  'backup',
  'guide',
] as const;

export const OWNER_ONLY_AUDIT_CATEGORIES: readonly AdminAuditCategory[] = [
  'staff',
  'licence',
  'edition',
  'branding',
  'security',
] as const;

export const ADMIN_TAB_REQUIRED_PERMISSIONS: Record<
  AdminTabId,
  { ownerOnly?: boolean; platformOwnerOnly?: boolean; anyOf?: readonly StaffPermissionKey[] }
> = {
  dashboard: { anyOf: ['viewDashboard'] },
  alerts: { anyOf: ['viewDashboard', 'viewGatewayPhones', 'campaignApproval'] },
  gateway: { anyOf: ['viewGatewayPhones', 'remotePhoneCommands', 'pairDisconnectPhone'] },
  gateway_health: { anyOf: ['viewGatewayPhones', 'viewReports'] },
  payments: { anyOf: ['viewPayments', 'manualMarkPaid'] },
  plan_payments: { anyOf: ['viewPayments', 'viewProfitCost', 'manualMarkPaid'] },
  recharge_payments: { anyOf: ['viewPayments', 'viewProfitCost', 'manualMarkPaid'] },
  unclaimed_payments: { anyOf: ['viewPayments', 'manualMarkPaid'] },
  profit: { anyOf: ['viewProfitCost'] },
  reports: { anyOf: ['viewReports'] },
  customers: {
    anyOf: ['viewCustomers', 'toggleCustomerStatus', 'adjustCustomerBalance'],
  },
  abuse: { anyOf: ['campaignApproval', 'manageBlockedWordsOptOut'] },
  support: { anyOf: ['replySupportTickets'] },
  announcements: { ownerOnly: true },
  plans: { anyOf: ['managePlans'] },
  recharge_packages: { anyOf: ['managePlans'] },
  coupons: { anyOf: ['manageCoupons'] },
  simstock: { anyOf: ['viewGatewayPhones', 'viewProfitCost'] },
  queue: { anyOf: ['viewReports', 'viewGatewayPhones'] },
  providers: { ownerOnly: true, platformOwnerOnly: true },
  licences: { ownerOnly: true },
  branding: { ownerOnly: true },
  staff: { ownerOnly: true },
  security: { ownerOnly: true },
  app_update: { ownerOnly: true, platformOwnerOnly: true },
  backup: { ownerOnly: true, platformOwnerOnly: true },
  health: { anyOf: ['viewDashboard', 'viewGatewayPhones', 'viewReports'] },
  audits: { anyOf: ['viewAudits'] },
  guide: { ownerOnly: true },
};

export function canActorAccessTab(
  actor: AdminActorSession,
  tab: AdminTabId
): boolean {
  const spec = ADMIN_TAB_REQUIRED_PERMISSIONS[tab];
  if (!spec) return false;
  if (spec.platformOwnerOnly && actor.tenantId) return false;
  if (actor.isOwner) return true;
  if (!actor.isStaff) return false;
  if (spec.ownerOnly) return false;
  if (!spec.anyOf || spec.anyOf.length === 0) return false;
  return spec.anyOf.some((perm) => actor.permissions[perm] === true);
}

export function canActorPerformPermission(
  actor: AdminActorSession,
  permission: StaffPermissionKey
): boolean {
  if (actor.isOwner) return true;
  if (!actor.isStaff) return false;
  return actor.permissions[permission] === true;
}

export function getFirstAllowedAdminTab(
  actor: AdminActorSession,
  isSingleUser: boolean
): AdminTabId {
  const ordered: AdminTabId[] = isSingleUser
    ? [
        'dashboard',
        'gateway',
        'simstock',
        'profit',
        'queue',
        'reports',
        'alerts',
        'audits',
        'licences',
        'branding',
        'staff',
        'guide',
      ]
    : [
        'dashboard',
        'alerts',
        'support',
        'customers',
        'payments',
        'plan_payments',
        'recharge_payments',
        'profit',
        'gateway',
        'abuse',
        'reports',
        'plans',
        'recharge_packages',
        'coupons',
        'simstock',
        'queue',
        'audits',
        'licences',
        'branding',
        'staff',
        'guide',
      ];

  for (const tab of ordered) {
    if (canActorAccessTab(actor, tab)) return tab;
  }
  return 'dashboard';
}

export function canStaffViewAuditCategory(category: AdminAuditCategory): boolean {
  return !(OWNER_ONLY_AUDIT_CATEGORIES as readonly string[]).includes(category);
}

export function filterAuditsForActor(
  audits: readonly AdminAuditRecord[],
  actor: AdminActorSession
): AdminAuditRecord[] {
  if (actor.isOwner) return [...audits];
  if (!actor.isStaff || !actor.permissions.viewAudits) return [];
  return audits.filter((entry) => canStaffViewAuditCategory(entry.category));
}

export function summarizePermissionsBn(permissions: StaffPermissionsMap): string {
  const activeLabels = STAFF_PERMISSION_META.filter((m) => permissions[m.key]).map(
    (m) => m.labelBn
  );
  if (activeLabels.length === 0) return 'কোনো অনুমতি চালু নেই';
  if (activeLabels.length <= 3) return activeLabels.join(', ');
  return `${activeLabels.slice(0, 3).join(', ')} ও আরও ${activeLabels.length - 3}টি`;
}

export function validateMandatoryReason(
  reason: unknown,
  minLength: number = 4
): { ok: true; value: string } | { ok: false; errorBn: string } {
  const cleaned = typeof reason === 'string' ? reason.trim() : '';
  if (cleaned.length < minLength) {
    return {
      ok: false,
      errorBn: `এই গুরুত্বপূর্ণ কাজের জন্য অন্তত ${minLength} অক্ষরের লিখিত কারণ দেওয়া বাধ্যতামূলক।`,
    };
  }
  return { ok: true, value: cleaned.slice(0, 300) };
}

// =============================================================================
// Masking Helpers for Audit Logs & CSV Exports (Zero Secrets / Raw Phones)
// =============================================================================

export function maskEmailForAudit(email: string | null | undefined): string {
  const clean = (email ?? '').trim().toLowerCase();
  if (!clean || !clean.includes('@')) return clean ? '***' : '—';
  const [local, domain] = clean.split('@');
  if (!local) return `***@${domain}`;
  if (local.length <= 2) return `${local[0]}*@${domain}`;
  return `${local.slice(0, 2)}${'*'.repeat(Math.min(5, local.length - 2))}@${domain}`;
}

export function maskPhoneNumbersInText(text: string): string {
  if (!text) return '';
  // Mask BD 11-digit or 8801XXXXXXXXX phone numbers leaving first 5 and last 2 digits
  return text.replace(/(?:\+?88)?(01[3-9]\d{2})\d{4}(\d{2})/g, '$1****$2');
}

export function sanitizeCsvCell(raw: unknown): string {
  const str = String(raw ?? '')
    .replace(/\r?\n/g, ' ')
    .trim();
  // Prevent CSV formula injection (=, +, -, @, tab, CR)
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  const escaped = safe.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function formatDhakaDateTimeShort(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString();
  }
}

export function getAuditEntryTimeMs(entry: AdminAuditRecord): number {
  const ts = entry.createdAt as unknown as
    | { toMillis?: () => number; seconds?: number; _seconds?: number }
    | string
    | number
    | null
    | undefined;
  if (!ts) return 0;
  if (typeof ts === 'number') return ts;
  if (typeof ts === 'string') {
    const parsed = Date.parse(ts);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  if (typeof ts._seconds === 'number') return ts._seconds * 1000;
  return 0;
}

export const AUDIT_CATEGORY_LABELS_BN: Record<AdminAuditCategory, string> = {
  money: 'অর্থ ও ব্যালেন্স',
  customer: 'কাস্টমার',
  licence: 'লাইসেন্স',
  edition: 'এডিশন',
  branding: 'ব্র্যান্ডিং ও CMS',
  gateway: 'গেটওয়ে ফোন',
  abuse: 'অপব্যবহার নিয়ন্ত্রণ',
  support: 'সাপোর্ট',
  staff: 'স্টাফ ও অনুমতি',
  auth: 'অ্যাডমিন লগইন',
  simstock: 'SIM স্টক ও খরচ',
  plans: 'প্ল্যান ও মূল্য',
  export: 'ডেটা এক্সপোর্ট',
  security: 'নিরাপত্তা ও সেটিংস',
  provider: 'প্রোভাইডার ও টেন্যান্ট',
};

export function exportAuditsToMaskedCsv(entries: readonly AdminAuditRecord[]): string {
  const headers = [
    'DateTime (Asia/Dhaka)',
    'Category',
    'Actor',
    'Actor Role',
    'Actor Email (Masked)',
    'Action',
    'Target',
    'Detail',
    'Before',
    'After',
    'Reason',
  ];

  const rows = entries.map((e) => {
    const dt = formatDhakaDateTimeShort(getAuditEntryTimeMs(e));
    const roleLabel = e.actorRole === 'staff' ? 'স্টাফ' : 'মালিক';
    const maskedEmail = e.actorEmailMasked || maskEmailForAudit(e.adminEmail);
    const detailSafe = maskPhoneNumbersInText(e.detailBn || '');
    const reasonSafe = maskPhoneNumbersInText(e.reason || '');
    const targetSafe = maskPhoneNumbersInText(e.targetLabel || e.targetId || '');

    return [
      sanitizeCsvCell(dt),
      sanitizeCsvCell(AUDIT_CATEGORY_LABELS_BN[e.category] || e.category),
      sanitizeCsvCell(e.adminName || ''),
      sanitizeCsvCell(roleLabel),
      sanitizeCsvCell(maskedEmail),
      sanitizeCsvCell(e.action || ''),
      sanitizeCsvCell(targetSafe),
      sanitizeCsvCell(detailSafe),
      sanitizeCsvCell(e.beforeValue || ''),
      sanitizeCsvCell(e.afterValue || ''),
      sanitizeCsvCell(reasonSafe),
    ].join(',');
  });

  return [headers.map(sanitizeCsvCell).join(','), ...rows].join('\n');
}

// =============================================================================
// Bundle Cost & Profit Calculation Engine (Prompt 09)
// =============================================================================

export type ProfitPeriodPreset = 'today' | 'this_month' | 'last_month' | 'custom';

export interface ProfitDateRange {
  preset: ProfitPeriodPreset;
  startDateYmd: string; // YYYY-MM-DD in Asia/Dhaka
  endDateYmd: string; // YYYY-MM-DD in Asia/Dhaka (inclusive)
}

export function getDhakaYmd(nowMs: number = Date.now()): string {
  // Asia/Dhaka is UTC+6 fixed (no DST)
  const dhaka = new Date(nowMs + 6 * 60 * 60 * 1000);
  const y = dhaka.getUTCFullYear();
  const m = String(dhaka.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dhaka.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function buildProfitDateRange(
  preset: ProfitPeriodPreset,
  customStart?: string,
  customEnd?: string,
  nowMs: number = Date.now()
): ProfitDateRange {
  const today = getDhakaYmd(nowMs);
  const [yStr, mStr] = today.split('-');
  const y = Number(yStr);
  const m = Number(mStr);

  if (preset === 'today') {
    return { preset, startDateYmd: today, endDateYmd: today };
  }
  if (preset === 'this_month') {
    return { preset, startDateYmd: `${yStr}-${mStr}-01`, endDateYmd: today };
  }
  if (preset === 'last_month') {
    const prevDate = new Date(Date.UTC(y, m - 2, 1));
    const py = prevDate.getUTCFullYear();
    const pm = prevDate.getUTCMonth() + 1;
    const lastDay = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    const pmStr = String(pm).padStart(2, '0');
    return {
      preset,
      startDateYmd: `${py}-${pmStr}-01`,
      endDateYmd: `${py}-${pmStr}-${String(lastDay).padStart(2, '0')}`,
    };
  }
  const s = customStart && /^\d{4}-\d{2}-\d{2}$/.test(customStart) ? customStart : `${yStr}-${mStr}-01`;
  const e = customEnd && /^\d{4}-\d{2}-\d{2}$/.test(customEnd) ? customEnd : today;
  return s <= e
    ? { preset: 'custom', startDateYmd: s, endDateYmd: e }
    : { preset: 'custom', startDateYmd: e, endDateYmd: s };
}

function dhakaYmdToRangeMs(startYmd: string, endYmd: string): { startMs: number; endMs: number } {
  const startMs = Date.parse(`${startYmd}T00:00:00.000+06:00`);
  const endMs = Date.parse(`${endYmd}T23:59:59.999+06:00`);
  return {
    startMs: Number.isFinite(startMs) ? startMs : 0,
    endMs: Number.isFinite(endMs) ? endMs : Date.now(),
  };
}

function timestampToMs(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  if (typeof val === 'string') {
    const p = Date.parse(val);
    return Number.isFinite(p) ? p : 0;
  }
  const obj = val as { toMillis?: () => number; seconds?: number; _seconds?: number };
  if (typeof obj.toMillis === 'function') return obj.toMillis();
  if (typeof obj.seconds === 'number') return obj.seconds * 1000;
  if (typeof obj._seconds === 'number') return obj._seconds * 1000;
  return 0;
}

export interface PlanMarginRow {
  planId: string;
  planName: string;
  purchaseCount: number;
  soldSms: number;
  confirmedRevenueBdt: number;
  manualRevenueBdt: number;
  estimatedCostBdt: number | null;
  estimatedProfitBdt: number | null;
  marginPct: number | null;
}

export interface CustomerMarginRow {
  userId: string;
  userName: string;
  userEmailMasked: string;
  confirmedRevenueBdt: number;
  manualPaidBdt: number;
  paidSmsCount: number;
  sentPartsInPeriod: number;
  freeOrBonusCreditsNote: string | null;
  estimatedSentCostBdt: number | null;
  estimatedProfitBdt: number | null;
  marginPct: number | null;
}

export interface BundleCostAndProfitSummary {
  range: ProfitDateRange;
  isSingleUserMode: boolean;

  // Revenue (strictly PayVerify webhook confirmed vs manual mark-paid separated)
  confirmedWebhookRevenueBdt: number;
  confirmedWebhookCount: number;
  manualMarkedPaidBdt: number;
  manualMarkedPaidCount: number;

  // Discounts & referral bonuses (honest zeros if no real records exist)
  couponDiscountBdt: number;
  referralBonusSmsCount: number;
  referralBonusEstimatedCostBdt: number | null;

  // Bundle costs & pricing basis
  totalSimEntriesCount: number;
  pricedSimEntriesCount: number;
  unpricedSimEntriesCount: number;
  hasPricedBundleData: boolean;

  bundleBoughtInPeriodBdt: number;
  bundleBoughtInPeriodSms: number;
  bundleBoughtInPeriodPricedCount: number;

  averageCostPerPartBdt: number | null;
  averageCostBasisBn: string;

  // SMS actually sent in period (sent or delivered)
  sentPartsInPeriod: number;
  sentMessagesInPeriod: number;
  estimatedSentCostBdt: number | null;

  // Profit estimate (PayVerify confirmed revenue - estimated cost of sent SMS)
  grossProfitEstimateBdt: number | null;
  grossMarginPct: number | null;

  // Remaining bundle stock across all active SIM entries
  remainingStockParts: number;
  remainingPricedStockParts: number;
  remainingUnpricedStockParts: number;
  remainingStockEstimatedValueBdt: number | null;

  // Breakdown tables (Provider mode)
  planMargins: PlanMarginRow[];
  customerMargins: CustomerMarginRow[];
}

export function isPayVerifyWebhookPurchase(p: PurchaseRecord): boolean {
  if (p.status !== 'paid') return false;
  // Manual mark-paid always sets manualMarkedBy or manualMarkReason; PayVerify webhook sets transactionId without manualMarkedBy
  const isManual = Boolean(p.manualMarkedBy || p.manualMarkReason);
  return !isManual;
}

export function computeBundleCostAndProfitSummary(params: {
  range: ProfitDateRange;
  isSingleUserMode: boolean;
  purchases: readonly PurchaseRecord[];
  messages: readonly SmsMessageRecord[];
  simStock: readonly SimStockEntry[];
  plans: readonly PlanRecord[];
  customers: readonly UserProfile[];
  couponDiscountBdt?: number;
  referralBonusSmsCount?: number;
}): BundleCostAndProfitSummary {
  const { startMs, endMs } = dhakaYmdToRangeMs(
    params.range.startDateYmd,
    params.range.endDateYmd
  );

  // 1. Bundle cost basis from ALL priced simStock entries + period purchases
  let totalPricedSmsAll = 0;
  let totalPricedBdtAll = 0;
  let pricedSimEntriesCount = 0;
  let unpricedSimEntriesCount = 0;

  let bundleBoughtInPeriodBdt = 0;
  let bundleBoughtInPeriodSms = 0;
  let bundleBoughtInPeriodPricedCount = 0;

  let remainingStockParts = 0;
  let remainingPricedStockParts = 0;
  let remainingUnpricedStockParts = 0;
  let remainingDirectPricedValueBdt = 0;

  for (const entry of params.simStock) {
    const boughtSms = Math.max(0, Number(entry.totalSmsBought) || 0);
    const sentSms = Math.max(0, Number(entry.sentSmsCount) || 0);
    const rem = Math.max(0, boughtSms - sentSms);
    remainingStockParts += rem;

    const hasPrice =
      typeof entry.pricePaidBdt === 'number' &&
      Number.isFinite(entry.pricePaidBdt) &&
      entry.pricePaidBdt >= 0;

    // Determine bundle purchase date (prefer explicit boughtDate YYYY-MM-DD, fallback to createdAt)
    const entryYmd =
      entry.boughtDate && /^\d{4}-\d{2}-\d{2}$/.test(entry.boughtDate)
        ? entry.boughtDate
        : timestampToMs(entry.createdAt) > 0
          ? getDhakaYmd(timestampToMs(entry.createdAt))
          : '';
    const inPeriod =
      entryYmd !== '' &&
      entryYmd >= params.range.startDateYmd &&
      entryYmd <= params.range.endDateYmd;

    if (inPeriod) {
      bundleBoughtInPeriodSms += boughtSms;
    }

    if (hasPrice && boughtSms > 0) {
      pricedSimEntriesCount += 1;
      totalPricedSmsAll += boughtSms;
      totalPricedBdtAll += entry.pricePaidBdt!;

      remainingPricedStockParts += rem;
      const entryUnitCost = entry.pricePaidBdt! / boughtSms;
      remainingDirectPricedValueBdt += rem * entryUnitCost;

      if (inPeriod) {
        bundleBoughtInPeriodBdt += entry.pricePaidBdt!;
        bundleBoughtInPeriodPricedCount += 1;
      }
    } else {
      unpricedSimEntriesCount += 1;
      remainingUnpricedStockParts += rem;
    }
  }

  const hasPricedBundleData = pricedSimEntriesCount > 0 && totalPricedSmsAll > 0;
  const averageCostPerPartBdt = hasPricedBundleData
    ? Number((totalPricedBdtAll / totalPricedSmsAll).toFixed(4))
    : null;

  const averageCostBasisBn = hasPricedBundleData
    ? `মূল্যযুক্ত ${pricedSimEntriesCount}টি বান্ডেল এন্ট্রির মোট ৳${totalPricedBdtAll.toLocaleString('en-US')} ÷ ${totalPricedSmsAll.toLocaleString('en-US')} SMS পার্ট ভিত্তিতে গড়`
    : 'কোনো বান্ডেলে ক্রয়মূল্য দেওয়া নেই';

  // 2. Purchases in date range (strictly separating PayVerify webhook confirmed vs manual mark-paid)
  let confirmedWebhookRevenueBdt = 0;
  let confirmedWebhookCount = 0;
  let manualMarkedPaidBdt = 0;
  let manualMarkedPaidCount = 0;

  const planAgg = new Map<
    string,
    {
      planId: string;
      planName: string;
      purchaseCount: number;
      soldSms: number;
      confirmedRevenueBdt: number;
      manualRevenueBdt: number;
    }
  >();

  const customerPurchaseAgg = new Map<
    string,
    {
      confirmedRevenueBdt: number;
      manualPaidBdt: number;
      paidSmsCount: number;
    }
  >();

  for (const p of params.purchases) {
    if (p.status !== 'paid') continue;
    const paidMs = timestampToMs(p.paidAt) || timestampToMs(p.updatedAt) || timestampToMs(p.createdAt);
    if (paidMs < startMs || paidMs > endMs) continue;

    const amount = Number(p.paidAmountBdt ?? p.amountBdt) || 0;
    const sms = Math.max(0, Number(p.smsCount) || 0);
    const isWebhook = isPayVerifyWebhookPurchase(p);

    if (isWebhook) {
      confirmedWebhookRevenueBdt += amount;
      confirmedWebhookCount += 1;
    } else {
      manualMarkedPaidBdt += amount;
      manualMarkedPaidCount += 1;
    }

    const pKey = p.type === 'topup' ? '__topup__' : p.planId || p.planName || '__other__';
    const pName =
      p.type === 'topup'
        ? 'টপ-আপ (Wallet Top-up)'
        : p.planName ||
          params.plans.find((pl) => pl.id === p.planId)?.name ||
          'প্ল্যান';
    const existingPlan = planAgg.get(pKey) || {
      planId: pKey,
      planName: pName,
      purchaseCount: 0,
      soldSms: 0,
      confirmedRevenueBdt: 0,
      manualRevenueBdt: 0,
    };
    existingPlan.purchaseCount += 1;
    existingPlan.soldSms += sms;
    if (isWebhook) {
      existingPlan.confirmedRevenueBdt += amount;
    } else {
      existingPlan.manualRevenueBdt += amount;
    }
    planAgg.set(pKey, existingPlan);

    const existingCust = customerPurchaseAgg.get(p.userId) || {
      confirmedRevenueBdt: 0,
      manualPaidBdt: 0,
      paidSmsCount: 0,
    };
    if (isWebhook) {
      existingCust.confirmedRevenueBdt += amount;
    } else {
      existingCust.manualPaidBdt += amount;
    }
    existingCust.paidSmsCount += sms;
    customerPurchaseAgg.set(p.userId, existingCust);
  }

  // 3. Actually sent/delivered SMS parts in period
  let sentPartsInPeriod = 0;
  let sentMessagesInPeriod = 0;
  const customerSentAgg = new Map<string, number>();

  for (const m of params.messages) {
    if (m.status !== 'sent' && m.status !== 'delivered') continue;
    const msgMs = timestampToMs(m.sentAt) || timestampToMs(m.deliveredAt) || timestampToMs(m.createdAt);
    if (msgMs < startMs || msgMs > endMs) continue;

    const parts = Math.max(1, Number(m.parts) || 1);
    sentPartsInPeriod += parts;
    sentMessagesInPeriod += 1;
    customerSentAgg.set(m.userId, (customerSentAgg.get(m.userId) || 0) + parts);
  }

  const couponDiscountBdt = Math.max(0, Number(params.couponDiscountBdt) || 0);
  const referralBonusSmsCount = Math.max(0, Number(params.referralBonusSmsCount) || 0);
  const referralBonusEstimatedCostBdt =
    averageCostPerPartBdt !== null
      ? Number((referralBonusSmsCount * averageCostPerPartBdt).toFixed(2))
      : null;

  const estimatedSentCostBdt =
    averageCostPerPartBdt !== null
      ? Number((sentPartsInPeriod * averageCostPerPartBdt).toFixed(2))
      : null;

  const grossProfitEstimateBdt =
    estimatedSentCostBdt !== null
      ? Number((confirmedWebhookRevenueBdt - estimatedSentCostBdt).toFixed(2))
      : null;

  const grossMarginPct =
    grossProfitEstimateBdt !== null && confirmedWebhookRevenueBdt > 0
      ? Number(((grossProfitEstimateBdt / confirmedWebhookRevenueBdt) * 100).toFixed(1))
      : null;

  const remainingStockEstimatedValueBdt = hasPricedBundleData
    ? Number(remainingDirectPricedValueBdt.toFixed(2))
    : null;

  // 4. Per-plan margin rows (from real purchases in period)
  const planMargins: PlanMarginRow[] = Array.from(planAgg.values())
    .sort((a, b) => b.confirmedRevenueBdt + b.manualRevenueBdt - (a.confirmedRevenueBdt + a.manualRevenueBdt))
    .map((row) => {
      const estCost =
        averageCostPerPartBdt !== null
          ? Number((row.soldSms * averageCostPerPartBdt).toFixed(2))
          : null;
      const estProfit =
        estCost !== null ? Number((row.confirmedRevenueBdt - estCost).toFixed(2)) : null;
      const margin =
        estProfit !== null && row.confirmedRevenueBdt > 0
          ? Number(((estProfit / row.confirmedRevenueBdt) * 100).toFixed(1))
          : null;
      return {
        ...row,
        estimatedCostBdt: estCost,
        estimatedProfitBdt: estProfit,
        marginPct: margin,
      };
    });

  // 5. Per-customer margin rows (honestly flags free/bonus/manual credits so margin isn't overstated)
  const customerById = new Map(params.customers.map((c) => [c.uid, c]));
  const activeCustomerIds = new Set<string>([
    ...customerPurchaseAgg.keys(),
    ...customerSentAgg.keys(),
  ]);

  const customerMargins: CustomerMarginRow[] = Array.from(activeCustomerIds)
    .map((uid) => {
      const profile = customerById.get(uid);
      const pAgg = customerPurchaseAgg.get(uid) || {
        confirmedRevenueBdt: 0,
        manualPaidBdt: 0,
        paidSmsCount: 0,
      };
      const sentParts = customerSentAgg.get(uid) || 0;
      const estSentCost =
        averageCostPerPartBdt !== null
          ? Number((sentParts * averageCostPerPartBdt).toFixed(2))
          : null;
      const estProfit =
        estSentCost !== null
          ? Number((pAgg.confirmedRevenueBdt - estSentCost).toFixed(2))
          : null;
      const margin =
        estProfit !== null && pAgg.confirmedRevenueBdt > 0
          ? Number(((estProfit / pAgg.confirmedRevenueBdt) * 100).toFixed(1))
          : null;

      // Detect bonus/free/manual credits transparently
      const notes: string[] = [];
      if (pAgg.manualPaidBdt > 0) {
        notes.push(`ম্যানুয়াল পেইড ৳${pAgg.manualPaidBdt.toLocaleString('en-US')}`);
      }
      if (sentParts > 0 && pAgg.confirmedRevenueBdt === 0 && pAgg.manualPaidBdt === 0) {
        notes.push('বোনাস/ফ্রি/পূর্বের ক্রেডিট');
      } else if (profile && profile.totalCreditsGiven > pAgg.paidSmsCount && pAgg.paidSmsCount > 0) {
        notes.push('অতিরিক্ত ক্রেডিট আছে');
      }

      return {
        userId: uid,
        userName: profile?.name || 'কাস্টমার',
        userEmailMasked: maskEmailForAudit(profile?.email),
        confirmedRevenueBdt: pAgg.confirmedRevenueBdt,
        manualPaidBdt: pAgg.manualPaidBdt,
        paidSmsCount: pAgg.paidSmsCount,
        sentPartsInPeriod: sentParts,
        freeOrBonusCreditsNote: notes.length > 0 ? notes.join(' · ') : null,
        estimatedSentCostBdt: estSentCost,
        estimatedProfitBdt: estProfit,
        marginPct: margin,
      };
    })
    .sort((a, b) => b.confirmedRevenueBdt - a.confirmedRevenueBdt || b.sentPartsInPeriod - a.sentPartsInPeriod);

  return {
    range: params.range,
    isSingleUserMode: params.isSingleUserMode,
    confirmedWebhookRevenueBdt: Number(confirmedWebhookRevenueBdt.toFixed(2)),
    confirmedWebhookCount,
    manualMarkedPaidBdt: Number(manualMarkedPaidBdt.toFixed(2)),
    manualMarkedPaidCount,
    couponDiscountBdt: Number(couponDiscountBdt.toFixed(2)),
    referralBonusSmsCount,
    referralBonusEstimatedCostBdt,
    totalSimEntriesCount: params.simStock.length,
    pricedSimEntriesCount,
    unpricedSimEntriesCount,
    hasPricedBundleData,
    bundleBoughtInPeriodBdt: Number(bundleBoughtInPeriodBdt.toFixed(2)),
    bundleBoughtInPeriodSms,
    bundleBoughtInPeriodPricedCount,
    averageCostPerPartBdt,
    averageCostBasisBn,
    sentPartsInPeriod,
    sentMessagesInPeriod,
    estimatedSentCostBdt,
    grossProfitEstimateBdt,
    grossMarginPct,
    remainingStockParts,
    remainingPricedStockParts,
    remainingUnpricedStockParts,
    remainingStockEstimatedValueBdt,
    planMargins: params.isSingleUserMode ? [] : planMargins,
    customerMargins: params.isSingleUserMode ? [] : customerMargins,
  };
}

export function exportProfitSummaryToCsv(summary: BundleCostAndProfitSummary): string {
  const lines: string[] = [];
  lines.push([sanitizeCsvCell('Metric'), sanitizeCsvCell('Value'), sanitizeCsvCell('Note')].join(','));
  lines.push(
    [
      sanitizeCsvCell('Period (Asia/Dhaka)'),
      sanitizeCsvCell(`${summary.range.startDateYmd} to ${summary.range.endDateYmd}`),
      sanitizeCsvCell(summary.isSingleUserMode ? 'Single-User Cost Summary' : 'Provider Profit Summary'),
    ].join(',')
  );

  if (!summary.isSingleUserMode) {
    lines.push(
      [
        sanitizeCsvCell('Confirmed PayVerify Revenue (BDT)'),
        sanitizeCsvCell(summary.confirmedWebhookRevenueBdt),
        sanitizeCsvCell(`${summary.confirmedWebhookCount} webhook-confirmed payments`),
      ].join(',')
    );
    lines.push(
      [
        sanitizeCsvCell('Manual Mark-Paid Total (BDT, Separate)'),
        sanitizeCsvCell(summary.manualMarkedPaidBdt),
        sanitizeCsvCell(`${summary.manualMarkedPaidCount} manual entries`),
      ].join(',')
    );
    lines.push(
      [
        sanitizeCsvCell('Coupon Discounts (BDT)'),
        sanitizeCsvCell(summary.couponDiscountBdt),
        sanitizeCsvCell('Actual records'),
      ].join(',')
    );
    lines.push(
      [
        sanitizeCsvCell('Referral Bonus SMS'),
        sanitizeCsvCell(summary.referralBonusSmsCount),
        sanitizeCsvCell(
          summary.referralBonusEstimatedCostBdt !== null
            ? `Estimated cost BDT ${summary.referralBonusEstimatedCostBdt}`
            : 'No priced bundle basis'
        ),
      ].join(',')
    );
  }

  lines.push(
    [
      sanitizeCsvCell('Bundle Purchases in Period (BDT)'),
      sanitizeCsvCell(summary.bundleBoughtInPeriodBdt),
      sanitizeCsvCell(`${summary.bundleBoughtInPeriodPricedCount} priced entries / ${summary.bundleBoughtInPeriodSms} SMS`),
    ].join(',')
  );
  lines.push(
    [
      sanitizeCsvCell('Average Cost Per SMS Part (BDT)'),
      sanitizeCsvCell(summary.averageCostPerPartBdt !== null ? summary.averageCostPerPartBdt : 'N/A'),
      sanitizeCsvCell(summary.averageCostBasisBn),
    ].join(',')
  );
  lines.push(
    [
      sanitizeCsvCell('SMS Parts Sent in Period'),
      sanitizeCsvCell(summary.sentPartsInPeriod),
      sanitizeCsvCell(`${summary.sentMessagesInPeriod} messages`),
    ].join(',')
  );
  lines.push(
    [
      sanitizeCsvCell('Estimated Cost of Sent SMS (BDT, Estimated)'),
      sanitizeCsvCell(summary.estimatedSentCostBdt !== null ? summary.estimatedSentCostBdt : 'N/A'),
      sanitizeCsvCell('আনুমানিক — গড় বান্ডেল খরচের ভিত্তিতে'),
    ].join(',')
  );

  if (!summary.isSingleUserMode) {
    lines.push(
      [
        sanitizeCsvCell('Gross Profit Estimate (BDT, Estimated)'),
        sanitizeCsvCell(summary.grossProfitEstimateBdt !== null ? summary.grossProfitEstimateBdt : 'N/A'),
        sanitizeCsvCell(
          summary.grossMarginPct !== null ? `আনুমানিক মার্জিন ${summary.grossMarginPct}%` : 'আনুমানিক'
        ),
      ].join(',')
    );
  }

  lines.push(
    [
      sanitizeCsvCell('Remaining Bundle Stock (SMS Parts)'),
      sanitizeCsvCell(summary.remainingStockParts),
      sanitizeCsvCell(
        summary.remainingStockEstimatedValueBdt !== null
          ? `আনুমানিক মূল্য BDT ${summary.remainingStockEstimatedValueBdt}`
          : 'No priced entries'
      ),
    ].join(',')
  );

  if (!summary.isSingleUserMode && summary.planMargins.length > 0) {
    lines.push('');
    lines.push(
      [
        sanitizeCsvCell('Plan / Type'),
        sanitizeCsvCell('Purchases'),
        sanitizeCsvCell('Sold SMS'),
        sanitizeCsvCell('Confirmed Revenue (BDT)'),
        sanitizeCsvCell('Manual Paid (BDT)'),
        sanitizeCsvCell('Est. Cost (BDT)'),
        sanitizeCsvCell('Est. Profit (BDT)'),
        sanitizeCsvCell('Est. Margin (%)'),
      ].join(',')
    );
    for (const row of summary.planMargins) {
      lines.push(
        [
          sanitizeCsvCell(row.planName),
          sanitizeCsvCell(row.purchaseCount),
          sanitizeCsvCell(row.soldSms),
          sanitizeCsvCell(row.confirmedRevenueBdt),
          sanitizeCsvCell(row.manualRevenueBdt),
          sanitizeCsvCell(row.estimatedCostBdt ?? 'N/A'),
          sanitizeCsvCell(row.estimatedProfitBdt ?? 'N/A'),
          sanitizeCsvCell(row.marginPct !== null ? `${row.marginPct}%` : 'N/A'),
        ].join(',')
      );
    }
  }

  if (!summary.isSingleUserMode && summary.customerMargins.length > 0) {
    lines.push('');
    lines.push(
      [
        sanitizeCsvCell('Customer'),
        sanitizeCsvCell('Email (Masked)'),
        sanitizeCsvCell('Confirmed Revenue (BDT)'),
        sanitizeCsvCell('Manual Paid (BDT)'),
        sanitizeCsvCell('Sent Parts'),
        sanitizeCsvCell('Est. Sent Cost (BDT)'),
        sanitizeCsvCell('Est. Profit (BDT)'),
        sanitizeCsvCell('Credit Note'),
      ].join(',')
    );
    for (const row of summary.customerMargins) {
      lines.push(
        [
          sanitizeCsvCell(row.userName),
          sanitizeCsvCell(row.userEmailMasked),
          sanitizeCsvCell(row.confirmedRevenueBdt),
          sanitizeCsvCell(row.manualPaidBdt),
          sanitizeCsvCell(row.sentPartsInPeriod),
          sanitizeCsvCell(row.estimatedSentCostBdt ?? 'N/A'),
          sanitizeCsvCell(row.estimatedProfitBdt ?? 'N/A'),
          sanitizeCsvCell(row.freeOrBonusCreditsNote || ''),
        ].join(',')
      );
    }
  }

  return lines.join('\n');
}

export function buildMonthlyProfitShareTextBn(
  brandName: string,
  summary: BundleCostAndProfitSummary
): string {
  const periodLabel = `${summary.range.startDateYmd} থেকে ${summary.range.endDateYmd}`;
  if (summary.isSingleUserMode) {
    const lines = [
      `${brandName} — খরচের হিসাব (${periodLabel})`,
      `বান্ডেল ক্রয় খরচ: ৳${summary.bundleBoughtInPeriodBdt.toLocaleString('en-US')} (${summary.bundleBoughtInPeriodSms.toLocaleString('en-US')} SMS)`,
      `গড় খরচ (প্রতি SMS পার্ট): ${summary.averageCostPerPartBdt !== null ? `৳${summary.averageCostPerPartBdt}` : 'দাম দেওয়া হয়নি'}`,
      `পাঠানো SMS পার্ট: ${summary.sentPartsInPeriod.toLocaleString('en-US')}`,
      `আনুমানিক ব্যবহারের খরচ: ${summary.estimatedSentCostBdt !== null ? `৳${summary.estimatedSentCostBdt.toLocaleString('en-US')}` : 'দাম দেওয়া হয়নি'}`,
      `অবশিষ্ট স্টক: ${summary.remainingStockParts.toLocaleString('en-US')} SMS পার্ট${summary.remainingStockEstimatedValueBdt !== null ? ` (আনুমানিক ৳${summary.remainingStockEstimatedValueBdt.toLocaleString('en-US')})` : ''}`,
    ];
    return lines.join('\n');
  }

  const lines = [
    `${brandName} — লাভের হিসাব (${periodLabel})`,
    `PayVerify নিশ্চিত আয়: ৳${summary.confirmedWebhookRevenueBdt.toLocaleString('en-US')} (${summary.confirmedWebhookCount}টি পেমেন্ট)`,
    `ম্যানুয়াল পেইড (আলাদা): ৳${summary.manualMarkedPaidBdt.toLocaleString('en-US')} (${summary.manualMarkedPaidCount}টি)`,
    `বান্ডেল ক্রয় খরচ: ৳${summary.bundleBoughtInPeriodBdt.toLocaleString('en-US')} (${summary.bundleBoughtInPeriodSms.toLocaleString('en-US')} SMS)`,
    `গড় বান্ডেল খরচ: ${summary.averageCostPerPartBdt !== null ? `৳${summary.averageCostPerPartBdt}/পার্ট` : 'দাম দেওয়া হয়নি'}`,
    `পাঠানো SMS পার্ট: ${summary.sentPartsInPeriod.toLocaleString('en-US')}`,
    `পাঠানো SMS-এর আনুমানিক খরচ: ${summary.estimatedSentCostBdt !== null ? `৳${summary.estimatedSentCostBdt.toLocaleString('en-US')}` : 'দাম দেওয়া হয়নি'}`,
    `আনুমানিক মোট লাভ: ${summary.grossProfitEstimateBdt !== null ? `৳${summary.grossProfitEstimateBdt.toLocaleString('en-US')}${summary.grossMarginPct !== null ? ` (${summary.grossMarginPct}%)` : ''}` : 'বান্ডেল দাম যোগ করুন'}`,
    `অবশিষ্ট স্টক: ${summary.remainingStockParts.toLocaleString('en-US')} পার্ট${summary.remainingStockEstimatedValueBdt !== null ? ` (আনুমানিক ৳${summary.remainingStockEstimatedValueBdt.toLocaleString('en-US')})` : ''}`,
  ];
  return lines.join('\n');
}
