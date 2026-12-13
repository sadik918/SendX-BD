import React, { useState } from 'react';
import { Check, Copy, Printer, ShieldAlert } from 'lucide-react';
import { useBrand } from '../BrandContext';

export function AdminSetupGuide() {
  const { branding } = useBrand();
  const [copied, setCopied] = useState(false);

  const brandName = branding.brandName || 'SendX BD';
  const supportLines: string[] = [];
  if (branding.supportPhone.trim()) supportLines.push(`ফোন: ${branding.supportPhone.trim()}`);
  if (branding.supportEmail.trim()) supportLines.push(`ইমেইল: ${branding.supportEmail.trim()}`);

  const steps = [
    {
      num: '১',
      title: 'গেটওয়ে ফোন পেয়ার করা',
      body: `অ্যাডমিন প্যানেলের "গেটওয়ে ফোন" পেজে গিয়ে "ফোন যোগ করুন" বাটনে ক্লিক করুন। ৬ সংখ্যার পেয়ারিং কোড বা QR কোডটি আপনার অ্যান্ড্রয়েড গেটওয়ে অ্যাপে স্ক্যান/প্রবেশ করান। কোডটির মেয়াদ ১০ মিনিট এবং এটি একবারই ব্যবহারযোগ্য।`,
    },
    {
      num: '২',
      title: 'SIM বান্ডেল ও সতর্কতা সীমা যুক্ত করা',
      body: `ফোনে যে SIM দিয়ে SMS পাঠাবেন তার কেনা SMS বান্ডেল ও মেয়াদোত্তীর্ণের তারিখ "SIM স্টক" পেজে যুক্ত করুন। নিম্ন-বান্ডেল সতর্কতা সীমা ও শূন্য-বান্ডেলে হার্ড-স্টপ চালু রাখুন যাতে ব্যালেন্স ছাড়া অপারেটরের মূল ব্যালেন্স না কাটে।`,
    },
    {
      num: '৩',
      title: 'ওয়েবসাইট ও API Key সেটআপ',
      body: `আপনার ওয়েবসাইটের নাম ও ডোমেইন যুক্ত করুন এবং নিরাপদ API Key তৈরি করুন। পূর্ণ API Key শুধুমাত্র একবার দেখানো হয় — সাথে সাথে আপনার ওয়েবসাইটের সার্ভার কনফিগারেশনে সংরক্ষণ করুন।`,
    },
    {
      num: '৪',
      title: 'টেস্ট SMS পাঠানো ও রিপোর্ট যাচাই',
      body: `"গেটওয়ে ফোন" পেজ থেকে "টেস্ট SMS পাঠান" অথবা প্যানেলের "SMS পাঠান" ফর্ম দিয়ে নিজের নম্বরে একটি পরীক্ষামূলক SMS পাঠান। "রিপোর্ট" পেজে ডেলিভারি অবস্থা নিশ্চিত করুন।`,
    },
    {
      num: '৫',
      title: 'USSD দিয়ে আসল SIM বান্ডেল মিলিয়ে নেওয়া',
      body: `নিয়মিতভাবে (বিশেষত বড় ক্যাম্পেইনের পর) অপারেটরের USSD কোড ডায়াল করে SIM-এর প্রকৃত অবশিষ্ট SMS বান্ডেল যাচাই করুন এবং গেটওয়ে অ্যাপ ও প্যানেলের বান্ডেল সংখ্যার সাথে মিলিয়ে নিন।`,
    },
    {
      num: '৬',
      title: 'ব্যাটারি অপটিমাইজেশন বন্ধ রাখা (অ্যান্ড্রয়েড)',
      body: `ফোনের Settings → Apps → গেটওয়ে অ্যাপ → Battery অপশনে গিয়ে "Unrestricted" বা "Don't optimize" নির্বাচন করুন। Xiaomi/OPPO/Vivo/Realme ফোনে Autostart চালু রাখুন এবং অ্যাপটি রিসেন্ট স্ক্রিনে লক করে রাখুন যাতে ব্যাকগ্রাউন্ডে বন্ধ না হয়।`,
    },
    {
      num: '৭',
      title: 'কাস্টম ডোমেইন ও HTTPS সংযোগ',
      body: `আপনার ডোমেইন রেজিস্ট্রারের DNS প্যানেলে A রেকর্ড বা CNAME রেকর্ড হোস্টিং সার্ভারের IP/ডোমেইনের দিকে পয়েন্ট করুন এবং SSL/TLS (HTTPS) সার্টিফিকেট চালু করুন। এরপর অ্যাডমিনের "নিরাপত্তা ও ডোমেইন" পেজে Canonical URL সংরক্ষণ করলে নতুন সব রিচার্জ, ওয়েবসুক ও স্টাফ লিংকে আপনার নিজস্ব ডোমেইন ব্যবহৃত হবে (পুরনো লিংকও সচল থাকবে)।`,
    },
    {
      num: '৮',
      title: 'মালিক লকআউট হলে আনলক নির্দেশিকা',
      body: `একাধিক ভুল পাসওয়ার্ডের কারণে মালিকের অ্যাকাউন্ট সাময়িকভাবে লক হলে ১৫ মিনিট (বা নির্ধারিত সময়) পর লক স্বয়ংক্রিয়ভাবে খুলে যাবে — কোনো অ্যাকাউন্ট স্থায়ীভাবে লক হয় না। জরুরি আনলকের জন্য সার্ভার এনভায়রনমেন্ট বা Firestore ডেটাবেসের loginGuards সংগ্রহ থেকে সংশ্লিষ্ট লক এন্ট্রি মুছে ফেলতে পারেন এবং পাসওয়ার্ড ভুলে গেলে /admin?mode=reset ব্যবহার করুন।`,
    },
  ];

  const buildPlainTextGuide = () => {
    const lines = [
      `${brandName} — ক্রেতা সেটআপ গাইড`,
      '====================================',
      '',
      ...steps.map((s) => `${s.num}. ${s.title}\n${s.body}\n`),
      'লিখিত শর্তাবলি:',
      '- Single-User Edition শুধুমাত্র ক্রেতার নিজস্ব ওয়েবসাইট ও ব্যবসার SMS পাঠানোর জন্য। কোনো রিসেলিং, সাব-ইউজার বা তৃতীয় পক্ষের কাছে SMS বিক্রি করা যাবে না।',
      '- সব SMS গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে পাঠানো হয় — কোনো ব্র্যান্ড-নেম মাস্কিং নেই।',
    ];
    if (supportLines.length > 0) {
      lines.push('', 'সাপোর্ট যোগাযোগ:', ...supportLines);
    }
    return lines.join('\n');
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(buildPlainTextGuide());
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">ক্রেতা সেটআপ গাইড</h1>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopy()}
            data-testid="copy-setup-guide-btn"
            className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] bg-white text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-2 cursor-pointer"
          >
            {copied ? <Check className="w-4 h-4 brand-text" /> : <Copy className="w-4 h-4" />}
            {copied ? 'কপি হয়েছে' : 'গাইড কপি করুন'}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            data-testid="print-setup-guide-btn"
            className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            প্রিন্ট করুন
          </button>
        </div>
      </div>

      {/* Printable Document Surface */}
      <article className="card-surface p-6 sm:p-8 border border-[#ECE5DA] space-y-6 bg-white">
        <div className="pb-4 border-b border-[#F0EAE1] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl sm:text-2xl font-bold text-[#122622]">
              {brandName} — ধাপে ধাপে সেটআপ নির্দেশিকা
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
              key={step.num}
              className="rounded-2xl bg-[#FAF6F0] border border-[#ECE5DA] p-4 sm:p-5 flex items-start gap-3.5"
            >
              <span className="w-8 h-8 rounded-xl brand-bg text-white text-sm font-bold flex items-center justify-center shrink-0 mt-0.5">
                {step.num}
              </span>
              <div className="space-y-1">
                <h3 className="text-base font-bold text-[#122622]">{step.title}</h3>
                <p className="text-sm text-[#3B4B46] leading-relaxed">{step.body}</p>
              </div>
            </li>
          ))}
        </ol>

        {/* Written Terms */}
        <div className="rounded-2xl bg-[#FFFDF8] border-2 border-[#E9A426] p-5 space-y-2.5">
          <div className="flex items-center gap-2 text-base font-bold text-[#7A4F00]">
            <ShieldAlert className="w-5 h-5 text-[#E9A426] shrink-0" />
            <span>ব্যবহারের লিখিত শর্তাবলি</span>
          </div>
          <ul className="list-disc pl-5 space-y-1.5 text-sm text-[#5A3F08] leading-relaxed">
            <li>
              <strong>Single-User Edition ব্যবহার সীমা:</strong> এই কপিটি শুধুমাত্র ক্রেতার নিজস্ব ওয়েবসাইট ও ব্যবসার জন্য। এতে কোনো গ্রাহক নিবন্ধন, সাব-ইউজার তৈরি বা SMS রিসেলিং অনুমোদিত নয়।
            </li>
            <li>
              <strong>প্রেরক পরিচয় (Sender ID):</strong> প্রতিটি SMS গেটওয়ে ফোনের সাধারণ SIM নম্বর থেকে প্রাপকের ফোনে যায় — কোনো ব্র্যান্ড-নেম মাস্কিং প্রদান করা হয় না।
            </li>
            <li>
              <strong>ডোমেইন ও ফোন বাইন্ডিং:</strong> লাইসেন্সটি নির্ধারিত ডোমেইন এবং অনুমোদিত সংখ্যক গেটওয়ে ফোনের সাথে যুক্ত থাকে। ফোন পরিবর্তন করতে হলে অ্যাডমিনের মাধ্যমে বাইন্ডিং রিসেট করতে হবে।
            </li>
          </ul>
        </div>
      </article>
    </div>
  );
}
