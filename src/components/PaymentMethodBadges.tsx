import React from 'react';
import { DEFAULT_PAYMENT_METHODS } from '../utils/paymentClientUtils';

interface PaymentMethodMeta {
  id: string;
  label: string;
  accent: string;
  bg: string;
  border: string;
  mark: React.ReactNode;
}

const PAYMENT_METHOD_CATALOG: Record<string, PaymentMethodMeta> = {
  bkash: {
    id: 'bkash',
    label: 'bKash',
    accent: '#E2136E',
    bg: '#FFF1F7',
    border: '#F7C6DC',
    mark: (
      <svg viewBox="0 0 20 20" className="w-3.5 h-3.5 shrink-0" aria-hidden="true">
        <path d="M3 4.5L10.5 3L17 10L11 16.5L7.5 11.5L3 4.5Z" fill="#E2136E" />
        <path d="M10.5 3L14.5 9.5L11 16.5L9.2 10.5L10.5 3Z" fill="#B50E57" />
      </svg>
    ),
  },
  nagad: {
    id: 'nagad',
    label: 'Nagad',
    accent: '#E31E24',
    bg: '#FFF4F2',
    border: '#F8CFC8',
    mark: (
      <svg viewBox="0 0 20 20" className="w-3.5 h-3.5 shrink-0" aria-hidden="true">
        <circle cx="10" cy="10" r="7.5" fill="#F26522" />
        <path d="M6.5 11.5C7.6 7.5 11.2 6.2 14 7.8C12.1 8.4 10.3 10.1 9.5 13.5L6.5 11.5Z" fill="#FFF" />
      </svg>
    ),
  },
  rocket: {
    id: 'rocket',
    label: 'Rocket',
    accent: '#8C3494',
    bg: '#FAF2FB',
    border: '#E5C8E8',
    mark: (
      <svg viewBox="0 0 20 20" className="w-3.5 h-3.5 shrink-0" aria-hidden="true">
        <path d="M10 2.5C13.5 5 15 8.5 14 13.5L10 17.5L6 13.5C5 8.5 6.5 5 10 2.5Z" fill="#8C3494" />
        <circle cx="10" cy="9" r="2.2" fill="#FFF" />
      </svg>
    ),
  },
  upay: {
    id: 'upay',
    label: 'Upay',
    accent: '#00529B',
    bg: '#F0F6FC',
    border: '#C6DDF2',
    mark: (
      <svg viewBox="0 0 20 20" className="w-3.5 h-3.5 shrink-0" aria-hidden="true">
        <rect x="2.5" y="3.5" width="15" height="13" rx="3.5" fill="#00529B" />
        <path d="M6.5 7.5V11.2C6.5 12.6 7.8 13.6 10 13.6C12.2 13.6 13.5 12.6 13.5 11.2V7.5" stroke="#FFCB05" strokeWidth="2.1" strokeLinecap="round" fill="none" />
      </svg>
    ),
  },
};

interface PaymentMethodBadgesProps {
  methods?: string[];
  compact?: boolean;
  className?: string;
}

export function PaymentMethodBadges({
  methods,
  compact = false,
  className = '',
}: PaymentMethodBadgesProps) {
  const keys =
    methods && methods.length > 0
      ? methods
          .map((m) => m.trim().toLowerCase())
          .filter((m) => Boolean(PAYMENT_METHOD_CATALOG[m]))
      : [...DEFAULT_PAYMENT_METHODS];

  const resolved = (keys.length > 0 ? keys : [...DEFAULT_PAYMENT_METHODS]).map(
    (k) => PAYMENT_METHOD_CATALOG[k]
  );

  return (
    <div
      data-testid="payment-method-badges"
      className={`inline-flex flex-wrap items-center gap-1.5 ${className}`}
      aria-label="bKash, Nagad, Rocket, Upay"
    >
      {resolved.map((m) => (
        <span
          key={m.id}
          data-no-translate="true"
          className={`inline-flex items-center gap-1 rounded-md border font-semibold ${
            compact ? 'px-1.5 py-0.5 text-[11px]' : 'px-2 py-0.5 text-xs'
          }`}
          style={{
            color: m.accent,
            backgroundColor: m.bg,
            borderColor: m.border,
          }}
        >
          {m.mark}
          <span>{m.label}</span>
        </span>
      ))}
    </div>
  );
}
