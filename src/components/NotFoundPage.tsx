import React from 'react';
import { ArrowLeft, Home, SearchX } from 'lucide-react';
import { BrandWordmark } from './BrandWordmark';
import { QuickThemeLangControls } from './PreferenceControls';
import { usePreferences } from './PreferencesContext';

interface NotFoundPageProps {
  pathname: string;
  onNavigateHome: () => void;
  onNavigateDocs?: () => void;
  onNavigateStatus?: () => void;
}

export function NotFoundPage({
  pathname,
  onNavigateHome,
  onNavigateDocs,
  onNavigateStatus,
}: NotFoundPageProps) {
  const { tr } = usePreferences();

  return (
    <div
      className="min-h-screen bg-[#FAF6F0] text-[#1A2421] flex flex-col"
      data-testid="not-found-page"
    >
      <header className="sticky top-0 z-20 h-16 bg-white/95 backdrop-blur-md border-b border-[#E8E2D9]">
        <div className="max-w-4xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onNavigateHome}
            className="inline-flex items-center gap-2 cursor-pointer"
            aria-label={tr('হোম পেজে ফিরুন', 'Return to home page')}
          >
            <BrandWordmark size="md" />
          </button>
          <div className="flex items-center gap-2">
            <QuickThemeLangControls compact />
            <button
              type="button"
              onClick={onNavigateHome}
              className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold text-[#122622] inline-flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              {tr('হোম', 'Home')}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-md card-surface border border-[#E8E2D9] p-6 sm:p-8 text-center space-y-5">
          <div className="w-14 h-14 rounded-2xl bg-[#EEF6F4] text-[#0E6B5C] flex items-center justify-center mx-auto">
            <SearchX className="w-7 h-7" />
          </div>

          <div className="space-y-2">
            <p className="text-xs font-bold tracking-widest uppercase text-[#0E6B5C] tabular-nums">
              404
            </p>
            <h1 className="heading-bn text-2xl sm:text-3xl font-bold text-[#122622]">
              {tr('পেজটি পাওয়া যায়নি', 'Page Not Found')}
            </h1>
            <p className="text-sm text-[#4E5E59] leading-relaxed">
              {tr(
                'আপনি যে ঠিকানায় যেতে চাইছেন সেটি বর্তমানে নেই বা সরিয়ে নেওয়া হয়েছে।',
                'The page you are looking for does not exist or may have been moved.'
              )}
            </p>
            {pathname && (
              <p className="text-xs font-mono text-[#6B7A75] bg-[#FAF6F0] border border-[#ECE5DA] rounded-xl px-3 py-1.5 break-all">
                {pathname}
              </p>
            )}
          </div>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={onNavigateHome}
              className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 rounded-xl brand-bg hover:brand-bg-hover text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
              data-testid="not-found-home-btn"
            >
              <Home className="w-4 h-4" />
              {tr('হোম পেজে ফিরে যান', 'Back to Home')}
            </button>
            {onNavigateDocs && (
              <button
                type="button"
                onClick={onNavigateDocs}
                className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl border border-[#D8D1C5] bg-white hover:bg-[#FAF6F0] text-[#122622] text-sm font-medium cursor-pointer transition-colors"
              >
                {tr('ডেভেলপার ডক্স', 'Developer Docs')}
              </button>
            )}
            {onNavigateStatus && (
              <button
                type="button"
                onClick={onNavigateStatus}
                className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl border border-[#D8D1C5] bg-white hover:bg-[#FAF6F0] text-[#122622] text-sm font-medium cursor-pointer transition-colors"
              >
                {tr('স্ট্যাটাস', 'Status')}
              </button>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
