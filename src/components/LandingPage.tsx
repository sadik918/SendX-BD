import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  KeyRound,
  Mail,
  MapPin,
  Menu,
  Phone,
  Send,
  ShoppingBag,
  Smartphone,
  X,
} from 'lucide-react';
import type {
  MaintenanceSettings,
  PlanRecord,
  PublicSettings,
  PublicSiteContent,
  UserProfile,
} from '../types/models';
import { buildTenantPrefixedPath } from '../utils/portalRules';
import { formatNumber } from '../utils/smsUtils';
import { useBrand } from './BrandContext';
import { BrandWordmark } from './BrandWordmark';
import { Modal } from './Modal';
import { QuickThemeLangControls } from './PreferenceControls';
import { usePreferences } from './PreferencesContext';

export type LegalDocType = 'terms' | 'privacy' | 'refund';

interface LandingPageProps {
  plans: PlanRecord[];
  plansLoading: boolean;
  plansError?: 'permission-denied' | 'unavailable' | null;
  publicSettings: PublicSettings;
  publicSiteContent: PublicSiteContent;
  maintenance?: MaintenanceSettings | null;
  currentUser: UserProfile | null;
  initialLegalDoc?: LegalDocType | null;
  onOpenAuth: (mode: 'login' | 'register') => void;
  onEnterPanel: () => void;
  onNavigateStatus?: () => void;
  onNavigateDocs?: () => void;
}

export function LandingPage({
  plans,
  plansLoading,
  plansError = null,
  publicSettings,
  publicSiteContent,
  maintenance = null,
  currentUser,
  initialLegalDoc = null,
  onOpenAuth,
  onEnterPanel,
  onNavigateStatus,
  onNavigateDocs,
}: LandingPageProps) {
  const { branding, edition, tenantSlug } = useBrand();
  const { language, tr } = usePreferences();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openFaqId, setOpenFaqId] = useState<string | null>(
    publicSiteContent.faqs[0]?.id ?? null
  );
  const [activeLegalDoc, setActiveLegalDoc] = useState<LegalDocType | null>(initialLegalDoc);

  useEffect(() => {
    setActiveLegalDoc(initialLegalDoc);
  }, [initialLegalDoc]);

  const docsHref = buildTenantPrefixedPath('/docs', tenantSlug);
  const statusHref = buildTenantPrefixedPath('/status', tenantSlug);
  const homeHref = buildTenantPrefixedPath('/', tenantSlug);

  const openLegalModal = (docType: LegalDocType) => {
    setActiveLegalDoc(docType);
    try {
      window.history.pushState({}, '', buildTenantPrefixedPath(`/${docType}`, tenantSlug));
    } catch {
      // ignore
    }
  };

  const closeLegalModal = () => {
    setActiveLegalDoc(null);
    if (/(^|\/)(terms|privacy|refund)\/?$/.test(window.location.pathname)) {
      try {
        window.history.pushState({}, '', homeHref);
      } catch {
        // ignore
      }
    }
  };

  const isSingleUser = edition.mode === 'single_user';
  const contactPhone = branding.supportPhone || publicSettings.contactPhone;
  const contactEmail = branding.supportEmail || publicSettings.contactEmail;

  const steps = isSingleUser
    ? [
        {
          num: '01',
          title: 'গেটওয়ে ফোন যুক্ত করুন',
          desc: 'সেটআপ প্যানেল থেকে আপনার অ্যান্ড্রয়েড গেটওয়ে ফোন ও SIM যুক্ত করুন।',
          icon: Smartphone,
        },
        {
          num: '02',
          title: 'API Key নিন',
          desc: 'প্যানেল থেকে আপনার নিজস্ব ওয়েবসাইটের জন্য নিরাপদ API Key তৈরি করুন।',
          icon: KeyRound,
        },
        {
          num: '03',
          title: 'ওয়েবসাইট থেকে SMS পাঠান',
          desc: 'অর্ডার কনফার্মেশন ও OTP বার্তা সরাসরি গ্রাহকের ফোনে পাঠান।',
          icon: Send,
        },
      ]
    : [
        {
          num: '01',
          title: 'প্ল্যান কিনুন',
          desc: 'আপনার ব্যবসার চাহিদা অনুযায়ী পছন্দের SMS প্ল্যান বেছে নিন।',
          icon: ShoppingBag,
        },
        {
          num: '02',
          title: 'API Key নিন',
          desc: 'ড্যাশবোর্ড থেকে আপনার অ্যাকাউন্টের নিরাপদ API Key তৈরি করুন।',
          icon: KeyRound,
        },
        {
          num: '03',
          title: 'ওয়েবসাইট থেকে SMS পাঠান',
          desc: 'অর্ডার কনফার্মেশন ও OTP বার্তা সরাসরি গ্রাহকের ফোনে পাঠান।',
          icon: Send,
        },
      ];

  return (
    <div className="min-h-screen flex flex-col bg-[#FAF6F0] text-[#1A2421]">
      <a href="#main-content" className="skip-to-content">
        {tr('মূল অংশে যান', 'Skip to content')}
      </a>
      {/* Header — Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-[#FAF6F0]/95 backdrop-blur-md border-b border-[#E8E2D9]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 sm:gap-8">
          <a href="#top" className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] rounded-lg">
            <BrandWordmark size="lg" />
          </a>

          <nav aria-label="প্রধান নেভিগেশন" className="hidden md:flex items-center gap-7 text-[15px] font-medium text-[#3B4B46]">
            {!isSingleUser && (
              <a href="#plans" className="hover:text-[var(--brand-primary)] transition-colors whitespace-nowrap shrink-0">
                প্ল্যান
              </a>
            )}
            <a href="#how-it-works" className="hover:text-[var(--brand-primary)] transition-colors whitespace-nowrap shrink-0">
              কীভাবে কাজ করে
            </a>
            <a href="#faq" className="hover:text-[var(--brand-primary)] transition-colors whitespace-nowrap shrink-0">
              জিজ্ঞাসা
            </a>
            <a
              href={docsHref}
              onClick={(e) => {
                if (onNavigateDocs) {
                  e.preventDefault();
                  onNavigateDocs();
                }
              }}
              data-testid="nav-link-docs"
              className="hover:text-[var(--brand-primary)] transition-colors whitespace-nowrap shrink-0"
            >
              {tr('API ডক্স', 'API Docs')}
            </a>
            {!currentUser && !isSingleUser && (
              <button
                type="button"
                onClick={() => onOpenAuth('login')}
                className="hover:text-[var(--brand-primary)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                লগইন
              </button>
            )}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <QuickThemeLangControls compact />
            {currentUser ? (
              <button
                type="button"
                onClick={onEnterPanel}
                className="min-h-[42px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                ড্যাশবোর্ড
              </button>
            ) : isSingleUser ? (
              <button
                type="button"
                onClick={() => onOpenAuth('login')}
                className="min-h-[42px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                লগইন
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onOpenAuth('register')}
                className="min-h-[42px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                শুরু করুন
              </button>
            )}

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label={mobileMenuOpen ? 'মেনু বন্ধ করুন' : 'মেনু খুলুন'}
              aria-expanded={mobileMenuOpen}
              className="md:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#1A2421] hover:bg-white transition-colors cursor-pointer"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Nav Drawer */}
        {mobileMenuOpen && (
          <div className="md:hidden border-t border-[#E8E2D9] bg-white px-4 py-3 space-y-1">
            {!isSingleUser && (
              <a
                href="#plans"
                onClick={() => setMobileMenuOpen(false)}
                className="block min-h-[44px] px-3 py-2.5 rounded-xl text-[15px] font-medium text-[#1A2421] hover:bg-[#FAF6F0]"
              >
                প্ল্যান
              </a>
            )}
            <a
              href="#how-it-works"
              onClick={() => setMobileMenuOpen(false)}
              className="block min-h-[44px] px-3 py-2.5 rounded-xl text-[15px] font-medium text-[#1A2421] hover:bg-[#FAF6F0]"
            >
              কীভাবে কাজ করে
            </a>
            <a
              href="#faq"
              onClick={() => setMobileMenuOpen(false)}
              className="block min-h-[44px] px-3 py-2.5 rounded-xl text-[15px] font-medium text-[#1A2421] hover:bg-[#FAF6F0]"
            >
              জিজ্ঞাসা
            </a>
            <a
              href={docsHref}
              onClick={(e) => {
                if (onNavigateDocs) {
                  e.preventDefault();
                  setMobileMenuOpen(false);
                  onNavigateDocs();
                }
              }}
              className="block min-h-[44px] px-3 py-2.5 rounded-xl text-[15px] font-medium text-[#1A2421] hover:bg-[#FAF6F0]"
            >
              {tr('API ডক্স', 'API Docs')}
            </a>
            {!currentUser && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onOpenAuth('login');
                }}
                className="w-full text-left min-h-[44px] px-3 py-2.5 rounded-xl text-[15px] font-medium brand-text hover:bg-[#FAF6F0] cursor-pointer"
              >
                লগইন
              </button>
            )}
          </div>
        )}
      </header>

      <main id="main-content" className="flex-1">
        {maintenance?.enabled && (
          <div
            role="status"
            data-testid="landing-maintenance-banner"
            className="bg-[#FFF8EB] border-b border-[#E9A426] px-4 py-3 text-center text-xs sm:text-sm font-medium text-[#7A4F00]"
          >
            <strong>{tr('রক্ষণাবেক্ষণ চলছে:', 'Maintenance in progress:')}</strong>{' '}
            {language === 'en' ? maintenance.messageEn : maintenance.messageBn}
          </div>
        )}
        {!maintenance?.enabled &&
          maintenance?.plannedBannerActive &&
          (maintenance.plannedBannerBn || maintenance.plannedBannerEn) && (
            <div
              role="status"
              data-testid="landing-planned-maintenance-banner"
              className="bg-[#EEF6F4] border-b border-[#CBE5DF] px-4 py-2.5 text-center text-xs sm:text-sm font-medium text-[#0A5247]"
            >
              {language === 'en'
                ? maintenance.plannedBannerEn || maintenance.plannedBannerBn
                : maintenance.plannedBannerBn || maintenance.plannedBannerEn}
            </div>
          )}
        {/* Hero Section */}
        <section id="top" className="max-w-6xl mx-auto px-4 sm:px-6 pt-10 pb-16 sm:pt-16 sm:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            <div className="lg:col-span-7 space-y-6">
              <h1 className="text-[32px] sm:text-[44px] lg:text-[50px] font-bold leading-[1.22] text-[#122622]">
                আপনার ওয়েবসাইট থেকেই গ্রাহকের ফোনে SMS পাঠান
              </h1>

              <p className="text-base sm:text-lg text-[#4A5A55] max-w-xl leading-relaxed">
                {isSingleUser
                  ? 'নিজস্ব ওয়েবসাইট ও ব্যবসার জন্য সরাসরি SIM-ভিত্তিক Bulk SMS এবং OTP API গেটওয়ে।'
                  : 'বাংলাদেশের ই-কমার্স ও ব্যবসার জন্য সহজ Bulk SMS এবং OTP API গেটওয়ে।'}
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                {isSingleUser ? (
                  <button
                    type="button"
                    onClick={() => (currentUser ? onEnterPanel() : onOpenAuth('login'))}
                    className="min-h-[48px] px-6 py-3 rounded-xl brand-bg text-white font-semibold text-[15px] inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {currentUser ? 'প্যানেলে যান' : 'লগইন'}
                    <ArrowRight className="w-4 h-4" />
                  </button>
                ) : (
                  <>
                    <a
                      href="#plans"
                      className="min-h-[48px] px-6 py-3 rounded-xl brand-bg text-white font-semibold text-[15px] inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                    >
                      প্ল্যান দেখুন
                      <ArrowRight className="w-4 h-4" />
                    </a>
                    <button
                      type="button"
                      onClick={() => (currentUser ? onEnterPanel() : onOpenAuth('register'))}
                      className="min-h-[48px] px-6 py-3 rounded-xl bg-white brand-text border border-[var(--brand-primary)]/25 font-semibold text-[15px] inline-flex items-center justify-center hover:bg-[var(--brand-soft)] transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {currentUser ? 'প্যানেলে যান' : 'অ্যাকাউন্ট খুলুন'}
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Clean Phone Mockup Card — Explicitly labeled as design mockup */}
            <div className="lg:col-span-5 flex justify-center lg:justify-end">
              <div className="w-full max-w-[340px] card-surface p-5 border border-[#ECE5DA]">
                <div className="flex items-center justify-between pb-3 mb-4 border-b border-[#F0EAE1]">
                  <span className="text-xs font-semibold brand-text">SMS প্রিভিউ</span>
                  <span className="text-xs text-[#6B7A75]">নমুনা প্রদর্শনী</span>
                </div>

                {/* Inner Phone Screen Frame */}
                <div className="rounded-[20px] bg-[#FAF6F0] p-4 border border-[#E7E0D4] space-y-3">
                  <div className="flex items-center justify-between text-[11px] text-[#6B7A75] tabular-nums pb-1 border-b border-[#EAE3D7]">
                    <span>9:41 AM</span>
                    <span className="font-semibold text-[#1A2421]">Messages</span>
                    <span>4G</span>
                  </div>

                  <div className="text-center text-[11px] text-[#7A8782] pt-1">
                    আজ · নমুনা অর্ডার বার্তা
                  </div>

                  {/* Sample Order Confirmation Bubble */}
                  <div className="bg-white rounded-2xl rounded-tl-sm p-3.5 shadow-[0_1px_6px_rgba(14,107,92,0.06)] border border-[#EFEAE2] space-y-1.5">
                    <div className="text-xs font-semibold brand-text tabular-nums">+880 18XX-XXXXXX</div>
                    <p className="text-[13.5px] leading-relaxed text-[#1A2421]">
                      ধন্যবাদ! আপনার অর্ডার #BD-1042 নিশ্চিত হয়েছে। ডেলিভারির আগে কুরিয়ার কল করবে।
                    </p>
                    <div className="text-[11px] text-[#7A8782] text-right tabular-nums">
                      10:15 AM
                    </div>
                  </div>

                  {/* Sample OTP Bubble */}
                  <div className="bg-white rounded-2xl rounded-tl-sm p-3.5 shadow-[0_1px_6px_rgba(14,107,92,0.06)] border border-[#EFEAE2] space-y-1.5">
                    <div className="text-xs font-semibold text-[#A66E0A]">লগইন OTP</div>
                    <p className="text-[13.5px] leading-relaxed text-[#1A2421]">
                      আপনার যাচাইকরণ কোড: <span className="font-mono font-bold tracking-wider brand-text">482910</span>। কোডটি কারো সাথে শেয়ার করবেন না।
                    </p>
                    <div className="text-[11px] text-[#7A8782] text-right tabular-nums">
                      10:16 AM
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* How It Works — 3 Steps */}
        <section id="how-it-works" className="py-14 sm:py-20 bg-white border-y border-[#ECE5DA]">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-10">
            <h2 className="text-2xl sm:text-3xl font-bold text-[#122622]">কীভাবে কাজ করে</h2>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {steps.map((step) => {
                const Icon = step.icon;
                return (
                  <div
                    key={step.num}
                    className="rounded-[16px] bg-[#FAF6F0] p-6 border border-[#ECE5DA] space-y-4"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-sm font-bold text-[#A66E0A] tabular-nums">
                        {step.num}
                      </span>
                      <div className="w-10 h-10 rounded-xl bg-white flex items-center justify-center brand-text shadow-[0_2px_8px_rgba(14,107,92,0.06)]">
                        <Icon className="w-5 h-5" />
                      </div>
                    </div>
                    <h3 className="text-lg font-bold text-[#122622]">{step.title}</h3>
                    <p className="text-sm text-[#4E5E59] leading-relaxed">{step.desc}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Plans Section — Hidden completely in Single-User Edition mode */}
        {!isSingleUser && (
          <section id="plans" className="py-14 sm:py-20">
            <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-10">
              <h2 className="text-2xl sm:text-3xl font-bold text-[#122622]">প্ল্যান সমূহ</h2>

              {plansLoading ? (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  {[1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      className="card-surface p-6 h-64 animate-pulse space-y-4"
                    >
                      <div className="h-5 w-24 bg-[#ECE5DA] rounded" />
                      <div className="h-10 w-32 bg-[#ECE5DA] rounded" />
                      <div className="h-4 w-40 bg-[#ECE5DA] rounded" />
                      <div className="h-11 w-full bg-[#ECE5DA] rounded-xl mt-6" />
                    </div>
                  ))}
                </div>
              ) : plansError === 'permission-denied' ? (
                <div className="card-surface p-8 text-center space-y-2 border border-amber-300/70">
                  <p className="text-base font-semibold text-[#122622]">
                    {tr(
                      'ডাটাবেজ অনুমতির কারণে প্ল্যান লোড করা যায়নি',
                      'Plans could not load due to database permissions'
                    )}
                  </p>
                  <p className="text-sm text-[#4E5E59]">
                    {tr(
                      'অ্যাডমিন অনুগ্রহ করে Firebase Console থেকে firestore.rules প্রকাশ করুন।',
                      'Admin: please publish firestore.rules in your Firebase Console.'
                    )}
                  </p>
                </div>
              ) : plansError === 'unavailable' ? (
                <div className="card-surface p-8 text-center">
                  <p className="text-base text-[#4E5E59]">
                    {tr(
                      'এই মুহূর্তে প্ল্যানের তথ্য আনা যায়নি। কিছুক্ষণ পর আবার চেষ্টা করুন।',
                      'Could not load plans right now. Please try again shortly.'
                    )}
                  </p>
                </div>
              ) : plans.length === 0 ? (
                <div className="card-surface p-8 text-center">
                  <p className="text-base text-[#4E5E59]">
                    এখনও কোনো প্ল্যান যুক্ত করা হয়নি। অনুগ্রহ করে কিছুক্ষণ পর আবার দেখুন।
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-stretch">
                  {plans.map((plan) => {
                    const perSmsCost = (plan.priceBdt / Math.max(1, plan.smsCount)).toFixed(2);
                    return (
                      <div
                        key={plan.id}
                        className={`card-surface p-6 flex flex-col justify-between transition-transform duration-150 ${
                          plan.isPopular
                            ? 'ring-2 ring-[#E9A426] relative'
                            : 'border border-[#ECE5DA]'
                        }`}
                      >
                        <div className="space-y-5">
                          <div className="flex items-center justify-between gap-2">
                            <h3 data-no-translate="true" className="text-xl font-bold text-[#122622]">{plan.name}</h3>
                            {plan.isPopular && (
                              <span className="text-xs font-bold text-[#A66E0A] tracking-wide">
                                জনপ্রিয়
                              </span>
                            )}
                          </div>

                          <div className="space-y-1">
                            <div className="text-4xl font-bold brand-text tabular-nums">
                              ৳{formatNumber(plan.priceBdt)}
                            </div>
                            <div className="text-sm font-medium text-[#4E5E59] tabular-nums">
                              {formatNumber(plan.smsCount)} SMS · প্রতি SMS ৳{perSmsCost}
                            </div>
                          </div>

                          <ul className="space-y-2.5 pt-3 border-t border-[#F0EAE1] text-sm text-[#3B4B46]">
                            <li className="flex items-center gap-2.5">
                              <Check className="w-4 h-4 brand-text shrink-0" />
                              <span className="tabular-nums">{formatNumber(plan.smsCount)} SMS ব্যালেন্স</span>
                            </li>
                            <li className="flex items-center gap-2.5">
                              <Check className="w-4 h-4 brand-text shrink-0" />
                              <span>নিজস্ব API Key ও ওয়েবসাইট সংযোগ</span>
                            </li>
                            <li className="flex items-center gap-2.5">
                              <Check className="w-4 h-4 brand-text shrink-0" />
                              <span>বাংলা ও ইংরেজি SMS সাপোর্ট</span>
                            </li>
                          </ul>
                        </div>

                        <button
                          type="button"
                          onClick={() => (currentUser ? onEnterPanel() : onOpenAuth('register'))}
                          className={`mt-7 w-full min-h-[46px] px-4 py-2.5 rounded-xl font-semibold text-sm transition-colors cursor-pointer ${
                            plan.isPopular
                              ? 'brand-bg text-white'
                              : 'bg-[#FAF6F0] brand-text hover:bg-[var(--brand-soft)] border border-[var(--brand-primary)]/20'
                          }`}
                        >
                          প্ল্যান নির্বাচন করুন
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Dynamic FAQ Section (CMS Managed) */}
        {publicSiteContent.faqs.length > 0 && (
          <section id="faq" className="py-14 sm:py-20 bg-white border-t border-[#ECE5DA]">
            <div className="max-w-4xl mx-auto px-4 sm:px-6 space-y-8">
              <h2 className="text-2xl sm:text-3xl font-bold text-[#122622]">সাধারণ জিজ্ঞাসা</h2>

              <div className="space-y-3">
                {publicSiteContent.faqs.map((faq) => {
                  const isOpen = openFaqId === faq.id;
                  return (
                    <div
                      key={faq.id}
                      className="rounded-2xl border border-[#ECE5DA] bg-[#FAF6F0]/70 overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => setOpenFaqId(isOpen ? null : faq.id)}
                        aria-expanded={isOpen}
                        data-testid={`faq-toggle-${faq.id}`}
                        className="w-full min-h-[54px] px-5 py-4 text-left flex items-center justify-between gap-4 font-bold text-base text-[#122622] cursor-pointer hover:bg-[#FAF6F0]"
                      >
                        <span data-no-translate="true">{faq.question}</span>
                        <ChevronDown
                          className={`w-5 h-5 brand-text shrink-0 transition-transform ${
                            isOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </button>
                      {isOpen && (
                        <div
                          data-testid={`faq-answer-${faq.id}`}
                          data-no-translate="true"
                          className="px-5 pb-4 pt-1 text-sm text-[#3B4B46] leading-relaxed border-t border-[#ECE5DA]/70 bg-white"
                        >
                          {faq.answer}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </section>
        )}
      </main>

      {/* Footer */}
      <footer className="bg-white border-t border-[#E8E2D9] py-10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-col md:flex-row justify-between gap-8">
          <div className="space-y-2.5 max-w-md">
            <BrandWordmark size="md" />
            <p className="text-sm text-[#4E5E59] leading-relaxed">
              বাংলাদেশের ব্যবসার জন্য নির্ভরযোগ্য ওয়েবসাইট Bulk SMS ও OTP গেটওয়ে প্ল্যাটফর্ম।
            </p>
            <p className="text-xs text-[#6B7A75] leading-relaxed">
              সব SMS গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে পাঠানো হয় — কোনো ব্র্যান্ড-নেম মাস্কিং নেই।
            </p>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-2 text-xs font-semibold brand-text">
              <button
                type="button"
                onClick={() => openLegalModal('terms')}
                data-testid="footer-link-terms"
                className="hover:underline cursor-pointer"
              >
                শর্তাবলী
              </button>
              <button
                type="button"
                onClick={() => openLegalModal('privacy')}
                data-testid="footer-link-privacy"
                className="hover:underline cursor-pointer"
              >
                গোপনীয়তা নীতি
              </button>
              <button
                type="button"
                onClick={() => openLegalModal('refund')}
                data-testid="footer-link-refund"
                className="hover:underline cursor-pointer"
              >
                রিফান্ড নীতি
              </button>
              <a
                href={statusHref}
                onClick={(e) => {
                  if (onNavigateStatus) {
                    e.preventDefault();
                    onNavigateStatus();
                  }
                }}
                data-testid="footer-link-status"
                className="hover:underline cursor-pointer"
              >
                {tr('সিস্টেম স্ট্যাটাস', 'System Status')}
              </a>
              <a
                href={docsHref}
                onClick={(e) => {
                  if (onNavigateDocs) {
                    e.preventDefault();
                    onNavigateDocs();
                  }
                }}
                data-testid="footer-link-docs"
                className="hover:underline cursor-pointer"
              >
                {tr('API ডক্স', 'API Docs')}
              </a>
            </div>
          </div>

          <div className="space-y-2 text-sm text-[#3B4B46]">
            <div className="font-semibold text-[#122622]">যোগাযোগ</div>
            <div className="flex items-center gap-2 tabular-nums">
              <Phone className="w-4 h-4 brand-text shrink-0" />
              <span data-no-translate="true">{contactPhone || '—'}</span>
            </div>
            <div className="flex items-center gap-2">
              <Mail className="w-4 h-4 brand-text shrink-0" />
              <span data-no-translate="true">{contactEmail || '—'}</span>
            </div>
            <div className="flex items-center gap-2">
              <MapPin className="w-4 h-4 brand-text shrink-0" />
              <span data-no-translate="true">{publicSettings.contactAddress || '—'}</span>
            </div>
          </div>
        </div>
      </footer>

      {/* Public Policy Viewer Modal (/terms, /privacy, /refund) */}
      <Modal
        open={Boolean(activeLegalDoc)}
        title={
          activeLegalDoc === 'terms'
            ? 'ব্যবহারের শর্তাবলী'
            : activeLegalDoc === 'privacy'
              ? 'গোপনীয়তা নীতি'
              : 'রিফান্ড ও ফেরত নীতি'
        }
        onClose={closeLegalModal}
        maxWidthClass="max-w-2xl"
      >
        {activeLegalDoc && (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2 border-b border-[#F0EAE1] pb-3">
              {(
                [
                  { id: 'terms', label: 'শর্তাবলী' },
                  { id: 'privacy', label: 'গোপনীয়তা নীতি' },
                  { id: 'refund', label: 'রিফান্ড নীতি' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => openLegalModal(tab.id)}
                  className={`min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer ${
                    activeLegalDoc === tab.id
                      ? 'brand-bg text-white'
                      : 'bg-[#FAF6F0] text-[#4E5E59] hover:text-[#122622]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div
              data-testid="legal-modal-content"
              data-no-translate="true"
              className="whitespace-pre-line text-sm text-[#2A3A35] leading-relaxed max-h-[60vh] overflow-y-auto pr-1"
            >
              {activeLegalDoc === 'terms'
                ? publicSiteContent.termsText
                : activeLegalDoc === 'privacy'
                  ? publicSiteContent.privacyText
                  : publicSiteContent.refundText}
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={closeLegalModal}
                className="min-h-[42px] px-5 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] cursor-pointer"
              >
                বন্ধ করুন
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
