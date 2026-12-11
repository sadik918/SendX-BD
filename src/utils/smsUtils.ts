import type { SmsEncoding } from '../types/models';

export interface SmsAnalysis {
  encoding: SmsEncoding;
  charCount: number;
  parts: number;
  singleLimit: number;
  multiLimit: number;
  remainingInPart: number;
}

// Standard GSM 03.38 basic ASCII/Latin subset check.
// Any Bangla character or non-ASCII Unicode symbol switches encoding to 'unicode'.
const GSM_BASIC_REGEX = /^[\x20-\x7E\r\n]*$/;

/**
 * Calculates live SMS character count, encoding, and SMS parts.
 * - Bangla / Unicode: 70 chars = 1 SMS, then 67 chars per part.
 * - English / GSM: 160 chars = 1 SMS, then 153 chars per part.
 */
export function analyzeSmsText(text: string): SmsAnalysis {
  const charCount = text.length;
  if (charCount === 0) {
    return {
      encoding: 'gsm',
      charCount: 0,
      parts: 0,
      singleLimit: 160,
      multiLimit: 153,
      remainingInPart: 160,
    };
  }

  const isGsm = GSM_BASIC_REGEX.test(text);
  const encoding: SmsEncoding = isGsm ? 'gsm' : 'unicode';
  const singleLimit = isGsm ? 160 : 70;
  const multiLimit = isGsm ? 153 : 67;

  if (charCount <= singleLimit) {
    return {
      encoding,
      charCount,
      parts: 1,
      singleLimit,
      multiLimit,
      remainingInPart: singleLimit - charCount,
    };
  }

  const parts = Math.ceil(charCount / multiLimit);
  const remainingInPart = parts * multiLimit - charCount;

  return {
    encoding,
    charCount,
    parts,
    singleLimit,
    multiLimit,
    remainingInPart,
  };
}

const BD_PHONE_REGEX = /^(\+?88)?01[3-9][0-9]{8}$/;

export function validateBdPhone(raw: string): { valid: boolean; normalized: string } {
  const cleaned = raw.replace(/[\s\-()]/g, '').trim();
  if (!BD_PHONE_REGEX.test(cleaned)) {
    return { valid: false, normalized: cleaned };
  }
  return { valid: true, normalized: cleaned };
}

const DOMAIN_REGEX = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z]{2,})+$/;

export function normalizeAndValidateDomain(raw: string): { valid: boolean; normalized: string } {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .trim();

  if (!normalized || normalized.length < 3 || normalized.length > 120 || !DOMAIN_REGEX.test(normalized)) {
    return { valid: false, normalized };
  }
  return { valid: true, normalized };
}

/**
 * Masks an API key to show strictly the first 6 and last 4 characters.
 */
export function maskApiKey(rawKey: string): string {
  const clean = rawKey.trim();
  if (clean.length <= 10) {
    return `${clean.slice(0, 3)}...${clean.slice(-2)}`;
  }
  return `${clean.slice(0, 6)}••••••${clean.slice(-4)}`;
}

/**
 * Generates a cryptographically strong SendX BD API key.
 */
export function generateRawApiKey(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let token = '';
  for (let i = 0; i < bytes.length; i += 1) {
    token += alphabet[bytes[i] % alphabet.length];
  }
  return `sxb_${token}`;
}

export async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export interface SimStockCalculationInput {
  totalSmsBought: number;
  sentSmsCount: number;
}

export interface SimStockAlertThresholds {
  thresholdHigh: number;
  thresholdMedium: number;
  thresholdLow: number;
}

export type SimStockAlertLevel = 'ok' | 'high' | 'medium' | 'low' | 'empty';

export interface SimStockSummary {
  totalBought: number;
  totalSent: number;
  remaining: number;
  soldExceedsStock: boolean;
  deficit: number;
  alertLevel: SimStockAlertLevel;
}

export function computeSimStockSummary(
  entries: SimStockCalculationInput[],
  totalCreditsSold: number,
  thresholds: SimStockAlertThresholds
): SimStockSummary {
  let totalBought = 0;
  let totalSent = 0;
  for (const item of entries) {
    totalBought += Math.max(0, Math.floor(item.totalSmsBought));
    totalSent += Math.max(0, Math.floor(item.sentSmsCount));
  }
  const remaining = Math.max(0, totalBought - totalSent);
  const soldExceedsStock = totalCreditsSold > remaining;
  const deficit = Math.max(0, totalCreditsSold - remaining);

  let alertLevel: SimStockAlertLevel = 'ok';
  if (remaining <= 0) {
    alertLevel = 'empty';
  } else if (remaining <= thresholds.thresholdLow) {
    alertLevel = 'low';
  } else if (remaining <= thresholds.thresholdMedium) {
    alertLevel = 'medium';
  } else if (remaining <= thresholds.thresholdHigh) {
    alertLevel = 'high';
  }

  return {
    totalBought,
    totalSent,
    remaining,
    soldExceedsStock,
    deficit,
    alertLevel,
  };
}

export function canSendSms(
  balance: number,
  partsRequired: number,
  isActive: boolean
): { allowed: boolean; reasonBn: string | null } {
  if (!isActive) {
    return {
      allowed: false,
      reasonBn: 'আপনার অ্যাকাউন্ট সাময়িকভাবে নিষ্ক্রিয় করা হয়েছে। অনুগ্রহ করে অ্যাডমিনের সাথে যোগাযোগ করুন।',
    };
  }
  if (partsRequired <= 0) {
    return {
      allowed: false,
      reasonBn: 'অনুগ্রহ করে SMS টেক্সট লিখুন।',
    };
  }
  if (balance < partsRequired) {
    return {
      allowed: false,
      reasonBn: `পর্যাপ্ত SMS ব্যালেন্স নেই। এই মেসেজে ${partsRequired}টি SMS প্রয়োজন, কিন্তু আপনার ব্যালেন্স ${balance} SMS।`,
    };
  }
  return { allowed: true, reasonBn: null };
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat('en-US').format(Math.floor(Number.isFinite(n) ? n : 0));
}

export function formatDateTime(ts: { toDate?: () => Date } | Date | null | undefined): string {
  if (!ts) return '—';
  const date = typeof (ts as { toDate?: () => Date }).toDate === 'function'
    ? (ts as { toDate: () => Date }).toDate()
    : ts instanceof Date
      ? ts
      : null;
  if (!date || Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function formatDateOnly(ts: { toDate?: () => Date } | Date | null | undefined): string {
  if (!ts) return '—';
  const date = typeof (ts as { toDate?: () => Date }).toDate === 'function'
    ? (ts as { toDate: () => Date }).toDate()
    : ts instanceof Date
      ? ts
      : null;
  if (!date || Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}
