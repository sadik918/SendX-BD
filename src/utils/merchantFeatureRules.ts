import type {
  CampaignRecord,
  CustomerNotificationRecord,
  LedgerEntry,
  PurchaseRecord,
  SmsMessageRecord,
  SupportTicketRecord,
  UserProfile,
} from '../types/models';
import type { MerchantTabId } from './portalRules';

export interface MerchantAnnouncementLike {
  id: string;
  titleBn?: string;
  titleEn?: string;
  bodyBn?: string;
  bodyEn?: string;
  type?: string;
  createdAt?: { toMillis?: () => number } | null;
}

export interface MerchantNotificationItem {
  id: string;
  source: 'persisted' | 'derived';
  persistedId?: string;
  category: 'balance' | 'payment' | 'campaign' | 'delivery' | 'support' | 'announcement' | 'account';
  severity: 'info' | 'success' | 'warning' | 'critical';
  titleBn: string;
  titleEn: string;
  bodyBn: string;
  bodyEn: string;
  targetTab: MerchantTabId;
  actionLabelBn: string;
  actionLabelEn: string;
  timestampMs: number;
  isRead: boolean;
}

export function getRecordTimeMs(
  ts: { toMillis?: () => number } | number | null | undefined,
  fallbackMs: number = 0
): number {
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (ts && typeof ts === 'object' && typeof ts.toMillis === 'function') {
    const ms = ts.toMillis();
    if (Number.isFinite(ms)) return ms;
  }
  return fallbackMs;
}

export function buildMerchantNotifications(params: {
  user: Pick<UserProfile, 'uid' | 'smsBalance' | 'isActive' | 'updatedAt' | 'createdAt'>;
  singleUserOwnerMode: boolean;
  persistedNotifications: CustomerNotificationRecord[];
  purchases: PurchaseRecord[];
  campaigns: CampaignRecord[];
  messages: SmsMessageRecord[];
  supportTickets: SupportTicketRecord[];
  announcements: MerchantAnnouncementLike[];
  readDerivedIds: ReadonlySet<string>;
  nowMs?: number;
}): MerchantNotificationItem[] {
  const nowMs = params.nowMs ?? Date.now();
  const items: MerchantNotificationItem[] = [];

  // 1. Persisted notifications from Firestore (real events written by backend/admin)
  for (const n of params.persistedNotifications) {
    const category =
      n.type === 'support_reply'
        ? 'support'
        : n.type === 'campaign_review'
          ? 'campaign'
          : n.type === 'abuse_warning'
            ? 'account'
            : 'account';
    const severity =
      n.type === 'abuse_warning'
        ? 'warning'
        : n.type === 'support_reply'
          ? 'info'
          : 'info';
    const targetTab: MerchantTabId =
      n.targetTab === 'campaigns'
        ? 'campaigns'
        : n.targetTab === 'support'
          ? 'support'
          : 'dashboard';

    items.push({
      id: `persisted:${n.id}`,
      source: 'persisted',
      persistedId: n.id,
      category,
      severity,
      titleBn: n.titleBn,
      titleEn:
        n.type === 'support_reply'
          ? 'New reply from Support'
          : n.type === 'campaign_review'
            ? 'Campaign review update'
            : n.type === 'abuse_warning'
              ? 'Account sending notice'
              : n.titleBn,
      bodyBn: n.messageBn,
      bodyEn: n.messageBn,
      targetTab,
      actionLabelBn:
        targetTab === 'campaigns'
          ? 'ক্যাম্পেইন দেখুন'
          : targetTab === 'support'
            ? 'সাপোর্ট দেখুন'
            : 'ড্যাশবোর্ড দেখুন',
      actionLabelEn:
        targetTab === 'campaigns'
          ? 'Open Campaigns'
          : targetTab === 'support'
            ? 'Open Support'
            : 'Open Dashboard',
      timestampMs: getRecordTimeMs(n.createdAt, nowMs),
      isRead: Boolean(n.isRead),
    });
  }

  // 2. Real low / zero balance alert (provider mode only)
  if (!params.singleUserOwnerMode && params.user.smsBalance <= 50) {
    const isZero = params.user.smsBalance <= 0;
    const derivedId = `derived:balance:${isZero ? 'zero' : 'low'}`;
    const balanceTs = getRecordTimeMs(params.user.updatedAt, getRecordTimeMs(params.user.createdAt, nowMs));
    items.push({
      id: derivedId,
      source: 'derived',
      category: 'balance',
      severity: isZero ? 'critical' : 'warning',
      titleBn: isZero ? 'SMS ব্যালেন্স শেষ হয়ে গেছে' : 'SMS ব্যালেন্স কম আছে',
      titleEn: isZero ? 'SMS balance is empty' : 'SMS balance is running low',
      bodyBn: isZero
        ? 'আপনার বর্তমান ব্যালেন্স ০ SMS। নতুন SMS পাঠাতে অনুগ্রহ করে একটি প্ল্যান কিনুন বা রিচার্জ করুন।'
        : `আপনার বর্তমান ব্যালেন্স মাত্র ${params.user.smsBalance.toLocaleString('en-US')} SMS। নিরবচ্ছিন্ন সেবার জন্য রিচার্জ করে রাখুন।`,
      bodyEn: isZero
        ? 'Your balance is 0 SMS. Purchase a plan or recharge to resume sending SMS.'
        : `You have ${params.user.smsBalance.toLocaleString('en-US')} SMS remaining. Recharge soon to avoid interruption.`,
      targetTab: 'plans',
      actionLabelBn: 'প্ল্যান ও রিচার্জ',
      actionLabelEn: 'Plans & Recharge',
      timestampMs: balanceTs,
      isRead: params.readDerivedIds.has(derivedId),
    });
  }

  // 3. Real plan purchase / recharge success events
  const paidPurchases = params.purchases
    .filter((p) => p.status === 'paid')
    .sort(
      (a, b) =>
        getRecordTimeMs(b.paidAt ?? b.createdAt, 0) - getRecordTimeMs(a.paidAt ?? a.createdAt, 0)
    )
    .slice(0, 10);

  for (const p of paidPurchases) {
    const derivedId = `derived:purchase:${p.id}`;
    const label = p.planName || (p.type === 'topup' ? 'SMS টপ-আপ' : 'SMS প্ল্যান');
    const labelEn = p.planName || (p.type === 'topup' ? 'SMS Top-up' : 'SMS Plan');
    items.push({
      id: derivedId,
      source: 'derived',
      category: 'payment',
      severity: 'success',
      titleBn: `রিচার্জ সফল হয়েছে (+${p.smsCount.toLocaleString('en-US')} SMS)`,
      titleEn: `Recharge completed (+${p.smsCount.toLocaleString('en-US')} SMS)`,
      bodyBn: `${label} বাবদ ৳${p.amountBdt.toLocaleString('en-US')} পেমেন্ট নিশ্চিত হয়েছে এবং ${p.smsCount.toLocaleString('en-US')} SMS ব্যালেন্সে যোগ হয়েছে।`,
      bodyEn: `Payment of ৳${p.amountBdt.toLocaleString('en-US')} for ${labelEn} was confirmed and ${p.smsCount.toLocaleString('en-US')} SMS were credited.`,
      targetTab: 'ledger',
      actionLabelBn: 'লেজার দেখুন',
      actionLabelEn: 'View Ledger',
      timestampMs: getRecordTimeMs(p.paidAt ?? p.createdAt, 0),
      isRead: params.readDerivedIds.has(derivedId),
    });
  }

  // 4. Real completed / failed / rejected campaign events
  const notableCampaigns = params.campaigns
    .filter(
      (c) =>
        c.status === 'completed' ||
        c.status === 'failed_to_queue' ||
        c.status === 'rejected'
    )
    .sort(
      (a, b) =>
        getRecordTimeMs(b.updatedAt ?? b.createdAt, 0) -
        getRecordTimeMs(a.updatedAt ?? a.createdAt, 0)
    )
    .slice(0, 8);

  for (const c of notableCampaigns) {
    const derivedId = `derived:campaign:${c.id}:${c.status}`;
    const isCompleted = c.status === 'completed';
    items.push({
      id: derivedId,
      source: 'derived',
      category: 'campaign',
      severity: isCompleted ? 'success' : 'warning',
      titleBn: isCompleted
        ? `ক্যাম্পেইন সম্পন্ন হয়েছে: ${c.name}`
        : `ক্যাম্পেইন সম্পন্ন হয়নি: ${c.name}`,
      titleEn: isCompleted
        ? `Campaign completed: ${c.name}`
        : `Campaign needs attention: ${c.name}`,
      bodyBn: isCompleted
        ? `মোট ${c.totalRecipients} জন প্রাপক — ডেলিভারড ${c.deliveredCount}, ব্যর্থ ${c.failedCount}।`
        : c.rejectionReasonBn || c.failureReason || 'ক্যাম্পেইনটি কিউ বা অনুমোদন পর্যায়ে থেমে গেছে।',
      bodyEn: isCompleted
        ? `${c.totalRecipients} recipients — ${c.deliveredCount} delivered, ${c.failedCount} failed.`
        : c.rejectionReasonBn || c.failureReason || 'Campaign could not be queued or was rejected.',
      targetTab: 'campaigns',
      actionLabelBn: 'ক্যাম্পেইন দেখুন',
      actionLabelEn: 'Open Campaigns',
      timestampMs: getRecordTimeMs(c.updatedAt ?? c.createdAt, 0),
      isRead: params.readDerivedIds.has(derivedId),
    });
  }

  // 5. Real delivery failure spike (last 24 hours: >= 3 failures and >= 25% fail rate)
  const cutoff24h = nowMs - 24 * 60 * 60 * 1000;
  const recentMessages = params.messages.filter(
    (m) => getRecordTimeMs(m.createdAt, 0) >= cutoff24h
  );
  const failed24h = recentMessages.filter((m) => m.status === 'failed');
  if (failed24h.length >= 3 && recentMessages.length > 0) {
    const failPct = Math.round((failed24h.length / recentMessages.length) * 100);
    if (failPct >= 25) {
      const latestFailedMs = Math.max(...failed24h.map((m) => getRecordTimeMs(m.failedAt ?? m.createdAt, nowMs)));
      const dayBucket = new Date(latestFailedMs).toISOString().slice(0, 10);
      const derivedId = `derived:delivery_spike:${dayBucket}:${failed24h.length}`;
      items.push({
        id: derivedId,
        source: 'derived',
        category: 'delivery',
        severity: 'warning',
        titleBn: `ডেলিভারি ব্যর্থতার হার বেড়েছে (${failPct}%)`,
        titleEn: `Delivery failure rate elevated (${failPct}%)`,
        bodyBn: `গত ২৪ ঘণ্টায় ${recentMessages.length}টি SMS-এর মধ্যে ${failed24h.length}টি ব্যর্থ হয়েছে। হিস্ট্রি ও রিপোর্ট থেকে ব্যর্থতার কারণ দেখুন।`,
        bodyEn: `${failed24h.length} of ${recentMessages.length} SMS failed in the last 24 hours. Review failure reasons in History & Reports.`,
        targetTab: 'history',
        actionLabelBn: 'রিপোর্ট দেখুন',
        actionLabelEn: 'View Reports',
        timestampMs: latestFailedMs,
        isRead: params.readDerivedIds.has(derivedId),
      });
    }
  }

  // 6. Real support ticket replies (unread by customer)
  const repliedTickets = params.supportTickets
    .filter((t) => t.unreadByCustomer)
    .slice(0, 6);
  for (const t of repliedTickets) {
    const derivedId = `derived:support:${t.id}:${t.messageCount}`;
    items.push({
      id: derivedId,
      source: 'derived',
      category: 'support',
      severity: 'info',
      titleBn: `সাপোর্ট উত্তর এসেছে: ${t.subject}`,
      titleEn: `Support reply received: ${t.subject}`,
      bodyBn: t.lastMessagePreview || 'আপনার সাপোর্ট টিকেটে নতুন উত্তর যোগ হয়েছে।',
      bodyEn: t.lastMessagePreview || 'A new reply has been posted to your support ticket.',
      targetTab: 'support',
      actionLabelBn: 'টিকেট খুলুন',
      actionLabelEn: 'Open Ticket',
      timestampMs: getRecordTimeMs(t.updatedAt ?? t.createdAt, 0),
      isRead: params.readDerivedIds.has(derivedId),
    });
  }

  // 7. Real active system announcements
  for (const a of params.announcements.slice(0, 5)) {
    const derivedId = `derived:announcement:${a.id}`;
    items.push({
      id: derivedId,
      source: 'derived',
      category: 'announcement',
      severity: a.type === 'warning' || a.type === 'urgent' ? 'warning' : 'info',
      titleBn: a.titleBn || 'সিস্টেম ঘোষণা',
      titleEn: a.titleEn || a.titleBn || 'System announcement',
      bodyBn: a.bodyBn || '',
      bodyEn: a.bodyEn || a.bodyBn || '',
      targetTab: 'dashboard',
      actionLabelBn: 'ড্যাশবোর্ড',
      actionLabelEn: 'Dashboard',
      timestampMs: getRecordTimeMs(a.createdAt, 0),
      isRead: params.readDerivedIds.has(derivedId),
    });
  }

  return items.sort((a, b) => b.timestampMs - a.timestampMs);
}

// =============================================================================
// History & Reports Filtering, Real Summary Metrics & Filtered CSV Export
// =============================================================================

export type HistoryDatePreset = 'all' | 'today' | '7d' | '30d' | 'custom';
export type HistoryStatusFilter = 'all' | 'queued' | 'sent' | 'delivered' | 'failed';

export interface HistoryFilterCriteria {
  datePreset: HistoryDatePreset;
  fromDate?: string; // YYYY-MM-DD
  toDate?: string; // YYYY-MM-DD
  status: HistoryStatusFilter;
  query: string;
  nowMs?: number;
}

export interface HistoryReportSummary {
  totalMessages: number;
  sent: number;
  delivered: number;
  failed: number;
  pending: number;
  totalParts: number;
}

function startOfDayLocalMs(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function parseYmdStartMs(ymd?: string): number | null {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd.trim())) return null;
  const [y, m, d] = ymd.trim().split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

function parseYmdEndMs(ymd?: string): number | null {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd.trim())) return null;
  const [y, m, d] = ymd.trim().split('-').map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
}

export function filterMerchantSmsMessages(
  messages: SmsMessageRecord[],
  criteria: HistoryFilterCriteria
): SmsMessageRecord[] {
  const nowMs = criteria.nowMs ?? Date.now();
  const q = criteria.query.trim().toLowerCase();

  let minMs: number | null = null;
  let maxMs: number | null = null;

  if (criteria.datePreset === 'today') {
    minMs = startOfDayLocalMs(nowMs);
  } else if (criteria.datePreset === '7d') {
    minMs = startOfDayLocalMs(nowMs) - 6 * 24 * 60 * 60 * 1000;
  } else if (criteria.datePreset === '30d') {
    minMs = startOfDayLocalMs(nowMs) - 29 * 24 * 60 * 60 * 1000;
  } else if (criteria.datePreset === 'custom') {
    minMs = parseYmdStartMs(criteria.fromDate);
    maxMs = parseYmdEndMs(criteria.toDate);
  }

  return messages.filter((m) => {
    const tsMs = getRecordTimeMs(m.createdAt, 0);
    if (minMs !== null && tsMs < minMs) return false;
    if (maxMs !== null && tsMs > maxMs) return false;

    if (criteria.status !== 'all') {
      if (criteria.status === 'queued') {
        const st = m.status as string;
        if (st !== 'pending' && st !== 'queued' && st !== 'claimed') {
          return false;
        }
      } else if (m.status !== criteria.status) {
        return false;
      }
    }

    if (q) {
      const haystack = [
        m.recipient,
        m.text,
        m.websiteName ?? '',
        m.campaignName ?? '',
        m.failureReason ?? '',
        m.id,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });
}

export function summarizeFilteredSmsMessages(messages: SmsMessageRecord[]): HistoryReportSummary {
  let sent = 0;
  let delivered = 0;
  let failed = 0;
  let pending = 0;
  let totalParts = 0;

  for (const m of messages) {
    const parts = typeof m.parts === 'number' && Number.isFinite(m.parts) && m.parts > 0 ? m.parts : 1;
    totalParts += parts;

    if (m.status === 'delivered') {
      delivered += 1;
      sent += 1;
    } else if (m.status === 'sent') {
      sent += 1;
    } else if (m.status === 'failed') {
      failed += 1;
    } else {
      pending += 1;
    }
  }

  return {
    totalMessages: messages.length,
    sent,
    delivered,
    failed,
    pending,
    totalParts,
  };
}

export function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const formulaSafe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

export function buildFilteredSmsCsv(messages: SmsMessageRecord[]): string {
  const headers = [
    'Date',
    'Recipient',
    'Status',
    'Parts',
    'Encoding',
    'Source',
    'Website',
    'Campaign',
    'Message',
  ];
  const rows = messages.map((m) => {
    const ms = getRecordTimeMs(m.createdAt, 0);
    const iso = ms > 0 ? new Date(ms).toISOString() : '';
    return [
      iso,
      m.recipient,
      m.status,
      m.parts || 1,
      m.encoding || 'gsm',
      m.source || 'panel',
      m.websiteName || '',
      m.campaignName || '',
      m.text,
    ]
      .map(escapeCsvCell)
      .join(',');
  });
  return [headers.join(','), ...rows].join('\r\n');
}

// =============================================================================
// Ledger Financial Statement Summary & CSV Export
// =============================================================================

export interface MerchantLedgerLastRecharge {
  smsAmount: number;
  amountBdt: number | null;
  timestampMs: number;
  label: string;
}

export interface MerchantLedgerSummary {
  currentBalance: number;
  totalCredits: number;
  totalDebits: number;
  creditCount: number;
  debitCount: number;
  lastRecharge: MerchantLedgerLastRecharge | null;
}

export function computeMerchantLedgerSummary(params: {
  currentBalance: number;
  ledger: LedgerEntry[];
  purchases: PurchaseRecord[];
}): MerchantLedgerSummary {
  let totalCredits = 0;
  let totalDebits = 0;
  let creditCount = 0;
  let debitCount = 0;

  for (const entry of params.ledger) {
    const amt = typeof entry.amount === 'number' && Number.isFinite(entry.amount) ? Math.abs(entry.amount) : 0;
    if (entry.type === 'credit') {
      totalCredits += amt;
      creditCount += 1;
    } else if (entry.type === 'debit') {
      totalDebits += amt;
      debitCount += 1;
    }
  }

  let lastRecharge: MerchantLedgerLastRecharge | null = null;
  const paidPurchases = params.purchases
    .filter((p) => p.status === 'paid')
    .sort(
      (a, b) =>
        getRecordTimeMs(b.paidAt ?? b.createdAt, 0) - getRecordTimeMs(a.paidAt ?? a.createdAt, 0)
    );

  if (paidPurchases.length > 0) {
    const latest = paidPurchases[0];
    lastRecharge = {
      smsAmount: latest.smsCount,
      amountBdt: latest.amountBdt,
      timestampMs: getRecordTimeMs(latest.paidAt ?? latest.createdAt, 0),
      label: latest.planName || (latest.type === 'topup' ? 'Top-up' : 'Plan'),
    };
  } else {
    const creditEntries = params.ledger
      .filter((e) => e.type === 'credit')
      .sort((a, b) => getRecordTimeMs(b.createdAt, 0) - getRecordTimeMs(a.createdAt, 0));
    if (creditEntries.length > 0) {
      const latestCredit = creditEntries[0];
      lastRecharge = {
        smsAmount: Math.abs(latestCredit.amount),
        amountBdt: null,
        timestampMs: getRecordTimeMs(latestCredit.createdAt, 0),
        label: latestCredit.reason || 'Credit',
      };
    }
  }

  return {
    currentBalance: Math.max(0, Number(params.currentBalance) || 0),
    totalCredits,
    totalDebits,
    creditCount,
    debitCount,
    lastRecharge,
  };
}

export function buildMerchantLedgerCsv(ledger: LedgerEntry[]): string {
  const headers = ['Date', 'Type', 'Amount (SMS)', 'Balance After', 'Reason'];
  const rows = ledger.map((e) => {
    const ms = getRecordTimeMs(e.createdAt, 0);
    const iso = ms > 0 ? new Date(ms).toISOString() : '';
    return [
      iso,
      e.type,
      e.type === 'credit' ? `+${e.amount}` : `-${e.amount}`,
      e.balanceAfter,
      e.reason,
    ]
      .map(escapeCsvCell)
      .join(',');
  });
  return [headers.join(','), ...rows].join('\r\n');
}
