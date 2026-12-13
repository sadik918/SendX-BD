import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, Send, Trash2 } from 'lucide-react';
import { sendCustomerPanelSmsApi, sendOwnerSingleUserSms } from '../../services/firestoreService';
import type { UserProfile, WebsiteRecord } from '../../types/models';
import type { MessagePriority } from '../../utils/gatewayRules';
import { analyzeSmsText, canSendSms, formatNumber, validateBdPhone } from '../../utils/smsUtils';
import { useOffline, useOfflineDraft } from '../OfflineContext';
import { usePreferences } from '../PreferencesContext';

interface CustomerSendSmsProps {
  user: UserProfile;
  websites: WebsiteRecord[];
  onGoToPlans: () => void;
  singleUserOwnerMode?: boolean;
  simRemaining?: number;
}

export function CustomerSendSms({
  user,
  websites,
  onGoToPlans,
  singleUserOwnerMode = false,
  simRemaining,
}: CustomerSendSmsProps) {
  const { isOnline, getBlockedMessage } = useOffline();
  const { tr } = usePreferences();
  const {
    loadDraft,
    saveDraft,
    clearDraft,
    restoredFromDraft,
    setRestoredFromDraft,
  } = useOfflineDraft('merchant_send_sms', user.uid, { recipient: '', text: '' });
  const hydratedRef = useRef(false);

  const [recipient, setRecipient] = useState('');
  const [text, setText] = useState('');
  const [websiteName, setWebsiteName] = useState('');
  const [priority, setPriority] = useState<MessagePriority>('normal');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    const saved = loadDraft();
    if (saved && (saved.recipient || saved.text)) {
      setRecipient(saved.recipient);
      setText(saved.text);
      setRestoredFromDraft(true);
    }
    hydratedRef.current = true;
  }, [loadDraft, setRestoredFromDraft]);

  useEffect(() => {
    if (!hydratedRef.current) return;
    saveDraft({ recipient, text });
  }, [recipient, text, saveDraft]);

  const analysis = analyzeSmsText(text);
  const partsNeeded = analysis.parts;
  const insufficientBalance =
    !singleUserOwnerMode && partsNeeded > 0 && user.smsBalance < partsNeeded;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!isOnline) {
      setError(getBlockedMessage());
      return;
    }

    const phoneCheck = validateBdPhone(recipient);
    if (!phoneCheck.valid) {
      setError('সঠিক বাংলাদেশী মোবাইল নম্বর লিখুন (যেমন: 01712345678)।');
      return;
    }

    const trimmed = text.trim();
    const liveAnalysis = analyzeSmsText(trimmed);

    if (singleUserOwnerMode) {
      if (!trimmed || trimmed.length > 1000) {
        setError('SMS বার্তা ১ থেকে ১০০০ অক্ষরের মধ্যে হতে হবে।');
        return;
      }
      setSubmitting(true);
      try {
        const res = await sendOwnerSingleUserSms({
          to: phoneCheck.normalized,
          message: trimmed,
          websiteName: websiteName || null,
          priority,
        });
        setSuccess(res.message);
        setRecipient('');
        setText('');
        clearDraft();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'SMS কিউ করতে সমস্যা হয়েছে।');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const gate = canSendSms(user.smsBalance, liveAnalysis.parts, user.isActive);
    if (!gate.allowed) {
      setError(gate.reasonBn ?? 'পর্যাপ্ত ব্যালেন্স নেই।');
      return;
    }

    setSubmitting(true);
    try {
      const matchedWeb = websites.find((w) => w.name === websiteName);
      const result = await sendCustomerPanelSmsApi({
        to: phoneCheck.normalized,
        text: trimmed,
        priority,
        websiteId: matchedWeb ? matchedWeb.id : null,
      });
      setSuccess(
        result.heldForApproval
          ? result.message
          : `বার্তাটি কিউতে "অপেক্ষমাণ" হিসেবে যোগ হয়েছে (${result.parts ?? liveAnalysis.parts} SMS কাটা হয়েছে${typeof result.balanceAfter === 'number' ? `, নতুন ব্যালেন্স ${formatNumber(result.balanceAfter)} SMS` : ''})।`
      );
      setRecipient('');
      setText('');
      clearDraft();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SMS কিউ করতে সমস্যা হয়েছে।');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6 max-w-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">SMS পাঠান</h1>
        <div className="text-sm font-medium text-[#3B4B46] tabular-nums">
          {singleUserOwnerMode ? (
            typeof simRemaining === 'number' ? (
              <>
                অবশিষ্ট SIM বান্ডেল:{' '}
                <span className="font-bold brand-text">{formatNumber(simRemaining)} SMS</span>
              </>
            ) : (
              <span className="font-semibold brand-text">Single-User মোড · SIM গেটওয়ে</span>
            )
          ) : (
            <>
              বর্তমান ব্যালেন্স:{' '}
              <span className="font-bold brand-text">{formatNumber(user.smsBalance)} SMS</span>
            </>
          )}
        </div>
      </div>

      {/* Honest Queue & Sender Identity Notice */}
      <div className="card-surface p-4 border border-[#E8E2D9] flex items-start gap-3">
        <Info className="w-5 h-5 text-[#0E6B5C] shrink-0 mt-0.5" />
        <p className="text-sm text-[#3B4B46] leading-relaxed">
          SMS গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে পাঠানো হয় — কোনো ব্র্যান্ড-নেম মাস্কিং নেই। বার্তাটি প্রথমে <span className="font-semibold text-[#A66E0A]">অপেক্ষমাণ</span> হিসেবে কিউতে জমা হয় এবং গেটওয়ে ফোন থেকে পাঠানোর সাথে সাথে লাইভ অবস্থা আপডেট হয়।
        </p>
      </div>

      {!user.isActive && (
        <div
          role="alert"
          className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 flex items-start gap-3 text-sm text-[#9B1C1C]"
        >
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <span>আপনার অ্যাকাউন্ট নিষ্ক্রিয় করা হয়েছে। এই মুহূর্তে SMS পাঠানো যাবে না।</span>
        </div>
      )}

      {(restoredFromDraft || (!isOnline && (recipient.trim() || text.trim()))) && (
        <div
          role="status"
          data-testid="sms-unsent-draft-notice"
          className="rounded-[16px] bg-[#FFF8EB] border border-[#F3D79B] px-4 py-3 text-xs sm:text-sm text-[#8A5A00] flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            {tr(
              'অপ্রেরিত খসড়া (ডিভাইসে সংরক্ষিত) — ইন্টারনেট ফিরে এলে নিজে থেকে পাঠানো হবে না।',
              'Unsent draft (saved on this device) — will not be sent automatically on reconnect.'
            )}
          </span>
          <button
            type="button"
            onClick={() => {
              setRecipient('');
              setText('');
              clearDraft();
            }}
            className="inline-flex items-center gap-1 font-semibold underline underline-offset-2 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            {tr('খসড়া মুছুন', 'Discard draft')}
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="card-surface p-5 sm:p-6 space-y-5 border border-[#ECE5DA]" noValidate>
        <div className="space-y-1.5">
          <label htmlFor="sms-recipient" className="block text-sm font-semibold text-[#1A2421]">
            প্রাপকের মোবাইল নম্বর
          </label>
          <input
            id="sms-recipient"
            type="tel"
            inputMode="tel"
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
            placeholder="01712345678"
            maxLength={15}
            required
            className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl bg-[#FAF6F0]/60 border border-[#D8D1C5] font-mono text-[15px] text-[#1A2421] tabular-nums focus:outline-none focus:bg-white focus:border-[#0E6B5C] focus:ring-2 focus:ring-[#0E6B5C]/15"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="sms-priority" className="block text-sm font-semibold text-[#1A2421]">
              বার্তার ধরন
            </label>
            <select
              id="sms-priority"
              value={priority}
              onChange={(e) => setPriority(e.target.value as MessagePriority)}
              className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl bg-[#FAF6F0]/60 border border-[#D8D1C5] text-sm text-[#1A2421] focus:outline-none focus:bg-white focus:border-[#0E6B5C]"
            >
              <option value="normal">সাধারণ / ক্যাম্পেইন</option>
              <option value="high">OTP / জরুরি অ্যালার্ট (অগ্রাধিকার)</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="sms-website" className="block text-sm font-semibold text-[#1A2421]">
              ওয়েবসাইট (ঐচ্ছিক)
            </label>
            <select
              id="sms-website"
              value={websiteName}
              onChange={(e) => setWebsiteName(e.target.value)}
              className="w-full min-h-[46px] px-3.5 py-2.5 rounded-xl bg-[#FAF6F0]/60 border border-[#D8D1C5] text-sm text-[#1A2421] focus:outline-none focus:bg-white focus:border-[#0E6B5C]"
            >
              <option value="">সরাসরি প্যানেল থেকে</option>
              {websites.map((w) => (
                <option key={w.id} value={w.name} data-no-translate="true">
                  {w.name} ({w.domain})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="sms-text" className="block text-sm font-semibold text-[#1A2421]">
              SMS বার্তা
            </label>
            <span className="text-xs font-medium text-[#5A6A65]">
              {analysis.encoding === 'unicode' ? 'বাংলা / Unicode' : 'English / GSM'}
            </span>
          </div>

          <textarea
            id="sms-text"
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="আপনার বার্তা এখানে লিখুন..."
            maxLength={1000}
            required
            className="w-full px-3.5 py-3 rounded-xl bg-[#FAF6F0]/60 border border-[#D8D1C5] text-[15px] leading-relaxed text-[#1A2421] focus:outline-none focus:bg-white focus:border-[#0E6B5C] focus:ring-2 focus:ring-[#0E6B5C]/15 resize-y"
          />

          {/* Live Character & Part Counter */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs sm:text-sm text-[#4E5E59] tabular-nums">
            <div className="flex items-center gap-2">
              <span>অক্ষর: <strong className="text-[#1A2421]">{analysis.charCount}</strong></span>
              <span aria-hidden="true">·</span>
              <span>
                SMS পার্ট:{' '}
                <strong className={insufficientBalance ? 'text-[#9B1C1C]' : 'text-[#0E6B5C]'}>
                  {analysis.parts}
                </strong>
              </span>
              {analysis.parts > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>এই পার্টে বাকি: {analysis.remainingInPart}</span>
                </>
              )}
            </div>
            <div className="text-xs text-[#6B7A75]">
              {analysis.encoding === 'unicode'
                ? '70 অক্ষর = 1 SMS, এরপর 67/পার্ট'
                : '160 অক্ষর = 1 SMS, এরপর 153/পার্ট'}
            </div>
          </div>
        </div>

        {insufficientBalance && (
          <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] px-4 py-3 text-sm text-[#8A5A00] flex flex-wrap items-center justify-between gap-2">
            <span>
              ব্যালেন্স অপর্যাপ্ত: {partsNeeded} SMS প্রয়োজন, আপনার আছে {formatNumber(user.smsBalance)} SMS।
            </span>
            <button
              type="button"
              onClick={onGoToPlans}
              className="font-semibold text-[#0E6B5C] underline underline-offset-2 cursor-pointer"
            >
              প্ল্যান দেখুন
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-4 py-3 text-sm text-[#9B1C1C] flex items-start gap-2.5"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {success && (
          <div
            role="status"
            className="rounded-xl bg-[#EEF6F4] border border-[#BBDAD3] px-4 py-3 text-sm text-[#0E6B5C] flex items-start gap-2.5"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{success}</span>
          </div>
        )}

        <div className="pt-1 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-[#5A6A65] tabular-nums">
            {singleUserOwnerMode
              ? `পার্ট সংখ্যা: ${partsNeeded} SMS (Single-User মোড)`
              : `খরচ হবে: ${partsNeeded} SMS`}
          </span>
          <button
            type="submit"
            disabled={submitting || !user.isActive || !isOnline}
            className="min-h-[46px] px-6 py-2.5 rounded-xl brand-bg text-white font-semibold text-[15px] inline-flex items-center justify-center gap-2 disabled:opacity-60 transition-colors cursor-pointer"
          >
            <Send className="w-4 h-4" />
            {!isOnline
              ? tr('অফলাইন — পাঠানো বন্ধ', 'Offline — Sending paused')
              : submitting
                ? 'কিউ করা হচ্ছে...'
                : 'SMS কিউ করুন'}
          </button>
        </div>
      </form>
    </div>
  );
}
