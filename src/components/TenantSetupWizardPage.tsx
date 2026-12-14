import React, { useCallback, useEffect, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  type User,
} from 'firebase/auth';
import {
  CheckCircle2,
  CreditCard,
  Globe,
  Layers,
  Loader2,
  Palette,
  Rocket,
  ShieldCheck,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { getPortalAuth } from '../lib/firebase';
import {
  fetchTenantSetupInfoApi,
  submitTenantSetupStepApi,
  type TenantSetupInfo,
} from '../services/prompt13Service';
import { BRAND_ACCENT_PRESETS } from '../utils/prompt04Rules';
import { BrandWordmark } from './BrandWordmark';
import { usePreferences } from './PreferencesContext';
import { QuickThemeLangControls } from './PreferenceControls';

interface TenantSetupWizardPageProps {
  token: string;
}

export function TenantSetupWizardPage({ token }: TenantSetupWizardPageProps) {
  const { tr } = usePreferences();
  const adminAuth = getPortalAuth('admin');
  const [authUser, setAuthUser] = useState<User | null>(adminAuth.currentUser);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [info, setInfo] = useState<TenantSetupInfo | null>(null);
  const [activeStep, setActiveStep] = useState<number>(1);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Step 1: Claim Account
  const [authMode, setAuthMode] = useState<'register' | 'login'>('register');
  const [ownerName, setOwnerName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Step 2: Branding
  const [brandName, setBrandName] = useState('');
  const [accentColor, setAccentColor] = useState('#0E6B5C');
  const [supportPhone, setSupportPhone] = useState('');
  const [supportEmail, setSupportEmail] = useState('');
  const [logoUrl, setLogoUrl] = useState('');

  // Step 3: Domain
  const [allowedDomains, setAllowedDomains] = useState('');

  // Step 4: PayVerify
  const [pvBaseUrl, setPvBaseUrl] = useState('https://payverify.bd');
  const [pvStoreKey, setPvStoreKey] = useState('');
  const [pvWebhookSecret, setPvWebhookSecret] = useState('');
  const [pvRate, setPvRate] = useState('0.45');
  const [pvMinSms, setPvMinSms] = useState('100');

  // Step 5: First Plan
  const [planName, setPlanName] = useState('স্টার্টার প্যাক');
  const [planSms, setPlanSms] = useState('500');
  const [planPrice, setPlanPrice] = useState('250');

  useEffect(() => {
    const unsub = onAuthStateChanged(adminAuth, (u) => {
      setAuthUser(u);
    });
    return unsub;
  }, [adminAuth]);

  const loadInfo = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchTenantSetupInfoApi(token);
      setInfo(data);
      setBrandName(data.branding.brandName || data.brandName);
      setAccentColor(data.branding.accentColor || '#0E6B5C');
      setSupportPhone(data.branding.supportPhone || '');
      setSupportEmail(data.branding.supportEmail || '');
      setLogoUrl(data.branding.logoUrl || '');
      setAllowedDomains((data.allowedDomains || []).join(', '));
      if (data.payverifyStatus.baseUrl) setPvBaseUrl(data.payverifyStatus.baseUrl);

      // Jump to first incomplete step automatically
      const st = data.setupSteps;
      if (!data.ownerClaimed) setActiveStep(1);
      else if (!st.brandingConfigured) setActiveStep(2);
      else if (!st.domainConfigured) setActiveStep(3);
      else if (!st.payverifyConfigured) setActiveStep(4);
      else if (!st.firstPlanCreated) setActiveStep(5);
      else if (!st.phonePaired) setActiveStep(6);
      else if (!st.testSmsVerified) setActiveStep(7);
      else setActiveStep(8);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'সেটআপ তথ্য লোড করা যায়নি।');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const handleStep1Claim = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setBusy(true);
    try {
      if (!authUser) {
        if (authMode === 'register') {
          await createUserWithEmailAndPassword(adminAuth, email.trim(), password);
        } else {
          await signInWithEmailAndPassword(adminAuth, email.trim(), password);
        }
      }
      const res = await submitTenantSetupStepApi(token, {
        step: 'claim_account',
        ownerName: ownerName.trim() || undefined,
      });
      setFeedback({ type: 'ok', text: res.message || 'অ্যাকাউন্ট সংযুক্ত হয়েছে।' });
      await loadInfo();
      setActiveStep(2);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'অ্যাকাউন্ট সংযুক্ত করা যায়নি।',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveStep = async (
    stepName: string,
    payload: Record<string, unknown>,
    nextStep?: number
  ) => {
    setFeedback(null);
    setBusy(true);
    try {
      const res = await submitTenantSetupStepApi(token, { step: stepName, ...payload });
      setFeedback({ type: 'ok', text: res.message || 'সংরক্ষিত হয়েছে।' });
      await loadInfo();
      if (nextStep) setActiveStep(nextStep);
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'ধাপটি সংরক্ষণ করা যায়নি।',
      });
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAF6F0] flex items-center justify-center p-4">
        <div className="card-surface p-8 border border-[#ECE5DA] flex items-center gap-3 text-sm text-[#3B4B46]">
          <Loader2 className="w-5 h-5 animate-spin brand-text" />
          <span>প্রোভাইডার সেটআপ লোড হচ্ছে...</span>
        </div>
      </div>
    );
  }

  if (loadError || !info) {
    return (
      <div className="min-h-screen bg-[#FAF6F0] flex items-center justify-center p-4">
        <div className="card-surface max-w-md w-full p-7 border border-[#ECE5DA] text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[#FDF2F2] text-[#9B1C1C] mx-auto flex items-center justify-center">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-[#122622]">সেটআপ লিংক পাওয়া যায়নি</h1>
          <p className="text-sm text-[#5A6A65]">{loadError || 'এই সেটআপ লিংকটি সঠিক নয়।'} </p>
        </div>
      </div>
    );
  }

  const stepsMeta = [
    { id: 1, label: 'মালিক অ্যাকাউন্ট', done: info.setupSteps.accountClaimed, icon: ShieldCheck },
    { id: 2, label: 'ব্র্যান্ডিং ও রঙ', done: info.setupSteps.brandingConfigured, icon: Palette },
    { id: 3, label: 'ডোমেইন যাচাই', done: info.setupSteps.domainConfigured, icon: Globe },
    { id: 4, label: 'PayVerify পেমেন্ট', done: info.setupSteps.payverifyConfigured, icon: CreditCard },
    { id: 5, label: 'প্রথম প্যাকেজ', done: info.setupSteps.firstPlanCreated, icon: Layers },
    { id: 6, label: 'ফোন পেয়ার', done: info.setupSteps.phonePaired, icon: Smartphone },
    { id: 7, label: 'টেস্ট SMS', done: info.setupSteps.testSmsVerified, icon: Sparkles },
    { id: 8, label: 'প্যানেল চালু', done: info.setupCompleted, icon: Rocket },
  ];

  const completedCount = stepsMeta.filter((s) => s.done).length;

  return (
    <div className="min-h-screen bg-[#FAF6F0] text-[#1A2421] flex flex-col">
      <header className="sticky top-0 z-20 bg-[#FAF6F0]/95 backdrop-blur-sm border-b border-[#ECE5DA]">
        <div className="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandWordmark size="md" />
            <span className="text-xs px-2 py-0.5 rounded-md brand-soft-bg brand-text font-semibold truncate">
              {info.brandName} সেটআপ
            </span>
          </div>
          <QuickThemeLangControls compact />
        </div>
      </header>

      <main className="flex-1 max-w-5xl w-full mx-auto px-4 py-6 sm:py-8 space-y-6">
        <div className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 className="text-2xl font-bold text-[#122622]">
                {info.brandName} — গাইডেড অনবোর্ডিং
              </h1>
              <p className="text-sm text-[#5A6A65]">
                পোর্টাল লিংক:{' '}
                <span className="font-mono brand-text" data-no-translate="true">
                  /t/{info.slug}
                </span>{' '}
                · ডোমেইন:{' '}
                <span className="font-mono" data-no-translate="true">
                  {info.boundDomain}
                </span>
              </p>
            </div>
            <div className="text-sm font-bold brand-text tabular-nums">
              {completedCount} / 8 ধাপ সম্পন্ন
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
            {stepsMeta.map((s) => {
              const Icon = s.icon;
              const isCurrent = activeStep === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setActiveStep(s.id)}
                  className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer space-y-1 ${
                    isCurrent
                      ? 'brand-bg text-white border-[var(--brand-primary)]'
                      : s.done
                        ? 'brand-soft-bg brand-text border-[var(--brand-primary)]/30'
                        : 'bg-[#FAF6F0] border-[#E2DBD0] text-[#4E5E59]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <Icon className="w-4 h-4" />
                    {s.done && <CheckCircle2 className="w-3.5 h-3.5" />}
                  </div>
                  <div className="text-[11px] font-semibold leading-tight">
                    {s.id}. {s.label}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {feedback && (
          <div
            role={feedback.type === 'err' ? 'alert' : 'status'}
            className={`rounded-2xl p-4 text-sm font-medium ${
              feedback.type === 'err'
                ? 'bg-[#FDF2F2] border border-[#F5C6C6] text-[#9B1C1C]'
                : 'brand-soft-bg border border-[var(--brand-primary)]/20 brand-text'
            }`}
          >
            {feedback.text}
          </div>
        )}

        <div className="card-surface p-5 sm:p-7 border border-[#ECE5DA] space-y-5">
          {activeStep === 1 && (
            <form onSubmit={handleStep1Claim} className="space-y-4">
              <h2 className="text-xl font-bold text-[#122622]">
                ধাপ ১: প্রোভাইডার মালিক অ্যাকাউন্ট তৈরি বা সংযুক্ত করুন
              </h2>
              {info.ownerClaimed && authUser ? (
                <div className="rounded-xl brand-soft-bg p-4 text-sm brand-text space-y-2">
                  <div>
                    মালিক অ্যাকাউন্ট ইতিমধ্যেই সংযুক্ত: <strong>{authUser.email}</strong>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveStep(2)}
                    className="min-h-[42px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
                  >
                    পরবর্তী ধাপে যান
                  </button>
                </div>
              ) : (
                <>
                  {!authUser && (
                    <>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setAuthMode('register')}
                          className={`min-h-[40px] px-4 rounded-xl text-xs font-semibold cursor-pointer ${
                            authMode === 'register' ? 'brand-bg text-white' : 'bg-[#FAF6F0] text-[#3B4B46]'
                          }`}
                        >
                          নতুন অ্যাকাউন্ট তৈরি
                        </button>
                        <button
                          type="button"
                          onClick={() => setAuthMode('login')}
                          className={`min-h-[40px] px-4 rounded-xl text-xs font-semibold cursor-pointer ${
                            authMode === 'login' ? 'brand-bg text-white' : 'bg-[#FAF6F0] text-[#3B4B46]'
                          }`}
                        >
                          আগে থেকে অ্যাকাউন্ট আছে (লগইন)
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        {authMode === 'register' && (
                          <div className="space-y-1 sm:col-span-2">
                            <label className="block text-sm font-medium text-[#2A3A35]">আপনার নাম</label>
                            <input
                              type="text"
                              value={ownerName}
                              onChange={(e) => setOwnerName(e.target.value)}
                              placeholder="যেমন: রাকিবুল ইসলাম"
                              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                            />
                          </div>
                        )}
                        <div className="space-y-1">
                          <label className="block text-sm font-medium text-[#2A3A35]">ইমেইল *</label>
                          <input
                            type="email"
                            required
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="block text-sm font-medium text-[#2A3A35]">পাসওয়ার্ড *</label>
                          <input
                            type="password"
                            required
                            minLength={6}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                          />
                        </div>
                      </div>
                    </>
                  )}
                  <button
                    type="submit"
                    disabled={busy}
                    className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer disabled:opacity-60"
                  >
                    {busy ? 'অপেক্ষা করুন...' : 'অ্যাকাউন্ট সংযুক্ত করে এগিয়ে যান'}
                  </button>
                </>
              )}
            </form>
          )}

          {activeStep === 2 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveStep(
                  'branding',
                  { brandName, accentColor, supportPhone, supportEmail, logoUrl },
                  3
                );
              }}
              className="space-y-4"
            >
              <h2 className="text-xl font-bold text-[#122622]">ধাপ ২: আপনার ব্র্যান্ড ও রঙ সাজান</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1">
                  <label className="block text-sm font-medium text-[#2A3A35]">ব্র্যান্ডের নাম *</label>
                  <input
                    type="text"
                    required
                    value={brandName}
                    onChange={(e) => setBrandName(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-sm font-medium text-[#2A3A35]">সাপোর্ট ফোন</label>
                  <input
                    type="text"
                    value={supportPhone}
                    onChange={(e) => setSupportPhone(e.target.value)}
                    placeholder="017XXXXXXXX"
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-sm font-medium text-[#2A3A35]">সাপোর্ট ইমেইল</label>
                  <input
                    type="email"
                    value={supportEmail}
                    onChange={(e) => setSupportEmail(e.target.value)}
                    placeholder="support@yourdomain.com"
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-sm font-medium text-[#2A3A35]">লোগো URL (ঐচ্ছিক)</label>
                  <input
                    type="url"
                    value={logoUrl}
                    onChange={(e) => setLogoUrl(e.target.value)}
                    placeholder="https://..."
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <span className="block text-sm font-medium text-[#2A3A35]">থিম রঙ নির্বাচন করুন</span>
                <div className="flex flex-wrap gap-2">
                  {BRAND_ACCENT_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setAccentColor(p.primary)}
                      className={`min-h-[40px] px-3 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 cursor-pointer ${
                        accentColor.toLowerCase() === p.primary.toLowerCase()
                          ? 'border-[#122622] bg-[#FAF6F0]'
                          : 'border-[#D8D1C5] bg-white'
                      }`}
                    >
                      <span
                        className="w-3.5 h-3.5 rounded-full"
                        style={{ backgroundColor: p.primary }}
                      />
                      {p.nameBn}
                    </button>
                  ))}
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
              >
                {busy ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করে পরবর্তী ধাপে যান'}
              </button>
            </form>
          )}

          {activeStep === 3 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveStep('domain', { allowedDomains }, 4);
              }}
              className="space-y-4"
            >
              <h2 className="text-xl font-bold text-[#122622]">ধাপ ৩: ডোমেইন ও লিংক কনফিগারেশন</h2>
              <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-4 text-sm space-y-1">
                <div>
                  প্রাইমারি ডোমেইন:{' '}
                  <strong className="font-mono" data-no-translate="true">
                    {info.boundDomain}
                  </strong>
                </div>
                <div>
                  বিল্ট-ইন পোর্টাল লিংক:{' '}
                  <strong className="font-mono brand-text" data-no-translate="true">
                    /t/{info.slug}
                  </strong>
                </div>
              </div>
              <div className="space-y-1">
                <label className="block text-sm font-medium text-[#2A3A35]">
                  অতিরিক্ত ডোমেইন (ঐচ্ছিক, কমা দিয়ে লিখুন)
                </label>
                <input
                  type="text"
                  value={allowedDomains}
                  onChange={(e) => setAllowedDomains(e.target.value)}
                  placeholder="panel.yourdomain.com"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
              >
                {busy ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করে ধাপ ৪-এ যান'}
              </button>
            </form>
          )}

          {activeStep === 4 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveStep(
                  'payverify',
                  {
                    baseUrl: pvBaseUrl,
                    storeKey: pvStoreKey,
                    webhookSecret: pvWebhookSecret,
                    topUpRateBdt: Number(pvRate),
                    minTopUpSms: Number(pvMinSms),
                  },
                  5
                );
              }}
              className="space-y-4"
            >
              <h2 className="text-xl font-bold text-[#122622]">ধাপ ৪: PayVerify পেমেন্ট সেটআপ</h2>
              {info.payverifyStatus.configured && (
                <div className="rounded-xl brand-soft-bg p-3 text-xs brand-text">
                  আগের কী সংরক্ষিত আছে ({info.payverifyStatus.storeKeyMasked} · সংরক্ষিত)। পরিবর্তন করতে চাইলে নতুন কী লিখুন।
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1 sm:col-span-2">
                  <label className="block text-sm font-medium text-[#2A3A35]">PayVerify Base URL *</label>
                  <input
                    type="url"
                    required
                    value={pvBaseUrl}
                    onChange={(e) => setPvBaseUrl(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-sm font-medium text-[#2A3A35]">
                    Store Key {info.payverifyStatus.configured ? '(সংরক্ষিত — বদলাতে চাইলে লিখুন)' : '*'}
                  </label>
                  <input
                    type="password"
                    required={!info.payverifyStatus.configured}
                    value={pvStoreKey}
                    onChange={(e) => setPvStoreKey(e.target.value)}
                    placeholder={info.payverifyStatus.storeKeyMasked || 'আপনার Store Key'}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-sm font-medium text-[#2A3A35]">
                    Webhook Secret {info.payverifyStatus.configured ? '(সংরক্ষিত — বদলাতে চাইলে লিখুন)' : '*'}
                  </label>
                  <input
                    type="password"
                    required={!info.payverifyStatus.configured}
                    value={pvWebhookSecret}
                    onChange={(e) => setPvWebhookSecret(e.target.value)}
                    placeholder={info.payverifyStatus.webhookSecretMasked || 'আপনার Webhook Secret'}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-sm font-medium text-[#2A3A35]">প্রতি SMS টপ-আপ দর (৳)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.1"
                    value={pvRate}
                    onChange={(e) => setPvRate(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm tabular-nums"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-sm font-medium text-[#2A3A35]">ন্যূনতম টপ-আপ (SMS)</label>
                  <input
                    type="number"
                    min="10"
                    value={pvMinSms}
                    onChange={(e) => setPvMinSms(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm tabular-nums"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
                >
                  {busy ? 'সংরক্ষণ হচ্ছে...' : 'PayVerify সংরক্ষণ করুন'}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveStep(5)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
                >
                  পরে সেট করব
                </button>
              </div>
            </form>
          )}

          {activeStep === 5 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveStep(
                  'first_plan',
                  { name: planName, smsCount: Number(planSms), priceBdt: Number(planPrice) },
                  6
                );
              }}
              className="space-y-4"
            >
              <h2 className="text-xl font-bold text-[#122622]">ধাপ ৫: প্রথম SMS প্যাকেজ তৈরি করুন</h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div className="space-y-1">
                  <label className="block text-sm font-medium text-[#2A3A35]">প্যাকেজের নাম</label>
                  <input
                    type="text"
                    required
                    value={planName}
                    onChange={(e) => setPlanName(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-sm font-medium text-[#2A3A35]">SMS সংখ্যা</label>
                  <input
                    type="number"
                    min={10}
                    required
                    value={planSms}
                    onChange={(e) => setPlanSms(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm tabular-nums"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-sm font-medium text-[#2A3A35]">মূল্য (৳)</label>
                  <input
                    type="number"
                    min={10}
                    required
                    value={planPrice}
                    onChange={(e) => setPlanPrice(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm tabular-nums"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
                >
                  {busy ? 'তৈরি হচ্ছে...' : 'প্যাকেজ যোগ করে এগিয়ে যান'}
                </button>
                {info.plansCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveStep(6)}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
                  >
                    পরবর্তী ধাপে যান
                  </button>
                )}
              </div>
            </form>
          )}

          {activeStep === 6 && (
            <div className="space-y-4">
              <h2 className="text-xl font-bold text-[#122622]">ধাপ ৬: আপনার প্রথম গেটওয়ে ফোন পেয়ার করুন</h2>
              <p className="text-sm text-[#4E5E59] leading-relaxed">
                আপনার প্রোভাইডার অ্যাডমিন প্যানেলের <strong>গেটওয়ে ফোন</strong> অংশে গিয়ে পেয়ারিং কোড তৈরি করুন এবং Android ফোন অ্যাপটি পেয়ার করুন।
              </p>
              <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-4 text-sm">
                সক্রিয় গেটওয়ে ফোন: <strong>{info.activePhonesCount}টি</strong>
              </div>
              <div className="flex flex-wrap gap-2.5">
                <a
                  href={`/t/${encodeURIComponent(info.slug)}/admin/gateway`}
                  target="_blank"
                  rel="noreferrer"
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#122622] inline-flex items-center gap-2"
                >
                  অ্যাডমিন গেটওয়ে খুলুন
                </a>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveStep('check_phone_and_test', {}, 7)}
                  className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
                >
                  ফোন যাচাই করে পরবর্তী ধাপে যান
                </button>
              </div>
            </div>
          )}

          {activeStep === 7 && (
            <div className="space-y-4">
              <h2 className="text-xl font-bold text-[#122622]">ধাপ ৭: টেস্ট SMS যাচাই</h2>
              <p className="text-sm text-[#4E5E59] leading-relaxed">
                গেটওয়ে ফোন থেকে একটি টেস্ট SMS পাঠিয়ে দেখুন ডেলিভারি ঠিকমতো কাজ করছে কিনা।
              </p>
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void handleSaveStep('check_phone_and_test', { markTestVerified: true }, 8)
                  }
                  className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
                >
                  টেস্ট SMS যাচাই সম্পন্ন / এগিয়ে যান
                </button>
              </div>
            </div>
          )}

          {activeStep === 8 && (
            <div className="space-y-4">
              <h2 className="text-xl font-bold text-[#122622]">
                ধাপ ৮: প্রোভাইডার প্যানেল সবার জন্য উন্মুক্ত করুন
              </h2>
              <p className="text-sm text-[#4E5E59] leading-relaxed">
                লঞ্চ নিশ্চিত না করা পর্যন্ত আপনার <span className="font-mono" data-no-translate="true">/t/{info.slug}</span> পেজে &ldquo;শীঘ্রই আসছে&rdquo; বার্তা দেখাবে। নিচের বাটনে ক্লিক করলে প্যানেলটি চালু হয়ে যাবে।
              </p>
              {info.setupCompleted ? (
                <div className="rounded-xl brand-soft-bg p-4 text-sm brand-text space-y-3">
                  <div className="font-bold">আপনার প্রোভাইডার প্যানেল সফলভাবে চালু হয়েছে!</div>
                  <div className="flex flex-wrap gap-2.5">
                    <a
                      href={`/t/${encodeURIComponent(info.slug)}`}
                      className="min-h-[40px] px-4 py-2 rounded-xl brand-bg text-white text-xs font-semibold inline-flex items-center"
                    >
                      পাবলিক হোমপেজ
                    </a>
                    <a
                      href={`/t/${encodeURIComponent(info.slug)}/login`}
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] inline-flex items-center"
                    >
                      মার্চেন্ট পোর্টাল
                    </a>
                    <a
                      href={`/t/${encodeURIComponent(info.slug)}/admin`}
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] inline-flex items-center"
                    >
                      প্রোভাইডার অ্যাডমিন প্যানেল
                    </a>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveStep('complete', {})}
                  className="min-h-[46px] px-6 py-2.5 rounded-xl brand-bg text-white text-sm font-bold inline-flex items-center gap-2 cursor-pointer"
                >
                  <Rocket className="w-4 h-4" />
                  {busy ? 'চালু হচ্ছে...' : tr('প্যানেল চালু করুন', 'Launch Provider Portal')}
                </button>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
