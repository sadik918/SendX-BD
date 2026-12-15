import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import {
  applyBrandCssVariables,
  BrandContext,
  DEFAULT_BRANDING_SETTINGS,
  DEFAULT_EDITION_SETTINGS,
  useBrand,
} from './components/BrandContext';
import { BrandWordmark } from './components/BrandWordmark';
import { DeveloperDocsPage } from './components/DeveloperDocsPage';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LandingPage } from './components/LandingPage';
import { mapPortalAuthError, MerchantAuthPage } from './components/MerchantAuthPage';
import { NotFoundPage } from './components/NotFoundPage';
import { OfflineProvider } from './components/OfflineContext';
import { PreferencesProvider, usePreferences } from './components/PreferencesContext';
import { PublicClaimPaymentPage } from './components/PublicClaimPaymentPage';
import { PublicPlanCheckoutPage } from './components/PublicPlanCheckoutPage';
import { PublicRechargePage } from './components/PublicRechargePage';
import { PublicStatusPage } from './components/PublicStatusPage';
import { TenantSetupWizardPage } from './components/TenantSetupWizardPage';
import { TotpChallengeScreen } from './components/TotpChallengeScreen';
import { AdminAuthPage, AdminRejectedScreen } from './components/admin/AdminAuthPage';
import { AdminInviteAcceptPage } from './components/admin/AdminInviteAcceptPage';
import { AdminPanel } from './components/admin/AdminPanel';
import { CustomerPanel } from './components/customer/CustomerPanel';
import { TestEnvironmentBar } from './components/TestEnvironmentBar';
import { DEFAULT_PUBLIC_SETTINGS, SUPER_ADMIN_EMAILS } from './config/appConfig';
import { ApiUnavailableError, getFriendlyApiErrorMessage } from './config/apiConfig';
import { APP_ENVIRONMENT } from './config/firebaseConfig';
import { formatEnvironmentDocumentTitle } from './utils/environmentRules';
import {
  adminAuth,
  merchantAuth,
  setActiveAuthPortal,
  type AuthPortalScope,
} from './lib/firebase';
import { SESSION_REVOKED_WINDOW_EVENT } from './utils/sessionIsolationRules';
import {
  buildFallbackMerchantProfile,
  ensureOrBootstrapUserProfile,
  fetchPlansOnceFromFirestore,
  fetchPortalSessionStatus,
  fetchPublicPlansApi,
  logAdminPortalAuthAttempt,
  logoutAccount,
  subscribeBrandingSettings,
  subscribeEditionSettings,
  subscribePlans,
  subscribePublicSettings,
  subscribePublicSiteContent,
  subscribeUserProfile,
  type PortalSessionStatus,
} from './services/firestoreService';
import {
  getStoredSessionId,
  heartbeatSessionApi,
  recordLoginSuccessApi,
  setStoredSessionId,
  subscribeMaintenanceSettings,
} from './services/prompt11Service';
import {
  autoClaimUnclaimedPaymentsApi,
  syncAccountProvidersApi,
} from './services/featureService';
import {
  fetchPublicTenantContextApi,
  setActiveTenantRequestContext,
  type PublicTenantContextResponse,
} from './services/prompt13Service';
import type {
  BrandingSettings,
  EditionSettings,
  MaintenanceSettings,
  PlanRecord,
  PublicSettings,
  PublicSiteContent,
  UserProfile,
} from './types/models';
import {
  buildAdminTabPath,
  buildMerchantTabPath,
  buildTenantPrefixedPath,
  isEmailInSuperAdminList,
  isSafePortalRedirectPath,
  resolvePortalFromLocation,
  shouldBlockOnTenantContext,
  type AdminTabId,
  type MerchantTabId,
} from './utils/portalRules';
import {
  AUTH_FLOW_TIMEOUT_MS,
  verifyMerchantSessionWithResilience,
  withAuthTimeout,
} from './utils/authFormRules';
import { DEFAULT_PUBLIC_SITE_CONTENT } from './utils/prompt05Rules';
import { DEFAULT_MAINTENANCE_SETTINGS } from './utils/prompt11Rules';

const MERCHANT_NEXT_KEY = 'sendx_merchant_next';
const ADMIN_NEXT_KEY = 'sendx_admin_next';

function upsertMetaTag(attrName: 'name' | 'property', key: string, content: string) {
  let el = document.head.querySelector(`meta[${attrName}="${key}"]`) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function removeMetaTag(attrName: 'name' | 'property', key: string) {
  const el = document.head.querySelector(`meta[${attrName}="${key}"]`);
  if (el && el.parentNode) {
    el.parentNode.removeChild(el);
  }
}

interface SendXAppProps {
  authReady: boolean;
  firebaseUser: User | null;
  activeAuthPortal: AuthPortalScope;
  locationState: { pathname: string; search: string };
  resolved: ReturnType<typeof resolvePortalFromLocation>;
  navigateTo: (to: string, replace?: boolean) => void;
}

function SendXApp({
  authReady,
  firebaseUser,
  activeAuthPortal,
  locationState,
  resolved,
  navigateTo,
}: SendXAppProps) {
  const { effectiveTheme, language, tr } = usePreferences();
  const languageRef = useRef(language);
  languageRef.current = language;
  const urlTenantSlug = resolved.tenantSlug;

  const initialHostname = typeof window !== 'undefined' ? window.location.hostname : '';
  const [branding, setBranding] = useState<BrandingSettings>(DEFAULT_BRANDING_SETTINGS);
  const [edition, setEdition] = useState<EditionSettings>(DEFAULT_EDITION_SETTINGS);
  const [tenantCtx, setTenantCtx] = useState<PublicTenantContextResponse | null>(null);
  const [tenantCtxLoading, setTenantCtxLoading] = useState<boolean>(() =>
    shouldBlockOnTenantContext(initialHostname, urlTenantSlug)
  );

  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);

  const [verifyState, setVerifyState] = useState<'idle' | 'checking' | 'verified' | 'rejected'>('idle');
  const [portalSession, setPortalSession] = useState<PortalSessionStatus | null>(null);
  const [adminRejectedReason, setAdminRejectedReason] = useState<{ bn: string; en: string } | null>(
    null
  );
  const [adminExternalError, setAdminExternalError] = useState<string | null>(null);
  const [merchantExternalError, setMerchantExternalError] = useState<string | null>(null);
  const [rememberedMerchantEmail, setRememberedMerchantEmail] = useState<string>('');
  const [authToast, setAuthToast] = useState<{
    id: number;
    kind: 'success' | 'error';
    message: string;
  } | null>(null);
  const authToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingMerchantAuthIntentRef = useRef<'login' | 'register' | 'google' | null>(null);
  const [totpChallengePortal, setTotpChallengePortal] = useState<'admin' | 'merchant' | null>(null);
  const [loginSecurityNotice, setLoginSecurityNotice] = useState<string | null>(null);
  const loggedAdminSuccessUidRef = useRef<string | null>(null);
  const registeredSessionKeyRef = useRef<string | null>(null);
  const lastVerifiedKeyRef = useRef<string | null>(null);
  const firebaseUserRef = useRef(firebaseUser);
  firebaseUserRef.current = firebaseUser;
  const navigateToRef = useRef(navigateTo);
  navigateToRef.current = navigateTo;
  const verifyStateRef = useRef(verifyState);
  verifyStateRef.current = verifyState;
  const portalSessionUidRef = useRef<string | null>(portalSession?.uid ?? null);
  portalSessionUidRef.current = portalSession?.uid ?? null;

  const showAuthToast = useCallback((kind: 'success' | 'error', message: string) => {
    const trimmed = message.trim();
    if (!trimmed) return;
    if (authToastTimerRef.current !== null) {
      clearTimeout(authToastTimerRef.current);
    }
    setAuthToast({ id: Date.now(), kind, message: trimmed });
    authToastTimerRef.current = setTimeout(() => {
      setAuthToast(null);
      authToastTimerRef.current = null;
    }, 6_000);
  }, []);
  const showAuthToastRef = useRef(showAuthToast);
  showAuthToastRef.current = showAuthToast;

  useEffect(() => {
    return () => {
      if (authToastTimerRef.current !== null) {
        clearTimeout(authToastTimerRef.current);
      }
    };
  }, []);

  const [plans, setPlans] = useState<PlanRecord[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansError, setPlansError] = useState<'permission-denied' | 'unavailable' | null>(null);
  const [plansRetryTick, setPlansRetryTick] = useState(0);
  const handleRetryPlans = useCallback(() => {
    setPlansLoading(true);
    setPlansError(null);
    setPlansRetryTick((n) => n + 1);
  }, []);
  const [publicSettings, setPublicSettings] = useState<PublicSettings>({
    ...DEFAULT_PUBLIC_SETTINGS,
  });
  const [publicSiteContent, setPublicSiteContent] = useState<PublicSiteContent>({
    ...DEFAULT_PUBLIC_SITE_CONTENT,
    updatedAt: null,
  });
  const [maintenance, setMaintenance] = useState<MaintenanceSettings>({
    ...DEFAULT_MAINTENANCE_SETTINGS,
  });

  // Resolve tenant context by /t/:slug or custom domain host (never block main platform domain)
  useEffect(() => {
    let cancelled = false;
    let settled = false;
    const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
    const shouldBlock = shouldBlockOnTenantContext(hostname, urlTenantSlug);
    setTenantCtxLoading(shouldBlock);
    setActiveTenantRequestContext({
      tenantId: null,
      tenantSlug: urlTenantSlug,
    });

    const fallbackTimer = shouldBlock
      ? setTimeout(() => {
          if (!cancelled && !settled) {
            setTenantCtxLoading(false);
          }
        }, 4_000)
      : null;

    void fetchPublicTenantContextApi({ tenantSlug: urlTenantSlug })
      .then((ctx) => {
        settled = true;
        if (fallbackTimer !== null) clearTimeout(fallbackTimer);
        if (cancelled) return;
        setTenantCtx(ctx);
        setActiveTenantRequestContext({
          tenantId: ctx.tenantId ?? null,
          tenantSlug: urlTenantSlug ?? ctx.tenantSlug ?? null,
        });
        if (ctx.isTenant && ctx.tenantId) {
          if (ctx.branding) {
            setBranding({
              ...DEFAULT_BRANDING_SETTINGS,
              ...ctx.branding,
              logoUrl: ctx.branding.logoUrl ?? null,
              logoSavedAt: null,
              updatedAt: null,
            });
          }
          if (ctx.edition) {
            setEdition({
              mode: ctx.edition === 'single_user' ? 'single_user' : 'provider',
              ownerUid: null,
              updatedBy: null,
              updatedAt: null,
            });
          }
          if (ctx.publicSettings) {
            setPublicSettings(ctx.publicSettings);
          }
          if (ctx.publicSite) {
            setPublicSiteContent({
              ...ctx.publicSite,
              updatedAt: null,
            });
          }
          if (ctx.maintenance) {
            setMaintenance({
              ...ctx.maintenance,
              updatedAt: null,
            });
          }
          if (Array.isArray(ctx.plans)) {
            setPlans(ctx.plans);
            setPlansError(null);
            setPlansLoading(false);
          }
        } else if (!urlTenantSlug) {
          setBranding(DEFAULT_BRANDING_SETTINGS);
          setEdition(DEFAULT_EDITION_SETTINGS);
        }
        setTenantCtxLoading(false);
      })
      .catch(() => {
        settled = true;
        if (fallbackTimer !== null) clearTimeout(fallbackTimer);
        if (cancelled) return;
        setTenantCtx(null);
        setTenantCtxLoading(false);
      });

    return () => {
      cancelled = true;
      if (fallbackTimer !== null) clearTimeout(fallbackTimer);
    };
  }, [urlTenantSlug]);

  const resolvedTenantId = tenantCtx?.tenantId ?? null;
  const effectiveTenantId = resolvedTenantId ?? portalSession?.tenantId ?? null;
  const effectiveTenantSlugHeader =
    urlTenantSlug ?? tenantCtx?.tenantSlug ?? portalSession?.tenantSlug ?? null;

  // Keep global API client tenant headers synchronously aligned
  setActiveTenantRequestContext({
    tenantId: effectiveTenantId,
    tenantSlug: effectiveTenantSlugHeader,
  });

  // Sync dynamic brand CSS tokens for BOTH light & dark themes + SEO metadata
  useEffect(() => {
    applyBrandCssVariables(branding, effectiveTheme);
    const resolvedTitle =
      branding.seoTitle?.trim() ||
      (language === 'en'
        ? `${branding.brandName} — Bulk SMS & OTP Gateway for Bangladesh`
        : `${branding.brandName} — বাংলাদেশের Bulk SMS ও OTP গেটওয়ে`);
    const resolvedDesc =
      branding.seoDescription?.trim() ||
      (language === 'en'
        ? `${branding.brandName} — Bulk SMS & OTP API gateway platform for Bangladeshi businesses and websites.`
        : `${branding.brandName} — বাংলাদেশের ব্যবসা ও ওয়েবসাইটের জন্য Bulk SMS ও OTP API গেটওয়ে প্ল্যাটফর্ম।`);
    const envAwareTitle = formatEnvironmentDocumentTitle(resolvedTitle, APP_ENVIRONMENT);
    document.title = envAwareTitle;
    upsertMetaTag('name', 'description', resolvedDesc);
    upsertMetaTag('property', 'og:title', envAwareTitle);
    upsertMetaTag('property', 'og:description', resolvedDesc);
    if (branding.ogImageUrl?.trim()) {
      upsertMetaTag('property', 'og:image', branding.ogImageUrl.trim());
    }
  }, [branding, effectiveTheme, language]);

  // Keep <link rel="manifest"> and apple-mobile-web-app-title synced to active portal + language + tenant
  useEffect(() => {
    const tenantQs = effectiveTenantSlugHeader
      ? `&tenant=${encodeURIComponent(effectiveTenantSlugHeader)}`
      : '';
    const manifestPath =
      resolved.portal === 'admin'
        ? `/manifest-admin.webmanifest?lang=${language}${tenantQs}`
        : resolved.portal === 'merchant'
          ? `/manifest-merchant.webmanifest?lang=${language}${tenantQs}`
          : `/manifest-public.webmanifest?lang=${language}${tenantQs}`;

    let linkEl = document.getElementById('app-manifest-link') as HTMLLinkElement | null;
    if (!linkEl) {
      linkEl = document.head.querySelector('link[rel="manifest"]') as HTMLLinkElement | null;
    }
    if (!linkEl) {
      linkEl = document.createElement('link');
      linkEl.id = 'app-manifest-link';
      linkEl.rel = 'manifest';
      document.head.appendChild(linkEl);
    }
    if (linkEl.getAttribute('href') !== manifestPath) {
      linkEl.setAttribute('href', manifestPath);
    }

    const appTitle =
      resolved.portal === 'admin'
        ? `${branding.brandName} Admin`
        : branding.brandName;
    upsertMetaTag('name', 'apple-mobile-web-app-title', appTitle);
  }, [resolved.portal, language, branding.brandName, effectiveTenantSlugHeader]);

  // Dynamic noindex meta tag whenever inside /admin portal
  useEffect(() => {
    if (resolved.portal === 'admin') {
      upsertMetaTag('name', 'robots', 'noindex, nofollow');
    } else {
      removeMetaTag('name', 'robots');
    }
  }, [resolved.portal]);

  // Public plans + scoped settings subscriptions (platform reads settings/*, tenant admins live-read tenantSettings/*)
  useEffect(() => {
    if (tenantCtxLoading || tenantCtx?.notFoundSlug) return;
    let cancelled = false;

    const unsubs: Array<() => void> = [];
    unsubs.push(
      subscribePlans(
        (items) => {
          if (cancelled) return;
          setPlans(items);
          setPlansError(null);
          setPlansLoading(false);
        },
        () => {
          // Resilient fallback: first retry a direct Firestore read (indexless), then /api/public/plans
          void fetchPlansOnceFromFirestore(resolvedTenantId)
            .then((fsPlans) => {
              if (cancelled) return;
              setPlans(fsPlans);
              setPlansError(null);
              setPlansLoading(false);
            })
            .catch(() =>
              fetchPublicPlansApi()
                .then((apiPlans) => {
                  if (cancelled) return;
                  setPlans(apiPlans);
                  setPlansError(null);
                  setPlansLoading(false);
                })
                .catch(() => {
                  if (cancelled) return;
                  setPlans([]);
                  setPlansError('unavailable');
                  setPlansLoading(false);
                })
            );
        },
        resolvedTenantId
      )
    );

    const isVerifiedTenantAdmin =
      Boolean(resolvedTenantId) &&
      Boolean(portalSession?.adminAllowed) &&
      portalSession?.tenantId === resolvedTenantId;

    if (!resolvedTenantId || isVerifiedTenantAdmin) {
      unsubs.push(
        subscribeBrandingSettings(setBranding, resolvedTenantId),
        subscribeEditionSettings(setEdition, resolvedTenantId),
        subscribePublicSettings(setPublicSettings, resolvedTenantId),
        subscribePublicSiteContent(setPublicSiteContent, resolvedTenantId),
        subscribeMaintenanceSettings(setMaintenance, resolvedTenantId)
      );
    }

    return () => {
      cancelled = true;
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {
          // ignore
        }
      }
    };
  }, [
    tenantCtxLoading,
    tenantCtx?.notFoundSlug,
    resolvedTenantId,
    portalSession?.adminAllowed,
    portalSession?.tenantId,
    plansRetryTick,
  ]);

  // Reset auth-scoped state on sign-out or when switching portal scope in the same tab
  const prevAuthScopeRef = useRef<string>(`${activeAuthPortal}:${firebaseUser?.uid ?? ''}`);
  useEffect(() => {
    const nextScope = `${activeAuthPortal}:${firebaseUser?.uid ?? ''}`;
    if (!firebaseUser) {
      setUserProfile(null);
      setProfileLoading(false);
      setPortalSession(null);
      setVerifyState('idle');
      setTotpChallengePortal(null);
      setLoginSecurityNotice(null);
      loggedAdminSuccessUidRef.current = null;
      registeredSessionKeyRef.current = null;
      lastVerifiedKeyRef.current = null;
      setStoredSessionId('', activeAuthPortal);
    } else if (prevAuthScopeRef.current !== nextScope) {
      // Switching portal or account inside the same tab: clear stale in-memory state cleanly
      setUserProfile(null);
      setPortalSession(null);
      setVerifyState('idle');
      setTotpChallengePortal(null);
      setLoginSecurityNotice(null);
      lastVerifiedKeyRef.current = null;
    }
    prevAuthScopeRef.current = nextScope;
  }, [firebaseUser, activeAuthPortal]);

  // Signed-out deep-link capture & redirect to portal login route
  useEffect(() => {
    if (!authReady || firebaseUser || tenantCtxLoading || tenantCtx?.notFoundSlug) return;

    const baseAdminPath = buildTenantPrefixedPath('/admin', urlTenantSlug);
    const baseMerchantPath = buildTenantPrefixedPath('/login', urlTenantSlug);

    if (resolved.portal === 'admin' && !resolved.adminInviteToken) {
      const cleanPath = locationState.pathname.replace(/\/+$/, '') || '/';
      if (cleanPath !== baseAdminPath) {
        if (isSafePortalRedirectPath(cleanPath, 'admin')) {
          sessionStorage.setItem(ADMIN_NEXT_KEY, cleanPath);
        }
        navigateTo(baseAdminPath, true);
      }
    } else if (resolved.portal === 'merchant') {
      const cleanPath = locationState.pathname.replace(/\/+$/, '') || '/';
      if (cleanPath !== baseMerchantPath) {
        if (isSafePortalRedirectPath(cleanPath, 'merchant')) {
          sessionStorage.setItem(MERCHANT_NEXT_KEY, cleanPath + locationState.search);
        }
        navigateTo(baseMerchantPath, true);
      }
    }
  }, [
    authReady,
    firebaseUser,
    tenantCtxLoading,
    tenantCtx?.notFoundSlug,
    urlTenantSlug,
    resolved.portal,
    resolved.adminInviteToken,
    locationState.pathname,
    locationState.search,
    navigateTo,
  ]);

  // (Guest plan checkout routes /checkout/:planId render PublicPlanCheckoutPage directly — no login redirect)

  // Authenticated profile subscription (never clobber an already-bootstrapped profile with transient null)
  useEffect(() => {
    if (!authReady || !firebaseUser) return;
    setProfileLoading(true);
    const uid = firebaseUser.uid;
    const unsubProfile = subscribeUserProfile(
      uid,
      (profile) => {
        if (profile) {
          setUserProfile(profile);
        } else {
          setUserProfile((prev) => (prev && prev.uid === uid ? prev : null));
        }
        setProfileLoading(false);
      },
      () => {
        setProfileLoading(false);
      }
    );
    return unsubProfile;
  }, [authReady, firebaseUser]);

  // Strict server-side portal gate verification (Zero-flash before mounting either shell, 15s timeout)
  const firebaseUid = firebaseUser?.uid ?? null;
  useEffect(() => {
    const activeUser = firebaseUserRef.current;
    if (!authReady || !firebaseUid || !activeUser || tenantCtxLoading || tenantCtx?.notFoundSlug) {
      return;
    }
    if (resolved.adminInviteToken || resolved.portal === 'setup') return;

    const verificationKey = `${firebaseUid}:${resolved.portal}:${resolvedTenantId || 'platform'}`;
    if (
      verifyStateRef.current === 'verified' &&
      portalSessionUidRef.current === firebaseUid &&
      lastVerifiedKeyRef.current === verificationKey
    ) {
      return;
    }

    let cancelled = false;
    setVerifyState('checking');
    setPortalSession(null);

    const runVerification = async () => {
      try {
        const curLang = languageRef.current;
        const shouldBootstrap =
          resolved.portal === 'merchant' ||
          (!resolvedTenantId && isEmailInSuperAdminList(activeUser.email, SUPER_ADMIN_EMAILS));

        if (resolved.portal === 'merchant') {
          const outcome = await withAuthTimeout(
            verifyMerchantSessionWithResilience<UserProfile, PortalSessionStatus>({
              bootstrapProfile: async () => {
                const prof = await ensureOrBootstrapUserProfile(activeUser);
                if (!cancelled && prof) {
                  setUserProfile(prof);
                  setProfileLoading(false);
                }
                return prof;
              },
              fetchPortalSession: () => fetchPortalSessionStatus(false, 'merchant'),
              getStoredSessionId: () => getStoredSessionId('merchant'),
              clearStoredSessionId: () => setStoredSessionId('', 'merchant'),
              hasFreshAuthIntent: pendingMerchantAuthIntentRef.current !== null,
              onBootstrapWarning: (bootstrapErr) => {
                console.warn('Non-fatal merchant profile bootstrap failure:', bootstrapErr);
                if (!cancelled) {
                  setProfileLoading(false);
                }
              },
            }),
            AUTH_FLOW_TIMEOUT_MS,
            curLang
          );
          if (cancelled) return;

          if (outcome.status === 'rejected') {
            const rejectedMsg =
              curLang === 'en'
                ? outcome.messageEn || outcome.messageBn || 'Could not sign in to merchant portal.'
                : outcome.messageBn || outcome.messageEn || 'মার্চেন্ট পোর্টালে লগইন করা যায়নি।';
            if (activeUser.email) setRememberedMerchantEmail(activeUser.email);
            setMerchantExternalError(rejectedMsg);
            showAuthToastRef.current('error', rejectedMsg);
            pendingMerchantAuthIntentRef.current = null;
            lastVerifiedKeyRef.current = null;
            setVerifyState('rejected');
            await logoutAccount('merchant').catch(() => {});
            return;
          }

          const status = outcome.portalSession!;
          if (!outcome.profile) {
            setUserProfile((prev) =>
              prev && prev.uid === activeUser.uid
                ? prev
                : buildFallbackMerchantProfile(activeUser, undefined, null, resolvedTenantId)
            );
            setProfileLoading(false);
          }

          let needsTotp = Boolean(status.totpRequired);
          const sessionKey = `merchant:${activeUser.uid}:${resolvedTenantId || 'platform'}`;
          if (registeredSessionKeyRef.current !== sessionKey) {
            registeredSessionKeyRef.current = sessionKey;
            try {
              const rec = await withAuthTimeout(recordLoginSuccessApi('merchant'), 5_000, curLang);
              if (rec.previousFailedCount > 0 && rec.noticeBn) {
                setLoginSecurityNotice(curLang === 'en' ? rec.noticeEn || rec.noticeBn : rec.noticeBn);
              }
              if (rec.totpRequired) needsTotp = true;
            } catch {
              // Non-fatal
            }
          }

          lastVerifiedKeyRef.current = verificationKey;
          setMerchantExternalError(null);
          setPortalSession(status);
          setTotpChallengePortal(needsTotp ? 'merchant' : null);
          setVerifyState('verified');

          // Sync Google/Password providers, handle verified email transfer & duplicate merge, and auto-claim any paid_unclaimed payments
          void syncAccountProvidersApi('merchant').catch(() => {});
          void autoClaimUnclaimedPaymentsApi('merchant')
            .then((claimRes) => {
              if (!cancelled && claimRes.claimedCount > 0 && claimRes.messageBn) {
                showAuthToastRef.current('success', claimRes.messageBn);
              }
            })
            .catch(() => {});

          const savedNext = sessionStorage.getItem(MERCHANT_NEXT_KEY);
          const urlPlan = new URLSearchParams(window.location.search).get('plan');
          if (savedNext) {
            sessionStorage.removeItem(MERCHANT_NEXT_KEY);
            if (isSafePortalRedirectPath(savedNext, 'merchant')) {
              navigateToRef.current(savedNext, true);
            }
          } else if (urlPlan && urlPlan.trim()) {
            navigateToRef.current(
              buildTenantPrefixedPath(
                `/login/plans?plan=${encodeURIComponent(urlPlan.trim())}`,
                urlTenantSlug
              ),
              true
            );
          } else if (window.location.search.includes('mode=')) {
            navigateToRef.current(buildTenantPrefixedPath('/login', urlTenantSlug), true);
          }
          return;
        }

        const verifyPromise = (async () => {
          let bootstrapped: UserProfile | null = null;
          if (shouldBootstrap) {
            bootstrapped = await ensureOrBootstrapUserProfile(activeUser);
            if (!cancelled && bootstrapped) {
              setUserProfile(bootstrapped);
              setProfileLoading(false);
            }
          }

          const status = await fetchPortalSessionStatus(false, activeAuthPortal);
          return { bootstrapped, status };
        })();

        const { status } = await withAuthTimeout(verifyPromise, AUTH_FLOW_TIMEOUT_MS, curLang);
        if (cancelled) return;

        if (status.sessionRevoked || status.sessionIdleExpired) {
          const revokedMsg = status.sessionIdleExpired
            ? curLang === 'en'
              ? 'Your session expired due to inactivity. Please log in again.'
              : 'দীর্ঘ সময় নিষ্ক্রিয় থাকায় আপনার সেশনের মেয়াদ শেষ হয়েছে। অনুগ্রহ করে আবার লগইন করুন।'
            : curLang === 'en'
              ? 'Your session has been revoked. Please log in again.'
              : 'আপনার সেশন বাতিল করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।';
          if (resolved.portal === 'admin') {
            setAdminExternalError(revokedMsg);
            await logAdminPortalAuthAttempt({
              outcome: 'rejected',
              email: activeUser.email || undefined,
              reasonBn: status.sessionIdleExpired
                ? 'দীর্ঘ সময় নিষ্ক্রিয় থাকায় সেশনের মেয়াদ শেষ হয়েছে।'
                : 'সেশন বাতিল করা হয়েছে।',
            });
          }
          lastVerifiedKeyRef.current = null;
          setVerifyState('rejected');
          await logoutAccount(activeAuthPortal).catch(() => {});
          return;
        }

        if (resolved.portal === 'admin') {
          if (!status.adminAllowed) {
            const rejectedBn =
              status.adminRejectedReasonBn || 'এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই';
            const rejectedEn =
              status.adminRejectedReasonEn || 'This account does not have admin permission.';
            setAdminRejectedReason({ bn: rejectedBn, en: rejectedEn });
            lastVerifiedKeyRef.current = null;
            setVerifyState('rejected');
            await logAdminPortalAuthAttempt({
              outcome: 'rejected',
              email: activeUser.email || undefined,
              reasonBn: rejectedBn,
            });
            await logoutAccount('admin').catch(() => {});
            return;
          }

          let needsTotp = Boolean(status.totpRequired);
          const sessionKey = `admin:${activeUser.uid}:${resolvedTenantId || 'platform'}`;
          if (registeredSessionKeyRef.current !== sessionKey) {
            registeredSessionKeyRef.current = sessionKey;
            try {
              const rec = await withAuthTimeout(recordLoginSuccessApi('admin'), 5_000, curLang);
              if (rec.previousFailedCount > 0 && rec.noticeBn) {
                setLoginSecurityNotice(curLang === 'en' ? rec.noticeEn || rec.noticeBn : rec.noticeBn);
              }
              if (rec.totpRequired) needsTotp = true;
            } catch {
              // Non-fatal
            }
          }

          if (loggedAdminSuccessUidRef.current !== activeUser.uid) {
            loggedAdminSuccessUidRef.current = activeUser.uid;
            void logAdminPortalAuthAttempt({
              outcome: 'success',
              email: activeUser.email || undefined,
            });
          }

          lastVerifiedKeyRef.current = verificationKey;
          setAdminRejectedReason(null);
          setAdminExternalError(null);
          setPortalSession(status);
          setTotpChallengePortal(needsTotp ? 'admin' : null);
          setVerifyState('verified');

          const savedNext = sessionStorage.getItem(ADMIN_NEXT_KEY);
          if (savedNext) {
            sessionStorage.removeItem(ADMIN_NEXT_KEY);
            if (isSafePortalRedirectPath(savedNext, 'admin')) {
              navigateToRef.current(savedNext, true);
            }
          }
          return;
        }

        lastVerifiedKeyRef.current = verificationKey;
        setPortalSession(status);
        setVerifyState('verified');
      } catch (err) {
        if (cancelled) return;
        const curLang = languageRef.current;
        const isApiDown = err instanceof ApiUnavailableError;
        lastVerifiedKeyRef.current = null;
        if (resolved.portal === 'admin') {
          if (isApiDown) {
            setAdminExternalError(getFriendlyApiErrorMessage(curLang));
            setAdminRejectedReason(null);
          } else {
            const mappedAdmin = mapPortalAuthError(err, curLang);
            setAdminRejectedReason({
              bn: mappedAdmin || 'এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই',
              en: mappedAdmin || 'This account does not have admin permission.',
            });
          }
          setVerifyState('rejected');
          await logoutAccount('admin').catch(() => {});
        } else if (resolved.portal === 'merchant') {
          const merchantErrMsg = mapPortalAuthError(err, curLang);
          if (activeUser.email) setRememberedMerchantEmail(activeUser.email);
          setMerchantExternalError(merchantErrMsg);
          showAuthToastRef.current('error', merchantErrMsg);
          pendingMerchantAuthIntentRef.current = null;
          setVerifyState('rejected');
          await logoutAccount('merchant').catch(() => {});
        } else {
          setVerifyState('verified');
        }
      }
    };

    void runVerification();
    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    firebaseUid,
    tenantCtxLoading,
    tenantCtx?.notFoundSlug,
    resolvedTenantId,
    urlTenantSlug,
    resolved.portal,
    resolved.adminInviteToken,
  ]);

  // Fire login/register success toast ONLY when the merchant dashboard actually renders
  useEffect(() => {
    const merchantDashboardVisible =
      resolved.portal === 'merchant' &&
      Boolean(firebaseUser) &&
      verifyState === 'verified' &&
      Boolean(portalSession?.merchantAllowed) &&
      totpChallengePortal !== 'merchant';

    if (!merchantDashboardVisible) return;
    const intent = pendingMerchantAuthIntentRef.current;
    if (!intent) return;
    pendingMerchantAuthIntentRef.current = null;
    const curLang = languageRef.current;
    if (intent === 'register') {
      showAuthToastRef.current(
        'success',
        curLang === 'en'
          ? 'Account created successfully! Welcome to your dashboard.'
          : 'অ্যাকাউন্ট সফলভাবে তৈরি হয়েছে! ড্যাশবোর্ডে স্বাগতম।'
      );
    } else if (intent === 'login' || intent === 'google') {
      showAuthToastRef.current(
        'success',
        curLang === 'en' ? 'Signed in successfully!' : 'লগইন সফল হয়েছে!'
      );
    }
  }, [
    resolved.portal,
    firebaseUser,
    verifyState,
    portalSession?.merchantAllowed,
    totpChallengePortal,
  ]);

  // Strip ?mode=login|register|reset when already verified in merchant dashboard (preserving any ?plan=)
  useEffect(() => {
    if (
      resolved.portal === 'merchant' &&
      verifyState === 'verified' &&
      portalSession?.merchantAllowed &&
      locationState.search.includes('mode=')
    ) {
      const urlPlan = new URLSearchParams(locationState.search).get('plan');
      if (urlPlan && urlPlan.trim()) {
        navigateToRef.current(
          buildTenantPrefixedPath(
            `/login/plans?plan=${encodeURIComponent(urlPlan.trim())}`,
            urlTenantSlug
          ),
          true
        );
      } else {
        navigateToRef.current(buildTenantPrefixedPath('/login', urlTenantSlug), true);
      }
    }
  }, [
    resolved.portal,
    verifyState,
    portalSession?.merchantAllowed,
    locationState.search,
    urlTenantSlug,
  ]);

  // Immediate in-tab force logout whenever any API response returns 401 SESSION_REVOKED
  useEffect(() => {
    if (!firebaseUser || verifyState !== 'verified') return;
    if (resolved.portal !== 'admin' && resolved.portal !== 'merchant') return;
    const targetPortal: AuthPortalScope = resolved.portal;
    let handled = false;
    const onRevoked = (ev: Event) => {
      if (handled) return;
      handled = true;
      const detail = (ev as CustomEvent<{ messageBn?: string; messageEn?: string }>).detail;
      const isEn = languageRef.current === 'en';
      const msg = isEn
        ? detail?.messageEn || 'This device session has been revoked. Please log in again.'
        : detail?.messageBn || 'এই ডিভাইসের সেশন বাতিল করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।';
      if (targetPortal === 'admin') {
        setAdminExternalError(msg);
      } else {
        setMerchantExternalError(msg);
        showAuthToastRef.current('error', msg);
      }
      void logoutAccount(targetPortal).catch(() => {});
    };
    window.addEventListener(SESSION_REVOKED_WINDOW_EVENT, onRevoked);
    return () => window.removeEventListener(SESSION_REVOKED_WINDOW_EVENT, onRevoked);
  }, [firebaseUser, verifyState, resolved.portal]);

  // Periodic active-session heartbeat to enforce idle timeouts & remote revocations
  useEffect(() => {
    if (!firebaseUser || verifyState !== 'verified') return;
    if (resolved.portal !== 'admin' && resolved.portal !== 'merchant') return;
    const targetPortal: AuthPortalScope = resolved.portal;
    const timer = setInterval(() => {
      if (!navigator.onLine) return;
      void heartbeatSessionApi(targetPortal).then(async (res) => {
        if (res.revoked || res.idleExpired) {
          const isEn = languageRef.current === 'en';
          const msg = res.idleExpired
            ? isEn
              ? 'Your session expired due to inactivity. Please log in again.'
              : 'দীর্ঘ সময় নিষ্ক্রিয় থাকায় আপনার সেশনের মেয়াদ শেষ হয়েছে। অনুগ্রহ করে আবার লগইন করুন।'
            : isEn
              ? 'This device session has been revoked. Please log in again.'
              : 'এই ডিভাইসের সেশন বাতিল করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।';
          if (targetPortal === 'admin') {
            setAdminExternalError(msg);
          } else {
            setMerchantExternalError(msg);
            showAuthToastRef.current('error', msg);
          }
          await logoutAccount(targetPortal).catch(() => {});
        }
      });
    }, 3 * 60_000);
    return () => clearInterval(timer);
  }, [firebaseUser, verifyState, resolved.portal]);

  // Clear stale rejection notices when switching away from a portal
  useEffect(() => {
    if (resolved.portal !== 'admin' && adminRejectedReason) {
      setAdminRejectedReason(null);
    }
    if (resolved.portal !== 'merchant' && merchantExternalError) {
      setMerchantExternalError(null);
    }
  }, [resolved.portal, adminRejectedReason, merchantExternalError]);

  const scopeKey = `${effectiveTenantId || 'platform'}_${resolved.portal}_${firebaseUser?.uid ?? 'anon'}`;

  const registrationBlockedReason =
    tenantCtx?.isTenant && tenantCtx?.lifecycle && !tenantCtx.lifecycle.allowNewRegistrations
      ? tenantCtx.lifecycle.bannerBn ||
        tr(
          'এই মুহূর্তে এই প্রোভাইডারে নতুন অ্যাকাউন্ট খোলা বন্ধ আছে।',
          'New account registration is currently disabled for this provider.'
        )
      : null;

  const renderContent = () => {
    if (tenantCtxLoading) {
      return (
        <div className="min-h-screen flex flex-col items-center justify-center gap-3 bg-[#FAF6F0] text-[#5A6A65]">
          <BrandWordmark size="lg" />
          <p className="text-sm font-medium">{tr('লোড হচ্ছে...', 'Loading...')}</p>
        </div>
      );
    }

    if (tenantCtx?.notFoundSlug) {
      return (
        <div
          className="min-h-screen flex flex-col items-center justify-center gap-4 bg-[#FAF6F0] text-[#1A2421] px-4 text-center"
          data-testid="tenant-not-found-page"
        >
          <BrandWordmark size="lg" />
          <div className="card-surface p-6 max-w-md space-y-3 border border-[#E8E2D9]">
            <h1 className="text-xl font-bold">
              {tr('প্রোভাইডার সাইটটি পাওয়া যায়নি', 'Provider site not found')}
            </h1>
            <p className="text-sm text-[#5A6A65]">
              {tr(
                'এই লিংকটির কোনো সক্রিয় প্রোভাইডার অ্যাকাউন্ট নেই। সঠিক লিংক যাচাই করুন অথবা মূল সাইটে ফিরে যান।',
                'No active provider exists at this link. Please check the URL or return to the main site.'
              )}
            </p>
            <button
              type="button"
              onClick={() => navigateTo('/', true)}
              className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
            >
              {tr('মূল পেজে যান', 'Go to Main Site')}
            </button>
          </div>
        </div>
      );
    }

    // 0. Guided Provider Setup Wizard (/setup/:token)
    if (resolved.portal === 'setup' && resolved.setupToken) {
      return <TenantSetupWizardPage token={resolved.setupToken} />;
    }

    // 0b. Unconfigured tenant Coming Soon gate (public & merchant routes only — admin & setup stay accessible)
    if (tenantCtx?.isTenant && tenantCtx?.comingSoon && resolved.portal !== 'admin') {
      return (
        <div
          className="min-h-screen flex flex-col items-center justify-center gap-4 bg-[#FAF6F0] text-[#1A2421] px-4 text-center"
          data-testid="tenant-coming-soon-page"
        >
          <BrandWordmark size="lg" />
          <div className="card-surface p-6 sm:p-8 max-w-md space-y-3 border border-[#E8E2D9]">
            <h1 className="text-xl font-bold">
              {tr('সাইটটি শীঘ্রই চালু হচ্ছে', 'Coming Soon')}
            </h1>
            <p className="text-sm text-[#5A6A65] leading-relaxed">
              {tr(
                `${branding.brandName} বর্তমানে প্রাথমিক সেটআপের অধীনে রয়েছে। সেটআপ সম্পন্ন হলেই এখানে সেবা শুরু হবে।`,
                `${branding.brandName} is currently completing initial setup and will launch shortly.`
              )}
            </p>
            <div className="pt-2">
              <button
                type="button"
                onClick={() => navigateTo(buildTenantPrefixedPath('/admin', urlTenantSlug))}
                className="min-h-[40px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-xs font-semibold text-[#2A3A35] hover:bg-[#FAF6F0] cursor-pointer"
              >
                {tr('প্রোভাইডার অ্যাডমিন লগইন', 'Provider Admin Login')}
              </button>
            </div>
          </div>
        </div>
      );
    }

    // 1. Public Status Page (/status) & Developer Docs (/docs)
    if (resolved.portal === 'status') {
      return (
        <PublicStatusPage
          onNavigateHome={() => navigateTo(buildTenantPrefixedPath('/', urlTenantSlug))}
        />
      );
    }

    if (resolved.portal === 'docs') {
      return (
        <DeveloperDocsPage
          onNavigateHome={() => navigateTo(buildTenantPrefixedPath('/', urlTenantSlug))}
          onOpenPortal={(mode) => {
            if (mode === 'register' && edition.mode !== 'single_user' && !registrationBlockedReason) {
              navigateTo(buildTenantPrefixedPath('/login?mode=register', urlTenantSlug));
            } else {
              navigateTo(buildTenantPrefixedPath('/login', urlTenantSlug));
            }
          }}
          onTryInSandbox={(endpointId) => {
            navigateTo(
              buildTenantPrefixedPath(
                `/login/playground?endpoint=${encodeURIComponent(endpointId)}`,
                urlTenantSlug
              )
            );
          }}
        />
      );
    }

    if (resolved.portal === 'not_found') {
      return (
        <NotFoundPage
          pathname={locationState.pathname}
          onNavigateHome={() => navigateTo(buildTenantPrefixedPath('/', urlTenantSlug))}
          onNavigateDocs={() => navigateTo(buildTenantPrefixedPath('/docs', urlTenantSlug))}
          onNavigateStatus={() => navigateTo(buildTenantPrefixedPath('/status', urlTenantSlug))}
        />
      );
    }

    // 1a. Public Recharge Page (/recharge/:token)
    if (resolved.portal === 'recharge' && resolved.rechargeToken) {
      return (
        <PublicRechargePage
          token={resolved.rechargeToken}
          maintenance={maintenance}
          onNotifyToast={showAuthToast}
        />
      );
    }

    // 1a-ii. Public Guest Plan Checkout (/checkout/:planId or /checkout/return)
    if (resolved.portal === 'checkout') {
      return (
        <PublicPlanCheckoutPage
          planId={resolved.checkoutPlanId}
          plans={plans}
          plansLoading={plansLoading}
          initialReturnRef={resolved.paymentReturnRef}
          initialReturnStatus={resolved.paymentReturnStatus}
          currentUserEmail={firebaseUser?.email ?? userProfile?.email ?? null}
          currentUserName={userProfile?.name ?? firebaseUser?.displayName ?? null}
          currentUserPhone={userProfile?.phone ?? null}
          isMerchantSignedIn={Boolean(firebaseUser && userProfile?.role === 'customer')}
          supportPhone={publicSettings.contactPhone || branding.supportPhone || null}
          supportEmail={publicSettings.contactEmail || branding.supportEmail || null}
          onNavigateHome={() => navigateTo(buildTenantPrefixedPath('/', urlTenantSlug))}
          onNavigatePlans={() => {
            navigateTo(buildTenantPrefixedPath('/', urlTenantSlug));
            setTimeout(() => {
              document.getElementById('plans')?.scrollIntoView({ behavior: 'smooth' });
            }, 80);
          }}
          onNavigateMerchantPlans={() =>
            navigateTo(buildTenantPrefixedPath('/login/plans', urlTenantSlug))
          }
          onNavigateMerchantRecharge={() =>
            navigateTo(buildTenantPrefixedPath('/login/recharge', urlTenantSlug))
          }
          onNavigateClaim={() => navigateTo(buildTenantPrefixedPath('/claim', urlTenantSlug))}
          onOpenLogin={() => navigateTo(buildTenantPrefixedPath('/login', urlTenantSlug))}
          onNotifyToast={showAuthToast}
          onCompleteToDashboard={(toastMsg) => {
            if (toastMsg) showAuthToast('success', toastMsg);
            navigateTo(buildTenantPrefixedPath('/login', urlTenantSlug), true);
          }}
        />
      );
    }

    // 1a-iii. Public Paid-But-Unclaimed Payment Recovery (/claim)
    if (resolved.portal === 'claim') {
      return (
        <PublicClaimPaymentPage
          onNavigateHome={() => navigateTo(buildTenantPrefixedPath('/', urlTenantSlug))}
          onOpenLogin={() => navigateTo(buildTenantPrefixedPath('/login', urlTenantSlug))}
          onClaimCompleteToDashboard={(toastMsg) => {
            showAuthToast('success', toastMsg);
            navigateTo(buildTenantPrefixedPath('/login', urlTenantSlug), true);
          }}
        />
      );
    }

    // 1b. Admin Staff Invite Acceptance Page (/admin/invite/:token)
    if (resolved.adminInviteToken) {
      return (
        <AdminInviteAcceptPage
          token={resolved.adminInviteToken}
          onAccepted={() => navigateTo(buildTenantPrefixedPath('/admin', urlTenantSlug), true)}
          onGoToAdminLogin={() => navigateTo(buildTenantPrefixedPath('/admin', urlTenantSlug), true)}
        />
      );
    }

    // 2. Neutral loading state while checking auth / server portal session (ZERO flash)
    const waitingForProfile =
      verifyState !== 'rejected' &&
      (resolved.portal === 'merchant'
        ? verifyState !== 'verified' && profileLoading && !userProfile
        : resolved.portal === 'admin'
          ? !(verifyState === 'verified' && portalSession?.adminAllowed) &&
            profileLoading &&
            !userProfile
          : false);

    const needsAuthGate =
      !authReady ||
      (Boolean(firebaseUser) &&
        (resolved.portal === 'admin' || resolved.portal === 'merchant') &&
        (verifyState === 'idle' || verifyState === 'checking' || waitingForProfile));

    if (needsAuthGate) {
      return (
        <div
          className={`min-h-screen flex flex-col items-center justify-center gap-3 ${
            resolved.portal === 'admin'
              ? 'bg-[#0B564A] text-white'
              : 'bg-[#FAF6F0] text-[#5A6A65]'
          }`}
        >
          {resolved.portal !== 'admin' && <BrandWordmark size="lg" />}
          <p className="text-sm font-medium">{tr('যাচাই করা হচ্ছে...', 'Verifying...')}</p>
        </div>
      );
    }

    // 3. Dedicated Admin Portal (/admin and /admin/*)
    if (resolved.portal === 'admin') {
      if (adminRejectedReason) {
        return (
          <AdminRejectedScreen
            reasonBn={adminRejectedReason.bn}
            reasonEn={adminRejectedReason.en}
            onGoToMerchantLogin={() => {
              setAdminRejectedReason(null);
              navigateTo(buildTenantPrefixedPath('/login', urlTenantSlug));
            }}
            onBackToAdminLogin={() => {
              setAdminRejectedReason(null);
              setAdminExternalError(null);
            }}
          />
        );
      }

      if (!firebaseUser) {
        return (
          <AdminAuthPage
            initialMode={resolved.authMode === 'reset' ? 'reset' : 'login'}
            externalError={adminExternalError}
            onClearExternalError={() => setAdminExternalError(null)}
            onSyncModeUrl={(mode) => {
              navigateTo(
                buildTenantPrefixedPath(mode === 'reset' ? '/admin?mode=reset' : '/admin', urlTenantSlug),
                true
              );
            }}
          />
        );
      }

      if (verifyState === 'verified' && portalSession?.adminAllowed) {
        if (totpChallengePortal === 'admin') {
          return (
            <TotpChallengeScreen
              portal="admin"
              email={firebaseUser.email || ''}
              onVerified={() => setTotpChallengePortal(null)}
              onCancelSignOut={() => {
                void logoutAccount('admin').finally(() => {
                  setTotpChallengePortal(null);
                  navigateTo(buildTenantPrefixedPath('/admin', urlTenantSlug), true);
                });
              }}
            />
          );
        }

        const effectiveAdminUser: UserProfile = userProfile ?? {
          uid: firebaseUser.uid,
          name: portalSession.staffName || firebaseUser.displayName || 'অ্যাডমিন স্টাফ',
          email: firebaseUser.email || '',
          role: 'super_admin',
          isActive: true,
          planId: null,
          planName: null,
          smsBalance: 0,
          totalCreditsGiven: 0,
          totalSent: 0,
          totalPending: 0,
          createdAt: null,
          updatedAt: null,
        };

        return (
          <AdminPanel
            key={`admin:${effectiveAdminUser.uid}`}
            adminUser={effectiveAdminUser}
            portalSession={portalSession}
            plans={plans}
            plansLoading={plansLoading}
            publicSettings={publicSettings}
            publicSiteContent={publicSiteContent}
            initialTab={resolved.adminTab}
            loginSecurityNotice={loginSecurityNotice}
            onDismissLoginSecurityNotice={() => setLoginSecurityNotice(null)}
            onNavigateTab={(tab: AdminTabId) => navigateTo(buildAdminTabPath(tab, urlTenantSlug))}
            onAfterSignOut={() => {
              sessionStorage.removeItem(ADMIN_NEXT_KEY);
              navigateTo(buildTenantPrefixedPath('/admin', urlTenantSlug), true);
            }}
          />
        );
      }

      return (
        <AdminRejectedScreen
          reasonBn="এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই"
          reasonEn="This account does not have admin permission."
          onGoToMerchantLogin={() => {
            setAdminRejectedReason(null);
            navigateTo(buildTenantPrefixedPath('/login', urlTenantSlug));
          }}
          onBackToAdminLogin={() => {
            setAdminRejectedReason(null);
            setAdminExternalError(null);
          }}
        />
      );
    }

    // 4. Dedicated Merchant Portal (/login and /login/*)
    if (resolved.portal === 'merchant') {
      const pendingPlanParam = new URLSearchParams(locationState.search).get('plan');
      const syncMerchantAuthModeUrl = (mode: 'login' | 'register' | 'reset') => {
        const planQs =
          pendingPlanParam && pendingPlanParam.trim()
            ? `plan=${encodeURIComponent(pendingPlanParam.trim())}`
            : '';
        const target =
          mode === 'register'
            ? `/login?mode=register${planQs ? `&${planQs}` : ''}`
            : mode === 'reset'
              ? `/login?mode=reset${planQs ? `&${planQs}` : ''}`
              : `/login${planQs ? `?${planQs}` : ''}`;
        navigateTo(buildTenantPrefixedPath(target, urlTenantSlug), true);
      };

      if (!firebaseUser) {
        return (
          <MerchantAuthPage
            initialMode={resolved.authMode}
            initialEmail={rememberedMerchantEmail}
            externalError={merchantExternalError}
            registrationBlockedReason={registrationBlockedReason}
            publicSiteContent={publicSiteContent}
            pendingPlanId={pendingPlanParam}
            onClearExternalError={() => setMerchantExternalError(null)}
            onRememberEmail={(em) => setRememberedMerchantEmail(em)}
            onNotifyToast={showAuthToast}
            onBeginAuthIntent={(intent) => {
              pendingMerchantAuthIntentRef.current = intent;
            }}
            onNavigateHome={() => navigateTo(buildTenantPrefixedPath('/', urlTenantSlug))}
            onNavigateClaim={() => navigateTo(buildTenantPrefixedPath('/claim', urlTenantSlug))}
            onSyncModeUrl={syncMerchantAuthModeUrl}
          />
        );
      }

      if (verifyState === 'verified' && portalSession?.merchantAllowed) {
        const effectiveMerchantUser: UserProfile =
          userProfile ??
          buildFallbackMerchantProfile(firebaseUser, undefined, null, effectiveTenantId);

        if (totpChallengePortal === 'merchant') {
          return (
            <TotpChallengeScreen
              portal="merchant"
              email={firebaseUser.email || effectiveMerchantUser.email}
              onVerified={() => setTotpChallengePortal(null)}
              onCancelSignOut={() => {
                void logoutAccount('merchant').finally(() => {
                  setTotpChallengePortal(null);
                  navigateTo(buildTenantPrefixedPath('/login', urlTenantSlug), true);
                });
              }}
            />
          );
        }

        return (
          <CustomerPanel
            key={`merchant:${effectiveMerchantUser.uid}`}
            user={effectiveMerchantUser}
            plans={plans}
            plansLoading={plansLoading}
            maintenance={maintenance}
            loginSecurityNotice={loginSecurityNotice}
            onDismissLoginSecurityNotice={() => setLoginSecurityNotice(null)}
            initialTab={resolved.merchantTab}
            initialApiSubTab={resolved.merchantApiSubTab}
            initialPlanId={
              resolved.merchantTab === 'plans' ? pendingPlanParam : null
            }
            onClearInitialPlan={() => {
              navigateTo(buildMerchantTabPath('plans', urlTenantSlug), true);
            }}
            onNavigateTab={(tab: MerchantTabId) => {
              const next = buildMerchantTabPath(tab, urlTenantSlug);
              const search = resolved.paymentReturnRef ? locationState.search : '';
              navigateTo(next + search);
            }}
            onBackHome={() => navigateTo(buildTenantPrefixedPath('/', urlTenantSlug))}
            onNotifyToast={showAuthToast}
            onAfterSignOut={() => {
              sessionStorage.removeItem(MERCHANT_NEXT_KEY);
              navigateTo(buildTenantPrefixedPath('/login', urlTenantSlug), true);
            }}
          />
        );
      }

      const fallbackRejectedError =
        merchantExternalError ||
        tr(
          'সেশন যাচাই করা যায়নি। অনুগ্রহ করে আবার লগইন করুন।',
          'Could not verify your session. Please log in again.'
        );

      return (
        <MerchantAuthPage
          initialMode={resolved.authMode}
          initialEmail={rememberedMerchantEmail || firebaseUser.email || ''}
          externalError={fallbackRejectedError}
          registrationBlockedReason={registrationBlockedReason}
          publicSiteContent={publicSiteContent}
          pendingPlanId={pendingPlanParam}
          onClearExternalError={() => setMerchantExternalError(null)}
          onRememberEmail={(em) => setRememberedMerchantEmail(em)}
          onNotifyToast={showAuthToast}
          onBeginAuthIntent={(intent) => {
            pendingMerchantAuthIntentRef.current = intent;
          }}
          onNavigateHome={() => navigateTo(buildTenantPrefixedPath('/', urlTenantSlug))}
          onNavigateClaim={() => navigateTo(buildTenantPrefixedPath('/claim', urlTenantSlug))}
          onSyncModeUrl={syncMerchantAuthModeUrl}
        />
      );
    }

    // 5. Public Landing & Policy Routes (/, /terms, /privacy, /refund)
    return (
      <LandingPage
        plans={plans}
        plansLoading={plansLoading}
        plansError={plansError}
        onRetryPlans={handleRetryPlans}
        publicSettings={publicSettings}
        publicSiteContent={publicSiteContent}
        maintenance={maintenance}
        currentUser={userProfile}
        initialLegalDoc={resolved.legalDoc}
        onOpenAuth={(mode) => {
          if (mode === 'register' && edition.mode !== 'single_user' && !registrationBlockedReason) {
            navigateTo(buildTenantPrefixedPath('/login?mode=register', urlTenantSlug));
          } else {
            navigateTo(buildTenantPrefixedPath('/login', urlTenantSlug));
          }
        }}
        onSelectPlan={(planId) => {
          navigateTo(buildTenantPrefixedPath(`/checkout/${encodeURIComponent(planId)}`, urlTenantSlug));
        }}
        onNavigateClaim={() => navigateTo(buildTenantPrefixedPath('/claim', urlTenantSlug))}
        onEnterPanel={() => navigateTo(buildTenantPrefixedPath('/login', urlTenantSlug))}
        onNavigateStatus={() => navigateTo(buildTenantPrefixedPath('/status', urlTenantSlug))}
        onNavigateDocs={() => navigateTo(buildTenantPrefixedPath('/docs', urlTenantSlug))}
      />
    );
  };

  return (
    <BrandContext.Provider
      value={{
        branding,
        edition,
        tenantId: effectiveTenantId,
        tenantSlug: urlTenantSlug,
        isTenant: Boolean(effectiveTenantId),
      }}
    >
      <OfflineProvider scopeKey={scopeKey}>
        {authToast && (
          <div
            role={authToast.kind === 'error' ? 'alert' : 'status'}
            aria-live="polite"
            data-testid="auth-toast"
            data-toast-kind={authToast.kind}
            className="fixed top-4 right-4 left-4 sm:left-auto sm:max-w-sm z-[70]"
          >
            <div
              className={`rounded-xl px-4 py-3 shadow-lg border flex items-start gap-2.5 text-sm font-medium leading-snug ${
                authToast.kind === 'success'
                  ? 'bg-[#0E6B5C] text-white border-[#0B564A]'
                  : 'bg-[#FDF2F2] text-[#9B1C1C] border-[#F5C6C6]'
              }`}
            >
              {authToast.kind === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#E9A426]" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#B42318]" />
              )}
              <span className="flex-1">{authToast.message}</span>
              <button
                type="button"
                onClick={() => setAuthToast(null)}
                aria-label={tr('বার্তা বন্ধ করুন', 'Dismiss message')}
                className={`p-0.5 rounded-md shrink-0 cursor-pointer ${
                  authToast.kind === 'success'
                    ? 'text-white/80 hover:text-white'
                    : 'text-[#9B1C1C]/70 hover:text-[#9B1C1C]'
                }`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
        <TestEnvironmentBar />
        {renderContent()}
      </OfflineProvider>
    </BrandContext.Provider>
  );
}

export default function App() {
  const [locationState, setLocationState] = useState(() => ({
    pathname: typeof window !== 'undefined' ? window.location.pathname : '/',
    search: typeof window !== 'undefined' ? window.location.search : '',
  }));

  const navigateTo = useCallback((to: string, replace: boolean = false) => {
    const url = new URL(to, window.location.origin);
    const nextPath = url.pathname + url.search;
    const currentPath = window.location.pathname + window.location.search;
    if (nextPath !== currentPath) {
      if (replace) {
        window.history.replaceState({}, '', nextPath);
      } else {
        window.history.pushState({}, '', nextPath);
      }
    }
    setLocationState({ pathname: url.pathname, search: url.search });
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setLocationState({
        pathname: window.location.pathname,
        search: window.location.search,
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const [merchantAuthReady, setMerchantAuthReady] = useState(false);
  const [merchantUser, setMerchantUser] = useState<User | null>(null);
  const [adminAuthReady, setAdminAuthReady] = useState(false);
  const [adminUser, setAdminUser] = useState<User | null>(null);

  useEffect(() => {
    const unsubMerchant = onAuthStateChanged(merchantAuth, (fbUser) => {
      setMerchantUser(fbUser);
      setMerchantAuthReady(true);
    });
    const unsubAdmin = onAuthStateChanged(adminAuth, (fbUser) => {
      setAdminUser(fbUser);
      setAdminAuthReady(true);
    });
    return () => {
      unsubMerchant();
      unsubAdmin();
    };
  }, []);

  // Register hardened Service Worker for PWA installability and offline shell fallback
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .catch(() => {
        // Non-fatal in environments that restrict Service Workers
      });
  }, []);

  const resolved = resolvePortalFromLocation(locationState.pathname, locationState.search);
  const activeAuthPortal: AuthPortalScope =
    resolved.portal === 'admin' || resolved.portal === 'setup' ? 'admin' : 'merchant';

  // Synchronously align the active portal auth/db context before rendering children
  setActiveAuthPortal(activeAuthPortal);

  const authReady = activeAuthPortal === 'admin' ? adminAuthReady : merchantAuthReady;
  const firebaseUser = activeAuthPortal === 'admin' ? adminUser : merchantUser;

  return (
    <ErrorBoundary>
      <PreferencesProvider uid={firebaseUser?.uid ?? null} portal={activeAuthPortal}>
        <SendXApp
          authReady={authReady}
          firebaseUser={firebaseUser}
          activeAuthPortal={activeAuthPortal}
          locationState={locationState}
          resolved={resolved}
          navigateTo={navigateTo}
        />
      </PreferencesProvider>
    </ErrorBoundary>
  );
}
