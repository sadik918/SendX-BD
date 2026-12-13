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
import { buildTenantPrefixedPath, isEmailInSuperAdminList } from '../utils/portalRules';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import type {
  AdminAuditCategory,
  AdminAuditRecord,
  AdminStaffRecord,
  ApiKeyRecord,
  BrandingSettings,
  CampaignRecord,
  ContactGroupRecord,
  ContactRecord,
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
import type { MessagePriority } from '../utils/gatewayRules';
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

import { apiFetch } from '../config/apiConfig';
import {
  getActiveTenantRequestContext,
  getTenantRequestHeaders,
} from './prompt13Service';

function createRandomDocId(prefix: string): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}_${hex}`;
}

async function tenantFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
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
  return apiFetch(input, { ...init, headers: mergedHeaders });
}

function getTsMs(val: unknown): number {
  if (val && typeof val === 'object' && 'toMillis' in val) {
    const fn = (val as { toMillis?: unknown }).toMillis;
    if (typeof fn === 'function') {
      return Number(fn.call(val)) || 0;
    }
  }
  return 0;
}

export async function ensureOrBootstrapUserProfile(
  fbUser: User,
  fallbackName?: string,
  optionalPhone?: string | null
): Promise<UserProfile> {
  const uid = fbUser.uid;
  const userRef = doc(db, 'users', uid);
  const existingSnap = await getDoc(userRef);
  if (existingSnap.exists()) {
    const cleanExistingEmail = (fbUser.email || '').trim().toLowerCase();
    const { tenantId: currentTid } = getActiveTenantRequestContext();
    const isVerifiedOwnerExisting =
      !currentTid &&
      (cleanExistingEmail === OWNER_EMAIL.trim().toLowerCase() ||
        (cleanExistingEmail === PROJECT_OWNER_GOOGLE_EMAIL.trim().toLowerCase() &&
          fbUser.emailVerified));
    if (isVerifiedOwnerExisting) {
      void seedInitialAdminDataIfEmpty().catch(() => {});
    }
    return existingSnap.data() as UserProfile;
  }

  const cleanEmail = (fbUser.email || '').trim().toLowerCase().slice(0, 160);
  const cleanName = (fallbackName || fbUser.displayName || cleanEmail.split('@')[0] || 'ব্যবহারকারী')
    .trim()
    .slice(0, 100);
  const cleanPhone = optionalPhone ? optionalPhone.trim().slice(0, 24) : '';
  const { tenantId: activeTenantId } = getActiveTenantRequestContext();

  const isConfiguredOwner =
    !activeTenantId &&
    (cleanEmail === OWNER_EMAIL.trim().toLowerCase() ||
      (isEmailInSuperAdminList(cleanEmail, SUPER_ADMIN_EMAILS) &&
        (cleanEmail !== PROJECT_OWNER_GOOGLE_EMAIL.trim().toLowerCase() || fbUser.emailVerified)));

  let assignedRole: 'customer' | 'super_admin' = 'customer';

  if (isConfiguredOwner) {
    try {
      const bootstrapSnap = await getDoc(doc(db, 'settings', 'bootstrap'));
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
      const batch = writeBatch(db);
      batch.set(doc(db, 'settings', 'bootstrap'), {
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
    handleFirestoreError(error, OperationType.CREATE, `users/${uid}`);
  }

  const savedSnap = await getDoc(userRef);
  return savedSnap.data() as UserProfile;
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
      const editionSnap = await getDoc(doc(db, 'settings', 'edition'));
      if (editionSnap.exists() && editionSnap.data().mode === 'single_user') {
        throw new Error('এই সিস্টেমটি Single-User মোডে চালু আছে — নতুন পাবলিক অ্যাকাউন্ট খোলা বন্ধ রয়েছে।');
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('Single-User')) {
        throw err;
      }
    }
  }

  const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
  try {
    await updateProfile(cred.user, { displayName: cleanName });
  } catch {
    // Non-fatal profile display name error
  }

  return ensureOrBootstrapUserProfile(cred.user, cleanName, cleanPhone);
}

export async function loginAccount(email: string, password: string): Promise<void> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !password) {
    throw new Error('ইমেইল এবং পাসওয়ার্ড লিখুন।');
  }
  const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
  await ensureOrBootstrapUserProfile(cred.user);
}

export async function loginOnlyCredentials(email: string, password: string): Promise<User> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !password) {
    throw new Error('ইমেইল এবং পাসওয়ার্ড লিখুন।');
  }
  const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
  return cred.user;
}

export async function loginWithGoogle(): Promise<void> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  await ensureOrBootstrapUserProfile(cred.user);
}

export async function loginGoogleOnly(): Promise<User> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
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
  try {
    await sendPasswordResetEmail(auth, cleanEmail, {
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
          await sendPasswordResetEmail(auth, cleanEmail);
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
  await updateDoc(doc(db, 'users', uid), {
    name: cleanName,
    updatedAt: serverTimestamp(),
  });
  if (auth.currentUser && auth.currentUser.uid === uid) {
    try {
      await updateProfile(auth.currentUser, { displayName: cleanName });
    } catch {
      // Non-fatal
    }
  }
  return cleanName;
}

export async function logoutAccount(): Promise<void> {
  sessionStorage.removeItem('sendx_customer_tab');
  sessionStorage.removeItem('sendx_admin_tab');
  sessionStorage.removeItem('sendx_view');
  await signOut(auth);
}

export async function ensureUserProfile(uid: string): Promise<UserProfile | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (snap.exists()) {
      return snap.data() as UserProfile;
    }
    return null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

/**
 * Seeds the 3 paid plans ONLY when the `plans` collection is completely empty.
 * Never overwrites edited plans on reload or rebuild.
 */
export async function seedInitialAdminDataIfEmpty(): Promise<void> {
  try {
    const existingPlans = await getDocs(query(collection(db, 'plans'), limit(5)));
    if (existingPlans.empty) {
      const batch = writeBatch(db);
      for (const plan of INITIAL_SEED_PLANS) {
        batch.set(doc(db, 'plans', plan.id), {
          ...plan,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }

    const publicSettingsSnap = await getDoc(doc(db, 'settings', 'public'));
    if (!publicSettingsSnap.exists()) {
      await setDoc(doc(db, 'settings', 'public'), {
        ...DEFAULT_PUBLIC_SETTINGS,
        updatedAt: serverTimestamp(),
      });
    }

    const simAlertsSnap = await getDoc(doc(db, 'settings', 'simAlerts'));
    if (!simAlertsSnap.exists()) {
      await setDoc(doc(db, 'settings', 'simAlerts'), {
        ...DEFAULT_SIM_ALERT_SETTINGS,
        updatedAt: serverTimestamp(),
      });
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

export function subscribePlans(
  onChange: (plans: PlanRecord[]) => void,
  onError?: (error: unknown) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(db, 'plans'), where('tenantId', '==', tenantId), limit(30))
    : query(collection(db, 'plans'), orderBy('sortOrder', 'asc'), limit(50));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ ...(d.data() as PlanRecord), id: d.id }))
        .filter((p) => {
          const pTenant = (p as PlanRecord & { tenantId?: string | null }).tenantId;
          return tenantId ? pTenant === tenantId : !pTenant;
        })
        .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
      onChange(items);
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
    const snap = await getDoc(doc(db, 'settings', 'public'));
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
    ? doc(db, 'tenantSettings', `${tenantId}_public`)
    : doc(db, 'settings', 'public');
  return onSnapshot(
    targetRef,
    (snap) => {
      if (snap.exists()) {
        onChange(snap.data() as PublicSettings);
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
  onChange: (profile: UserProfile | null) => void
): Unsubscribe {
  return onSnapshot(
    doc(db, 'users', uid),
    (snap) => {
      onChange(snap.exists() ? (snap.data() as UserProfile) : null);
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, `users/${uid}`);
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
    doc(db, 'apiKeys', uid),
    (snap) => {
      onChange(snap.exists() ? (snap.data() as ApiKeyRecord) : null);
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, `apiKeys/${uid}`);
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
  const ref = doc(db, 'apiKeys', uid);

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
    collection(db, 'websites'),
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
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'websites');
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
    await updateDoc(doc(db, 'websites', websiteId), {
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
    await deleteDoc(doc(db, 'websites', websiteId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `websites/${websiteId}`);
  }
}

export function subscribeCustomerPurchaseRequests(
  uid: string,
  onChange: (requests: PurchaseRequest[]) => void
): Unsubscribe {
  const q = query(
    collection(db, 'purchaseRequests'),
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
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'purchaseRequests');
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
    await setDoc(doc(db, 'purchaseRequests', reqId), {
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
    collection(db, 'messages'),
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
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'messages');
    }
  );
}

export function subscribeCustomerLedger(
  uid: string,
  onChange: (entries: LedgerEntry[]) => void
): Unsubscribe {
  const q = query(
    collection(db, 'wallets', uid, 'ledger'),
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
    (error) => {
      handleFirestoreError(error, OperationType.LIST, `wallets/${uid}/ledger`);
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

  const userRef = doc(db, 'users', uid);
  const messageId = createRandomDocId('msg');
  const ledgerId = createRandomDocId('ldg');
  const messageRef = doc(db, 'messages', messageId);
  const ledgerRef = doc(db, 'wallets', uid, 'ledger', ledgerId);

  try {
    return await runTransaction(db, async (tx) => {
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
    ? query(collection(db, 'users'), where('tenantId', '==', tenantId), limit(300))
    : query(collection(db, 'users'), orderBy('createdAt', 'desc'), limit(400));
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
    ? query(collection(db, 'messages'), where('tenantId', '==', tenantId), limit(300))
    : query(collection(db, 'messages'), where('status', '==', 'pending'), limit(300));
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
    ? query(collection(db, 'simStock'), where('tenantId', '==', tenantId), limit(150))
    : query(collection(db, 'simStock'), orderBy('createdAt', 'desc'), limit(200));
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
    ? doc(db, 'tenantSettings', `${tenantId}_simAlerts`)
    : doc(db, 'settings', 'simAlerts');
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
    await updateDoc(doc(db, 'users', targetUserId), {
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

  const userRef = doc(db, 'users', params.targetUserId);
  const ledgerId = createRandomDocId('adj');
  const ledgerRef = doc(db, 'wallets', params.targetUserId, 'ledger', ledgerId);

  try {
    await runTransaction(db, async (tx) => {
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
    await updateDoc(doc(db, 'plans', planId), {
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
    await setDoc(doc(db, 'simStock', stockId), {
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
    await deleteDoc(doc(db, 'simStock', stockId));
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
    await setDoc(doc(db, 'settings', 'simAlerts'), {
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
  contactEmail: string;
  contactAddress: string;
}): Promise<void> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/public-contact', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      contactPhone: settings.contactPhone.trim().slice(0, 40),
      contactEmail: settings.contactEmail.trim().slice(0, 120),
      contactAddress: settings.contactAddress.trim().slice(0, 200),
    }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'যোগাযোগের তথ্য সংরক্ষণ করা যায়নি।');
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
        query(collection(db, 'wallets', targetUserId, 'ledger'), orderBy('createdAt', 'desc'), limit(50))
      ),
      getDocs(
        query(
          collection(db, 'messages'),
          where('userId', '==', targetUserId),
          limit(50)
        )
      ),
      getDocs(
        query(
          collection(db, 'websites'),
          where('userId', '==', targetUserId),
          limit(20)
        )
      ),
      getDoc(doc(db, 'apiKeys', targetUserId)),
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
    ? query(collection(db, 'messages'), where('tenantId', '==', tenantId), limit(300))
    : query(collection(db, 'messages'), orderBy('createdAt', 'desc'), limit(400));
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

export function subscribeGatewayDevices(
  onChange: (devices: GatewayDeviceRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(db, 'gatewayDevices'), where('tenantId', '==', tenantId), limit(80))
    : query(collection(db, 'gatewayDevices'), orderBy('pairedAt', 'desc'), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<GatewayDeviceRecord, 'id'>),
        }))
        .filter((d) => (tenantId ? d.tenantId === tenantId : !d.tenantId))
        .sort((a, b) => (getTsMs(b.pairedAt) || getTsMs(b.updatedAt)) - (getTsMs(a.pairedAt) || getTsMs(a.updatedAt)));
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'gatewayDevices');
    }
  );
}

export function subscribeGatewayAlerts(
  onChange: (alerts: GatewayAlertRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(db, 'gatewayAlerts'), where('tenantId', '==', tenantId), limit(60))
    : query(collection(db, 'gatewayAlerts'), orderBy('createdAt', 'desc'), limit(80));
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

/**
 * Generates a single-use 6-digit pairing code (valid 10 min) on the backend API.
 * Cloudflare Worker returns { code, serverUrl, qrPayload, expiresAtMs } (no qrDataUrl);
 * the browser renders the QR directly from qrPayload.
 */
export async function requestPairingCode(_adminUid?: string): Promise<GeneratedPairingCodeResult> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('অ্যাডমিন লগইন সেশন পাওয়া যায়নি।');
  }

  const idToken = await currentUser.getIdToken();
  const res = await tenantFetch('/api/admin/pairing-code', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({}),
  });

  const data = (await res.json()) as {
    code?: string;
    pairingToken?: string;
    expiresAtMs?: number;
    serverUrl?: string;
    qrPayload?: string;
    qrDataUrl?: string;
    message?: string;
  };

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
    throw new Error(data.message || 'পেয়ারিং কোড তৈরি করতে সমস্যা হয়েছে।');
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

export async function setGatewayDevicePaused(deviceUid: string, paused: boolean): Promise<void> {
  try {
    await updateDoc(doc(db, 'gatewayDevices', deviceUid), {
      paused,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `gatewayDevices/${deviceUid}`);
  }
}

export async function disconnectGatewayDevice(deviceUid: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'gatewayDevices', deviceUid), {
      status: 'disconnected',
      paused: true,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `gatewayDevices/${deviceUid}`);
  }
}

export async function dismissGatewayAlert(alertId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'gatewayAlerts', alertId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `gatewayAlerts/${alertId}`);
  }
}

// =============================================================================
// Prompt 03: PayVerify Settings, Purchases, Audits, Customer Webhooks & Public Recharge
// =============================================================================

async function getAuthBearerToken(): Promise<string> {
  const currentUser = auth.currentUser;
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
    ? doc(db, 'tenantSettings', `${tenantId}_paymentPublic`)
    : doc(db, 'settings', 'paymentPublic');
  return onSnapshot(
    targetRef,
    (snap) => {
      if (snap.exists()) {
        const d = snap.data();
        onChange({
          topUpRateBdt:
            typeof d.topUpRateBdt === 'number' ? d.topUpRateBdt : DEFAULT_TOPUP_RATE_BDT,
          minTopUpSms:
            typeof d.minTopUpSms === 'number' ? d.minTopUpSms : DEFAULT_MIN_TOPUP_SMS,
          payverifyConfigured: Boolean(d.payverifyConfigured),
          updatedAt: d.updatedAt ?? null,
        });
      } else {
        onChange({
          topUpRateBdt: DEFAULT_TOPUP_RATE_BDT,
          minTopUpSms: DEFAULT_MIN_TOPUP_SMS,
          payverifyConfigured: false,
          updatedAt: null,
        });
      }
    },
    () => {
      onChange({
        topUpRateBdt: DEFAULT_TOPUP_RATE_BDT,
        minTopUpSms: DEFAULT_MIN_TOPUP_SMS,
        payverifyConfigured: false,
        updatedAt: null,
      });
    }
  );
}

export function subscribeCustomerPurchases(
  uid: string,
  onChange: (purchases: PurchaseRecord[]) => void
): Unsubscribe {
  const q = query(collection(db, 'purchases'), where('userId', '==', uid), limit(100));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<PurchaseRecord, 'id'>),
      }));
      onChange(sortByCreatedAtDesc(items));
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, 'purchases');
    }
  );
}

export function subscribeAllPurchasesForAdmin(
  onChange: (purchases: PurchaseRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(db, 'purchases'), where('tenantId', '==', tenantId), limit(250))
    : query(collection(db, 'purchases'), orderBy('createdAt', 'desc'), limit(300));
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

export function subscribePaymentAudits(
  onChange: (audits: PaymentAuditRecord[]) => void,
  tenantId: string | null = null
): Unsubscribe {
  const q = tenantId
    ? query(collection(db, 'paymentAudits'), where('tenantId', '==', tenantId), limit(150))
    : query(collection(db, 'paymentAudits'), orderBy('createdAt', 'desc'), limit(150));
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
    ? query(collection(db, 'webhookRejections'), where('tenantId', '==', tenantId), limit(80))
    : query(collection(db, 'webhookRejections'), orderBy('createdAt', 'desc'), limit(80));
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
    doc(db, 'customerWebhooks', uid),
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
    collection(db, 'customerWebhookLogs'),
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
  storeKeyMasked: string | null;
  storeKeySavedAt: string | null;
  webhookSecretMasked: string | null;
  webhookSecretSavedAt: string | null;
  topUpRateBdt: number;
  minTopUpSms: number;
  updatedAt: string | null;
}

export async function fetchAdminPaymentSettings(): Promise<{
  config: AdminPaymentSettingsDto;
  webhookEndpointUrl: string;
}> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/payment-settings', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json()) as {
    ok?: boolean;
    config?: AdminPaymentSettingsDto;
    webhookEndpointUrl?: string;
    message?: string;
  };
  if (!res.ok || !data.config) {
    throw new Error(data.message || 'পেমেন্ট সেটিংস লোড করা যায়নি।');
  }
  return {
    config: data.config,
    webhookEndpointUrl: data.webhookEndpointUrl || '',
  };
}

export async function saveAdminPaymentSettings(payload: {
  baseUrl?: string;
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
    config?: AdminPaymentSettingsDto;
    message?: string;
  };
  if (!res.ok || !data.config) {
    throw new Error(data.message || 'পেমেন্ট সেটিংস সংরক্ষণ করা যায়নি।');
  }
  return {
    config: data.config,
    message: data.message || 'সংরক্ষিত হয়েছে।',
  };
}

export async function testAdminPayVerifyConnection(): Promise<{
  ok: boolean;
  messageBn: string;
  checks?: {
    baseUrlOk: boolean;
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
    messageBn?: string;
    message?: string;
    checks?: {
      baseUrlOk: boolean;
      storeKeySaved: boolean;
      webhookSecretSaved: boolean;
      reachable: boolean;
      httpStatus: number | null;
    };
  };
  if (!res.ok) {
    throw new Error(data.messageBn || data.message || 'সংযোগ পরীক্ষা ব্যর্থ হয়েছে।');
  }
  return {
    ok: Boolean(data.ok),
    messageBn: data.messageBn || 'সংযোগ পরীক্ষা সম্পন্ন হয়েছে।',
    checks: data.checks,
  };
}

export async function markPurchasePaidManually(
  purchaseId: string,
  reason: string
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/purchases/${encodeURIComponent(purchaseId)}/mark-paid`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ reason }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ম্যানুয়াল পেমেন্ট সম্পন্ন করা যায়নি।');
  }
  return { message: data.message || 'পরিশোধিত হিসেবে চিহ্নিত হয়েছে।' };
}

export interface CheckoutCreateResult {
  purchaseId: string;
  reference: string;
  type: 'plan' | 'topup';
  planName: string | null;
  smsCount: number;
  amountBdt: number;
  status: 'payment_pending';
  expiresAtMs: number;
  checkoutUrl: string | null;
  warningBn: string | null;
}

export async function createCustomerCheckout(
  payload: { type: 'plan'; planId: string } | { type: 'topup'; smsCount: number }
): Promise<CheckoutCreateResult> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/payments/create-checkout', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as Partial<CheckoutCreateResult> & {
    ok?: boolean;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.reference) {
    throw new Error(data.message || 'পেমেন্ট অর্ডার তৈরি করা যায়নি।');
  }
  return data as CheckoutCreateResult;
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
  payload: { type: 'plan'; planId: string } | { type: 'topup'; smsCount: number }
): Promise<CheckoutCreateResult> {
  const res = await tenantFetch(`/api/public/recharge/${encodeURIComponent(token)}/checkout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as Partial<CheckoutCreateResult> & {
    ok?: boolean;
    message?: string;
  };
  if (!res.ok || !data.ok || !data.reference) {
    throw new Error(data.message || 'পেমেন্ট শুরু করা যায়নি।');
  }
  return data as CheckoutCreateResult;
}

export interface PublicPurchaseStatus {
  reference: string;
  status: 'payment_pending' | 'paid' | 'expired' | 'amount_mismatch';
  type: 'plan' | 'topup';
  planName: string | null;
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
    ? doc(db, 'tenantSettings', `${tenantId}_branding`)
    : doc(db, 'settings', 'branding');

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
    ? doc(db, 'tenantSettings', `${tenantId}_edition`)
    : doc(db, 'settings', 'edition');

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
    ? query(collection(db, 'editionAudits'), where('tenantId', '==', tenantId), limit(60))
    : query(collection(db, 'editionAudits'), orderBy('createdAt', 'desc'), limit(60));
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
  const q = query(collection(db, 'licences'), orderBy('createdAt', 'desc'), limit(200));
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
  const q = query(collection(db, 'licenceAudits'), orderBy('createdAt', 'desc'), limit(200));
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
    ? query(collection(db, 'gatewayCommands'), where('tenantId', '==', tenantId), limit(150))
    : query(collection(db, 'gatewayCommands'), orderBy('createdAt', 'desc'), limit(200));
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
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ব্র্যান্ডিং সংরক্ষণ করা যায়নি।');
  }
  return { message: data.message || 'ব্র্যান্ডিং সংরক্ষিত হয়েছে।' };
}

export async function resetAdminBranding(): Promise<{ message: string }> {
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
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'আসল ব্র্যান্ডে ফেরা যায়নি।');
  }
  return { message: data.message || 'আসল ব্র্যান্ডে ফিরিয়ে আনা হয়েছে।' };
}

export async function setAdminEditionMode(
  mode: EditionMode
): Promise<{ mode: EditionMode; message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/edition', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ mode }),
  });
  const data = (await res.json()) as { ok?: boolean; mode?: EditionMode; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'এডিশন মোড পরিবর্তন করা যায়নি।');
  }
  return {
    mode: data.mode === 'single_user' ? 'single_user' : 'provider',
    message: data.message || 'এডিশন মোড আপডেট হয়েছে।',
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
  const q = query(collection(db, 'contactGroups'), where('userId', '==', uid), limit(100));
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
  await setDoc(doc(db, 'contactGroups', id), {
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
  await updateDoc(doc(db, 'contactGroups', groupId), {
    name: trimmed,
    updatedAt: serverTimestamp(),
  });
}

export async function deleteContactGroup(groupId: string): Promise<void> {
  await deleteDoc(doc(db, 'contactGroups', groupId));
}

export function subscribeContacts(
  uid: string,
  onChange: (contacts: ContactRecord[]) => void
): Unsubscribe {
  const q = query(collection(db, 'contacts'), where('userId', '==', uid), limit(1000));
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
  await setDoc(doc(db, 'contacts', id), {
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

  await updateDoc(doc(db, 'contacts', contactId), {
    name,
    phone: check.normalized,
    groupIds: Array.from(new Set(payload.groupIds)).slice(0, 30),
    optedOut: Boolean(payload.optedOut),
    updatedAt: serverTimestamp(),
  });
}

export async function toggleContactOptOut(contactId: string, optedOut: boolean): Promise<void> {
  await updateDoc(doc(db, 'contacts', contactId), {
    optedOut,
    updatedAt: serverTimestamp(),
  });
}

export async function deleteContact(contactId: string): Promise<void> {
  await deleteDoc(doc(db, 'contacts', contactId));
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
    const batch = writeBatch(db);
    for (const r of slice) {
      const id = createRandomDocId('cnt');
      batch.set(doc(db, 'contacts', id), {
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
  const q = query(collection(db, 'templates'), where('userId', '==', uid), limit(150));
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
  await setDoc(doc(db, 'templates', id), {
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

  await updateDoc(doc(db, 'templates', templateId), {
    title,
    body,
    updatedAt: serverTimestamp(),
  });
}

export async function deleteTemplate(templateId: string): Promise<void> {
  await deleteDoc(doc(db, 'templates', templateId));
}

export function subscribeUserCampaigns(
  uid: string,
  onChange: (campaigns: CampaignRecord[]) => void
): Unsubscribe {
  const q = query(collection(db, 'campaigns'), where('userId', '==', uid), limit(100));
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
    ? query(collection(db, 'campaigns'), where('tenantId', '==', tenantId), limit(150))
    : query(collection(db, 'campaigns'), orderBy('createdAt', 'desc'), limit(200));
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
    ? query(collection(db, 'ownerAlerts'), where('tenantId', '==', tenantId), limit(120))
    : query(collection(db, 'ownerAlerts'), orderBy('updatedAt', 'desc'), limit(150));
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
    ? doc(db, 'tenantSettings', `${tenantId}_ownerAlertRules`)
    : doc(db, 'settings', 'ownerAlertRules');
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
    ? query(collection(db, 'adminAudits'), where('tenantId', '==', tenantId), limit(200))
    : query(collection(db, 'adminAudits'), orderBy('createdAt', 'desc'), limit(250));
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
    ? doc(db, 'tenantSettings', `${tenantId}_publicSite`)
    : doc(db, 'settings', 'publicSite');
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
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'পাবলিক কন্টেন্ট সংরক্ষণ করা যায়নি।');
  }
  return { message: data.message || 'পাবলিক কন্টেন্ট সংরক্ষিত হয়েছে।' };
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

export async function fetchPortalSessionStatus(
  forceRefresh: boolean = false
): Promise<PortalSessionStatus> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('সেশন পাওয়া যায়নি।');
  }
  const token = await user.getIdToken(forceRefresh);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  try {
    const sid = localStorage.getItem('sendx_session_id') || sessionStorage.getItem('sendx_session_id');
    if (sid) headers['x-sendx-session'] = sid;
  } catch {
    // ignore storage access issues
  }
  const res = await tenantFetch('/api/auth/portal-session', {
    method: 'GET',
    headers,
  });
  const data = (await res.json()) as PortalSessionStatus & { message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'সেশন যাচাই করা যায়নি।');
  }
  return data;
}

export async function logoutAllDevicesApi(): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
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
  sessionStorage.removeItem('sendx_customer_tab');
  sessionStorage.removeItem('sendx_admin_tab');
  sessionStorage.removeItem('sendx_view');
  sessionStorage.removeItem('sendx_merchant_next');
  sessionStorage.removeItem('sendx_admin_next');
  await signOut(auth);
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
    collection(db, 'customerNotifications'),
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
    collection(db, 'supportTickets'),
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
    ? query(collection(db, 'supportTickets'), where('tenantId', '==', tenantId), limit(200))
    : query(collection(db, 'supportTickets'), orderBy('updatedAt', 'desc'), limit(250));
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
    collection(db, 'supportTickets', ticketId, 'messages'),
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
    collection(db, 'supportInternalNotes'),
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
    if (auth.currentUser) {
      const token = await auth.currentUser.getIdToken();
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
  payload: { name: string; smsCount: number; priceBdt: number; isPopular: boolean; sortOrder?: number }
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/plans/${encodeURIComponent(planId)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'প্ল্যান সংরক্ষণ করা যায়নি।');
  }
  return { message: data.message || 'প্ল্যান আপডেট হয়েছে।' };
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
    ? query(collection(db, 'pendingPhoneBundles'), where('tenantId', '==', tenantId), limit(80))
    : query(collection(db, 'pendingPhoneBundles'), where('status', '==', 'pending'), limit(80));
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
  const token = await getAuthBearerToken();
  const res = await tenantFetch('/api/admin/sim-alerts', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(settings),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'সতর্কতা সীমা সংরক্ষণ করা যায়নি।');
  }
  return { message: data.message || 'সতর্কতা সীমা সংরক্ষিত হয়েছে।' };
}

export async function adminSetGatewayPausedApi(
  deviceUid: string,
  paused: boolean
): Promise<{ message: string }> {
  const token = await getAuthBearerToken();
  const res = await tenantFetch(`/api/admin/gateway/${encodeURIComponent(deviceUid)}/pause`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ paused }),
  });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ফোন অবস্থা পরিবর্তন করা যায়নি।');
  }
  return { message: data.message || 'আপডেট হয়েছে।' };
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
  const data = (await res.json()) as { ok?: boolean; message?: string };
  if (!res.ok || !data.ok) {
    throw new Error(data.message || 'ফোন সংযোগ বিচ্ছিন্ন করা যায়নি।');
  }
  return { message: data.message || 'ফোন সংযোগ বিচ্ছিন্ন হয়েছে।' };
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



