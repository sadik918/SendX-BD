import React, { useEffect, useState } from 'react';
import { Download, Share, Smartphone, X } from 'lucide-react';
import { Modal } from './Modal';
import { usePreferences } from './PreferencesContext';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const DISMISS_PREFIX = 'sendx_pwa_dismissed_';

export function usePWAInstall(portal: 'merchant' | 'admin') {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [dismissed, setDismissed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem(`${DISMISS_PREFIX}${portal}`) === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const ua = window.navigator.userAgent.toLowerCase();
    const iosDevice = /iphone|ipad|ipod/.test(ua);
    const isSafari = /safari/.test(ua) && !/crios|fxios|edgios/.test(ua);
    setIsIOS(iosDevice && isSafari);

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(`${DISMISS_PREFIX}${portal}`, 'true');
    } catch {
      // ignore
    }
  };

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    dismissed,
    install,
    dismiss,
  };
}

interface PWAInstallBannerProps {
  portal: 'merchant' | 'admin';
  brandName: string;
}

export function PWAInstallBanner({ portal, brandName }: PWAInstallBannerProps) {
  const { isInstallable, isInstalled, isIOS, dismissed, install, dismiss } = usePWAInstall(portal);
  const { tr } = usePreferences();
  const [iosGuideOpen, setIosGuideOpen] = useState(false);

  // Never show when already running as standalone PWA, dismissed, or browser unsupported
  if (isInstalled || dismissed || (!isInstallable && !isIOS)) {
    return null;
  }

  const portalLabel =
    portal === 'admin' ? tr('অ্যাডমিন অ্যাপ', 'Admin App') : tr('মার্চেন্ট অ্যাপ', 'Merchant App');

  return (
    <>
      <div
        data-testid={`pwa-install-banner-${portal}`}
        className="no-print card-surface p-3.5 sm:p-4 border border-[var(--brand-primary)]/30 flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl brand-soft-bg brand-text flex items-center justify-center shrink-0">
            <Smartphone className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold text-[#122622] truncate">
              <span data-no-translate="true">{brandName}</span> — {portalLabel}
            </div>
            <div className="text-xs text-[#5A6A65]">
              {isIOS
                ? tr(
                    'iPhone/iPad হোম স্ক্রিনে যুক্ত করে দ্রুত ব্যবহার করুন',
                    'Add to your iPhone/iPad Home Screen for quick access'
                  )
                : tr(
                    'হোম স্ক্রিনে ইনস্টল করে আলাদা অ্যাপ হিসেবে ব্যবহার করুন',
                    'Install on your home screen as a standalone app'
                  )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isInstallable ? (
            <button
              type="button"
              onClick={() => void install()}
              data-testid={`pwa-install-btn-${portal}`}
              className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{tr('অ্যাপ হিসেবে ইনস্টল করুন', 'Install as App')}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setIosGuideOpen(true)}
              data-testid={`pwa-ios-guide-btn-${portal}`}
              className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Share className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{tr('iOS-এ ইনস্টল পদ্ধতি', 'How to Install on iOS')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={dismiss}
            aria-label={tr('ইনস্টল বার্তা বন্ধ করুন', 'Dismiss install prompt')}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#5A6A65] hover:bg-[#FAF6F0] cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <Modal
        open={iosGuideOpen}
        title={tr('iPhone / iPad-এ ইনস্টল করুন', 'Install on iPhone / iPad')}
        onClose={() => setIosGuideOpen(false)}
      >
        <div className="space-y-4 text-sm text-[#2A3A35]">
          <ol className="list-decimal list-inside space-y-2.5 leading-relaxed">
            <li>
              {tr(
                'Safari ব্রাউজারের নিচের টুলবারে Share বাটনে ট্যাপ করুন।',
                'Tap the Share button in the Safari browser toolbar.'
              )}
            </li>
            <li>
              {tr(
                'নিচে স্ক্রল করে "Add to Home Screen" অপশনে ট্যাপ করুন।',
                'Scroll down and tap "Add to Home Screen".'
              )}
            </li>
            <li>
              {tr(
                'উপরের "Add" বাটনে ট্যাপ করুন — অ্যাপটি এই পোর্টালের জন্য যুক্ত হয়ে যাবে।',
                'Tap "Add" in the top right — the app will open directly into this portal.'
              )}
            </li>
          </ol>
          <div className="flex justify-end pt-2">
            <button
              type="button"
              onClick={() => setIosGuideOpen(false)}
              className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
            >
              {tr('বুঝেছি', 'Got it')}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}
