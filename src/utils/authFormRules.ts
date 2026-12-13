// =============================================================================
// Pure Client-Side Validation Rules for Merchant Auth Forms
// =============================================================================

export type AuthFormMode = 'login' | 'register' | 'reset';
export type PasswordStrengthLevel = 'weak' | 'medium' | 'strong';

export interface PasswordStrengthResult {
  level: PasswordStrengthLevel;
  score: number;
  labelBn: string;
  labelEn: string;
}

export interface MerchantAuthFieldErrors {
  name?: string;
  email?: string;
  password?: string;
  phone?: string;
  terms?: string;
}

export function isValidEmailAddress(raw: string): boolean {
  const clean = raw.trim();
  if (!clean || clean.length > 160) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean);
}

export function validateOptionalBdPhone(raw: string): {
  valid: boolean;
  normalized: string | null;
} {
  const clean = raw.trim().replace(/[\s\-()]/g, '');
  if (!clean) {
    return { valid: true, normalized: null };
  }
  let normalized = clean;
  if (normalized.startsWith('+880')) {
    normalized = `0${normalized.slice(4)}`;
  } else if (normalized.startsWith('880') && normalized.length === 13) {
    normalized = `0${normalized.slice(3)}`;
  }
  if (/^01[3-9]\d{8}$/.test(normalized)) {
    return { valid: true, normalized };
  }
  return { valid: false, normalized: null };
}

export function evaluatePasswordStrength(password: string): PasswordStrengthResult {
  if (!password || password.length < 6) {
    return { level: 'weak', score: 0, labelBn: 'দুর্বল', labelEn: 'Weak' };
  }
  let score = 1;
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score += 1;
  if (/\d/.test(password)) score += 1;
  if (/[^a-zA-Z0-9]/.test(password)) score += 1;

  if (score >= 4) {
    return { level: 'strong', score, labelBn: 'শক্তিশালী', labelEn: 'Strong' };
  }
  if (score >= 2) {
    return { level: 'medium', score, labelBn: 'মাঝারি', labelEn: 'Medium' };
  }
  return { level: 'weak', score, labelBn: 'দুর্বল', labelEn: 'Weak' };
}

export function validateMerchantAuthForm(params: {
  mode: AuthFormMode;
  name: string;
  email: string;
  password: string;
  phone: string;
  acceptedTerms: boolean;
  language: 'bn' | 'en';
}): { valid: boolean; errors: MerchantAuthFieldErrors } {
  const { mode, name, email, password, phone, acceptedTerms, language } = params;
  const isEn = language === 'en';
  const errors: MerchantAuthFieldErrors = {};

  if (mode === 'register') {
    const cleanName = name.trim();
    if (!cleanName) {
      errors.name = isEn ? 'Please enter your name.' : 'আপনার নাম লিখুন।';
    } else if (cleanName.length < 2) {
      errors.name = isEn
        ? 'Name must be at least 2 characters.'
        : 'নাম কমপক্ষে ২ অক্ষরের হতে হবে।';
    }
  }

  const cleanEmail = email.trim();
  if (!cleanEmail) {
    errors.email = isEn ? 'Please enter your email address.' : 'আপনার ইমেইল ঠিকানা লিখুন।';
  } else if (!isValidEmailAddress(cleanEmail)) {
    errors.email = isEn
      ? 'Please enter a valid email address.'
      : 'সঠিক ইমেইল ঠিকানা লিখুন।';
  }

  if (mode !== 'reset') {
    if (!password) {
      errors.password = isEn ? 'Please enter your password.' : 'পাসওয়ার্ড লিখুন।';
    } else if (password.length < 6) {
      errors.password = isEn
        ? 'Password must be at least 6 characters.'
        : 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।';
    }
  }

  if (mode === 'register') {
    const phoneCheck = validateOptionalBdPhone(phone);
    if (!phoneCheck.valid) {
      errors.phone = isEn
        ? 'Enter a valid Bangladeshi mobile number (e.g. 01712345678).'
        : 'সঠিক বাংলাদেশী মোবাইল নম্বর দিন (যেমন: 01712345678)।';
    }

    if (!acceptedTerms) {
      errors.terms = isEn
        ? 'You must accept the Terms and Privacy Policy to register.'
        : 'অ্যাকাউন্ট তৈরি করতে শর্তাবলী ও গোপনীয়তা নীতিতে সম্মতি দিন।';
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export interface AdminAuthFieldErrors {
  email?: string;
  password?: string;
}

export function validateAdminAuthForm(params: {
  mode: 'login' | 'reset';
  email: string;
  password: string;
  language: 'bn' | 'en';
}): { valid: boolean; errors: AdminAuthFieldErrors } {
  const { mode, email, password, language } = params;
  const result = validateMerchantAuthForm({
    mode,
    name: '',
    email,
    password,
    phone: '',
    acceptedTerms: true,
    language,
  });

  const errors: AdminAuthFieldErrors = {};
  if (result.errors.email) errors.email = result.errors.email;
  if (result.errors.password) errors.password = result.errors.password;

  return {
    valid: Object.keys(errors).length === 0,
    errors,
  };
}

export interface LinkedProviderState {
  hasPassword: boolean;
  hasGoogle: boolean;
  bothLinked: boolean;
}

export function evaluateAccountLinkState(providerIds: readonly string[]): LinkedProviderState {
  const normalized = new Set(providerIds.map((id) => (id || '').trim().toLowerCase()));
  const hasPassword = normalized.has('password');
  const hasGoogle = normalized.has('google.com');
  return {
    hasPassword,
    hasGoogle,
    bothLinked: hasPassword && hasGoogle,
  };
}

export function validateLinkPasswordForm(params: {
  newPassword: string;
  confirmPassword: string;
  language: 'bn' | 'en';
}): { valid: boolean; error: string | null } {
  const { newPassword, confirmPassword, language } = params;
  const isEn = language === 'en';
  if (!newPassword) {
    return {
      valid: false,
      error: isEn ? 'Please enter a new password.' : 'নতুন পাসওয়ার্ড লিখুন।',
    };
  }
  if (newPassword.length < 6) {
    return {
      valid: false,
      error: isEn
        ? 'Password must be at least 6 characters.'
        : 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।',
    };
  }
  if (newPassword.length > 128) {
    return {
      valid: false,
      error: isEn
        ? 'Password is too long (max 128 characters).'
        : 'পাসওয়ার্ড সর্বোচ্চ ১২৮ অক্ষরের হতে পারে।',
    };
  }
  if (newPassword !== confirmPassword) {
    return {
      valid: false,
      error: isEn ? 'Passwords do not match.' : 'দুটি পাসওয়ার্ড মেলেনি।',
    };
  }
  return { valid: true, error: null };
}

export const AUTH_FLOW_TIMEOUT_MS = 15_000;

export class AuthTimeoutError extends Error {
  readonly code = 'AUTH_TIMEOUT';
  readonly messageBn: string;
  readonly messageEn: string;

  constructor(language: 'bn' | 'en' = 'bn') {
    const messageBn =
      'সার্ভার থেকে সাড়া পেতে বেশি সময় লাগছে (১৫ সেকেন্ডের বেশি)। অনুগ্রহ করে ইন্টারনেট সংযোগ যাচাই করে আবার চেষ্টা করুন।';
    const messageEn =
      'Server is taking too long to respond (over 15 seconds). Please check your connection and try again.';
    super(language === 'en' ? messageEn : messageBn);
    this.name = 'AuthTimeoutError';
    this.messageBn = messageBn;
    this.messageEn = messageEn;
  }

  getLocalizedMessage(language: 'bn' | 'en' = 'bn'): string {
    return language === 'en' ? this.messageEn : this.messageBn;
  }
}

export async function withAuthTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number = AUTH_FLOW_TIMEOUT_MS,
  language: 'bn' | 'en' = 'bn'
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new AuthTimeoutError(language));
        }, Math.max(500, timeoutMs));
      }),
    ]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}
