// =============================================================================
// Pure Domain Rules, Single-Source API Catalog & Code Generators for Prompt 12
// (Zero Node-Only Dependencies — Safe in Both Browser & Express Server)
// =============================================================================

import type {
  ApiKeyMode,
  DeveloperDocsCmsConfig,
  DeveloperFaqItem,
  GoingLiveChecklistItem,
  GoingLiveChecklistResult,
  WebhookFailureCategory,
} from '../types/models';

export const SANDBOX_KEY_PREFIX = 'sxb_test_';
export const LIVE_KEY_PREFIX = 'sxb_';
export const SANDBOX_FIXED_BALANCE = 10000;
export const PLAYGROUND_HISTORY_MAX = 50;
export const WEBHOOK_RESEND_RATE_LIMIT_PER_MIN = 10;

export type PlaygroundEndpointId = 'send' | 'bulk' | 'status' | 'balance';
export type GuideCodeLanguage = 'curl' | 'php' | 'js' | 'python' | 'node';

export interface SandboxTestNumberRule {
  number: string;
  rule: 'always_delivered' | 'always_failed' | 'invalid_number';
  labelBn: string;
  labelEn: string;
  outcomeBn: string;
  outcomeEn: string;
}

export const SANDBOX_TEST_NUMBERS: readonly SandboxTestNumberRule[] = [
  {
    number: '01700000001',
    rule: 'always_delivered',
    labelBn: 'সবসময় ডেলিভার্ড (টেস্ট)',
    labelEn: 'Always Delivered',
    outcomeBn: '১–২ সেকেন্ডে pending → sent → delivered অবস্থায় পৌঁছাবে এবং টেস্ট Webhook পাঠাবে।',
    outcomeEn: 'Transitions pending → sent → delivered within ~2s and fires sandbox webhook.',
  },
  {
    number: '01700000002',
    rule: 'always_failed',
    labelBn: 'সবসময় ব্যর্থ (টেস্ট)',
    labelEn: 'Always Failed',
    outcomeBn: '১–২ সেকেন্ডে pending → sent → failed হবে এবং ব্যর্থতার কারণসহ টেস্ট Webhook পাঠাবে।',
    outcomeEn: 'Transitions pending → sent → failed with failureReason and fires failed sandbox webhook.',
  },
  {
    number: '01700000003',
    rule: 'invalid_number',
    labelBn: 'অবৈধ নম্বর ত্রুটি (HTTP 400)',
    labelEn: 'Simulated Rejected Number (HTTP 400)',
    outcomeBn: 'তাৎক্ষণিকভাবে HTTP 400 SANDBOX_INVALID_TEST_NUMBER ত্রুটি ফেরত দেবে।',
    outcomeEn: 'Immediately returns HTTP 400 SANDBOX_INVALID_TEST_NUMBER.',
  },
] as const;

export function classifyApiKeyPrefix(rawKey: string | null | undefined): ApiKeyMode | 'invalid' {
  const clean = (rawKey ?? '').trim();
  if (!clean || clean.length < 16) return 'invalid';
  if (clean.startsWith(SANDBOX_KEY_PREFIX)) return 'sandbox';
  if (clean.startsWith(LIVE_KEY_PREFIX)) return 'live';
  return 'invalid';
}

export function classifySandboxTestNumber(
  normalizedPhone: string
): 'always_delivered' | 'always_failed' | 'invalid_number' | 'normal_simulated' {
  if (normalizedPhone === '01700000001') return 'always_delivered';
  if (normalizedPhone === '01700000002') return 'always_failed';
  if (normalizedPhone === '01700000003') return 'invalid_number';
  return 'normal_simulated';
}

export function resolveEffectiveSandboxStatus(params: {
  storedStatus: 'pending' | 'sent' | 'delivered' | 'failed';
  testScenario?: 'always_delivered' | 'always_failed' | 'normal_simulated' | null;
  recipient?: string | null;
  createdAtMs: number;
  nowMs: number;
}): {
  status: 'pending' | 'sent' | 'delivered' | 'failed';
  failureReason: string | null;
} {
  const inferredFromRecipient = params.recipient
    ? classifySandboxTestNumber(params.recipient.trim().replace(/^\+?88/, ''))
    : 'normal_simulated';
  const effectiveScenario: 'always_delivered' | 'always_failed' | 'normal_simulated' =
    params.testScenario === 'always_failed' || params.testScenario === 'always_delivered'
      ? params.testScenario
      : inferredFromRecipient === 'always_failed'
        ? 'always_failed'
        : inferredFromRecipient === 'always_delivered'
          ? 'always_delivered'
          : 'normal_simulated';

  if (params.storedStatus === 'delivered' || params.storedStatus === 'failed') {
    return {
      status: params.storedStatus,
      failureReason:
        params.storedStatus === 'failed'
          ? 'সিমুলেটেড গেটওয়ে ব্যর্থতা (টেস্ট নম্বর 01700000002)'
          : null,
    };
  }
  const elapsed = Math.max(0, params.nowMs - params.createdAtMs);
  if (elapsed >= 2200) {
    if (effectiveScenario === 'always_failed') {
      return {
        status: 'failed',
        failureReason: 'সিমুলেটেড গেটওয়ে ব্যর্থতা (টেস্ট নম্বর 01700000002)',
      };
    }
    return { status: 'delivered', failureReason: null };
  }
  if (elapsed >= 900) {
    return { status: 'sent', failureReason: null };
  }
  return { status: params.storedStatus, failureReason: null };
}

export function normalizePlaygroundHistoryRecord(
  id: string,
  raw: Record<string, unknown>
): {
  id: string;
  userId: string;
  endpoint: string;
  method: 'GET' | 'POST';
  mode: ApiKeyMode;
  httpStatus: number;
  durationMs: number;
  maskedRecipient: string | null;
  summaryBn: string;
  summaryEn: string;
  createdAtMs: number;
  createdAt: any;
} {
  const summaryBn = typeof raw.summaryBn === 'string' ? raw.summaryBn : '';
  const summaryEn = typeof raw.summaryEn === 'string' ? raw.summaryEn : '';

  const parseHttpCandidate = (val: unknown): number | null => {
    if (typeof val === 'number' && Number.isFinite(val) && val >= 100 && val <= 599) {
      return Math.round(val);
    }
    if (typeof val === 'string' && /^\d{3}$/.test(val.trim())) {
      const n = Number(val.trim());
      if (n >= 100 && n <= 599) return n;
    }
    return null;
  };

  let httpStatus =
    parseHttpCandidate(raw.httpStatus) ??
    parseHttpCandidate(raw.apiHttpStatus) ??
    parseHttpCandidate(raw.statusCode) ??
    parseHttpCandidate(raw.status);

  if (httpStatus === null) {
    const match = /\bHTTP\s+(\d{3})\b/i.exec(`${summaryEn} ${summaryBn}`);
    if (match) {
      const parsed = Number(match[1]);
      if (parsed >= 100 && parsed <= 599) httpStatus = parsed;
    }
  }

  const parseDurationCandidate = (val: unknown): number | null => {
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      return Math.round(val);
    }
    if (typeof val === 'string' && val.trim() !== '') {
      const n = Number(val.trim());
      if (Number.isFinite(n) && n >= 0) return Math.round(n);
    }
    return null;
  };

  const durationMs =
    parseDurationCandidate(raw.durationMs) ??
    parseDurationCandidate(raw.latencyMs) ??
    parseDurationCandidate(raw.elapsedMs) ??
    parseDurationCandidate(raw.responseTimeMs) ??
    0;

  const createdAtObj = raw.createdAt as { toMillis?: () => number } | null | undefined;
  const createdAtMs =
    typeof raw.createdAtMs === 'number' && Number.isFinite(raw.createdAtMs)
      ? raw.createdAtMs
      : createdAtObj && typeof createdAtObj.toMillis === 'function'
        ? createdAtObj.toMillis()
        : 0;

  const methodRaw = typeof raw.method === 'string' ? raw.method.toUpperCase() : 'GET';
  const modeRaw = raw.mode === 'live' ? 'live' : 'sandbox';

  return {
    id,
    userId: typeof raw.userId === 'string' ? raw.userId : '',
    endpoint: typeof raw.endpoint === 'string' ? raw.endpoint : '',
    method: methodRaw === 'POST' ? 'POST' : 'GET',
    mode: modeRaw,
    httpStatus: httpStatus ?? 0,
    durationMs,
    maskedRecipient: typeof raw.maskedRecipient === 'string' ? raw.maskedRecipient : null,
    summaryBn,
    summaryEn,
    createdAtMs,
    createdAt: raw.createdAt ?? null,
  };
}

export function maskPhonePreview(rawPhone: string | null | undefined): string {
  const clean = (rawPhone ?? '').trim().replace(/^\+?88/, '');
  if (!clean) return '—';
  if (clean.length <= 6) return `${clean.slice(0, 2)}****`;
  return `${clean.slice(0, 5)}****${clean.slice(-2)}`;
}

export function maskWebhookSignaturePreview(signatureHeader: string | null | undefined): string {
  const clean = (signatureHeader ?? '').trim();
  if (!clean) return '—';
  if (clean.length <= 16) return 'sha256=••••••';
  return `${clean.slice(0, 13)}••••••${clean.slice(-4)}`;
}

export function sanitizeWebhookBodyPreview(raw: unknown, maxLen: number = 220): string {
  if (typeof raw !== 'string') return '';
  const maskedPhones = raw.replace(/(?:\+?88)?(01[3-9]\d{2})\d{4}(\d{2})/g, '$1****$2');
  const clean = maskedPhones.replace(/[\r\n\t]+/g, ' ').trim();
  return clean.slice(0, maxLen);
}

export function classifyWebhookFailure(params: {
  ok: boolean;
  httpStatus: number | null;
  errorMessage?: string | null;
}): {
  category: WebhookFailureCategory | null;
  hintBn: string | null;
  hintEn: string | null;
} {
  if (params.ok) {
    return { category: null, hintBn: null, hintEn: null };
  }
  const errLower = (params.errorMessage ?? '').toLowerCase();
  const status = params.httpStatus;

  if (errLower.includes('abort') || errLower.includes('timeout')) {
    return {
      category: 'timeout',
      hintBn: 'আপনার সার্ভার ৮ সেকেন্ডের মধ্যে সাড়া দেয়নি। Webhook রিসিভ করে সাথে সাথে HTTP 200 দিন এবং ভারী কাজ ব্যাকগ্রাউন্ডে করুন।',
      hintEn: 'Your endpoint timed out after 8s. Return HTTP 200 immediately and process heavy work asynchronously.',
    };
  }

  if (status !== null && status >= 400 && status < 500) {
    return {
      category: 'http_4xx',
      hintBn:
        status === 401 || status === 403
          ? `আপনার সার্ভার HTTP ${status} ফিরিয়েছে — X-SendX-Signature যাচাই বা WAF/Auth রুল পরীক্ষা করুন।`
          : status === 404
            ? 'HTTP 404 পাওয়া গেছে — আপনার Webhook URL পাথটি সঠিক কি না যাচাই করুন।'
            : `আপনার সার্ভার HTTP ${status} ত্রুটি দিয়েছে — POST JSON রিকোয়েস্ট গ্রহণ করছে কি না দেখুন।`,
      hintEn:
        status === 401 || status === 403
          ? `Your server returned HTTP ${status} — check HMAC signature verification or auth rules.`
          : status === 404
            ? 'HTTP 404 Not Found — verify the Webhook URL path on your server.'
            : `Your server returned HTTP ${status} — verify it accepts JSON POST requests.`,
    };
  }

  if (status !== null && status >= 500) {
    return {
      category: 'http_5xx',
      hintBn: `আপনার সার্ভারে HTTP ${status} সার্ভার ত্রুটি হয়েছে। আপনার অ্যাপের সার্ভার লগ পরীক্ষা করুন।`,
      hintEn: `Your server returned HTTP ${status}. Check your application error logs.`,
    };
  }

  return {
    category: 'tls_or_network',
    hintBn: 'TLS সার্টিফিকেট, DNS অথবা নেটওয়ার্ক সংযোগ ব্যর্থ হয়েছে। ডোমেইনের HTTPS সার্টিফিকেট ও ফায়ারওয়াল পরীক্ষা করুন।',
    hintEn: 'TLS certificate, DNS, or network connection failed. Check HTTPS certificate and firewall.',
  };
}

// =============================================================================
// Single Source of Truth API Reference Catalog (Drives BOTH /docs & Playground)
// =============================================================================

export interface ApiFieldSpec {
  name: string;
  type: string;
  required: boolean;
  descBn: string;
  descEn: string;
}

export interface ApiEndpointSpec {
  id: PlaygroundEndpointId;
  method: 'GET' | 'POST';
  path: string;
  titleBn: string;
  titleEn: string;
  summaryBn: string;
  summaryEn: string;
  sandboxBehaviorBn: string;
  sandboxBehaviorEn: string;
  headers: ApiFieldSpec[];
  bodyFields: ApiFieldSpec[];
  sampleSuccessJson: Record<string, unknown>;
}

export const DOCS_API_VERSION = 'v1';
export const DOCS_LAST_UPDATED_ISO = '2026-12-13';

export const SENDX_API_ENDPOINTS: readonly ApiEndpointSpec[] = [
  {
    id: 'send',
    method: 'POST',
    path: '/api/v1/sms/send',
    titleBn: 'একটি SMS বা OTP পাঠান',
    titleEn: 'Send Single SMS / OTP',
    summaryBn: 'একটি নম্বরে OTP, Alert বা Campaign SMS পাঠায়। গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে পাঠানো হয়।',
    summaryEn: 'Queues a single OTP, alert, or campaign SMS. Sent directly from gateway phone SIM numbers (no brand masking).',
    sandboxBehaviorBn: 'স্যান্ডবক্স কী (sxb_test_...) দিলে ফ্রি টেস্ট কিউতে যায়; কোনো ব্যালেন্স কাটে না এবং আসল ফোন থেকে SMS যায় না।',
    sandboxBehaviorEn: 'With a sandbox key (sxb_test_...), enters isolated sandbox simulation with zero balance deduction.',
    headers: [
      {
        name: 'Authorization',
        type: 'string',
        required: true,
        descBn: 'Bearer YOUR_API_KEY (টেস্টের জন্য Bearer YOUR_SANDBOX_API_KEY অথবা X-API-Key হেডার)',
        descEn: 'Bearer YOUR_API_KEY (or Bearer YOUR_SANDBOX_API_KEY / X-API-Key)',
      },
      {
        name: 'Content-Type',
        type: 'string',
        required: true,
        descBn: 'application/json',
        descEn: 'application/json',
      },
      {
        name: 'Idempotency-Key',
        type: 'string',
        required: false,
        descBn: 'ঐচ্ছিক ইউনিক কী — নেটওয়ার্ক রিট্রাইয়ে একই SMS দ্বিতীয়বার চার্জ না হওয়ার জন্য।',
        descEn: 'Optional unique key preventing duplicate sends/charges on retries.',
      },
    ],
    bodyFields: [
      {
        name: 'to',
        type: 'string',
        required: true,
        descBn: 'বাংলাদেশী মোবাইল নম্বর (যেমন 01712345678 বা +8801712345678)।',
        descEn: 'Bangladeshi mobile number (e.g. 01712345678 or +8801712345678).',
      },
      {
        name: 'message',
        type: 'string',
        required: true,
        descBn: 'SMS বার্তা (১–১০০০ অক্ষর; ইংরেজি ১৬০/১৫৩ ও বাংলা ৭০/৬৭ অক্ষরে পার্ট গণনা)।',
        descEn: 'SMS text (1-1000 chars; 160/153 GSM-7 or 70/67 Unicode Bangla per part).',
      },
      {
        name: 'type',
        type: "'otp' | 'alert' | 'campaign'",
        required: false,
        descBn: 'otp বা alert দিলে high অগ্রাধিকার; campaign সাধারণ কিউতে যায়। ডিফল্ট: alert।',
        descEn: 'otp/alert get high queue priority; campaign uses normal priority. Default: alert.',
      },
      {
        name: 'websiteId',
        type: 'string',
        required: false,
        descBn: 'ঐচ্ছিক আপনার যুক্ত ওয়েবসাইটের ID (লগ ট্র্যাকিংয়ের জন্য)।',
        descEn: 'Optional linked website ID for per-site filtering.',
      },
    ],
    sampleSuccessJson: {
      ok: true,
      sandbox: false,
      messageId: 'msg_a1b2c3d4e5',
      to: '01712345678',
      status: 'pending',
      parts: 1,
      encoding: 'unicode',
      smsType: 'otp',
      priority: 'high',
      balanceAfter: 499,
    },
  },
  {
    id: 'bulk',
    method: 'POST',
    path: '/api/v1/sms/bulk',
    titleBn: 'বাল্ক SMS পাঠান (সর্বোচ্চ ৫০০ নম্বর)',
    titleEn: 'Send Bulk SMS (Max 500)',
    summaryBn: 'একটি API কলে সর্বোচ্চ ৫০০টি বাংলাদেশী নম্বরে বার্তা পাঠায় (ডুপ্লিকেট বাদ দিয়ে)।',
    summaryEn: 'Sends to up to 500 Bangladeshi numbers per request (automatically deduplicated).',
    sandboxBehaviorBn: 'স্যান্ডবক্স কী দিলে প্রতিটি নম্বরের জন্য সিমুলেটেড টেস্ট রেকর্ড তৈরি হয়।',
    sandboxBehaviorEn: 'With a sandbox key, simulates each recipient in isolated sandbox logs.',
    headers: [
      {
        name: 'Authorization',
        type: 'string',
        required: true,
        descBn: 'Bearer YOUR_API_KEY',
        descEn: 'Bearer YOUR_API_KEY',
      },
      {
        name: 'Content-Type',
        type: 'string',
        required: true,
        descBn: 'application/json',
        descEn: 'application/json',
      },
      {
        name: 'Idempotency-Key',
        type: 'string',
        required: false,
        descBn: 'ঐচ্ছিক ডুপ্লিকেট প্রতিরোধ কী।',
        descEn: 'Optional deduplication key.',
      },
    ],
    bodyFields: [
      {
        name: 'to',
        type: 'string[]',
        required: true,
        descBn: 'সর্বোচ্চ ৫০০টি মোবাইল নম্বরের অ্যারে।',
        descEn: 'Array of up to 500 mobile numbers.',
      },
      {
        name: 'message',
        type: 'string',
        required: true,
        descBn: 'SMS বার্তা (১–১০০০ অক্ষর)।',
        descEn: 'SMS body (1-1000 characters).',
      },
      {
        name: 'type',
        type: "'campaign' | 'alert' | 'otp'",
        required: false,
        descBn: 'ডিফল্ট: campaign।',
        descEn: 'Default: campaign.',
      },
      {
        name: 'websiteId',
        type: 'string',
        required: false,
        descBn: 'ঐচ্ছিক আপনার যুক্ত ওয়েবসাইটের ID (লগ ফিল্টারিংয়ের জন্য)।',
        descEn: 'Optional linked website ID for per-site filtering.',
      },
    ],
    sampleSuccessJson: {
      ok: true,
      sandbox: false,
      queuedCount: 2,
      duplicatesRemoved: 0,
      partsPerMessage: 1,
      totalParts: 2,
      encoding: 'unicode',
      smsType: 'campaign',
      priority: 'normal',
      balanceAfter: 498,
      messageIds: ['msg_101', 'msg_102'],
    },
  },
  {
    id: 'status',
    method: 'GET',
    path: '/api/v1/sms/status/:id',
    titleBn: 'SMS ডেলিভারি অবস্থা যাচাই',
    titleEn: 'Get SMS Delivery Status',
    summaryBn: 'messageId দিয়ে একটি SMS-এর বর্তমান অবস্থা (pending, sent, delivered বা failed) দেখুন।',
    summaryEn: 'Check live delivery state (pending, sent, delivered, failed) by messageId.',
    sandboxBehaviorBn: 'স্যান্ডবক্স কী দিলে স্যান্ডবক্স মেসেজের সিমুলেটেড প্রোগ্রেশন অবস্থা দেখায়।',
    sandboxBehaviorEn: 'With a sandbox key, returns the simulated progression for sandbox message IDs.',
    headers: [
      {
        name: 'Authorization',
        type: 'string',
        required: true,
        descBn: 'Bearer YOUR_API_KEY',
        descEn: 'Bearer YOUR_API_KEY',
      },
    ],
    bodyFields: [],
    sampleSuccessJson: {
      ok: true,
      sandbox: false,
      message: {
        id: 'msg_a1b2c3d4e5',
        to: '01712345678',
        status: 'delivered',
        parts: 1,
        encoding: 'unicode',
        priority: 'high',
        smsType: 'otp',
        websiteName: null,
        failureReason: null,
        refunded: false,
        createdAt: '2026-04-12T10:00:00.000Z',
        sentAt: '2026-04-12T10:00:02.000Z',
        deliveredAt: '2026-04-12T10:00:05.000Z',
        failedAt: null,
      },
    },
  },
  {
    id: 'balance',
    method: 'GET',
    path: '/api/v1/balance',
    titleBn: 'ওয়ালেট SMS ব্যালেন্স যাচাই',
    titleEn: 'Get Account SMS Balance',
    summaryBn: 'আপনার অ্যাকাউন্টে অবশিষ্ট লাইভ SMS ক্রেডিট ও বর্তমান প্ল্যান দেখায়।',
    summaryEn: 'Returns current remaining SMS credits, active plan, and account status.',
    sandboxBehaviorBn: 'স্যান্ডবক্স কী দিলে স্থির টেস্ট ব্যালেন্স (10000) এবং sandbox: true ফেরত দেয়।',
    sandboxBehaviorEn: 'With a sandbox key, returns fixed test balance (10000) with sandbox: true.',
    headers: [
      {
        name: 'Authorization',
        type: 'string',
        required: true,
        descBn: 'Bearer YOUR_API_KEY',
        descEn: 'Bearer YOUR_API_KEY',
      },
    ],
    bodyFields: [],
    sampleSuccessJson: {
      ok: true,
      sandbox: false,
      smsBalance: 500,
      planName: 'Starter 500',
      isActive: true,
      totalSent: 120,
      totalPending: 0,
    },
  },
] as const;

export interface ApiErrorReferenceItem {
  anchor: string;
  httpStatus: number;
  errorCode: string;
  titleBn: string;
  titleEn: string;
  causeBn: string;
  causeEn: string;
  fixBn: string;
  fixEn: string;
}

export const SENDX_API_ERROR_CODES: readonly ApiErrorReferenceItem[] = [
  {
    anchor: 'err-invalid-key',
    httpStatus: 401,
    errorCode: 'INVALID_API_KEY / API_KEY_NOT_FOUND',
    titleBn: 'API Key সঠিক নয় বা নিষ্ক্রিয়',
    titleEn: 'Invalid or Inactive API Key',
    causeBn: 'Authorization: Bearer বা X-API-Key হেডার দেওয়া হয়নি, ভুল কী পাঠানো হয়েছে, বা নতুন কী তৈরি করায় পুরোনো কী বাতিল হয়েছে।',
    causeEn: 'Missing Bearer/X-API-Key header, wrong key, or key was replaced/revoked.',
    fixBn: 'স্যান্ডবক্স টেস্টে sxb_test_... এবং লাইভ কলে sxb_... কী ব্যবহার করুন। প্রয়োজনে ড্যাশবোর্ড থেকে নতুন কী নিন।',
    fixEn: 'Use sxb_test_... for sandbox or sxb_... for live. Generate a new key if lost.',
  },
  {
    anchor: 'err-key-mode-mismatch',
    httpStatus: 403,
    errorCode: 'KEY_MODE_MISMATCH',
    titleBn: 'টেস্ট ও লাইভ কী অমিল',
    titleEn: 'Sandbox / Live Key Mismatch',
    causeBn: 'লাইভ মোডে টেস্ট কী (sxb_test_...) অথবা টেস্ট মোডে লাইভ কী (sxb_...) দেওয়ার চেষ্টা করা হয়েছে।',
    causeEn: 'A sandbox key was supplied for a live action or vice versa.',
    fixBn: 'স্যান্ডবক্সে সবসময় sxb_test_... এবং লাইভে sxb_... ব্যবহার করুন — সার্ভার নিজেই এটি আলাদা করে রাখে।',
    fixEn: 'Keep sandbox (sxb_test_...) and live (sxb_...) keys strictly separate.',
  },
  {
    anchor: 'err-invalid-phone',
    httpStatus: 400,
    errorCode: 'INVALID_PHONE / INVALID_RECIPIENTS',
    titleBn: 'অবৈধ বাংলাদেশী মোবাইল নম্বর',
    titleEn: 'Invalid Bangladeshi Mobile Number',
    causeBn: 'নম্বরটি ১১ সংখ্যার 01[3-9]XXXXXXXX ফরম্যাটে নেই (বা +880 ছাড়া বিদেশি নম্বর দেওয়া হয়েছে)।',
    causeEn: 'Recipient is not a valid 11-digit BD mobile number (013–019).',
    fixBn: 'ড্যাশ বা স্পেস ছাড়া 01712345678 বা +8801712345678 ফরম্যাটে পাঠান। স্যান্ডবক্সে 01700000003 দিয়ে এই ত্রুটি টেস্ট করা যায়।',
    fixEn: 'Send normalized BD numbers like 01712345678 or +8801712345678.',
  },
  {
    anchor: 'err-insufficient-balance',
    httpStatus: 402,
    errorCode: 'INSUFFICIENT_BALANCE',
    titleBn: 'অপর্যাপ্ত SMS ব্যালেন্স',
    titleEn: 'Insufficient SMS Balance',
    causeBn: 'লাইভ ওয়ালেটে প্রেরিত SMS পার্টের চেয়ে কম ক্রেডিট আছে। (স্যান্ডবক্স মোডে এটি কাটে না।)',
    causeEn: 'Wallet SMS balance is lower than required SMS parts for this live call.',
    fixBn: 'ড্যাশবোর্ডের প্ল্যান ও রিচার্জ পেজ থেকে SMS কিনুন অথবা রিচার্জ লিংক ব্যবহার করুন।',
    fixEn: 'Top up or buy a plan in Plans & Recharge inside the merchant panel.',
  },
  {
    anchor: 'err-rate-limited',
    httpStatus: 429,
    errorCode: 'RATE_LIMITED',
    titleBn: 'রেট লিমিট অতিক্রম করেছে',
    titleEn: 'Rate Limit Exceeded',
    causeBn: 'প্রতি মিনিটে অনুমোদিত API কলের সীমা (লাইভ বা স্যান্ডবক্স) অতিক্রম করা হয়েছে।',
    causeEn: 'Too many API requests per minute for this key or IP.',
    fixBn: 'কয়েক সেকেন্ড অপেক্ষা করে আবার চেষ্টা করুন, এবং একসাথে অনেক নম্বর পাঠাতে /api/v1/sms/bulk ব্যবহার করুন।',
    fixEn: 'Back off and retry after a few seconds; use /api/v1/sms/bulk for multiple recipients.',
  },
  {
    anchor: 'err-invalid-message',
    httpStatus: 400,
    errorCode: 'INVALID_MESSAGE / MESSAGE_TOO_LONG',
    titleBn: 'বার্তা খালি বা অনুমোদিত সীমার চেয়ে বড়',
    titleEn: 'Empty or Overly Long SMS Message',
    causeBn: 'message ফিল্ড খালি, ১০০০ অক্ষরের বেশি, অথবা ২০ পার্টের সীমা অতিক্রম করেছে।',
    causeEn: 'Message is empty, exceeds 1000 characters, or spans more than 20 SMS parts.',
    fixBn: '১ থেকে ১০০০ অক্ষরের মধ্যে সংক্ষিপ্ত ও স্পষ্ট বার্তা পাঠান।',
    fixEn: 'Keep message body between 1 and 1000 characters (max 20 SMS parts).',
  },
  {
    anchor: 'err-message-not-found',
    httpStatus: 404,
    errorCode: 'MESSAGE_NOT_FOUND',
    titleBn: 'SMS রেকর্ড পাওয়া যায়নি',
    titleEn: 'SMS Message Not Found',
    causeBn: 'প্রদত্ত messageId আপনার অ্যাকাউন্টে বা নির্বাচিত মোডে (লাইভ/স্যান্ডবক্স) নেই।',
    causeEn: 'The messageId does not exist in your account or current mode (live vs sandbox).',
    fixBn: 'স্যান্ডবক্সের sbm_... ID যাচাই করতে স্যান্ডবক্স কী এবং লাইভ msg_... ID যাচাই করতে লাইভ কী ব্যবহার করুন।',
    fixEn: 'Query sandbox sbm_... IDs with a sandbox key and live msg_... IDs with a live key.',
  },
  {
    anchor: 'err-sandbox-disabled',
    httpStatus: 403,
    errorCode: 'SANDBOX_DISABLED',
    titleBn: 'অ্যাকাউন্টের স্যান্ডবক্স বন্ধ করা হয়েছে',
    titleEn: 'Sandbox Disabled for Account',
    causeBn: 'অ্যাডমিন সাময়িকভাবে আপনার স্যান্ডবক্স অ্যাক্সেস বন্ধ রেখেছেন।',
    causeEn: 'Admin temporarily disabled sandbox access for this account.',
    fixBn: 'সাপোর্ট টিকিটের মাধ্যমে অ্যাডমিনের সাথে যোগাযোগ করুন।',
    fixEn: 'Contact support via the merchant Support tab.',
  },
];

// =============================================================================
// Multi-Language Copyable Code Generators (Always Placeholder Keys!)
// =============================================================================

export function buildApiCodeSnippet(params: {
  endpointId: PlaygroundEndpointId;
  lang: GuideCodeLanguage;
  baseUrl: string;
  mode: ApiKeyMode;
  to?: string;
  bulkTo?: string[];
  message?: string;
  type?: 'otp' | 'alert' | 'campaign';
  messageId?: string;
  idempotencyKey?: string;
  websiteId?: string;
}): string {
  const origin = (params.baseUrl || 'https://your-domain.com').replace(/\/+$/, '');
  const placeholderKey = params.mode === 'sandbox' ? 'YOUR_SANDBOX_API_KEY' : 'YOUR_API_KEY';
  const to = (params.to || '01700000001').trim();
  const bulkList =
    params.bulkTo && params.bulkTo.length > 0 ? params.bulkTo : ['01700000001', '01700000002'];
  const message = (params.message || 'আপনার যাচাইকরণ কোড: 482910').trim();
  const smsType = params.type || (params.endpointId === 'bulk' ? 'campaign' : 'otp');
  const messageId = (params.messageId || 'msg_sample_id').trim();
  const idem = (params.idempotencyKey || '').trim();
  const websiteId = (params.websiteId || '').trim();

  if (params.endpointId === 'balance' || params.endpointId === 'status') {
    const path =
      params.endpointId === 'balance'
        ? '/api/v1/balance'
        : `/api/v1/sms/status/${encodeURIComponent(messageId)}`;
    const fullUrl = `${origin}${path}`;

    switch (params.lang) {
      case 'curl':
        return `curl -X GET "${fullUrl}" \\\n  -H "Authorization: Bearer ${placeholderKey}"`;
      case 'js':
      case 'node':
        return `const res = await fetch("${fullUrl}", {\n  method: "GET",\n  headers: {\n    "Authorization": "Bearer ${placeholderKey}"\n  }\n});\nconst data = await res.json();\nconsole.log(data);`;
      case 'php':
        return `<?php\n$ch = curl_init("${fullUrl}");\ncurl_setopt_array($ch, [\n  CURLOPT_RETURNTRANSFER => true,\n  CURLOPT_HTTPHEADER => [\n    "Authorization: Bearer ${placeholderKey}"\n  ]\n]);\n$response = curl_exec($ch);\ncurl_close($ch);\n$data = json_decode($response, true);`;
      case 'python':
        return `import requests\n\nres = requests.get(\n    "${fullUrl}",\n    headers={"Authorization": "Bearer ${placeholderKey}"},\n    timeout=10\n)\nprint(res.json())`;
    }
  }

  const endpointPath = params.endpointId === 'bulk' ? '/api/v1/sms/bulk' : '/api/v1/sms/send';
  const fullUrl = `${origin}${endpointPath}`;
  const bodyObj: Record<string, unknown> =
    params.endpointId === 'bulk'
      ? { to: bulkList, message, type: smsType }
      : { to, message, type: smsType };
  if (websiteId) {
    bodyObj.websiteId = websiteId;
  }
  const prettyJson = JSON.stringify(bodyObj, null, 2);

  switch (params.lang) {
    case 'curl': {
      const idemHeader = idem ? ` \\\n  -H "Idempotency-Key: ${idem}"` : '';
      return `curl -X POST "${fullUrl}" \\\n  -H "Authorization: Bearer ${placeholderKey}" \\\n  -H "Content-Type: application/json"${idemHeader} \\\n  -d '${prettyJson.replace(/'/g, "'\\''")}'`;
    }
    case 'js':
    case 'node': {
      const headersObj: Record<string, string> = {
        Authorization: `Bearer ${placeholderKey}`,
        'Content-Type': 'application/json',
      };
      if (idem) headersObj['Idempotency-Key'] = idem;
      return `const res = await fetch("${fullUrl}", {\n  method: "POST",\n  headers: ${JSON.stringify(headersObj, null, 4).replace(/\n}$/, '\n  }')},\n  body: JSON.stringify(${prettyJson.replace(/\n/g, '\n  ')})\n});\nconst data = await res.json();\nconsole.log(data);`;
    }
    case 'php': {
      const phpTo =
        params.endpointId === 'bulk'
          ? `[${bulkList.map((n) => `"${n}"`).join(', ')}]`
          : `"${to.replace(/"/g, '\\"')}"`;
      const phpExtra = websiteId ? `,\n  "websiteId" => "${websiteId.replace(/"/g, '\\"')}"` : '';
      const phpIdem = idem ? `,\n    "Idempotency-Key: ${idem.replace(/"/g, '\\"')}"` : '';
      return `<?php\n$payload = json_encode([\n  "to" => ${phpTo},\n  "message" => ${JSON.stringify(message)},\n  "type" => "${smsType}"${phpExtra}\n]);\n\n$ch = curl_init("${fullUrl}");\ncurl_setopt_array($ch, [\n  CURLOPT_POST => true,\n  CURLOPT_RETURNTRANSFER => true,\n  CURLOPT_HTTPHEADER => [\n    "Authorization: Bearer ${placeholderKey}",\n    "Content-Type: application/json"${phpIdem}\n  ],\n  CURLOPT_POSTFIELDS => $payload\n]);\n$response = curl_exec($ch);\ncurl_close($ch);\n$data = json_decode($response, true);`;
    }
    case 'python': {
      const pyHeaders = idem
        ? `{\n        "Authorization": "Bearer ${placeholderKey}",\n        "Content-Type": "application/json",\n        "Idempotency-Key": "${idem.replace(/"/g, '\\"')}",\n    }`
        : `{\n        "Authorization": "Bearer ${placeholderKey}",\n        "Content-Type": "application/json",\n    }`;
      return `import requests\n\nres = requests.post(\n    "${fullUrl}",\n    headers=${pyHeaders},\n    json=${prettyJson},\n    timeout=10\n)\nprint(res.status_code, res.json())`;
    }
  }
}

export function buildWebhookVerifySnippet(lang: Exclude<GuideCodeLanguage, 'curl'>): string {
  switch (lang) {
    case 'node':
    case 'js':
      return `import crypto from "node:crypto";

// Express raw body route (do not parse before verifying)
export function verifySendxSignature(rawBody, signatureHeader, webhookSecret) {
  const expected =
    "sha256=" + crypto.createHmac("sha256", webhookSecret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(signatureHeader || ""), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}`;
    case 'php':
      return `<?php
$rawBody = file_get_contents('php://input');
$sigHeader = $_SERVER['HTTP_X_SENDX_SIGNATURE'] ?? '';
$expected = 'sha256=' . hash_hmac('sha256', $rawBody, 'YOUR_WEBHOOK_SECRET');

if (!hash_equals($expected, $sigHeader)) {
  http_response_code(401);
  exit('Invalid signature');
}

$event = json_decode($rawBody, true);
http_response_code(200);
echo json_encode(['received' => true, 'eventId' => $event['eventId'] ?? null]);`;
    case 'python':
      return `import hashlib, hmac, json

def verify_sendx_signature(raw_body: bytes, sig_header: str, secret: str) -> bool:
    expected = "sha256=" + hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, sig_header or "")`;
  }
}

// =============================================================================
// Platform & Recipe Guides (Strict Honesty Rules)
// =============================================================================

export interface PlatformGuideSection {
  id: 'wordpress' | 'php' | 'laravel' | 'recharge_html' | 'otp_recipe';
  titleBn: string;
  titleEn: string;
  badgeBn: string;
  badgeEn: string;
  honestNoteBn: string;
  honestNoteEn: string;
  stepsBn: string[];
  stepsEn: string[];
  code: string;
}

export function buildPlatformIntegrationGuides(baseUrl: string): PlatformGuideSection[] {
  const origin = (baseUrl || 'https://your-domain.com').replace(/\/+$/, '');
  return [
    {
      id: 'wordpress',
      titleBn: 'WordPress ও WooCommerce (কোড-স্নপেট প্লাগইন / Child Theme)',
      titleEn: 'WordPress & WooCommerce (Code Snippets Plugin / Child Theme)',
      badgeBn: 'অফিশিয়াল প্লাগইন নেই — স্নপেট দিয়ে যুক্ত করুন',
      badgeEn: 'Via Code Snippets Plugin or Child Theme (No Official Plugin)',
      honestNoteBn:
        'SendX BD-এর কোনো আলাদা অফিশিয়াল WordPress প্লাগইন নেই। Code Snippets প্লাগইন অথবা আপনার Child Theme-এর functions.php ফাইলে নিচের হুকটি যোগ করলেই নতুন WooCommerce অর্ডারে স্বয়ংক্রিয় SMS যাবে।',
      honestNoteEn:
        'SendX BD does not ship a dedicated WordPress plugin. Add this hook using the Code Snippets plugin or your child theme functions.php file to trigger SMS on WooCommerce orders.',
      stepsBn: [
        'WordPress ড্যাশবোর্ড থেকে একটি Code Snippets প্লাগইন ইনস্টল করুন (অথবা Child Theme > functions.php খুলুন)।',
        'নিচের PHP কোডে YOUR_API_KEY (টেস্টের জন্য YOUR_SANDBOX_API_KEY) বসান।',
        'প্রথমে স্যান্ডবক্স কী দিয়ে একটি টেস্ট অর্ডার করে Webhook লগ ও স্যান্ডবক্স লগ যাচাই করুন।',
      ],
      stepsEn: [
        'Install a Code Snippets plugin in WordPress (or open your child theme functions.php).',
        'Replace YOUR_API_KEY with your Sandbox key first (YOUR_SANDBOX_API_KEY) or Live key.',
        'Place a test WooCommerce order and verify inside SendX Sandbox logs before going live.',
      ],
      code: `<?php
// Add via Code Snippets plugin or child theme functions.php (no official plugin required)
add_action('woocommerce_order_status_processing', function ($order_id) {
  $order = wc_get_order($order_id);
  if (!$order) return;

  $phone = preg_replace('/\\D+/', '', (string) $order->get_billing_phone());
  if (str_starts_with($phone, '880')) {
    $phone = substr($phone, 2);
  }
  if (!preg_match('/^01[3-9]\\d{8}$/', $phone)) return;

  wp_remote_post('${origin}/api/v1/sms/send', [
    'timeout' => 10,
    'headers' => [
      'Authorization' => 'Bearer YOUR_API_KEY',
      'Content-Type' => 'application/json',
      'Idempotency-Key' => 'wc-order-' . $order_id,
    ],
    'body' => wp_json_encode([
      'to' => $phone,
      'message' => 'আপনার অর্ডার #' . $order_id . ' গ্রহণ করা হয়েছে। ধন্যবাদ!',
      'type' => 'alert',
    ]),
  ]);
});`,
    },
    {
      id: 'php',
      titleBn: 'সাধারণ PHP ওয়েবসাইট (Vanilla PHP cURL)',
      titleEn: 'Generic PHP Website (cURL)',
      badgeBn: 'PHP 8.0+',
      badgeEn: 'PHP 8.0+',
      honestNoteBn:
        'যেকোনো কাস্টম PHP অ্যাপ্লিকেশনে এক্সট্রা লাইব্রেরি ছাড়াই PHP cURL দিয়ে রিকোয়েস্ট পাঠানো যায়।',
      honestNoteEn: 'Works on any custom PHP server using standard cURL without external packages.',
      stepsBn: [
        'API Key কোডে হার্ডকোড না করে এনভায়রনমেন্ট ভ্যারিয়েবলে রাখুন।',
        'সর্বদা JSON রেসপন্স ও HTTP status কোড (201 = সফল) পরীক্ষা করুন।',
      ],
      stepsEn: [
        'Store your SendX API Key in environment variables rather than committing it.',
        'Check HTTP 201 / 202 and response ok === true.',
      ],
      code: `<?php
function sendx_send_sms(string $to, string $message, string $type = 'alert'): array {
  $ch = curl_init('${origin}/api/v1/sms/send');
  curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 10,
    CURLOPT_HTTPHEADER => [
      'Authorization: Bearer ' . getenv('SENDX_API_KEY'),
      'Content-Type: application/json',
    ],
    CURLOPT_POSTFIELDS => json_encode([
      'to' => $to,
      'message' => $message,
      'type' => $type,
    ]),
  ]);
  $raw = curl_exec($ch);
  $httpStatus = curl_getinfo($ch, CURLINFO_HTTP_CODE);
  curl_close($ch);
  return ['status' => $httpStatus, 'body' => json_decode((string) $raw, true)];
}`,
    },
    {
      id: 'laravel',
      titleBn: 'Laravel অ্যাপ্লিকেশন (Http Client)',
      titleEn: 'Laravel (Illuminate Http Client)',
      badgeBn: 'Laravel 9 / 10 / 11',
      badgeEn: 'Laravel 9 / 10 / 11',
      honestNoteBn:
        'Laravel-এর বিল্ট-ইন Http facade এবং .env কনফিগারেশন দিয়ে পরিষ্কারভাবে যুক্ত করা যায়।',
      honestNoteEn: 'Uses Laravel built-in Http facade with .env credentials.',
      stepsBn: [
        '.env ফাইলে SENDX_BASE_URL ও SENDX_API_KEY যোগ করুন।',
        'নিচের সার্ভিস ফাংশনটি আপনার কন্ট্রোলার বা জবে ব্যবহার করুন।',
      ],
      stepsEn: [
        'Add SENDX_BASE_URL and SENDX_API_KEY to your .env file.',
        'Call the Http::withToken(...) helper inside your notification or job.',
      ],
      code: `<?php
use Illuminate\\Support\\Facades\\Http;

$response = Http::withToken(config('services.sendx.key'))
  ->withHeaders([
    'Idempotency-Key' => 'laravel-' . $orderId,
  ])
  ->timeout(10)
  ->post('${origin}/api/v1/sms/send', [
    'to' => $customerPhone,
    'message' => 'আপনার ভেরিফিকেশন কোড: ' . $otpCode,
    'type' => 'otp',
  ]);

if ($response->failed()) {
  logger()->warning('SendX SMS failed', $response->json() ?? []);
}`,
    },
    {
      id: 'recharge_html',
      titleBn: 'রিচার্জ বাটন এম্বেড (HTML / JS)',
      titleEn: 'Hosted Recharge Button Embed (HTML / JS)',
      badgeBn: 'নো-কোড পোর্টাল রিচার্জ লিংক',
      badgeEn: 'Hosted Recharge Link',
      honestNoteBn:
        'আপনার ওয়েবসাইট বা ড্যাশবোর্ডে সরাসরি SMS রিচার্জ বাটন যোগ করতে ওয়েবসাইট ট্যাব থেকে টোকেনযুক্ত রিচার্জ লিংক কপি করুন।',
      honestNoteEn: 'Copy a website recharge link from your Websites tab to let clients/staff top up safely.',
      stepsBn: [
        'মার্চেন্ট প্যানেলের "ওয়েবসাইট" ট্যাব থেকে আপনার ওয়েবসাইটের রিচার্জ লিংক বা HTML কোড কপি করুন।',
        'লিংকে কোনো API Key বা গ্রাহকের গোপন তথ্য থাকে না।',
      ],
      stepsEn: [
        'Copy the unique recharge link or snippet from the Websites tab.',
        'Public recharge links expose zero PII or API keys.',
      ],
      code: `<a
  href="${origin}/recharge/YOUR_WEBSITE_RECHARGE_TOKEN"
  target="_blank"
  rel="noopener noreferrer"
  style="display:inline-block;padding:12px 20px;background:#0E6B5C;color:#ffffff;font-weight:600;border-radius:12px;text-decoration:none;"
>
  SMS ব্যালেন্স রিচার্জ করুন
</a>`,
    },
    {
      id: 'otp_recipe',
      titleBn: 'নিজের ওয়েবসাইটে OTP সিস্টেম গাইড',
      titleEn: 'OTP System Recipe for Your Website',
      badgeBn: 'গুরুত্বপূর্ণ সিস্টেম নিয়ম',
      badgeEn: 'Important Responsibility Split',
      honestNoteBn:
        'SendX BD কখনোই আপনার গ্রাহকের OTP কোড তৈরি বা সংরক্ষণ করে না এবং কোনো ব্র্যান্ড-নেম মাস্কিং দেয় না। আপনার সার্ভার নিজে OTP তৈরি ও সংরক্ষণ করবে, SendX API দিয়ে পাঠাবে এবং নিজেই যাচাই করবে।',
      honestNoteEn:
        'SendX BD NEVER generates or stores OTP codes for your end users, and SMS always displays the gateway SIM number. Your server generates, hashes/stores, sends via SendX API, and verifies the OTP.',
      stepsBn: [
        'ধাপ ১ (আপনার সার্ভার): ৬ সংখ্যার র‍্যান্ডম OTP তৈরি করে হ্যাশসহ ৫ মিনিটের মেয়াদ দিয়ে আপনার ডাটাবেস/Redis-এ রাখুন।',
        'ধাপ ২ (SendX API): POST /api/v1/sms/send-এ type: "otp" দিয়ে বার্তা পাঠান (উচ্চ অগ্রাধিকার পাবে)।',
        'ধাপ ৩ (আপনার সার্ভার): ব্যবহারকারী কোড দিলে আপনার সংরক্ষিত হ্যাশের সাথে মিলিয়ে যাচাই করুন এবং মেয়াদ শেষে বাতিল করুন।',
      ],
      stepsEn: [
        'Step 1 (Your Server): Generate a cryptographic 6-digit OTP, store its hash with a 5-min TTL.',
        'Step 2 (SendX API): Call POST /api/v1/sms/send with type: "otp" for high priority queuing.',
        'Step 3 (Your Server): Verify the user-entered code against your stored hash with attempt limits.',
      ],
      code: `import crypto from "node:crypto";

// 1. Your server generates and stores the OTP (SendX never stores OTPs)
const otp = String(crypto.randomInt(100000, 1000000));
await myDatabase.saveOtpHash({ phone: "01712345678", hash: sha256(otp), expiresInSec: 300 });

// 2. Send the OTP message via SendX BD API (priority = high)
await fetch("${origin}/api/v1/sms/send", {
  method: "POST",
  headers: {
    "Authorization": "Bearer " + process.env.SENDX_API_KEY,
    "Content-Type": "application/json"
  },
  body: JSON.stringify({
    to: "01712345678",
    message: \`আপনার লগইন কোড: \${otp}। ৫ মিনিট মেয়াদ।\`,
    type: "otp"
  })
});`,
    },
  ];
}

// =============================================================================
// Default Owner-Editable Docs Intro & Developer FAQs
// =============================================================================

export const DEFAULT_DEVELOPER_FAQS: DeveloperFaqItem[] = [
  {
    id: 'dev_faq_1',
    questionBn: 'SMS-এ কি আমাদের ব্র্যান্ডের নাম দেখা যাবে?',
    questionEn: 'Will our brand name appear as the SMS Sender ID?',
    answerBn:
      'না। সব SMS গেটওয়ে ফোনের আসল SIM নম্বর থেকে পাঠানো হয় — কোনো ব্র্যান্ড-নেম মাস্কিং নেই। তাই বার্তার ভেতরেই আপনার প্রতিষ্ঠানের নাম উল্লেখ করুন।',
    answerEn:
      'No. All SMS are delivered from gateway phone SIM numbers without brand-name masking. Include your business name inside the message body.',
  },
  {
    id: 'dev_faq_2',
    questionBn: 'স্যান্ডবক্স টেস্ট কী (sxb_test_) দিয়ে কি লাইভ SMS যাবে?',
    questionEn: 'Does the sandbox key (sxb_test_) send real SMS or charge balance?',
    answerBn:
      'না। স্যান্ডবক্স কী সম্পূর্ণ আলাদা এবং ফ্রি — এতে কোনো আসল SIM ব্যবহার হয় না বা ওয়ালেট ব্যালেন্স কাটে না।',
    answerEn:
      'No. Sandbox keys are completely isolated and free — they never use real SIMs or deduct live wallet balance.',
  },
  {
    id: 'dev_faq_3',
    questionBn: 'বাংলা ও ইংরেজি SMS-এর পার্ট (Part) কীভাবে হিসাব হয়?',
    questionEn: 'How are SMS parts counted for Bangla vs English?',
    answerBn:
      'ইংরেজি/GSM-7 বার্তা ১৬০ অক্ষর পর্যন্ত ১ পার্ট (একাধিক পার্ট হলে প্রতি ১৫৩ অক্ষরে ১ পার্ট)। বাংলা বা Unicode বার্তা ৭০ অক্ষর পর্যন্ত ১ পার্ট (একাধিক পার্ট হলে প্রতি ৬৭ অক্ষরে ১ পার্ট)।',
    answerEn:
      'English/GSM-7 fits 160 chars per single SMS (153 chars/part when multi-part). Bangla/Unicode fits 70 chars per single SMS (67 chars/part when multi-part).',
  },
  {
    id: 'dev_faq_4',
    questionBn: 'Idempotency-Key কেন ব্যবহার করব?',
    questionEn: 'Why should I send Idempotency-Key?',
    answerBn:
      'নেটওয়ার্ক সমস্যার কারণে আপনার সার্ভার একই রিকোয়েস্ট দ্বিতীয়বার পাঠালে Idempotency-Key থাকলে SendX দ্বিতীয়বার ব্যালেন্স না কেটে আগের সফল ফলাফল ফেরত দেয়।',
    answerEn:
      'If your server retries a timed-out request, passing a unique Idempotency-Key ensures SendX returns the previous response instead of sending or charging twice.',
  },
];

export const DEFAULT_DEVELOPER_DOCS_CMS: Omit<DeveloperDocsCmsConfig, 'updatedAt'> = {
  introBn:
    'আপনার ওয়েবসাইট, WooCommerce স্টোর বা অ্যাপে SendX BD যুক্ত করতে নিচের ধাপে ধাপে ডকুমেন্টেশন অনুসরণ করুন। প্রথমে বিনামূল্যে স্যান্ডবক্স কী দিয়ে সম্পূর্ণ ইন্টিগ্রেশন পরীক্ষা করুন, তারপর লাইভ কী চালু করুন।',
  introEn:
    'Follow these guides to integrate SendX BD with your website, WooCommerce store, or app. Test everything free using your sandbox key before switching to live.',
  faqs: DEFAULT_DEVELOPER_FAQS,
};

export function sanitizeDeveloperDocsCms(
  input: Partial<DeveloperDocsCmsConfig> | null | undefined
): Omit<DeveloperDocsCmsConfig, 'updatedAt'> {
  const cleanStr = (v: unknown, fallback: string, max: number) =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : fallback;

  const rawFaqs = Array.isArray(input?.faqs) ? input!.faqs : DEFAULT_DEVELOPER_FAQS;
  const faqs: DeveloperFaqItem[] = rawFaqs
    .slice(0, 25)
    .map((f, idx) => ({
      id: typeof f?.id === 'string' && f.id.trim() ? f.id.trim().slice(0, 64) : `dev_faq_${idx + 1}`,
      questionBn: typeof f?.questionBn === 'string' ? f.questionBn.trim().slice(0, 240) : '',
      questionEn: typeof f?.questionEn === 'string' ? f.questionEn.trim().slice(0, 240) : '',
      answerBn: typeof f?.answerBn === 'string' ? f.answerBn.trim().slice(0, 1200) : '',
      answerEn: typeof f?.answerEn === 'string' ? f.answerEn.trim().slice(0, 1200) : '',
    }))
    .filter((f) => f.questionBn && f.answerBn);

  return {
    introBn: cleanStr(input?.introBn, DEFAULT_DEVELOPER_DOCS_CMS.introBn, 1500),
    introEn: cleanStr(input?.introEn, DEFAULT_DEVELOPER_DOCS_CMS.introEn, 1500),
    faqs: faqs.length > 0 ? faqs : DEFAULT_DEVELOPER_FAQS,
  };
}

// =============================================================================
// Going-Live Checklist Evaluator (Merchant Dashboard — Real State Only)
// =============================================================================

export function evaluateMerchantGoingLiveChecklist(params: {
  sandboxMessageCount: number;
  hasSuccessfulWebhook: boolean;
  liveSmsBalance: number;
  totalCreditsGiven: number;
  totalLiveMessages: number;
  isSingleUserMode: boolean;
}): GoingLiveChecklistResult {
  const sandboxTestDone = params.sandboxMessageCount > 0;
  const webhookReceivedDone = params.hasSuccessfulWebhook;
  const liveBalanceAddedDone =
    params.isSingleUserMode || params.liveSmsBalance > 0 || params.totalCreditsGiven > 0;
  const firstLiveSmsDone = params.totalLiveMessages > 0;

  const items: GoingLiveChecklistItem[] = [
    {
      id: 'sandbox_test',
      labelBn: 'প্রথম স্যান্ডবক্স টেস্ট SMS পাঠানো হয়েছে',
      labelEn: 'Sandbox test SMS sent',
      done: sandboxTestDone,
      targetTab: 'playground',
    },
    {
      id: 'webhook_ok',
      labelBn: 'টেস্ট বা ডেলিভারি Webhook সফলভাবে পৌঁছেছে',
      labelEn: 'Webhook test or delivery received',
      done: webhookReceivedDone,
      targetTab: 'apikey',
    },
    {
      id: 'live_balance',
      labelBn: params.isSingleUserMode ? 'নিজস্ব গেটওয়ে ও লাইভ কী প্রস্তুত' : 'লাইভ SMS ব্যালেন্স যোগ হয়েছে',
      labelEn: params.isSingleUserMode ? 'Gateway & live API ready' : 'Live SMS balance added',
      done: liveBalanceAddedDone,
      targetTab: params.isSingleUserMode ? 'apikey' : 'plans',
    },
    {
      id: 'first_live_sms',
      labelBn: 'প্রথম লাইভ SMS পাঠানো হয়েছে',
      labelEn: 'First live SMS sent',
      done: firstLiveSmsDone,
      targetTab: 'send',
    },
  ];

  const completedCount = items.filter((i) => i.done).length;
  return {
    items,
    completedCount,
    totalCount: items.length,
    allComplete: completedCount === items.length,
  };
}
