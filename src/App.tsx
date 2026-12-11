import React, { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  applyBrandCssVariables,
  BrandContext,
  DEFAULT_BRANDING_SETTINGS,
  DEFAULT_EDITION_SETTINGS,
  useBrand,
} from './components/BrandContext';
import { BrandWordmark } from './components/BrandWordmark';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LandingPage } from './components/LandingPage';
import { MerchantAuthPage } from './components/MerchantAuthPage';
import { PublicRechargePage } from './components/PublicRechargePage';
import { AdminAuthPage, AdminRejectedScreen } from './components/admin/AdminAuthPage';
import { AdminPanel } from './components/admin/AdminPanel';
import { CustomerPanel } from './components/customer/CustomerPanel';
import { DEFAULT_PUBLIC_SETTINGS, SUPER_ADMIN_EMAILS } from './config/appConfig';
import { auth } from './lib/firebase';
import {
  ensureOrBootstrapUserProfile,
  fetchPortalSessionStatus,
  logoutAccount,
  subscribeBrandingSettings,
  subscribeEditionSettings,
  subscribePlans,
  subscribePublicSettings,
  subscribePublicSiteContent,
  subscribeUserProfile,
  type PortalSessionStatus,
} from './services/firestoreService';
import type {
  BrandingSettings,
  EditionSettings,
  PlanRecord,
  PublicSettings,
  PublicSiteContent,
  UserProfile,
} from './types/models';
import {
  buildAdminTabPath,
  buildMerchantTabPath,
  isEmailInSuperAdminList,
  isSafePortalRedirectPath,
  resolvePortalFromLocation,
  type AdminTabId,
  type MerchantTabId,
} from './utils/portalRules';
import { DEFAULT_PUBLIC_SITE_CONTENT } from './utils/prompt05Rules';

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

function SendXApp() {
  const { edition } = useBrand();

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

  const resolved = resolvePortalFromLocation(locationState.pathname, locationState.search);

  // Dynamic noindex meta tag whenever inside /admin portal
  useEffect(() => {
    if (resolved.portal === 'admin') {
      upsertMetaTag('name', 'robots', 'noindex, nofollow');
    } else {
      removeMetaTag('name', 'robots');
    }
  }, [resolved.portal]);

  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);

  const [verifyState, setVerifyState] = useState<'idle' | 'checking' | 'verified' | 'rejected'>('idle');
  const [portalSession, setPortalSession] = useState<PortalSessionStatus | null>(null);
  const [adminRejectedReason, setAdminRejectedReason] = useState<string | null>(null);
  const [adminExternalError, setAdminExternalError] = useState<string | null>(null);
  const [merchantExternalError, setMerchantExternalError] = useState<string | null>(null);

  const [plans, setPlans] = useState<PlanRecord[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [publicSettings, setPublicSettings] = useState<PublicSettings>({
    ...DEFAULT_PUBLIC_SETTINGS,
  });
  const [publicSiteContent, setPublicSiteContent] = useState<PublicSiteContent>({
    ...DEFAULT_PUBLIC_SITE_CONTENT,
    updatedAt: null,
  });

  // Public subscriptions
  useEffect(() => {
    const unsubPlans = subscribePlans((items) => {
      setPlans(items);
      setPlansLoading(false);
    });
    const unsubPublic = subscribePublicSettings(setPublicSettings);
    const unsubCms = subscribePublicSiteContent(setPublicSiteContent);
    return () => {
      unsubPlans();
      unsubPublic();
      unsubCms();
    };
  }, []);

  // Auth listener
  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
      setFirebaseUser(fbUser);
      setAuthReady(true);
      if (!fbUser) {
        setUserProfile(null);
        setProfileLoading(false);
        setPortalSession(null);
        setVerifyState('idle');
      }
    });
    return unsubAuth;
  }, []);

  // Signed-out deep-link capture & redirect to portal login route
  useEffect(() => {
    if (!authReady || firebaseUser) return;

    if (resolved.portal === 'admin') {
      const cleanPath = locationState.pathname.replace(/\/+$/, '') || '/admin';
      if (cleanPath !== '/admin') {
        if (isSafePortalRedirectPath(cleanPath, 'admin')) {
          sessionStorage.setItem(ADMIN_NEXT_KEY, cleanPath);
        }
        navigateTo('/admin', true);
      }
    } else if (resolved.portal === 'merchant') {
      const cleanPath = locationState.pathname.replace(/\/+$/, '') || '/login';
      if (cleanPath !== '/login') {
        if (isSafePortalRedirectPath(cleanPath, 'merchant')) {
          sessionStorage.setItem(MERCHANT_NEXT_KEY, cleanPath + locationState.search);
        }
        navigateTo('/login', true);
      }
    }
  }, [authReady, firebaseUser, resolved.portal, locationState.pathname, locationState.search, navigateTo]);

  // Authenticated profile subscription (skipped if user is currently rejected on /admin)
  useEffect(() => {
    if (!authReady || !firebaseUser) return;
    setProfileLoading(true);
    const unsubProfile = subscribeUserProfile(firebaseUser.uid, (profile) => {
      setUserProfile(profile);
      setProfileLoading(false);
    });
    return unsubProfile;
  }, [authReady, firebaseUser]);

  // Strict server-side portal gate verification (Zero-flash before mounting either shell)
  useEffect(() => {
    if (!authReady || !firebaseUser) return;

    let cancelled = false;
    setVerifyState('checking');
    setPortalSession(null);

    const runVerification = async () => {
      try {
        const shouldBootstrap =
          resolved.portal === 'merchant' ||
          isEmailInSuperAdminList(firebaseUser.email, SUPER_ADMIN_EMAILS);

        if (shouldBootstrap) {
          await ensureOrBootstrapUserProfile(firebaseUser);
        }

        const status = await fetchPortalSessionStatus();
        if (cancelled) return;

        if (status.sessionRevoked) {
          const revokedMsg =
            'আপনার সেশন সব ডিভাইস থেকে লগআউট করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।';
          if (resolved.portal === 'admin') {
            setAdminExternalError(revokedMsg);
          } else if (resolved.portal === 'merchant') {
            setMerchantExternalError(revokedMsg);
          }
          await logoutAccount();
          return;
        }

        if (resolved.portal === 'admin') {
          if (!status.adminAllowed) {
            setAdminRejectedReason(
              status.adminRejectedReasonBn || 'এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই'
            );
            setVerifyState('rejected');
            await logoutAccount();
            return;
          }

          setAdminRejectedReason(null);
          setAdminExternalError(null);
          setPortalSession(status);
          setVerifyState('verified');

          const savedNext = sessionStorage.getItem(ADMIN_NEXT_KEY);
          if (savedNext) {
            sessionStorage.removeItem(ADMIN_NEXT_KEY);
            if (isSafePortalRedirectPath(savedNext, 'admin')) {
              navigateTo(savedNext, true);
            }
          }
          return;
        }

        if (resolved.portal === 'merchant') {
          if (!status.merchantAllowed) {
            setMerchantExternalError(
              status.merchantRejectedReasonBn ||
                'এই অ্যাকাউন্ট দিয়ে মার্চেন্ট পোর্টালে প্রবেশ করা যাবে না।'
            );
            setVerifyState('rejected');
            await logoutAccount();
            return;
          }

          setMerchantExternalError(null);
          setPortalSession(status);
          setVerifyState('verified');

          const savedNext = sessionStorage.getItem(MERCHANT_NEXT_KEY);
          if (savedNext) {
            sessionStorage.removeItem(MERCHANT_NEXT_KEY);
            if (isSafePortalRedirectPath(savedNext, 'merchant')) {
              navigateTo(savedNext, true);
            }
          } else if (resolved.authMode === 'login' && locationState.search.includes('mode=')) {
            navigateTo('/login', true);
          }
          return;
        }

        // Public portal while authenticated
        setPortalSession(status);
        setVerifyState('verified');
      } catch {
        if (cancelled) return;
        if (resolved.portal === 'admin') {
          setAdminRejectedReason('এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই');
          setVerifyState('rejected');
          await logoutAccount().catch(() => {});
        } else if (resolved.portal === 'merchant') {
          setMerchantExternalError('সেশন যাচাই করা যায়নি। অনুগ্রহ করে আবার লগইন করুন।');
          setVerifyState('rejected');
          await logoutAccount().catch(() => {});
        } else {
          setVerifyState('verified');
        }
      }
    };

    void runVerification();
    return () => {
      cancelled = true;
    };
  }, [authReady, firebaseUser, resolved.portal, navigateTo]);

  // Clear stale rejection notices when switching away from a portal
  useEffect(() => {
    if (resolved.portal !== 'admin' && adminRejectedReason) {
      setAdminRejectedReason(null);
    }
    if (resolved.portal !== 'merchant' && merchantExternalError) {
      setMerchantExternalError(null);
    }
  }, [resolved.portal, adminRejectedReason, merchantExternalError]);

  // 1. Public Recharge Page (/recharge/:token)
  if (resolved.portal === 'recharge' && resolved.rechargeToken) {
    return <PublicRechargePage token={resolved.rechargeToken} />;
  }

  // 2. Neutral loading state while checking auth / server portal session (ZERO flash)
  const needsAuthGate =
    !authReady ||
    (Boolean(firebaseUser) &&
      (resolved.portal === 'admin' || resolved.portal === 'merchant') &&
      (verifyState === 'idle' || verifyState === 'checking' || (profileLoading && !userProfile)));

  if (needsAuthGate) {
    return (
      <div
        className={`min-h-screen flex flex-col items-center justify-center gap-3 ${
          resolved.portal === 'admin' ? 'bg-[#0B564A] text-white' : 'bg-[#FAF6F0] text-[#5A6A65]'
        }`}
      >
        {resolved.portal !== 'admin' && <BrandWordmark size="lg" />}
        <p className="text-sm font-medium">যাচাই করা হচ্ছে...</p>
      </div>
    );
  }

  // 3. Dedicated Admin Portal (/admin and /admin/*)
  if (resolved.portal === 'admin') {
    if (adminRejectedReason) {
      return (
        <AdminRejectedScreen
          reasonBn={adminRejectedReason}
          onGoToMerchantLogin={() => {
            setAdminRejectedReason(null);
            navigateTo('/login');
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
            navigateTo(mode === 'reset' ? '/admin?mode=reset' : '/admin', true);
          }}
        />
      );
    }

    if (verifyState === 'verified' && portalSession?.adminAllowed && userProfile) {
      return (
        <AdminPanel
          adminUser={userProfile}
          plans={plans}
          plansLoading={plansLoading}
          publicSettings={publicSettings}
          publicSiteContent={publicSiteContent}
          initialTab={resolved.adminTab}
          onNavigateTab={(tab: AdminTabId) => navigateTo(buildAdminTabPath(tab))}
          onAfterSignOut={() => {
            sessionStorage.removeItem(ADMIN_NEXT_KEY);
            navigateTo('/admin', true);
          }}
        />
      );
    }

    return (
      <AdminRejectedScreen
        reasonBn="এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই"
        onGoToMerchantLogin={() => {
          setAdminRejectedReason(null);
          navigateTo('/login');
        }}
      />
    );
  }

  // 4. Dedicated Merchant Portal (/login and /login/*)
  if (resolved.portal === 'merchant') {
    if (!firebaseUser) {
      return (
        <MerchantAuthPage
          initialMode={resolved.authMode}
          externalError={merchantExternalError}
          onClearExternalError={() => setMerchantExternalError(null)}
          onNavigateHome={() => navigateTo('/')}
          onSyncModeUrl={(mode) => {
            const target =
              mode === 'register'
                ? '/login?mode=register'
                : mode === 'reset'
                  ? '/login?mode=reset'
                  : '/login';
            navigateTo(target, true);
          }}
        />
      );
    }

    if (verifyState === 'verified' && portalSession?.merchantAllowed && userProfile) {
      return (
        <CustomerPanel
          user={userProfile}
          plans={plans}
          plansLoading={plansLoading}
          initialTab={resolved.merchantTab}
          initialApiSubTab={resolved.merchantApiSubTab}
          onNavigateTab={(tab: MerchantTabId) => {
            const next = buildMerchantTabPath(tab);
            const search = resolved.paymentReturnRef ? locationState.search : '';
            navigateTo(next + search);
          }}
          onBackHome={() => navigateTo('/')}
          onAfterSignOut={() => {
            sessionStorage.removeItem(MERCHANT_NEXT_KEY);
            navigateTo('/login', true);
          }}
        />
      );
    }

    // Fallback during signout transition
    return (
      <MerchantAuthPage
        initialMode="login"
        externalError={merchantExternalError}
        onClearExternalError={() => setMerchantExternalError(null)}
        onNavigateHome={() => navigateTo('/')}
        onSyncModeUrl={(mode) =>
          navigateTo(mode === 'reset' ? '/login?mode=reset' : '/login', true)
        }
      />
    );
  }

  // 5. Public Landing & Policy Routes (/, /terms, /privacy, /refund)
  // Notice: ZERO /admin links anywhere; authenticated users clicking "ড্যাশবোর্ড" go ONLY to /login.
  return (
    <LandingPage
      plans={plans}
      plansLoading={plansLoading}
      publicSettings={publicSettings}
      publicSiteContent={publicSiteContent}
      currentUser={userProfile}
      initialLegalDoc={resolved.legalDoc}
      onOpenAuth={(mode) => {
        if (mode === 'register' && edition.mode !== 'single_user') {
          navigateTo('/login?mode=register');
        } else {
          navigateTo('/login');
        }
      }}
      onEnterPanel={() => navigateTo('/login')}
    />
  );
}

export default function App() {
  const [branding, setBranding] = useState<BrandingSettings>(DEFAULT_BRANDING_SETTINGS);
  const [edition, setEdition] = useState<EditionSettings>(DEFAULT_EDITION_SETTINGS);

  useEffect(() => {
    const unsubBrand = subscribeBrandingSettings(setBranding);
    const unsubEdition = subscribeEditionSettings(setEdition);
    return () => {
      unsubBrand();
      unsubEdition();
    };
  }, []);

  useEffect(() => {
    applyBrandCssVariables(branding);
    const resolvedTitle =
      branding.seoTitle?.trim() || `${branding.brandName} — বাংলাদেশের Bulk SMS ও OTP গেটওয়ে`;
    const resolvedDesc =
      branding.seoDescription?.trim() ||
      `${branding.brandName} — বাংলাদেশের ব্যবসা ও ওয়েবসাইটের জন্য Bulk SMS ও OTP API গেটওয়ে প্ল্যাটফর্ম।`;
    document.title = resolvedTitle;
    upsertMetaTag('name', 'description', resolvedDesc);
    upsertMetaTag('property', 'og:title', resolvedTitle);
    upsertMetaTag('property', 'og:description', resolvedDesc);
    if (branding.ogImageUrl?.trim()) {
      upsertMetaTag('property', 'og:image', branding.ogImageUrl.trim());
    }
  }, [branding]);

  return (
    <ErrorBoundary>
      <BrandContext.Provider value={{ branding, edition }}>
        <SendXApp />
      </BrandContext.Provider>
    </ErrorBoundary>
  );
}
