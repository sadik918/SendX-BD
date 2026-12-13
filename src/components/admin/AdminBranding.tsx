import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  FileText,
  Info,
  Palette,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  resetAdminBranding,
  saveAdminBranding,
  savePublicSiteContentApi,
  setAdminEditionMode,
} from '../../services/firestoreService';
import {
  fetchPublicDeveloperDocsApi,
  saveAdminDeveloperDocsApi,
} from '../../services/prompt12Service';
import type {
  DeveloperFaqItem,
  EditionAuditRecord,
  PublicFaqItem,
  PublicSiteContent,
} from '../../types/models';
import {
  BRAND_ACCENT_PRESETS,
  resolveAccentPreset,
  type EditionMode,
} from '../../utils/prompt04Rules';
import { DEFAULT_DEVELOPER_DOCS_CMS } from '../../utils/prompt12Rules';
import { formatDateTime } from '../../utils/smsUtils';
import { useBrand } from '../BrandContext';
import { BrandWordmark } from '../BrandWordmark';
import { Modal } from '../Modal';

interface AdminBrandingProps {
  editionAudits: EditionAuditRecord[];
  publicSiteContent: PublicSiteContent;
  onShowToast?: (msg: string, type?: 'success' | 'error') => void;
}

async function resizeLogoFileToDataUrl(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('শুধুমাত্র PNG, JPG অথবা WebP লোগো আপলোড করা যাবে।');
  }
  if (file.size > 4 * 1024 * 1024) {
    throw new Error('লোগো ফাইলের আকার ৪ MB-এর কম হতে হবে।');
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('লোগো ফাইল পড়া যায়নি।'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('ছবিটি সঠিক ফরম্যাটে নেই।'));
      img.onload = () => {
        const maxSide = 256;
        let w = img.width;
        let h = img.height;
        if (w > maxSide || h > maxSide) {
          const ratio = Math.min(maxSide / w, maxSide / h);
          w = Math.max(1, Math.round(w * ratio));
          h = Math.max(1, Math.round(h * ratio));
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('লোগো প্রক্রিয়াকরণ সম্ভব হয়নি।'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        // Prefer PNG for crisp transparency; fallback to webp/jpeg if too large
        let dataUrl = canvas.toDataURL('image/png');
        if (dataUrl.length > 120_000) {
          dataUrl = canvas.toDataURL('image/webp', 0.85);
        }
        if (dataUrl.length > 120_000) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        }
        if (dataUrl.length > 135_000) {
          reject(new Error('লোগো ছবিটি অনেক বড় — অনুগ্রহ করে ছোট লোগো ব্যবহার করুন।'));
          return;
        }
        resolve(dataUrl);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export function AdminBranding({
  editionAudits,
  publicSiteContent,
  onShowToast,
}: AdminBrandingProps) {
  const { branding, edition } = useBrand();

  const [brandName, setBrandName] = useState(branding.brandName);
  const [accentColor, setAccentColor] = useState(branding.accentColor);
  const [pendingLogoUrl, setPendingLogoUrl] = useState<string>('');
  const [supportPhone, setSupportPhone] = useState(branding.supportPhone);
  const [supportEmail, setSupportEmail] = useState(branding.supportEmail);
  const [minAppVersion, setMinAppVersion] = useState(branding.minAppVersion);
  const [latestVersion, setLatestVersion] = useState(branding.latestVersion);
  const [seoTitle, setSeoTitle] = useState(branding.seoTitle || '');
  const [seoDescription, setSeoDescription] = useState(branding.seoDescription || '');
  const [ogImageUrl, setOgImageUrl] = useState(branding.ogImageUrl || '');

  const [savingBrand, setSavingBrand] = useState(false);
  const [brandError, setBrandError] = useState<string | null>(null);
  const [brandSuccess, setBrandSuccess] = useState<string | null>(null);

  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetting, setResetting] = useState(false);

  const [pendingEditionTarget, setPendingEditionTarget] = useState<EditionMode | null>(null);
  const [switchingEdition, setSwitchingEdition] = useState(false);
  const [editionNotice, setEditionNotice] = useState<string | null>(null);
  const [editionError, setEditionError] = useState<string | null>(null);

  // Public CMS state
  const [faqs, setFaqs] = useState<PublicFaqItem[]>(publicSiteContent.faqs);
  const [termsText, setTermsText] = useState(publicSiteContent.termsText);
  const [privacyText, setPrivacyText] = useState(publicSiteContent.privacyText);
  const [refundText, setRefundText] = useState(publicSiteContent.refundText);
  const [savingCms, setSavingCms] = useState(false);
  const [cmsFeedback, setCmsFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Developer Docs CMS state (/docs)
  const [devIntroBn, setDevIntroBn] = useState(DEFAULT_DEVELOPER_DOCS_CMS.introBn);
  const [devIntroEn, setDevIntroEn] = useState(DEFAULT_DEVELOPER_DOCS_CMS.introEn);
  const [devFaqs, setDevFaqs] = useState<DeveloperFaqItem[]>(DEFAULT_DEVELOPER_DOCS_CMS.faqs);
  const [savingDevDocs, setSavingDevDocs] = useState(false);
  const [devDocsFeedback, setDevDocsFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  useEffect(() => {
    setBrandName(branding.brandName);
    setAccentColor(branding.accentColor);
    setSupportPhone(branding.supportPhone);
    setSupportEmail(branding.supportEmail);
    setMinAppVersion(branding.minAppVersion);
    setLatestVersion(branding.latestVersion);
    setSeoTitle(branding.seoTitle || '');
    setSeoDescription(branding.seoDescription || '');
    setOgImageUrl(branding.ogImageUrl || '');
  }, [branding]);

  useEffect(() => {
    setFaqs(publicSiteContent.faqs);
    setTermsText(publicSiteContent.termsText);
    setPrivacyText(publicSiteContent.privacyText);
    setRefundText(publicSiteContent.refundText);
  }, [publicSiteContent]);

  useEffect(() => {
    let active = true;
    void fetchPublicDeveloperDocsApi()
      .then((res) => {
        if (!active) return;
        setDevIntroBn(res.cms.introBn);
        setDevIntroEn(res.cms.introEn);
        setDevFaqs(res.cms.faqs);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const previewLogoUrl = pendingLogoUrl || branding.logoUrl;
  const activePreset = resolveAccentPreset(accentColor);

  const handleLogoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBrandError(null);
    setBrandSuccess(null);
    try {
      const dataUrl = await resizeLogoFileToDataUrl(file);
      setPendingLogoUrl(dataUrl);
    } catch (err) {
      setBrandError(err instanceof Error ? err.message : 'লোগো আপলোড করা যায়নি।');
    } finally {
      e.target.value = '';
    }
  };

  const handleSaveBrand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingBrand) return;
    setBrandError(null);
    setBrandSuccess(null);
    setSavingBrand(true);
    try {
      const res = await saveAdminBranding({
        brandName,
        accentColor,
        ...(pendingLogoUrl ? { logoUrl: pendingLogoUrl } : {}),
        supportPhone,
        supportEmail,
        minAppVersion,
        latestVersion,
        seoTitle,
        seoDescription,
        ogImageUrl,
      });
      setPendingLogoUrl('');
      setBrandSuccess(res.message);
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ব্র্যান্ডিং সংরক্ষণ করা যায়নি।';
      setBrandError(msg);
      onShowToast?.(msg, 'error');
    } finally {
      setSavingBrand(false);
    }
  };

  const handleAddFaq = () => {
    setFaqs((prev) => [
      ...prev,
      { id: `faq_${Date.now().toString(36)}`, question: '', answer: '' },
    ]);
  };

  const handleUpdateFaq = (index: number, field: 'question' | 'answer', value: string) => {
    setFaqs((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, [field]: value } : item))
    );
  };

  const handleRemoveFaq = (index: number) => {
    setFaqs((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleSaveCms = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingCms) return;
    setCmsFeedback(null);
    const cleanedFaqs = faqs
      .map((f, idx) => ({
        id: f.id || `faq_${idx + 1}`,
        question: f.question.trim(),
        answer: f.answer.trim(),
      }))
      .filter((f) => f.question && f.answer);

    if (cleanedFaqs.length === 0) {
      const msg = 'কমপক্ষে ১টি প্রশ্ন ও উত্তর লিখুন।';
      setCmsFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
      return;
    }

    setSavingCms(true);
    try {
      const res = await savePublicSiteContentApi({
        faqs: cleanedFaqs,
        termsText,
        privacyText,
        refundText,
      });
      setCmsFeedback({ type: 'ok', text: res.message });
      onShowToast?.(res.message, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'পাবলিক কন্টেন্ট সংরক্ষণ করা যায়নি।';
      setCmsFeedback({ type: 'err', text: msg });
      onShowToast?.(msg, 'error');
    } finally {
      setSavingCms(false);
    }
  };

  const handleAddDevFaq = () => {
    setDevFaqs((prev) => [
      ...prev,
      {
        id: `dev_faq_${Date.now().toString(36)}`,
        questionBn: '',
        questionEn: '',
        answerBn: '',
        answerEn: '',
      },
    ]);
  };

  const handleUpdateDevFaq = (
    index: number,
    field: 'questionBn' | 'questionEn' | 'answerBn' | 'answerEn',
    value: string
  ) => {
    setDevFaqs((prev) => prev.map((item, idx) => (idx === index ? { ...item, [field]: value } : item)));
  };

  const handleRemoveDevFaq = (index: number) => {
    setDevFaqs((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleSaveDevDocs = async (e: React.FormEvent) => {
    e.preventDefault();
    setDevDocsFeedback(null);
    const cleanedFaqs = devFaqs
      .map((f, idx) => ({
        id: f.id || `dev_faq_${idx + 1}`,
        questionBn: f.questionBn.trim(),
        questionEn: f.questionEn.trim(),
        answerBn: f.answerBn.trim(),
        answerEn: f.answerEn.trim(),
      }))
      .filter((f) => f.questionBn && f.answerBn);

    if (!devIntroBn.trim()) {
      setDevDocsFeedback({ type: 'err', text: 'ডক্স পরিচিতি (বাংলা) লেখা আবশ্যক।' });
      return;
    }

    setSavingDevDocs(true);
    try {
      const res = await saveAdminDeveloperDocsApi({
        introBn: devIntroBn.trim(),
        introEn: devIntroEn.trim(),
        faqs: cleanedFaqs.length > 0 ? cleanedFaqs : DEFAULT_DEVELOPER_DOCS_CMS.faqs,
      });
      setDevIntroBn(res.cms.introBn);
      setDevIntroEn(res.cms.introEn);
      setDevFaqs(res.cms.faqs);
      setDevDocsFeedback({ type: 'ok', text: res.message });
    } catch (err) {
      setDevDocsFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'ডেভেলপার ডক্স সংরক্ষণ করা যায়নি।',
      });
    } finally {
      setSavingDevDocs(false);
    }
  };

  const handleConfirmResetBrand = async () => {
    setResetting(true);
    setBrandError(null);
    setBrandSuccess(null);
    try {
      const res = await resetAdminBranding();
      setPendingLogoUrl('');
      setResetModalOpen(false);
      setBrandSuccess(res.message);
    } catch (err) {
      setBrandError(err instanceof Error ? err.message : 'আসল ব্র্যান্ডে ফেরা যায়নি।');
    } finally {
      setResetting(false);
    }
  };

  const handleConfirmEditionSwitch = async () => {
    if (!pendingEditionTarget) return;
    setSwitchingEdition(true);
    setEditionError(null);
    setEditionNotice(null);
    try {
      const res = await setAdminEditionMode(pendingEditionTarget);
      setEditionNotice(res.message);
      setPendingEditionTarget(null);
    } catch (err) {
      setEditionError(err instanceof Error ? err.message : 'এডিশন মোড পরিবর্তন করা যায়নি।');
    } finally {
      setSwitchingEdition(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">ব্র্যান্ডিং ও এডিশন</h1>
        <button
          type="button"
          onClick={() => setResetModalOpen(true)}
          data-testid="reset-branding-btn"
          className="min-h-[42px] px-4 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm font-semibold text-[#4E5E59] hover:bg-[#FAF6F0] inline-flex items-center gap-2 cursor-pointer"
        >
          <RotateCcw className="w-4 h-4" />
          আসল ব্র্যান্ডে ফিরুন
        </button>
      </div>

      {/* Honest No-Masking Note */}
      <div className="card-surface p-4 border border-[#ECE5DA] flex items-start gap-3 text-sm text-[#3B4B46]">
        <Info className="w-5 h-5 brand-text shrink-0 mt-0.5" />
        <p className="leading-relaxed">
          এখানে সেট করা ব্র্যান্ডের নাম, লোগো ও রঙ ওয়েবসাইট, রিচার্জ পেজ এবং গেটওয়ে অ্যাপে দেখাবে। তবে SMS সবসময় গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে পাঠানো হয় — কোনো ব্র্যান্ড-নেম মাস্কিং হয় না।
        </p>
      </div>

      {/* Branding Form + Live Preview (Mobile-first stacked, 2-col on desktop) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Live Preview Card FIRST on mobile so owner sees brand changes right away */}
        <div className="lg:col-span-5 lg:order-2 space-y-3">
          <div className="card-surface p-5 border border-[#ECE5DA] space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-[#122622] inline-flex items-center gap-1.5">
                <Palette className="w-4 h-4 brand-text" />
                লাইভ প্রিভিউ
              </span>
              <span className="text-xs text-[#6B7A75]">মোবাইল ও প্যানেল</span>
            </div>

            {/* Simulated Landing Header */}
            <div className="rounded-2xl bg-[#FAF6F0] border border-[#E5DED3] p-3.5 space-y-2.5">
              <div className="text-[11px] font-semibold text-[#6B7A75]">ল্যান্ডিং হেডার</div>
              <div className="bg-white rounded-xl border border-[#ECE5DA] px-3.5 h-12 flex items-center justify-between gap-2">
                <BrandWordmark
                  size="sm"
                  override={{
                    brandName: brandName.trim() || 'SendX BD',
                    logoUrl: previewLogoUrl,
                    accentColor: activePreset.primary,
                  }}
                />
                <span
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold text-white whitespace-nowrap"
                  style={{ backgroundColor: activePreset.primary }}
                >
                  {edition.mode === 'single_user' ? 'লগইন' : 'শুরু করুন'}
                </span>
              </div>
            </div>

            {/* Simulated Panel Header */}
            <div className="rounded-2xl bg-[#FAF6F0] border border-[#E5DED3] p-3.5 space-y-2.5">
              <div className="text-[11px] font-semibold text-[#6B7A75]">প্যানেল হেডার</div>
              <div className="bg-white rounded-xl border border-[#ECE5DA] px-3.5 h-12 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <BrandWordmark
                    size="sm"
                    override={{
                      brandName: brandName.trim() || 'SendX BD',
                      logoUrl: previewLogoUrl,
                      accentColor: activePreset.primary,
                    }}
                  />
                  <span className="text-[11px] font-bold text-[#A66E0A]">অ্যাডমিন</span>
                </div>
                <span
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap"
                  style={{
                    backgroundColor: activePreset.soft,
                    color: activePreset.primary,
                  }}
                >
                  ড্যাশবোর্ড
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Settings Form */}
        <form
          onSubmit={handleSaveBrand}
          className="lg:col-span-7 lg:order-1 card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5"
        >
          <div className="space-y-1.5">
            <label htmlFor="brand-name-input" className="block text-sm font-semibold text-[#122622]">
              ব্র্যান্ডের নাম
            </label>
            <input
              id="brand-name-input"
              type="text"
              required
              maxLength={60}
              value={brandName}
              onChange={(e) => setBrandName(e.target.value)}
              placeholder="SendX BD"
              className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl bg-[#FAF6F0]/60 border border-[#D8D1C5] text-[15px] focus:outline-none focus:bg-white focus:border-[var(--brand-primary)]"
            />
          </div>

          {/* Logo Upload */}
          <div className="space-y-2">
            <span className="block text-sm font-semibold text-[#122622]">ব্র্যান্ড লোগো (ঐচ্ছিক)</span>
            <div className="rounded-xl bg-[#FAF6F0] border border-[#E5DED3] p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {previewLogoUrl ? (
                  <img
                    src={previewLogoUrl}
                    alt="লোগো প্রিভিউ"
                    className="w-12 h-12 rounded-xl object-contain bg-white border border-[#E2DBD0] p-1 shrink-0"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-xl bg-white border border-dashed border-[#D8D1C5] flex items-center justify-center text-[#6B7A75] shrink-0">
                    <Upload className="w-5 h-5" />
                  </div>
                )}
                <div className="text-xs space-y-0.5">
                  <div className="font-semibold text-[#122622]">
                    {pendingLogoUrl
                      ? 'নতুন লোগো নির্বাচিত (সংরক্ষণ করুন)'
                      : branding.logoUrl
                        ? 'লোগো আপলোড করা আছে · সংরক্ষিত'
                        : 'কোনো লোগো আপলোড করা হয়নি'}
                  </div>
                  <div className="text-[#6B7A75]">
                    PNG, JPG বা WebP। খালি রাখলে আগের সংরক্ষিত লোগো মুছে যাবে না।
                  </div>
                </div>
              </div>

              <label className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] hover:bg-[#F5EFE6] inline-flex items-center gap-1.5 cursor-pointer">
                <Upload className="w-3.5 h-3.5 brand-text" />
                {previewLogoUrl ? 'পরিবর্তন করুন' : 'লোগো আপলোড'}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => void handleLogoFileChange(e)}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          {/* Accent Color Swatches */}
          <div className="space-y-2">
            <span className="block text-sm font-semibold text-[#122622]">প্রধান রঙ (Accent Color)</span>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {BRAND_ACCENT_PRESETS.map((preset) => {
                const selected = activePreset.primary === preset.primary;
                return (
                  <button
                    key={preset.primary}
                    type="button"
                    onClick={() => setAccentColor(preset.primary)}
                    className={`min-h-[46px] px-3 py-2 rounded-xl border text-left flex items-center justify-between gap-2 cursor-pointer transition-all ${
                      selected
                        ? 'border-[#122622] ring-2 ring-[#122622]/15 bg-white'
                        : 'border-[#E5DED3] bg-[#FAF6F0]/60 hover:bg-white'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-5 h-5 rounded-full shrink-0 border border-black/10"
                        style={{ backgroundColor: preset.primary }}
                      />
                      <span className="text-xs font-semibold text-[#122622] truncate">
                        {preset.nameBn}
                      </span>
                    </span>
                    {selected && <Check className="w-4 h-4 text-[#122622] shrink-0" />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Support Contact & App Version Fields */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="brand-support-phone" className="block text-sm font-medium text-[#2A3A35]">
                সাপোর্ট ফোন (ঐচ্ছিক)
              </label>
              <input
                id="brand-support-phone"
                type="text"
                maxLength={40}
                value={supportPhone}
                onChange={(e) => setSupportPhone(e.target.value)}
                placeholder="017XXXXXXXX"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm tabular-nums focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="brand-support-email" className="block text-sm font-medium text-[#2A3A35]">
                সাপোর্ট ইমেইল (ঐচ্ছিক)
              </label>
              <input
                id="brand-support-email"
                type="email"
                maxLength={120}
                value={supportEmail}
                onChange={(e) => setSupportEmail(e.target.value)}
                placeholder="support@yourdomain.com"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="brand-min-version" className="block text-sm font-medium text-[#2A3A35]">
                সর্বনিম্ন অ্যাপ ভার্সন (ঐচ্ছিক)
              </label>
              <input
                id="brand-min-version"
                type="text"
                maxLength={32}
                value={minAppVersion}
                onChange={(e) => setMinAppVersion(e.target.value)}
                placeholder="1.0.0"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="brand-latest-version" className="block text-sm font-medium text-[#2A3A35]">
                সর্বশেষ অ্যাপ ভার্সন (ঐচ্ছিক)
              </label>
              <input
                id="brand-latest-version"
                type="text"
                maxLength={32}
                value={latestVersion}
                onChange={(e) => setLatestVersion(e.target.value)}
                placeholder="1.2.0"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
          </div>

          {/* SEO & Social Share Metadata */}
          <div className="pt-3 border-t border-[#F0EAE1] space-y-4">
            <div className="text-sm font-bold text-[#122622]">SEO ও সোশ্যাল শেয়ার তথ্য</div>
            <div className="space-y-1.5">
              <label htmlFor="brand-seo-title" className="block text-sm font-medium text-[#2A3A35]">
                SEO শিরোনাম (Title)
              </label>
              <input
                id="brand-seo-title"
                type="text"
                maxLength={120}
                value={seoTitle}
                onChange={(e) => setSeoTitle(e.target.value)}
                placeholder="SendX BD — বাংলাদেশের Bulk SMS ও OTP গেটওয়ে"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="brand-seo-desc" className="block text-sm font-medium text-[#2A3A35]">
                SEO বিবরণ (Meta Description)
              </label>
              <textarea
                id="brand-seo-desc"
                rows={2}
                maxLength={280}
                value={seoDescription}
                onChange={(e) => setSeoDescription(e.target.value)}
                placeholder="বাংলাদেশের ব্যবসা ও ওয়েবসাইটের জন্য Bulk SMS ও OTP API গেটওয়ে।"
                className="w-full px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="brand-og-image" className="block text-sm font-medium text-[#2A3A35]">
                সোশ্যাল শেয়ার ছবি URL (ঐচ্ছিক)
              </label>
              <input
                id="brand-og-image"
                type="url"
                maxLength={400}
                value={ogImageUrl}
                onChange={(e) => setOgImageUrl(e.target.value)}
                placeholder="https://example.com/share-banner.png"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] font-mono text-sm focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
          </div>

          {brandError && (
            <div role="alert" className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-sm text-[#9B1C1C]">
              {brandError}
            </div>
          )}

          {brandSuccess && (
            <div role="status" className="rounded-xl brand-soft-bg border border-[var(--brand-primary)]/20 px-4 py-3 text-sm brand-text flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{brandSuccess}</span>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingBrand}
              data-testid="save-branding-btn"
              className="min-h-[46px] px-6 py-2.5 rounded-xl brand-bg text-white font-semibold text-sm disabled:opacity-60 cursor-pointer"
            >
              {savingBrand ? 'সংরক্ষণ হচ্ছে...' : 'ব্র্যান্ডিং সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      </div>

      {/* Section 2: Edition Mode (Provider vs Single-User) */}
      <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 brand-text" />
            <h2 className="text-xl font-bold text-[#122622]">এডিশন মোড</h2>
          </div>
          <span
            data-testid="current-edition-badge"
            className="px-3 py-1 rounded-lg brand-soft-bg brand-text text-xs font-bold"
          >
            বর্তমান মোড: {edition.mode === 'single_user' ? 'Single-User' : 'Provider (সাধারণ)'}
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div
            className={`rounded-2xl p-4 border-2 space-y-2 ${
              edition.mode === 'provider'
                ? 'border-[var(--brand-primary)] brand-soft-bg'
                : 'border-[#ECE5DA] bg-[#FAF6F0]/60'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-bold text-base text-[#122622]">Provider (সাধারণ)</span>
              {edition.mode === 'provider' && (
                <span className="text-xs font-bold brand-text">চালু আছে</span>
              )}
            </div>
            <p className="text-xs text-[#4E5E59] leading-relaxed">
              সম্পূর্ণ মাল্টি-কাস্টমার SMS প্ল্যাটফর্ম — পাবলিক রেজিস্ট্রেশন, প্ল্যান বিক্রি, ওয়ালেট ব্যালেন্স, PayVerify পেমেন্ট ও রিচার্জ লিংক চালু থাকে।
            </p>
            {edition.mode !== 'provider' && (
              <button
                type="button"
                onClick={() => setPendingEditionTarget('provider')}
                data-testid="switch-to-provider-btn"
                className="mt-2 min-h-[40px] px-4 py-1.5 rounded-xl brand-bg text-white text-xs font-semibold cursor-pointer"
              >
                Provider মোডে ফিরুন
              </button>
            )}
          </div>

          <div
            className={`rounded-2xl p-4 border-2 space-y-2 ${
              edition.mode === 'single_user'
                ? 'border-[var(--brand-primary)] brand-soft-bg'
                : 'border-[#ECE5DA] bg-[#FAF6F0]/60'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-bold text-base text-[#122622]">Single-User</span>
              {edition.mode === 'single_user' && (
                <span className="text-xs font-bold brand-text">চালু আছে</span>
              )}
            </div>
            <p className="text-xs text-[#4E5E59] leading-relaxed">
              শুধুমাত্র মালিকের নিজস্ব ওয়েবসাইটের জন্য — পাবলিক রেজিস্ট্রেশন, প্ল্যান, ওয়ালেট ও রিচার্জ বন্ধ থাকে; মালিকের SMS ওয়ালেট ছাড়াই শুধু SIM স্টক অনুযায়ী যায়।
            </p>
            {edition.mode !== 'single_user' && (
              <button
                type="button"
                onClick={() => setPendingEditionTarget('single_user')}
                data-testid="switch-to-single-user-btn"
                className="mt-2 min-h-[40px] px-4 py-1.5 rounded-xl border border-[var(--brand-primary)] brand-text bg-white text-xs font-semibold hover:bg-[var(--brand-soft)] cursor-pointer"
              >
                Single-User মোড চালু করুন
              </button>
            )}
          </div>
        </div>

        {editionError && (
          <div role="alert" className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-sm text-[#9B1C1C]">
            {editionError}
          </div>
        )}

        {editionNotice && (
          <div role="status" className="rounded-xl brand-soft-bg border border-[var(--brand-primary)]/20 px-4 py-3 text-sm brand-text">
            {editionNotice}
          </div>
        )}

        {editionAudits.length > 0 && (
          <div className="pt-3 border-t border-[#F0EAE1] space-y-2">
            <div className="text-xs font-bold text-[#4E5E59]">এডিশন পরিবর্তনের ইতিহাস</div>
            <div className="space-y-1.5">
              {editionAudits.slice(0, 6).map((a) => (
                <div
                  key={a.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#3B4B46] bg-[#FAF6F0] rounded-xl px-3.5 py-2 tabular-nums"
                >
                  <span>
                    {a.previousMode === 'single_user' ? 'Single-User' : 'Provider'} →{' '}
                    <strong>{a.newMode === 'single_user' ? 'Single-User' : 'Provider'}</strong> ({a.adminName})
                  </span>
                  <span className="text-[#6B7A75]">{formatDateTime(a.createdAt)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Section 3: Public FAQ & Policy Pages CMS */}
      <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText className="w-5 h-5 brand-text" />
            <h2 className="text-xl font-bold text-[#122622]">পাবলিক FAQ ও নীতিমালা (CMS)</h2>
          </div>
          <button
            type="button"
            onClick={handleAddFaq}
            data-testid="cms-add-faq-btn"
            className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 brand-text" />
            নতুন প্রশ্ন যোগ করুন
          </button>
        </div>

        <form onSubmit={handleSaveCms} className="space-y-5">
          <div className="space-y-3">
            <div className="text-sm font-bold text-[#122622]">সাধারণ জিজ্ঞাসা (FAQ)</div>
            {faqs.map((faq, idx) => (
              <div
                key={faq.id || idx}
                className="rounded-2xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#5A6A65]">প্রশ্ন #{idx + 1}</span>
                  {faqs.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleRemoveFaq(idx)}
                      aria-label="প্রশ্ন মুছুন"
                      className="min-h-[32px] px-2.5 rounded-lg text-xs font-semibold text-[#9B1C1C] hover:bg-[#FDF2F2] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      মুছুন
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={faq.question}
                  onChange={(e) => handleUpdateFaq(idx, 'question', e.target.value)}
                  placeholder="প্রশ্ন লিখুন..."
                  maxLength={200}
                  className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-sm font-semibold focus:outline-none focus:border-[var(--brand-primary)]"
                />
                <textarea
                  rows={2}
                  value={faq.answer}
                  onChange={(e) => handleUpdateFaq(idx, 'answer', e.target.value)}
                  placeholder="সঠিক উত্তর লিখুন..."
                  maxLength={1000}
                  className="w-full px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-sm focus:outline-none focus:border-[var(--brand-primary)]"
                />
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="cms-terms-text" className="block text-sm font-semibold text-[#122622]">
                শর্তাবলী (/terms)
              </label>
              <textarea
                id="cms-terms-text"
                rows={4}
                value={termsText}
                onChange={(e) => setTermsText(e.target.value)}
                maxLength={8000}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] text-sm leading-relaxed focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cms-privacy-text" className="block text-sm font-semibold text-[#122622]">
                গোপনীয়তা নীতি (/privacy)
              </label>
              <textarea
                id="cms-privacy-text"
                rows={4}
                value={privacyText}
                onChange={(e) => setPrivacyText(e.target.value)}
                maxLength={8000}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] text-sm leading-relaxed focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cms-refund-text" className="block text-sm font-semibold text-[#122622]">
                রিফান্ড নীতি (/refund)
              </label>
              <textarea
                id="cms-refund-text"
                rows={4}
                value={refundText}
                onChange={(e) => setRefundText(e.target.value)}
                maxLength={8000}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] text-sm leading-relaxed focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
          </div>

          {cmsFeedback && (
            <div
              role={cmsFeedback.type === 'err' ? 'alert' : 'status'}
              className={`rounded-xl px-4 py-3 text-sm ${
                cmsFeedback.type === 'err'
                  ? 'bg-[#FDF2F2] border border-[#F5C6C6] text-[#9B1C1C]'
                  : 'brand-soft-bg border border-[var(--brand-primary)]/20 brand-text'
              }`}
            >
              {cmsFeedback.text}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingCms}
              data-testid="save-public-cms-btn"
              className="min-h-[44px] px-6 py-2.5 rounded-xl brand-bg text-white font-semibold text-sm disabled:opacity-60 cursor-pointer"
            >
              {savingCms ? 'সংরক্ষণ হচ্ছে...' : 'পাবলিক কন্টেন্ট সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      </section>

      {/* Section 4: Developer Docs (/docs) Intro & FAQ CMS */}
      <section className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BookOpen className="w-5 h-5 brand-text" />
            <h2 className="text-xl font-bold text-[#122622]">ডেভেলপার ডক্স কন্টেন্ট (/docs)</h2>
          </div>
          <button
            type="button"
            onClick={handleAddDevFaq}
            data-testid="cms-add-dev-faq-btn"
            className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 brand-text" />
            ডক্স FAQ যোগ করুন
          </button>
        </div>

        <form onSubmit={handleSaveDevDocs} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="dev-docs-intro-bn" className="block text-sm font-semibold text-[#122622]">
                পরিচিতি (বাংলা)
              </label>
              <textarea
                id="dev-docs-intro-bn"
                rows={3}
                value={devIntroBn}
                onChange={(e) => setDevIntroBn(e.target.value)}
                maxLength={1500}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] text-sm leading-relaxed focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="dev-docs-intro-en" className="block text-sm font-semibold text-[#122622]">
                পরিচিতি (English)
              </label>
              <textarea
                id="dev-docs-intro-en"
                rows={3}
                value={devIntroEn}
                onChange={(e) => setDevIntroEn(e.target.value)}
                maxLength={1500}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#D8D1C5] text-sm leading-relaxed focus:outline-none focus:border-[var(--brand-primary)]"
              />
            </div>
          </div>

          <div className="space-y-3">
            <div className="text-sm font-bold text-[#122622]">ডেভেলপার FAQ</div>
            {devFaqs.map((item, idx) => (
              <div
                key={item.id || idx}
                className="rounded-2xl bg-[#FAF6F0] border border-[#E5DED3] p-4 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#5A6A65]">ডক্স প্রশ্ন #{idx + 1}</span>
                  {devFaqs.length > 1 && (
                    <button
                      type="button"
                      onClick={() => handleRemoveDevFaq(idx)}
                      className="min-h-[30px] px-2.5 rounded-lg text-xs font-semibold text-[#9B1C1C] hover:bg-[#FDF2F2] inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      মুছুন
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={item.questionBn}
                    onChange={(e) => handleUpdateDevFaq(idx, 'questionBn', e.target.value)}
                    placeholder="প্রশ্ন (বাংলা)..."
                    maxLength={240}
                    className="w-full min-h-[40px] px-3 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs sm:text-sm font-semibold"
                  />
                  <input
                    type="text"
                    value={item.questionEn}
                    onChange={(e) => handleUpdateDevFaq(idx, 'questionEn', e.target.value)}
                    placeholder="Question (English)..."
                    maxLength={240}
                    className="w-full min-h-[40px] px-3 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs sm:text-sm"
                  />
                  <textarea
                    rows={2}
                    value={item.answerBn}
                    onChange={(e) => handleUpdateDevFaq(idx, 'answerBn', e.target.value)}
                    placeholder="উত্তর (বাংলা)..."
                    maxLength={1200}
                    className="w-full px-3 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs sm:text-sm"
                  />
                  <textarea
                    rows={2}
                    value={item.answerEn}
                    onChange={(e) => handleUpdateDevFaq(idx, 'answerEn', e.target.value)}
                    placeholder="Answer (English)..."
                    maxLength={1200}
                    className="w-full px-3 py-2 rounded-xl bg-white border border-[#D8D1C5] text-xs sm:text-sm"
                  />
                </div>
              </div>
            ))}
          </div>

          {devDocsFeedback && (
            <div
              role={devDocsFeedback.type === 'err' ? 'alert' : 'status'}
              className={`rounded-xl px-4 py-3 text-sm ${
                devDocsFeedback.type === 'err'
                  ? 'bg-[#FDF2F2] border border-[#F5C6C6] text-[#9B1C1C]'
                  : 'brand-soft-bg border border-[var(--brand-primary)]/20 brand-text'
              }`}
            >
              {devDocsFeedback.text}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingDevDocs}
              data-testid="save-developer-docs-cms-btn"
              className="min-h-[44px] px-6 py-2.5 rounded-xl brand-bg text-white font-semibold text-sm disabled:opacity-60 cursor-pointer"
            >
              {savingDevDocs ? 'সংরক্ষণ হচ্ছে...' : 'ডেভেলপার ডক্স সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      </section>

      {/* Reset Branding Confirmation Modal */}
      <Modal
        open={resetModalOpen}
        title="আসল ব্র্যান্ডে ফিরে যাবেন?"
        onClose={() => !resetting && setResetModalOpen(false)}
      >
        <div className="space-y-5">
          <p className="text-sm text-[#3B4B46] leading-relaxed">
            এটি ব্র্যান্ডের নাম <strong>SendX BD</strong>, রঙ <strong>Deep Teal</strong>-এ ফিরিয়ে নেবে এবং আপলোড করা কাস্টম লোগো সরিয়ে দেবে। আপনার অন্যান্য কোনো ডেটা পরিবর্তন হবে না।
          </p>
          <div className="flex justify-end gap-2.5">
            <button
              type="button"
              disabled={resetting}
              onClick={() => setResetModalOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="button"
              disabled={resetting}
              onClick={() => void handleConfirmResetBrand()}
              data-testid="confirm-reset-branding-btn"
              className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
            >
              {resetting ? 'ফিরানো হচ্ছে...' : 'হ্যাঁ, আসল ব্র্যান্ডে ফিরুন'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Edition Switch Confirmation Modal */}
      <Modal
        open={Boolean(pendingEditionTarget)}
        title={
          pendingEditionTarget === 'single_user'
            ? 'Single-User মোডে পরিবর্তন করবেন?'
            : 'Provider (সাধারণ) মোডে ফিরবেন?'
        }
        onClose={() => !switchingEdition && setPendingEditionTarget(null)}
      >
        {pendingEditionTarget && (
          <div className="space-y-4">
            <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] p-4 flex items-start gap-2.5 text-sm text-[#7A4F00]">
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
              <div className="space-y-1.5 leading-relaxed">
                {pendingEditionTarget === 'single_user' ? (
                  <>
                    <p>Single-User মোড চালু করলে:</p>
                    <ul className="list-disc pl-4 space-y-1 text-xs">
                      <li>পাবলিক রেজিস্ট্রেশন, প্ল্যান ও রিচার্জ লিংক বন্ধ থাকবে।</li>
                      <li>সাধারণ গ্রাহক অ্যাকাউন্টগুলো লগইন বা SMS পাঠাতে পারবে না।</li>
                      <li>আপনি নিজের ওয়েবসাইট ও API Key দিয়ে ওয়ালেট ব্যালেন্স ছাড়াই (SIM স্টক অনুযায়ী) SMS পাঠাতে পারবেন।</li>
                      <li>কোনো গ্রাহক, ওয়ালেট বা রিপোর্ট ডেটা মুছে যাবে না — যেকোনো সময় Provider মোডে ফিরতে পারবেন।</li>
                    </ul>
                  </>
                ) : (
                  <p>
                    Provider মোডে ফিরলে পাবলিক রেজিস্ট্রেশন, প্ল্যান বিক্রি, PayVerify পেমেন্ট, রিচার্জ লিংক এবং সংরক্ষিত সব গ্রাহক অ্যাকাউন্ট পুনরায় সক্রিয় হবে।
                  </p>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                disabled={switchingEdition}
                onClick={() => setPendingEditionTarget(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={switchingEdition}
                onClick={() => void handleConfirmEditionSwitch()}
                data-testid="confirm-edition-switch-btn"
                className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
              >
                {switchingEdition ? 'পরিবর্তন হচ্ছে...' : 'নিশ্চিত করুন'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
