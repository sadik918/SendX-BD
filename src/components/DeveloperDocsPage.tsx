import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  Copy,
  Info,
  KeyRound,
  Play,
  Printer,
  Search,
  ShieldCheck,
  Terminal,
  Webhook,
} from 'lucide-react';
import {
  getPublicApiBaseUrl,
  isStaticHostingWithoutApiBase,
} from '../config/apiConfig';
import {
  fetchPublicDeveloperDocsApi,
  subscribeDeveloperDocsCms,
  type PublicDeveloperDocsPayload,
} from '../services/prompt12Service';
import type { DeveloperDocsCmsConfig } from '../types/models';
import {
  buildApiCodeSnippet,
  buildPlatformIntegrationGuides,
  buildWebhookVerifySnippet,
  DEFAULT_DEVELOPER_DOCS_CMS,
  DOCS_API_VERSION,
  DOCS_LAST_UPDATED_ISO,
  SANDBOX_TEST_NUMBERS,
  SENDX_API_ENDPOINTS,
  SENDX_API_ERROR_CODES,
  type GuideCodeLanguage,
  type PlaygroundEndpointId,
} from '../utils/prompt12Rules';
import { formatNumber } from '../utils/smsUtils';
import { useBrand } from './BrandContext';
import { BrandWordmark } from './BrandWordmark';
import { QuickThemeLangControls } from './PreferenceControls';
import { usePreferences } from './PreferencesContext';

interface DeveloperDocsPageProps {
  embedded?: boolean;
  initialAnchor?: string | null;
  onNavigateHome?: () => void;
  onOpenPortal?: (mode: 'login' | 'register') => void;
  onOpenPlayground?: () => void;
  onTryInSandbox?: (endpointId: PlaygroundEndpointId) => void;
}

const LANG_OPTIONS: ReadonlyArray<{ id: GuideCodeLanguage; label: string }> = [
  { id: 'curl', label: 'cURL' },
  { id: 'php', label: 'PHP' },
  { id: 'js', label: 'JavaScript' },
  { id: 'python', label: 'Python' },
  { id: 'node', label: 'Node.js' },
];

export function DeveloperDocsPage({
  embedded = false,
  initialAnchor = null,
  onNavigateHome,
  onOpenPortal,
  onOpenPlayground,
  onTryInSandbox,
}: DeveloperDocsPageProps) {
  const { branding, tenantId } = useBrand();
  const { language, tr } = usePreferences();

  const [docsData, setDocsData] = useState<PublicDeveloperDocsPayload | null>(null);
  const [liveCms, setLiveCms] = useState<Omit<DeveloperDocsCmsConfig, 'updatedAt'>>(
    DEFAULT_DEVELOPER_DOCS_CMS
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [codeLang, setCodeLang] = useState<GuideCodeLanguage>('curl');
  const [webhookLang, setWebhookLang] = useState<Exclude<GuideCodeLanguage, 'curl'>>('node');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void fetchPublicDeveloperDocsApi()
      .then((res) => {
        if (!active) return;
        setDocsData(res);
        setLiveCms(res.cms);
      })
      .catch(() => {});

    if (tenantId) {
      return () => {
        active = false;
      };
    }

    const unsub = subscribeDeveloperDocsCms((cms) => {
      setLiveCms(cms);
    });
    return () => {
      active = false;
      unsub();
    };
  }, [tenantId]);

  useEffect(() => {
    const hash = initialAnchor || (typeof window !== 'undefined' ? window.location.hash.replace(/^#/, '') : '');
    if (!hash) return;
    const t = setTimeout(() => {
      const el = document.getElementById(hash);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 150);
    return () => clearTimeout(t);
  }, [initialAnchor]);

  const baseUrl = useMemo(() => {
    const resolved = getPublicApiBaseUrl(docsData?.baseUrl);
    return resolved || 'https://your-api-host.example';
  }, [docsData?.baseUrl]);

  const staticWithoutApi = useMemo(() => isStaticHostingWithoutApiBase(), []);

  const lastUpdatedLabel = useMemo(() => {
    try {
      return new Date(`${DOCS_LAST_UPDATED_ISO}T00:00:00Z`).toLocaleDateString(
        language === 'en' ? 'en-US' : 'bn-BD',
        { year: 'numeric', month: 'long', day: 'numeric' }
      );
    } catch {
      return DOCS_LAST_UPDATED_ISO;
    }
  }, [language]);

  const endpoints = docsData?.endpoints ?? SENDX_API_ENDPOINTS;
  const errors = docsData?.errors ?? SENDX_API_ERROR_CODES;
  const testNumbers = docsData?.testNumbers ?? SANDBOX_TEST_NUMBERS;
  const rateLimits = docsData?.rateLimits ?? {
    sendApiPerMinPerKey: 60,
    sandboxApiPerMinPerKey: 20,
    sendApiPerMinPerIp: 120,
  };
  const platformGuides = useMemo(() => buildPlatformIntegrationGuides(baseUrl), [baseUrl]);

  const q = searchQuery.trim().toLowerCase();

  const filteredEndpoints = useMemo(() => {
    if (!q) return endpoints;
    return endpoints.filter(
      (ep) =>
        ep.path.toLowerCase().includes(q) ||
        ep.titleBn.toLowerCase().includes(q) ||
        ep.titleEn.toLowerCase().includes(q) ||
        ep.summaryBn.toLowerCase().includes(q) ||
        ep.summaryEn.toLowerCase().includes(q)
    );
  }, [endpoints, q]);

  const filteredErrors = useMemo(() => {
    if (!q) return errors;
    return errors.filter(
      (err) =>
        err.errorCode.toLowerCase().includes(q) ||
        String(err.httpStatus).includes(q) ||
        err.titleBn.toLowerCase().includes(q) ||
        err.titleEn.toLowerCase().includes(q) ||
        err.causeBn.toLowerCase().includes(q) ||
        err.causeEn.toLowerCase().includes(q)
    );
  }, [errors, q]);

  const filteredGuides = useMemo(() => {
    if (!q) return platformGuides;
    return platformGuides.filter(
      (g) =>
        g.titleBn.toLowerCase().includes(q) ||
        g.titleEn.toLowerCase().includes(q) ||
        g.honestNoteBn.toLowerCase().includes(q) ||
        g.honestNoteEn.toLowerCase().includes(q) ||
        g.code.toLowerCase().includes(q)
    );
  }, [platformGuides, q]);

  const filteredFaqs = useMemo(() => {
    if (!q) return liveCms.faqs;
    return liveCms.faqs.filter(
      (f) =>
        f.questionBn.toLowerCase().includes(q) ||
        f.questionEn.toLowerCase().includes(q) ||
        f.answerBn.toLowerCase().includes(q) ||
        f.answerEn.toLowerCase().includes(q)
    );
  }, [liveCms.faqs, q]);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handlePrint = () => {
    if (typeof window !== 'undefined') {
      window.print();
    }
  };

  const quickNavLinks = [
    { id: 'sec-quickstart', label: tr('দ্রুত শুরু (Quickstart)', 'Quickstart') },
    { id: 'sec-sandbox', label: tr('স্যান্ডবক্স টেস্ট নম্বর', 'Sandbox Test Numbers') },
    { id: 'sec-endpoints', label: tr('API এন্ডপয়েন্ট', 'API Endpoints') },
    { id: 'sec-sms-rules', label: tr('পার্টস, Idempotency ও লিমিট', 'Parts, Idempotency & Limits') },
    { id: 'sec-webhooks', label: tr('Webhook ও HMAC যাচাই', 'Webhooks & HMAC') },
    { id: 'sec-platforms', label: tr('WordPress / PHP / Laravel / OTP', 'WordPress / PHP / Laravel / OTP') },
    { id: 'sec-errors', label: tr('ত্রুটি সমাধান (Error Codes)', 'Error Codes') },
    { id: 'sec-faqs', label: tr('ডেভেলপার FAQ', 'Developer FAQs') },
  ];

  const content = (
    <div className="space-y-8" data-testid="developer-docs-content">
      {/* Top Search & Action Controls */}
      <div className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <div className="inline-flex flex-wrap items-center gap-2 text-xs font-bold brand-text">
              <BookOpen className="w-4 h-4" />
              <span>{tr('ডেভেলপার API ও ইন্টিগ্রেশন গাইড', 'Developer API & Integration Guide')}</span>
              <span className="text-[#5A6A65] font-mono font-semibold" data-testid="docs-api-version">
                · API {DOCS_API_VERSION}
              </span>
              <span className="text-[#5A6A65] font-medium" data-testid="docs-last-updated">
                · {tr('শেষ আপডেট:', 'Last updated:')} {lastUpdatedLabel}
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
              {language === 'en'
                ? `${branding.brandName} Developer Documentation`
                : `${branding.brandName} ডেভেলপার ডকুমেন্টেশন`}
            </h1>
            <p className="text-sm text-[#3B4B46] leading-relaxed" data-no-translate="true">
              {language === 'en' ? liveCms.introEn : liveCms.introBn}
            </p>
          </div>

          <div className="no-print flex flex-wrap items-center gap-2 shrink-0">
            {onOpenPlayground ? (
              <button
                type="button"
                onClick={onOpenPlayground}
                data-testid="docs-open-playground-btn"
                className="min-h-[42px] px-4 py-2 rounded-xl brand-bg text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-4 h-4" />
                {tr('API টেস্ট করুন', 'Open API Playground')}
              </button>
            ) : onOpenPortal ? (
              <button
                type="button"
                onClick={() => onOpenPortal('login')}
                className="min-h-[42px] px-4 py-2 rounded-xl brand-bg text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <KeyRound className="w-4 h-4" />
                {tr('লগইন ও API Key নিন', 'Login & Get API Key')}
              </button>
            ) : null}

            <button
              type="button"
              onClick={handlePrint}
              className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] bg-white text-xs sm:text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              {tr('প্রিন্ট করুন', 'Print Guide')}
            </button>
          </div>
        </div>

        {/* Base URL & Honest Notice */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
          <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] px-4 py-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold text-[#5A6A65]">
                  Base URL ({tr('লাইভ চেক:', 'Health check:')} <code className="font-mono">GET /api/v1/health</code>)
                </div>
                <div className="font-mono text-xs sm:text-sm font-bold text-[#122622] truncate" data-no-translate="true">
                  {baseUrl}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleCopy('base-url', baseUrl)}
                className="no-print min-h-[34px] px-2.5 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                {copiedId === 'base-url' ? <Check className="w-3.5 h-3.5 brand-text" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedId === 'base-url' ? tr('কপি', 'Copied') : tr('কপি', 'Copy')}
              </button>
            </div>
            {staticWithoutApi && (
              <p className="text-[11px] text-[#8A5A06] leading-relaxed">
                {tr(
                  'নোট: এই স্ট্যাটিক হোস্টে আলাদা API সার্ভার কনফিগার করা না থাকলে ডেপ্লয় করা API সার্ভারের URL (VITE_API_BASE_URL) ব্যবহার করুন।',
                  'Note: Set VITE_API_BASE_URL to your deployed Node API host when serving the frontend from static Firebase Hosting.'
                )}
              </p>
            )}
          </div>

          <div className="rounded-xl bg-[#EEF6F4] border border-[#C6DFD9] px-4 py-3 flex items-start gap-2.5 text-xs text-[#21453D]">
            <Info className="w-4 h-4 brand-text shrink-0 mt-0.5" />
            <span>
              {tr(
                'গুরুত্বপূর্ণ: সব SMS গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে পাঠানো হয় — কোনো ব্র্যান্ড-নেম মাস্কিং নেই। SendX BD কখনোই OTP তৈরি বা সংরক্ষণ করে না।',
                'Honest notice: All SMS come from gateway phone SIM numbers (no brand masking). SendX BD never generates or stores OTP codes.'
              )}
            </span>
          </div>
        </div>

        {/* Search + Jump Links */}
        <div className="no-print flex flex-col sm:flex-row gap-3 pt-1">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#6B7A75] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={tr(
                'ডকুমেন্টেশনে খুঁজুন (যেমন: bulk, WordPress, 401, OTP, HMAC)...',
                'Search docs (e.g. bulk, WordPress, 401, OTP, HMAC)...'
              )}
              className="w-full min-h-[44px] pl-10 pr-4 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm focus:outline-none focus:border-[var(--brand-primary)]"
            />
          </div>
        </div>

        <div className="no-print flex flex-wrap gap-1.5 pt-1">
          {quickNavLinks.map((nav) => (
            <a
              key={nav.id}
              href={`#${nav.id}`}
              className="px-3 py-1.5 rounded-lg bg-[#FAF6F0] border border-[#E5DED3] text-xs font-semibold text-[#3B4B46] hover:border-[var(--brand-primary)] hover:text-[#122622]"
            >
              {nav.label}
            </a>
          ))}
        </div>
      </div>

      {/* 1. Quickstart */}
      <section id="sec-quickstart" className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
        <h2 className="text-xl font-bold text-[#122622]">
          {tr('১. দ্রুত শুরু (৩ ধাপে ইন্টিগ্রেশন)', '1. Quickstart (Integrate in 3 Steps)')}
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="rounded-2xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-1.5">
            <div className="text-xs font-bold brand-text tabular-nums">01</div>
            <div className="font-bold text-sm text-[#122622]">
              {tr('স্যান্ডবক্স কী তৈরি করুন', 'Generate Sandbox Key')}
            </div>
            <p className="text-xs text-[#4E5E59] leading-relaxed">
              {tr(
                'মার্চেন্ট ড্যাশবোর্ডের API Key পেজ থেকে বিনামূল্যে sxb_test_... কী নিন — এতে কোনো ব্যালেন্স কাটে না।',
                'Create a free sxb_test_... key from your API Key page with zero balance deduction.'
              )}
            </p>
          </div>
          <div className="rounded-2xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-1.5">
            <div className="text-xs font-bold brand-text tabular-nums">02</div>
            <div className="font-bold text-sm text-[#122622]">
              {tr('টেস্ট নম্বর ও প্লেগ্রাউন্ডে পরীক্ষা', 'Test via Playground & Numbers')}
            </div>
            <p className="text-xs text-[#4E5E59] leading-relaxed">
              {tr(
                'ডেলিভার্ড, ব্যর্থ ও HTTP 400 অবস্থা পরীক্ষা করতে ডকুমেন্টেড টেস্ট নম্বর ও টেস্ট Webhook ব্যবহার করুন।',
                'Verify delivered, failed, and HTTP 400 error handling with sandbox test numbers and webhook.'
              )}
            </p>
          </div>
          <div className="rounded-2xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-1.5">
            <div className="text-xs font-bold brand-text tabular-nums">03</div>
            <div className="font-bold text-sm text-[#122622]">
              {tr('লাইভ কী ও ব্যালেন্সে যান', 'Switch to Live Key & Balance')}
            </div>
            <p className="text-xs text-[#4E5E59] leading-relaxed">
              {tr(
                'ভেরিফাই হয়ে গেলে আপনার সার্ভারে sxb_... লাইভ কী ও লাইভ Webhook URL বসান।',
                'Once verified, swap your server env variable to your live sxb_... key and live webhook URL.'
              )}
            </p>
          </div>
        </div>
      </section>

      {/* 2. Sandbox Test Numbers */}
      <section id="sec-sandbox" className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-bold text-[#122622]">
            {tr('২. ডকুমেন্টেড স্যান্ডবক্স টেস্ট নম্বরসমূহ', '2. Documented Sandbox Test Numbers')}
          </h2>
          <span className="text-xs font-bold brand-text">
            {tr('স্যান্ডবক্স ব্যালেন্স: ১০,০০০ (স্থির)', 'Sandbox Balance: 10,000 (Fixed)')}
          </span>
        </div>
        <p className="text-xs sm:text-sm text-[#4E5E59] leading-relaxed">
          {tr(
            'একই এন্ডপয়েন্টে sxb_test_... কী দিলে সার্ভার নিজে থেকেই ফ্রি স্যান্ডবক্স মোডে কাজ করে — আসল SIM, ওয়ালেট বা গ্রাহক লগে কিছুই যায় না।',
            'Sending an sxb_test_... key to the same /api/v1/* endpoints activates isolated sandbox simulation automatically.'
          )}
        </p>

        <div className="overflow-x-auto border border-[#ECE5DA] rounded-xl">
          <table className="w-full text-left text-xs sm:text-sm">
            <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
              <tr>
                <th className="px-4 py-3 font-semibold">{tr('টেস্ট নম্বর', 'Test Number')}</th>
                <th className="px-4 py-3 font-semibold">{tr('আচরণ', 'Behavior')}</th>
                <th className="px-4 py-3 font-semibold">{tr('ফলাফল', 'Expected Outcome')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0EAE1]">
              {testNumbers.map((item) => (
                <tr key={item.number}>
                  <td className="px-4 py-3 font-mono font-bold text-[#122622] tabular-nums whitespace-nowrap">
                    {item.number}
                  </td>
                  <td className="px-4 py-3 font-semibold text-[#122622] whitespace-nowrap">
                    {language === 'en' ? item.labelEn : item.labelBn}
                  </td>
                  <td className="px-4 py-3 text-[#4E5E59]">
                    {language === 'en' ? item.outcomeEn : item.outcomeBn}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 3. API Endpoints Reference (Single Source of Truth) */}
      <section id="sec-endpoints" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-bold text-[#122622]">
            {tr('৩. API এন্ডপয়েন্ট রেফারেন্স', '3. API Endpoint Reference')}
          </h2>

          <div className="no-print flex flex-wrap gap-1.5">
            {LANG_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCodeLang(opt.id)}
                className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold border cursor-pointer ${
                  codeLang === opt.id
                    ? 'brand-bg text-white border-[var(--brand-primary)]'
                    : 'bg-white text-[#4E5E59] border-[#D8D1C5]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {filteredEndpoints.map((ep) => {
          const snippet = buildApiCodeSnippet({
            endpointId: ep.id,
            lang: codeLang,
            baseUrl,
            mode: 'live',
          });
          const copyKey = `ep-${ep.id}-${codeLang}`;

          return (
            <div
              key={ep.id}
              id={`ep-${ep.id}`}
              className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold ${
                      ep.method === 'POST'
                        ? 'bg-[#EEF6F4] text-[#0E6B5C]'
                        : 'bg-[#FFF3DC] text-[#8A5A00]'
                    }`}
                  >
                    {ep.method}
                  </span>
                  <code className="font-mono text-sm sm:text-base font-bold text-[#122622]">
                    {ep.path}
                  </code>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-xs font-bold text-[#4E5E59]">
                    {language === 'en' ? ep.titleEn : ep.titleBn}
                  </span>
                  <button
                    type="button"
                    data-testid={`docs-try-sandbox-${ep.id}`}
                    onClick={() => {
                      if (onTryInSandbox) {
                        onTryInSandbox(ep.id);
                      } else if (onOpenPlayground) {
                        try {
                          const url = new URL(window.location.href);
                          url.searchParams.set('endpoint', ep.id);
                          window.history.replaceState({}, '', url.pathname + url.search);
                        } catch {
                          // ignore
                        }
                        onOpenPlayground();
                      } else if (onOpenPortal) {
                        onOpenPortal('login');
                      }
                    }}
                    className="no-print min-h-[34px] px-3 py-1 rounded-lg border border-[var(--brand-primary)]/35 bg-[#EEF6F4] brand-text hover:bg-[var(--brand-soft)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                  >
                    <Play className="w-3.5 h-3.5" />
                    {tr('স্যান্ডবক্সে ট্রাই করুন', 'Try in Sandbox')}
                  </button>
                </div>
              </div>

              <p className="text-sm text-[#3B4B46] leading-relaxed">
                {language === 'en' ? ep.summaryEn : ep.summaryBn}
              </p>

              <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] px-3.5 py-2.5 text-xs text-[#3B4B46]">
                <strong>{tr('স্যান্ডবক্স মোড:', 'Sandbox behavior:')} </strong>
                {language === 'en' ? ep.sandboxBehaviorEn : ep.sandboxBehaviorBn}
              </div>

              {ep.bodyFields.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-bold text-[#122622]">
                    {tr('Request Body ফিল্ডসমূহ', 'Request Body Fields')}
                  </div>
                  <div className="overflow-x-auto border border-[#ECE5DA] rounded-xl">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                        <tr>
                          <th className="px-3 py-2 font-semibold">{tr('ফিল্ড', 'Field')}</th>
                          <th className="px-3 py-2 font-semibold">{tr('ধরন', 'Type')}</th>
                          <th className="px-3 py-2 font-semibold">{tr('আবশ্যিক', 'Required')}</th>
                          <th className="px-3 py-2 font-semibold">{tr('বিবরণ', 'Description')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F0EAE1]">
                        {ep.bodyFields.map((f) => (
                          <tr key={f.name}>
                            <td className="px-3 py-2 font-mono font-bold text-[#122622]">{f.name}</td>
                            <td className="px-3 py-2 font-mono text-[#5A6A65]">{f.type}</td>
                            <td className="px-3 py-2 font-semibold">
                              {f.required ? (
                                <span className="text-[#9B1C1C]">{tr('হ্যাঁ', 'Yes')}</span>
                              ) : (
                                <span className="text-[#5A6A65]">{tr('ঐচ্ছিক', 'Optional')}</span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-[#3B4B46]">
                              {language === 'en' ? f.descEn : f.descBn}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#122622] inline-flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5 brand-text" />
                    {LANG_OPTIONS.find((o) => o.id === codeLang)?.label} {tr('উদাহরণ', 'Example')}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopy(copyKey, snippet)}
                    className="no-print min-h-[32px] px-2.5 py-1 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedId === copyKey ? <Check className="w-3.5 h-3.5 brand-text" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedId === copyKey ? tr('কপি হয়েছে', 'Copied') : tr('কপি', 'Copy')}
                  </button>
                </div>
                <pre className="p-4 rounded-xl bg-[#122622] text-[#EEF6F4] text-xs overflow-x-auto leading-relaxed">
                  <code>{snippet}</code>
                </pre>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-bold text-[#4E5E59]">
                  {tr('নমুনা সফল রেসপন্স (JSON)', 'Sample Success Response (JSON)')}
                </div>
                <pre className="p-3.5 rounded-xl bg-[#FAF6F0] border border-[#E5DED3] text-[#122622] text-xs overflow-x-auto leading-relaxed">
                  <code>{JSON.stringify(ep.sampleSuccessJson, null, 2)}</code>
                </pre>
              </div>
            </div>
          );
        })}
      </section>

      {/* 4. Parts, Idempotency & Live Rate Limits */}
      <section id="sec-sms-rules" className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
        <h2 className="text-xl font-bold text-[#122622]">
          {tr('৪. SMS পার্ট গণনা, Idempotency-Key ও রেট লিমিট', '4. SMS Parts, Idempotency & Rate Limits')}
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs sm:text-sm">
          <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-1.5">
            <div className="font-bold text-[#122622]">
              {tr('বাংলা বনাম ইংরেজি পার্টস', 'Bangla vs English Parts')}
            </div>
            <p className="text-xs text-[#4E5E59] leading-relaxed">
              {tr(
                'ইংরেজি (GSM-7): ১৬০ অক্ষর = ১ পার্ট, বেশি হলে প্রতি ১৫৩ অক্ষরে ১ পার্ট। বাংলা/ইমোজি (Unicode): ৭০ অক্ষর = ১ পার্ট, বেশি হলে প্রতি ৬৭ অক্ষরে ১ পার্ট।',
                'English (GSM-7): 160 chars for 1 part, 153 chars/part for multi-part. Bangla/Unicode: 70 chars for 1 part, 67 chars/part for multi-part.'
              )}
            </p>
          </div>

          <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-1.5">
            <div className="font-bold text-[#122622]">Idempotency-Key</div>
            <p className="text-xs text-[#4E5E59] leading-relaxed">
              {tr(
                'অর্ডার বা OTP রিকোয়েস্টে ইউনিক Idempotency-Key হেডার পাঠান — নেটওয়ার্ক রিট্রাই হলেও দ্বিতীয়বার SMS বা চার্জ হবে না।',
                'Pass a unique Idempotency-Key header per order/OTP so network retries return the cached response without double charging.'
              )}
            </p>
          </div>

          <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-1.5">
            <div className="font-bold text-[#122622]">
              {tr('সক্রিয় রেট লিমিট (সার্ভার মান)', 'Active Rate Limits (Live Config)')}
            </div>
            <ul className="text-xs text-[#4E5E59] space-y-1 tabular-nums">
              <li>
                {tr('লাইভ API Key:', 'Live API Key:')} <strong>{formatNumber(rateLimits.sendApiPerMinPerKey)}</strong>{' '}
                {tr('রিকোয়েস্ট / মিনিট', 'req / min')}
              </li>
              <li>
                {tr('স্যান্ডবক্স কী:', 'Sandbox Key:')} <strong>{formatNumber(rateLimits.sandboxApiPerMinPerKey)}</strong>{' '}
                {tr('রিকোয়েস্ট / মিনিট', 'req / min')}
              </li>
              <li>
                {tr('প্রতি IP:', 'Per IP:')} <strong>{formatNumber(rateLimits.sendApiPerMinPerIp)}</strong>{' '}
                {tr('রিকোয়েস্ট / মিনিট', 'req / min')}
              </li>
            </ul>
          </div>
        </div>
      </section>

      {/* 5. Webhooks & HMAC Verification */}
      <section id="sec-webhooks" className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Webhook className="w-5 h-5 brand-text" />
            <h2 className="text-xl font-bold text-[#122622]">
              {tr('৫. ডেলিভারি Webhook ও HMAC-SHA256 যাচাই', '5. Delivery Webhooks & HMAC-SHA256 Verification')}
            </h2>
          </div>

          <div className="no-print flex flex-wrap gap-1.5">
            {(['node', 'php', 'python', 'js'] as const).map((wLang) => (
              <button
                key={wLang}
                type="button"
                onClick={() => setWebhookLang(wLang)}
                className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold border cursor-pointer ${
                  webhookLang === wLang
                    ? 'brand-bg text-white border-[var(--brand-primary)]'
                    : 'bg-white text-[#4E5E59] border-[#D8D1C5]'
                }`}
              >
                {LANG_OPTIONS.find((l) => l.id === wLang)?.label}
              </button>
            ))}
          </div>
        </div>

        <p className="text-xs sm:text-sm text-[#4E5E59] leading-relaxed">
          {tr(
            'প্রতিটি Webhook-এ X-SendX-Signature (sha256=<hex>) ও X-SendX-Event-Id হেডার থাকে। সর্বদা raw request body দিয়ে HMAC যাচাই করুন এবং একই eventId দ্বিতীয়বার এলে নিরাপদে উপেক্ষা করুন।',
            'Every webhook includes X-SendX-Signature (sha256=<hex>) and X-SendX-Event-Id. Verify against the raw request body and deduplicate on eventId.'
          )}
        </p>

        <div className="space-y-2">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleCopy(`wh-${webhookLang}`, buildWebhookVerifySnippet(webhookLang))}
              className="no-print min-h-[32px] px-2.5 py-1 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedId === `wh-${webhookLang}` ? <Check className="w-3.5 h-3.5 brand-text" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedId === `wh-${webhookLang}` ? tr('কপি হয়েছে', 'Copied') : tr('কপি', 'Copy')}
            </button>
          </div>
          <pre className="p-4 rounded-xl bg-[#122622] text-[#EEF6F4] text-xs overflow-x-auto leading-relaxed">
            <code>{buildWebhookVerifySnippet(webhookLang)}</code>
          </pre>
        </div>
      </section>

      {/* 6. Platform Integration Guides */}
      <section id="sec-platforms" className="space-y-4">
        <h2 className="text-xl font-bold text-[#122622]">
          {tr('৬. প্ল্যাটফর্ম গাইড ও OTP রেসিপি', '6. Platform Guides & OTP Recipe')}
        </h2>

        {filteredGuides.map((guide) => {
          const copyKey = `guide-${guide.id}`;
          return (
            <div
              key={guide.id}
              id={`guide-${guide.id}`}
              className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-lg font-bold text-[#122622]">
                  {language === 'en' ? guide.titleEn : guide.titleBn}
                </h3>
                <span className="text-xs font-bold brand-text">
                  {language === 'en' ? guide.badgeEn : guide.badgeBn}
                </span>
              </div>

              <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-3.5 text-xs text-[#7A4F00] flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{language === 'en' ? guide.honestNoteEn : guide.honestNoteBn}</span>
              </div>

              <ol className="list-decimal pl-5 space-y-1 text-xs sm:text-sm text-[#3B4B46]">
                {(language === 'en' ? guide.stepsEn : guide.stepsBn).map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>

              <div className="space-y-1.5">
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void handleCopy(copyKey, guide.code)}
                    className="no-print min-h-[32px] px-2.5 py-1 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] inline-flex items-center gap-1 cursor-pointer"
                  >
                    {copiedId === copyKey ? <Check className="w-3.5 h-3.5 brand-text" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedId === copyKey ? tr('কপি হয়েছে', 'Copied') : tr('কপি', 'Copy')}
                  </button>
                </div>
                <pre className="p-4 rounded-xl bg-[#122622] text-[#EEF6F4] text-xs overflow-x-auto leading-relaxed">
                  <code>{guide.code}</code>
                </pre>
              </div>
            </div>
          );
        })}
      </section>

      {/* 7. Error Codes Reference */}
      <section id="sec-errors" className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 brand-text" />
          <h2 className="text-xl font-bold text-[#122622]">
            {tr('৭. এরর কোড ও সমাধান (Troubleshooting)', '7. Error Codes & Troubleshooting')}
          </h2>
        </div>

        <div className="space-y-3">
          {filteredErrors.map((err) => (
            <div
              key={err.anchor}
              id={err.anchor}
              className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-1.5 scroll-mt-24"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-[#FDF2F2] text-[#9B1C1C] tabular-nums">
                    HTTP {err.httpStatus}
                  </span>
                  <code className="font-mono text-xs font-bold text-[#122622]">{err.errorCode}</code>
                </div>
                <span className="text-xs font-bold text-[#122622]">
                  {language === 'en' ? err.titleEn : err.titleBn}
                </span>
              </div>
              <p className="text-xs text-[#4E5E59]">
                <strong>{tr('কারণ:', 'Cause:')}</strong> {language === 'en' ? err.causeEn : err.causeBn}
              </p>
              <p className="text-xs text-[#0E6B5C]">
                <strong>{tr('সমাধান:', 'Fix:')}</strong> {language === 'en' ? err.fixEn : err.fixBn}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* 8. Developer FAQs (Owner-Editable CMS) */}
      <section id="sec-faqs" className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
        <h2 className="text-xl font-bold text-[#122622]">
          {tr('৮. ডেভেলপার সাধারণ জিজ্ঞাসা (FAQ)', '8. Developer FAQs')}
        </h2>
        <div className="space-y-3">
          {filteredFaqs.map((faq) => (
            <div
              key={faq.id}
              className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-1.5"
              data-no-translate="true"
            >
              <div className="font-bold text-sm text-[#122622]">
                {language === 'en' && faq.questionEn ? faq.questionEn : faq.questionBn}
              </div>
              <p className="text-xs sm:text-sm text-[#3B4B46] leading-relaxed">
                {language === 'en' && faq.answerEn ? faq.answerEn : faq.answerBn}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );

  if (embedded) {
    return content;
  }

  return (
    <div className="min-h-screen bg-[#FAF6F0] text-[#1A2421]">
      <header className="no-print sticky top-0 z-30 bg-[#FAF6F0]/95 backdrop-blur-md border-b border-[#E8E2D9]">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {onNavigateHome && (
              <button
                type="button"
                onClick={onNavigateHome}
                className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                {tr('হোম', 'Home')}
              </button>
            )}
            <BrandWordmark size="md" />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <QuickThemeLangControls compact />
            {onOpenPortal && (
              <button
                type="button"
                onClick={() => onOpenPortal('login')}
                className="min-h-[40px] px-4 py-1.5 rounded-xl brand-bg text-white text-xs sm:text-sm font-semibold cursor-pointer"
              >
                {tr('লগইন', 'Login')}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 py-8">{content}</main>
    </div>
  );
}
