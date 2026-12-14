import React from 'react';
import { Contrast, Globe, Monitor, Moon, Sparkles, Sun, Type } from 'lucide-react';
import type { LanguagePreference, TextSizePreference, ThemePreference } from '../types/models';
import { usePreferences } from './PreferencesContext';

interface QuickThemeLangControlsProps {
  variant?: 'default' | 'inverted';
  compact?: boolean;
}

export function QuickThemeLangControls({
  variant = 'default',
  compact = false,
}: QuickThemeLangControlsProps) {
  const { prefs, effectiveTheme, setTheme, setLanguage, tr } = usePreferences();

  const cycleTheme = () => {
    const order: ThemePreference[] = ['system', 'light', 'dark'];
    const next = order[(order.indexOf(prefs.theme) + 1) % order.length];
    setTheme(next);
  };

  const toggleLanguage = () => {
    const next: LanguagePreference = prefs.language === 'bn' ? 'en' : 'bn';
    setLanguage(next);
  };

  const themeLabel =
    prefs.theme === 'system'
      ? tr('সিস্টেম', 'System')
      : prefs.theme === 'dark'
        ? tr('গাঢ়', 'Dark')
        : tr('হালকা', 'Light');

  const ThemeIcon = prefs.theme === 'system' ? Monitor : effectiveTheme === 'dark' ? Moon : Sun;

  const btnClasses =
    variant === 'inverted'
      ? 'bg-white/15 hover:bg-white/25 text-white border border-white/25'
      : 'btn-secondary-teal';

  return (
    <div className="inline-flex items-center gap-1.5 shrink-0" data-testid="quick-theme-lang-controls">
      <button
        type="button"
        onClick={cycleTheme}
        data-testid="quick-theme-toggle"
        aria-label={tr(
          `থিম পরিবর্তন করুন (বর্তমান: ${themeLabel})`,
          `Switch theme (current: ${themeLabel})`
        )}
        title={tr(`থিম: ${themeLabel}`, `Theme: ${themeLabel}`)}
        className={`min-h-[40px] ${compact ? 'px-2.5' : 'px-3'} rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${btnClasses}`}
      >
        <ThemeIcon className="w-4 h-4 shrink-0" aria-hidden="true" />
        {!compact && <span className="hidden sm:inline">{themeLabel}</span>}
      </button>

      <button
        type="button"
        onClick={toggleLanguage}
        data-testid="quick-lang-toggle"
        aria-label={
          prefs.language === 'bn' ? 'Switch language to English' : 'ভাষা বাংলায় পরিবর্তন করুন'
        }
        className={`min-h-[40px] ${compact ? 'px-2.5' : 'px-3'} rounded-xl text-xs font-bold inline-flex items-center gap-1 transition-colors cursor-pointer ${btnClasses}`}
      >
        <Globe className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span data-no-translate="true">{prefs.language === 'bn' ? 'EN' : 'বাংলা'}</span>
      </button>
    </div>
  );
}

export function AppearanceAccessibilityPanel() {
  const {
    prefs,
    setTheme,
    setLanguage,
    setTextSize,
    setHighContrast,
    setReduceMotion,
    tr,
  } = usePreferences();

  const themeOptions: { id: ThemePreference; labelBn: string; labelEn: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'system', labelBn: 'সিস্টেম অনুযায়ী', labelEn: 'System Default', icon: Monitor },
    { id: 'light', labelBn: 'হালকা', labelEn: 'Light', icon: Sun },
    { id: 'dark', labelBn: 'গাঢ়', labelEn: 'Dark', icon: Moon },
  ];

  const textSizeOptions: { id: TextSizePreference; labelBn: string; labelEn: string }[] = [
    { id: 'sm', labelBn: 'ছোট', labelEn: 'Small' },
    { id: 'md', labelBn: 'সাধারণ', labelEn: 'Normal' },
    { id: 'lg', labelBn: 'বড়', labelEn: 'Large' },
    { id: 'xl', labelBn: 'আরও বড়', labelEn: 'Extra Large' },
  ];

  return (
    <div
      className="space-y-5"
      data-testid="appearance-accessibility-panel"
    >
      {/* Theme */}
      <div className="space-y-2">
        <div className="text-sm font-semibold text-[#122622] flex items-center gap-2">
          <Sun className="w-4 h-4 brand-text" aria-hidden="true" />
          <span>{tr('থিম', 'Theme')}</span>
        </div>
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={tr('থিম নির্বাচন', 'Select theme')}>
          {themeOptions.map((opt) => {
            const Icon = opt.icon;
            const active = prefs.theme === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`pref-theme-${opt.id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setTheme(opt.id);
                }}
                className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  active
                    ? 'brand-bg text-white border-transparent'
                    : 'bg-[#FAF6F0] dark:!bg-[#14302B] text-[#1A2421] dark:text-[#F4F7F5] border-[#D8D1C5] dark:border-[#24544B] hover:border-[var(--brand-primary)]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{tr(opt.labelBn, opt.labelEn)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Language */}
      <div className="space-y-2">
        <div className="text-sm font-semibold text-[#122622] flex items-center gap-2">
          <Globe className="w-4 h-4 brand-text" aria-hidden="true" />
          <span>{tr('ভাষা', 'Language')}</span>
        </div>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={tr('ভাষা নির্বাচন', 'Select language')}>
          <button
            type="button"
            role="radio"
            aria-checked={prefs.language === 'bn'}
            data-testid="pref-lang-bn"
            onClick={(e) => {
              e.stopPropagation();
              setLanguage('bn');
            }}
            className={`min-h-[44px] px-3 py-2 rounded-xl border text-sm font-semibold transition-colors cursor-pointer ${
              prefs.language === 'bn'
                ? 'brand-bg text-white border-transparent'
                : 'bg-[#FAF6F0] dark:!bg-[#14302B] text-[#1A2421] dark:text-[#F4F7F5] border-[#D8D1C5] dark:border-[#24544B] hover:border-[var(--brand-primary)]'
            }`}
          >
            <span data-no-translate="true">বাংলা</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={prefs.language === 'en'}
            data-testid="pref-lang-en"
            onClick={(e) => {
              e.stopPropagation();
              setLanguage('en');
            }}
            className={`min-h-[44px] px-3 py-2 rounded-xl border text-sm font-semibold transition-colors cursor-pointer ${
              prefs.language === 'en'
                ? 'brand-bg text-white border-transparent'
                : 'bg-[#FAF6F0] dark:!bg-[#14302B] text-[#1A2421] dark:text-[#F4F7F5] border-[#D8D1C5] dark:border-[#24544B] hover:border-[var(--brand-primary)]'
            }`}
          >
            <span data-no-translate="true">English</span>
          </button>
        </div>
      </div>

      {/* Text Size */}
      <div className="space-y-2">
        <div className="text-sm font-semibold text-[#122622] flex items-center gap-2">
          <Type className="w-4 h-4 brand-text" aria-hidden="true" />
          <span>{tr('লেখার আকার', 'Text Size')}</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="radiogroup" aria-label={tr('লেখার আকার নির্বাচন', 'Select text size')}>
          {textSizeOptions.map((opt) => {
            const active = prefs.textSize === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`pref-textsize-${opt.id}`}
                onClick={() => setTextSize(opt.id)}
                className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'brand-bg text-white border-transparent'
                    : 'bg-[#FAF6F0] dark:!bg-[#14302B] text-[#1A2421] dark:text-[#F4F7F5] border-[#D8D1C5] dark:border-[#24544B] hover:border-[var(--brand-primary)]'
                }`}
              >
                {tr(opt.labelBn, opt.labelEn)}
              </button>
            );
          })}
        </div>
      </div>

      {/* High Contrast & Reduce Animations Switches */}
      <div className="space-y-2.5 pt-1">
        <label className="flex items-center justify-between gap-3 rounded-xl border border-[#E8E2D9] dark:border-[#24544B] bg-[#FAF6F0] dark:!bg-[#14302B] px-4 py-3 min-h-[52px] cursor-pointer">
          <span className="flex items-center gap-2.5 text-sm font-semibold text-[#122622]">
            <Contrast className="w-4 h-4 brand-text shrink-0" aria-hidden="true" />
            <span>{tr('উচ্চ কনট্রাস্ট', 'High Contrast')}</span>
          </span>
          <input
            type="checkbox"
            checked={prefs.highContrast}
            onChange={(e) => setHighContrast(e.target.checked)}
            data-testid="pref-high-contrast-toggle"
            className="w-5 h-5 accent-[var(--brand-primary)] cursor-pointer"
          />
        </label>

        <label className="flex items-center justify-between gap-3 rounded-xl border border-[#E8E2D9] dark:border-[#24544B] bg-[#FAF6F0] dark:!bg-[#14302B] px-4 py-3 min-h-[52px] cursor-pointer">
          <span className="flex items-center gap-2.5 text-sm font-semibold text-[#122622]">
            <Sparkles className="w-4 h-4 brand-text shrink-0" aria-hidden="true" />
            <span>{tr('অ্যানিমেশন কমান', 'Reduce Animations')}</span>
          </span>
          <input
            type="checkbox"
            checked={prefs.reduceMotion}
            onChange={(e) => setReduceMotion(e.target.checked)}
            data-testid="pref-reduce-motion-toggle"
            className="w-5 h-5 accent-[var(--brand-primary)] cursor-pointer"
          />
        </label>
      </div>
    </div>
  );
}
