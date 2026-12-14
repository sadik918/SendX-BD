import { analyzeSmsText } from './smsUtils';
import { canonicalizeBdPhone } from './paymentApiRules';
import { getStatusLabelBn, type ExtendedSmsStatus } from './gatewayRules';

// =============================================================================
// 1. Contacts & CSV Import / Safe Export
// =============================================================================

export interface BasicContactInfo {
  id: string;
  name: string;
  phone: string;
  groupIds: string[];
  optedOut: boolean;
}

export interface BasicContactGroupInfo {
  id: string;
  name: string;
}

export function normalizeContactPhone(raw: string): { valid: boolean; normalized: string } {
  return canonicalizeBdPhone(raw);
}

export function checkContactDuplicate(
  contacts: Pick<BasicContactInfo, 'id' | 'name' | 'phone'>[],
  canonicalPhone: string,
  excludeContactId?: string
): { duplicate: boolean; existingContact?: Pick<BasicContactInfo, 'id' | 'name' | 'phone'> } {
  const match = contacts.find(
    (c) => c.id !== excludeContactId && normalizeContactPhone(c.phone).normalized === canonicalPhone
  );
  if (match) {
    return { duplicate: true, existingContact: match };
  }
  return { duplicate: false };
}

function parseCsvLines(rawCsv: string): string[][] {
  const cleaned = rawCsv.replace(/^\uFEFF/, ''); // Strip UTF-8 BOM
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell !== '')) rows.push(row);
  }

  return rows;
}

export interface CsvImportValidRow {
  rowNumber: number;
  name: string;
  phone: string;
}

export interface CsvImportRejectedRow {
  rowNumber: number;
  name: string;
  rawPhone: string;
  reasonBn: string;
  reasonEn?: string;
}

export interface CsvImportPreview {
  validRows: CsvImportValidRow[];
  duplicateRows: CsvImportRejectedRow[];
  invalidRows: CsvImportRejectedRow[];
  totalDataRows: number;
}

export function buildContactsCsvTemplate(): string {
  return 'name,number\nRahim Uddin,01712345678\nKarim Hossain,01812345678\n';
}

export function parseContactsCsv(
  rawCsv: string,
  existingContacts: Pick<BasicContactInfo, 'id' | 'name' | 'phone'>[],
  maxRows: number = 1000
): CsvImportPreview {
  const rows = parseCsvLines(rawCsv);
  if (rows.length === 0) {
    return { validRows: [], duplicateRows: [], invalidRows: [], totalDataRows: 0 };
  }

  // Detect optional header row
  const firstCell = (rows[0][0] || '').toLowerCase();
  const secondCell = (rows[0][1] || '').toLowerCase();
  const hasHeader =
    ['name', 'নাম', 'contact_name'].includes(firstCell) ||
    ['number', 'phone', 'mobile', 'নম্বর', 'মোবাইল'].includes(secondCell);

  const dataRows = hasHeader ? rows.slice(1) : rows;
  const limitedRows = dataRows.slice(0, maxRows);

  const existingByPhone = new Map<string, string>();
  for (const c of existingContacts) {
    const norm = normalizeContactPhone(c.phone);
    if (norm.valid) existingByPhone.set(norm.normalized, c.name);
  }

  const seenInFile = new Map<string, string>();
  const validRows: CsvImportValidRow[] = [];
  const duplicateRows: CsvImportRejectedRow[] = [];
  const invalidRows: CsvImportRejectedRow[] = [];

  limitedRows.forEach((cols, idx) => {
    const rowNumber = hasHeader ? idx + 2 : idx + 1;
    const rawName = (cols[0] ?? '').trim().slice(0, 80);
    const rawPhone = (cols[1] ?? '').trim();

    if (!rawName) {
      invalidRows.push({
        rowNumber,
        name: rawName || '—',
        rawPhone: rawPhone || '—',
        reasonBn: 'নাম খালি রয়েছে।',
        reasonEn: 'Name is empty.',
      });
      return;
    }

    const phoneCheck = normalizeContactPhone(rawPhone);
    if (!phoneCheck.valid) {
      invalidRows.push({
        rowNumber,
        name: rawName,
        rawPhone: rawPhone || '—',
        reasonBn: 'অবৈধ বাংলাদেশী মোবাইল নম্বর।',
        reasonEn: 'Invalid Bangladeshi mobile number.',
      });
      return;
    }

    const existingName = existingByPhone.get(phoneCheck.normalized);
    if (existingName) {
      duplicateRows.push({
        rowNumber,
        name: rawName,
        rawPhone: phoneCheck.normalized,
        reasonBn: `ইতিমধ্যে অ্যাকাউন্টে সংরক্ষিত (${existingName})।`,
        reasonEn: `Already saved in account (${existingName}).`,
      });
      return;
    }

    const fileDupName = seenInFile.get(phoneCheck.normalized);
    if (fileDupName) {
      duplicateRows.push({
        rowNumber,
        name: rawName,
        rawPhone: phoneCheck.normalized,
        reasonBn: `CSV ফাইলের ভেতরেই ডুপ্লিকেট (${fileDupName})।`,
        reasonEn: `Duplicate inside CSV file (${fileDupName}).`,
      });
      return;
    }

    seenInFile.set(phoneCheck.normalized, rawName);
    validRows.push({
      rowNumber,
      name: rawName,
      phone: phoneCheck.normalized,
    });
  });

  return {
    validRows,
    duplicateRows,
    invalidRows,
    totalDataRows: limitedRows.length,
  };
}

/**
 * Neutralizes spreadsheet CSV formula injection (=, +, -, @, tab, CR) and quotes safely.
 */
export function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  const escaped = safe.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function exportContactsToCsv(
  contacts: BasicContactInfo[],
  groups: BasicContactGroupInfo[]
): string {
  const groupNameMap = new Map(groups.map((g) => [g.id, g.name]));
  const header = ['name', 'number', 'groups', 'opted_out'];
  const lines = [header.map(sanitizeCsvCell).join(',')];

  for (const c of contacts) {
    const groupNames = (c.groupIds || [])
      .map((gid) => groupNameMap.get(gid))
      .filter((n): n is string => Boolean(n))
      .join('; ');
    lines.push(
      [
        c.name,
        c.phone,
        groupNames,
        c.optedOut ? 'হ্যাঁ (SMS পাঠাবেন না)' : 'না',
      ]
        .map(sanitizeCsvCell)
        .join(',')
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export interface CsvExportMessageRow {
  createdAtIso: string;
  recipient: string;
  text: string;
  parts: number;
  status: ExtendedSmsStatus;
  failureReason?: string | null;
  websiteName?: string | null;
}

export function exportMessagesToCsv(rows: CsvExportMessageRow[]): string {
  const header = ['date', 'recipient', 'text', 'parts', 'status', 'website', 'failure_reason'];
  const lines = [header.map(sanitizeCsvCell).join(',')];

  for (const r of rows) {
    lines.push(
      [
        r.createdAtIso,
        r.recipient,
        r.text,
        r.parts,
        getStatusLabelBn(r.status),
        r.websiteName || '',
        r.failureReason || '',
      ]
        .map(sanitizeCsvCell)
        .join(',')
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export interface CsvExportLedgerRow {
  createdAtIso: string;
  type: 'credit' | 'debit';
  amount: number;
  balanceAfter: number;
  reason: string;
}

export function exportLedgerToCsv(rows: CsvExportLedgerRow[]): string {
  const header = ['date', 'type', 'amount_sms', 'balance_after', 'reason'];
  const lines = [header.map(sanitizeCsvCell).join(',')];

  for (const r of rows) {
    lines.push(
      [
        r.createdAtIso,
        r.type === 'credit' ? 'ক্রেডিট (+)' : 'ডেবিট (-)',
        r.amount,
        r.balanceAfter,
        r.reason,
      ]
        .map(sanitizeCsvCell)
        .join(',')
    );
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

// =============================================================================
// 2. Templates & Variable Substitution
// =============================================================================

export function substituteTemplateVariables(
  body: string,
  vars: { name?: string | null; number?: string | null }
): string {
  const cleanName = (vars.name ?? '').trim();
  const cleanNumber = (vars.number ?? '').trim();
  return body
    .replace(/\{name\}/gi, cleanName || cleanNumber)
    .replace(/\{number\}/gi, cleanNumber);
}

export function analyzeTemplatePreview(
  body: string,
  sampleContact?: { name?: string; number?: string } | null
) {
  const probeRendered = substituteTemplateVariables(body, {
    name: 'Customer',
    number: '01700000000',
  }).trim();
  const baseEncoding = analyzeSmsText(probeRendered).encoding;
  const defaultSampleName = baseEncoding === 'unicode' ? 'রহিম উদ্দিন' : 'Rahim Uddin';
  const sampleName = sampleContact?.name?.trim() || defaultSampleName;
  const sampleNumber = sampleContact?.number?.trim() || '01712345678';
  const rendered = substituteTemplateVariables(body, {
    name: sampleName,
    number: sampleNumber,
  }).trim();
  const analysis = analyzeSmsText(rendered);
  return {
    rendered,
    sampleName,
    sampleNumber,
    ...analysis,
  };
}

// =============================================================================
// 3. Campaigns, Opt-Out Exclusion & Asia/Dhaka Scheduling
// =============================================================================

export const DHAKA_UTC_OFFSET_MS = 6 * 60 * 60 * 1000;
export const MAX_CAMPAIGN_RECIPIENTS = 500;

export interface CampaignPreparedRecipient {
  phone: string;
  name: string;
  contactId: string | null;
  renderedText: string;
  encoding: 'gsm' | 'unicode';
  charCount: number;
  parts: number;
}

export interface CampaignPreparationSummary {
  valid: boolean;
  errorBn: string | null;
  perRecipient: CampaignPreparedRecipient[];
  uniqueValidCount: number;
  duplicatesRemoved: number;
  optedOutExcludedCount: number;
  optedOutContacts: Array<{ name: string; phone: string }>;
  invalidNumbers: string[];
  totalParts: number;
}

export function parsePastedPhoneTokens(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function prepareCampaignRecipients(params: {
  selectedContacts: BasicContactInfo[];
  pastedNumbersText: string;
  allAccountContacts: BasicContactInfo[];
  messageBody: string;
}): CampaignPreparationSummary {
  const trimmedTemplate = params.messageBody.trim();
  if (!trimmedTemplate) {
    return {
      valid: false,
      errorBn: 'ক্যাম্পেইনের SMS বার্তা লিখুন।',
      perRecipient: [],
      uniqueValidCount: 0,
      duplicatesRemoved: 0,
      optedOutExcludedCount: 0,
      optedOutContacts: [],
      invalidNumbers: [],
      totalParts: 0,
    };
  }

  const contactByPhone = new Map<string, BasicContactInfo>();
  for (const c of params.allAccountContacts) {
    const norm = normalizeContactPhone(c.phone);
    if (norm.valid) {
      contactByPhone.set(norm.normalized, { ...c, phone: norm.normalized });
    }
  }

  // Merge selected contacts + pasted numbers while tracking deduplication
  const candidateEntries: Array<{ phone: string; contact: BasicContactInfo | null }> = [];
  const invalidNumbers: string[] = [];

  for (const c of params.selectedContacts) {
    const norm = normalizeContactPhone(c.phone);
    if (norm.valid) {
      candidateEntries.push({ phone: norm.normalized, contact: { ...c, phone: norm.normalized } });
    }
  }

  for (const token of parsePastedPhoneTokens(params.pastedNumbersText)) {
    const norm = normalizeContactPhone(token);
    if (!norm.valid) {
      invalidNumbers.push(token);
      continue;
    }
    const matched = contactByPhone.get(norm.normalized) ?? null;
    candidateEntries.push({ phone: norm.normalized, contact: matched });
  }

  const seenPhones = new Set<string>();
  const optedOutContacts: Array<{ name: string; phone: string }> = [];
  const perRecipient: CampaignPreparedRecipient[] = [];
  let duplicatesRemoved = 0;

  for (const entry of candidateEntries) {
    if (seenPhones.has(entry.phone)) {
      duplicatesRemoved += 1;
      continue;
    }
    seenPhones.add(entry.phone);

    if (entry.contact?.optedOut) {
      optedOutContacts.push({ name: entry.contact.name, phone: entry.phone });
      continue;
    }

    const contactName = entry.contact?.name || '';
    const rendered = substituteTemplateVariables(trimmedTemplate, {
      name: contactName,
      number: entry.phone,
    }).trim();

    if (!rendered || rendered.length > 1000) {
      return {
        valid: false,
        errorBn: 'ক্যাম্পেইন বার্তাটি ১ থেকে ১০০০ অক্ষরের মধ্যে হতে হবে।',
        perRecipient: [],
        uniqueValidCount: 0,
        duplicatesRemoved,
        optedOutExcludedCount: optedOutContacts.length,
        optedOutContacts,
        invalidNumbers,
        totalParts: 0,
      };
    }

    const analysis = analyzeSmsText(rendered);
    if (analysis.parts <= 0 || analysis.parts > 20) {
      return {
        valid: false,
        errorBn: 'প্রতিটি SMS সর্বোচ্চ ২০ পার্টের মধ্যে হতে হবে।',
        perRecipient: [],
        uniqueValidCount: 0,
        duplicatesRemoved,
        optedOutExcludedCount: optedOutContacts.length,
        optedOutContacts,
        invalidNumbers,
        totalParts: 0,
      };
    }

    perRecipient.push({
      phone: entry.phone,
      name: contactName,
      contactId: entry.contact?.id ?? null,
      renderedText: rendered,
      encoding: analysis.encoding,
      charCount: analysis.charCount,
      parts: analysis.parts,
    });
  }

  if (perRecipient.length > MAX_CAMPAIGN_RECIPIENTS) {
    return {
      valid: false,
      errorBn: `একটি ক্যাম্পেইনে সর্বোচ্চ ${MAX_CAMPAIGN_RECIPIENTS} জন প্রাপক যুক্ত করা যাবে।`,
      perRecipient: [],
      uniqueValidCount: perRecipient.length,
      duplicatesRemoved,
      optedOutExcludedCount: optedOutContacts.length,
      optedOutContacts,
      invalidNumbers,
      totalParts: 0,
    };
  }

  const totalParts = perRecipient.reduce((sum, r) => sum + r.parts, 0);
  if (perRecipient.length === 0) {
    return {
      valid: false,
      errorBn:
        optedOutContacts.length > 0
          ? 'নির্বাচিত সব প্রাপকই "SMS পাঠাবেন না" তালিকায় রয়েছেন।'
          : invalidNumbers.length > 0
            ? 'সঠিক বাংলাদেশী নম্বর নির্বাচন বা পেস্ট করুন।'
            : 'কমপক্ষে ১ জন প্রাপক নির্বাচন করুন।',
      perRecipient: [],
      uniqueValidCount: 0,
      duplicatesRemoved,
      optedOutExcludedCount: optedOutContacts.length,
      optedOutContacts,
      invalidNumbers,
      totalParts: 0,
    };
  }

  return {
    valid: true,
    errorBn: null,
    perRecipient,
    uniqueValidCount: perRecipient.length,
    duplicatesRemoved,
    optedOutExcludedCount: optedOutContacts.length,
    optedOutContacts,
    invalidNumbers,
    totalParts,
  };
}

export function computeCampaignBalancePlan(params: {
  currentBalance: number;
  previousReservedParts: number;
  nextTotalParts: number;
  singleUserMode: boolean;
}): {
  allowed: boolean;
  balanceDelta: number;
  balanceAfter: number;
  reasonBn: string | null;
} {
  if (params.singleUserMode) {
    return {
      allowed: true,
      balanceDelta: 0,
      balanceAfter: params.currentBalance,
      reasonBn: null,
    };
  }

  const balanceDelta = params.nextTotalParts - Math.max(0, params.previousReservedParts);
  if (balanceDelta > 0 && params.currentBalance < balanceDelta) {
    return {
      allowed: false,
      balanceDelta,
      balanceAfter: params.currentBalance,
      reasonBn: `পর্যাপ্ত SMS ব্যালেন্স নেই। অতিরিক্ত ${balanceDelta} SMS প্রয়োজন, কিন্তু আপনার ব্যালেন্স ${params.currentBalance} SMS।`,
    };
  }

  return {
    allowed: true,
    balanceDelta,
    balanceAfter: params.currentBalance - balanceDelta,
    reasonBn: null,
  };
}

/**
 * Parses YYYY-MM-DD + HH:mm interpreted strictly in Asia/Dhaka (UTC+6) into UTC milliseconds.
 */
export function parseDhakaDateTimeToUtcMs(dateStr: string, timeStr: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) return null;
  if (!/^\d{2}:\d{2}$/.test(timeStr.trim())) return null;
  const [year, month, day] = dateStr.trim().split('-').map(Number);
  const [hour, minute] = timeStr.trim().split(':').map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;

  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0, 0) - DHAKA_UTC_OFFSET_MS;
  // Validate overflow (e.g. Feb 30)
  const check = new Date(utcGuess + DHAKA_UTC_OFFSET_MS);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return utcGuess;
}

export function formatDhakaDateTimeBn(utcMs: number | null): string {
  if (!utcMs || !Number.isFinite(utcMs)) return '—';
  const formatted = new Intl.DateTimeFormat('bn-BD', {
    timeZone: 'Asia/Dhaka',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(utcMs));
  return `${formatted} (বাংলাদেশ সময়)`;
}

export function formatDhakaDateTimeEn(utcMs: number | null): string {
  if (!utcMs || !Number.isFinite(utcMs)) return '—';
  const formatted = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Dhaka',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(utcMs));
  return `${formatted} (Bangladesh Time)`;
}

export function getDefaultDhakaScheduleInputs(nowMs: number = Date.now()): {
  dateStr: string;
  timeStr: string;
} {
  const targetDhaka = new Date(nowMs + 30 * 60 * 1000 + DHAKA_UTC_OFFSET_MS);
  const y = targetDhaka.getUTCFullYear();
  const m = String(targetDhaka.getUTCMonth() + 1).padStart(2, '0');
  const d = String(targetDhaka.getUTCDate()).padStart(2, '0');
  const hh = String(targetDhaka.getUTCHours()).padStart(2, '0');
  const mm = String(targetDhaka.getUTCMinutes()).padStart(2, '0');
  return { dateStr: `${y}-${m}-${d}`, timeStr: `${hh}:${mm}` };
}

export function validateScheduleFutureMs(
  scheduledAtMs: number | null,
  nowMs: number = Date.now()
): { valid: boolean; reasonBn: string | null } {
  if (!scheduledAtMs || !Number.isFinite(scheduledAtMs)) {
    return { valid: false, reasonBn: 'সঠিক তারিখ ও সময় নির্বাচন করুন।' };
  }
  if (scheduledAtMs <= nowMs + 60 * 1000) {
    return {
      valid: false,
      reasonBn: 'শিডিউল করা সময় বর্তমান সময়ের কমপক্ষে ২ মিনিট পরের হতে হবে (বাংলাদেশ সময়)।',
    };
  }
  return { valid: true, reasonBn: null };
}

export type CampaignStatusType =
  | 'scheduled'
  | 'pending_approval'
  | 'reduced_pending_confirm'
  | 'rejected'
  | 'queuing'
  | 'running'
  | 'completed'
  | 'cancelled'
  | 'failed_to_queue';

export function getCampaignStatusLabelBn(status: CampaignStatusType): string {
  switch (status) {
    case 'scheduled':
      return 'নির্ধারিত (শিডিউলড)';
    case 'pending_approval':
      return 'অনুমোদনের জন্য অপেক্ষমাণ';
    case 'reduced_pending_confirm':
      return 'কম প্রাপকে নিশ্চিতকরণ বাকি';
    case 'rejected':
      return 'প্রত্যাখ্যাত';
    case 'queuing':
      return 'কিউ হচ্ছে';
    case 'running':
      return 'চলমান';
    case 'completed':
      return 'সম্পন্ন';
    case 'cancelled':
      return 'বাতিল';
    case 'failed_to_queue':
      return 'কিউ ব্যর্থ';
  }
}

export function getCampaignStatusLabelEn(status: CampaignStatusType): string {
  switch (status) {
    case 'scheduled':
      return 'Scheduled';
    case 'pending_approval':
      return 'Pending Approval';
    case 'reduced_pending_confirm':
      return 'Reduced Batch Pending';
    case 'rejected':
      return 'Rejected';
    case 'queuing':
      return 'Queuing';
    case 'running':
      return 'Running';
    case 'completed':
      return 'Completed';
    case 'cancelled':
      return 'Cancelled';
    case 'failed_to_queue':
      return 'Queue Failed';
  }
}

export function summarizeCampaignProgressFromMessages(
  messages: Array<{ status: ExtendedSmsStatus }>,
  currentStatus: CampaignStatusType
): {
  totalRecipients: number;
  pendingCount: number;
  sentCount: number;
  deliveredCount: number;
  failedCount: number;
  nextStatus: CampaignStatusType;
} {
  if (currentStatus === 'scheduled' || currentStatus === 'cancelled' || currentStatus === 'failed_to_queue') {
    return {
      totalRecipients: messages.length,
      pendingCount: 0,
      sentCount: 0,
      deliveredCount: 0,
      failedCount: 0,
      nextStatus: currentStatus,
    };
  }

  let pendingCount = 0;
  let sentCount = 0;
  let deliveredCount = 0;
  let failedCount = 0;

  for (const m of messages) {
    if (m.status === 'pending' || m.status === 'claimed') {
      pendingCount += 1;
    } else if (m.status === 'sent') {
      sentCount += 1;
    } else if (m.status === 'delivered') {
      sentCount += 1;
      deliveredCount += 1;
    } else if (m.status === 'failed') {
      failedCount += 1;
    }
  }

  const nextStatus: CampaignStatusType =
    messages.length > 0 && pendingCount === 0 ? 'completed' : 'running';

  return {
    totalRecipients: messages.length,
    pendingCount,
    sentCount,
    deliveredCount,
    failedCount,
    nextStatus,
  };
}

// =============================================================================
// 4. Owner Alerts (7 Conditions, 1 Active Alert Per Condition Key Until Cleared)
// =============================================================================

export type OwnerAlertType =
  | 'gateway_offline'
  | 'sim_bundle_low'
  | 'sold_exceeds_stock'
  | 'failure_spike'
  | 'payment_mismatch'
  | 'licence_expiring'
  | 'campaign_queue_failed'
  | 'invalid_rate_spike'
  | 'support_ticket'
  | 'campaign_approval_pending';

export type OwnerAlertSeverity = 'critical' | 'warning';

export type OwnerAlertTargetTab =
  | 'gateway'
  | 'simstock'
  | 'reports'
  | 'payments'
  | 'licences'
  | 'owner_campaigns'
  | 'abuse'
  | 'support'
  | 'customers';

export interface EvaluatedOwnerAlertCondition {
  conditionKey: string;
  type: OwnerAlertType;
  severity: OwnerAlertSeverity;
  titleBn: string;
  messageBn: string;
  targetTab: OwnerAlertTargetTab;
}

export interface OwnerAlertEvalInput {
  nowMs: number;
  editionMode: 'provider' | 'single_user';
  offlineMinutesThreshold: number;
  failureSpikePerHourThreshold: number;
  licenceExpiryWarningDays: number;
  simThresholds: {
    thresholdHigh: number;
    thresholdMedium: number;
    thresholdLow: number;
  };
  devices: Array<{
    uid: string;
    deviceName: string;
    status: 'active' | 'disconnected' | 'blocked';
    lastSeenAtMs: number | null;
    sims: Array<{ bundleRemaining: number }>;
  }>;
  totalCreditsSold: number;
  manualSimStockRemaining: number | null;
  recentMessagesLastHour: Array<{ status: ExtendedSmsStatus }>;
  mismatchPurchases: Array<{
    id: string;
    reference: string;
    userName: string;
    amountBdt: number;
    paidAmountBdt: number | null;
  }>;
  licences: Array<{
    id: string;
    buyerName: string;
    boundDomain: string;
    status: 'active' | 'revoked';
    isLifetime: boolean;
    expiresAtMs: number | null;
  }>;
  failedScheduledCampaigns: Array<{
    id: string;
    name: string;
    failureReason: string | null;
  }>;
}

export function evaluateOwnerAlertConditions(
  input: OwnerAlertEvalInput
): EvaluatedOwnerAlertCondition[] {
  const results: EvaluatedOwnerAlertCondition[] = [];
  const offlineMsLimit = Math.max(1, input.offlineMinutesThreshold) * 60 * 1000;

  // 1 & 2. Gateway phone offline > 15 min AND SIM bundle low / 0
  for (const d of input.devices) {
    if (d.status !== 'active') continue;
    if (d.lastSeenAtMs !== null && input.nowMs - d.lastSeenAtMs > offlineMsLimit) {
      const mins = Math.floor((input.nowMs - d.lastSeenAtMs) / 60_000);
      results.push({
        conditionKey: `gateway_offline_${d.uid}`,
        type: 'gateway_offline',
        severity: 'critical',
        titleBn: 'গেটওয়ে ফোন অফলাইন',
        messageBn: `${d.deviceName} ফোনটি ${mins} মিনিট ধরে অফলাইন আছে। SMS কিউ আটকে থাকতে পারে।`,
        targetTab: 'gateway',
      });
    }

    if (d.sims.length > 0) {
      const bundleRem = d.sims.reduce((sum, s) => sum + Math.max(0, s.bundleRemaining || 0), 0);
      if (bundleRem <= 0) {
        results.push({
          conditionKey: `bundle_low_${d.uid}`,
          type: 'sim_bundle_low',
          severity: 'critical',
          titleBn: 'SIM বান্ডেল শেষ (0 SMS)',
          messageBn: `${d.deviceName}: SIM বান্ডেল 0 SMS-এ নেমে এসেছে। দ্রুত রিচার্জ করুন।`,
          targetTab: 'gateway',
        });
      } else if (bundleRem <= input.simThresholds.thresholdHigh) {
        results.push({
          conditionKey: `bundle_low_${d.uid}`,
          type: 'sim_bundle_low',
          severity: bundleRem <= input.simThresholds.thresholdLow ? 'critical' : 'warning',
          titleBn: 'SIM বান্ডেল সতর্কতা',
          messageBn: `${d.deviceName}: অবশিষ্ট SIM বান্ডেল মাত্র ${bundleRem} SMS।`,
          targetTab: 'gateway',
        });
      }
    }
  }

  // 3. Sold credits > Phone-synced SIM bundle remaining (Provider mode)
  if (
    input.editionMode === 'provider' &&
    input.manualSimStockRemaining !== null &&
    input.totalCreditsSold > input.manualSimStockRemaining
  ) {
    const deficit = input.totalCreditsSold - input.manualSimStockRemaining;
    results.push({
      conditionKey: 'sold_exceeds_stock',
      type: 'sold_exceeds_stock',
      severity: 'critical',
      titleBn: 'বিক্রি করা ক্রেডিট স্টকের চেয়ে বেশি',
      messageBn: `গ্রাহকদের দেওয়া ক্রেডিট (${input.totalCreditsSold}) ফোনে অবশিষ্ট SIM বান্ডেলের (${input.manualSimStockRemaining}) চেয়ে ${deficit} SMS বেশি।`,
      targetTab: 'simstock',
    });
  }

  // 4. High failure spike in last 1 hour
  const failedLastHour = input.recentMessagesLastHour.filter((m) => m.status === 'failed').length;
  if (failedLastHour >= Math.max(1, input.failureSpikePerHourThreshold)) {
    results.push({
      conditionKey: 'failure_spike_1h',
      type: 'failure_spike',
      severity: 'critical',
      titleBn: 'SMS ব্যর্থতার হার হঠাৎ বেড়েছে',
      messageBn: `গত ১ ঘণ্টায় ${failedLastHour}টি SMS ব্যর্থ হয়েছে। গেটওয়ে ফোন ও SIM নেটওয়ার্ক পরীক্ষা করুন।`,
      targetTab: 'reports',
    });
  }

  // 5. Payment amount mismatch
  for (const p of input.mismatchPurchases) {
    results.push({
      conditionKey: `payment_mismatch_${p.id}`,
      type: 'payment_mismatch',
      severity: 'critical',
      titleBn: 'পেমেন্ট পরিমাণ মেলেনি',
      messageBn: `রেফারেন্স ${p.reference} (${p.userName}): নির্ধারিত ৳${p.amountBdt}, প্রাপ্ত ৳${p.paidAmountBdt ?? 0}।`,
      targetTab: 'payments',
    });
  }

  // 6. Licence expiring within 7 days
  const warnWindowMs = Math.max(1, input.licenceExpiryWarningDays) * 24 * 60 * 60 * 1000;
  for (const lic of input.licences) {
    if (lic.status !== 'active' || lic.isLifetime || lic.expiresAtMs === null) continue;
    const remMs = lic.expiresAtMs - input.nowMs;
    if (remMs > 0 && remMs <= warnWindowMs) {
      const daysLeft = Math.max(1, Math.ceil(remMs / (24 * 60 * 60 * 1000)));
      results.push({
        conditionKey: `licence_expiring_${lic.id}`,
        type: 'licence_expiring',
        severity: 'warning',
        titleBn: 'লাইসেন্সের মেয়াদ শীঘ্রই শেষ হবে',
        messageBn: `${lic.buyerName} (${lic.boundDomain})-এর লাইসেন্সের মেয়াদ আর ${daysLeft} দিন বাকি।`,
        targetTab: 'licences',
      });
    }
  }

  // 7. Scheduled campaign failed to queue
  for (const camp of input.failedScheduledCampaigns) {
    results.push({
      conditionKey: `campaign_queue_fail_${camp.id}`,
      type: 'campaign_queue_failed',
      severity: 'warning',
      titleBn: 'শিডিউল করা ক্যাম্পেইন কিউ ব্যর্থ',
      messageBn: `"${camp.name}" ক্যাম্পেইনটি কিউ করা যায়নি${camp.failureReason ? `: ${camp.failureReason}` : '।' }`,
      targetTab: input.editionMode === 'single_user' ? 'owner_campaigns' : 'reports',
    });
  }

  return results;
}

// =============================================================================
// 5. Analytics Aggregation (True Figures Only — Today / 7d / 30d)
// =============================================================================

export type AnalyticsRange = 'today' | '7d' | '30d';

export interface AnalyticsDailyBucket {
  dateKey: string;
  labelBn: string;
  sentOrDelivered: number;
  failed: number;
  revenueBdt: number;
}

export interface TopCustomerVolume {
  userId: string;
  userName: string;
  totalMessages: number;
  totalParts: number;
}

export interface AnalyticsSummaryResult {
  range: AnalyticsRange;
  totalMessages: number;
  sentCount: number;
  deliveredCount: number;
  failedCount: number;
  pendingCount: number;
  deliveryRatePct: number;
  confirmedRevenueBdt: number;
  paidOrdersCount: number;
  newCustomersCount: number;
  topCustomers: TopCustomerVolume[];
  dailyBuckets: AnalyticsDailyBucket[];
}

function toDhakaDayKey(utcMs: number): string {
  const d = new Date(utcMs + DHAKA_UTC_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getDhakaDayStartUtcMs(utcMs: number): number {
  const d = new Date(utcMs + DHAKA_UTC_OFFSET_MS);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0) - DHAKA_UTC_OFFSET_MS;
}

export function computeAnalyticsRangeData(params: {
  range: AnalyticsRange;
  nowMs?: number;
  messages: Array<{
    userId: string;
    userName: string;
    status: ExtendedSmsStatus;
    parts: number;
    createdAtMs: number | null;
  }>;
  purchases: Array<{
    status: string;
    amountBdt: number;
    paidAtMs: number | null;
    createdAtMs: number | null;
  }>;
  customers: Array<{
    uid: string;
    role: string;
    createdAtMs: number | null;
  }>;
}): AnalyticsSummaryResult {
  const nowMs = params.nowMs ?? Date.now();
  const daysBack = params.range === 'today' ? 1 : params.range === '7d' ? 7 : 30;
  const todayStartUtcMs = getDhakaDayStartUtcMs(nowMs);
  const windowStartUtcMs = todayStartUtcMs - (daysBack - 1) * 24 * 60 * 60 * 1000;

  const bucketMap = new Map<string, AnalyticsDailyBucket>();
  for (let i = 0; i < daysBack; i += 1) {
    const dayUtc = windowStartUtcMs + i * 24 * 60 * 60 * 1000;
    const key = toDhakaDayKey(dayUtc);
    const labelBn = new Intl.DateTimeFormat('bn-BD', {
      timeZone: 'Asia/Dhaka',
      day: 'numeric',
      month: 'short',
    }).format(new Date(dayUtc));
    bucketMap.set(key, {
      dateKey: key,
      labelBn,
      sentOrDelivered: 0,
      failed: 0,
      revenueBdt: 0,
    });
  }

  let totalMessages = 0;
  let sentCount = 0;
  let deliveredCount = 0;
  let failedCount = 0;
  let pendingCount = 0;
  const customerVolMap = new Map<string, TopCustomerVolume>();

  for (const m of params.messages) {
    if (m.createdAtMs === null || m.createdAtMs < windowStartUtcMs || m.createdAtMs > nowMs) {
      continue;
    }
    totalMessages += 1;
    if (m.status === 'sent') sentCount += 1;
    else if (m.status === 'delivered') deliveredCount += 1;
    else if (m.status === 'failed') failedCount += 1;
    else if (m.status === 'pending' || m.status === 'claimed') pendingCount += 1;

    const dayKey = toDhakaDayKey(m.createdAtMs);
    const bucket = bucketMap.get(dayKey);
    if (bucket) {
      if (m.status === 'sent' || m.status === 'delivered') {
        bucket.sentOrDelivered += 1;
      } else if (m.status === 'failed') {
        bucket.failed += 1;
      }
    }

    const existing = customerVolMap.get(m.userId) ?? {
      userId: m.userId,
      userName: m.userName || 'গ্রাহক',
      totalMessages: 0,
      totalParts: 0,
    };
    existing.totalMessages += 1;
    existing.totalParts += Math.max(1, m.parts || 1);
    customerVolMap.set(m.userId, existing);
  }

  let confirmedRevenueBdt = 0;
  let paidOrdersCount = 0;
  for (const p of params.purchases) {
    if (p.status !== 'paid') continue;
    const refMs = p.paidAtMs ?? p.createdAtMs;
    if (refMs === null || refMs < windowStartUtcMs || refMs > nowMs) continue;
    const amt = Number.isFinite(p.amountBdt) ? Math.max(0, p.amountBdt) : 0;
    confirmedRevenueBdt += amt;
    paidOrdersCount += 1;
    const bucket = bucketMap.get(toDhakaDayKey(refMs));
    if (bucket) {
      bucket.revenueBdt += amt;
    }
  }

  let newCustomersCount = 0;
  for (const c of params.customers) {
    if (c.role !== 'customer') continue;
    if (c.createdAtMs !== null && c.createdAtMs >= windowStartUtcMs && c.createdAtMs <= nowMs) {
      newCustomersCount += 1;
    }
  }

  const finishedCount = sentCount + deliveredCount + failedCount;
  const deliveryRatePct =
    finishedCount > 0 ? Math.round(((sentCount + deliveredCount) / finishedCount) * 100) : 0;

  const topCustomers = Array.from(customerVolMap.values())
    .sort((a, b) => b.totalParts - a.totalParts || b.totalMessages - a.totalMessages)
    .slice(0, 5);

  return {
    range: params.range,
    totalMessages,
    sentCount: sentCount + deliveredCount,
    deliveredCount,
    failedCount,
    pendingCount,
    deliveryRatePct,
    confirmedRevenueBdt: Math.round(confirmedRevenueBdt * 100) / 100,
    paidOrdersCount,
    newCustomersCount,
    topCustomers,
    dailyBuckets: Array.from(bucketMap.values()),
  };
}

// =============================================================================
// 6. Default FAQ & Legal Policy Content (Seeded Once, Editable in Admin CMS)
// =============================================================================

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
}

export interface PublicSiteContentData {
  faqs: FaqItem[];
  termsText: string;
  privacyText: string;
  refundText: string;
}

export const DEFAULT_PUBLIC_SITE_CONTENT: PublicSiteContentData = {
  faqs: [
    {
      id: 'faq_how_it_works',
      question: 'এই SMS গেটওয়ে কীভাবে কাজ করে?',
      answer:
        'আপনার ওয়েবসাইট API Key ব্যবহার করে আমাদের সার্ভারে SMS অনুরোধ পাঠায়। বার্তাটি প্রথমে কিউতে "অপেক্ষমাণ" অবস্থায় থাকে এবং গেটওয়ে ফোনের আসল SIM কার্ডের মাধ্যমে গ্রাহকের মোবাইল নম্বরে পাঠানো হয়।',
    },
    {
      id: 'faq_sender_id',
      question: 'SMS কোন নম্বর থেকে যায় এবং ব্র্যান্ড নাম কি দেখানো যাবে?',
      answer:
        'সব SMS গেটওয়ে ফোনে থাকা সাধারণ বাংলাদেশী SIM নম্বর থেকে পাঠানো হয়। এখানে কোনো ব্র্যান্ড-নেম মাস্কিং (Masking) বা ভুয়া সেন্ডার আইডি নেই।',
    },
    {
      id: 'faq_speed',
      question: 'SMS যেতে কত সময় লাগে?',
      answer:
        'গেটওয়ে ফোন অনলাইন থাকলে সাধারণত কয়েক সেকেন্ডের মধ্যেই কিউ থেকে নিয়ে SMS পাঠানো শুরু হয়। OTP এবং জরুরি অ্যালার্ট সাধারণ ক্যাম্পেইনের আগে অগ্রাধিকার পায়।',
    },
    {
      id: 'faq_recharge',
      question: 'ব্যালেন্স শেষ হলে কীভাবে রিচার্জ করব?',
      answer:
        'ড্যাশবোর্ডের "প্ল্যান ও রিচার্জ" পেজ থেকে অথবা আপনার ওয়েবসাইটের জন্য তৈরি রিচার্জ লিংক থেকে PayVerify পেমেন্টের মাধ্যমে সরাসরি প্ল্যান বা কাস্টম টপ-আপ কিনতে পারবেন। পেমেন্ট নিশ্চিত হলেই ব্যালেন্স স্বয়ংক্রিয়ভাবে যোগ হয়।',
    },
    {
      id: 'faq_refund',
      question: 'কোনো SMS ব্যর্থ হলে কি টাকা বা SMS ফেরত পাওয়া যায়?',
      answer:
        'হ্যাঁ। গেটওয়ে ফোন থেকে কোনো SMS ব্যর্থ হিসেবে রিপোর্ট হলে অথবা দীর্ঘক্ষণ আটকে থেকে বাতিল হলে, সেই SMS-এর পার্ট স্বয়ংক্রিয়ভাবে আপনার ওয়ালেট ব্যালেন্সে ফেরত দেওয়া হয়।',
    },
  ],
  termsText:
    '১. এই প্ল্যাটফর্ম ব্যবহার করে শুধুমাত্র বৈধ ব্যবসায়িক নোটিফিকেশন, অর্ডার আপডেট, OTP এবং অনুমোদিত প্রচারণামূলক SMS পাঠানো যাবে।\n\n২. প্রতারণামূলক, স্প্যাম বা বাংলাদেশের প্রচলিত আইনবিরোধী কোনো বার্তা পাঠালে অ্যাকাউন্ট স্থগিত করা হতে পারে।\n\n৩. সব SMS গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে প্রেরিত হয়; কোনো মাস্কিং বা অনির্দিষ্ট ডেলিভারির মিথ্যা নিশ্চয়তা দেওয়া হয় না।\n\n৪. গ্রাহক তাঁর নিজস্ব API Key, Webhook Secret এবং অ্যাকাউন্ট পাসওয়ার্ড নিরাপদ রাখার জন্য দায়িত্বশীল।',
  privacyText:
    '১. আমরা শুধুমাত্র সেবা প্রদানের জন্য প্রয়োজনীয় তথ্য (নাম, ইমেইল, প্রাপকের নম্বর, বার্তার বিবরণ ও লেনদেন রেকর্ড) সংরক্ষণ করি।\n\n২. API Key, Webhook Secret এবং ডিভাইস কী একমুখী হ্যাশ বা সার্ভার-এনক্রিপ্টেড অবস্থায় সংরক্ষিত থাকে এবং ব্রাউজারে পুনরায় প্লেইনটেক্সট দেখানো হয় না।\n\n৩. আপনার কন্টাক্ট তালিকা এবং SMS ইতিহাস সম্পূর্ণ আপনার অ্যাকাউন্টের মধ্যে সীমাবদ্ধ — অন্য কোনো গ্রাহকের সাথে কখনোই শেয়ার বা বিক্রি করা হয় না।\n\n৪. আপনি যেকোনো সময় প্যানেল থেকে আপনার কন্টাক্ট, SMS ইতিহাস ও লেনদেনের CSV কপি ডাউনলোড করতে পারবেন।',
  refundText:
    '১. কোনো SMS গেটওয়ে ফোন থেকে পাঠানো ব্যর্থ হলে অথবা সময়মতো প্রসেস না হয়ে ব্যর্থ হলে, কাটা হওয়া SMS পার্ট স্বয়ংক্রিয়ভাবে আপনার ওয়ালেটে ফেরত দেওয়া হয়।\n\n২. সফলভাবে সম্পন্ন হওয়া পেমেন্টের SMS ব্যালেন্সের মেয়াদ প্ল্যান অনুযায়ী প্রযোজ্য থাকে। ভুলে অতিরিক্ত বা ভিন্ন পরিমাণ পেমেন্ট হলে অ্যাডমিন যাচাইপূর্বক সমন্বয় করে দেবেন।\n\n৩. যেকোনো রিফান্ড বা পেমেন্ট সংক্রান্ত সহায়তার জন্য ফুটারে প্রদত্ত সাপোর্ট ফোন বা ইমেইলে যোগাযোগ করুন।',
};
