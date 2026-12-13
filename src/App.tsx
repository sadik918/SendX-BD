import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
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
import { MerchantAuthPage } from './components/MerchantAuthPage';
import { OfflineProvider } from './components/OfflineContext';
import { PreferencesProvider, usePreferences } from './components/PreferencesContext';
import { PublicRechargePage } from './components/PublicRechargePage';
import { PublicStatusPage } from './components/PublicStatusPage';
import { TotpChallengeScreen } from './components/TotpChallengeScreen';
import { AdminAuthPage, AdminRejectedScreen } from './components/admin/AdminAuthPage';
import { AdminInviteAcceptPage } from './components/admin/AdminInviteAcceptPage';
import { AdminPanel } from './components/admin/AdminPanel';
import { CustomerPanel } from './components/customer/CustomerPanel';
import { DEFAULT_PUBLIC_SETTINGS, SUPER_ADMIN_EMAILS } from './config/appConfig';
import { auth } from './lib/firebase';
import {
  ensureOrBootstrapUserProfile,
  fetchPortalSessionStatus,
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
  heartbeatSessionApi,
  recordLoginSuccessApi,
  setStoredSessionId,
  subscribeMaintenanceSettings,
} from './services/prompt11Service';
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
  isEmailInSuperAdminList,
  isSafePortalRedirectPath,
  resolvePortalFromLocation,
  type AdminTabId,
  type MerchantTabId,
} from './utils/portalRules';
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
}

function SendXApp({ authReady, firebaseUser }: SendXAppProps) {
  const { branding, edition } = useBrand();
  const { effectiveTheme, language, tr } = usePreferences();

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
    document.title = resolvedTitle;
    upsertMetaTag('name', 'description', resolvedDesc);
    upsertMetaTag('property', 'og:title', resolvedTitle);
    upsertMetaTag('property', 'og:description', resolvedDesc);
    if (branding.ogImageUrl?.trim()) {
      upsertMetaTag('property', 'og:image', branding.ogImageUrl.trim());
    }
  }, [branding, effectiveTheme, language]);

  // Keep <link rel="manifest"> and apple-mobile-web-app-title synced to active portal + language
  useEffect(() => {
    const manifestPath =
      resolved.portal === 'admin'
        ? `/manifest-admin.webmanifest?lang=${language}`
        : resolved.portal === 'merchant'
          ? `/manifest-merchant.webmanifest?lang=${language}`
          : `/manifest-public.webmanifest?lang=${language}`;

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
  }, [resolved.portal, language, branding.brandName]);

  // Dynamic noindex meta tag whenever inside /admin portal
  useEffect(() => {
    if (resolved.portal === 'admin') {
      upsertMetaTag('name', 'robots', 'noindex, nofollow');
    } else {
      removeMetaTag('name', 'robots');
    }
  }, [resolved.portal]);

  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);

  const [verifyState, setVerifyState] = useState<'idle' | 'checking' | 'verified' | 'rejected'>('idle');
  const [portalSession, setPortalSession] = useState<PortalSessionStatus | null>(null);
  const [adminRejectedReason, setAdminRejectedReason] = useState<string | null>(null);
  const [adminExternalError, setAdminExternalError] = useState<string | null>(null);
  const [merchantExternalError, setMerchantExternalError] = useState<string | null>(null);
  const [totpChallengePortal, setTotpChallengePortal] = useState<'admin' | 'merchant' | null>(null);
  const [loginSecurityNotice, setLoginSecurityNotice] = useState<string | null>(null);
  const loggedAdminSuccessUidRef = useRef<string | null>(null);
  const registeredSessionKeyRef = useRef<string | null>(null);

  const [plans, setPlans] = useState<PlanRecord[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansError, setPlansError] = useState<'permission-denied' | 'unavailable' | null>(null);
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

  // Public subscriptions
  useEffect(() => {
    const unsubPlans = subscribePlans(
      (items) => {
        setPlans(items);
        setPlansError(null);
        setPlansLoading(false);
      },
      (err) => {
        const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
        const code =
          typeof err === 'object' && err && 'code' in err
            ? String((err as { code?: unknown }).code ?? '').toLowerCase()
            : '';
        setPlans([]);
        setPlansError(
          code.includes('permission-denied') || msg.includes('missing or insufficient permissions')
            ? 'permission-denied'
            : 'unavailable'
        );
        setPlansLoading(false);
      }
    );
    const unsubPublic = subscribePublicSettings(setPublicSettings);
    const unsubCms = subscribePublicSiteContent(setPublicSiteContent);
    const unsubMaint = subscribeMaintenanceSettings(setMaintenance);
    return () => {
      unsubPlans();
      unsubPublic();
      unsubCms();
      unsubMaint();
    };
  }, []);

  // Reset auth-scoped state on sign-out
  useEffect(() => {
    if (!firebaseUser) {
      setUserProfile(null);
      setProfileLoading(false);
      setPortalSession(null);
      setVerifyState('idle');
      setTotpChallengePortal(null);
      setLoginSecurityNotice(null);
      loggedAdminSuccessUidRef.current = null;
      registeredSessionKeyRef.current = null;
      setStoredSessionId('');
    }
  }, [firebaseUser]);

  // Signed-out deep-link capture & redirect to portal login route
  useEffect(() => {
    if (!authReady || firebaseUser) return;

    if (resolved.portal === 'admin' && !resolved.adminInviteToken) {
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
  }, [
    authReady,
    firebaseUser,
    resolved.portal,
    resolved.adminInviteToken,
    locationState.pathname,
    locationState.search,
    navigateTo,
  ]);

  // Authenticated profile subscription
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
    if (resolved.adminInviteToken) return;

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

        if (status.sessionRevoked || status.sessionIdleExpired) {
          const revokedMsg = status.sessionIdleExpired
            ? 'দীর্ঘ সময় নিষ্ক্রিয় থাকায় আপনার সেশনের মেয়াদ শেষ হয়েছে। অনুগ্রহ করে আবার লগইন করুন।'
            : 'আপনার সেশন বাতিল করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।';
          if (resolved.portal === 'admin') {
            setAdminExternalError(revokedMsg);
            void logAdminPortalAuthAttempt({
              outcome: 'rejected',
              email: firebaseUser.email || undefined,
              reasonBn: revokedMsg,
            });
          } else if (resolved.portal === 'merchant') {
            setMerchantExternalError(revokedMsg);
          }
          await logoutAccount();
          return;
        }

        if (resolved.portal === 'admin') {
          if (!status.adminAllowed) {
            const rejectedMsg =
              status.adminRejectedReasonBn || 'এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই';
            setAdminRejectedReason(rejectedMsg);
            setVerifyState('rejected');
            void logAdminPortalAuthAttempt({
              outcome: 'rejected',
              email: firebaseUser.email || undefined,
              reasonBn: rejectedMsg,
            });
            await logoutAccount();
            return;
          }

          let needsTotp = Boolean(status.totpRequired);
          const sessionKey = `admin:${firebaseUser.uid}`;
          if (registeredSessionKeyRef.current !== sessionKey) {
            registeredSessionKeyRef.current = sessionKey;
            try {
              const rec = await recordLoginSuccessApi('admin');
              if (rec.previousFailedCount > 0 && rec.noticeBn) {
                setLoginSecurityNotice(language === 'en' ? rec.noticeEn || rec.noticeBn : rec.noticeBn);
              }
              if (rec.totpRequired) needsTotp = true;
            } catch {
              // Non-fatal
            }
          }

          if (loggedAdminSuccessUidRef.current !== firebaseUser.uid) {
            loggedAdminSuccessUidRef.current = firebaseUser.uid;
            void logAdminPortalAuthAttempt({
              outcome: 'success',
              email: firebaseUser.email || undefined,
            });
          }

          setAdminRejectedReason(null);
          setAdminExternalError(null);
          setPortalSession(status);
          setTotpChallengePortal(needsTotp ? 'admin' : null);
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

          let needsTotp = Boolean(status.totpRequired);
          const sessionKey = `merchant:${firebaseUser.uid}`;
          if (registeredSessionKeyRef.current !== sessionKey) {
            registeredSessionKeyRef.current = sessionKey;
            try {
              const rec = await recordLoginSuccessApi('merchant');
              if (rec.previousFailedCount > 0 && rec.noticeBn) {
                setLoginSecurityNotice(language === 'en' ? rec.noticeEn || rec.noticeBn : rec.noticeBn);
              }
              if (rec.totpRequired) needsTotp = true;
            } catch {
              // Non-fatal
            }
          }

          setMerchantExternalError(null);
          setPortalSession(status);
          setTotpChallengePortal(needsTotp ? 'merchant' : null);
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
  }, [authReady, firebaseUser, resolved.portal, resolved.adminInviteToken, navigateTo, language]);

  // Periodic active-session heartbeat to enforce idle timeouts & remote revocations
  useEffect(() => {
    if (!firebaseUser || verifyState !== 'verified') return;
    if (resolved.portal !== 'admin' && resolved.portal !== 'merchant') return;
    const timer = setInterval(() => {
      if (!navigator.onLine) return;
      void heartbeatSessionApi().then(async (res) => {
        if (res.revoked || res.idleExpired) {
          const msg = res.idleExpired
            ? 'দীর্ঘ সময় নিষ্ক্রিয় থাকায় আপনার সেশনের মেয়াদ শেষ হয়েছে। অনুগ্রহ করে আবার লগইন করুন।'
            : 'এই ডিভাইসের সেশন বাতিল করা হয়েছে। অনুগ্রহ করে আবার লগইন করুন।';
          if (resolved.portal === 'admin') setAdminExternalError(msg);
          else setMerchantExternalError(msg);
          await logoutAccount().catch(() => {});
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

  const scopeKey = `${resolved.portal}_${firebaseUser?.uid ?? 'anon'}`;

  const renderContent = () => {
    // 1. Public Status Page (/status) & Developer Docs (/docs)
    if (resolved.portal === 'status') {
      return <PublicStatusPage onNavigateHome={() => navigateTo('/')} />;
    }

    if (resolved.portal === 'docs') {
      return (
        <DeveloperDocsPage
          onNavigateHome={() => navigateTo('/')}
          onOpenPortal={(mode) => {
            if (mode === 'register' && edition.mode !== 'single_user') {
              navigateTo('/login?mode=register');
            } else {
              navigateTo('/login');
            }
          }}
        />
      );
    }

    // 1a. Public Recharge Page (/recharge/:token)
    if (resolved.portal === 'recharge' && resolved.rechargeToken) {
      return <PublicRechargePage token={resolved.rechargeToken} maintenance={maintenance} />;
    }

    // 1b. Admin Staff Invite Acceptance Page (/admin/invite/:token)
    if (resolved.adminInviteToken) {
      return (
        <AdminInviteAcceptPage
          token={resolved.adminInviteToken}
          onAccepted={() => navigateTo('/admin', true)}
          onGoToAdminLogin={() => navigateTo('/admin', true)}
        />
      );
    }

    // 2. Neutral loading state while checking auth / server portal session (ZERO flash)
    const waitingForProfile =
      resolved.portal === 'merchant'
        ? profileLoading && !userProfile
        : resolved.portal === 'admin'
          ? !(verifyState === 'verified' && portalSession?.adminAllowed) &&
            profileLoading &&
            !userProfile
          : false;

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

      if (verifyState === 'verified' && portalSession?.adminAllowed) {
        if (totpChallengePortal === 'admin') {
          return (
            <TotpChallengeScreen
              portal="admin"
              email={firebaseUser.email || ''}
              onVerified={() => setTotpChallengePortal(null)}
              onCancelSignOut={() => {
                void logoutAccount().finally(() => {
                  setTotpChallengePortal(null);
                  navigateTo('/admin', true);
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
            adminUser={effectiveAdminUser}
            portalSession={portalSession}
            plans={plans}
            plansLoading={plansLoading}
            publicSettings={publicSettings}
            publicSiteContent={publicSiteContent}
            initialTab={resolved.adminTab}
            loginSecurityNotice={loginSecurityNotice}
            onDismissLoginSecurityNotice={() => setLoginSecurityNotice(null)}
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
        if (totpChallengePortal === 'merchant') {
          return (
            <TotpChallengeScreen
              portal="merchant"
              email={firebaseUser.email || userProfile.email}
              onVerified={() => setTotpChallengePortal(null)}
              onCancelSignOut={() => {
                void logoutAccount().finally(() => {
                  setTotpChallengePortal(null);
                  navigateTo('/login', true);
                });
              }}
            />
          );
        }

        return (
          <CustomerPanel
            user={userProfile}
            plans={plans}
            plansLoading={plansLoading}
            maintenance={maintenance}
            loginSecurityNotice={loginSecurityNotice}
            onDismissLoginSecurityNotice={() => setLoginSecurityNotice(null)}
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
    return (
      <LandingPage
        plans={plans}
        plansLoading={plansLoading}
        plansError={plansError}
        publicSettings={publicSettings}
        publicSiteContent={publicSiteContent}
        maintenance={maintenance}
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
        onNavigateStatus={() => navigateTo('/status')}
        onNavigateDocs={() => navigateTo('/docs')}
      />
    );
  };

  return <OfflineProvider scopeKey={scopeKey}>{renderContent()}</OfflineProvider>;
}

export default function App() {
  const [branding, setBranding] = useState<BrandingSettings>(DEFAULT_BRANDING_SETTINGS);
  const [edition, setEdition] = useState<EditionSettings>(DEFAULT_EDITION_SETTINGS);
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);

  useEffect(() => {
    const unsubBrand = subscribeBrandingSettings(setBranding);
    const unsubEdition = subscribeEditionSettings(setEdition);
    const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
      setFirebaseUser(fbUser);
      setAuthReady(true);
    });
    return () => {
      unsubBrand();
      unsubEdition();
      unsubAuth();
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

  return (
    <ErrorBoundary>
      <PreferencesProvider uid={firebaseUser?.uid ?? null}>
        <BrandContext.Provider value={{ branding, edition }}>
          <SendXApp authReady={authReady} firebaseUser={firebaseUser} />
        </BrandContext.Provider>
      </PreferencesProvider>
    </ErrorBoundary>
  );
}
