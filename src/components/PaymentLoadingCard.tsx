import React, { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  getPaymentLoadingCopy,
  PAYMENT_SLOW_NOTICE_THRESHOLD_MS,
} from '../utils/checkoutSessionRules';
import { usePreferences } from './PreferencesContext';

interface PaymentLoadingCardProps {
  compact?: boolean;
  testId?: string;
  className?: string;
}

/**
 * Full-card loading surface that replaces checkout form areas while PayVerify
 * creates a payment session. Escalates to "আরেকটু অপেক্ষা করুন…" after 10s
 * and never auto-cancels.
 */
export function PaymentLoadingCard({
  compact = false,
  testId = 'payment-loading-card',
  className = '',
}: PaymentLoadingCardProps) {
  const { language } = usePreferences();
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const startMs = Date.now();
    const timer = window.setTimeout(() => {
      setElapsedMs(Date.now() - startMs);
    }, PAYMENT_SLOW_NOTICE_THRESHOLD_MS);
    return () => window.clearTimeout(timer);
  }, []);

  const copy = getPaymentLoadingCopy(language, elapsedMs);

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid={testId}
      className={`rounded-2xl border border-[#C6E0DA] dark:border-[#24544B] bg-[#EEF6F4]/80 dark:bg-[#133830]/75 flex flex-col items-center justify-center text-center ${
        compact ? 'px-4 py-7 gap-3' : 'px-6 py-12 gap-4'
      } ${className}`}
    >
      <div className="relative flex items-center justify-center">
        <span
          aria-hidden="true"
          className={`absolute rounded-full bg-[#0E6B5C]/15 dark:bg-[#2FBF9B]/20 animate-pulse ${
            compact ? 'w-14 h-14' : 'w-16 h-16'
          }`}
        />
        <span
          className={`relative rounded-full bg-white dark:bg-[#0E2723] border border-[#C6E0DA] dark:border-[#2A7861] shadow-sm flex items-center justify-center ${
            compact ? 'w-11 h-11' : 'w-13 h-13'
          }`}
        >
          <Loader2
            className={`animate-spin text-[#0E6B5C] dark:text-[#2FBF9B] ${
              compact ? 'w-5 h-5' : 'w-6 h-6'
            }`}
          />
        </span>
      </div>

      <div className="space-y-1.5">
        <p
          className={`font-bold text-[#1A2E2A] dark:text-[#F4F7F5] ${
            compact ? 'text-sm' : 'text-base'
          }`}
        >
          {copy.creatingLabel}
        </p>
        {copy.slowNotice && (
          <p
            data-testid="payment-slow-notice"
            className="text-xs font-semibold text-[#0E6B5C] dark:text-[#5EE6B4]"
          >
            {copy.slowNotice}
          </p>
        )}
      </div>
    </div>
  );
}
