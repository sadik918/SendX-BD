import React, { useState } from 'react';
import { Check, Copy, Printer, ShieldAlert } from 'lucide-react';
import { copyTextWithFallback } from '../../utils/adminTabHelpers';
import { useBrand } from '../BrandContext';
import { usePreferences } from '../PreferencesContext';

export function AdminSetupGuide() {
  const { branding } = useBrand();
  const { language, tr } = usePreferences();
  const [copied, setCopied] = useState(false);

  const brandName = branding.brandName || 'SendX BD';
  const supportLines: string[] = [];
  if (branding.supportPhone.trim()) {
    supportLines.push(`${tr('ফোন', 'Phone')}: ${branding.supportPhone.trim()}`);
  }
  if (branding.supportEmail.trim()) {
    supportLines.push(`${tr('ইমেইল', 'Email')}: ${branding.supportEmail.trim()}`);
  }

  const steps = [
    {
      numBn: '১',
      numEn: '1',
      titleBn: 'গেটওয়ে ফোন পেয়ার করা',
      titleEn: 'Pair Your Gateway Phone',
      bodyBn:
        'অ্যাডমিন প্যানেলের "গেটওয়ে ফোন" পেজে গিয়ে "ফোন যোগ করুন" বাটনে ক্লিক করুন। ৬ সংখ্যার পেয়ারিং কোড বা QR কোডটি আপনার অ্যান্ড্রয়েড গেটওয়ে অ্যাপে স্ক্যান/প্রবেশ করান। কোডটির মেয়াদ ১০ মিনিট এবং এটি একবারই ব্যবহারযোগ্য।',
      bodyEn:
        'Open the "Gateway Phone" tab in the admin panel and click "Add Phone". Scan the QR code or enter the 6-digit pairing code in the Android Gateway app. Each code expires in 10 minutes and can be used once.',
    },
    {
      numBn: '২',
      numEn: '2',
      titleBn: 'SIM বান্ডেল ও সতর্কতা সীমা যুক্ত করা',
      titleEn: 'Add SIM Bundle Stock & Alert Thresholds',
      bodyBn:
        'ফোনে যে SIM দিয়ে SMS পাঠাবেন তার কেনা SMS বান্ডেল ও মেয়াদোত্তীর্ণের তারিখ "SIM স্টক" পেজে যুক্ত করুন। নিম্ন-বান্ডেল সতর্কতা সীমা ও শূন্য-বান্ডেলে হার্ড-স্টপ চালু রাখুন যাতে ব্যালেন্স ছাড়া অপারেটরের মূল ব্যালেন্স না কাটে।',
      bodyEn:
        'Log your purchased SMS bundle count, price, and expiry date under "SIM Stock" for each sending SIM. Enable low-bundle alert thresholds and hard-stop on empty stock so operator main balance is never deducted.',
    },
    {
      numBn: '৩',
      numEn: '3',
      titleBn: 'ওয়েবসাইট ও API Key সেটআপ',
      titleEn: 'Website & API Key Setup',
      bodyBn:
        'আপনার ওয়েবসাইটের নাম ও ডোমেইন যুক্ত করুন এবং নিরাপদ API Key তৈরি করুন। পূর্ণ API Key শুধুমাত্র একবার দেখানো হয় — সাথে সাথে আপনার ওয়েবসাইটের সার্ভার কনফিগারেশনে সংরক্ষণ করুন।',
      bodyEn:
        'Register your website name and domain, then generate a secure API Key. The full API Key is shown only once — save it immediately in your website server environment configuration.',
    },
    {
      numBn: '৪',
      numEn: '4',
      titleBn: 'টেস্ট SMS পাঠানো ও রিপোর্ট যাচাই',
      titleEn: 'Send a Test SMS & Verify Reports',
      bodyBn:
        '"গেটওয়ে ফোন" পেজ থেকে "টেস্ট SMS পাঠান" অথবা প্যানেলের "SMS পাঠান" ফর্ম দিয়ে নিজের নম্বরে একটি পরীক্ষামূলক SMS পাঠান। "রিপোর্ট" পেজে ডেলিভারি অবস্থা নিশ্চিত করুন।',
      bodyEn:
        'Use "Send Test SMS" from the Gateway Phone tab or the "Send SMS" form to send a test message to your own number. Confirm delivery status inside the Reports tab.',
    },
    {
      numBn: '৫',
      numEn: '5',
      titleBn: 'USSD দিয়ে আসল SIM বান্ডেল মিলিয়ে নেওয়া',
      titleEn: 'Reconcile Actual SIM Bundle via USSD',
      bodyBn:
        'নিয়মিতভাবে (বিশেষত বড় ক্যাম্পেইনের পর) অপারেটরের USSD কোড ডায়াল করে SIM-এর প্রকৃত অবশিষ্ট SMS বান্ডেল যাচাই করুন এবং গেটওয়ে অ্যাপ ও প্যানেলের বান্ডেল সংখ্যার সাথে মিলিয়ে নিন।',
      bodyEn:
        'Regularly dial your carrier USSD code (especially after large campaigns) to check the true remaining SMS bundle and match it against your Gateway app and SIM Stock records.',
    },
    {
      numBn: '৬',
      numEn: '6',
      titleBn: 'ব্যাটারি অপটিমাইজেশন বন্ধ রাখা (অ্যান্ড্রয়েড)',
      titleEn: 'Disable Battery Optimization (Android)',
      bodyBn:
        'ফোনের Settings → Apps → গেটওয়ে অ্যাপ → Battery অপশনে গিয়ে "Unrestricted" বা "Don\'t optimize" নির্বাচন করুন। Xiaomi/OPPO/Vivo/Realme ফোনে Autostart চালু রাখুন এবং অ্যাপটি রিসেন্ট স্ক্রিনে লক করে রাখুন যাতে ব্যাকগ্রাউন্ডে বন্ধ না হয়।',
      bodyEn:
        'Go to Settings → Apps → Gateway App → Battery and choose "Unrestricted" or "Don\'t optimize". On Xiaomi/OPPO/Vivo/Realme devices, enable Autostart and lock the app in Recents so Android does not kill it in the background.',
    },
    {
      numBn: '৭',
      numEn: '7',
      titleBn: 'কাস্টম ডোমেইন ও HTTPS সংযোগ',
      titleEn: 'Custom Domain & HTTPS Connection',
      bodyBn:
        'আপনার ডোমেইন রেজিস্ট্রারের DNS প্যানেলে A রেকর্ড বা CNAME রেকর্ড হোস্টিং সার্ভারের IP/ডোমেইনের দিকে পয়েন্ট করুন এবং SSL/TLS (HTTPS) সার্টিফিকেট চালু করুন। এরপর অ্যাডমিনের "নিরাপত্তা ও ডোমেইন" পেজে Canonical URL সংরক্ষণ করলে নতুন সব রিচার্জ, ওয়েবসুক ও স্টাফ লিংকে আপনার নিজস্ব ডোমেইন ব্যবহৃত হবে (পুরনো লিংকও সচল থাকবে)।',
      bodyEn:
        'Point an A or CNAME record in your domain registrar DNS panel to your hosting target and enable SSL/TLS (HTTPS). Save your Canonical URL under "Security & Domain" so new recharge, webhook, and staff links use your domain while older links remain working.',
    },
    {
      numBn: '৮',
      numEn: '8',
      titleBn: 'মালিক লকআউট হলে আনলক নির্দেশিকা',
      titleEn: 'Owner Lockout Recovery Instructions',
      bodyBn:
        'একাধিক ভুল পাসওয়ার্ডের কারণে মালিকের অ্যাকাউন্ট সাময়িকভাবে লক হলে ১৫ মিনিট (বা নির্ধারিত সময়) পর লক স্বয়ংক্রিয়ভাবে খুলে যাবে — কোনো অ্যাকাউন্ট স্থায়ীভাবে লক হয় না। জরুরি আনলকের জন্য সার্ভার এনভায়রনমেন্ট বা Firestore ডেটাবেসের loginGuards সংগ্রহ থেকে সংশ্লিষ্ট লক এন্ট্রি মুছে ফেলতে পারেন এবং পাসওয়ার্ড ভুলে গেলে /admin?mode=reset ব্যবহার করুন।',
      bodyEn:
        'If the owner account is temporarily locked after repeated wrong passwords, the lock expires automatically after 15 minutes (accounts are never permanently locked). For urgent unlock, remove the entry from Firestore loginGuards, or use /admin?mode=reset if you forgot your password.',
    },
  ];

  const buildPlainTextGuide = () => {
    const lines = [
      `${brandName} — ${tr('ক্রেতা সেটআপ গাইড', 'Buyer Setup Guide')}`,
      '====================================',
      '',
      ...steps.map(
        (s) =>
          `${language === 'en' ? s.numEn : s.numBn}. ${tr(s.titleBn, s.titleEn)}\n${tr(s.bodyBn, s.bodyEn)}\n`
      ),
      tr('লিখিত শর্তাবলি:', 'Written Terms:'),
      tr(
        '- Single-User Edition শুধুমাত্র ক্রেতার নিজস্ব ওয়েবসাইট ও ব্যবসার SMS পাঠানোর জন্য। কোনো রিসেলিং, সাব-ইউজার বা তৃতীয় পক্ষের কাছে SMS বিক্রি করা যাবে না।',
        '- Single-User Edition is strictly for the buyer’s own websites and business SMS. Reselling, sub-users, or selling SMS to third parties is not permitted.'
      ),
      tr(
        '- সব SMS গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে পাঠানো হয় — কোনো ব্র্যান্ড-নেম মাস্কিং নেই।',
        '- All SMS are sent from your gateway phone’s regular SIM number — no brand-name masking is provided.'
      ),
    ];
    if (supportLines.length > 0) {
      lines.push('', tr('সাপোর্ট যোগাযোগ:', 'Support Contact:'), ...supportLines);
    }
    return lines.join('\n');
  };

  const handleCopy = async () => {
    const ok = await copyTextWithFallback(buildPlainTextGuide());
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
          {tr('ক্রেতা সেটআপ গাইড', 'Buyer Setup Guide')}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopy()}
            data-testid="copy-setup-guide-btn"
            className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-2 cursor-pointer"
          >
            {copied ? <Check className="w-4 h-4 brand-text" /> : <Copy className="w-4 h-4" />}
            {copied ? tr('কপি হয়েছে', 'Copied') : tr('গাইড কপি করুন', 'Copy Guide')}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            data-testid="print-setup-guide-btn"
            className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            {tr('প্রিন্ট করুন', 'Print')}
          </button>
        </div>
      </div>

      {/* Printable Document Surface */}
      <article className="card-surface p-6 sm:p-8 border border-[#ECE5DA] space-y-6 bg-white">
        <div className="pb-4 border-b border-[#F0EAE1] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl sm:text-2xl font-bold text-[#122622]">
              <span data-no-translate="true">{brandName}</span> —{' '}
              {tr('ধাপে ধাপে সেটআপ নির্দেশিকা', 'Step-by-Step Setup Guide')}
            </h2>
          </div>
          {supportLines.length > 0 && (
            <div className="text-xs text-[#4E5E59] text-left sm:text-right space-y-0.5 tabular-nums">
              {supportLines.map((line) => (
                <div key={line}>{line}</div>
              ))}
            </div>
          )}
        </div>

        <ol className="space-y-4">
          {steps.map((step) => (
            <li
              key={step.numEn}
              className="rounded-2xl bg-[#FAF6F0] border border-[#ECE5DA] p-4 sm:p-5 flex items-start gap-3.5"
            >
              <span className="w-8 h-8 rounded-xl brand-bg text-white text-sm font-bold flex items-center justify-center shrink-0 mt-0.5">
                {language === 'en' ? step.numEn : step.numBn}
              </span>
              <div className="space-y-1">
                <h3 className="text-base font-bold text-[#122622]">
                  {tr(step.titleBn, step.titleEn)}
                </h3>
                <p className="text-sm text-[#3B4B46] leading-relaxed">
                  {tr(step.bodyBn, step.bodyEn)}
                </p>
              </div>
            </li>
          ))}
        </ol>

        {/* Written Terms */}
        <div className="rounded-2xl bg-[#FFFDF8] border border-[#E9A426] p-5 space-y-2.5">
          <div className="flex items-center gap-2 text-base font-bold text-[#7A4F00]">
            <ShieldAlert className="w-5 h-5 text-[#E9A426] shrink-0" />
            <span>{tr('ব্যবহারের লিখিত শর্তাবলি', 'Written Terms of Use')}</span>
          </div>
          <ul className="list-disc pl-5 space-y-1.5 text-sm text-[#5A3F08] leading-relaxed">
            <li>
              <strong>{tr('Single-User Edition ব্যবহার সীমা:', 'Single-User Edition Scope:')}</strong>{' '}
              {tr(
                'এই কপিটি শুধুমাত্র ক্রেতার নিজস্ব ওয়েবসাইট ও ব্যবসার জন্য। এতে কোনো গ্রাহক নিবন্ধন, সাব-ইউজার তৈরি বা SMS রিসেলিং অনুমোদিত নয়।',
                'This edition is strictly for the buyer’s own websites and business. Customer signups, sub-users, and SMS reselling are not permitted.'
              )}
            </li>
            <li>
              <strong>{tr('প্রেরক পরিচয় (Sender ID):', 'Sender Identity:')}</strong>{' '}
              {tr(
                'প্রতিটি SMS গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে প্রাপকের ফোনে যায় — কোনো ব্র্যান্ড-নেম মাস্কিং প্রদান করা হয় না।',
                'Every SMS is delivered from your gateway phone’s regular SIM number — no brand-name masking is provided.'
              )}
            </li>
            <li>
              <strong>{tr('ডোমেইন ও ফোন বাইন্ডিং:', 'Domain & Phone Binding:')}</strong>{' '}
              {tr(
                'লাইসেন্সটি নির্ধারিত ডোমেইন এবং অনুমোদিত সংখ্যক গেটওয়ে ফোনের সাথে যুক্ত থাকে। ফোন পরিবর্তন করতে হলে অ্যাডমিনের মাধ্যমে বাইন্ডিং রিসেট করতে হবে।',
                'Each licence is bound to its assigned domain and allowed gateway phone count. Contact admin to reset binding when replacing a device.'
              )}
            </li>
          </ul>
        </div>
      </article>
    </div>
  );
}
