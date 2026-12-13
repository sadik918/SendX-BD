import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import { type Firestore } from 'firebase/firestore';
import { buildPortalWebManifest, type PwaPortalScope } from '../utils/prompt10Rules';
import type { LanguagePreference } from '../types/models';
import { getTenantSettingDoc, resolveRequestTenantContext } from './prompt13Routes';

interface CachedBranding {
  brandName: string;
  accentColor: string;
  logoUrl: string | null;
  logoSavedAtMs: number;
  fetchedAtMs: number;
}

const BRANDING_CACHE_TTL_MS = 15_000;
const brandingCacheByTenant = new Map<string, CachedBranding>();

async function getLiveBrandingForTenant(
  getBackendService: () => Promise<{ db: Firestore }>,
  tenantId: string | null,
  fallbackBrandName?: string | null
): Promise<CachedBranding> {
  const cacheKey = tenantId || '__platform__';
  const now = Date.now();
  const cached = brandingCacheByTenant.get(cacheKey);
  if (cached && now - cached.fetchedAtMs < BRANDING_CACHE_TTL_MS) {
    return cached;
  }

  try {
    const { db } = await getBackendService();
    const data = await getTenantSettingDoc(db, tenantId, 'branding');
    if (data) {
      const next: CachedBranding = {
        brandName:
          typeof data.brandName === 'string' && data.brandName.trim()
            ? data.brandName.trim()
            : fallbackBrandName || 'SendX BD',
        accentColor:
          typeof data.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(data.accentColor.trim())
            ? data.accentColor.trim()
            : '#0E6B5C',
        logoUrl: typeof data.logoUrl === 'string' && data.logoUrl.trim() ? data.logoUrl.trim() : null,
        logoSavedAtMs:
          data.logoSavedAt &&
          typeof data.logoSavedAt === 'object' &&
          'toMillis' in data.logoSavedAt &&
          typeof (data.logoSavedAt as { toMillis: unknown }).toMillis === 'function'
            ? (data.logoSavedAt as { toMillis: () => number }).toMillis()
            : 0,
        fetchedAtMs: now,
      };
      brandingCacheByTenant.set(cacheKey, next);
      return next;
    }
  } catch {
    // Fallback to default branding
  }

  return (
    cached ?? {
      brandName: fallbackBrandName || 'SendX BD',
      accentColor: '#0E6B5C',
      logoUrl: null,
      logoSavedAtMs: 0,
      fetchedAtMs: now,
    }
  );
}

function decodePngDataUrl(dataUrl: string | null): Buffer | null {
  if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) return null;
  const b64 = dataUrl.slice('data:image/png;base64,'.length);
  if (b64.length > 1_200_000) return null;
  try {
    const buf = Buffer.from(b64, 'base64');
    // Verify PNG magic signature
    if (
      buf.length > 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    ) {
      return buf;
    }
  } catch {
    // invalid base64
  }
  return null;
}

export function registerPwaRoutes(params: {
  app: Express;
  rootDir: string;
  getBackendService: () => Promise<{ db: Firestore }>;
}): void {
  const { app, rootDir, getBackendService } = params;
  const publicDir = path.resolve(rootDir, 'public');

  const resolveReqTenant = async (req: Request) => {
    try {
      const { db } = await getBackendService();
      // Support ?tenant=slug or ?tenantId=...
      const tenantQuery =
        typeof req.query.tenant === 'string' && req.query.tenant.trim()
          ? req.query.tenant.trim().toLowerCase()
          : '';
      if (tenantQuery && !req.header('x-sendx-tenant-slug') && !req.header('x-sendx-tenant')) {
        // Clone minimal query hint via header check
        (req.query as Record<string, unknown>).tenantSlug = tenantQuery;
        delete (req.query as Record<string, unknown>).tenant;
      }
      const ctx = await resolveRequestTenantContext(db, req);
      return ctx;
    } catch {
      return {
        notFoundSlug: false,
        tenantId: null,
        tenantSlug: null,
        tenant: null,
      };
    }
  };

  const serveManifest =
    (portal: PwaPortalScope) => async (req: Request, res: Response) => {
      const lang: LanguagePreference = req.query.lang === 'en' ? 'en' : 'bn';
      const tenantCtx = await resolveReqTenant(req);
      const tenantId = tenantCtx.notFoundSlug ? null : tenantCtx.tenantId;
      const tenantSlug = tenantCtx.notFoundSlug ? null : tenantCtx.tenantSlug;
      const brand = await getLiveBrandingForTenant(
        getBackendService,
        tenantId,
        tenantCtx.tenant?.brandName ?? null
      );
      const manifest = buildPortalWebManifest({
        portal,
        brandName: brand.brandName,
        accentColor: brand.accentColor,
        language: lang,
        logoVersion: brand.logoSavedAtMs ? String(brand.logoSavedAtMs) : null,
      });

      if (tenantSlug) {
        const prefix = `/t/${tenantSlug}`;
        manifest.id = `${prefix}${manifest.id === '/' ? '' : manifest.id}` || prefix;
        manifest.start_url = `${prefix}${manifest.start_url === '/' ? '' : manifest.start_url}` || prefix;
        manifest.scope = `${prefix}${manifest.scope === '/' ? '' : manifest.scope}` || prefix;
        if (Array.isArray(manifest.shortcuts)) {
          manifest.shortcuts = manifest.shortcuts.map((s) => ({
            ...s,
            url: `${prefix}${s.url === '/' ? '' : s.url}`,
          }));
        }
        manifest.icons = manifest.icons.map((ic) => ({
          ...ic,
          src: `${ic.src}${ic.src.includes('?') ? '&' : '?'}tenant=${encodeURIComponent(tenantSlug)}`,
        }));
      }

      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=60');
      if (portal === 'admin') {
        res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      }
      res.json(manifest);
    };

  app.get('/manifest-merchant.webmanifest', serveManifest('merchant'));
  app.get('/manifest-admin.webmanifest', serveManifest('admin'));
  app.get('/manifest-public.webmanifest', serveManifest('public'));

  const serveBrandIcon =
    (defaultFileName: string, allowRawUpload: boolean) =>
    async (req: Request, res: Response) => {
      try {
        if (allowRawUpload) {
          const tenantCtx = await resolveReqTenant(req);
          const tenantId = tenantCtx.notFoundSlug ? null : tenantCtx.tenantId;
          const brand = await getLiveBrandingForTenant(
            getBackendService,
            tenantId,
            tenantCtx.tenant?.brandName ?? null
          );
          const customPng = decodePngDataUrl(brand.logoUrl);
          if (customPng) {
            res.setHeader('Content-Type', 'image/png');
            res.setHeader('Cache-Control', 'public, max-age=300');
            res.send(customPng);
            return;
          }
        }
      } catch {
        // Fallback to static asset
      }

      const fallbackPath = path.join(publicDir, defaultFileName);
      if (fs.existsSync(fallbackPath)) {
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        res.sendFile(fallbackPath);
        return;
      }

      res.status(404).end();
    };

  app.get('/pwa-icon-192.png', serveBrandIcon('pwa-icon-192.png', true));
  app.get('/pwa-icon-512.png', serveBrandIcon('pwa-icon-512.png', true));
  app.get('/pwa-icon-maskable-512.png', serveBrandIcon('pwa-icon-maskable-512.png', false));
  app.get('/apple-touch-icon.png', serveBrandIcon('apple-touch-icon.png', true));

  app.get('/sw.js', (_req, res) => {
    const swPath = path.join(publicDir, 'sw.js');
    if (!fs.existsSync(swPath)) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Service-Worker-Allowed', '/');
    res.sendFile(swPath);
  });
}
