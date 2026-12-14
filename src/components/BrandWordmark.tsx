import React from 'react';
import { DEFAULT_BRAND_NAME } from '../utils/prompt04Rules';
import { useBrand } from './BrandContext';

interface BrandWordmarkProps {
  size?: 'sm' | 'md' | 'lg';
  override?: {
    brandName: string;
    logoUrl?: string | null;
    accentColor?: string;
  };
}

export function BrandWordmark({ size = 'md', override }: BrandWordmarkProps) {
  const { branding } = useBrand();
  const brandName = (override?.brandName ?? branding.brandName ?? DEFAULT_BRAND_NAME).trim() || DEFAULT_BRAND_NAME;
  const logoUrl = override !== undefined ? (override.logoUrl ?? null) : branding.logoUrl;
  const primaryColor = override?.accentColor || 'var(--brand-primary)';

  const sizeClass =
    size === 'sm' ? 'text-lg' : size === 'lg' ? 'text-2xl' : 'text-xl';
  const logoSizeClass =
    size === 'sm' ? 'h-7 w-7' : size === 'lg' ? 'h-9 w-9' : 'h-8 w-8';

  const isDefaultWordmark = brandName === DEFAULT_BRAND_NAME && !logoUrl;

  if (isDefaultWordmark) {
    return (
      <span
        data-no-translate="true"
        className={`inline-flex items-baseline font-bold tracking-tight whitespace-nowrap shrink-0 select-none ${sizeClass}`}
      >
        <span className="brand-wordmark-primary" style={{ color: primaryColor }}>
          Send
        </span>
        <span className="text-[#E9A426]">X</span>
        <span
          className="brand-wordmark-primary ml-1 text-[0.62em] font-semibold tracking-wider opacity-85"
          style={{ color: primaryColor }}
        >
          BD
        </span>
      </span>
    );
  }

  return (
    <span
      data-no-translate="true"
      className={`inline-flex items-center gap-2 font-bold tracking-tight whitespace-nowrap shrink-0 select-none ${sizeClass}`}
    >
      {logoUrl && (
        <img
          src={logoUrl}
          alt={brandName}
          className={`${logoSizeClass} rounded-lg object-contain shrink-0 bg-white border border-[#E8E2D9] p-0.5`}
        />
      )}
      <span
        className="brand-wordmark-primary truncate max-w-[180px] sm:max-w-[240px]"
        style={{ color: primaryColor }}
      >
        {brandName}
      </span>
    </span>
  );
}
