// =============================================================================
// Prompt 10 Pure Business Rules:
// Theme & Dark Brand Contrast, Preferences, Localization, Dual-Portal PWA
// Manifest Generation, Offline Honesty & UI Chrome Translation
// =============================================================================

import type {
  LanguagePreference,
  TextSizePreference,
  ThemePreference,
  UserPreferences,
} from '../types/models';
import {
  convertBengaliDigitsToAscii,
  EXACT_BN_TO_EN,
  PHRASE_BN_TO_EN,
} from './bnToEnDict';

// Exact Prompt 10 Dark Mode Palette
export const DARK_PALETTE = {
  background: '#0F1F1C',
  cardSurface: '#1A2E2A',
  elevatedSurface: '#142623',
  primary: '#2FA38C',
  primaryHover: '#268C78',
  primarySoft: 'rgba(47, 163, 140, 0.16)',
  accentMarigold: '#E9A426',
  textPrimary: '#F2EFE9',
  textSecondary: '#B9C4BF',
  border: '#2C423C',
  danger: '#E5735C',
  success: '#4CC38A',
  warning: '#E9A426',
} as const;

export const LIGHT_PALETTE = {
  background: '#FAF6F0',
  cardSurface: '#FFFFFF',
  primary: '#0E6B5C',
  primaryHover: '#0B564A',
  primarySoft: '#EEF6F4',
  accentMarigold: '#E9A426',
  textPrimary: '#1A2421',
  textSecondary: '#5A6A65',
  border: '#E8E2D9',
  danger: '#9B1C1C',
  success: '#0E6B5C',
  warning: '#A66E0A',
} as const;

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  theme: 'system',
  language: 'bn',
  textSize: 'md',
  highContrast: false,
  reduceMotion: false,
};

export function sanitizeUserPreferences(input: unknown): UserPreferences {
  if (!input || typeof input !== 'object') {
    return { ...DEFAULT_USER_PREFERENCES };
  }
  const obj = input as Record<string, unknown>;
  const theme: ThemePreference =
    obj.theme === 'light' || obj.theme === 'dark' || obj.theme === 'system'
      ? obj.theme
      : DEFAULT_USER_PREFERENCES.theme;
  const language: LanguagePreference =
    obj.language === 'en' || obj.language === 'bn'
      ? obj.language
      : DEFAULT_USER_PREFERENCES.language;
  const textSize: TextSizePreference =
    obj.textSize === 'sm' ||
    obj.textSize === 'md' ||
    obj.textSize === 'lg' ||
    obj.textSize === 'xl'
      ? obj.textSize
      : DEFAULT_USER_PREFERENCES.textSize;
  const highContrast = obj.highContrast === true;
  const reduceMotion = obj.reduceMotion === true;

  return {
    theme,
    language,
    textSize,
    highContrast,
    reduceMotion,
  };
}

export function resolveEffectiveTheme(
  theme: ThemePreference,
  systemPrefersDark: boolean
): 'light' | 'dark' {
  if (theme === 'dark') return 'dark';
  if (theme === 'light') return 'light';
  return systemPrefersDark ? 'dark' : 'light';
}

// Hex color helpers for ensuring readable buyer brand accent in Dark Mode
function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = (hex || '').trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function relativeLuminance(r: number, g: number, b: number): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function resolveBrandCssTokens(params: {
  accentColor?: string | null;
  accentHover?: string | null;
  accentSoft?: string | null;
  effectiveTheme: 'light' | 'dark';
}): { primary: string; hover: string; soft: string; buttonText: string } {
  const rawPrimary = (params.accentColor || LIGHT_PALETTE.primary).trim().toUpperCase();
  const isDefaultTeal = rawPrimary === '#0E6B5C' || rawPrimary === '#0B564A';

  if (params.effectiveTheme === 'light') {
    return {
      primary: params.accentColor || LIGHT_PALETTE.primary,
      hover: params.accentHover || LIGHT_PALETTE.primaryHover,
      soft: params.accentSoft || LIGHT_PALETTE.primarySoft,
      buttonText: '#FFFFFF',
    };
  }

  // Dark Mode: default Deep Teal brightens to exact #2FA38C
  if (isDefaultTeal) {
    return {
      primary: DARK_PALETTE.primary,
      hover: DARK_PALETTE.primaryHover,
      soft: DARK_PALETTE.primarySoft,
      buttonText: '#FFFFFF',
    };
  }

  // Custom buyer brand accent in Dark Mode: brighten dark hues so they pop cleanly
  // on #1A2E2A card surfaces while keeping crisp white text contrast on buttons.
  const rgb = parseHexRgb(rawPrimary);
  if (!rgb) {
    return {
      primary: DARK_PALETTE.primary,
      hover: DARK_PALETTE.primaryHover,
      soft: DARK_PALETTE.primarySoft,
      buttonText: '#FFFFFF',
    };
  }

  let [r, g, b] = rgb;
  const lum = relativeLuminance(r, g, b);
  if (lum < 0.22) {
    // Lift toward light while preserving hue & keeping white button text readable
    const lift = 0.28;
    r = r + (255 - r) * lift;
    g = g + (255 - g) * lift;
    b = b + (255 - b) * lift;
  }
  const darkPrimary = rgbToHex(r, g, b);
  const darkHover = rgbToHex(r * 0.88, g * 0.88, b * 0.88);
  const darkSoft = `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, 0.18)`;
  const finalLum = relativeLuminance(r, g, b);
  const buttonText = finalLum > 0.55 ? '#0F1F1C' : '#FFFFFF';

  return {
    primary: darkPrimary,
    hover: darkHover,
    soft: darkSoft,
    buttonText,
  };
}

// =============================================================================
// Asia/Dhaka Bilingual Date/Time & Offline Honesty Helpers
// =============================================================================

export function formatDhakaTimeHHMM(ms: number | null, _language: LanguagePreference): string {
  if (!ms || !Number.isFinite(ms)) return '--:--';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ms));
  } catch {
    return '--:--';
  }
}

export function formatOfflineBannerText(
  lastSyncMs: number | null,
  language: LanguagePreference
): string {
  const hhmm = formatDhakaTimeHHMM(lastSyncMs, language);
  if (language === 'en') {
    return lastSyncMs
      ? `You are offline — last updated ${hhmm}`
      : 'You are offline — showing last saved data';
  }
  return lastSyncMs
    ? `ইন্টারনেট নেই — শেষ আপডেট ${hhmm}`
    : 'ইন্টারনেট নেই — সর্বশেষ সংরক্ষিত তথ্য দেখানো হচ্ছে';
}

export function formatLastKnownBadgeText(
  lastSyncMs: number | null,
  language: LanguagePreference
): string {
  const hhmm = formatDhakaTimeHHMM(lastSyncMs, language);
  if (language === 'en') {
    return lastSyncMs ? `Last known · ${hhmm}` : 'Last known';
  }
  return lastSyncMs ? `সর্বশেষ তথ্য · ${hhmm}` : 'সর্বশেষ তথ্য';
}

export function getOfflineBlockedMessage(language: LanguagePreference): string {
  if (language === 'en') {
    return 'You are offline — this action cannot be completed without internet. Reconnect and try again.';
  }
  return 'ইন্টারনেট সংযোগ নেই — অফলাইনে এই কাজটি করা যাবে না। ইন্টারনেটে যুক্ত হয়ে আবার চেষ্টা করুন।';
}

export function formatLocalizedDateTime(
  ms: number | null | undefined,
  language: LanguagePreference
): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  try {
    return new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'bn-BD', {
      timeZone: 'Asia/Dhaka',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return '—';
  }
}

export function formatMoneyBdt(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `৳${safe.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

// =============================================================================
// Dual-Portal PWA Web App Manifest Builder (Merchant /login vs Admin /admin)
// =============================================================================

export type PwaPortalScope = 'merchant' | 'admin' | 'public';

export interface PwaManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose: 'any' | 'maskable';
}

export interface PwaManifestShortcut {
  name: string;
  short_name: string;
  url: string;
  description?: string;
}

export interface PwaWebManifest {
  id: string;
  name: string;
  short_name: string;
  description: string;
  start_url: string;
  scope: string;
  display: 'standalone';
  background_color: string;
  theme_color: string;
  lang: LanguagePreference;
  icons: PwaManifestIcon[];
  shortcuts?: PwaManifestShortcut[];
}

function makeShortName(raw: string, fallback: string): string {
  const clean = (raw || fallback).trim().replace(/\s+/g, ' ');
  if (clean.length <= 12) return clean;
  return clean.slice(0, 12).trim();
}

export function buildPortalWebManifest(params: {
  portal: PwaPortalScope;
  brandName: string;
  accentColor?: string | null;
  language?: LanguagePreference;
  logoVersion?: string | null;
}): PwaWebManifest {
  const brand = (params.brandName || 'SendX BD').trim().slice(0, 40) || 'SendX BD';
  const lang: LanguagePreference = params.language === 'en' ? 'en' : 'bn';
  const themeColor =
    params.accentColor && /^#[0-9a-fA-F]{6}$/.test(params.accentColor.trim())
      ? params.accentColor.trim()
      : LIGHT_PALETTE.primary;
  const v = params.logoVersion ? `?v=${encodeURIComponent(params.logoVersion)}` : '';

  const icons: PwaManifestIcon[] = [
    {
      src: `/pwa-icon-192.png${v}`,
      sizes: '192x192',
      type: 'image/png',
      purpose: 'any',
    },
    {
      src: `/pwa-icon-512.png${v}`,
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any',
    },
    {
      src: `/pwa-icon-maskable-512.png${v}`,
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable',
    },
  ];

  if (params.portal === 'admin') {
    return {
      id: '/admin',
      name: `${brand} Admin`,
      short_name: makeShortName(`${brand.slice(0, 6)} Admin`, 'Admin'),
      description:
        lang === 'en'
          ? `${brand} Admin Portal — gateway phones, reports and system operations.`
          : `${brand} অ্যাডমিন পোর্টাল — গেটওয়ে ফোন, রিপোর্ট ও সিস্টেম পরিচালনা।`,
      start_url: '/admin',
      scope: '/admin',
      display: 'standalone',
      background_color: '#0F1F1C',
      theme_color: themeColor,
      lang,
      icons,
      shortcuts: [
        {
          name: lang === 'en' ? 'Dashboard' : 'ড্যাশবোর্ড',
          short_name: lang === 'en' ? 'Dashboard' : 'ড্যাশবোর্ড',
          url: '/admin',
        },
        {
          name: lang === 'en' ? 'Reports' : 'রিপোর্ট',
          short_name: lang === 'en' ? 'Reports' : 'রিপোর্ট',
          url: '/admin/reports',
        },
        {
          name: lang === 'en' ? 'Gateway Phone' : 'গেটওয়ে ফোন',
          short_name: lang === 'en' ? 'Gateway' : 'গেটওয়ে',
          url: '/admin/gateway',
        },
      ],
    };
  }

  if (params.portal === 'merchant') {
    return {
      id: '/login',
      name: brand,
      short_name: makeShortName(brand, 'SendX BD'),
      description:
        lang === 'en'
          ? `${brand} Merchant Portal — send SMS, check balance and view history.`
          : `${brand} মার্চেন্ট পোর্টাল — SMS পাঠান, ব্যালেন্স ও ইতিহাস দেখুন।`,
      start_url: '/login',
      scope: '/login',
      display: 'standalone',
      background_color: '#FAF6F0',
      theme_color: themeColor,
      lang,
      icons,
      shortcuts: [
        {
          name: lang === 'en' ? 'Send SMS' : 'SMS পাঠান',
          short_name: lang === 'en' ? 'Send SMS' : 'SMS পাঠান',
          url: '/login/send',
        },
        {
          name: lang === 'en' ? 'Balance & Recharge' : 'ব্যালেন্স/রিচার্জ',
          short_name: lang === 'en' ? 'Recharge' : 'রিচার্জ',
          url: '/login/plans',
        },
        {
          name: lang === 'en' ? 'History' : 'ইতিহাস',
          short_name: lang === 'en' ? 'History' : 'ইতিহাস',
          url: '/login/history',
        },
      ],
    };
  }

  return {
    id: '/',
    name: brand,
    short_name: makeShortName(brand, 'SendX BD'),
    description:
      lang === 'en'
        ? `${brand} — Bulk SMS and OTP API Gateway platform.`
        : `${brand} — বাংলাদেশের Bulk SMS ও OTP API গেটওয়ে প্ল্যাটফর্ম।`,
    start_url: '/login',
    scope: '/',
    display: 'standalone',
    background_color: '#FAF6F0',
    theme_color: themeColor,
    lang,
    icons,
  };
}

// =============================================================================
// UI Chrome Bengali -> English Deterministic Translator
// =============================================================================

const BENGALI_CHAR_RE = /[\u0980-\u09F2\u09F4-\u09FF]/;

export function hasBengaliChars(text: string): boolean {
  return BENGALI_CHAR_RE.test(text);
}

export function translateUiTextToEnglish(raw: string): string {
  if (!raw || !hasBengaliChars(raw)) return raw;

  const leading = raw.match(/^\s*/)?.[0] ?? '';
  const trailing = raw.match(/\s*$/)?.[0] ?? '';
  const core = raw.trim();
  if (!core) return raw;

  // 1. Exact lookup
  const exact = EXACT_BN_TO_EN[core];
  if (exact) {
    return `${leading}${exact}${trailing}`;
  }

  // 2. Exact lookup without trailing colon / punctuation
  const strippedPunct = core.replace(/[।:!?]+$/, '').trim();
  const punctSuffix = core.slice(strippedPunct.length);
  if (strippedPunct && EXACT_BN_TO_EN[strippedPunct]) {
    const enPunct = punctSuffix.replace(/।/g, '.');
    return `${leading}${EXACT_BN_TO_EN[strippedPunct]}${enPunct}${trailing}`;
  }

  // 3. Phrase-level replacements + Bengali digits -> ASCII digits
  let translated = convertBengaliDigitsToAscii(core);
  for (const [pattern, replacement] of PHRASE_BN_TO_EN) {
    translated = translated.replace(pattern, replacement);
  }

  // 4. Token-level exact dictionary replacement on remaining Bengali phrases separated by · / | ( )
  if (hasBengaliChars(translated)) {
    const parts = translated.split(/(\s*[·|()\/—–:-]\s*)/);
    translated = parts
      .map((part) => {
        const t = part.trim();
        if (!t || !hasBengaliChars(t)) return part;
        const found = EXACT_BN_TO_EN[t];
        if (!found) return part;
        const l = part.match(/^\s*/)?.[0] ?? '';
        const r = part.match(/\s*$/)?.[0] ?? '';
        return `${l}${found}${r}`;
      })
      .join('');
  }

  // 5. Strip Bengali numeric classifier suffixes attached to digits (e.g., "25টি" -> "25")
  translated = translated.replace(/(\d+)\s?(?:টি|টা)(?![\u0980-\u09FF])/g, '$1');

  return `${leading}${translated.replace(/।/g, '.')}${trailing}`;
}

// Strict service-worker URL safety check (never cache API, Auth, or Firestore endpoints)
export function isUrlSafeForSwStaticCache(urlString: string, origin: string): boolean {
  try {
    const u = new URL(urlString, origin);
    if (u.origin !== origin) {
      // Allow Google Fonts stylesheets/woff2 only
      return (
        u.hostname === 'fonts.googleapis.com' ||
        u.hostname === 'fonts.gstatic.com'
      );
    }
    if (u.pathname.startsWith('/api/')) return false;
    if (u.pathname.startsWith('/__')) return false;
    return true;
  } catch {
    return false;
  }
}
