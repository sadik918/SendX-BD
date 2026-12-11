import React, { createContext, useContext } from 'react';
import type { BrandingSettings, EditionSettings } from '../types/models';
import { DEFAULT_ACCENT_PRESET, DEFAULT_BRAND_NAME } from '../utils/prompt04Rules';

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
}

export const BrandContext = createContext<BrandContextValue>({
  branding: DEFAULT_BRANDING_SETTINGS,
  edition: DEFAULT_EDITION_SETTINGS,
});

export function useBrand(): BrandContextValue {
  return useContext(BrandContext);
}

export function applyBrandCssVariables(branding: Pick<BrandingSettings, 'accentColor' | 'accentHover' | 'accentSoft'>): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--brand-primary', branding.accentColor || DEFAULT_ACCENT_PRESET.primary);
  root.style.setProperty('--brand-hover', branding.accentHover || DEFAULT_ACCENT_PRESET.hover);
  root.style.setProperty('--brand-soft', branding.accentSoft || DEFAULT_ACCENT_PRESET.soft);
}
