import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPortalWebManifest,
  DARK_PALETTE,
  DEFAULT_USER_PREFERENCES,
  formatOfflineBannerText,
  getOfflineBlockedMessage,
  hasBengaliChars,
  isUrlSafeForSwStaticCache,
  resolveBrandCssTokens,
  resolveEffectiveTheme,
  sanitizeUserPreferences,
  translateUiTextToEnglish,
} from './prompt10Rules';

describe('Prompt 10: Theme, Preferences, PWA & Offline Rules', () => {
  it('sanitizes user preferences with safe defaults and resolves system/light/dark theme', () => {
    const clean = sanitizeUserPreferences({
      theme: 'invalid',
      language: 'fr',
      textSize: 'huge',
      highContrast: 'yes',
      reduceMotion: true,
    });
    assert.deepEqual(clean, {
      ...DEFAULT_USER_PREFERENCES,
      reduceMotion: true,
    });

    assert.equal(resolveEffectiveTheme('system', true), 'dark');
    assert.equal(resolveEffectiveTheme('system', false), 'light');
    assert.equal(resolveEffectiveTheme('dark', false), 'dark');
    assert.equal(resolveEffectiveTheme('light', true), 'light');
  });

  it('uses exact #2FA38C primary in dark mode for default Deep Teal and boosts dark buyer accents for contrast', () => {
    const defaultDark = resolveBrandCssTokens({
      accentColor: '#0E6B5C',
      accentHover: '#0B564A',
      accentSoft: '#EEF6F4',
      effectiveTheme: 'dark',
    });
    assert.equal(defaultDark.primary, DARK_PALETTE.primary);
    assert.equal(defaultDark.buttonText, '#FFFFFF');

    const customDark = resolveBrandCssTokens({
      accentColor: '#1E3A8A',
      accentHover: '#172554',
      accentSoft: '#EFF6FF',
      effectiveTheme: 'dark',
    });
    assert.notEqual(customDark.primary, '#1E3A8A');
    assert.equal(customDark.buttonText, '#FFFFFF');
  });

  it('generates strictly separated PWA manifests for /login merchant and /admin portals with shortcuts & maskable icons', () => {
    const merchant = buildPortalWebManifest({
      portal: 'merchant',
      brandName: 'DhakaSMS Pro',
      accentColor: '#0E6B5C',
      language: 'bn',
    });
    assert.equal(merchant.id, '/login');
    assert.equal(merchant.start_url, '/login');
    assert.equal(merchant.scope, '/login');
    assert.equal(merchant.display, 'standalone');
    assert.ok(merchant.short_name.length <= 12);
    assert.ok(merchant.icons.some((i) => i.sizes === '192x192' && i.purpose === 'any'));
    assert.ok(merchant.icons.some((i) => i.sizes === '512x512' && i.purpose === 'any'));
    assert.ok(merchant.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
    assert.deepEqual(
      merchant.shortcuts?.map((s) => s.url),
      ['/login/send', '/login/plans', '/login/history']
    );

    const admin = buildPortalWebManifest({
      portal: 'admin',
      brandName: 'DhakaSMS Pro',
      accentColor: '#0E6B5C',
      language: 'en',
    });
    assert.equal(admin.id, '/admin');
    assert.equal(admin.start_url, '/admin');
    assert.equal(admin.scope, '/admin');
    assert.deepEqual(
      admin.shortcuts?.map((s) => s.url),
      ['/admin', '/admin/reports', '/admin/gateway']
    );
  });

  it('formats honest Asia/Dhaka offline banners and never allows caching API/secret routes in SW', () => {
    const ts = Date.UTC(2026, 5, 10, 8, 25, 0); // 14:25 Asia/Dhaka (+06:00)
    assert.equal(formatOfflineBannerText(ts, 'bn'), 'ইন্টারনেট নেই — শেষ আপডেট 14:25');
    assert.equal(formatOfflineBannerText(ts, 'en'), 'You are offline — last updated 14:25');
    assert.ok(getOfflineBlockedMessage('bn').includes('অফলাইনে'));
    assert.ok(getOfflineBlockedMessage('en').includes('offline'));

    assert.equal(isUrlSafeForSwStaticCache('/api/admin/staff', 'https://sendxbd.com'), false);
    assert.equal(isUrlSafeForSwStaticCache('/api/v1/sms/send', 'https://sendxbd.com'), false);
    assert.equal(
      isUrlSafeForSwStaticCache('https://firestore.googleapis.com/v1/projects/x', 'https://sendxbd.com'),
      false
    );
    assert.equal(isUrlSafeForSwStaticCache('/assets/index.js', 'https://sendxbd.com'), true);
    assert.equal(
      isUrlSafeForSwStaticCache('https://fonts.googleapis.com/css2?family=Hind', 'https://sendxbd.com'),
      true
    );
  });

  it('translates UI chrome and admin page-body copy accurately to English while keeping Taka currency intact', () => {
    assert.equal(translateUiTextToEnglish('ড্যাশবোর্ড'), 'Dashboard');
    assert.equal(translateUiTextToEnglish('SMS পাঠান'), 'Send SMS');
    assert.equal(translateUiTextToEnglish('মোট বার্তা: 25টি'), 'Total messages: 25');
    assert.equal(translateUiTextToEnglish('৳1,250'), '৳1,250');
    assert.equal(hasBengaliChars('৳1,250'), false);
    assert.equal(hasBengaliChars('Purchase Price (৳)'), false);
    assert.equal(hasBengaliChars('লাভ'), true);

    const samples = [
      'লাভ ও খরচ বিশ্লেষণ',
      'স্টাফ ও ভূমিকা ব্যবস্থাপনা',
      'আমন্ত্রণ বাতিল করবেন?',
      'কুপন ও ডিসকাউন্ট ব্যবস্থাপনা',
      'প্ল্যান এডিটর',
      'বার্তা বন্ধ করুন',
      'সক্রিয় ডিভাইস ও সেশন',
    ];
    for (const s of samples) {
      const translated = translateUiTextToEnglish(s);
      assert.equal(
        hasBengaliChars(translated),
        false,
        `Expected "${s}" to translate cleanly without Bengali chars, got "${translated}"`
      );
    }
  });
});
