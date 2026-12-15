// =============================================================================
// Pure Portal Routing, Deep-Link & Access Control Rules (Prompt 07)
// =============================================================================

export type PortalContext =
  | 'public'
  | 'merchant'
  | 'admin'
  | 'recharge'
  | 'checkout'
  | 'claim'
  | 'status'
  | 'docs'
  | 'setup'
  | 'not_found';

export const MERCHANT_TABS = [
  'dashboard',
  'send',
  'campaigns',
  'contacts',
  'templates',
  'plans',
  'recharge',
  'apikey',
  'playground',
  'sandbox',
  'webhooks',
  'websites',
  'history',
  'ledger',
  'notifications',
  'support',
  'settings',
] as const;

export type MerchantTabId = (typeof MERCHANT_TABS)[number];

export const ADMIN_TABS = [
  'dashboard',
  'alerts',
  'gateway',
  'gateway_health',
  'payments',
  'plan_payments',
  'recharge_payments',
  'unclaimed_payments',
  'profit',
  'reports',
  'customers',
  'abuse',
  'support',
  'announcements',
  'plans',
  'recharge_packages',
  'coupons',
  'simstock',
  'queue',
  'providers',
  'licences',
  'branding',
  'app_update',
  'staff',
  'security',
  'backup',
  'health',
  'audits',
  'guide',
] as const;

export type AdminTabId = (typeof ADMIN_TABS)[number];

export type LegalDocRoute = 'terms' | 'privacy' | 'refund';

export interface ResolvedPortalRoute {
  portal: PortalContext;
  tenantSlug: string | null;
  setupToken: string | null;
  merchantTab: MerchantTabId;
  merchantApiSubTab: 'key' | 'webhook' | 'docs' | null;
  adminTab: AdminTabId;
  adminInviteToken: string | null;
  legalDoc: LegalDocRoute | null;
  rechargeToken: string | null;
  checkoutPlanId: string | null;
  authMode: 'login' | 'register' | 'reset';
  paymentReturnRef: string | null;
  paymentReturnStatus: 'success' | 'fail' | 'cancelled' | null;
}

export function normalizePathname(pathname: string): string {
  const clean = (pathname || '/').split('?')[0].split('#')[0].trim();
  if (!clean || clean === '/') return '/';
  return clean.endsWith('/') && clean.length > 1 ? clean.slice(0, -1) : clean;
}

export function buildTenantPrefixedPath(path: string, tenantSlug?: string | null): string {
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  if (!tenantSlug) return cleanPath;
  const prefix = `/t/${encodeURIComponent(tenantSlug)}`;
  return cleanPath === '/' ? prefix : `${prefix}${cleanPath}`;
}

const PLATFORM_MAIN_HOSTNAMES = new Set([
  'sendxbd.web.app',
  'sendxbd.firebaseapp.com',
  'localhost',
  '127.0.0.1',
]);

export function isPlatformMainHostname(hostname: string | null | undefined): boolean {
  if (!hostname || typeof hostname !== 'string') return false;
  const clean = hostname.trim().toLowerCase().replace(/:\d+$/, '');
  if (!clean) return false;
  if (PLATFORM_MAIN_HOSTNAMES.has(clean)) return true;
  if (clean.endsWith('.web.app') || clean.endsWith('.firebaseapp.com') || clean.endsWith('.run.app')) {
    return true;
  }
  return false;
}

export function shouldBlockOnTenantContext(
  hostname: string | null | undefined,
  urlTenantSlug: string | null | undefined
): boolean {
  if (urlTenantSlug && urlTenantSlug.trim().length > 0) return true;
  if (!hostname || typeof hostname !== 'string' || !hostname.trim()) return false;
  return !isPlatformMainHostname(hostname);
}

export function isAdminPortalPath(pathname: string): boolean {
  let p = normalizePathname(pathname).toLowerCase();
  const tMatch = /^\/t\/[a-z0-9-]+(\/.*)?$/.exec(p);
  if (tMatch) {
    p = normalizePathname(tMatch[1] || '/');
  }
  return p === '/admin' || p.startsWith('/admin/');
}

export function isMerchantPortalPath(pathname: string): boolean {
  let p = normalizePathname(pathname).toLowerCase();
  const tMatch = /^\/t\/[a-z0-9-]+(\/.*)?$/.exec(p);
  if (tMatch) {
    p = normalizePathname(tMatch[1] || '/');
  }
  return p === '/login' || p.startsWith('/login/');
}

export function parseMerchantTabFromPath(pathname: string): {
  tab: MerchantTabId;
  apiSubTab: 'key' | 'webhook' | 'docs' | null;
} {
  let p = normalizePathname(pathname).toLowerCase();
  const tMatch = /^\/t\/[a-z0-9-]+(\/.*)?$/.exec(p);
  if (tMatch) {
    p = normalizePathname(tMatch[1] || '/');
  }
  if (p === '/login' || p === '/login/dashboard') {
    return { tab: 'dashboard', apiSubTab: null };
  }
  if (p === '/login/docs') {
    return { tab: 'apikey', apiSubTab: 'docs' };
  }
  if (p === '/login/webhook') {
    return { tab: 'apikey', apiSubTab: 'webhook' };
  }
  if (p === '/login/webhooks') {
    return { tab: 'webhooks', apiSubTab: null };
  }
  if (p.startsWith('/login/')) {
    const seg = p.slice('/login/'.length).split('/')[0];
    if ((MERCHANT_TABS as readonly string[]).includes(seg)) {
      return { tab: seg as MerchantTabId, apiSubTab: null };
    }
  }
  return { tab: 'dashboard', apiSubTab: null };
}

export function parseAdminTabFromPath(pathname: string): AdminTabId {
  let p = normalizePathname(pathname).toLowerCase();
  const tMatch = /^\/t\/[a-z0-9-]+(\/.*)?$/.exec(p);
  if (tMatch) {
    p = normalizePathname(tMatch[1] || '/');
  }
  if (p === '/admin' || p === '/admin/dashboard') return 'dashboard';
  if (p.startsWith('/admin/')) {
    const rawSeg = p.slice('/admin/'.length).split('/')[0];
    const seg =
      rawSeg === 'gateway-health'
        ? 'gateway_health'
        : rawSeg === 'unclaimed-payments'
          ? 'unclaimed_payments'
          : rawSeg === 'plan-payments'
            ? 'plan_payments'
            : rawSeg === 'recharge-payments'
              ? 'recharge_payments'
              : rawSeg === 'recharge-packages'
                ? 'recharge_packages'
                : rawSeg === 'app-update'
                  ? 'app_update'
                  : rawSeg;
    if ((ADMIN_TABS as readonly string[]).includes(seg)) {
      return seg as AdminTabId;
    }
  }
  return 'dashboard';
}

export function buildMerchantTabPath(tab: MerchantTabId, tenantSlug?: string | null): string {
  const base = tab === 'dashboard' ? '/login' : `/login/${tab}`;
  return buildTenantPrefixedPath(base, tenantSlug);
}

export function buildAdminTabPath(tab: AdminTabId, tenantSlug?: string | null): string {
  const slug =
    tab === 'gateway_health'
      ? 'gateway-health'
      : tab === 'unclaimed_payments'
        ? 'unclaimed-payments'
        : tab === 'plan_payments'
          ? 'plan-payments'
          : tab === 'recharge_payments'
            ? 'recharge-payments'
            : tab === 'recharge_packages'
              ? 'recharge-packages'
              : tab === 'app_update'
                ? 'app-update'
                : tab;
  const base = tab === 'dashboard' ? '/admin' : `/admin/${slug}`;
  return buildTenantPrefixedPath(base, tenantSlug);
}

export function isSafePortalRedirectPath(
  candidate: string | null | undefined,
  portal: 'merchant' | 'admin'
): boolean {
  if (!candidate || typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return false;
  if (portal === 'admin') {
    return isAdminPortalPath(trimmed);
  }
  return isMerchantPortalPath(trimmed);
}

export function resolvePortalFromLocation(
  pathname: string,
  search: string = ''
): ResolvedPortalRoute {
  let norm = normalizePathname(pathname);
  let tenantSlug: string | null = null;
  const tenantPrefixMatch = /^\/t\/([a-z0-9][a-z0-9-]{1,48})(\/.*)?$/i.exec(norm);
  if (tenantPrefixMatch) {
    tenantSlug = tenantPrefixMatch[1].toLowerCase();
    norm = normalizePathname(tenantPrefixMatch[2] || '/');
  }

  const lower = norm.toLowerCase();
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const rawRefParam = (
    params.get('reference') ||
    params.get('ref') ||
    params.get('order_id') ||
    params.get('merchant_order_id') ||
    ''
  ).trim();
  const rawPayStatus = (
    params.get('payment') ||
    params.get('status') ||
    params.get('payment_status') ||
    ''
  )
    .trim()
    .toLowerCase();
  const parsedReturnStatus: 'success' | 'fail' | 'cancelled' | null =
    rawPayStatus === 'fail' || rawPayStatus === 'failed' || rawPayStatus === 'error'
      ? 'fail'
      : rawPayStatus === 'cancel' ||
          rawPayStatus === 'cancelled' ||
          rawPayStatus === 'canceled'
        ? 'cancelled'
        : rawPayStatus === 'success' ||
            rawPayStatus === 'paid' ||
            rawPayStatus === 'completed' ||
            rawPayStatus === 'verified'
          ? 'success'
          : null;
  const paymentReturnRef =
    params.get('payment') === 'return' && rawRefParam ? rawRefParam : null;
  const checkoutReturnRef = rawRefParam || null;
  const modeParam = params.get('mode');
  const authMode: 'login' | 'register' | 'reset' =
    modeParam === 'register' ? 'register' : modeParam === 'reset' ? 'reset' : 'login';

  const setupMatch = /^\/setup\/([^/?#]+)$/i.exec(norm);
  if (setupMatch) {
    return {
      portal: 'setup',
      tenantSlug,
      setupToken: decodeURIComponent(setupMatch[1]),
      merchantTab: 'dashboard',
      merchantApiSubTab: null,
      adminTab: 'dashboard',
      adminInviteToken: null,
      legalDoc: null,
      rechargeToken: null,
      checkoutPlanId: null,
      authMode: 'login',
      paymentReturnRef: null,
      paymentReturnStatus: null,
    };
  }

  if (lower === '/checkout' || lower === '/checkout/return') {
    return {
      portal: 'checkout',
      tenantSlug,
      setupToken: null,
      merchantTab: 'dashboard',
      merchantApiSubTab: null,
      adminTab: 'dashboard',
      adminInviteToken: null,
      legalDoc: null,
      rechargeToken: null,
      checkoutPlanId: null,
      authMode: 'login',
      paymentReturnRef: checkoutReturnRef,
      paymentReturnStatus: parsedReturnStatus,
    };
  }

  const checkoutMatch = /^\/checkout\/([^/?#]+)$/i.exec(norm);
  if (checkoutMatch) {
    return {
      portal: 'checkout',
      tenantSlug,
      setupToken: null,
      merchantTab: 'dashboard',
      merchantApiSubTab: null,
      adminTab: 'dashboard',
      adminInviteToken: null,
      legalDoc: null,
      rechargeToken: null,
      checkoutPlanId: decodeURIComponent(checkoutMatch[1]),
      authMode: 'login',
      paymentReturnRef: checkoutReturnRef,
      paymentReturnStatus: checkoutReturnRef ? parsedReturnStatus : null,
    };
  }

  if (lower === '/claim' || lower === '/claim-payment') {
    return {
      portal: 'claim',
      tenantSlug,
      setupToken: null,
      merchantTab: 'dashboard',
      merchantApiSubTab: null,
      adminTab: 'dashboard',
      adminInviteToken: null,
      legalDoc: null,
      rechargeToken: null,
      checkoutPlanId: null,
      authMode: 'login',
      paymentReturnRef,
      paymentReturnStatus: paymentReturnRef ? parsedReturnStatus : null,
    };
  }

  const rechargeMatch = /^\/recharge\/([^/?#]+)$/i.exec(norm);
  if (rechargeMatch) {
    return {
      portal: 'recharge',
      tenantSlug,
      setupToken: null,
      merchantTab: 'dashboard',
      merchantApiSubTab: null,
      adminTab: 'dashboard',
      adminInviteToken: null,
      legalDoc: null,
      rechargeToken: decodeURIComponent(rechargeMatch[1]),
      checkoutPlanId: null,
      authMode: 'login',
      paymentReturnRef,
      paymentReturnStatus: paymentReturnRef ? parsedReturnStatus : null,
    };
  }

  if (lower === '/status') {
    return {
      portal: 'status',
      tenantSlug,
      setupToken: null,
      merchantTab: 'dashboard',
      merchantApiSubTab: null,
      adminTab: 'dashboard',
      adminInviteToken: null,
      legalDoc: null,
      rechargeToken: null,
      checkoutPlanId: null,
      authMode: 'login',
      paymentReturnRef: null,
      paymentReturnStatus: null,
    };
  }

  if (lower === '/docs' || lower.startsWith('/docs/')) {
    return {
      portal: 'docs',
      tenantSlug,
      setupToken: null,
      merchantTab: 'dashboard',
      merchantApiSubTab: null,
      adminTab: 'dashboard',
      adminInviteToken: null,
      legalDoc: null,
      rechargeToken: null,
      checkoutPlanId: null,
      authMode: 'login',
      paymentReturnRef: null,
      paymentReturnStatus: null,
    };
  }

  const adminInviteMatch = /^\/admin\/invite\/([^/?#]+)$/i.exec(norm);
  if (adminInviteMatch) {
    return {
      portal: 'admin',
      tenantSlug,
      setupToken: null,
      merchantTab: 'dashboard',
      merchantApiSubTab: null,
      adminTab: 'dashboard',
      adminInviteToken: decodeURIComponent(adminInviteMatch[1]),
      legalDoc: null,
      rechargeToken: null,
      checkoutPlanId: null,
      authMode: 'login',
      paymentReturnRef: null,
      paymentReturnStatus: null,
    };
  }

  if (isAdminPortalPath(lower)) {
    return {
      portal: 'admin',
      tenantSlug,
      setupToken: null,
      merchantTab: 'dashboard',
      merchantApiSubTab: null,
      adminTab: parseAdminTabFromPath(lower),
      adminInviteToken: null,
      legalDoc: null,
      rechargeToken: null,
      checkoutPlanId: null,
      authMode: authMode === 'reset' ? 'reset' : 'login',
      paymentReturnRef: null,
      paymentReturnStatus: null,
    };
  }

  if (isMerchantPortalPath(lower)) {
    const parsed = parseMerchantTabFromPath(lower);
    return {
      portal: 'merchant',
      tenantSlug,
      setupToken: null,
      merchantTab:
        paymentReturnRef && parsed.tab !== 'recharge' && parsed.tab !== 'plans'
          ? 'plans'
          : parsed.tab,
      merchantApiSubTab: parsed.apiSubTab,
      adminTab: 'dashboard',
      adminInviteToken: null,
      legalDoc: null,
      rechargeToken: null,
      checkoutPlanId: null,
      authMode,
      paymentReturnRef,
      paymentReturnStatus: paymentReturnRef ? parsedReturnStatus : null,
    };
  }

  // Payment gateway return fallback onto root maps to merchant plans portal
  if (paymentReturnRef) {
    return {
      portal: 'merchant',
      tenantSlug,
      setupToken: null,
      merchantTab: 'plans',
      merchantApiSubTab: null,
      adminTab: 'dashboard',
      adminInviteToken: null,
      legalDoc: null,
      rechargeToken: null,
      checkoutPlanId: null,
      authMode: 'login',
      paymentReturnRef,
      paymentReturnStatus: parsedReturnStatus,
    };
  }

  const legalDoc: LegalDocRoute | null =
    lower === '/terms'
      ? 'terms'
      : lower === '/privacy'
        ? 'privacy'
        : lower === '/refund'
          ? 'refund'
          : null;

  const isKnownPublicRoot = lower === '/' || lower === '' || legalDoc !== null;

  return {
    portal: isKnownPublicRoot ? 'public' : 'not_found',
    tenantSlug,
    setupToken: null,
    merchantTab: 'dashboard',
    merchantApiSubTab: null,
    adminTab: 'dashboard',
    adminInviteToken: null,
    legalDoc,
    rechargeToken: null,
    checkoutPlanId: null,
    authMode: 'login',
    paymentReturnRef: null,
    paymentReturnStatus: null,
  };
}

/**
 * Returns true only when a public contact line (phone, email, or address)
 * has a real, non-placeholder value suitable for public display.
 */
export function isValidPublicContactValue(raw: string | null | undefined): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^[-—–._\s]+$/.test(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  if (lower.includes('xxx')) return false;
  if (lower.includes('example.com') || lower.includes('your-domain')) return false;
  if (/^\+?880\s*1[0-9]?\s*0{6,}$/.test(trimmed.replace(/-/g, ''))) return false;
  return true;
}

// =============================================================================
// Role, SUPER_ADMIN_EMAILS & Portal Eligibility Helpers
// =============================================================================

export function isEmailInSuperAdminList(
  email: string | null | undefined,
  superAdminEmails: readonly string[]
): boolean {
  if (!email) return false;
  const target = email.trim().toLowerCase();
  if (!target) return false;
  return superAdminEmails.some((e) => e.trim().toLowerCase() === target);
}

export function isSessionRevokedByTimestamp(
  tokenAuthTimeMs: number | null,
  sessionInvalidBeforeMs: number | null | undefined
): boolean {
  if (
    typeof sessionInvalidBeforeMs !== 'number' ||
    !Number.isFinite(sessionInvalidBeforeMs) ||
    sessionInvalidBeforeMs <= 0
  ) {
    return false;
  }
  if (typeof tokenAuthTimeMs !== 'number' || !Number.isFinite(tokenAuthTimeMs)) {
    return false;
  }
  return tokenAuthTimeMs < sessionInvalidBeforeMs;
}

export function evaluateServerAdminEligibility(params: {
  email: string | null | undefined;
  emailVerified?: boolean;
  storedRole: string | null | undefined;
  superAdminEmails: readonly string[];
  verifiedProjectOwnerEmail?: string;
  sessionInvalidBeforeMs?: number | null;
  tokenAuthTimeMs?: number | null;
}): {
  allowed: boolean;
  sessionRevoked: boolean;
  errorCode: string | null;
  messageBn: string | null;
  messageEn: string | null;
} {
  if (isSessionRevokedByTimestamp(params.tokenAuthTimeMs ?? null, params.sessionInvalidBeforeMs)) {
    return {
      allowed: false,
      sessionRevoked: true,
      errorCode: 'SESSION_REVOKED',
      messageBn: 'আপনার সেশন সব ডিভাইস থেকে লগআউট করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।',
      messageEn: 'Your session was signed out from all devices. Please log in again.',
    };
  }

  const emailLower = (params.email ?? '').trim().toLowerCase();
  const inList = isEmailInSuperAdminList(emailLower, params.superAdminEmails);
  const isVerifiedProjectOwner =
    Boolean(params.verifiedProjectOwnerEmail) &&
    emailLower === params.verifiedProjectOwnerEmail!.trim().toLowerCase() &&
    Boolean(params.emailVerified);

  const roleIsAdmin = params.storedRole === 'super_admin';

  // Single source of truth: SUPER_ADMIN_EMAILS + stored role (or verified project owner)
  // Notice: customer deactivation (isActive === false) NEVER blocks a Super Admin at /admin.
  if (!inList || (!roleIsAdmin && !isVerifiedProjectOwner)) {
    return {
      allowed: false,
      sessionRevoked: false,
      errorCode: 'NOT_SUPER_ADMIN',
      messageBn: 'এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই',
      messageEn: 'This account does not have admin permission.',
    };
  }

  return {
    allowed: true,
    sessionRevoked: false,
    errorCode: null,
    messageBn: null,
    messageEn: null,
  };
}

export function evaluateServerMerchantEligibility(params: {
  isActive: boolean;
  editionMode: 'provider' | 'single_user';
  ownerUid: string | null;
  uid: string;
  isSuperAdmin: boolean;
  sessionInvalidBeforeMs?: number | null;
  tokenAuthTimeMs?: number | null;
}): {
  allowed: boolean;
  sessionRevoked: boolean;
  singleUserBlocked: boolean;
  deactivated: boolean;
  errorCode: string | null;
  messageBn: string | null;
  messageEn: string | null;
} {
  if (isSessionRevokedByTimestamp(params.tokenAuthTimeMs ?? null, params.sessionInvalidBeforeMs)) {
    return {
      allowed: false,
      sessionRevoked: true,
      singleUserBlocked: false,
      deactivated: false,
      errorCode: 'SESSION_REVOKED',
      messageBn: 'আপনার সেশন সব ডিভাইস থেকে লগআউট করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।',
      messageEn: 'Your session was signed out from all devices. Please log in again.',
    };
  }

  if (!params.isActive) {
    return {
      allowed: false,
      sessionRevoked: false,
      singleUserBlocked: false,
      deactivated: true,
      errorCode: 'ACCOUNT_DISABLED',
      messageBn: 'আপনার অ্যাকাউন্টটি নিষ্ক্রিয় করা হয়েছে। পুনরায় চালু করতে সাপোর্টে যোগাযোগ করুন।',
      messageEn: 'Your account has been disabled. Please contact support to reactivate it.',
    };
  }

  const isDesignatedOwner = params.isSuperAdmin || (params.ownerUid !== null && params.ownerUid === params.uid);
  if (params.editionMode === 'single_user' && !isDesignatedOwner) {
    return {
      allowed: false,
      sessionRevoked: false,
      singleUserBlocked: true,
      deactivated: false,
      errorCode: 'SINGLE_USER_BLOCKED',
      messageBn: 'এই সিস্টেমটি Single-User মোডে চালু আছে — শুধুমাত্র মালিক লগইন করতে পারবেন।',
      messageEn: 'This system is running in Single-User mode — only the owner can sign in.',
    };
  }

  return {
    allowed: true,
    sessionRevoked: false,
    singleUserBlocked: false,
    deactivated: false,
    errorCode: null,
    messageBn: null,
    messageEn: null,
  };
}
