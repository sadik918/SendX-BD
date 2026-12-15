import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
  onSnapshot,
} from 'firebase/firestore';
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_SIM_ALERT_SETTINGS,
  INITIAL_SEED_PLANS,
  OWNER_EMAIL,
  PROJECT_OWNER_GOOGLE_EMAIL,
  SUPER_ADMIN_EMAILS,
  type BdOperator,
} from '../config/appConfig';
import {
  buildTenantPrefixedPath,
  evaluateServerAdminEligibility,
  evaluateServerMerchantEligibility,
  isEmailInSuperAdminList,
} from '../utils/portalRules';
import {
  buildFallbackMerchantProfile as buildFallbackMerchantProfileBase,
  normalizeUserProfileData as normalizeUserProfileDataBase,
} from '../utils/authFormRules';
import {
  getActiveAuthPortal,
  getPortalAuth,
  getPortalDb,
  handleFirestoreError,
  OperationType,
  type AuthPortalScope,
} from '../lib/firebase';
import {
  FIREBASE_ENV_SELECTION,
  IS_TEST_ENVIRONMENT,
} from '../config/firebaseConfig';
import {
  canAutoSeedTestData,
  TEST_SEED_PLANS,
  TEST_SEED_RECHARGE_PACKAGES,
  TEST_SEED_SETTINGS,
} from '../utils/environmentRules';
import {
  DEFAULT_MAINTENANCE_SETTINGS,
  DEFAULT_SECURITY_SETTINGS,
} from '../utils/prompt11Rules';
import { PORTAL_TAB_STORAGE_KEYS } from '../utils/sessionIsolationRules';
import { getStoredSessionId } from './prompt11Service';
import type {
  AdminAuditCategory,
  AdminAuditRecord,
  AdminStaffRecord,
  AnnouncementRecord,
  AnnouncementTone,
  ApiKeyRecord,
  BrandingSettings,
  CampaignRecord,
  CheckoutReturnSessionDiagnostic,
  ContactGroupRecord,
  ContactRecord,
  CouponDiscountType,
  CouponRecord,
  CustomerAbuseLimitRecord,
  CustomerNotificationRecord,
  CustomerWebhookConfig,
  CustomerWebhookLog,
  EditionAuditRecord,
  EditionSettings,
  GatewayAlertRecord,
  GatewayDeviceRecord,
  GatewayRemoteCommandRecord,
  GlobalAbuseSettings,
  LedgerEntry,
  LicenceAuditRecord,
  LicenceRecord,
  OwnerAlertRecord,
  OwnerAlertRuleSettings,
  PaymentAuditRecord,
  PaymentPublicSettings,
  PendingPhoneBundleRecord,
  PlanRecord,
  PublicFaqItem,
  PublicSettings,
  PublicSiteContent,
  PurchaseRecord,
  PurchaseRequest,
  RechargePackageRecord,
  SimAlertSettings,
  SimStockEntry,
  SmsMessageRecord,
  SmsTemplateRecord,
  StaffPermissionsMap,
  StaffRolePreset,
  SupportInternalNoteRecord,
  SupportTicketCategory,
  SupportTicketMessageRecord,
  SupportTicketRecord,
  SupportTicketStatus,
  UserProfile,
  WebhookRejectionRecord,
  WebsiteRecord,
} from '../types/models';
import {
  sortRechargePackagesForAdmin,
  validateRechargePackageInput,
  type RechargePackageFormInput,
} from '../utils/adminAccountingRules';
import {
  dedupeGatewayDevices,
  extractFlexibleTimestampMs,
  planGatewayDeviceCleanup,
  type MessagePriority,
} from '../utils/gatewayRules';
import {
  DEFAULT_ACCENT_PRESET,
  DEFAULT_BRAND_NAME,
  resolveAccentPreset,
  type EditionMode,
  type LicenceEdition,
  type RemoteCommandType,
} from '../utils/prompt04Rules';
import { DEFAULT_PUBLIC_SITE_CONTENT } from '../utils/prompt05Rules';
import {
  DEFAULT_MIN_TOPUP_SMS,
  DEFAULT_TOPUP_RATE_BDT,
  generateRechargeTokenBrowser,
  isMaskedSecretPlaceholder,
  resolvePayVerifyStatus,
  type PayVerifyConnectionStatus,
} from '../utils/paymentClientUtils';
import {
  analyzeSmsText,
  canSendSms,
  generateRawApiKey,
  maskApiKey,
  normalizeAndValidateDomain,
  sha256Hex,
  validateBdPhone,
} from '../utils/smsUtils';

import {
  apiFetch,
  apiFetchWithOptions,
  ApiUnavailableError,
  getFrontendCheckoutReturnPayload,
  isTestStaticHostingWithoutApi,
} from '../config/apiConfig';
import {
  buildManualOrderReference,
  isPurchaseManual,
  isPurchaseManuallyMarkable,
  validateManualMarkPaidInput,
  validateManualOrderInput,
  validateManualReverseInput,
  type ManualOrderFormInput,
} from '../utils/adminManualOrderRules';
import {
  buildPairingApiErrorPresentation,
  normalizeCouponCode,
  validateCouponInput,
  type PairingErrorPresentation,
} from '../utils/adminTabHelpers';
import {
  getActiveTenantRequestContext,
  getTenantRequestHeaders,
} from './prompt13Service';
import {
  isUnclaimedPaymentRecord,
  mapPurchaseDocToUnclaimedRow,
  type UnclaimedPaymentRow,
} from '../utils/checkoutRecoveryRules';
import { filterActiveRechargePackages } from '../utils/planRechargeRules';
import { PAYMENT_CLIENT_TIMEOUT_MS } from '../utils/checkoutSessionRules';

function createRandomDocId(prefix: string): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}_${hex}`;
}

async function tenantFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs?: number
): Promise<Response> {
  const mergedHeaders: Record<string, string> = { ...getTenantRequestHeaders() };
  if (init.headers) {
    if (init.headers instanceof Headers) {
      init.headers.forEach((v, k) => {
        mergedHeaders[k] = v;
      });
    } else if (Array.isArray(init.headers)) {
      for (const [k, v] of init.headers) {
        mergedHeaders[k] = v;
      }
    } else {
      Object.assign(mergedHeaders, init.headers);
    }
  }
  const hasAuth = Object.keys(mergedHeaders).some((k) => k.toLowerCase() === 'authorization');
  const hasSession = Object.keys(mergedHeaders).some((k) => k.toLowerCase() === 'x-sendx-session');
  if (hasAuth && !hasSession) {
    const sid = getStoredSessionId(getActiveAuthPortal());
    if (sid) {
      mergedHeaders['x-sendx-session'] = sid;
    }
  }
  if (timeoutMs !== undefined) {
    return apiFetchWithOptions(input, { ...init, headers: mergedHeaders }, { timeoutMs });
  }
  return apiFetch(input, { ...init, headers: mergedHeaders });
}

function getTsMs(val: unknown): number {
  return extractFlexibleTimestampMs(val) ?? 0;
}

const pendingRegistrationProfileMap = new Map<
  string,
  { name?: string | null; phone?: string | null; storedAtMs: number }
>();
const inFlightBootstrapByUid = new Map<string, Promise<UserProfile>>();

function consumePendingRegistrationProfile(
  email: string
): { name?: string | null; phone?: string | null } | null {
  const key = email.trim().toLowerCase();
  if (!key) return null;
  const entry = pendingRegistrationProfileMap.get(key);
  if (!entry) return null;
  if (Date.now() - entry.storedAtMs > 120_000) {
    pendingRegistrationProfileMap.delete(key);
    return null;
  }
  return entry;
}

export function normalizeUserProfileData(
  uid: string,
  raw: Partial<UserProfile> | Record<string, unknown> | null | undefined,
  fbUser?: Pick<User, 'email' | 'displayName'> | null
): UserProfile {
  return normalizeUserProfileDataBase<UserProfile>(uid, raw, fbUser);
}

export function buildFallbackMerchantProfile(
  fbUser: Pick<User, 'uid' | 'email' | 'displayName'>,
  fallbackName?: string,
  optionalPhone?: string | null,
  tenantId?: string | null
): UserProfile {
  return buildFallbackMerchantProfileBase<UserProfile>(
    fbUser,
    fallbackName,
    optionalPhone,
    tenantId
  );
}

export async function ensureOrBootstrapUserProfile(
  fbUser: User,
  fallbackName?: string,
  optionalPhone?: string | null
): Promise<UserProfile> {
  const uid = fbUser.uid;
  const existingInFlight = inFlightBootstrapByUid.get(uid);
  if (existingInFlight) {
    return existingInFlight;
  }

  const runBootstrap = async (): Promise<UserProfile> => {
    const userRef = doc(getPortalDb(), 'users', uid);
    const cleanEmail = (fbUser.email || '').trim().toLowerCase().slice(0, 160);
    const pendingReg = consumePendingRegistrationProfile(cleanEmail);
    const effectiveFallbackName = fallbackName || pendingReg?.name || '';
    const effectiveOptionalPhone = optionalPhone ?? pendingReg?.phone ?? null;

    const existingSnap = await getDoc(userRef);
    if (existingSnap.exists()) {
      pendingRegistrationProfileMap.delete(cleanEmail);
      const { tenantId: currentTid } = getActiveTenantRequestContext();
      const isVerifiedOwnerExisting =
        !currentTid &&
        (cleanEmail === OWNER_EMAIL.trim().toLowerCase() ||
          (cleanEmail === PROJECT_OWNER_GOOGLE_EMAIL.trim().toLowerCase() &&
            fbUser.emailVerified));
      if (isVerifiedOwnerExisting) {
        void seedInitialAdminDataIfEmpty().catch(() => {});
      }
      return normalizeUserProfileData(uid, existingSnap.data(), fbUser);
    }

    const cleanName = (
      effectiveFallbackName ||
      fbUser.displayName ||
      cleanEmail.split('@')[0] ||
      'ব্যবহারকারী'
    )
      .trim()
      .slice(0, 100);
    const cleanPhone = effectiveOptionalPhone ? effectiveOptionalPhone.trim().slice(0, 24) : '';
    const { tenantId: activeTenantId } = getActiveTenantRequestContext();

    const isConfiguredOwner =
      !activeTenantId &&
      (cleanEmail === OWNER_EMAIL.trim().toLowerCase() ||
        (isEmailInSuperAdminList(cleanEmail, SUPER_ADMIN_EMAILS) &&
          (cleanEmail !== PROJECT_OWNER_GOOGLE_EMAIL.trim().toLowerCase() || fbUser.emailVerified)));

    let assignedRole: 'customer' | 'super_admin' = 'customer';

    if (isConfiguredOwner) {
      try {
        const bootstrapSnap = await getDoc(doc(getPortalDb(), 'settings', 'bootstrap'));
        if (!bootstrapSnap.exists()) {
          assignedRole = 'super_admin';
        }
      } catch {
        assignedRole = 'customer';
      }
    }

    const userPayload = {
      uid,
      name: cleanName,
      email: cleanEmail,
      ...(cleanPhone ? { phone: cleanPhone } : {}),
      role: assignedRole,
      isActive: true,
      planId: null,
      planName: null,
      smsBalance: 0,
      totalCreditsGiven: 0,
      totalSent: 0,
      totalPending: 0,
      ...(activeTenantId ? { tenantId: activeTenantId } : {}),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      if (assignedRole === 'super_admin') {
        const batch = writeBatch(getPortalDb());
        batch.set(doc(getPortalDb(), 'settings', 'bootstrap'), {
          ownerUid: uid,
          plansSeeded: false,
          createdAt: serverTimestamp(),
        });
        batch.set(userRef, userPayload);
        await batch.commit();

        await seedInitialAdminDataIfEmpty();
      } else {
        await setDoc(userRef, userPayload);
      }
    } catch (error) {
      // If another concurrent call/tab created users/{uid} milliseconds earlier, read and use it
      try {
        const racedSnap = await getDoc(userRef);
        if (racedSnap.exists()) {
          pendingRegistrationProfileMap.delete(cleanEmail);
          return normalizeUserProfileData(uid, racedSnap.data(), fbUser);
        }
      } catch {
        // Ignore secondary read failure and surface original error below
      }
      const fsCode =
        typeof error === 'object' && error && 'code' in error
          ? String((error as { code?: unknown }).code || '')
          : '';
      const wrapped = new Error(
        error instanceof Error ? error.message : 'প্রোফাইল তৈরি করা যায়নি।'
      ) as Error & { code?: string };
      if (fsCode) wrapped.code = fsCode;
      throw wrapped;
    }

    pendingRegistrationProfileMap.delete(cleanEmail);

    try {
      const savedSnap = await getDoc(userRef);
      if (savedSnap.exists()) {
        return normalizeUserProfileData(uid, savedSnap.data(), fbUser);
      }
    } catch {
      // Fall back to hydrated local representation below
    }

    return {
      uid,
      name: cleanName,
      email: cleanEmail,
      ...(cleanPhone ? { phone: cleanPhone } : {}),
      role: assignedRole,
      isActive: true,
      planId: null,
      planName: null,
      smsBalance: 0,
      totalCreditsGiven: 0,
      totalSent: 0,
      totalPending: 0,
      ...(activeTenantId ? { tenantId: activeTenantId } : {}),
      createdAt: null,
      updatedAt: null,
    } as UserProfile;
  };

  const promise = runBootstrap().finally(() => {
    inFlightBootstrapByUid.delete(uid);
  });
  inFlightBootstrapByUid.set(uid, promise);
  return promise;
}

export async function registerAccount(
  name: string,
  email: string,
  password: string,
  phone?: string | null
): Promise<UserProfile> {
  const cleanName = name.trim().slice(0, 100);
  const cleanEmail = email.trim().toLowerCase().slice(0, 160);
  const cleanPhone = phone ? phone.trim().slice(0, 24) : null;

  if (!cleanName) {
    throw new Error('আপনার নাম লিখুন।');
  }
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('সঠিক ইমেইল ঠিকানা লিখুন।');
  }
  if (password.length < 6) {
    throw new Error('পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।');
  }

  // Respect Single-User & Tenant lifecycle mode cleanly before creating an Auth account
  const activeTenant = getActiveTenantRequestContext();
  if (activeTenant.tenantId || activeTenant.tenantSlug) {
    const qs = new URLSearchParams();
    if (activeTenant.tenantSlug) qs.set('tenantSlug', activeTenant.tenantSlug);
    else if (activeTenant.tenantId) qs.set('tenantId', activeTenant.tenantId);
    const res = await tenantFetch(`/api/public/tenant-context?${qs.toString()}`);
    if (!res.ok) {
      throw new Error('এই প্রোভাইডার সাইটটি খুঁজে পাওয়া যায়নি।');
    }
    const ctx = (await res.json()) as {
      comingSoon?: boolean;
      edition?: string;
      lifecycle?: { allowNewRegistrations?: boolean; bannerBn?: string | null };
    };
    if (ctx.comingSoon) {
      throw new Error('এই প্রোভাইডার সাইটটি এখনো চালু হয়নি — এখন নতুন অ্যাকাউন্ট খোলা যাবে না।');
    }
    if (ctx.edition === 'single_user') {
      throw new Error('এই সিস্টেমটি Single-User মোডে চালু আছে — নতুন পাবলিক অ্যাকাউন্ট খোলা বন্ধ রয়েছে।');
    }
    if (ctx.lifecycle && ctx.lifecycle.allowNewRegistrations === false) {
      throw new Error(ctx.lifecycle.bannerBn || 'এই মুহূর্তে নতুন অ্যাকাউন্ট খোলা বন্ধ আছে।');
    }
  } else {
    try {
      const editionSnap = await getDoc(doc(getPortalDb(), 'settings', 'edition'));
      if (editionSnap.exists() && editionSnap.data().mode === 'single_user') {
        throw new Error('এই সিস্টেমটি Single-User মোডে চালু আছে — নতুন পাবলিক অ্যাকাউন্ট খোলা বন্ধ রয়েছে।');
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('Single-User')) {
        throw err;
      }
    }
  }

  // Stash name/phone BEFORE Firebase creates the user so onAuthStateChanged bootstrap uses exact fields
  pendingRegistrationProfileMap.set(cleanEmail, {
    name: cleanName,
    phone: cleanPhone,
    storedAtMs: Date.now(),
  });

  let cred;
  try {
    cred = await createUserWithEmailAndPassword(getPortalAuth('merchant'), cleanEmail, password);
  } catch (err) {
    pendingRegistrationProfileMap.delete(cleanEmail);
    throw err;
  }

  try {
    await updateProfile(cred.user, { displayName: cleanName });
  } catch {
    // Non-fatal profile display name error
  }

  try {
    return await ensureOrBootstrapUserProfile(cred.user, cleanName, cleanPhone);
  } catch (bootstrapErr) {
    const fsCode =
      typeof bootstrapErr === 'object' && bootstrapErr && 'code' in bootstrapErr
        ? String((bootstrapErr as { code?: unknown }).code || '')
        : '';
    if (
      fsCode === 'permission-denied' ||
      fsCode === 'PERMISSION_DENIED' ||
      fsCode === 'unavailable'
    ) {
      return buildFallbackMerchantProfile(
        cred.user,
        cleanName,
        cleanPhone,
        activeTenant.tenantId
      );
    }
    throw bootstrapErr;
  }
}

export async function loginAccount(
  email: string,
  password: string,
  portal?: AuthPortalScope
): Promise<void> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !password) {
    throw new Error('ইমেইল এবং পাসওয়ার্ড লিখুন।');
  }
  const cred = await signInWithEmailAndPassword(getPortalAuth(portal), cleanEmail, password);
  await ensureOrBootstrapUserProfile(cred.user);
}

export async function loginOnlyCredentials(
  email: string,
  password: string,
  portal?: AuthPortalScope
): Promise<User> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !password) {
    throw new Error('ইমেইল এবং পাসওয়ার্ড লিখুন।');
  }
  const cred = await signInWithEmailAndPassword(getPortalAuth(portal), cleanEmail, password);
  return cred.user;
}

export async function loginWithGoogle(portal?: AuthPortalScope): Promise<void> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(getPortalAuth(portal), provider);
  await ensureOrBootstrapUserProfile(cred.user);
}

export async function loginGoogleOnly(portal?: AuthPortalScope): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(getPortalAuth(portal), provider);
  return cred.user;
}

export async function sendPortalPasswordResetEmail(
  email: string,
  portal: 'merchant' | 'admin'
): Promise<void> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('সঠিক ইমেইল ঠিকানা লিখুন।');
  }

  const returnPath = buildTenantPrefixedPath(
    portal === 'admin' ? '/admin' : '/login',
    getActiveTenantRequestContext().tenantSlug
  );
  const continueUrl = `${window.location.origin}${returnPath}`;
  const portalAuth = getPortalAuth(portal);
  try {
    await sendPasswordResetEmail(portalAuth, cleanEmail, {
      url: continueUrl,
      handleCodeInApp: false,
    });
  } catch (err) {
    const code =
      typeof err === 'object' && err && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    // Never reveal whether an email/admin account exists
    if (code === 'auth/user-not-found' || code === 'auth/unauthorized-continue-uri') {
      if (code === 'auth/unauthorized-continue-uri') {
        try {
          await sendPasswordResetEmail(portalAuth, cleanEmail);
        } catch {
          return;
        }
      }
      return;
    }
    throw err;
  }
}

export async function updateCustomerProfileName(uid: string, name: string): Promise<string> {
  const cleanName = name.trim().slice(0, 100);
  if (!cleanName) {
    throw new Error('আপনার নাম লিখুন।');
  }
  await updateDoc(doc(getPortalDb('merchant'), 'users', uid), {
    name: cleanName,
    updatedAt: serverTimestamp(),
  });
  const merchantAuth = getPortalAuth('merchant');
  if (merchantAuth.currentUser && merchantAuth.currentUser.uid === uid) {
    try {
      await updateProfile(merchantAuth.currentUser, { displayName: cleanName });
    } catch {
      // Non-fatal
    }
  }
  return cleanName;
}

export async function logoutAccount(portal?: AuthPortalScope): Promise<void> {
  const activePortal = portal ?? getActiveAuthPortal();
  try {
    for (const key of PORTAL_TAB_STORAGE_KEYS[activePortal]) {
      sessionStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
  await signOut(getPortalAuth(activePortal));
}

export async function ensureUserProfile(uid: string): Promise<UserProfile | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(getPortalDb(), 'users', uid));
    if (snap.exists()) {
      return normalizeUserProfileData(uid, snap.data());
    }
    return null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

/**
 * Seeds initial plans/settings ONLY when the target collection is completely empty.
 * - In TEST mode: strictly blocked unless connected to a genuinely isolated TEST Firebase project,
 *   and seeds clearly marked TEST plans + TEST recharge packages.
 * - In PRODUCTION mode: exact legacy behavior (seeds INITIAL_SEED_PLANS only if empty).
 * Never overwrites edited plans or packages on reload or rebuild.
 */
export async function seedInitialAdminDataIfEmpty(): Promise<void> {
  // Never seed test data into production if TEST Firebase config is not yet connected
  if (IS_TEST_ENVIRONMENT && !canAutoSeedTestData(FIREBASE_ENV_SELECTION)) {
    return;
  }

  try {
    const db = getPortalDb();
    const existingPlans = await getDocs(query(collection(db, 'plans'), limit(5)));
    if (existingPlans.empty) {
      const batch = writeBatch(db);
      const seedList = IS_TEST_ENVIRONMENT ? TEST_SEED_PLANS : INITIAL_SEED_PLANS;
      for (const plan of seedList) {
        batch.set(doc(db, 'plans', plan.id), {
          ...plan,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }

    if (IS_TEST_ENVIRONMENT) {
      const existingPackages = await getDocs(query(collection(db, 'rechargePackages'), limit(5)));
      if (existingPackages.empty) {
        const pkgBatch = writeBatch(db);
        for (const pkg of TEST_SEED_RECHARGE_PACKAGES) {
          pkgBatch.set(doc(db, 'rechargePackages', pkg.id), {
            ...pkg,
            tenantId: null,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await pkgBatch.commit();
      }
    }

    const publicSettingsSnap = await getDoc(doc(db, 'settings', 'public'));
    if (!publicSettingsSnap.exists()) {
      await setDoc(doc(db, 'settings', 'public'), {
        ...(IS_TEST_ENVIRONMENT ? TEST_SEED_SETTINGS.public : DEFAULT_PUBLIC_SETTINGS),
        updatedAt: serverTimestamp(),
      });
    }

    const simAlertsSnap = await getDoc(doc(db, 'settings', 'simAlerts'));
    if (!simAlertsSnap.exists()) {
      await setDoc(doc(db, 'settings', 'simAlerts'), {
        ...(IS_TEST_ENVIRONMENT ? TEST_SEED_SETTINGS.simAlerts : DEFAULT_SIM_ALERT_SETTINGS),
        updatedAt: serverTimestamp(),
      });
    }

    if (IS_TEST_ENVIRONMENT) {
      const testSettingsEntries: Array<[string, Record<string, unknown>]> = [
        ['branding', { ...TEST_SEED_SETTINGS.branding }],
        ['edition', { ...TEST_SEED_SETTINGS.edition }],
        ['publicSite', { ...DEFAULT_PUBLIC_SITE_CONTENT, isTestSeed: true, environment: 'test' }],
        ['security', { ...DEFAULT_SECURITY_SETTINGS, canonicalUrl: 'https://sendx-bd-test.web.app', isTestSeed: true, environment: 'test' }],
        ['maintenance', { ...DEFAULT_MAINTENANCE_SETTINGS, isTestSeed: true, environment: 'test' }],
        ['paymentPublic', { ...TEST_SEED_SETTINGS.paymentPublic }],
      ];
      for (const [docId, docData] of testSettingsEntries) {
        try {
          const ref = doc(db, 'settings', docId);
          const snap = await getDoc(ref);
          if (!snap.exists()) {
            await setDoc(ref, { ...docData, updatedAt: serverTimestamp() });
          }
        } catch {
          // Non-fatal: e.g. if existing deployed rules restrict a particular setting doc
        }
      }
    }

    const bootstrapRef = doc(db, 'settings', 'bootstrap');
    const bootstrapSnap = await getDoc(bootstrapRef);
    if (bootstrapSnap.exists() && bootstrapSnap.data()?.plansSeeded === false) {
      await updateDoc(bootstrapRef, { plansSeeded: true });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'plans');
  }
}

// =============================================================================
// Public & Shared Reads
// =============================================================================

function mapPlansSnapshot(
  docs: Array<{ id: string; data: () => unknown }>,
  tenantId: string | null
): PlanRecord[] {
  return docs
    .map((d) => ({ ...(d.data() as PlanRecord), id: d.id }))
    .filter((p) => {
      const pTenant = (p as PlanRecord & { tenantId?: string | null }).tenantId;
      return tenantId ? pTenant === tenantId : !pTenant;
    })
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
}

export async function fetchPlansOnceFromFirestore(
  tenantId: string | null = null
): Promise<PlanRecord[]> {
  const q = tenantId
    ? query(collection(getPortalDb(), 'plans'), where('tenantId', '==', tenantId), limit(50))
    : query(collection(getPortalDb(), 'plans'), limit(50));
  const snap = await getDocs(q);
  return mapPlansSnapshot(snap.docs, tenantId);
}

export function subscribePlans(
  onChange: (plans: PlanRecord[]) => void,
  onError?: (error: unknown) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'plans'), where('tenantId', '==', tenantId), limit(50))
    : query(collection(getPortalDb(), 'plans'), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      onChange(mapPlansSnapshot(snap.docs, tenantId));
    },
    (error) => {
      if (onError) {
        onError(error);
      } else {
        onChange([]);
      }
    }
  );
}

export function subscribeRechargePackages(
  onChange: (packages: RechargePackageRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const colRef = collection(getPortalDb(), 'rechargePackages');
  const q = tenantId
    ? query(colRef, where('tenantId', '==', tenantId), limit(50))
    : query(colRef, limit(50));
  return onSnapshot(
    q,
    (snap) => {
      const raw = snap.docs.map((d) => ({
        ...(d.data() as RechargePackageRecord),
        id: d.id,
      }));
      onChange(filterActiveRechargePackages(raw, tenantId));
    },
    () => {
      onChange([]);
    }
  );
}

export function subscribeAllRechargePackagesForAdmin(
  onChange: (packages: RechargePackageRecord[]) => void,
  tenantId: string | null = null,
  onError?: (messageBn: string) => void
): Unsubscribe {
  const colRef = collection(getPortalDb(), 'rechargePackages');
  const q = tenantId
    ? query(colRef, where('tenantId', '==', tenantId), limit(100))
    : query(colRef, limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const raw = snap.docs.map((d) => ({
        ...(d.data() as RechargePackageRecord),
        id: d.id,
      }));
      onChange(sortRechargePackagesForAdmin(raw, tenantId));
    },
    (err) => {
      onChange([]);
      if (onError) {
        onError(
          err instanceof Error && err.message.includes('Missing or insufficient permissions')
            ? 'রিচার্জ প্যাকেজ লোড করার অনুমতি নেই — সর্বশেষ firestore.rules ডেপ্লয় করুন।'
            : 'রিচার্জ প্যাকেজ লোড করা যায়নি।'
        );
      }
    }
  );
}

export async function adminCreateRechargePackageApi(
  input: RechargePackageFormInput,
  fallbackSortOrder: number = 1,
  tenantId: string | null = null
): Promise<{ id: string; message: string }> {
  const check = validateRechargePackageInput(input, fallbackSortOrder);
  if (!check.ok) {
    throw new Error(check.errorBn);
  }
  const packageId = createRandomDocId('rpkg');
  const payload: Record<string, unknown> = {
    id: packageId,
    name: check.data.name,
    smsCount: check.data.smsCount,
    priceBdt: check.data.priceBdt,
    offerLabel: check.data.offerLabel,
    isActive: check.data.isActive,
    sortOrder: check.data.sortOrder,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (tenantId) {
    payload.tenantId = tenantId;
  }
  try {
    await setDoc(doc(getPortalDb(), 'rechargePackages', packageId), payload);
    return {
      id: packageId,
      message: `"${check.data.name}" রিচার্জ প্যাকেজ যোগ করা হয়েছে।`,
    };
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'Firestore অনুমতি নেই — রিচার্জ প্যাকেজ সংরক্ষণের জন্য সর্বশেষ firestore.rules ডেপ্লয় করুন।'
        : 'রিচার্জ প্যাকেজ সংরক্ষণ করা যায়নি।'
    );
  }
}

export async function adminUpdateRechargePackageApi(
  packageId: string,
  input: RechargePackageFormInput,
  fallbackSortOrder: number = 1
): Promise<{ message: string }> {
  const check = validateRechargePackageInput(input, fallbackSortOrder);
  if (!check.ok) {
    throw new Error(check.errorBn);
  }
  try {
    await updateDoc(doc(getPortalDb(), 'rechargePackages', packageId), {
      name: check.data.name,
      smsCount: check.data.smsCount,
      priceBdt: check.data.priceBdt,
      offerLabel: check.data.offerLabel,
      isActive: check.data.isActive,
      sortOrder: check.data.sortOrder,
      updatedAt: serverTimestamp(),
    });
    return { message: `"${check.data.name}" প্যাকেজ আপডেট হয়েছে।` };
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'Firestore অনুমতি নেই — প্যাকেজ আপডেটের জন্য সর্বশেষ firestore.rules ডেপ্লয় করুন।'
        : 'প্যাকেজ আপডেট করা যায়নি।'
    );
  }
}

export async function adminToggleRechargePackageActiveApi(
  pkg: RechargePackageRecord,
  nextActive: boolean
): Promise<{ message: string }> {
  try {
    await updateDoc(doc(getPortalDb(), 'rechargePackages', pkg.id), {
      isActive: nextActive,
      updatedAt: serverTimestamp(),
    });
    return {
      message: nextActive
        ? `"${pkg.name}" চালু করা হয়েছে — মার্চেন্টরা এখন দেখতে পাবেন।`
        : `"${pkg.name}" বন্ধ করা হয়েছে — মার্চেন্টদের তালিকা থেকে লুকানো হয়েছে।`,
    };
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'Firestore অনুমতি নেই — প্যাকেজের অবস্থা পরিবর্তনের জন্য সর্বশেষ firestore.rules ডেপ্লয় করুন।'
        : 'প্যাকেজের অবস্থা পরিবর্তন করা যায়নি।'
    );
  }
}

export async function adminSwapRechargePackageOrderApi(
  first: RechargePackageRecord,
  second: RechargePackageRecord
): Promise<void> {
  const firstOrder = Number.isInteger(first.sortOrder) && first.sortOrder >= 1 ? first.sortOrder : 1;
  let secondOrder = Number.isInteger(second.sortOrder) && second.sortOrder >= 1 ? second.sortOrder : firstOrder + 1;
  if (firstOrder === secondOrder) {
    secondOrder = firstOrder + 1;
  }
  const db = getPortalDb();
  const batch = writeBatch(db);
  batch.update(doc(db, 'rechargePackages', first.id), {
    sortOrder: secondOrder,
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'rechargePackages', second.id), {
    sortOrder: firstOrder,
    updatedAt: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'Firestore অনুমতি নেই — প্যাকেজের ক্রম পরিবর্তনের জন্য সর্বশেষ firestore.rules ডেপ্লয় করুন।'
        : 'প্যাকেজের ক্রম পরিবর্তন করা যায়নি।'
    );
  }
}

export async function adminDeleteRechargePackageApi(
  pkg: RechargePackageRecord
): Promise<{ message: string }> {
  try {
    await deleteDoc(doc(getPortalDb(), 'rechargePackages', pkg.id));
    return { message: `"${pkg.name}" প্যাকেজ মুছে ফেলা হয়েছে।` };
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'Firestore অনুমতি নেই — প্যাকেজ মুছতে সর্বশেষ firestore.rules ডেপ্লয় করুন।'
        : 'প্যাকেজ মুছে ফেলা যায়নি।'
    );
  }
}

export async function fetchPublicPlansApi(): Promise<PlanRecord[]> {
  const res = await tenantFetch('/api/public/plans', { method: 'GET' });
  const data = (await res.json()) as { ok?: boolean; plans?: PlanRecord[]; message?: string };
  if (!res.ok || !data.ok || !Array.isArray(data.plans)) {
    throw new Error(data.message || 'সার্ভার এখন পাওয়া যাচ্ছে না, একটু পরে চেষ্টা করুন।');
  }
  return data.plans;
}

export async function fetchPublicSettings(): Promise<PublicSettings> {
  try {
    const snap = await getDoc(doc(getPortalDb(), 'settings', 'public'));
    if (snap.exists()) {
      return snap.data() as PublicSettings;
    }
    return { ...DEFAULT_PUBLIC_SETTINGS };
  } catch {
    return { ...DEFAULT_PUBLIC_SETTINGS };
  }
}

export function subscribePublicSettings(
  onChange: (settings: PublicSettings) => void,
  tenantId: string | null = null
): Unsubscribe {
  const targetRef = tenantId
    ? doc(getPortalDb(), 'tenantSettings', `${tenantId}_public`)
    : doc(getPortalDb(), 'settings', 'public');
  return onSnapshot(
    targetRef,
    (snap) => {
      if (snap.exists()) {
        const raw = snap.data() as PublicSettings;
        onChange({
          contactPhone: raw.contactPhone || '',
          contactWhatsapp: raw.contactWhatsapp || '',
          contactEmail: raw.contactEmail || '',
          contactAddress: raw.contactAddress || '',
          updatedAt: raw.updatedAt ?? null,
        });
      } else {
        onChange({ ...DEFAULT_PUBLIC_SETTINGS });
      }
    },
    () => {
      onChange({ ...DEFAULT_PUBLIC_SETTINGS });
    }
  );
}

export function subscribeUserProfile(
  uid: string,
  onChange: (profile: UserProfile | null) => void,
  onError?: (error: unknown) => void
): Unsubscribe {
  return onSnapshot(
    doc(getPortalDb(), 'users', uid),
    (snap) => {
      onChange(snap.exists() ? normalizeUserProfileData(uid, snap.data()) : null);
    },
    (error) => {
      if (onError) {
        onError(error);
      }
    }
  );
}

// =============================================================================
// Customer Operations (Strictly Scoped to uid)
// =============================================================================

export function subscribeCustomerApiKey(
  uid: string,
  onChange: (record: ApiKeyRecord | null) => void
): Unsubscribe {
  return onSnapshot(
    doc(getPortalDb(), 'apiKeys', uid),
    (snap) => {
      onChange(snap.exists() ? (snap.data() as ApiKeyRecord) : null);
    },
    () => {
      onChange(null);
    }
  );
}

/**
 * Generates or replaces the customer's single API key.
 * Returns the full raw key ONCE in memory; Firestore stores ONLY maskedKey + SHA-256 keyHash.
 */
export async function generateOrReplaceApiKey(uid: string): Promise<{ rawKey: string; maskedKey: string }> {
  const rawKey = generateRawApiKey();
  const maskedKey = maskApiKey(rawKey);
  const keyHash = await sha256Hex(rawKey);
  const ref = doc(getPortalDb(), 'apiKeys', uid);

  try {
    await setDoc(ref, {
      userId: uid,
      maskedKey,
      keyHash,
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { rawKey, maskedKey };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `apiKeys/${uid}`);
  }
}

export async function revokeApiKey(uid: string): Promise<void> {
  const ref = doc(getPortalDb('merchant'), 'apiKeys', uid);
  try {
    await deleteDoc(ref);
    return;
  } catch (directError) {
    try {
      const token = await getPortalAuth('merchant').currentUser?.getIdToken();
      if (token) {
        const res = await tenantFetch('/api/customer/api-key', {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) return;
      }
    } catch {
      // Fall through to report direct Firestore error
    }
    handleFirestoreError(directError, OperationType.DELETE, `apiKeys/${uid}`);
  }
}

function sortByCreatedAtDesc<T extends { createdAt: { toMillis?: () => number } | null }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const aMs = a.createdAt && typeof a.createdAt.toMillis === 'function' ? a.createdAt.toMillis() : Date.now();
    const bMs = b.createdAt && typeof b.createdAt.toMillis === 'function' ? b.createdAt.toMillis() : Date.now();
    return bMs - aMs;
  });
}

export function subscribeCustomerWebsites(
  uid: string,
  onChange: (websites: WebsiteRecord[]) => void
): Unsubscribe {
  const q = query(
    collection(getPortalDb(), 'websites'),
    where('userId', '==', uid),
    limit(50)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<WebsiteRecord, 'id'>),
      }));
      onChange(sortByCreatedAtDesc(items));
    },
    () => {
      onChange([]);
    }
  );
}

export async function addCustomerWebsite(_uid: string, name: string, domain: string): Promise<void> {
  const cleanName = name.trim().slice(0, 80);
  if (!cleanName) {
    throw new Error('ওয়েবসাইটের নাম লিখুন।');
  }
  const domainCheck = normalizeAndValidateDomain(domain);
  if (!domainCheck.valid) {
    throw new Error('সঠিক ডোমেইন লিখুন (যেমন: myshop.com)।');
  }

  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/customer/websites', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      name: cleanName,
      domain: domainCheck.normalized,
    }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ওয়েবসাইট যোগ করা সম্ভব হয়নি।');
  }
}

export async function rotateWebsiteRechargeToken(websiteId: string): Promise<string> {
  const nextToken = generateRechargeTokenBrowser();
  try {
    await updateDoc(doc(getPortalDb(), 'websites', websiteId), {
      rechargeToken: nextToken,
      updatedAt: serverTimestamp(),
    });
    return nextToken;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `websites/${websiteId}`);
  }
}

export async function deleteCustomerWebsite(websiteId: string): Promise<void> {
  try {
    await deleteDoc(doc(getPortalDb(), 'websites', websiteId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `websites/${websiteId}`);
  }
}

export function subscribeCustomerPurchaseRequests(
  uid: string,
  onChange: (requests: PurchaseRequest[]) => void
): Unsubscribe {
  const q = query(
    collection(getPortalDb(), 'purchaseRequests'),
    where('userId', '==', uid),
    limit(50)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<PurchaseRequest, 'id'>),
      }));
      onChange(sortByCreatedAtDesc(items));
    },
    () => {
      onChange([]);
    }
  );
}

export async function createPlanPurchaseRequest(
  user: UserProfile,
  plan: PlanRecord
): Promise<void> {
  if (!user.isActive) {
    throw new Error('আপনার অ্যাকাউন্ট নিষ্ক্রিয় রয়েছে। প্ল্যান অনুরোধ করা যাবে না।');
  }
  const reqId = createRandomDocId('req');
  try {
    await setDoc(doc(getPortalDb(), 'purchaseRequests', reqId), {
      userId: user.uid,
      userName: user.name,
      userEmail: user.email,
      planId: plan.id,
      planName: plan.name,
      smsCount: plan.smsCount,
      priceBdt: plan.priceBdt,
      status: 'payment_pending',
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `purchaseRequests/${reqId}`);
  }
}

export function subscribeCustomerMessages(
  uid: string,
  onChange: (messages: SmsMessageRecord[]) => void
): Unsubscribe {
  const q = query(
    collection(getPortalDb(), 'messages'),
    where('userId', '==', uid),
    limit(100)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<SmsMessageRecord, 'id'>),
      }));
      onChange(sortByCreatedAtDesc(items));
    },
    () => {
      onChange([]);
    }
  );
}

export function subscribeCustomerLedger(
  uid: string,
  onChange: (entries: LedgerEntry[]) => void
): Unsubscribe {
  const q = query(
    collection(getPortalDb(), 'wallets', uid, 'ledger'),
    orderBy('createdAt', 'desc'),
    limit(100)
  );
  return onSnapshot(
    q,
    (snap) => {
      onChange(
        snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<LedgerEntry, 'id'>),
        }))
      );
    },
    () => {
      onChange([]);
    }
  );
}

/**
 * Atomically checks balance, deducts SMS parts from THIS customer's wallet only,
 * queues message as 'pending' ("অপেক্ষমাণ"), and appends a debit entry to their ledger.
 */
export async function queueCustomerSms(
  uid: string,
  recipientRaw: string,
  messageText: string,
  options?: { websiteName?: string | null; priority?: MessagePriority }
): Promise<{ parts: number; balanceAfter: number }> {
  const phoneCheck = validateBdPhone(recipientRaw);
  if (!phoneCheck.valid) {
    throw new Error('সঠিক বাংলাদেশী মোবাইল নম্বর লিখুন (যেমন: 017XXXXXXXX)।');
  }

  const trimmedText = messageText.trim();
  if (!trimmedText || trimmedText.length > 1000) {
    throw new Error('SMS বার্তা ১ থেকে ১০০০ অক্ষরের মধ্যে হতে হবে।');
  }

  const analysis = analyzeSmsText(trimmedText);
  if (analysis.parts <= 0 || analysis.parts > 20) {
    throw new Error('SMS বার্তাটি খুব বড়। অনুগ্রহ করে সংক্ষিপ্ত করুন।');
  }

  const cleanWebsiteName =
    options?.websiteName && options.websiteName.trim()
      ? options.websiteName.trim().slice(0, 80)
      : null;
  const priority: MessagePriority = options?.priority === 'high' ? 'high' : 'normal';

  const userRef = doc(getPortalDb(), 'users', uid);
  const messageId = createRandomDocId('msg');
  const ledgerId = createRandomDocId('ldg');
  const messageRef = doc(getPortalDb(), 'messages', messageId);
  const ledgerRef = doc(getPortalDb(), 'wallets', uid, 'ledger', ledgerId);

  try {
    return await runTransaction(getPortalDb(), async (tx) => {
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists()) {
        throw new Error('ব্যবহারকারীর অ্যাকাউন্ট পাওয়া যায়নি।');
      }

      const userData = userSnap.data() as UserProfile;
      const gate = canSendSms(userData.smsBalance, analysis.parts, userData.isActive);
      if (!gate.allowed) {
        throw new Error(gate.reasonBn ?? 'SMS পাঠানো সম্ভব নয়।');
      }

      const balanceAfter = userData.smsBalance - analysis.parts;

      tx.update(userRef, {
        smsBalance: balanceAfter,
        totalPending: userData.totalPending + 1,
        updatedAt: serverTimestamp(),
      });

      tx.set(messageRef, {
        userId: uid,
        userName: userData.name,
        websiteName: cleanWebsiteName,
        priority,
        recipient: phoneCheck.normalized,
        text: trimmedText,
        encoding: analysis.encoding,
        charCount: analysis.charCount,
        parts: analysis.parts,
        status: 'pending',
        refunded: false,
        stuckReturnCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      tx.set(ledgerRef, {
        userId: uid,
        type: 'debit',
        amount: analysis.parts,
        balanceAfter,
        reason: `SMS কিউ (${phoneCheck.normalized} — ${analysis.parts} পার্ট)`,
        createdBy: uid,
        createdAt: serverTimestamp(),
      });

      return { parts: analysis.parts, balanceAfter };
    });
  } catch (error) {
    if (error instanceof Error && !error.message.includes('Missing or insufficient permissions')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `messages/${messageId}`);
  }
}

// =============================================================================
// Super Admin Operations
// =============================================================================

export function subscribeAllUsers(
  onChange: (users: UserProfile[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'users'), where('tenantId', '==', tenantId), limit(300))
    : query(collection(getPortalDb(), 'users'), orderBy('createdAt', 'desc'), limit(400));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => d.data() as UserProfile)
        .filter((u) => (tenantId ? u.tenantId === tenantId : !u.tenantId))
        .sort((a, b) => getTsMs(b.createdAt) - getTsMs(a.createdAt));
      onChange(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'users');
    }
  );
}

export function subscribeAllPendingMessages(
  onChange: (messages: SmsMessageRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'messages'), where('tenantId', '==', tenantId), limit(300))
    : query(collection(getPortalDb(), 'messages'), where('status', '==', 'pending'), limit(300));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<SmsMessageRecord, 'id'>),
        }))
        .filter((m) => m.status === 'pending' && (tenantId ? m.tenantId === tenantId : !m.tenantId));
      onChange(sortByCreatedAtDesc(items));
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'messages');
    }
  );
}

export function subscribeSimStock(
  onChange: (entries: SimStockEntry[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'simStock'), where('tenantId', '==', tenantId), limit(150))
    : query(collection(getPortalDb(), 'simStock'), orderBy('createdAt', 'desc'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<SimStockEntry, 'id'>),
        }))
        .filter((s) => (tenantId ? s.tenantId === tenantId : !s.tenantId))
        .sort((a, b) => getTsMs(b.createdAt) - getTsMs(a.createdAt));
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'simStock');
    }
  );
}

export function subscribeSimAlertSettings(
  onChange: (settings: SimAlertSettings) => void,
  tenantId: string | null = null
): Unsubscribe {
  const refPath = tenantId ? `tenantSettings/${tenantId}_simAlerts` : 'settings/simAlerts';
  const targetRef = tenantId
    ? doc(getPortalDb(), 'tenantSettings', `${tenantId}_simAlerts`)
    : doc(getPortalDb(), 'settings', 'simAlerts');
  return onSnapshot(
    targetRef,
    (snap) => {
      if (snap.exists()) {
        onChange(snap.data() as SimAlertSettings);
      } else {
        onChange({ ...DEFAULT_SIM_ALERT_SETTINGS });
      }
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, refPath);
    }
  );
}

export async function toggleCustomerActiveStatus(
  targetUserId: string,
  nextActive: boolean
): Promise<void> {
  try {
    await updateDoc(doc(getPortalDb(), 'users', targetUserId), {
      isActive: nextActive,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUserId}`);
  }
}

export async function adminAdjustCustomerBalance(params: {
  adminUid: string;
  targetUserId: string;
  type: 'credit' | 'debit';
  amount: number;
  reason: string;
  assignPlan?: { id: string; name: string } | null;
}): Promise<void> {
  const cleanAmount = Math.floor(params.amount);
  const cleanReason = params.reason.trim().slice(0, 200);

  if (!Number.isInteger(cleanAmount) || cleanAmount <= 0) {
    throw new Error('সঠিক SMS সংখ্যা লিখুন (১ বা তার বেশি)।');
  }
  if (!cleanReason) {
    throw new Error('অ্যাডজাস্টমেন্টের কারণ লেখা বাধ্যতামূলক।');
  }

  const userRef = doc(getPortalDb(), 'users', params.targetUserId);
  const ledgerId = createRandomDocId('adj');
  const ledgerRef = doc(getPortalDb(), 'wallets', params.targetUserId, 'ledger', ledgerId);

  try {
    await runTransaction(getPortalDb(), async (tx) => {
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists()) {
        throw new Error('গ্রাহক পাওয়া যায়নি।');
      }
      const userData = userSnap.data() as UserProfile;

      let nextBalance: number;
      let nextTotalCreditsGiven = userData.totalCreditsGiven;

      if (params.type === 'credit') {
        nextBalance = userData.smsBalance + cleanAmount;
        nextTotalCreditsGiven = userData.totalCreditsGiven + cleanAmount;
      } else {
        if (userData.smsBalance < cleanAmount) {
          throw new Error(`গ্রাহকের বর্তমান ব্যালেন্স ${userData.smsBalance} SMS। এর বেশি কাটা যাবে না।`);
        }
        nextBalance = userData.smsBalance - cleanAmount;
      }

      const updatePayload: Record<string, unknown> = {
        smsBalance: nextBalance,
        totalCreditsGiven: nextTotalCreditsGiven,
        updatedAt: serverTimestamp(),
      };

      if (params.assignPlan) {
        updatePayload.planId = params.assignPlan.id;
        updatePayload.planName = params.assignPlan.name;
      }

      tx.update(userRef, updatePayload);
      tx.set(ledgerRef, {
        userId: params.targetUserId,
        type: params.type,
        amount: cleanAmount,
        balanceAfter: nextBalance,
        reason: cleanReason,
        createdBy: params.adminUid,
        createdAt: serverTimestamp(),
      });
    });
  } catch (error) {
    if (error instanceof Error && !error.message.includes('Missing or insufficient permissions')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `wallets/${params.targetUserId}/ledger/${ledgerId}`);
  }
}

export async function updatePlanRecord(
  planId: string,
  payload: { name: string; smsCount: number; priceBdt: number; isPopular: boolean; sortOrder: number }
): Promise<void> {
  const cleanName = payload.name.trim().slice(0, 60);
  const smsCount = Math.floor(payload.smsCount);
  const priceBdt = Math.floor(payload.priceBdt);

  if (!cleanName) {
    throw new Error('প্ল্যানের নাম লিখুন।');
  }
  if (!Number.isInteger(smsCount) || smsCount <= 0) {
    throw new Error('সঠিক SMS সংখ্যা লিখুন।');
  }
  if (!Number.isInteger(priceBdt) || priceBdt <= 0) {
    throw new Error('সঠিক মূল্য (৳) লিখুন।');
  }

  try {
    await updateDoc(doc(getPortalDb(), 'plans', planId), {
      name: cleanName,
      smsCount,
      priceBdt,
      isPopular: payload.isPopular,
      sortOrder: payload.sortOrder,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `plans/${planId}`);
  }
}

export async function addSimStockEntry(params: {
  adminUid: string;
  simNumber: string;
  operator: BdOperator;
  totalSmsBought: number;
  expiryDate: string;
}): Promise<void> {
  const phoneCheck = validateBdPhone(params.simNumber);
  if (!phoneCheck.valid) {
    throw new Error('সঠিক SIM নম্বর লিখুন (যেমন: 018XXXXXXXX)।');
  }
  const bought = Math.floor(params.totalSmsBought);
  if (!Number.isInteger(bought) || bought <= 0) {
    throw new Error('কেনা SMS সংখ্যা ১ বা তার বেশি হতে হবে।');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.expiryDate)) {
    throw new Error('সঠিক মেয়াদোত্তীর্ণের তারিখ নির্বাচন করুন।');
  }

  const stockId = createRandomDocId('sim');
  try {
    await setDoc(doc(getPortalDb(), 'simStock', stockId), {
      simNumber: phoneCheck.normalized,
      operator: params.operator,
      totalSmsBought: bought,
      sentSmsCount: 0,
      expiryDate: params.expiryDate,
      createdBy: params.adminUid,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `simStock/${stockId}`);
  }
}

export async function deleteSimStockEntry(stockId: string): Promise<void> {
  try {
    await deleteDoc(doc(getPortalDb(), 'simStock', stockId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `simStock/${stockId}`);
  }
}

export async function saveSimAlertSettings(settings: {
  thresholdHigh: number;
  thresholdMedium: number;
  thresholdLow: number;
  hardStopOnEmptyStock: boolean;
}): Promise<void> {
  const thresholdHigh = Math.max(0, Math.floor(settings.thresholdHigh));
  const thresholdMedium = Math.max(0, Math.floor(settings.thresholdMedium));
  const thresholdLow = Math.max(0, Math.floor(settings.thresholdLow));

  try {
    await setDoc(doc(getPortalDb(), 'settings', 'simAlerts'), {
      thresholdHigh,
      thresholdMedium,
      thresholdLow,
      hardStopOnEmptyStock: Boolean(settings.hardStopOnEmptyStock),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'settings/simAlerts');
  }
}

export async function savePublicContactSettings(settings: {
  contactPhone: string;
  contactWhatsapp?: string;
  contactEmail: string;
  contactAddress: string;
}): Promise<void> {
  const payload = {
    contactPhone: settings.contactPhone.trim().slice(0, 40),
    contactWhatsapp: (settings.contactWhatsapp ?? '').trim().slice(0, 40),
    contactEmail: settings.contactEmail.trim().slice(0, 120),
    contactAddress: settings.contactAddress.trim().slice(0, 200),
  };

  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch('/api/admin/public-contact', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as { ok?: boolean; message?: string };
    if (res.ok && data.ok) {
      return;
    }
    if (res.status !== 404 && res.status !== 501) {
      throw new Error(data.message || 'যোগাযোগের তথ্য সংরক্ষণ করা যায়নি।');
    }
  } catch (err) {
    // Fallback to direct Firestore settings/public write when Worker returns 501/unavailable
    try {
      await setDoc(doc(getPortalDb(), 'settings', 'public'), {
        ...payload,
        updatedAt: serverTimestamp(),
      });
      return;
    } catch {
      throw err instanceof Error ? err : new Error('যোগাযোগের তথ্য সংরক্ষণ করা যায়নি।');
    }
  }
}

export async function fetchCustomerDetailsForAdmin(targetUserId: string): Promise<{
  ledger: LedgerEntry[];
  messages: SmsMessageRecord[];
  websites: WebsiteRecord[];
  apiKey: ApiKeyRecord | null;
}> {
  try {
    const [ledgerSnap, msgSnap, webSnap, keySnap] = await Promise.all([
      getDocs(
        query(collection(getPortalDb(), 'wallets', targetUserId, 'ledger'), orderBy('createdAt', 'desc'), limit(50))
      ),
      getDocs(
        query(
          collection(getPortalDb(), 'messages'),
          where('userId', '==', targetUserId),
          limit(50)
        )
      ),
      getDocs(
        query(
          collection(getPortalDb(), 'websites'),
          where('userId', '==', targetUserId),
          limit(20)
        )
      ),
      getDoc(doc(getPortalDb(), 'apiKeys', targetUserId)),
    ]);

    return {
      ledger: ledgerSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<LedgerEntry, 'id'>) })),
      messages: sortByCreatedAtDesc(
        msgSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<SmsMessageRecord, 'id'>) }))
      ),
      websites: sortByCreatedAtDesc(
        webSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<WebsiteRecord, 'id'>) }))
      ),
      apiKey: keySnap.exists() ? (keySnap.data() as ApiKeyRecord) : null,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/${targetUserId}`);
  }
}

// =============================================================================
// Prompt 02: Gateway Devices, Pairing Codes, Alerts & Full Reports (Super Admin)
// =============================================================================

export function subscribeAllMessagesForAdmin(
  onChange: (messages: SmsMessageRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'messages'), where('tenantId', '==', tenantId), limit(300))
    : query(collection(getPortalDb(), 'messages'), orderBy('createdAt', 'desc'), limit(400));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<SmsMessageRecord, 'id'>),
        }))
        .filter((m) => (tenantId ? m.tenantId === tenantId : !m.tenantId))
        .sort((a, b) => getTsMs(b.createdAt) - getTsMs(a.createdAt));
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'messages');
    }
  );
}

function normalizeDeviceTenantId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'default' || trimmed === 'platform' || trimmed === 'null') {
    return null;
  }
  return trimmed;
}

function matchesGatewayDeviceScope(
  deviceTenantRaw: unknown,
  effectiveTenantId: string | null,
  includeUnscopedOwnerDevices: boolean
): boolean {
  const devTid = normalizeDeviceTenantId(deviceTenantRaw);
  const scopeTid = normalizeDeviceTenantId(effectiveTenantId);
  if (!scopeTid) {
    return devTid === null;
  }
  if (devTid === scopeTid) return true;
  // Platform owner must still see owner devices paired with tenantId: null
  if (includeUnscopedOwnerDevices && devTid === null) return true;
  return false;
}

function sortGatewayDevicesNewestFirst(items: GatewayDeviceRecord[]): GatewayDeviceRecord[] {
  return [...items].sort((a, b) => {
    const aMs = getTsMs(a.pairedAt) || getTsMs(a.lastSeenAt) || getTsMs(a.updatedAt);
    const bMs = getTsMs(b.pairedAt) || getTsMs(b.lastSeenAt) || getTsMs(b.updatedAt);
    return bMs - aMs;
  });
}

export function subscribeGatewayDevices(
  onChange: (devices: GatewayDeviceRecord[]) => void,
  tenantId: string | null = null,
  options?: {
    includeUnscopedOwnerDevices?: boolean;
    onRawChange?: (rawDevices: GatewayDeviceRecord[]) => void;
  }
): Unsubscribe {
  const includeUnscoped = Boolean(options?.includeUnscopedOwnerDevices);
  const scopeTid = normalizeDeviceTenantId(tenantId);
  // Avoid orderBy('pairedAt') in Firestore query because Firestore omits docs missing the orderBy field.
  // Also query without where('tenantId') when includeUnscopedOwnerDevices is true so owner devices with tenantId null always show.
  const q =
    scopeTid && !includeUnscoped
      ? query(collection(getPortalDb(), 'gatewayDevices'), where('tenantId', '==', scopeTid), limit(200))
      : query(collection(getPortalDb(), 'gatewayDevices'), limit(250));
  return onSnapshot(
    q,
    (snap) => {
      const rawItems = snap.docs.map((d) => {
        const data = d.data() as Omit<GatewayDeviceRecord, 'id'>;
        return {
          ...data,
          id: d.id,
          uid: data.uid || d.id,
        };
      });
      const scopedItems = rawItems.filter((d) =>
        matchesGatewayDeviceScope(d.tenantId, scopeTid, includeUnscoped)
      );
      options?.onRawChange?.(scopedItems);
      const items = sortGatewayDevicesNewestFirst(dedupeGatewayDevices(scopedItems));
      if (import.meta.env.DEV) {
        console.debug('[SendX][GatewayDevices:sub]', {
          effectiveTenantId: scopeTid,
          includeUnscopedOwnerDevices: includeUnscoped,
          fetchedCount: rawItems.length,
          visibleCount: items.length,
          deviceTenants: rawItems.map((d) => ({
            uid: d.uid,
            status: d.status,
            tenantId: d.tenantId ?? null,
          })),
        });
      }
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'gatewayDevices');
    }
  );
}

export async function fetchGatewayDevicesOnce(
  tenantId: string | null = null,
  options?: {
    includeUnscopedOwnerDevices?: boolean;
    onRawChange?: (rawDevices: GatewayDeviceRecord[]) => void;
  }
): Promise<GatewayDeviceRecord[]> {
  const includeUnscoped = Boolean(options?.includeUnscopedOwnerDevices);
  const scopeTid = normalizeDeviceTenantId(tenantId);
  const q =
    scopeTid && !includeUnscoped
      ? query(collection(getPortalDb(), 'gatewayDevices'), where('tenantId', '==', scopeTid), limit(200))
      : query(collection(getPortalDb(), 'gatewayDevices'), limit(250));
  const snap = await getDocs(q);
  const rawItems = snap.docs.map((d) => {
    const data = d.data() as Omit<GatewayDeviceRecord, 'id'>;
    return {
      ...data,
      id: d.id,
      uid: data.uid || d.id,
    };
  });
  const scopedItems = rawItems.filter((d) =>
    matchesGatewayDeviceScope(d.tenantId, scopeTid, includeUnscoped)
  );
  options?.onRawChange?.(scopedItems);
  const items = sortGatewayDevicesNewestFirst(dedupeGatewayDevices(scopedItems));
  if (import.meta.env.DEV) {
    console.debug('[SendX][GatewayDevices:poll]', {
      effectiveTenantId: scopeTid,
      includeUnscopedOwnerDevices: includeUnscoped,
      fetchedCount: rawItems.length,
      visibleCount: items.length,
    });
  }
  return items;
}

export function subscribeGatewayAlerts(
  onChange: (alerts: GatewayAlertRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'gatewayAlerts'), where('tenantId', '==', tenantId), limit(60))
    : query(collection(getPortalDb(), 'gatewayAlerts'), orderBy('createdAt', 'desc'), limit(80));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<GatewayAlertRecord, 'id'>),
        }))
        .filter((a) => (tenantId ? a.tenantId === tenantId : !a.tenantId))
        .sort((a, b) => getTsMs(b.createdAt) - getTsMs(a.createdAt));
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'gatewayAlerts');
    }
  );
}

export interface GeneratedPairingCodeResult {
  code: string;
  serverUrl: string;
  qrPayload: string;
  expiresAtMs: number;
  pairingToken?: string;
  qrDataUrl?: string;
}

export class PairingApiError extends Error {
  readonly presentation: PairingErrorPresentation;
  readonly httpStatus: number | null;

  constructor(presentation: PairingErrorPresentation, httpStatus: number | null = null) {
    super(presentation.messageBn);
    this.name = 'PairingApiError';
    this.presentation = presentation;
    this.httpStatus = httpStatus;
  }
}

/**
 * Generates a single-use 6-digit pairing code (valid 10 min) on the backend API.
 * Cloudflare Worker returns { code, serverUrl, qrPayload, expiresAtMs } (no qrDataUrl);
 * the browser renders the QR directly from qrPayload.
 */
export async function requestPairingCode(_adminUid?: string): Promise<GeneratedPairingCodeResult> {
  const currentUser = getPortalAuth('admin').currentUser;
  if (!currentUser) {
    throw new PairingApiError(
      buildPairingApiErrorPresentation({
        httpStatus: 401,
        apiMessage: 'অ্যাডমিন লগইন সেশন পাওয়া যায়নি।',
      }),
      401
    );
  }

  let res: Response;
  try {
    const idToken = await currentUser.getIdToken();
    res = await tenantFetch('/api/admin/pairing-code', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({}),
    });
  } catch (err) {
    const httpStatus = err instanceof ApiUnavailableError ? err.httpStatus : null;
    throw new PairingApiError(
      buildPairingApiErrorPresentation({
        httpStatus,
        fallbackError: err,
      }),
      httpStatus
    );
  }

  let data: {
    code?: string;
    pairingToken?: string;
    expiresAtMs?: number;
    serverUrl?: string;
    qrPayload?: string;
    qrDataUrl?: string;
    message?: string;
    messageBn?: string;
    error?: string;
    errorCode?: string;
  } = {};
  try {
    data = (await res.json()) as typeof data;
  } catch (err) {
    throw new PairingApiError(
      buildPairingApiErrorPresentation({
        httpStatus: res.status || null,
        fallbackError: err,
      }),
      res.status || null
    );
  }

  const serverUrl = typeof data.serverUrl === 'string' ? data.serverUrl.trim() : '';
  const code = typeof data.code === 'string' ? data.code.trim() : '';
  const expiresAtMs = typeof data.expiresAtMs === 'number' ? data.expiresAtMs : 0;
  const qrPayload =
    typeof data.qrPayload === 'string' && data.qrPayload.trim()
      ? data.qrPayload.trim()
      : serverUrl && code
        ? JSON.stringify({ serverUrl, code })
        : '';

  if (!res.ok || !code || !expiresAtMs || !serverUrl || !qrPayload) {
    throw new PairingApiError(
      buildPairingApiErrorPresentation({
        httpStatus: res.status || null,
        apiMessage: data.messageBn || data.message || null,
        apiError: data.error || null,
        errorCode: data.errorCode || null,
      }),
      res.status || null
    );
  }

  return {
    code,
    serverUrl,
    qrPayload,
    expiresAtMs,
    pairingToken: typeof data.pairingToken === 'string' ? data.pairingToken : undefined,
    qrDataUrl: typeof data.qrDataUrl === 'string' ? data.qrDataUrl : undefined,
  };
}

export async function dismissGatewayAlert(alertId: string): Promise<void> {
  try {
    await deleteDoc(doc(getPortalDb(), 'gatewayAlerts', alertId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `gatewayAlerts/${alertId}`);
  }
}

// =============================================================================
// Prompt 03: PayVerify Settings, Purchases, Audits, Customer Webhooks & Public Recharge
// =============================================================================

async function getAuthBearerToken(portal?: AuthPortalScope): Promise<string> {
  const currentUser = getPortalAuth(portal).currentUser;
  if (!currentUser) {
    throw new Error('আগে লগইন করুন।');
  }
  return currentUser.getIdToken();
}

export function subscribePaymentPublicSettings(
  onChange: (settings: PaymentPublicSettings) => void,
  tenantId: string | null = null
): Unsubscribe {
  const targetRef = tenantId
    ? doc(getPortalDb(), 'tenantSettings', `${tenantId}_paymentPublic`)
    : doc(getPortalDb(), 'settings', 'paymentPublic');
  return onSnapshot(
    targetRef,
    (snap) => {
      if (snap.exists()) {
        const d = snap.data();
        const payverifyConnected = Boolean(d.payverifyConnected);
        const lastTestOk =
          typeof d.lastTestOk === 'boolean'
            ? d.lastTestOk
            : payverifyConnected
              ? true
              : null;
        onChange({
          topUpRateBdt:
            typeof d.topUpRateBdt === 'number' ? d.topUpRateBdt : DEFAULT_TOPUP_RATE_BDT,
          minTopUpSms:
            typeof d.minTopUpSms === 'number' ? d.minTopUpSms : DEFAULT_MIN_TOPUP_SMS,
          payverifyConfigured: Boolean(d.payverifyConfigured),
          payverifyConnected,
          lastTestOk,
          lastTestedAt: typeof d.lastTestedAt === 'string' ? d.lastTestedAt : null,
          lastTestMessageBn:
            typeof d.lastTestMessageBn === 'string' ? d.lastTestMessageBn : null,
          paymentMethods: Array.isArray(d.paymentMethods)
            ? d.paymentMethods.filter((m): m is string => typeof m === 'string')
            : undefined,
          updatedAt: d.updatedAt ?? null,
        });
      } else {
        onChange({
          topUpRateBdt: DEFAULT_TOPUP_RATE_BDT,
          minTopUpSms: DEFAULT_MIN_TOPUP_SMS,
          payverifyConfigured: false,
          payverifyConnected: false,
          lastTestOk: null,
          lastTestedAt: null,
          lastTestMessageBn: null,
          updatedAt: null,
        });
      }
    },
    () => {
      onChange({
        topUpRateBdt: DEFAULT_TOPUP_RATE_BDT,
        minTopUpSms: DEFAULT_MIN_TOPUP_SMS,
        payverifyConfigured: false,
        payverifyConnected: false,
        lastTestOk: null,
        lastTestedAt: null,
        lastTestMessageBn: null,
        updatedAt: null,
      });
    }
  );
}

export function subscribeCustomerPurchases(
  uid: string,
  onChange: (purchases: PurchaseRecord[]) => void
): Unsubscribe {
  const q = query(collection(getPortalDb(), 'purchases'), where('userId', '==', uid), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<PurchaseRecord, 'id'>),
      }));
      onChange(sortByCreatedAtDesc(items));
    },
    () => {
      onChange([]);
    }
  );
}

export function subscribeAllPurchasesForAdmin(
  onChange: (purchases: PurchaseRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'purchases'), where('tenantId', '==', tenantId), limit(250))
    : query(collection(getPortalDb(), 'purchases'), orderBy('createdAt', 'desc'), limit(300));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<PurchaseRecord, 'id'>),
        }))
        .filter((p) => (tenantId ? p.tenantId === tenantId : !p.tenantId))
        .sort((a, b) => getTsMs(b.createdAt) - getTsMs(a.createdAt));
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'purchases');
    }
  );
}

function formatUnclaimedFirestoreErrorBn(error: unknown): string {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code ?? '').toLowerCase()
      : '';
  const msg = error instanceof Error ? error.message : String(error ?? '');
  if (code.includes('permission-denied') || /permission/i.test(msg)) {
    return 'অদাবিকৃত পেমেন্ট তালিকা দেখার অনুমতি নেই (Firestore permission denied)। অনুগ্রহ করে অ্যাডমিন অ্যাকাউন্ট দিয়ে পুনরায় লগইন করুন।';
  }
  if (code.includes('unauthenticated') || /unauthenticated/i.test(msg)) {
    return 'আপনার অ্যাডমিন সেশন মেয়াদোত্তীর্ণ হয়েছে। পুনরায় লগইন করে আবার চেষ্টা করুন।';
  }
  if (code.includes('unavailable') || code.includes('deadline-exceeded') || /network|offline|unavailable/i.test(msg)) {
    return 'নেটওয়ার্ক সমস্যার কারণে Firestore থেকে অদাবিকৃত পেমেন্ট লোড করা যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।';
  }
  return msg
    ? `Firestore থেকে অদাবিকৃত পেমেন্ট লোড করা যায়নি: ${msg}`
    : 'Firestore থেকে অদাবিকৃত পেমেন্ট লোড করা যায়নি।';
}

function mapSnapshotDocsToUnclaimedRows(
  docs: Array<{ id: string; data: () => Record<string, unknown> }>,
  tenantId: string | null
): UnclaimedPaymentRow[] {
  const nowMs = Date.now();
  const rows: UnclaimedPaymentRow[] = [];
  for (const d of docs) {
    const raw = d.data();
    if (!isUnclaimedPaymentRecord(raw)) continue;
    const row = mapPurchaseDocToUnclaimedRow(d.id, raw, nowMs);
    if (tenantId ? row.tenantId !== tenantId : Boolean(row.tenantId)) continue;
    rows.push(row);
  }
  rows.sort((a, b) => b.sortMs - a.sortMs);
  return rows;
}

export function subscribeUnclaimedPurchasesForAdmin(
  onChange: (rows: UnclaimedPaymentRow[]) => void,
  onError?: (errorMessageBn: string) => void,
  tenantId: string | null = null
): Unsubscribe {
  const db = getPortalDb('admin');
  const purchasesRef = collection(db, 'purchases');
  const q = tenantId
    ? query(
        purchasesRef,
        where('tenantId', '==', tenantId),
        where('status', '==', 'paid_unclaimed')
      )
    : query(purchasesRef, where('status', '==', 'paid_unclaimed'));

  return onSnapshot(
    q,
    (snap) => {
      const rows = mapSnapshotDocsToUnclaimedRows(
        snap.docs.map((d) => ({ id: d.id, data: () => d.data() as Record<string, unknown> })),
        tenantId
      );
      onChange(rows);
    },
    (error) => {
      if (onError) {
        onError(formatUnclaimedFirestoreErrorBn(error));
      }
    }
  );
}

export async function fetchUnclaimedPurchasesOnceForAdmin(
  tenantId: string | null = null
): Promise<UnclaimedPaymentRow[]> {
  try {
    const db = getPortalDb('admin');
    const purchasesRef = collection(db, 'purchases');
    const q = tenantId
      ? query(
          purchasesRef,
          where('tenantId', '==', tenantId),
          where('status', '==', 'paid_unclaimed')
        )
      : query(purchasesRef, where('status', '==', 'paid_unclaimed'));
    const snap = await getDocs(q);
    return mapSnapshotDocsToUnclaimedRows(
      snap.docs.map((d) => ({ id: d.id, data: () => d.data() as Record<string, unknown> })),
      tenantId
    );
  } catch (error) {
    throw new Error(formatUnclaimedFirestoreErrorBn(error));
  }
}

export function subscribePaymentAudits(
  onChange: (audits: PaymentAuditRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'paymentAudits'), where('tenantId', '==', tenantId), limit(150))
    : query(collection(getPortalDb(), 'paymentAudits'), orderBy('createdAt', 'desc'), limit(150));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<PaymentAuditRecord, 'id'>),
        }))
        .filter((a) => (tenantId ? a.tenantId === tenantId : !a.tenantId))
        .sort((a, b) => getTsMs(b.createdAt) - getTsMs(a.createdAt));
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'paymentAudits');
    }
  );
}

export function subscribeWebhookRejections(
  onChange: (logs: WebhookRejectionRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'webhookRejections'), where('tenantId', '==', tenantId), limit(80))
    : query(collection(getPortalDb(), 'webhookRejections'), orderBy('createdAt', 'desc'), limit(80));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<WebhookRejectionRecord, 'id'>),
        }))
        .filter((r) => (tenantId ? r.tenantId === tenantId : !r.tenantId))
        .sort((a, b) => getTsMs(b.createdAt) - getTsMs(a.createdAt));
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'webhookRejections');
    }
  );
}

export function subscribeCustomerWebhookConfig(
  uid: string,
  onChange: (config: CustomerWebhookConfig | null) => void
): Unsubscribe {
  return onSnapshot(
    doc(getPortalDb(), 'customerWebhooks', uid),
    (snap) => {
      onChange(snap.exists() ? (snap.data() as CustomerWebhookConfig) : null);
    },
    () => {
      onChange(null);
    }
  );
}

export function subscribeCustomerWebhookLogs(
  uid: string,
  onChange: (logs: CustomerWebhookLog[]) => void
): Unsubscribe {
  const q = query(
    collection(getPortalDb(), 'customerWebhookLogs'),
    where('userId', '==', uid),
    limit(60)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<CustomerWebhookLog, 'id'>),
      }));
      onChange(sortByCreatedAtDesc(items));
    },
    () => {
      onChange([]);
    }
  );
}

export interface AdminPaymentSettingsDto {
  baseUrl: string;
  storeId?: string | null;
  storeIdMasked: string | null;
  storeIdSaved?: boolean;
  storeIdSavedAt: string | null;
  storeKeyMasked: string | null;
  storeKeySaved?: boolean;
  storeKeySavedAt: string | null;
  webhookSecretMasked: string | null;
  webhookSecretSaved?: boolean;
  webhookSecretSavedAt: string | null;
  lastTestOk: boolean | null;
  lastTestedAt: string | null;
  lastTestMessageBn: string | null;
  payverifyConnected: boolean;
  topUpRateBdt: number;
  minTopUpSms: number;
  updatedAt: string | null;
}

export interface PayVerifyDashboardSummaryDto {
  status: PayVerifyConnectionStatus;
  payverifyConnected: boolean;
  lastTestOk: boolean | null;
  lastTestedAt: string | null;
  lastTestMessageBn: string | null;
  reasonBn: string | null;
}

function toIsoStringOrNull(val: unknown): string | null {
  if (typeof val === 'string' && val.trim()) return val.trim();
  if (val && typeof val === 'object' && 'toDate' in val) {
    const fn = (val as { toDate?: unknown }).toDate;
    if (typeof fn === 'function') {
      const d = fn.call(val) as Date;
      if (d instanceof Date && !Number.isNaN(d.getTime())) {
        return d.toISOString();
      }
    }
  }
  return null;
}

function readFirstNonEmptyString(...candidates: unknown[]): string | null {
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) {
      return c.trim();
    }
  }
  return null;
}

function maskStoreIdForDisplay(rawStoreId: string): string {
  const s = rawStoreId.trim();
  if (s.length <= 4) return s;
  if (s.length <= 8) return `${s.slice(0, 2)}••••${s.slice(-2)}`;
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

async function readFirestorePaymentConfigDoc(): Promise<Record<string, unknown> | null> {
  try {
    const tenantCtx = getActiveTenantRequestContext();
    const targetRef = tenantCtx.tenantId
      ? doc(getPortalDb(), 'tenantSettings', `${tenantCtx.tenantId}_paymentConfig`)
      : doc(getPortalDb(), 'settings', 'paymentConfig');
    const snap = await getDoc(targetRef);
    return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function normalizeAdminPaymentSettingsDto(
  rawConfig: Record<string, unknown> | null | undefined,
  fsDoc: Record<string, unknown> | null = null,
  savedHint?: { storeId?: string; credentialsChanged?: boolean }
): AdminPaymentSettingsDto {
  const raw = rawConfig ?? {};
  const fs = fsDoc ?? {};

  const baseUrl =
    readFirstNonEmptyString(raw.baseUrl, fs.baseUrl) ?? '';

  const rawPlainStoreId = readFirstNonEmptyString(
    raw.storeId,
    raw.store_id,
    fs.storeId,
    fs.store_id,
    savedHint?.storeId
  );
  const storeId =
    rawPlainStoreId && !isMaskedSecretPlaceholder(rawPlainStoreId)
      ? rawPlainStoreId
      : null;

  const rawMaskedStoreId = readFirstNonEmptyString(
    raw.storeIdMasked,
    raw.store_id_masked,
    fs.storeIdMasked,
    fs.store_id_masked
  );

  const storeIdSavedFromFlags = Boolean(
    raw.storeIdSaved === true ||
      raw.hasStoreId === true ||
      fs.storeIdSaved === true ||
      (typeof fs.storeIdEnc === 'string' && fs.storeIdEnc.trim().length > 0) ||
      (typeof fs.storeIdEnc === 'object' && fs.storeIdEnc !== null)
  );

  const storeIdMasked =
    rawMaskedStoreId ??
    (storeId ? maskStoreIdForDisplay(storeId) : null) ??
    (storeIdSavedFromFlags ? 'সংরক্ষিত আছে' : null);
  const storeIdSaved = Boolean(storeId || storeIdMasked || storeIdSavedFromFlags);

  const rawStoreKeyMasked = readFirstNonEmptyString(
    raw.storeKeyMasked,
    fs.storeKeyMasked
  );
  const storeKeySavedFromFlags = Boolean(
    raw.storeKeySaved === true ||
      raw.hasStoreKey === true ||
      fs.storeKeySaved === true ||
      (typeof fs.storeKeyEnc === 'string' && fs.storeKeyEnc.trim().length > 0) ||
      (typeof fs.storeKeyEnc === 'object' && fs.storeKeyEnc !== null)
  );
  const storeKeyMasked =
    rawStoreKeyMasked ?? (storeKeySavedFromFlags ? 'সংরক্ষিত আছে' : null);
  const storeKeySaved = Boolean(storeKeyMasked || storeKeySavedFromFlags);

  const rawWebhookSecretMasked = readFirstNonEmptyString(
    raw.webhookSecretMasked,
    fs.webhookSecretMasked
  );
  const webhookSecretSavedFromFlags = Boolean(
    raw.webhookSecretSaved === true ||
      raw.hasWebhookSecret === true ||
      fs.webhookSecretSaved === true ||
      (typeof fs.webhookSecretEnc === 'string' && fs.webhookSecretEnc.trim().length > 0) ||
      (typeof fs.webhookSecretEnc === 'object' && fs.webhookSecretEnc !== null)
  );
  const webhookSecretMasked =
    rawWebhookSecretMasked ?? (webhookSecretSavedFromFlags ? 'সংরক্ষিত আছে' : null);
  const webhookSecretSaved = Boolean(webhookSecretMasked || webhookSecretSavedFromFlags);

  const rawLastTestOk =
    typeof raw.lastTestOk === 'boolean'
      ? raw.lastTestOk
      : typeof fs.lastTestOk === 'boolean'
        ? fs.lastTestOk
        : raw.payverifyConnected === true || fs.payverifyConnected === true
          ? true
          : null;

  const lastTestOk = savedHint?.credentialsChanged ? null : rawLastTestOk;
  const lastTestedAt = savedHint?.credentialsChanged
    ? null
    : toIsoStringOrNull(raw.lastTestedAt) ?? toIsoStringOrNull(fs.lastTestedAt);
  const lastTestMessageBn = savedHint?.credentialsChanged
    ? null
    : readFirstNonEmptyString(raw.lastTestMessageBn, raw.lastTestMessage, fs.lastTestMessageBn);

  const statusSummary = resolvePayVerifyStatus({
    baseUrl,
    storeIdSaved,
    storeKeySaved,
    webhookSecretSaved,
    lastTestOk,
    lastTestMessageBn,
  });

  return {
    baseUrl,
    storeId,
    storeIdMasked,
    storeIdSaved,
    storeIdSavedAt:
      toIsoStringOrNull(raw.storeIdSavedAt) ?? toIsoStringOrNull(fs.storeIdSavedAt),
    storeKeyMasked,
    storeKeySaved,
    storeKeySavedAt:
      toIsoStringOrNull(raw.storeKeySavedAt) ?? toIsoStringOrNull(fs.storeKeySavedAt),
    webhookSecretMasked,
    webhookSecretSaved,
    webhookSecretSavedAt:
      toIsoStringOrNull(raw.webhookSecretSavedAt) ??
      toIsoStringOrNull(fs.webhookSecretSavedAt),
    lastTestOk,
    lastTestedAt,
    lastTestMessageBn,
    payverifyConnected: statusSummary.connected,
    topUpRateBdt:
      typeof raw.topUpRateBdt === 'number'
        ? raw.topUpRateBdt
        : typeof fs.topUpRateBdt === 'number'
          ? fs.topUpRateBdt
          : DEFAULT_TOPUP_RATE_BDT,
    minTopUpSms:
      typeof raw.minTopUpSms === 'number'
        ? raw.minTopUpSms
        : typeof fs.minTopUpSms === 'number'
          ? fs.minTopUpSms
          : DEFAULT_MIN_TOPUP_SMS,
    updatedAt: toIsoStringOrNull(raw.updatedAt) ?? toIsoStringOrNull(fs.updatedAt),
  };
}

export async function fetchAdminPaymentSettings(): Promise<{
  config: AdminPaymentSettingsDto;
  webhookEndpointUrl: string;
  lastReturnDiagnostic: CheckoutReturnSessionDiagnostic | null;
}> {
  const token = await getAuthBearerToken();
  const [res, fsDoc] = await Promise.all([
    tenantFetch('/api/admin/payment-settings', {
      headers: { Authorization: `Bearer ${token}` },
    }),
    readFirestorePaymentConfigDoc(),
  ]);
  const data = (await res.json()) as {
    ok?: boolean;
    config?: Record<string, unknown>;
    webhookEndpointUrl?: string;
    lastReturnDiagnostic?: CheckoutReturnSessionDiagnostic | null;
    message?: string;
  };
  if (!res.ok || (!data.config && data.ok === false)) {
    throw new Error(data.message || 'পেমেন্ট সেটিংস লোড করা যায়নি।');
  }
  const configSource =
    data.config ?? (data as unknown as Record<string, unknown>);
  return {
    config: normalizeAdminPaymentSettingsDto(configSource, fsDoc),
    webhookEndpointUrl: data.webhookEndpointUrl || '',
    lastReturnDiagnostic: data.lastReturnDiagnostic ?? null,
  };
}

export async function fetchPayVerifyStatusSummaryOnce(): Promise<PayVerifyDashboardSummaryDto | null> {
  try {
    const { config } = await fetchAdminPaymentSettings();
    const summary = resolvePayVerifyStatus({
      baseUrl: config.baseUrl,
      storeIdSaved: Boolean(config.storeId || config.storeIdMasked || config.storeIdSaved),
      storeKeySaved: Boolean(config.storeKeyMasked || config.storeKeySaved),
      webhookSecretSaved: Boolean(config.webhookSecretMasked || config.webhookSecretSaved),
      lastTestOk: config.lastTestOk,
      lastTestMessageBn: config.lastTestMessageBn,
    });
    return {
      status: summary.status,
      payverifyConnected: summary.connected,
      lastTestOk: config.lastTestOk,
      lastTestedAt: config.lastTestedAt,
      lastTestMessageBn: config.lastTestMessageBn,
      reasonBn: summary.reasonBn,
    };
  } catch {
    return null;
  }
}

export async function saveAdminPaymentSettings(payload: {
  baseUrl?: string;
  storeId?: string;
  storeKey?: string;
  webhookSecret?: string;
  topUpRateBdt?: number;
  minTopUpSms?: number;
}): Promise<{ config: AdminPaymentSettingsDto; message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/payment-settings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    config?: Record<string, unknown>;
    message?: string;
  };
  if (!res.ok || data.ok === false) {
    throw new Error(data.message || 'পেমেন্ট সেটিংস সংরক্ষণ করা যায়নি।');
  }

  const credentialsChanged = Boolean(
    payload.baseUrl !== undefined ||
      payload.storeId !== undefined ||
      payload.storeKey !== undefined ||
      payload.webhookSecret !== undefined
  );

  let rawConfig = data.config ?? null;
  let fsDoc = await readFirestorePaymentConfigDoc();

  // If the remote Worker response omitted config or Store ID fields, immediately re-read settings from server
  if (
    !rawConfig ||
    (payload.storeId &&
      !rawConfig.storeId &&
      !rawConfig.storeIdMasked &&
      !rawConfig.storeIdSaved)
  ) {
    try {
      const refreshed = await fetchAdminPaymentSettings();
      return {
        config: normalizeAdminPaymentSettingsDto(
          refreshed.config as unknown as Record<string, unknown>,
          fsDoc,
          { storeId: payload.storeId, credentialsChanged }
        ),
        message: data.message || 'সংরক্ষিত হয়েছে।',
      };
    } catch {
      // Fall back to normalizing what we already received
    }
  }

  return {
    config: normalizeAdminPaymentSettingsDto(rawConfig, fsDoc, {
      storeId: payload.storeId,
      credentialsChanged,
    }),
    message: data.message || 'সংরক্ষিত হয়েছে।',
  };
}

export async function testAdminPayVerifyConnection(): Promise<{
  ok: boolean;
  lastTestOk: boolean;
  lastTestedAt: string | null;
  payverifyConnected: boolean;
  messageBn: string;
  checks?: {
    baseUrlOk: boolean;
    storeIdSaved: boolean;
    storeKeySaved: boolean;
    webhookSecretSaved: boolean;
    reachable: boolean;
    httpStatus: number | null;
  };
}> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/payment-settings/test', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    lastTestOk?: boolean;
    lastTestedAt?: string | null;
    payverifyConnected?: boolean;
    messageBn?: string;
    message?: string;
    checks?: {
      baseUrlOk: boolean;
      storeIdSaved: boolean;
      storeKeySaved: boolean;
      webhookSecretSaved: boolean;
      reachable: boolean;
      httpStatus: number | null;
    };
  };
  const resolvedMessage =
    readFirstNonEmptyString(data.messageBn, data.message) ??
    'সংযোগ পরীক্ষা ব্যর্থ হয়েছে।';
  if (!res.ok) {
    throw new Error(resolvedMessage);
  }
  const ok = Boolean(data.ok);
  const lastTestOk = ok
    ? typeof data.lastTestOk === 'boolean'
      ? data.lastTestOk
      : true
    : false;
  const checksComplete = data.checks
    ? data.checks.baseUrlOk &&
      data.checks.storeIdSaved &&
      data.checks.storeKeySaved &&
      data.checks.webhookSecretSaved
    : true;
  const payverifyConnected =
    ok && lastTestOk && checksComplete
      ? typeof data.payverifyConnected === 'boolean'
        ? data.payverifyConnected
        : true
      : false;
  return {
    ok,
    lastTestOk,
    lastTestedAt: typeof data.lastTestedAt === 'string' ? data.lastTestedAt : null,
    payverifyConnected,
    messageBn:
      readFirstNonEmptyString(data.messageBn, data.message) ??
      (ok ? 'PayVerify সংযোগ ঠিক আছে।' : 'PayVerify সংযোগ পরীক্ষা ব্যর্থ হয়েছে।'),
    checks: data.checks,
  };
}

export interface ManualMarkPaidRequestOptions {
  paymentMethod?: string;
  trxId?: string;
  note?: string;
  reason?: string;
  targetUserId?: string | null;
}

export async function markPurchasePaidManually(
  purchaseId: string,
  reasonOrOptions: string | ManualMarkPaidRequestOptions
): Promise<{ message: string }> {
  const opts: ManualMarkPaidRequestOptions =
    typeof reasonOrOptions === 'string'
      ? { reason: reasonOrOptions, note: reasonOrOptions, paymentMethod: 'নগদ' }
      : reasonOrOptions;

  const parsed = validateManualMarkPaidInput(opts);
  if (!parsed.ok) {
    throw new Error(parsed.errorBn);
  }
  const clean = parsed.data;

  // 1. Try server-authoritative route first
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch(`/api/admin/purchases/${encodeURIComponent(purchaseId)}/mark-paid`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        paymentMethod: clean.paymentMethod,
        trxId: clean.trxId,
        note: clean.note,
        reason: clean.reason,
        targetUserId: clean.targetUserId,
      }),
    });
    let data: { ok?: boolean; message?: string } = {};
    try {
      data = (await res.json()) as typeof data;
    } catch {
      data = {};
    }
    if (res.ok && data.ok) {
      return { message: data.message || 'পরিশোধিত হিসেবে চিহ্নিত হয়েছে।' };
    }
    if (res.status !== 404 && res.status !== 501) {
      throw new Error(data.message || 'ম্যানুয়াল পেমেন্ট সম্পন্ন করা যায়নি।');
    }
  } catch (err) {
    if (
      !(err instanceof ApiUnavailableError) &&
      err instanceof Error &&
      !err.message.includes('404') &&
      !err.message.includes('501')
    ) {
      throw err;
    }
  }

  // 2. Direct atomic Firestore transaction fallback (for Worker deployments without this route)
  const db = getPortalDb();
  const auth = getPortalAuth();
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('অ্যাডমিন সেশন পাওয়া যায়নি। আবার লগইন করুন।');
  }
  const adminUid = currentUser.uid;
  const adminName = (currentUser.displayName || currentUser.email || 'সুপার অ্যাডমিন').slice(0, 100);
  const adminEmail = (currentUser.email || '').slice(0, 160);

  const purchaseRef = doc(db, 'purchases', purchaseId);
  const preSnap = await getDoc(purchaseRef);
  if (!preSnap.exists()) {
    throw new Error('অর্ডারটি পাওয়া যায়নি।');
  }
  const preData = preSnap.data() as Partial<PurchaseRecord>;
  const targetUserId = String(preData.userId || '').trim() || clean.targetUserId || '';
  if (!targetUserId) {
    throw new Error('এই অতিথি অর্ডারটির জন্য একটি নিবন্ধিত মার্চেন্ট অ্যাকাউন্ট নির্বাচন করুন।');
  }

  const userRef = doc(db, 'users', targetUserId);
  const randSuffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const ledgerRef = doc(db, 'wallets', targetUserId, 'ledger', `man_${randSuffix}`);
  const auditRef = doc(db, 'paymentAudits', `aud_${randSuffix}`);
  const adminAuditRef = doc(db, 'adminAudits', `aad_${randSuffix}`);

  const txResult = await runTransaction(db, async (tx) => {
    const [pSnap, uSnap] = await Promise.all([tx.get(purchaseRef), tx.get(userRef)]);
    if (!pSnap.exists()) throw new Error('অর্ডারটি পাওয়া যায়নি।');
    const p = pSnap.data() as Partial<PurchaseRecord>;

    if (p.status === 'paid' || p.status === 'paid_unclaimed') {
      throw new Error('এই অর্ডারটি ইতিমধ্যেই পরিশোধিত হিসেবে চিহ্নিত আছে।');
    }
    if (!isPurchaseManuallyMarkable({ status: p.status ?? 'expired', isReversal: p.isReversal })) {
      throw new Error('এই অর্ডারটি ম্যানুয়ালি পরিশোধিত চিহ্নিত করা যাবে না।');
    }
    if (!uSnap.exists()) throw new Error('মার্চেন্ট অ্যাকাউন্ট পাওয়া যায়নি।');

    const u = uSnap.data() as Partial<UserProfile>;
    const smsCount = Math.max(0, Math.floor(Number(p.smsCount || 0)));
    const amountBdt = Number(p.amountBdt || 0);
    const prevBalance = Math.max(0, Math.floor(Number(u.smsBalance || 0)));
    const nextBalance = prevBalance + smsCount;
    const nextTotalGiven = Math.max(0, Math.floor(Number(u.totalCreditsGiven || 0))) + smsCount;
    const effectiveTrx = clean.trxId || (typeof p.transactionId === 'string' && p.transactionId.trim() ? p.transactionId.trim() : null);
    const tenantId = typeof p.tenantId === 'string' && p.tenantId.trim() ? p.tenantId.trim() : null;
    const merchantName = String(u.name || p.userName || p.buyerName || 'মার্চেন্ট');
    const refCode = String(p.reference || purchaseId);

    const purchaseUpdate: Record<string, unknown> = {
      status: 'paid',
      isManual: true,
      paymentMethod: clean.paymentMethod,
      transactionId: effectiveTrx,
      paidAmountBdt: amountBdt,
      paidAt: serverTimestamp(),
      manualNote: clean.note,
      manualMarkReason: clean.reason,
      manualMarkedBy: adminUid,
      manualMarkedByName: adminName,
      updatedAt: serverTimestamp(),
    };
    if (!String(p.userId || '').trim()) {
      purchaseUpdate.userId = targetUserId;
      purchaseUpdate.userName = merchantName;
      purchaseUpdate.userEmail = String(u.email || p.buyerEmail || '');
    }
    tx.update(purchaseRef, purchaseUpdate);

    const userUpdate: Record<string, unknown> = {
      smsBalance: nextBalance,
      totalCreditsGiven: nextTotalGiven,
      updatedAt: serverTimestamp(),
    };
    if (p.type === 'plan' && p.planId && p.planName) {
      userUpdate.planId = p.planId;
      userUpdate.planName = p.planName;
    }
    tx.update(userRef, userUpdate);

    if (smsCount > 0) {
      tx.set(ledgerRef, {
        ...(tenantId ? { tenantId } : {}),
        userId: targetUserId,
        type: 'credit',
        amount: smsCount,
        balanceAfter: nextBalance,
        reason: `ম্যানুয়াল পেমেন্ট নিশ্চিত (${refCode})`.slice(0, 200),
        createdBy: adminUid,
        createdAt: serverTimestamp(),
      });
    }

    const orderCategory: 'plan' | 'recharge' = p.type === 'plan' ? 'plan' : 'recharge';
    tx.set(auditRef, {
      ...(tenantId ? { tenantId } : {}),
      purchaseId,
      reference: refCode,
      userId: targetUserId,
      userName: merchantName,
      smsCount,
      amountBdt,
      reason: clean.reason,
      action: 'manual_mark_paid',
      orderCategory,
      paymentMethod: clean.paymentMethod,
      trxId: effectiveTrx,
      note: clean.note,
      adminUid,
      adminName,
      adminEmail,
      createdAt: serverTimestamp(),
    });

    tx.set(adminAuditRef, {
      ...(tenantId ? { tenantId } : {}),
      category: 'money',
      action: 'manual_mark_paid',
      detailBn: `${merchantName}-এর ${refCode} অর্ডারে ${smsCount} SMS (${clean.paymentMethod}${effectiveTrx ? ` · ${effectiveTrx}` : ''}) ম্যানুয়ালি পরিশোধিত চিহ্নিত করা হয়েছে।`,
      reason: clean.reason,
      targetId: purchaseId,
      targetLabel: refCode,
      beforeValue: `অপেক্ষমাণ (ব্যালেন্স ${prevBalance} SMS)`,
      afterValue: `পরিশোধিত ৳${amountBdt} (ব্যালেন্স ${nextBalance} SMS)`,
      actorRole: 'owner',
      adminUid,
      adminName,
      adminEmail,
      createdAt: serverTimestamp(),
    });

    return { smsCount };
  });

  return {
    message: `${txResult.smsCount} SMS গ্রাহকের ওয়ালেটে যোগ হয়েছে এবং অডিট লগ সংরক্ষিত হয়েছে।`,
  };
}

export async function adminCreateManualOrderApi(
  input: ManualOrderFormInput,
  context: {
    plans: readonly PlanRecord[];
    packages: readonly RechargePackageRecord[];
    topUpRateBdt: number;
    tenantId?: string | null;
  }
): Promise<{
  purchaseId: string;
  reference: string;
  smsCount: number;
  amountBdt: number;
  alreadyProcessed?: boolean;
  message: string;
}> {
  const parsed = validateManualOrderInput(input, context);
  if (!parsed.ok) {
    throw new Error(parsed.errorBn);
  }
  const clean = parsed.data;

  // 1. Try server-authoritative route first
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch('/api/admin/manual-orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        userId: clean.userId,
        orderType: clean.orderType,
        planId: clean.planId,
        planChangeType: clean.planChangeType,
        packageId: clean.packageId,
        smsCount: clean.smsCount,
        amountBdt: clean.amountBdt,
        priceOverrideReason: clean.priceOverrideReason,
        paymentMethod: clean.paymentMethod,
        trxId: clean.trxId,
        note: clean.note,
        idempotencyKey: clean.idempotencyKey,
      }),
    });
    let data: {
      ok?: boolean;
      alreadyProcessed?: boolean;
      purchaseId?: string;
      reference?: string;
      smsCount?: number;
      amountBdt?: number;
      message?: string;
    } = {};
    try {
      data = (await res.json()) as typeof data;
    } catch {
      data = {};
    }
    if (res.ok && data.ok && data.purchaseId) {
      return {
        purchaseId: data.purchaseId,
        reference: data.reference || buildManualOrderReference(clean.orderType, clean.idempotencyKey),
        smsCount: Number(data.smsCount ?? clean.smsCount),
        amountBdt: Number(data.amountBdt ?? clean.amountBdt),
        alreadyProcessed: Boolean(data.alreadyProcessed),
        message: data.message || 'ম্যানুয়াল অর্ডার তৈরি হয়েছে।',
      };
    }
    if (res.status !== 404 && res.status !== 501) {
      throw new Error(data.message || 'ম্যানুয়াল অর্ডার তৈরি করা যায়নি।');
    }
  } catch (err) {
    if (
      !(err instanceof ApiUnavailableError) &&
      err instanceof Error &&
      !err.message.includes('404') &&
      !err.message.includes('501')
    ) {
      throw err;
    }
  }

  // 2. Direct atomic Firestore transaction fallback (deterministic doc ID prevents double-crediting)
  const db = getPortalDb();
  const auth = getPortalAuth();
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('অ্যাডমিন সেশন পাওয়া যায়নি। আবার লগইন করুন।');
  }
  const adminUid = currentUser.uid;
  const adminName = (currentUser.displayName || currentUser.email || 'সুপার অ্যাডমিন').slice(0, 100);
  const adminEmail = (currentUser.email || '').slice(0, 160);

  const purchaseId = `man_${clean.idempotencyKey}`;
  const reference = buildManualOrderReference(clean.orderType, clean.idempotencyKey);
  const purchaseRef = doc(db, 'purchases', purchaseId);
  const userRef = doc(db, 'users', clean.userId);
  const ledgerRef = doc(db, 'wallets', clean.userId, 'ledger', `led_${clean.idempotencyKey}`);
  const auditRef = doc(db, 'paymentAudits', `aud_${clean.idempotencyKey}`);
  const adminAuditRef = doc(db, 'adminAudits', `aad_${clean.idempotencyKey}`);

  const txResult = await runTransaction(db, async (tx) => {
    const [existingSnap, uSnap] = await Promise.all([tx.get(purchaseRef), tx.get(userRef)]);
    if (existingSnap.exists()) {
      const prev = existingSnap.data();
      return {
        alreadyProcessed: true,
        reference: String(prev.reference || reference),
        smsCount: Number(prev.smsCount || clean.smsCount),
        amountBdt: Number(prev.amountBdt || clean.amountBdt),
      };
    }
    if (!uSnap.exists()) throw new Error('মার্চেন্ট অ্যাকাউন্ট পাওয়া যায়নি।');

    const u = uSnap.data() as Partial<UserProfile>;
    const tenantId =
      (typeof u.tenantId === 'string' && u.tenantId.trim()) ||
      (typeof context.tenantId === 'string' && context.tenantId.trim()) ||
      null;
    const prevBalance = Math.max(0, Math.floor(Number(u.smsBalance || 0)));
    const nextBalance = prevBalance + clean.smsCount;
    const nextTotalGiven = Math.max(0, Math.floor(Number(u.totalCreditsGiven || 0))) + clean.smsCount;
    const merchantName = String(u.name || 'মার্চেন্ট');
    const merchantEmail = String(u.email || '');
    const merchantPhone = typeof u.phone === 'string' ? u.phone : null;

    tx.set(purchaseRef, {
      ...(tenantId ? { tenantId } : {}),
      reference,
      userId: clean.userId,
      userName: merchantName,
      userEmail: merchantEmail,
      buyerName: merchantName,
      buyerPhone: merchantPhone,
      buyerEmail: merchantEmail,
      type: clean.orderType,
      planId: clean.planId,
      planName: clean.planName,
      packageId: clean.packageId,
      packageName: clean.packageName,
      changeType: clean.planChangeType,
      smsCount: clean.smsCount,
      amountBdt: clean.amountBdt,
      originalAmountBdt: clean.defaultAmountBdt,
      priceOverrideReason: clean.priceOverrideReason,
      status: 'paid',
      source: 'manual',
      isManual: true,
      paymentMethod: clean.paymentMethod,
      manualNote: clean.note,
      idempotencyKey: clean.idempotencyKey,
      websiteId: null,
      websiteName: null,
      checkoutUrl: null,
      transactionId: clean.trxId,
      paidAmountBdt: clean.amountBdt,
      paidAt: serverTimestamp(),
      expiresAt: null,
      manualMarkReason: clean.effectiveReason,
      manualMarkedBy: adminUid,
      manualMarkedByName: adminName,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const userUpdate: Record<string, unknown> = {
      smsBalance: nextBalance,
      totalCreditsGiven: nextTotalGiven,
      updatedAt: serverTimestamp(),
    };
    if (clean.orderType === 'plan' && clean.planId && clean.planName) {
      userUpdate.planId = clean.planId;
      userUpdate.planName = clean.planName;
    }
    tx.update(userRef, userUpdate);

    tx.set(ledgerRef, {
      ...(tenantId ? { tenantId } : {}),
      userId: clean.userId,
      type: 'credit',
      amount: clean.smsCount,
      balanceAfter: nextBalance,
      reason: `ম্যানুয়াল ${clean.orderType === 'plan' ? `প্ল্যান (${clean.planName})` : clean.orderType === 'package' ? `প্যাকেজ (${clean.packageName})` : 'রিচার্জ'} — ${reference}`.slice(0, 200),
      createdBy: adminUid,
      createdAt: serverTimestamp(),
    });

    const itemLabel =
      clean.orderType === 'plan'
        ? `প্ল্যান (${clean.planName})`
        : clean.orderType === 'package'
          ? `প্যাকেজ (${clean.packageName})`
          : 'SMS টপ-আপ';

    tx.set(auditRef, {
      ...(tenantId ? { tenantId } : {}),
      purchaseId,
      reference,
      userId: clean.userId,
      userName: merchantName,
      smsCount: clean.smsCount,
      amountBdt: clean.amountBdt,
      reason: clean.effectiveReason,
      action: 'manual_order_created',
      orderCategory: clean.orderType === 'plan' ? 'plan' : 'recharge',
      paymentMethod: clean.paymentMethod,
      trxId: clean.trxId,
      note: clean.note || clean.priceOverrideReason || null,
      adminUid,
      adminName,
      adminEmail,
      createdAt: serverTimestamp(),
    });

    tx.set(adminAuditRef, {
      ...(tenantId ? { tenantId } : {}),
      category: 'money',
      action: 'manual_order_created',
      detailBn: `${merchantName}-এর জন্য ম্যানুয়াল ${itemLabel} অর্ডার (${reference}) তৈরি করে ${clean.smsCount} SMS যোগ করা হয়েছে (৳${clean.amountBdt} · ${clean.paymentMethod}).`,
      reason: clean.effectiveReason,
      targetId: purchaseId,
      targetLabel: reference,
      beforeValue: `ব্যালেন্স ${prevBalance} SMS`,
      afterValue: `৳${clean.amountBdt} · ব্যালেন্স ${nextBalance} SMS`,
      actorRole: 'owner',
      adminUid,
      adminName,
      adminEmail,
      createdAt: serverTimestamp(),
    });

    return {
      alreadyProcessed: false,
      reference,
      smsCount: clean.smsCount,
      amountBdt: clean.amountBdt,
    };
  });

  return {
    purchaseId,
    reference: txResult.reference,
    smsCount: txResult.smsCount,
    amountBdt: txResult.amountBdt,
    alreadyProcessed: txResult.alreadyProcessed,
    message: txResult.alreadyProcessed
      ? 'এই ম্যানুয়াল অর্ডারটি ইতিমধ্যেই সম্পন্ন হয়েছে (দ্বিগুণ ক্রেডিট হয়নি)।'
      : `ম্যানুয়াল অর্ডার (${txResult.reference}) তৈরি হয়েছে এবং ${txResult.smsCount} SMS ক্রেডিট করা হয়েছে।`,
  };
}

export async function adminReverseManualOrderApi(
  purchaseId: string,
  reason: string
): Promise<{ reversalId: string; reference: string; debitedSms: number; message: string }> {
  const parsed = validateManualReverseInput({ reason });
  if (!parsed.ok) {
    throw new Error(parsed.errorBn);
  }
  const cleanReason = parsed.reason;

  // 1. Try server-authoritative route first
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch(`/api/admin/purchases/${encodeURIComponent(purchaseId)}/reverse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ reason: cleanReason }),
    });
    let data: {
      ok?: boolean;
      reversalId?: string;
      reference?: string;
      debitedSms?: number;
      message?: string;
    } = {};
    try {
      data = (await res.json()) as typeof data;
    } catch {
      data = {};
    }
    if (res.ok && data.ok) {
      return {
        reversalId: data.reversalId || `rev_${purchaseId}`,
        reference: data.reference || `REV-${purchaseId}`,
        debitedSms: Number(data.debitedSms ?? 0),
        message: data.message || 'রিভার্স এন্ট্রি সংরক্ষিত হয়েছে।',
      };
    }
    if (res.status !== 404 && res.status !== 501) {
      throw new Error(data.message || 'রিভার্স এন্ট্রি তৈরি করা যায়নি।');
    }
  } catch (err) {
    if (
      !(err instanceof ApiUnavailableError) &&
      err instanceof Error &&
      !err.message.includes('404') &&
      !err.message.includes('501')
    ) {
      throw err;
    }
  }

  // 2. Direct atomic Firestore transaction fallback
  const db = getPortalDb();
  const auth = getPortalAuth();
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('অ্যাডমিন সেশন পাওয়া যায়নি। আবার লগইন করুন।');
  }
  const adminUid = currentUser.uid;
  const adminName = (currentUser.displayName || currentUser.email || 'সুপার অ্যাডমিন').slice(0, 100);
  const adminEmail = (currentUser.email || '').slice(0, 160);

  const origRef = doc(db, 'purchases', purchaseId);
  const preSnap = await getDoc(origRef);
  if (!preSnap.exists()) {
    throw new Error('অর্ডারটি পাওয়া যায়নি।');
  }
  const preData = preSnap.data() as Partial<PurchaseRecord>;
  const targetUserId = String(preData.userId || '').trim();
  if (!targetUserId) {
    throw new Error('এই অর্ডারের সাথে কোনো মার্চেন্ট যুক্ত নেই।');
  }

  const reversalId = `rev_${purchaseId}`;
  const reversalRef = doc(db, 'purchases', reversalId);
  const userRef = doc(db, 'users', targetUserId);
  const ledgerRef = doc(db, 'wallets', targetUserId, 'ledger', `led_rev_${purchaseId}`);
  const auditRef = doc(db, 'paymentAudits', `aud_rev_${purchaseId}`);
  const adminAuditRef = doc(db, 'adminAudits', `aad_rev_${purchaseId}`);

  const txResult = await runTransaction(db, async (tx) => {
    const [origSnap, revSnap, uSnap] = await Promise.all([
      tx.get(origRef),
      tx.get(reversalRef),
      tx.get(userRef),
    ]);
    if (!origSnap.exists()) throw new Error('অর্ডারটি পাওয়া যায়নি।');
    const orig = origSnap.data() as Partial<PurchaseRecord>;

    if (orig.reversedById || revSnap.exists()) {
      throw new Error('এই অর্ডারটির রিভার্স এন্ট্রি ইতিমধ্যেই তৈরি করা হয়েছে।');
    }
    if (
      orig.isReversal ||
      orig.status !== 'paid' ||
      !isPurchaseManual({
        isManual: orig.isManual,
        source: orig.source ?? 'panel',
        manualMarkedBy: orig.manualMarkedBy ?? null,
        manualMarkReason: orig.manualMarkReason ?? null,
      })
    ) {
      throw new Error('শুধুমাত্র পরিশোধিত ম্যানুয়াল অর্ডারেই রিভার্স এন্ট্রি করা যাবে।');
    }
    if (!uSnap.exists()) throw new Error('মার্চেন্ট অ্যাকাউন্ট পাওয়া যায়নি।');

    const u = uSnap.data() as Partial<UserProfile>;
    const tenantId = typeof orig.tenantId === 'string' && orig.tenantId.trim() ? orig.tenantId.trim() : null;
    const origSms = Math.max(0, Math.floor(Number(orig.smsCount || 0)));
    const origAmount = Number(orig.paidAmountBdt ?? orig.amountBdt ?? 0);
    const prevBalance = Math.max(0, Math.floor(Number(u.smsBalance || 0)));
    const prevTotalGiven = Math.max(0, Math.floor(Number(u.totalCreditsGiven || 0)));
    const debitedSms = Math.min(prevBalance, origSms);
    const nextBalance = prevBalance - debitedSms;
    const nextTotalGiven = Math.max(0, prevTotalGiven - origSms);
    const origRefCode = String(orig.reference || purchaseId);
    const reversalRefCode = `REV-${origRefCode}`.slice(0, 64);
    const merchantName = String(u.name || orig.userName || 'মার্চেন্ট');

    tx.update(origRef, {
      status: 'refunded',
      refundReason: cleanReason,
      refundedAt: serverTimestamp(),
      reversedById: reversalId,
      reversedByUid: adminUid,
      reversedByName: adminName,
      reversedAt: serverTimestamp(),
      reversalReason: cleanReason,
      updatedAt: serverTimestamp(),
    });

    tx.set(reversalRef, {
      ...(tenantId ? { tenantId } : {}),
      reference: reversalRefCode,
      userId: targetUserId,
      userName: merchantName,
      userEmail: String(u.email || orig.userEmail || ''),
      buyerName: merchantName,
      buyerPhone: typeof u.phone === 'string' ? u.phone : orig.buyerPhone ?? null,
      buyerEmail: String(u.email || orig.userEmail || ''),
      type: orig.type || 'topup',
      planId: orig.planId ?? null,
      planName: orig.planName ?? null,
      packageId: orig.packageId ?? null,
      packageName: orig.packageName ?? null,
      changeType: orig.changeType ?? null,
      smsCount: -origSms,
      amountBdt: -Math.abs(origAmount),
      paidAmountBdt: -Math.abs(origAmount),
      status: 'refunded',
      source: 'manual',
      isManual: true,
      isReversal: true,
      reversalOfPurchaseId: purchaseId,
      reversalOfReference: origRefCode,
      reversalReason: cleanReason,
      paymentMethod: orig.paymentMethod ?? null,
      manualNote: cleanReason,
      websiteId: null,
      websiteName: null,
      checkoutUrl: null,
      transactionId: orig.transactionId ?? null,
      paidAt: serverTimestamp(),
      expiresAt: null,
      manualMarkReason: `রিভার্স এন্ট্রি (${origRefCode}): ${cleanReason}`.slice(0, 240),
      manualMarkedBy: adminUid,
      manualMarkedByName: adminName,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    tx.update(userRef, {
      smsBalance: nextBalance,
      totalCreditsGiven: nextTotalGiven,
      updatedAt: serverTimestamp(),
    });

    if (debitedSms > 0) {
      tx.set(ledgerRef, {
        ...(tenantId ? { tenantId } : {}),
        userId: targetUserId,
        type: 'debit',
        amount: debitedSms,
        balanceAfter: nextBalance,
        reason: `রিভার্স এন্ট্রি (${origRefCode}): ${cleanReason}`.slice(0, 200),
        createdBy: adminUid,
        createdAt: serverTimestamp(),
      });
    }

    const orderCategory: 'plan' | 'recharge' = orig.type === 'plan' ? 'plan' : 'recharge';
    tx.set(auditRef, {
      ...(tenantId ? { tenantId } : {}),
      purchaseId: reversalId,
      reference: reversalRefCode,
      reversalOfPurchaseId: purchaseId,
      userId: targetUserId,
      userName: merchantName,
      smsCount: -origSms,
      amountBdt: -Math.abs(origAmount),
      reason: cleanReason,
      action: 'manual_order_reversed',
      orderCategory,
      paymentMethod: orig.paymentMethod ?? null,
      trxId: orig.transactionId ?? null,
      note: cleanReason,
      adminUid,
      adminName,
      adminEmail,
      createdAt: serverTimestamp(),
    });

    tx.set(adminAuditRef, {
      ...(tenantId ? { tenantId } : {}),
      category: 'money',
      action: 'manual_order_reversed',
      detailBn: `${merchantName}-এর ম্যানুয়াল অর্ডার ${origRefCode} (৳${origAmount})-এর বিপরীতে রিভার্স এন্ট্রি (${reversalRefCode}) তৈরি করা হয়েছে (${debitedSms} SMS সমন্বয়)।`,
      reason: cleanReason,
      targetId: reversalId,
      targetLabel: reversalRefCode,
      beforeValue: `পরিশোধিত ৳${origAmount} (ব্যালেন্স ${prevBalance} SMS)`,
      afterValue: `রিভার্স এন্ট্রি (ব্যালেন্স ${nextBalance} SMS)`,
      actorRole: 'owner',
      adminUid,
      adminName,
      adminEmail,
      createdAt: serverTimestamp(),
    });

    return { reversalRefCode, debitedSms };
  });

  return {
    reversalId,
    reference: txResult.reversalRefCode,
    debitedSms: txResult.debitedSms,
    message: `রিভার্স এন্ট্রি (${txResult.reversalRefCode}) সংরক্ষিত হয়েছে এবং ${txResult.debitedSms} SMS সমন্বয় করা হয়েছে।`,
  };
}

export interface CheckoutCreateResult {
  purchaseId: string;
  reference: string;
  type: 'plan' | 'topup' | 'package';
  planName: string | null;
  packageId?: string | null;
  packageName?: string | null;
  smsCount: number;
  amountBdt: number;
  status: 'payment_pending';
  expiresAtMs: number;
  checkoutUrl: string | null;
  warningBn: string | null;
  reused?: boolean;
}

export class CheckoutRequestError extends Error {
  errorCode?: string;
  reference?: string;
  purchaseId?: string;
  canRetry?: boolean;

  constructor(
    message: string,
    opts?: { errorCode?: string; reference?: string; purchaseId?: string; canRetry?: boolean }
  ) {
    super(message);
    this.name = 'CheckoutRequestError';
    this.errorCode = opts?.errorCode;
    this.reference = opts?.reference;
    this.purchaseId = opts?.purchaseId;
    this.canRetry = opts?.canRetry;
  }
}

export async function createCustomerCheckout(
  payload:
    | { type: 'plan'; planId: string; idempotencyKey?: string; retryReference?: string }
    | { type: 'topup'; smsCount: number; idempotencyKey?: string; retryReference?: string }
    | { type: 'package'; packageId: string; idempotencyKey?: string; retryReference?: string }
): Promise<CheckoutCreateResult> {
  const token = await getAuthBearerToken();
  const returnUrls = getFrontendCheckoutReturnPayload(getActiveTenantRequestContext().tenantSlug);
  const res = await tenantFetch(
    '/api/payments/create-checkout',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        ...payload,
        ...returnUrls,
      }),
    },
    PAYMENT_CLIENT_TIMEOUT_MS
  );
  const data = (await res.json().catch(() => ({}))) as Partial<CheckoutCreateResult> & {
    ok?: boolean;
    errorCode?: string;
    message?: string;
    messageBn?: string;
    error?: string;
    canRetry?: boolean;
  };
  const errMsg =
    (typeof data.message === 'string' && data.message.trim()) ||
    (typeof data.messageBn === 'string' && data.messageBn.trim()) ||
    (typeof data.warningBn === 'string' && data.warningBn.trim()) ||
    (typeof data.error === 'string' && data.error.trim()) ||
    'PayVerify পেমেন্ট সেশন তৈরি করা যায়নি। অনুগ্রহ করে একটু পর আবার চেষ্টা করুন।';

  if (!res.ok || !data.ok || !data.reference) {
    throw new CheckoutRequestError(errMsg, {
      errorCode: typeof data.errorCode === 'string' ? data.errorCode : undefined,
      reference: typeof data.reference === 'string' ? data.reference : undefined,
      purchaseId: typeof data.purchaseId === 'string' ? data.purchaseId : undefined,
      canRetry: data.canRetry !== false,
    });
  }

  const checkoutUrl = typeof data.checkoutUrl === 'string' ? data.checkoutUrl.trim() : '';
  if (!/^https?:\/\//i.test(checkoutUrl)) {
    throw new CheckoutRequestError(
      (typeof data.warningBn === 'string' && data.warningBn.trim()) ||
        (typeof data.message === 'string' && data.message.trim()) ||
        'PayVerify পেমেন্ট লিংক তৈরি হয়নি। পেমেন্ট সেটিংস (Base URL, Store ID, Store API Key) যাচাই করুন।',
      {
        errorCode: typeof data.errorCode === 'string' ? data.errorCode : 'PAYVERIFY_MISSING_CHECKOUT_URL',
        reference: typeof data.reference === 'string' ? data.reference : undefined,
        purchaseId: typeof data.purchaseId === 'string' ? data.purchaseId : undefined,
        canRetry: true,
      }
    );
  }

  return {
    ...(data as CheckoutCreateResult),
    checkoutUrl,
  };
}

export async function saveCustomerWebhookConfig(payload: {
  url?: string;
  secret?: string;
  rotateSecret?: boolean;
  sandboxUrl?: string;
  sandboxSecret?: string;
  rotateSandboxSecret?: boolean;
}): Promise<{
  url: string | null;
  maskedSecret: string | null;
  freshSecret: string | null;
  sandboxUrl: string | null;
  sandboxMaskedSecret: string | null;
  freshSandboxSecret: string | null;
  message: string;
}> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/customer/webhook', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    url?: string | null;
    maskedSecret?: string | null;
    freshSecret?: string | null;
    sandboxUrl?: string | null;
    sandboxMaskedSecret?: string | null;
    freshSandboxSecret?: string | null;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'Webhook সংরক্ষণ করা যায়নি।');
  }
  return {
    url: data.url ?? null,
    maskedSecret: data.maskedSecret ?? null,
    freshSecret: data.freshSecret ?? null,
    sandboxUrl: data.sandboxUrl ?? null,
    sandboxMaskedSecret: data.sandboxMaskedSecret ?? null,
    freshSandboxSecret: data.freshSandboxSecret ?? null,
    message: data.message || 'Webhook সংরক্ষিত হয়েছে।',
  };
}

export async function sendCustomerTestWebhook(
  mode: 'live' | 'sandbox' = 'live'
): Promise<{
  delivered: boolean;
  resumedWebhooks?: boolean;
  messageBn: string;
}> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/customer/webhook/test', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ mode }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    delivered?: boolean;
    resumedWebhooks?: boolean;
    messageBn?: string;
    message?: string;
  };
  if (!res.ok && data.delivered === undefined) {
    throw new Error(data.messageBn || data.message || 'টেস্ট Webhook পাঠানো যায়নি।');
  }
  return {
    delivered: Boolean(data.delivered),
    resumedWebhooks: Boolean(data.resumedWebhooks),
    messageBn: data.messageBn || data.message || 'টেস্ট সম্পন্ন হয়েছে।',
  };
}

export interface PublicRechargeInfo {
  website: { name: string; domain: string };
  plans: Array<{
    id: string;
    name: string;
    smsCount: number;
    priceBdt: number;
    isPopular: boolean;
    sortOrder: number;
  }>;
  topUpRateBdt: number;
  minTopUpSms: number;
  payverifyConfigured: boolean;
  branding?: {
    brandName: string;
    logoUrl: string | null;
    accentColor: string;
    accentHover: string;
    accentSoft: string;
  };
}

export async function fetchPublicRechargeInfo(token: string): Promise<PublicRechargeInfo> {
  const res = await tenantFetch(`/api/public/recharge/${encodeURIComponent(token)}`);
  const data = (await res.json()) as Partial<PublicRechargeInfo> & {
    ok?: boolean;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.website) {
    throw new Error(data.message || 'রিচার্জ লিংকটি সঠিক নয় বা মেয়াদোত্তীর্ণ।');
  }
  return data as PublicRechargeInfo;
}

export async function createPublicRechargeCheckout(
  token: string,
  payload:
    | { type: 'plan'; planId: string; idempotencyKey?: string; retryReference?: string }
    | { type: 'topup'; smsCount: number; idempotencyKey?: string; retryReference?: string }
): Promise<CheckoutCreateResult> {
  const returnUrls = getFrontendCheckoutReturnPayload(getActiveTenantRequestContext().tenantSlug);
  const res = await tenantFetch(
    `/api/public/recharge/${encodeURIComponent(token)}/checkout`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
        ...returnUrls,
      }),
    },
    PAYMENT_CLIENT_TIMEOUT_MS
  );
  const data = (await res.json().catch(() => ({}))) as Partial<CheckoutCreateResult> & {
    ok?: boolean;
    errorCode?: string;
    message?: string;
    messageBn?: string;
    error?: string;
    canRetry?: boolean;
  };
  const errMsg =
    (typeof data.message === 'string' && data.message.trim()) ||
    (typeof data.messageBn === 'string' && data.messageBn.trim()) ||
    (typeof data.warningBn === 'string' && data.warningBn.trim()) ||
    (typeof data.error === 'string' && data.error.trim()) ||
    'পেমেন্ট শুরু করা যায়নি।';

  if (!res.ok || !data.ok || !data.reference) {
    throw new CheckoutRequestError(errMsg, {
      errorCode: typeof data.errorCode === 'string' ? data.errorCode : undefined,
      reference: typeof data.reference === 'string' ? data.reference : undefined,
      purchaseId: typeof data.purchaseId === 'string' ? data.purchaseId : undefined,
      canRetry: data.canRetry !== false,
    });
  }

  const checkoutUrl = typeof data.checkoutUrl === 'string' ? data.checkoutUrl.trim() : '';
  if (!/^https?:\/\//i.test(checkoutUrl)) {
    throw new CheckoutRequestError(
      (typeof data.warningBn === 'string' && data.warningBn.trim()) ||
        (typeof data.message === 'string' && data.message.trim()) ||
        'PayVerify পেমেন্ট লিংক তৈরি হয়নি। অনুগ্রহ করে আবার চেষ্টা করুন।',
      {
        errorCode: typeof data.errorCode === 'string' ? data.errorCode : 'PAYVERIFY_MISSING_CHECKOUT_URL',
        reference: typeof data.reference === 'string' ? data.reference : undefined,
        purchaseId: typeof data.purchaseId === 'string' ? data.purchaseId : undefined,
        canRetry: true,
      }
    );
  }

  return {
    ...(data as CheckoutCreateResult),
    checkoutUrl,
  };
}

export interface PublicPurchaseStatus {
  reference: string;
  status: 'payment_pending' | 'paid' | 'expired' | 'amount_mismatch' | 'paid_unclaimed' | 'refunded';
  type: 'plan' | 'topup' | 'package';
  planId?: string | null;
  planName: string | null;
  packageId?: string | null;
  packageName?: string | null;
  source?: string | null;
  smsCount: number;
  amountBdt: number;
  expiresAtMs: number;
  paidAt: string | null;
}

export async function fetchPublicPurchaseStatus(
  reference: string
): Promise<PublicPurchaseStatus> {
  const res = await tenantFetch(`/api/public/purchases/${encodeURIComponent(reference)}/status`);
  const data = (await res.json()) as Partial<PublicPurchaseStatus> & {
    ok?: boolean;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.reference) {
    throw new Error(data.message || 'অর্ডারের অবস্থা পাওয়া যায়নি।');
  }
  return data as PublicPurchaseStatus;
}

// =============================================================================
// Prompt 04: Licences, Branding, Edition Mode & Gateway Phone Remote Controls
// =============================================================================

export function subscribeBrandingSettings(
  onChange: (branding: BrandingSettings) => void,
  tenantId: string | null = null
): Unsubscribe {
  const defaultVal: BrandingSettings = {
    brandName: DEFAULT_BRAND_NAME,
    logoUrl: null,
    logoSavedAt: null,
    accentColor: DEFAULT_ACCENT_PRESET.primary,
    accentHover: DEFAULT_ACCENT_PRESET.hover,
    accentSoft: DEFAULT_ACCENT_PRESET.soft,
    supportPhone: '',
    supportEmail: '',
    minAppVersion: '',
    latestVersion: '',
    seoTitle: null,
    seoDescription: null,
    ogImageUrl: null,
    updatedAt: null,
  };

  const targetRef = tenantId
    ? doc(getPortalDb(), 'tenantSettings', `${tenantId}_branding`)
    : doc(getPortalDb(), 'settings', 'branding');

  return onSnapshot(
    targetRef,
    (snap) => {
      if (snap.exists()) {
        const d = snap.data();
        const preset = resolveAccentPreset(
          typeof d.accentColor === 'string' ? d.accentColor : undefined
        );
        onChange({
          brandName:
            typeof d.brandName === 'string' && d.brandName.trim()
              ? d.brandName.trim()
              : DEFAULT_BRAND_NAME,
          logoUrl: typeof d.logoUrl === 'string' && d.logoUrl.trim() ? d.logoUrl.trim() : null,
          logoSavedAt: d.logoSavedAt ?? null,
          accentColor: preset.primary,
          accentHover: typeof d.accentHover === 'string' ? d.accentHover : preset.hover,
          accentSoft: typeof d.accentSoft === 'string' ? d.accentSoft : preset.soft,
          supportPhone: typeof d.supportPhone === 'string' ? d.supportPhone : '',
          supportEmail: typeof d.supportEmail === 'string' ? d.supportEmail : '',
          minAppVersion: typeof d.minAppVersion === 'string' ? d.minAppVersion : '',
          latestVersion: typeof d.latestVersion === 'string' ? d.latestVersion : '',
          seoTitle: typeof d.seoTitle === 'string' && d.seoTitle.trim() ? d.seoTitle.trim() : null,
          seoDescription:
            typeof d.seoDescription === 'string' && d.seoDescription.trim()
              ? d.seoDescription.trim()
              : null,
          ogImageUrl:
            typeof d.ogImageUrl === 'string' && d.ogImageUrl.trim() ? d.ogImageUrl.trim() : null,
          updatedAt: d.updatedAt ?? null,
        });
      } else {
        onChange(defaultVal);
      }
    },
    () => {
      onChange(defaultVal);
    }
  );
}

export function subscribeEditionSettings(
  onChange: (edition: EditionSettings) => void,
  tenantId: string | null = null
): Unsubscribe {
  const defaultVal: EditionSettings = {
    mode: 'provider',
    ownerUid: null,
    updatedBy: null,
    updatedAt: null,
  };

  const targetRef = tenantId
    ? doc(getPortalDb(), 'tenantSettings', `${tenantId}_edition`)
    : doc(getPortalDb(), 'settings', 'edition');

  return onSnapshot(
    targetRef,
    (snap) => {
      if (snap.exists()) {
        const d = snap.data();
        onChange({
          mode: d.mode === 'single_user' ? 'single_user' : 'provider',
          ownerUid: typeof d.ownerUid === 'string' && d.ownerUid ? d.ownerUid : null,
          updatedBy: typeof d.updatedBy === 'string' && d.updatedBy ? d.updatedBy : null,
          updatedAt: d.updatedAt ?? null,
        });
      } else {
        onChange(defaultVal);
      }
    },
    () => {
      onChange(defaultVal);
    }
  );
}

export function subscribeEditionAudits(
  onChange: (audits: EditionAuditRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'editionAudits'), where('tenantId', '==', tenantId), limit(60))
    : query(collection(getPortalDb(), 'editionAudits'), orderBy('createdAt', 'desc'), limit(60));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<EditionAuditRecord, 'id'>),
        }))
        .filter((a) => (tenantId ? a.tenantId === tenantId : !a.tenantId))
        .sort((a, b) => getTsMs(b.createdAt) - getTsMs(a.createdAt));
      onChange(items);
    },
    () => {
      onChange([]);
    }
  );
}

export function subscribeLicences(
  onChange: (licences: LicenceRecord[]) => void
): Unsubscribe {
  const q = query(collection(getPortalDb(), 'licences'), orderBy('createdAt', 'desc'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      onChange(
        snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<LicenceRecord, 'id'>),
        }))
      );
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'licences');
    }
  );
}

export function subscribeLicenceAudits(
  onChange: (audits: LicenceAuditRecord[]) => void
): Unsubscribe {
  const q = query(collection(getPortalDb(), 'licenceAudits'), orderBy('createdAt', 'desc'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      onChange(
        snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<LicenceAuditRecord, 'id'>),
        }))
      );
    },
    () => {
      onChange([]);
    }
  );
}

export function subscribeGatewayCommands(
  onChange: (commands: GatewayRemoteCommandRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'gatewayCommands'), where('tenantId', '==', tenantId), limit(150))
    : query(collection(getPortalDb(), 'gatewayCommands'), orderBy('createdAt', 'desc'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<GatewayRemoteCommandRecord, 'id'>),
        }))
        .filter((c) => (tenantId ? c.tenantId === tenantId : !c.tenantId))
        .sort((a, b) => getTsMs(b.createdAt) - getTsMs(a.createdAt));
      onChange(items);
    },
    () => {
      onChange([]);
    }
  );
}

export interface CreatedLicenceResult {
  licenceId: string;
  licenceKey: string;
  maskedKey: string;
  boundDomain: string;
  edition: LicenceEdition;
  isLifetime: boolean;
  expiresAtIso: string | null;
  allowedPhones: number;
}

export async function createAdminLicence(payload: {
  buyerName: string;
  buyerContact?: string;
  edition: LicenceEdition;
  boundDomain: string;
  isLifetime: boolean;
  expiryDate?: string;
  allowedPhones: number;
  pricePaidBdt?: number | null;
  note?: string;
}): Promise<CreatedLicenceResult> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/licences', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as Partial<CreatedLicenceResult> & {
    ok?: boolean;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.licenceKey) {
    throw new Error(data.message || 'লাইসেন্স তৈরি করা যায়নি।');
  }
  return data as CreatedLicenceResult;
}

export async function extendAdminLicence(
  licenceId: string,
  payload: { isLifetime: boolean; expiryDate?: string; reason?: string }
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/licences/${encodeURIComponent(licenceId)}/extend`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'মেয়াদ বাড়ানো যায়নি।');
  }
  return { message: data.message || 'মেয়াদ আপডেট হয়েছে।' };
}

export async function revokeAdminLicence(
  licenceId: string,
  reason: string
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/licences/${encodeURIComponent(licenceId)}/revoke`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ reason }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'লাইসেন্স বন্ধ করা যায়নি।');
  }
  return { message: data.message || 'লাইসেন্স বন্ধ করা হয়েছে।' };
}

export async function reactivateAdminLicence(
  licenceId: string,
  reason?: string
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/licences/${encodeURIComponent(licenceId)}/reactivate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ reason }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'লাইসেন্স পুনরায় চালু করা যায়নি।');
  }
  return { message: data.message || 'লাইসেন্স পুনরায় চালু হয়েছে।' };
}

export async function resetAdminLicenceBinding(
  licenceId: string,
  reason: string
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/licences/${encodeURIComponent(licenceId)}/reset-binding`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ reason }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ফোন বাইন্ডিং রিসেট করা যায়নি।');
  }
  return { message: data.message || 'ফোন বাইন্ডিং রিসেট হয়েছে।' };
}

export async function updateAdminLicenceNote(
  licenceId: string,
  note: string
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/licences/${encodeURIComponent(licenceId)}/note`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ note }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'নোট সংরক্ষণ করা যায়নি।');
  }
  return { message: data.message || 'নোট সংরক্ষিত হয়েছে।' };
}

export async function saveAdminBranding(payload: {
  brandName: string;
  accentColor: string;
  logoUrl?: string;
  supportPhone?: string;
  supportEmail?: string;
  minAppVersion?: string;
  latestVersion?: string;
  seoTitle?: string;
  seoDescription?: string;
  ogImageUrl?: string;
}): Promise<{ message: string }> {
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch('/api/admin/branding', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as { ok?: boolean; message?: string };
    if (res.ok && data.ok) {
      return { message: data.message || 'ব্র্যান্ডিং সংরক্ষিত হয়েছে।' };
    }
    if (res.status !== 404 && res.status !== 501) {
      throw new Error(data.message || 'ব্র্যান্ডিং সংরক্ষণ করা যায়নি।');
    }
  } catch (err) {
    if (!(err instanceof ApiUnavailableError) && !(err instanceof Error && err.message.includes('501'))) {
      throw err;
    }
    if (!isTestStaticHostingWithoutApi()) {
      throw err;
    }
  }

  const preset = resolveAccentPreset(payload.accentColor);
  const cleanName = (payload.brandName || '').trim().slice(0, 60) || DEFAULT_BRAND_NAME;
  await setDoc(
    doc(getPortalDb(), 'settings', 'branding'),
    {
      brandName: cleanName,
      accentColor: preset.primary,
      accentHover: preset.hover,
      accentSoft: preset.soft,
      logoUrl: payload.logoUrl ? payload.logoUrl.trim() : null,
      logoSavedAt: payload.logoUrl ? serverTimestamp() : null,
      supportPhone: (payload.supportPhone || '').trim().slice(0, 40),
      supportEmail: (payload.supportEmail || '').trim().slice(0, 120),
      minAppVersion: (payload.minAppVersion || '').trim().slice(0, 32),
      latestVersion: (payload.latestVersion || '').trim().slice(0, 32),
      seoTitle: payload.seoTitle ? payload.seoTitle.trim().slice(0, 160) : null,
      seoDescription: payload.seoDescription ? payload.seoDescription.trim().slice(0, 320) : null,
      ogImageUrl: payload.ogImageUrl ? payload.ogImageUrl.trim().slice(0, 500) : null,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
  return { message: 'ব্র্যান্ডিং সংরক্ষিত হয়েছে।' };
}

export async function resetAdminBranding(): Promise<{ message: string }> {
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch('/api/admin/branding/reset', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    const data = (await res.json()) as { ok?: boolean; message?: string };
    if (res.ok && data.ok) {
      return { message: data.message || 'আসল ব্র্যান্ডে ফিরিয়ে আনা হয়েছে।' };
    }
    if (res.status !== 404 && res.status !== 501) {
      throw new Error(data.message || 'আসল ব্র্যান্ডে ফেরা যায়নি।');
    }
  } catch (err) {
    if (!(err instanceof ApiUnavailableError) && !(err instanceof Error && err.message.includes('501'))) {
      throw err;
    }
    if (!isTestStaticHostingWithoutApi()) {
      throw err;
    }
  }

  await setDoc(doc(getPortalDb(), 'settings', 'branding'), {
    brandName: DEFAULT_BRAND_NAME,
    logoUrl: null,
    logoSavedAt: null,
    accentColor: DEFAULT_ACCENT_PRESET.primary,
    accentHover: DEFAULT_ACCENT_PRESET.hover,
    accentSoft: DEFAULT_ACCENT_PRESET.soft,
    supportPhone: '',
    supportEmail: '',
    minAppVersion: '',
    latestVersion: '',
    seoTitle: null,
    seoDescription: null,
    ogImageUrl: null,
    updatedAt: serverTimestamp(),
  });
  return { message: 'আসল ব্র্যান্ডে ফিরিয়ে আনা হয়েছে।' };
}

export async function setAdminEditionMode(
  mode: EditionMode
): Promise<{ mode: EditionMode; message: string }> {
  const safeMode: EditionMode = mode === 'single_user' ? 'single_user' : 'provider';
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch('/api/admin/edition', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ mode: safeMode }),
    });
    const data = (await res.json()) as { ok?: boolean; mode?: EditionMode; message?: string };
    if (res.ok && data.ok) {
      return {
        mode: data.mode === 'single_user' ? 'single_user' : 'provider',
        message: data.message || 'এডিশন মোড আপডেট হয়েছে।',
      };
    }
    if (res.status !== 404 && res.status !== 501) {
      throw new Error(data.message || 'এডিশন মোড পরিবর্তন করা যায়নি।');
    }
  } catch (err) {
    if (!(err instanceof ApiUnavailableError) && !(err instanceof Error && err.message.includes('501'))) {
      throw err;
    }
    if (!isTestStaticHostingWithoutApi()) {
      throw err;
    }
  }

  const currentUser = getPortalAuth().currentUser;
  await setDoc(
    doc(getPortalDb(), 'settings', 'edition'),
    {
      mode: safeMode,
      ownerUid: currentUser?.uid ?? null,
      updatedBy: currentUser?.email ?? 'admin',
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
  return {
    mode: safeMode,
    message: 'এডিশন মোড আপডেট হয়েছে।',
  };
}

export async function sendGatewayRemoteCommand(
  deviceUid: string,
  payload: { command: RemoteCommandType; testNumber?: string }
): Promise<{ commandId: string; message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/gateway/${encodeURIComponent(deviceUid)}/commands`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { ok?: boolean; commandId?: string; message?: string };
  if (!res.ok || !data.ok || !data.commandId) {
    throw new Error(data.message || 'রিমোট কমান্ড পাঠানো যায়নি।');
  }
  return {
    commandId: data.commandId,
    message: data.message || 'রিমোট কমান্ড কিউ হয়েছে।',
  };
}

export async function resendGatewayRemoteCommand(
  deviceUid: string,
  oldCommandId: string,
  testNumber?: string
): Promise<{ commandId: string; message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(
    `/api/admin/gateway/${encodeURIComponent(deviceUid)}/commands/${encodeURIComponent(oldCommandId)}/resend`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(testNumber ? { testNumber } : {}),
    }
  );
  const data = (await res.json()) as { ok?: boolean; commandId?: string; message?: string };
  if (!res.ok || !data.ok || !data.commandId) {
    throw new Error(data.message || 'কমান্ড পুনরায় পাঠানো যায়নি।');
  }
  return {
    commandId: data.commandId,
    message: data.message || 'নতুন কমান্ড কিউ হয়েছে।',
  };
}

export async function sendOwnerSingleUserSms(payload: {
  to: string;
  message: string;
  websiteName?: string | null;
  priority?: MessagePriority;
}): Promise<{ messageId: string; parts: number; message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/owner/single-user-send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    messageId?: string;
    parts?: number;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.messageId) {
    throw new Error(data.message || 'SMS কিউ করা যায়নি।');
  }
  return {
    messageId: data.messageId,
    parts: Number(data.parts || 1),
    message: data.message || 'SMS কিউ হয়েছে।',
  };
}

// =============================================================================
// Prompt 05: Contacts, Groups, Templates, Campaigns, Alerts, Audits & Public CMS
// =============================================================================

export function subscribeContactGroups(
  uid: string,
  onChange: (groups: ContactGroupRecord[]) => void
): Unsubscribe {
  const q = query(collection(getPortalDb(), 'contactGroups'), where('userId', '==', uid), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<ContactGroupRecord, 'id'>),
      }));
      onChange(list.sort((a, b) => a.name.localeCompare(b.name)));
    },
    () => onChange([])
  );
}

export async function createContactGroup(uid: string, name: string): Promise<string> {
  const trimmed = name.trim().slice(0, 60);
  if (!trimmed) throw new Error('গ্রুপের নাম লিখুন।');
  const id = createRandomDocId('grp');
  await setDoc(doc(getPortalDb(), 'contactGroups', id), {
    userId: uid,
    name: trimmed,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return id;
}

export async function renameContactGroup(groupId: string, name: string): Promise<void> {
  const trimmed = name.trim().slice(0, 60);
  if (!trimmed) throw new Error('গ্রুপের নাম লিখুন।');
  await updateDoc(doc(getPortalDb(), 'contactGroups', groupId), {
    name: trimmed,
    updatedAt: serverTimestamp(),
  });
}

export async function deleteContactGroup(groupId: string): Promise<void> {
  await deleteDoc(doc(getPortalDb(), 'contactGroups', groupId));
}

export function subscribeContacts(
  uid: string,
  onChange: (contacts: ContactRecord[]) => void
): Unsubscribe {
  const q = query(collection(getPortalDb(), 'contacts'), where('userId', '==', uid), limit(1000));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<ContactRecord, 'id'>),
      }));
      onChange(sortByCreatedAtDesc(items));
    },
    () => onChange([])
  );
}

export async function createContact(
  uid: string,
  payload: { name: string; phone: string; groupIds: string[]; optedOut?: boolean }
): Promise<string> {
  const name = payload.name.trim().slice(0, 80);
  if (!name) throw new Error('কনট্যাক্টের নাম লিখুন।');
  const check = validateBdPhone(payload.phone);
  if (!check.valid) throw new Error('সঠিক বাংলাদেশী মোবাইল নম্বর লিখুন।');

  const id = createRandomDocId('cnt');
  await setDoc(doc(getPortalDb(), 'contacts', id), {
    userId: uid,
    name,
    phone: check.normalized,
    groupIds: Array.from(new Set(payload.groupIds)).slice(0, 30),
    optedOut: Boolean(payload.optedOut),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return id;
}

export async function updateContact(
  contactId: string,
  payload: { name: string; phone: string; groupIds: string[]; optedOut: boolean }
): Promise<void> {
  const name = payload.name.trim().slice(0, 80);
  if (!name) throw new Error('কনট্যাক্টের নাম লিখুন।');
  const check = validateBdPhone(payload.phone);
  if (!check.valid) throw new Error('সঠিক বাংলাদেশী মোবাইল নম্বর লিখুন।');

  await updateDoc(doc(getPortalDb(), 'contacts', contactId), {
    name,
    phone: check.normalized,
    groupIds: Array.from(new Set(payload.groupIds)).slice(0, 30),
    optedOut: Boolean(payload.optedOut),
    updatedAt: serverTimestamp(),
  });
}

export async function toggleContactOptOut(contactId: string, optedOut: boolean): Promise<void> {
  await updateDoc(doc(getPortalDb(), 'contacts', contactId), {
    optedOut,
    updatedAt: serverTimestamp(),
  });
}

export async function deleteContact(contactId: string): Promise<void> {
  await deleteDoc(doc(getPortalDb(), 'contacts', contactId));
}

export async function batchImportContacts(
  uid: string,
  rows: Array<{ name: string; phone: string; groupIds: string[] }>
): Promise<number> {
  if (rows.length === 0) return 0;
  let imported = 0;
  const chunkSize = 400;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const slice = rows.slice(i, i + chunkSize);
    const batch = writeBatch(getPortalDb());
    for (const r of slice) {
      const id = createRandomDocId('cnt');
      batch.set(doc(getPortalDb(), 'contacts', id), {
        userId: uid,
        name: r.name.trim().slice(0, 80) || r.phone,
        phone: r.phone,
        groupIds: r.groupIds.slice(0, 30),
        optedOut: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      imported += 1;
    }
    await batch.commit();
  }
  return imported;
}

export function subscribeTemplates(
  uid: string,
  onChange: (templates: SmsTemplateRecord[]) => void
): Unsubscribe {
  const q = query(collection(getPortalDb(), 'templates'), where('userId', '==', uid), limit(150));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<SmsTemplateRecord, 'id'>),
      }));
      onChange(sortByCreatedAtDesc(items));
    },
    () => onChange([])
  );
}

export async function createTemplate(
  uid: string,
  payload: { title: string; body: string }
): Promise<string> {
  const title = payload.title.trim().slice(0, 80);
  const body = payload.body.trim().slice(0, 1000);
  if (!title) throw new Error('টেমপ্লেটের নাম লিখুন।');
  if (!body) throw new Error('টেমপ্লেটের বার্তা লিখুন।');

  const id = createRandomDocId('tpl');
  await setDoc(doc(getPortalDb(), 'templates', id), {
    userId: uid,
    title,
    body,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return id;
}

export async function updateTemplate(
  templateId: string,
  payload: { title: string; body: string }
): Promise<void> {
  const title = payload.title.trim().slice(0, 80);
  const body = payload.body.trim().slice(0, 1000);
  if (!title) throw new Error('টেমপ্লেটের নাম লিখুন।');
  if (!body) throw new Error('টেমপ্লেটের বার্তা লিখুন।');

  await updateDoc(doc(getPortalDb(), 'templates', templateId), {
    title,
    body,
    updatedAt: serverTimestamp(),
  });
}

export async function deleteTemplate(templateId: string): Promise<void> {
  await deleteDoc(doc(getPortalDb(), 'templates', templateId));
}

export function subscribeUserCampaigns(
  uid: string,
  onChange: (campaigns: CampaignRecord[]) => void
): Unsubscribe {
  const q = query(collection(getPortalDb(), 'campaigns'), where('userId', '==', uid), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<CampaignRecord, 'id'>),
      }));
      onChange(sortByCreatedAtDesc(items));
    },
    () => onChange([])
  );
}

export function subscribeAllCampaignsForAdmin(
  onChange: (campaigns: CampaignRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'campaigns'), where('tenantId', '==', tenantId), limit(150))
    : query(collection(getPortalDb(), 'campaigns'), orderBy('createdAt', 'desc'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<CampaignRecord, 'id'>),
        }))
        .filter((c) => (tenantId ? c.tenantId === tenantId : !c.tenantId))
        .sort((a, b) => getTsMs(b.createdAt) - getTsMs(a.createdAt));
      onChange(items);
    },
    () => onChange([])
  );
}

export async function createCampaignApi(payload: {
  name: string;
  templateId?: string | null;
  messageBody: string;
  selectedGroupIds: string[];
  selectedContactIds: string[];
  pastedNumbersText: string;
  mode: 'now' | 'scheduled';
  scheduleDate?: string;
  scheduleTime?: string;
}): Promise<{
  campaignId: string;
  status: string;
  totalRecipients: number;
  totalParts: number;
  message: string;
}> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/campaigns', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    campaignId?: string;
    status?: string;
    totalRecipients?: number;
    totalParts?: number;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.campaignId) {
    throw new Error(data.message || 'ক্যাম্পেইন তৈরি করা যায়নি।');
  }
  return {
    campaignId: data.campaignId,
    status: data.status || 'running',
    totalRecipients: Number(data.totalRecipients || 0),
    totalParts: Number(data.totalParts || 0),
    message: data.message || 'ক্যাম্পেইন তৈরি হয়েছে।',
  };
}

export async function updateScheduledCampaignApi(
  campaignId: string,
  payload: {
    name: string;
    templateId?: string | null;
    messageBody: string;
    selectedGroupIds: string[];
    selectedContactIds: string[];
    pastedNumbersText: string;
    scheduleDate: string;
    scheduleTime: string;
  }
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/campaigns/${encodeURIComponent(campaignId)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ক্যাম্পেইন আপডেট করা যায়নি।');
  }
  return { message: data.message || 'ক্যাম্পেইন আপডেট হয়েছে।' };
}

export async function cancelScheduledCampaignApi(
  campaignId: string
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/campaigns/${encodeURIComponent(campaignId)}/cancel`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ক্যাম্পেইন বাতিল করা যায়নি।');
  }
  return { message: data.message || 'ক্যাম্পেইন বাতিল হয়েছে।' };
}

export function subscribeOwnerAlerts(
  onChange: (alerts: OwnerAlertRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'ownerAlerts'), where('tenantId', '==', tenantId), limit(120))
    : query(collection(getPortalDb(), 'ownerAlerts'), orderBy('updatedAt', 'desc'), limit(150));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<OwnerAlertRecord, 'id'>),
        }))
        .filter((a) => (tenantId ? a.tenantId === tenantId : !a.tenantId))
        .sort((a, b) => (getTsMs(b.updatedAt) || getTsMs(b.createdAt)) - (getTsMs(a.updatedAt) || getTsMs(a.createdAt)));
      onChange(items);
    },
    () => onChange([])
  );
}

export function subscribeOwnerAlertRules(
  onChange: (rules: OwnerAlertRuleSettings) => void,
  tenantId: string | null = null
): Unsubscribe {
  const defaults: OwnerAlertRuleSettings = {
    offlineMinutesThreshold: 15,
    failureSpikePerHourThreshold: 20,
    licenceExpiryWarningDays: 7,
    updatedAt: null,
  };
  const targetRef = tenantId
    ? doc(getPortalDb(), 'tenantSettings', `${tenantId}_ownerAlertRules`)
    : doc(getPortalDb(), 'settings', 'ownerAlertRules');
  return onSnapshot(
    targetRef,
    (snap) => {
      if (!snap.exists()) {
        onChange(defaults);
        return;
      }
      const d = snap.data();
      onChange({
        offlineMinutesThreshold:
          typeof d.offlineMinutesThreshold === 'number' ? d.offlineMinutesThreshold : 15,
        failureSpikePerHourThreshold:
          typeof d.failureSpikePerHourThreshold === 'number'
            ? d.failureSpikePerHourThreshold
            : 20,
        licenceExpiryWarningDays:
          typeof d.licenceExpiryWarningDays === 'number' ? d.licenceExpiryWarningDays : 7,
        updatedAt: d.updatedAt ?? null,
      });
    },
    () => onChange(defaults)
  );
}

export async function evaluateOwnerAlertsApi(): Promise<void> {
  const token = await getAuthBearerToken();
  await tenantFetch('/api/admin/alerts/evaluate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
}

export async function markOwnerAlertReadApi(alertId: string): Promise<void> {
  const token = await getAuthBearerToken();
  await tenantFetch(`/api/admin/alerts/${encodeURIComponent(alertId)}/read`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
}

export async function markAllOwnerAlertsReadApi(): Promise<void> {
  const token = await getAuthBearerToken();
  await tenantFetch('/api/admin/alerts/mark-all-read', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
}

export async function saveOwnerAlertRulesApi(payload: {
  offlineMinutesThreshold: number;
  failureSpikePerHourThreshold: number;
  licenceExpiryWarningDays: number;
}): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/alert-rules', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'অ্যালার্ট নিয়ম সংরক্ষণ করা যায়নি।');
  }
  return { message: data.message || 'অ্যালার্ট নিয়ম সংরক্ষিত হয়েছে।' };
}

export function subscribeAdminAudits(
  onChange: (audits: AdminAuditRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'adminAudits'), where('tenantId', '==', tenantId), limit(200))
    : query(collection(getPortalDb(), 'adminAudits'), orderBy('createdAt', 'desc'), limit(250));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<AdminAuditRecord, 'id'>),
        }))
        .filter((a) => (tenantId ? a.tenantId === tenantId : !a.tenantId))
        .sort((a, b) => getTsMs(b.createdAt) - getTsMs(a.createdAt));
      onChange(items);
    },
    () => onChange([])
  );
}

export async function recordAdminAuditApi(payload: {
  category: AdminAuditCategory;
  action: string;
  detailBn: string;
  reason?: string | null;
  targetId?: string | null;
}): Promise<void> {
  try {
    const token = await getAuthBearerToken();
    await tenantFetch('/api/admin/audit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    // Non-fatal best effort audit call
  }
}

export function subscribePublicSiteContent(
  onChange: (content: PublicSiteContent) => void,
  tenantId: string | null = null
): Unsubscribe {
  const targetRef = tenantId
    ? doc(getPortalDb(), 'tenantSettings', `${tenantId}_publicSite`)
    : doc(getPortalDb(), 'settings', 'publicSite');
  return onSnapshot(
    targetRef,
    (snap) => {
      if (!snap.exists()) {
        onChange({ ...DEFAULT_PUBLIC_SITE_CONTENT, updatedAt: null });
        return;
      }
      const d = snap.data();
      const rawFaqs = Array.isArray(d.faqs) ? d.faqs : [];
      const faqs: PublicFaqItem[] = rawFaqs
        .filter(
          (f: unknown): f is { id?: string; question: string; answer: string } =>
            Boolean(f) &&
            typeof (f as { question?: unknown }).question === 'string' &&
            typeof (f as { answer?: unknown }).answer === 'string'
        )
        .map((f, i) => ({
          id: typeof f.id === 'string' && f.id ? f.id : `faq_${i + 1}`,
          question: f.question,
          answer: f.answer,
        }));

      onChange({
        faqs: faqs.length > 0 ? faqs : DEFAULT_PUBLIC_SITE_CONTENT.faqs,
        termsText:
          typeof d.termsText === 'string' && d.termsText.trim()
            ? d.termsText
            : DEFAULT_PUBLIC_SITE_CONTENT.termsText,
        privacyText:
          typeof d.privacyText === 'string' && d.privacyText.trim()
            ? d.privacyText
            : DEFAULT_PUBLIC_SITE_CONTENT.privacyText,
        refundText:
          typeof d.refundText === 'string' && d.refundText.trim()
            ? d.refundText
            : DEFAULT_PUBLIC_SITE_CONTENT.refundText,
        updatedAt: d.updatedAt ?? null,
      });
    },
    () => onChange({ ...DEFAULT_PUBLIC_SITE_CONTENT, updatedAt: null })
  );
}

export async function savePublicSiteContentApi(payload: {
  faqs: PublicFaqItem[];
  termsText: string;
  privacyText: string;
  refundText: string;
}): Promise<{ message: string }> {
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch('/api/admin/public-site', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as { ok?: boolean; message?: string };
    if (res.ok && data.ok) {
      return { message: data.message || 'পাবলিক কন্টেন্ট সংরক্ষিত হয়েছে।' };
    }
    if (res.status !== 404 && res.status !== 501) {
      throw new Error(data.message || 'পাবলিক কন্টেন্ট সংরক্ষণ করা যায়নি।');
    }
  } catch (err) {
    if (!(err instanceof ApiUnavailableError) && !(err instanceof Error && err.message.includes('501'))) {
      throw err;
    }
    if (!isTestStaticHostingWithoutApi()) {
      throw err;
    }
  }

  await setDoc(
    doc(getPortalDb(), 'settings', 'publicSite'),
    {
      faqs: payload.faqs,
      termsText: payload.termsText,
      privacyText: payload.privacyText,
      refundText: payload.refundText,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
  return { message: 'পাবলিক কন্টেন্ট সংরক্ষিত হয়েছে।' };
}
export interface PortalSessionStatus {
  ok: boolean;
  uid: string;
  email: string;
  isSuperAdmin: boolean;
  isOwner?: boolean;
  isTenantOwner?: boolean;
  tenantId?: string | null;
  tenantSlug?: string | null;
  tenantSetupCompleted?: boolean;
  isStaff?: boolean;
  staffId?: string | null;
  staffName?: string | null;
  staffRole?: StaffRolePreset | null;
  staffPermissions?: StaffPermissionsMap | null;
  isActive: boolean;
  sessionRevoked: boolean;
  sessionIdleExpired?: boolean;
  totpEnabled?: boolean;
  totpRequired?: boolean;
  adminAllowed: boolean;
  adminRejectedReasonBn: string | null;
  adminRejectedReasonEn?: string | null;
  merchantAllowed: boolean;
  singleUserBlockedForMerchant: boolean;
  merchantRejectedReasonBn: string | null;
  merchantRejectedReasonEn?: string | null;
  editionMode: 'provider' | 'single_user';
}

async function resolveTestStaticPortalSessionStatus(
  activePortal: AuthPortalScope
): Promise<PortalSessionStatus> {
  const auth = getPortalAuth(activePortal);
  const user = auth.currentUser;
  if (!user) {
    throw new Error('সেশন পাওয়া যায়নি।');
  }
  const db = getPortalDb(activePortal);

  let userData: Record<string, unknown> | null = null;
  try {
    const userSnap = await getDoc(doc(db, 'users', user.uid));
    if (userSnap.exists()) {
      userData = userSnap.data() as Record<string, unknown>;
    }
  } catch {
    userData = null;
  }

  let editionMode: 'provider' | 'single_user' = 'provider';
  let ownerUid: string | null = null;
  try {
    const editionSnap = await getDoc(doc(db, 'settings', 'edition'));
    if (editionSnap.exists()) {
      const ed = editionSnap.data();
      editionMode = ed.mode === 'single_user' ? 'single_user' : 'provider';
      ownerUid = typeof ed.ownerUid === 'string' ? ed.ownerUid : null;
    }
  } catch {
    editionMode = 'provider';
  }

  let staffData: AdminStaffRecord | null = null;
  if (activePortal === 'admin') {
    try {
      const staffSnap = await getDoc(doc(db, 'adminStaff', user.uid));
      if (staffSnap.exists()) {
        staffData = staffSnap.data() as AdminStaffRecord;
      }
    } catch {
      staffData = null;
    }
  }

  const storedRole = typeof userData?.role === 'string' ? userData.role : null;
  const isActive = userData?.isActive !== false;
  const sessionInvalidBeforeMs =
    typeof userData?.sessionInvalidBeforeMs === 'number'
      ? userData.sessionInvalidBeforeMs
      : null;

  const ownerAdminEval = evaluateServerAdminEligibility({
    email: user.email,
    emailVerified: user.emailVerified,
    storedRole,
    superAdminEmails: SUPER_ADMIN_EMAILS,
    verifiedProjectOwnerEmail: PROJECT_OWNER_GOOGLE_EMAIL,
    sessionInvalidBeforeMs,
    tokenAuthTimeMs: null,
  });

  const isActiveStaffMember =
    !ownerAdminEval.allowed &&
    staffData !== null &&
    staffData.status === 'active' &&
    !staffData.tenantId;

  const isSuperAdmin = ownerAdminEval.allowed;
  const adminAllowed = isSuperAdmin || isActiveStaffMember;

  const merchantEval = evaluateServerMerchantEligibility({
    isActive,
    editionMode,
    ownerUid,
    uid: user.uid,
    isSuperAdmin,
    sessionInvalidBeforeMs,
    tokenAuthTimeMs: null,
  });

  return {
    ok: true,
    uid: user.uid,
    email: (user.email || '').trim().toLowerCase(),
    isSuperAdmin,
    isOwner: isSuperAdmin,
    isTenantOwner: false,
    tenantId: null,
    tenantSlug: null,
    tenantSetupCompleted: false,
    isStaff: isActiveStaffMember,
    staffId: isActiveStaffMember ? user.uid : null,
    staffName: isActiveStaffMember ? staffData?.name ?? user.displayName ?? null : null,
    staffRole: isActiveStaffMember ? staffData?.rolePreset ?? null : null,
    staffPermissions: isActiveStaffMember ? staffData?.permissions ?? null : null,
    isActive,
    sessionRevoked: ownerAdminEval.sessionRevoked || merchantEval.sessionRevoked,
    sessionIdleExpired: false,
    totpEnabled: false,
    totpRequired: false,
    adminAllowed,
    adminRejectedReasonBn: adminAllowed ? null : ownerAdminEval.messageBn,
    adminRejectedReasonEn: adminAllowed ? null : ownerAdminEval.messageEn,
    merchantAllowed: merchantEval.allowed,
    singleUserBlockedForMerchant: merchantEval.singleUserBlocked,
    merchantRejectedReasonBn: merchantEval.messageBn,
    merchantRejectedReasonEn: merchantEval.messageEn,
    editionMode,
  };
}

export async function fetchPortalSessionStatus(
  forceRefresh: boolean = false,
  portal?: AuthPortalScope
): Promise<PortalSessionStatus> {
  const activePortal = portal ?? getActiveAuthPortal();
  const user = getPortalAuth(activePortal).currentUser;
  if (!user) {
    throw new Error('সেশন পাওয়া যায়নি।');
  }
  if (isTestStaticHostingWithoutApi()) {
    return resolveTestStaticPortalSessionStatus(activePortal);
  }
  const token = await user.getIdToken(forceRefresh);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  const sid = getStoredSessionId(activePortal);
  if (sid) headers['x-sendx-session'] = sid;
  let res: Response;
  try {
    res = await tenantFetch('/api/auth/portal-session', {
      method: 'GET',
      headers,
    });
  } catch (err) {
    if (err instanceof ApiUnavailableError && isTestStaticHostingWithoutApi()) {
      return resolveTestStaticPortalSessionStatus(activePortal);
    }
    throw err;
  }
  const data = (await res.json()) as PortalSessionStatus & {
    message?: string;
    messageEn?: string;
    errorCode?: string;
  };
  if (!res.ok || !data.ok) {
    const err = new Error(data.message || 'সেশন যাচাই করা যায়নি।') as Error & {
      status?: number;
      errorCode?: string;
      messageBn?: string;
      messageEn?: string;
    };
    err.status = res.status;
    err.errorCode = data.errorCode;
    err.messageBn = data.message;
    err.messageEn = data.messageEn;
    throw err;
  }
  return data;
}

export async function logoutAllDevicesApi(portal?: AuthPortalScope): Promise<{ message: string }> {
  const activePortal = portal ?? getActiveAuthPortal();
  const token = await getAuthBearerToken(activePortal);
  const res = await tenantFetch('/api/auth/logout-all', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'সব ডিভাইস থেকে লগআউট করা যায়নি।');
  }
  try {
    for (const key of PORTAL_TAB_STORAGE_KEYS[activePortal]) {
      sessionStorage.removeItem(key);
    }
  } catch {
    // ignore storage errors
  }
  await signOut(getPortalAuth(activePortal));
  return { message: data.message || 'সব ডিভাইস থেকে লগআউট সম্পন্ন হয়েছে।' };
}

// =============================================================================
// Prompt 08: Panel Send, Abuse Protection, Notifications & Support Tickets
// =============================================================================

export interface CustomerAbuseStatusPayload {
  ok: boolean;
  unlimited: boolean;
  isTrustedCustomer: boolean;
  sendingSuspended: boolean;
  sendingSuspendedReasonBn: string | null;
  limits: {
    maxCampaignPartsPerDay: number | null;
    maxRecipientsPerCampaign: number | null;
    maxIdenticalCampaignPerHour: number | null;
    maxOtpPartsPerDay: number | null;
  };
  usage: {
    usedCampaignPartsToday: number;
    usedOtpPartsToday: number;
  };
}

export async function sendCustomerPanelSmsApi(payload: {
  to: string;
  text: string;
  priority: MessagePriority;
  websiteId?: string | null;
}): Promise<{
  ok: boolean;
  heldForApproval?: boolean;
  parts?: number;
  balanceAfter?: number;
  message: string;
}> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/customer/sms/send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      to: payload.to,
      text: payload.text,
      priority: payload.priority,
      type: payload.priority === 'high' ? 'otp' : 'campaign',
      websiteId: payload.websiteId ?? null,
    }),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    heldForApproval?: boolean;
    parts?: number;
    balanceAfter?: number;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'SMS কিউ করা সম্ভব হয়নি।');
  }
  return {
    ok: true,
    heldForApproval: Boolean(data.heldForApproval),
    parts: typeof data.parts === 'number' ? data.parts : 1,
    balanceAfter: typeof data.balanceAfter === 'number' ? data.balanceAfter : undefined,
    message: data.message || 'SMS কিউতে "অপেক্ষমাণ" অবস্থায় যোগ হয়েছে।',
  };
}

export async function fetchCustomerAbuseStatusApi(): Promise<CustomerAbuseStatusPayload> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/customer/abuse-status', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as CustomerAbuseStatusPayload & { message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'সীমা তথ্য লোড করা যায়নি।');
  }
  return data;
}

export function subscribeCustomerNotifications(
  userId: string,
  onChange: (items: CustomerNotificationRecord[]) => void
): Unsubscribe {
  const q = query(
    collection(getPortalDb(), 'customerNotifications'),
    where('userId', '==', userId),
    limit(60)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<CustomerNotificationRecord, 'id'>),
        }))
        .sort((a, b) => {
          const am = a.createdAt ? a.createdAt.toMillis() : 0;
          const bm = b.createdAt ? b.createdAt.toMillis() : 0;
          return bm - am;
        });
      onChange(list);
    },
    () => onChange([])
  );
}

export async function markCustomerNotificationReadApi(notifId: string): Promise<void> {
  const token = await getAuthBearerToken();
  await tenantFetch(`/api/customer/notifications/${encodeURIComponent(notifId)}/read`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
}

export async function confirmReducedCampaignApi(campaignId: string): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/customer/campaigns/${encodeURIComponent(campaignId)}/confirm-reduce`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'নিশ্চিত করা যায়নি।');
  }
  return { message: data.message || 'নিশ্চিত হয়েছে।' };
}

export async function declineReducedCampaignApi(campaignId: string): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/customer/campaigns/${encodeURIComponent(campaignId)}/decline-reduce`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'বাতিল করা যায়নি।');
  }
  return { message: data.message || 'ক্যাম্পেইন বাতিল হয়েছে।' };
}

export function subscribeCustomerSupportTickets(
  userId: string,
  onChange: (tickets: SupportTicketRecord[]) => void
): Unsubscribe {
  const q = query(
    collection(getPortalDb(), 'supportTickets'),
    where('userId', '==', userId),
    limit(150)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<SupportTicketRecord, 'id'>) }))
        .sort((a, b) => {
          const am = a.updatedAt ? a.updatedAt.toMillis() : 0;
          const bm = b.updatedAt ? b.updatedAt.toMillis() : 0;
          return bm - am;
        });
      onChange(list);
    },
    () => onChange([])
  );
}

export function subscribeAdminSupportTickets(
  onChange: (tickets: SupportTicketRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'supportTickets'), where('tenantId', '==', tenantId), limit(200))
    : query(collection(getPortalDb(), 'supportTickets'), orderBy('updatedAt', 'desc'), limit(250));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<SupportTicketRecord, 'id'>),
        }))
        .filter((t) => (tenantId ? t.tenantId === tenantId : !t.tenantId))
        .sort((a, b) => (getTsMs(b.updatedAt) || getTsMs(b.createdAt)) - (getTsMs(a.updatedAt) || getTsMs(a.createdAt)));
      onChange(items);
    },
    () => onChange([])
  );
}

export function subscribeTicketMessages(
  ticketId: string,
  onChange: (messages: SupportTicketMessageRecord[]) => void
): Unsubscribe {
  const q = query(
    collection(getPortalDb(), 'supportTickets', ticketId, 'messages'),
    orderBy('createdAt', 'asc'),
    limit(250)
  );
  return onSnapshot(
    q,
    (snap) => {
      onChange(
        snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<SupportTicketMessageRecord, 'id'>),
        }))
      );
    },
    () => onChange([])
  );
}

export function subscribeTicketInternalNotes(
  ticketId: string,
  onChange: (notes: SupportInternalNoteRecord[]) => void
): Unsubscribe {
  const q = query(
    collection(getPortalDb(), 'supportInternalNotes'),
    where('ticketId', '==', ticketId),
    limit(100)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<SupportInternalNoteRecord, 'id'>) }))
        .sort((a, b) => {
          const am = a.createdAt ? a.createdAt.toMillis() : 0;
          const bm = b.createdAt ? b.createdAt.toMillis() : 0;
          return am - bm;
        });
      onChange(list);
    },
    () => onChange([])
  );
}

export async function createSupportTicketApi(payload: {
  category: SupportTicketCategory;
  subject: string;
  message: string;
  relatedTicketId?: string | null;
}): Promise<{ ticketId: string; message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/customer/tickets', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { ok?: boolean; ticketId?: string; message?: string };
  if (!res.ok || !data.ok || !data.ticketId) {
    throw new Error(data.message || 'সাপোর্ট টিকিট খোলা যায়নি।');
  }
  return { ticketId: data.ticketId, message: data.message || 'টিকিট জমা হয়েছে।' };
}

export async function replySupportTicketCustomerApi(
  ticketId: string,
  message: string
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/customer/tickets/${encodeURIComponent(ticketId)}/reply`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ message }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'উত্তর পাঠানো যায়নি।');
  }
  return { message: data.message || 'উত্তর পাঠানো হয়েছে।' };
}

export async function markSupportTicketCustomerReadApi(ticketId: string): Promise<void> {
  const token = await getAuthBearerToken();
  await tenantFetch(`/api/customer/tickets/${encodeURIComponent(ticketId)}/read`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
}

export async function markSupportTicketAdminReadApi(ticketId: string): Promise<void> {
  const token = await getAuthBearerToken();
  await tenantFetch(`/api/admin/tickets/${encodeURIComponent(ticketId)}/read`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
}

export async function replySupportTicketAdminApi(
  ticketId: string,
  message: string,
  nextStatus: SupportTicketStatus = 'replied'
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/tickets/${encodeURIComponent(ticketId)}/reply`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ message, nextStatus }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'উত্তর পাঠানো যায়নি।');
  }
  return { message: data.message || 'উত্তর পাঠানো হয়েছে।' };
}

export async function updateSupportTicketStatusAdminApi(
  ticketId: string,
  status: SupportTicketStatus
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/tickets/${encodeURIComponent(ticketId)}/status`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ status }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'অবস্থা আপডেট করা যায়নি।');
  }
  return { message: data.message || 'অবস্থা আপডেট হয়েছে।' };
}

export async function addTicketInternalNoteAdminApi(
  ticketId: string,
  note: string
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/tickets/${encodeURIComponent(ticketId)}/internal-note`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ note }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'নোট সংরক্ষণ করা যায়নি।');
  }
  return { message: data.message || 'অভ্যন্তরীণ নোট সংরক্ষিত হয়েছে।' };
}

export async function fetchAdminAbuseSettingsApi(): Promise<GlobalAbuseSettings> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/abuse/settings', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as { ok?: boolean; settings?: GlobalAbuseSettings; message?: string };
  if (!res.ok || !data.ok || !data.settings) {
    throw new Error(data.message || 'সুরক্ষা সেটিংস লোড করা যায়নি।');
  }
  return data.settings;
}

export async function saveAdminAbuseSettingsApi(
  payload: Omit<GlobalAbuseSettings, 'updatedAt'>
): Promise<{ settings: GlobalAbuseSettings; message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/abuse/settings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    settings?: GlobalAbuseSettings;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.settings) {
    throw new Error(data.message || 'সেটিংস সংরক্ষণ করা যায়নি।');
  }
  return { settings: data.settings, message: data.message || 'সংরক্ষিত হয়েছে।' };
}

export interface AdminCustomerAbuseUsageResponse {
  usageByUser: Record<string, { campaignPartsToday: number; otpPartsToday: number }>;
  overridesByUser: Record<string, Omit<CustomerAbuseLimitRecord, 'userId' | 'updatedAt'>>;
}

export async function fetchAdminAbuseCustomersUsageApi(): Promise<AdminCustomerAbuseUsageResponse> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/abuse/customers-usage', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as {
    ok?: boolean;
    usageByUser?: Record<string, { campaignPartsToday: number; otpPartsToday: number }>;
    overridesByUser?: Record<string, Omit<CustomerAbuseLimitRecord, 'userId' | 'updatedAt'>>;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'তথ্য লোড করা যায়নি।');
  }
  return {
    usageByUser: data.usageByUser ?? {},
    overridesByUser: data.overridesByUser ?? {},
  };
}

export async function saveAdminCustomerAbuseLimitsApi(
  uid: string,
  payload: {
    maxCampaignPartsPerDay: number;
    maxRecipientsPerCampaign: number;
    maxIdenticalCampaignPerHour: number;
    maxOtpPartsPerDay: number;
    unlimited: boolean;
    isTrustedCustomer: boolean;
    sendingSuspended: boolean;
    sendingSuspendedReasonBn?: string | null;
    reason?: string;
  }
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/abuse/customers/${encodeURIComponent(uid)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'গ্রাহকের সীমা আপডেট করা যায়নি।');
  }
  return { message: data.message || 'আপডেট হয়েছে।' };
}

export interface AdminGlobalOptOutItem {
  id: string;
  maskedPhone: string;
  reason: string | null;
  addedByName: string;
  createdAtMs: number | null;
}

export async function fetchAdminGlobalOptOutsApi(): Promise<AdminGlobalOptOutItem[]> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/abuse/opt-outs', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as { ok?: boolean; items?: AdminGlobalOptOutItem[]; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'Opt-Out তালিকা লোড করা যায়নি।');
  }
  return data.items ?? [];
}

export async function addAdminGlobalOptOutApi(payload: {
  phone: string;
  reason?: string;
}): Promise<{ id: string; maskedPhone: string; message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/abuse/opt-outs', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    id?: string;
    maskedPhone?: string;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.id) {
    throw new Error(data.message || 'নম্বর যোগ করা যায়নি।');
  }
  return {
    id: data.id,
    maskedPhone: data.maskedPhone || payload.phone,
    message: data.message || 'যুক্ত হয়েছে।',
  };
}

export async function removeAdminGlobalOptOutApi(entryId: string): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/abuse/opt-outs/${encodeURIComponent(entryId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'অপসারণ করা যায়নি।');
  }
  return { message: data.message || 'অপসারণ হয়েছে।' };
}

export async function approveCampaignAdminApi(campaignId: string): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/campaigns/${encodeURIComponent(campaignId)}/approve`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ক্যাম্পেইন অনুমোদন করা যায়নি।');
  }
  return { message: data.message || 'অনুমোদিত হয়েছে।' };
}

export async function rejectCampaignAdminApi(
  campaignId: string,
  reason: string
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/campaigns/${encodeURIComponent(campaignId)}/reject`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ reason }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'প্রত্যাখ্যান করা যায়নি।');
  }
  return { message: data.message || 'প্রত্যাখ্যাত হয়েছে।' };
}

export async function proposeReduceCampaignAdminApi(
  campaignId: string,
  reducedCount: number
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/campaigns/${encodeURIComponent(campaignId)}/propose-reduce`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ reducedCount }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'প্রস্তাব পাঠানো যায়নি।');
  }
  return { message: data.message || 'প্রস্তাব পাঠানো হয়েছে।' };
}

// =============================================================================
// Prompt 09: Admin Staff Roles, Complete Audit Trail & Bundle Cost / Profit APIs
// =============================================================================

export interface SerializedAdminStaffItem {
  id: string;
  uid: string | null;
  name: string;
  email: string;
  rolePreset: StaffRolePreset;
  permissions: StaffPermissionsMap;
  status: AdminStaffRecord['status'];
  lastLoginAtMs: number | null;
  invitedAtMs: number | null;
  activatedAtMs: number | null;
  inviteExpiresAtMs: number | null;
  createdAtMs: number | null;
}

export interface SerializedAuditItem {
  id: string;
  category: AdminAuditCategory;
  action: string;
  detailBn: string;
  reason: string | null;
  targetId: string | null;
  targetLabel: string | null;
  beforeValue: string | null;
  afterValue: string | null;
  actorRole: 'owner' | 'staff' | 'system';
  adminUid: string;
  adminName: string;
  adminEmailMasked: string | null;
  createdAtMs: number | null;
}

export async function logAdminPortalAuthAttempt(payload: {
  outcome: 'success' | 'failed' | 'rejected';
  email?: string;
  reasonBn?: string;
}): Promise<void> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const adminUser = getPortalAuth('admin').currentUser;
    if (adminUser) {
      const token = await adminUser.getIdToken();
      headers.Authorization = `Bearer ${token}`;
    }
    await tenantFetch('/api/auth/admin-login-audit', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        success: payload.outcome === 'success',
        email: payload.email,
        reason: payload.reasonBn,
      }),
    });
  } catch {
    // Non-fatal best-effort audit
  }
}

export async function fetchAdminStaffListApi(): Promise<SerializedAdminStaffItem[]> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/staff', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as {
    ok?: boolean;
    items?: SerializedAdminStaffItem[];
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'স্টাফ তালিকা লোড করা যায়নি।');
  }
  return data.items ?? [];
}

export async function inviteAdminStaffApi(payload: {
  name: string;
  email: string;
  rolePreset: StaffRolePreset;
  permissions: StaffPermissionsMap;
}): Promise<{ staffId: string; inviteUrl: string; expiresAtMs: number; message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/staff/invite', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    staffId?: string;
    inviteUrl?: string;
    expiresAtMs?: number;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.inviteUrl || !data.staffId) {
    throw new Error(data.message || 'স্টাফ আমন্ত্রণ তৈরি করা যায়নি।');
  }
  return {
    staffId: data.staffId,
    inviteUrl: data.inviteUrl,
    expiresAtMs: Number(data.expiresAtMs || 0),
    message: data.message || 'আমন্ত্রণ লিংক তৈরি হয়েছে।',
  };
}

export async function updateAdminStaffPermissionsApi(
  staffId: string,
  payload: { rolePreset: StaffRolePreset; permissions: StaffPermissionsMap }
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/staff/${encodeURIComponent(staffId)}/permissions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'অনুমতি আপডেট করা যায়নি।');
  }
  return { message: data.message || 'অনুমতি আপডেট হয়েছে।' };
}

export async function toggleAdminStaffStatusApi(
  staffId: string,
  active: boolean,
  reason?: string
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/staff/${encodeURIComponent(staffId)}/status`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ active, reason }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'স্টাফ অবস্থা পরিবর্তন করা যায়নি।');
  }
  return { message: data.message || 'স্টাফ অবস্থা আপডেট হয়েছে।' };
}

export async function resendAdminStaffInviteApi(
  staffId: string
): Promise<{ inviteUrl: string; expiresAtMs: number; message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/staff/${encodeURIComponent(staffId)}/resend-invite`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as {
    ok?: boolean;
    inviteUrl?: string;
    expiresAtMs?: number;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.inviteUrl) {
    throw new Error(data.message || 'নতুন আমন্ত্রণ লিংক তৈরি করা যায়নি।');
  }
  return {
    inviteUrl: data.inviteUrl,
    expiresAtMs: Number(data.expiresAtMs || 0),
    message: data.message || 'নতুন আমন্ত্রণ লিংক তৈরি হয়েছে।',
  };
}

export async function revokeAdminStaffInviteApi(staffId: string): Promise<{ message: string }> {
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch(`/api/admin/staff/${encodeURIComponent(staffId)}/invite`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    const data = (await res.json()) as { ok?: boolean; message?: string };
    if (res.ok && data.ok) {
      return { message: data.message || 'আমন্ত্রণ বাতিল করা হয়েছে এবং লিংকটি নিষ্ক্রিয় হয়েছে।' };
    }
    if (res.status !== 404 && res.status !== 501) {
      throw new Error(data.message || 'আমন্ত্রণ বাতিল করা যায়নি।');
    }
  } catch (err) {
    if (!(err instanceof ApiUnavailableError) && err instanceof Error && !err.message.includes('501')) {
      throw err;
    }
  }

  // Fallback when Worker does not yet expose DELETE /api/admin/staff/:id/invite
  try {
    await deleteDoc(doc(getPortalDb(), 'adminStaff', staffId));
    return { message: 'আমন্ত্রণ বাতিল করা হয়েছে এবং লিংকটি নিষ্ক্রিয় হয়েছে।' };
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'Firestore অনুমতি নেই — আমন্ত্রণ বাতিল করতে সর্বশেষ firestore.rules ডেপ্লয় প্রয়োজন।'
        : 'আমন্ত্রণ বাতিল করা যায়নি।'
    );
  }
}

export async function forceLogoutAdminStaffApi(staffId: string): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/staff/${encodeURIComponent(staffId)}/logout-all`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'স্টাফ সেশন বাতিল করা যায়নি।');
  }
  return { message: data.message || 'স্টাফের সব সেশন বাতিল হয়েছে।' };
}

export interface StaffInviteLookupResult {
  ok: boolean;
  name?: string;
  email?: string;
  rolePreset?: StaffRolePreset;
  expiresAtMs?: number;
  errorCode?: string;
  message?: string;
}

export async function lookupStaffInviteApi(token: string): Promise<StaffInviteLookupResult> {
  const res = await tenantFetch(`/api/admin/invite/${encodeURIComponent(token)}`);
  const data = (await res.json()) as StaffInviteLookupResult;
  if (!res.ok || !data.ok) {
    return {
      ok: false,
      errorCode: data.errorCode || 'INVITE_INVALID',
      message: data.message || 'এই আমন্ত্রণ লিংকটি সঠিক নয় বা মেয়াদ শেষ হয়েছে।',
    };
  }
  return data;
}

export async function acceptStaffInviteApi(token: string): Promise<{ message: string }> {
  const bearer = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/invite/accept', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearer}`,
    },
    body: JSON.stringify({ token }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'আমন্ত্রণ গ্রহণ করা যায়নি।');
  }
  return { message: data.message || 'আপনার স্টাফ অ্যাকাউন্ট সক্রিয় হয়েছে।' };
}

export async function adminAdjustCustomerBalanceApi(params: {
  targetUserId: string;
  type: 'credit' | 'debit';
  amount: number;
  reason: string;
  assignPlan?: { id: string; name: string } | null;
}): Promise<{ balanceAfter: number; message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/customers/${encodeURIComponent(params.targetUserId)}/balance`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      type: params.type,
      amount: params.amount,
      reason: params.reason,
      assignPlan: params.assignPlan ?? null,
    }),
  });
  const data = (await res.json()) as { ok?: boolean; balanceAfter?: number; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ব্যালেন্স আপডেট করা যায়নি।');
  }
  return {
    balanceAfter: Number(data.balanceAfter || 0),
    message: data.message || 'ব্যালেন্স আপডেট হয়েছে।',
  };
}

export async function adminToggleCustomerStatusApi(
  targetUserId: string,
  nextActive: boolean,
  reason: string
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/customers/${encodeURIComponent(targetUserId)}/status`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ isActive: nextActive, reason }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'গ্রাহকের অবস্থা পরিবর্তন করা যায়নি।');
  }
  return { message: data.message || 'গ্রাহকের অবস্থা আপডেট হয়েছে।' };
}

export async function adminSavePlanApi(
  planId: string,
  payload: {
    name: string;
    smsCount: number;
    priceBdt: number;
    isPopular: boolean;
    isActive?: boolean;
    sortOrder?: number;
  }
): Promise<{ message: string }> {
  const cleanName = payload.name.trim().slice(0, 60);
  const smsCount = Math.floor(payload.smsCount);
  const priceBdt = Math.floor(payload.priceBdt);
  if (!cleanName || !Number.isInteger(smsCount) || smsCount <= 0 || !Number.isInteger(priceBdt) || priceBdt <= 0) {
    throw new Error('প্ল্যানের নাম, SMS সংখ্যা ও মূল্য সঠিকভাবে লিখুন।');
  }

  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch(`/api/admin/plans/${encodeURIComponent(planId)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ ...payload, name: cleanName, smsCount, priceBdt }),
    });
    const data = (await res.json()) as { ok?: boolean; message?: string };
    if (res.ok && data.ok) {
      return { message: data.message || 'প্ল্যান আপডেট হয়েছে।' };
    }
    if (res.status !== 501 && res.status !== 404) {
      throw new Error(data.message || 'প্ল্যান সংরক্ষণ করা যায়নি।');
    }
  } catch (err) {
    if (!(err instanceof ApiUnavailableError) && err instanceof Error && !err.message.includes('501')) {
      throw err;
    }
  }

  // Fallback to direct Firestore SDK write when Worker route is unavailable
  const updateBody: Record<string, unknown> = {
    name: cleanName,
    smsCount,
    priceBdt,
    isPopular: Boolean(payload.isPopular),
    updatedAt: serverTimestamp(),
  };
  if (typeof payload.sortOrder === 'number' && Number.isInteger(payload.sortOrder)) {
    updateBody.sortOrder = payload.sortOrder;
  }
  if (typeof payload.isActive === 'boolean') {
    updateBody.isActive = payload.isActive;
  }
  try {
    await updateDoc(doc(getPortalDb(), 'plans', planId), updateBody);
    return { message: `"${cleanName}" প্ল্যান সংরক্ষিত হয়েছে।` };
  } catch (err) {
    // If existing deployed rules reject isActive field on update, retry core fields
    if (typeof payload.isActive === 'boolean') {
      delete updateBody.isActive;
      try {
        await updateDoc(doc(getPortalDb(), 'plans', planId), updateBody);
        return { message: `"${cleanName}" প্ল্যান সংরক্ষিত হয়েছে।` };
      } catch {
        // fall through to throw clean error
      }
    }
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'Firestore অনুমতি নেই — প্ল্যান আপডেটের জন্য firestore.rules আপডেট বা অ্যাডমিন লগইন যাচাই করুন।'
        : 'প্ল্যান সংরক্ষণ করা যায়নি।'
    );
  }
}

export async function adminCreatePlanApi(payload: {
  name: string;
  smsCount: number;
  priceBdt: number;
  isPopular: boolean;
  sortOrder: number;
}): Promise<{ id: string; message: string }> {
  const cleanName = payload.name.trim().slice(0, 60);
  const smsCount = Math.floor(payload.smsCount);
  const priceBdt = Math.floor(payload.priceBdt);
  const sortOrder = Math.max(1, Math.min(100, Math.floor(payload.sortOrder || 1)));

  if (!cleanName || !Number.isInteger(smsCount) || smsCount <= 0 || !Number.isInteger(priceBdt) || priceBdt <= 0) {
    throw new Error('প্ল্যানের নাম, SMS সংখ্যা ও মূল্য সঠিকভাবে লিখুন।');
  }

  const planId = createRandomDocId('plan');
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch('/api/admin/plans', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        id: planId,
        name: cleanName,
        smsCount,
        priceBdt,
        isPopular: Boolean(payload.isPopular),
        isActive: true,
        sortOrder,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; id?: string; message?: string };
    if (res.ok && data.ok) {
      return { id: data.id || planId, message: data.message || `"${cleanName}" নতুন প্ল্যান তৈরি হয়েছে।` };
    }
    if (res.status !== 501 && res.status !== 404) {
      throw new Error(data.message || 'নতুন প্ল্যান তৈরি করা যায়নি।');
    }
  } catch (err) {
    if (!(err instanceof ApiUnavailableError) && err instanceof Error && !err.message.includes('501')) {
      throw err;
    }
  }

  // Fallback: direct Firestore create (matches firestore.rules isValidPlan)
  try {
    await setDoc(doc(getPortalDb(), 'plans', planId), {
      id: planId,
      name: cleanName,
      smsCount,
      priceBdt,
      isPopular: Boolean(payload.isPopular),
      isActive: true,
      sortOrder,
      updatedAt: serverTimestamp(),
    });
    return { id: planId, message: `"${cleanName}" নতুন প্ল্যান তৈরি হয়েছে।` };
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'Firestore অনুমতি নেই — নতুন প্ল্যান তৈরির জন্য অ্যাডমিন অ্যাকাউন্ট যাচাই করুন।'
        : 'নতুন প্ল্যান তৈরি করা যায়নি।'
    );
  }
}

export async function adminTogglePlanActiveApi(
  plan: PlanRecord,
  nextActive: boolean
): Promise<{ message: string }> {
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch(`/api/admin/plans/${encodeURIComponent(plan.id)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        name: plan.name,
        smsCount: plan.smsCount,
        priceBdt: plan.priceBdt,
        isPopular: plan.isPopular,
        isActive: nextActive,
        sortOrder: plan.sortOrder,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; message?: string };
    if (res.ok && data.ok) {
      return {
        message:
          data.message ||
          (nextActive ? `"${plan.name}" প্ল্যান সক্রিয় করা হয়েছে।` : `"${plan.name}" প্ল্যান নিষ্ক্রিয় করা হয়েছে।`),
      };
    }
    if (res.status !== 501 && res.status !== 404) {
      throw new Error(data.message || 'প্ল্যানের অবস্থা পরিবর্তন করা যায়নি।');
    }
  } catch (err) {
    if (!(err instanceof ApiUnavailableError) && err instanceof Error && !err.message.includes('501')) {
      throw err;
    }
  }

  try {
    await updateDoc(doc(getPortalDb(), 'plans', plan.id), {
      isActive: nextActive,
      updatedAt: serverTimestamp(),
    });
    return {
      message: nextActive
        ? `"${plan.name}" প্ল্যান সক্রিয় করা হয়েছে।`
        : `"${plan.name}" প্ল্যান নিষ্ক্রিয় করা হয়েছে।`,
    };
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'Firestore রুল আপডেট প্রয়োজন: প্ল্যান সক্রিয়/নিষ্ক্রিয় করতে সর্বশেষ firestore.rules ডেপ্লয় করুন।'
        : 'প্ল্যানের অবস্থা পরিবর্তন করা যায়নি।'
    );
  }
}

export async function adminDeletePlanApi(plan: PlanRecord): Promise<{ message: string }> {
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch(`/api/admin/plans/${encodeURIComponent(plan.id)}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    const data = (await res.json()) as { ok?: boolean; message?: string };
    if (res.ok && data.ok) {
      return { message: data.message || `"${plan.name}" প্ল্যান মুছে ফেলা হয়েছে।` };
    }
    if (res.status !== 501 && res.status !== 404) {
      throw new Error(data.message || 'প্ল্যান মুছে ফেলা যায়নি।');
    }
  } catch (err) {
    if (!(err instanceof ApiUnavailableError) && err instanceof Error && !err.message.includes('501')) {
      throw err;
    }
  }

  try {
    await deleteDoc(doc(getPortalDb(), 'plans', plan.id));
    return { message: `"${plan.name}" প্ল্যান মুছে ফেলা হয়েছে।` };
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'Firestore রুল আপডেট প্রয়োজন: প্ল্যান মুছতে সর্বশেষ firestore.rules ডেপ্লয় করুন।'
        : 'প্ল্যান মুছে ফেলা যায়নি।'
    );
  }
}

// =============================================================================
// Coupons CRUD + Real-Time Subscription
// =============================================================================

export function subscribeCoupons(
  onChange: (coupons: CouponRecord[]) => void,
  onError?: (err: unknown) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'coupons'), where('tenantId', '==', tenantId), limit(200))
    : query(collection(getPortalDb(), 'coupons'), orderBy('createdAt', 'desc'), limit(200));

  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ ...(d.data() as CouponRecord), id: d.id }))
        .filter((c) => (tenantId ? c.tenantId === tenantId : !c.tenantId));
      onChange(items);
    },
    (err) => {
      if (onError) onError(err);
      else onChange([]);
    }
  );
}

export async function adminCreateCouponApi(payload: {
  code: string;
  discountType: CouponDiscountType;
  discountValue: number;
  maxUses: number | null;
  expiresAt: string | null;
  isActive: boolean;
  note?: string | null;
}): Promise<{ id: string; message: string }> {
  const check = validateCouponInput({
    code: payload.code,
    discountType: payload.discountType,
    discountValue: payload.discountValue,
    maxUses: payload.maxUses,
    expiresAt: payload.expiresAt,
  });
  if (!check.ok) {
    throw new Error(check.errorBn);
  }
  const normalizedCode = check.normalizedCode;
  const cleanNote = payload.note ? payload.note.trim().slice(0, 120) : null;

  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch('/api/admin/coupons', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        code: normalizedCode,
        discountType: payload.discountType,
        discountValue: Number(payload.discountValue),
        maxUses: payload.maxUses,
        expiresAt: payload.expiresAt || null,
        isActive: Boolean(payload.isActive),
        note: cleanNote,
      }),
    });
    const data = (await res.json()) as { ok?: boolean; id?: string; message?: string };
    if (res.ok && data.ok) {
      return { id: data.id || normalizedCode, message: data.message || `"${normalizedCode}" কুপন তৈরি হয়েছে।` };
    }
    if (res.status !== 501 && res.status !== 404) {
      throw new Error(data.message || 'কুপন তৈরি করা যায়নি।');
    }
  } catch (err) {
    if (!(err instanceof ApiUnavailableError) && err instanceof Error && !err.message.includes('501')) {
      throw err;
    }
  }

  // Fallback to direct Firestore SDK create
  const couponId = `cpn_${normalizedCode.toLowerCase()}`;
  const existing = await getDoc(doc(getPortalDb(), 'coupons', couponId)).catch(() => null);
  if (existing && existing.exists()) {
    throw new Error(`"${normalizedCode}" কোডটি আগেই তৈরি করা আছে। অন্য কোড দিন।`);
  }

  try {
    await setDoc(doc(getPortalDb(), 'coupons', couponId), {
      id: couponId,
      code: normalizedCode,
      discountType: payload.discountType,
      discountValue: Number(payload.discountValue),
      maxUses: payload.maxUses,
      usedCount: 0,
      expiresAt: payload.expiresAt || null,
      isActive: Boolean(payload.isActive),
      note: cleanNote,
      createdBy: getPortalAuth('admin').currentUser?.uid || null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { id: couponId, message: `"${normalizedCode}" কুপন তৈরি হয়েছে।` };
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'Firestore রুল আপডেট প্রয়োজন: কুপন সংরক্ষণের জন্য সর্বশেষ firestore.rules ডেপ্লয় করুন।'
        : 'কুপন তৈরি করা যায়নি।'
    );
  }
}

export async function adminToggleCouponApi(
  coupon: CouponRecord,
  nextActive: boolean
): Promise<{ message: string }> {
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch(`/api/admin/coupons/${encodeURIComponent(coupon.id)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ isActive: nextActive }),
    });
    const data = (await res.json()) as { ok?: boolean; message?: string };
    if (res.ok && data.ok) {
      return {
        message:
          data.message ||
          (nextActive ? `"${coupon.code}" কুপন সক্রিয় হয়েছে।` : `"${coupon.code}" কুপন নিষ্ক্রিয় হয়েছে।`),
      };
    }
    if (res.status !== 501 && res.status !== 404) {
      throw new Error(data.message || 'কুপনের অবস্থা পরিবর্তন করা যায়নি।');
    }
  } catch (err) {
    if (!(err instanceof ApiUnavailableError) && err instanceof Error && !err.message.includes('501')) {
      throw err;
    }
  }

  try {
    await updateDoc(doc(getPortalDb(), 'coupons', coupon.id), {
      isActive: nextActive,
      updatedAt: serverTimestamp(),
    });
    return {
      message: nextActive ? `"${coupon.code}" কুপন সক্রিয় হয়েছে।` : `"${coupon.code}" কুপন নিষ্ক্রিয় হয়েছে।`,
    };
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'Firestore রুল আপডেট প্রয়োজন: কুপন আপডেটের জন্য সর্বশেষ firestore.rules ডেপ্লয় করুন।'
        : 'কুপনের অবস্থা পরিবর্তন করা যায়নি।'
    );
  }
}

export async function adminDeleteCouponApi(coupon: CouponRecord): Promise<{ message: string }> {
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch(`/api/admin/coupons/${encodeURIComponent(coupon.id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = (await res.json()) as { ok?: boolean; message?: string };
    if (res.ok && data.ok) {
      return { message: data.message || `"${coupon.code}" কুপন মুছে ফেলা হয়েছে।` };
    }
    if (res.status !== 501 && res.status !== 404) {
      throw new Error(data.message || 'কুপন মুছে ফেলা যায়নি।');
    }
  } catch (err) {
    if (!(err instanceof ApiUnavailableError) && err instanceof Error && !err.message.includes('501')) {
      throw err;
    }
  }

  try {
    await deleteDoc(doc(getPortalDb(), 'coupons', coupon.id));
    return { message: `"${coupon.code}" কুপন মুছে ফেলা হয়েছে।` };
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'Firestore রুল আপডেট প্রয়োজন: কুপন মুছতে সর্বশেষ firestore.rules ডেপ্লয় করুন।'
        : 'কুপন মুছে ফেলা যায়নি।'
    );
  }
}

export async function checkPaymentConfiguredFromFirestore(): Promise<boolean | null> {
  try {
    const snap = await getDoc(doc(getPortalDb(), 'settings', 'paymentConfig'));
    if (!snap.exists()) return false;
    const d = snap.data() as Record<string, unknown>;
    const hasBaseUrl = typeof d.baseUrl === 'string' && d.baseUrl.trim().length > 0;
    const hasStoreId = Boolean(d.storeIdEnc || d.storeIdMasked);
    const hasStoreKey = Boolean(d.storeKeyEnc || d.storeKeyMasked);
    const hasWebhookSecret = Boolean(d.webhookSecretEnc || d.webhookSecretMasked);
    return hasBaseUrl && hasStoreId && hasStoreKey && hasWebhookSecret && d.lastTestOk === true;
  } catch {
    return null;
  }
}

export async function fetchAdminMessagesOnce(
  tenantId: string | null = null
): Promise<SmsMessageRecord[]> {
  const q = tenantId
    ? query(collection(getPortalDb(), 'messages'), where('tenantId', '==', tenantId), limit(300))
    : query(collection(getPortalDb(), 'messages'), orderBy('createdAt', 'desc'), limit(300));
  const snap = await getDocs(q);
  const items = snap.docs
    .map((d) => ({ ...(d.data() as SmsMessageRecord), id: d.id }))
    .filter((m) => (tenantId ? m.tenantId === tenantId : !m.tenantId));
  items.sort((a, b) => {
    const am = a.createdAt && typeof a.createdAt.toMillis === 'function' ? a.createdAt.toMillis() : 0;
    const bm = b.createdAt && typeof b.createdAt.toMillis === 'function' ? b.createdAt.toMillis() : 0;
    return bm - am;
  });
  return items;
}

export async function adminAddSimStockApi(payload: {
  simNumber: string;
  operator: BdOperator;
  totalSmsBought: number;
  expiryDate: string;
  pricePaidBdt?: number | null;
  boughtDate?: string | null;
  boughtFromNote?: string | null;
}): Promise<{ id: string; message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/simstock', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { ok?: boolean; id?: string; message?: string };
  if (!res.ok || !data.ok || !data.id) {
    throw new Error(data.message || 'SIM স্টক যোগ করা যায়নি।');
  }
  return { id: data.id, message: data.message || 'SIM বান্ডেল সংরক্ষিত হয়েছে।' };
}

export async function adminUpdateSimStockApi(
  entryId: string,
  payload: {
    totalSmsBought: number;
    sentSmsCount: number;
    expiryDate: string;
    pricePaidBdt?: number | null;
    boughtDate?: string | null;
    boughtFromNote?: string | null;
  }
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/simstock/${encodeURIComponent(entryId)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'SIM স্টক আপডেট করা যায়নি।');
  }
  return { message: data.message || 'SIM বান্ডেল আপডেট হয়েছে।' };
}

export async function adminDeleteSimStockApi(entryId: string): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/simstock/${encodeURIComponent(entryId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'SIM স্টক মুছে ফেলা যায়নি।');
  }
  return { message: data.message || 'SIM বান্ডেল মুছে ফেলা হয়েছে।' };
}

export function subscribePendingPhoneBundles(
  onChange: (items: PendingPhoneBundleRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'pendingPhoneBundles'), where('tenantId', '==', tenantId), limit(80))
    : query(collection(getPortalDb(), 'pendingPhoneBundles'), where('status', '==', 'pending'), limit(80));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<PendingPhoneBundleRecord, 'id'>),
        }))
        .filter((b) => b.status === 'pending' && (tenantId ? b.tenantId === tenantId : !b.tenantId))
        .sort((a, b) => getTsMs(b.reportedAt) - getTsMs(a.reportedAt));
      onChange(items);
    },
    () => onChange([])
  );
}

export async function adminConfirmPendingPhoneBundleApi(
  bundleId: string,
  payload: {
    totalSmsBought: number;
    expiryDate: string;
    pricePaidBdt?: number | null;
    boughtDate?: string | null;
    boughtFromNote?: string | null;
  }
): Promise<{ simStockId: string; message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(
    `/api/admin/simstock/pending-phone/${encodeURIComponent(bundleId)}/confirm`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    }
  );
  const data = (await res.json()) as { ok?: boolean; simStockId?: string; message?: string };
  if (!res.ok || !data.ok || !data.simStockId) {
    throw new Error(data.message || 'বান্ডেল নিশ্চিত করা যায়নি।');
  }
  return { simStockId: data.simStockId, message: data.message || 'বান্ডেল নিশ্চিত হয়েছে।' };
}

export async function adminDismissPendingPhoneBundleApi(
  bundleId: string
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(
    `/api/admin/simstock/pending-phone/${encodeURIComponent(bundleId)}/dismiss`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    }
  );
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'রিপোর্ট বাতিল করা যায়নি।');
  }
  return { message: data.message || 'রিপোর্ট বাতিল হয়েছে।' };
}

export async function adminSaveSimAlertsApi(
  settings: SimAlertSettings
): Promise<{ message: string }> {
  const thHigh = Math.max(0, Math.min(1000000, Math.floor(Number(settings.thresholdHigh))));
  const thMed = Math.max(0, Math.min(1000000, Math.floor(Number(settings.thresholdMedium))));
  const thLow = Math.max(0, Math.min(1000000, Math.floor(Number(settings.thresholdLow))));
  if (!Number.isFinite(thHigh) || !Number.isFinite(thMed) || !Number.isFinite(thLow)) {
    throw new Error('সঠিক সতর্কতা সীমা (সংখ্যা) লিখুন।');
  }

  const normalized: SimAlertSettings = {
    thresholdHigh: thHigh,
    thresholdMedium: thMed,
    thresholdLow: thLow,
    hardStopOnEmptyStock: Boolean(settings.hardStopOnEmptyStock),
  };

  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch('/api/admin/sim-alerts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(normalized),
    });
    const data = (await res.json()) as { ok?: boolean; message?: string };
    if (res.ok && data.ok) {
      return { message: data.message || 'সতর্কতা সীমা ও হার্ড-স্টপ সংরক্ষিত হয়েছে।' };
    }
    if (res.status !== 501 && res.status !== 404) {
      throw new Error(data.message || 'সতর্কতা সীমা সংরক্ষণ করা যায়নি।');
    }
  } catch (err) {
    if (!(err instanceof ApiUnavailableError) && err instanceof Error && !err.message.includes('501')) {
      throw err;
    }
  }

  // Fallback directly to Firestore settings/simAlerts (allowed by firestore.rules for isAdmin)
  try {
    await setDoc(doc(getPortalDb(), 'settings', 'simAlerts'), {
      thresholdHigh: normalized.thresholdHigh,
      thresholdMedium: normalized.thresholdMedium,
      thresholdLow: normalized.thresholdLow,
      hardStopOnEmptyStock: normalized.hardStopOnEmptyStock,
      updatedAt: serverTimestamp(),
    });
    return { message: 'সতর্কতা সীমা ও হার্ড-স্টপ সংরক্ষিত হয়েছে।' };
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'অনুমতি নেই — শুধুমাত্র সুপার অ্যাডমিন এই সেটিংস সংরক্ষণ করতে পারবেন।'
        : 'সতর্কতা সীমা সংরক্ষণ করা যায়নি।'
    );
  }
}

export async function adminSetGatewayPausedApi(
  deviceUid: string,
  paused: boolean
): Promise<{ message: string; paused?: boolean; status?: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/gateway/${encodeURIComponent(deviceUid)}/pause`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ paused }),
  });
  let data: { ok?: boolean; message?: string; paused?: boolean; status?: string } = {};
  try {
    data = (await res.json()) as typeof data;
  } catch {
    data = {};
  }
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ফোনের অবস্থা পরিবর্তন করা যায়নি।');
  }
  return {
    message: data.message || (paused ? 'ফোন সাময়িকভাবে বন্ধ করা হয়েছে।' : 'ফোন আবার চালু করা হয়েছে'),
    paused: data.paused,
    status: data.status,
  };
}

export async function adminDisconnectGatewayApi(
  deviceUid: string
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/gateway/${encodeURIComponent(deviceUid)}/disconnect`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({}),
  });
  let data: { ok?: boolean; message?: string } = {};
  try {
    data = (await res.json()) as typeof data;
  } catch {
    data = {};
  }
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ফোন সংযোগ বিচ্ছিন্ন করা যায়নি।');
  }
  return { message: data.message || 'ফোন স্থায়ীভাবে বিচ্ছিন্ন করা হয়েছে।' };
}

export async function adminBlockGatewayApi(
  deviceUid: string,
  blocked: boolean
): Promise<{ message: string; blocked?: boolean }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/gateway/${encodeURIComponent(deviceUid)}/block`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ blocked }),
  });
  let data: { ok?: boolean; message?: string; blocked?: boolean } = {};
  try {
    data = (await res.json()) as typeof data;
  } catch {
    data = {};
  }
  if (!res.ok || !data.ok) {
    throw new Error(data.message || (blocked ? 'ফোন ব্লক করা যায়নি।' : 'ফোন আনব্লক করা যায়নি।'));
  }
  return {
    message:
      data.message ||
      (blocked ? 'ফোন ব্লক করা হয়েছে।' : 'ফোন আনব্লক করা হয়েছে।'),
    blocked: data.blocked,
  };
}

export async function adminDismissGatewayAlertApi(alertId: string): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/gateway/alerts/${encodeURIComponent(alertId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'সতর্কতা মুছে ফেলা যায়নি।');
  }
  return { message: data.message || 'সতর্কতা মুছে ফেলা হয়েছে।' };
}

export async function adminCleanupGatewayDevicesApi(
  tenantId: string | null = null,
  options?: { includeUnscopedOwnerDevices?: boolean }
): Promise<{ deletedCount: number; keptCount: number; message: string }> {
  // 1. Try server-authoritative cleanup endpoint first
  try {
    const token = await getAuthBearerToken();
    const res = await tenantFetch('/api/admin/gateway/cleanup', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    let data: { ok?: boolean; deletedCount?: number; keptCount?: number; message?: string } = {};
    try {
      data = (await res.json()) as typeof data;
    } catch {
      data = {};
    }
    if (res.ok && data.ok) {
      return {
        deletedCount: Number(data.deletedCount ?? 0),
        keptCount: Number(data.keptCount ?? 0),
        message:
          data.message ||
          `${Number(data.deletedCount ?? 0)}টি পুরনো ও ডুপ্লিকেট ফোনের রেকর্ড পরিষ্কার করা হয়েছে।`,
      };
    }
    if (res.status !== 404 && res.status !== 501) {
      throw new Error(data.message || 'পুরনো ফোনের ডেটা পরিষ্কার করা যায়নি।');
    }
  } catch (err) {
    if (
      !(err instanceof ApiUnavailableError) &&
      err instanceof Error &&
      !err.message.includes('404') &&
      !err.message.includes('501')
    ) {
      throw err;
    }
  }

  // 2. Direct Firestore fallback (uses the exact same safe planGatewayDeviceCleanup logic)
  const includeUnscoped = Boolean(options?.includeUnscopedOwnerDevices);
  const scopeTid = normalizeDeviceTenantId(tenantId);
  const db = getPortalDb();
  const q =
    scopeTid && !includeUnscoped
      ? query(collection(db, 'gatewayDevices'), where('tenantId', '==', scopeTid), limit(200))
      : query(collection(db, 'gatewayDevices'), limit(250));
  const snap = await getDocs(q);
  const rawItems = snap.docs
    .map((d) => {
      const data = d.data() as Omit<GatewayDeviceRecord, 'id'>;
      return {
        ...data,
        id: d.id,
        uid: data.uid || d.id,
      };
    })
    .filter((d) => matchesGatewayDeviceScope(d.tenantId, scopeTid, includeUnscoped));

  const plan = planGatewayDeviceCleanup(rawItems, Date.now());
  if (plan.removableCount === 0) {
    return {
      deletedCount: 0,
      keptCount: plan.keepUids.length,
      message: 'পরিষ্কার করার মতো কোনো পুরনো বা ডুপ্লিকেট ফোনের রেকর্ড নেই।',
    };
  }

  let deletedCount = 0;
  try {
    for (const removeUid of plan.removeUids) {
      await deleteDoc(doc(db, 'gatewayDevices', removeUid));
      deletedCount += 1;
    }
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message.includes('Missing or insufficient permissions')
        ? 'অনুমতি নেই — শুধুমাত্র সুপার অ্যাডমিন পুরনো ফোনের ডেটা পরিষ্কার করতে পারবেন।'
        : 'পুরনো ফোনের ডেটা পরিষ্কার করা যায়নি।'
    );
  }

  return {
    deletedCount,
    keptCount: plan.keepUids.length,
    message: `${deletedCount}টি পুরনো ও ডুপ্লিকেট ফোনের রেকর্ড পরিষ্কার করা হয়েছে।`,
  };
}

export async function fetchAdminAuditsApi(): Promise<{
  audits: SerializedAuditItem[];
}> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/audits', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as {
    ok?: boolean;
    items?: Array<
      Omit<SerializedAuditItem, 'adminEmailMasked'> & {
        actorEmailMasked?: string | null;
        adminEmail?: string | null;
        adminEmailMasked?: string | null;
      }
    >;
    message?: string;
  };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'অডিট লগ লোড করা যায়নি।');
  }
  return {
    audits: (data.items ?? []).map((item) => ({
      id: item.id,
      category: item.category,
      action: item.action,
      detailBn: item.detailBn,
      reason: item.reason ?? null,
      targetId: item.targetId ?? null,
      targetLabel: item.targetLabel ?? null,
      beforeValue: item.beforeValue ?? null,
      afterValue: item.afterValue ?? null,
      actorRole: item.actorRole === 'staff' ? 'staff' : 'owner',
      adminUid: item.adminUid,
      adminName: item.adminName,
      adminEmailMasked: item.actorEmailMasked ?? item.adminEmailMasked ?? item.adminEmail ?? null,
      createdAtMs: typeof item.createdAtMs === 'number' ? item.createdAtMs : null,
    })),
  };
}

export async function logAdminExportAuditApi(payload: {
  exportType: string;
  recordCount?: number;
  filterSummary?: string;
  detailBn?: string;
}): Promise<void> {
  const token = await getAuthBearerToken();
  const detailBn =
    payload.detailBn ||
    `ডেটা এক্সপোর্ট (${payload.exportType})${
      typeof payload.recordCount === 'number' ? ` · ${payload.recordCount} সারি` : ''
    }${payload.filterSummary ? ` · ${payload.filterSummary}` : ''}`;
  const res = await tenantFetch('/api/admin/audits/export-log', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      exportType: payload.exportType,
      detailBn,
    }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'এক্সপোর্ট অনুমতি নেই।');
  }
}

// =============================================================================
// Announcement Banners (Admin Manager + Merchant Panel Live Display)
// =============================================================================

export function subscribeAnnouncements(
  onChange: (items: AnnouncementRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(getPortalDb(), 'announcements'), where('tenantId', '==', tenantId), limit(50))
    : query(collection(getPortalDb(), 'announcements'), limit(50));

  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => {
          const data = d.data() as Omit<AnnouncementRecord, 'id'>;
          return {
            ...data,
            id: d.id,
            createdAt: data.createdAt ?? null,
          };
        })
        .filter((item) => (tenantId ? item.tenantId === tenantId : !item.tenantId));
      onChange(sortByCreatedAtDesc(items));
    },
    () => {
      onChange([]);
    }
  );
}

export async function adminCreateAnnouncement(params: {
  title: string;
  message: string;
  tone: AnnouncementTone;
  startsAtMs: number | null;
  endsAtMs: number | null;
  isActive: boolean;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  tenantId?: string | null;
  adminUid: string;
}): Promise<string> {
  const id = createRandomDocId('ann');
  const docData: Record<string, unknown> = {
    id,
    title: params.title.trim().slice(0, 120),
    message: params.message.trim().slice(0, 500),
    tone: params.tone,
    startsAtMs: params.startsAtMs ?? null,
    endsAtMs: params.endsAtMs ?? null,
    isActive: Boolean(params.isActive),
    ctaLabel: params.ctaLabel?.trim() ? params.ctaLabel.trim().slice(0, 60) : null,
    ctaUrl: params.ctaUrl?.trim() ? params.ctaUrl.trim().slice(0, 240) : null,
    createdBy: params.adminUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (params.tenantId) {
    docData.tenantId = params.tenantId;
  }

  try {
    await setDoc(doc(getPortalDb(), 'announcements', id), docData);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `announcements/${id}`);
  }
}

export async function adminToggleAnnouncement(
  announcementId: string,
  isActive: boolean
): Promise<void> {
  try {
    await updateDoc(doc(getPortalDb(), 'announcements', announcementId), {
      isActive: Boolean(isActive),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `announcements/${announcementId}`);
  }
}

export async function adminDeleteAnnouncement(announcementId: string): Promise<void> {
  try {
    await deleteDoc(doc(getPortalDb(), 'announcements', announcementId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `announcements/${announcementId}`);
  }
}




