import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import { doc, getDoc, type Firestore } from 'firebase/firestore';
import { buildPortalWebManifest, type PwaPortalScope } from '../utils/prompt10Rules';
import type { LanguagePreference } from '../types/models';

interface CachedBranding {
  brandName: string;
  accentColor: string;
  logoUrl: string | null;
  logoSavedAtMs: number;
  fetchedAtMs: number;
}

const BRANDING_CACHE_TTL_MS = 15_000;
let cachedBranding: CachedBranding | null = null;

async function getLiveBranding(
  getBackendService: () => Promise<{ db: Firestore }>
): Promise<CachedBranding> {
  const now = Date.now();
  if (cachedBranding && now - cachedBranding.fetchedAtMs < BRANDING_CACHE_TTL_MS) {
    return cachedBranding;
  }

  try {
    const { db } = await getBackendService();
    const snap = await getDoc(doc(db, 'settings', 'branding'));
    if (snap.exists()) {
      const data = snap.data() as {
        brandName?: string;
        accentColor?: string;
        logoUrl?: string | null;
        logoSavedAt?: { toMillis?: () => number } | null;
      };
      cachedBranding = {
        brandName:
          typeof data.brandName === 'string' && data.brandName.trim()
            ? data.brandName.trim()
            : 'SendX BD',
        accentColor:
          typeof data.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(data.accentColor.trim())
            ? data.accentColor.trim()
            : '#0E6B5C',
        logoUrl: typeof data.logoUrl === 'string' && data.logoUrl.trim() ? data.logoUrl.trim() : null,
        logoSavedAtMs:
          data.logoSavedAt && typeof data.logoSavedAt.toMillis === 'function'
            ? data.logoSavedAt.toMillis()
            : 0,
        fetchedAtMs: now,
      };
      return cachedBranding;
    }
  } catch {
    // Fallback to default branding
  }

  return (
    cachedBranding ?? {
      brandName: 'SendX BD',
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

  const serveManifest =
    (portal: PwaPortalScope) => async (req: Request, res: Response) => {
      const lang: LanguagePreference = req.query.lang === 'en' ? 'en' : 'bn';
      const brand = await getLiveBranding(getBackendService);
      const manifest = buildPortalWebManifest({
        portal,
        brandName: brand.brandName,
        accentColor: brand.accentColor,
        language: lang,
        logoVersion: brand.logoSavedAtMs ? String(brand.logoSavedAtMs) : null,
      });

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
    async (_req: Request, res: Response) => {
      try {
        if (allowRawUpload) {
          const brand = await getLiveBranding(getBackendService);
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
