import React, { createContext, useContext } from 'react';
import type { BrandingSettings, EditionSettings } from '../types/models';
import { DEFAULT_ACCENT_PRESET, DEFAULT_BRAND_NAME } from '../utils/prompt04Rules';
import { resolveBrandCssTokens } from '../utils/prompt10Rules';

export const DEFAULT_BRANDING_SETTINGS: BrandingSettings = {
  brandName: DEFAULT_BRAND_NAME,
  logoUrl: null,
  logoSavedAt: null,
  accentColor: DEFAULT_ACCENT_PRESET.primary,
  accentHover: DEFAULT_ACCENT_PRESET.hover,
  accentSoft: DEFAULT_ACCENT_PRESET.soft,
  supportPhone: '',
  supportEmail: '',
  minAppVersion: '',
  latestVersion: '',
  seoTitle: null,
  seoDescription: null,
  ogImageUrl: null,
  updatedAt: null,
};

export const DEFAULT_EDITION_SETTINGS: EditionSettings = {
  mode: 'provider',
  ownerUid: null,
  updatedBy: null,
  updatedAt: null,
};

export interface BrandContextValue {
  branding: BrandingSettings;
  edition: EditionSettings;
  tenantId?: string | null;
  tenantSlug?: string | null;
  isTenant?: boolean;
}

export const BrandContext = createContext<BrandContextValue>({
  branding: DEFAULT_BRANDING_SETTINGS,
  edition: DEFAULT_EDITION_SETTINGS,
  tenantId: null,
  tenantSlug: null,
  isTenant: false,
});

export function useBrand(): BrandContextValue {
  return useContext(BrandContext);
}

export function applyBrandCssVariables(
  branding: Pick<BrandingSettings, 'accentColor' | 'accentHover' | 'accentSoft'>,
  effectiveTheme: 'light' | 'dark' = 'light'
): void {
  if (typeof document === 'undefined') return;
  const tokens = resolveBrandCssTokens({
    accentColor: branding.accentColor,
    accentHover: branding.accentHover,
    accentSoft: branding.accentSoft,
    effectiveTheme,
  });
  const root = document.documentElement;
  root.style.setProperty('--brand-primary', tokens.primary);
  root.style.setProperty('--brand-hover', tokens.hover);
  root.style.setProperty('--brand-soft', tokens.soft);
  root.style.setProperty('--brand-on-primary', tokens.buttonText);
}
