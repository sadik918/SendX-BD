import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { doc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import { getPortalDb, type AuthPortalScope } from '../lib/firebase';
import type {
  LanguagePreference,
  TextSizePreference,
  ThemePreference,
  UserPreferences,
} from '../types/models';
import {
  DEFAULT_USER_PREFERENCES,
  formatLocalizedDateTime,
  hasBengaliChars,
  resolveEffectiveTheme,
  sanitizeUserPreferences,
  translateUiTextToEnglish,
} from '../utils/prompt10Rules';

export const PREF_STORAGE_KEYS = {
  theme: 'sendx_pref_theme',
  language: 'sendx_pref_lang',
  textSize: 'sendx_pref_text_size',
  highContrast: 'sendx_pref_high_contrast',
  reduceMotion: 'sendx_pref_reduce_motion',
} as const;

export function loadLocalPreferences(): UserPreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_USER_PREFERENCES };
  try {
    return sanitizeUserPreferences({
      theme: localStorage.getItem(PREF_STORAGE_KEYS.theme),
      language: localStorage.getItem(PREF_STORAGE_KEYS.language),
      textSize: localStorage.getItem(PREF_STORAGE_KEYS.textSize),
      highContrast: localStorage.getItem(PREF_STORAGE_KEYS.highContrast) === 'true',
      reduceMotion: localStorage.getItem(PREF_STORAGE_KEYS.reduceMotion) === 'true',
    });
  } catch {
    return { ...DEFAULT_USER_PREFERENCES };
  }
}

export function saveLocalPreferences(prefs: UserPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(PREF_STORAGE_KEYS.theme, prefs.theme);
    localStorage.setItem(PREF_STORAGE_KEYS.language, prefs.language);
    localStorage.setItem(PREF_STORAGE_KEYS.textSize, prefs.textSize);
    localStorage.setItem(PREF_STORAGE_KEYS.highContrast, prefs.highContrast ? 'true' : 'false');
    localStorage.setItem(PREF_STORAGE_KEYS.reduceMotion, prefs.reduceMotion ? 'true' : 'false');
  } catch {
    // Storage quota or private browsing
  }
}

export interface PreferencesContextValue {
  prefs: UserPreferences;
  effectiveTheme: 'light' | 'dark';
  effectiveReduceMotion: boolean;
  language: LanguagePreference;
  updatePreferences: (patch: Partial<UserPreferences>) => void;
  setTheme: (theme: ThemePreference) => void;
  setLanguage: (language: LanguagePreference) => void;
  setTextSize: (textSize: TextSizePreference) => void;
  setHighContrast: (enabled: boolean) => void;
  setReduceMotion: (enabled: boolean) => void;
  tr: (bn: string, en: string) => string;
  formatDateTime: (ms: number | null | undefined) => string;
}

const PreferencesContext = createContext<PreferencesContextValue>({
  prefs: DEFAULT_USER_PREFERENCES,
  effectiveTheme: 'light',
  effectiveReduceMotion: false,
  language: 'bn',
  updatePreferences: () => {},
  setTheme: () => {},
  setLanguage: () => {},
  setTextSize: () => {},
  setHighContrast: () => {},
  setReduceMotion: () => {},
  tr: (bn) => bn,
  formatDateTime: (ms) => formatLocalizedDateTime(ms, 'bn'),
});

export function usePreferences(): PreferencesContextValue {
  return useContext(PreferencesContext);
}

// =============================================================================
// Lossless UI-Chrome DOM Translator (preserves data-no-translate="true" user data)
// =============================================================================

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'CODE', 'PRE', 'TEXTAREA', 'NOSCRIPT', 'SVG']);

function isInsideProtectedElement(node: Node | null): boolean {
  let cur: Element | null =
    node && node.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node?.parentElement ?? null;
  while (cur) {
    if (SKIP_TAGS.has(cur.tagName)) return true;
    if (cur.getAttribute('data-no-translate') === 'true') return true;
    cur = cur.parentElement;
  }
  return false;
}

function useDomUiChromeTranslator(language: LanguagePreference) {
  const originalTextMapRef = useRef<WeakMap<Text, string>>(new WeakMap());
  const originalAttrMapRef = useRef<WeakMap<Element, Record<string, string>>>(new WeakMap());
  const translatedNodesRef = useRef<Set<Text>>(new Set());
  const translatedElsRef = useRef<Set<Element>>(new Set());

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.getElementById('root');
    if (!root) return;

    const textMap = originalTextMapRef.current;
    const attrMap = originalAttrMapRef.current;
    const trackedTexts = translatedNodesRef.current;
    const trackedEls = translatedElsRef.current;

    const restoreAll = () => {
      for (const node of trackedTexts) {
        const orig = textMap.get(node);
        if (orig !== undefined && node.nodeValue !== orig) {
          node.nodeValue = orig;
        }
      }
      trackedTexts.clear();

      for (const el of trackedEls) {
        const origAttrs = attrMap.get(el);
        if (origAttrs) {
          for (const [k, v] of Object.entries(origAttrs)) {
            if (el.getAttribute(k) !== v) {
              el.setAttribute(k, v);
            }
          }
        }
      }
      trackedEls.clear();
    };

    if (language === 'bn') {
      restoreAll();
      return;
    }

    const ATTRS_TO_TRANSLATE = ['placeholder', 'aria-label', 'title'] as const;

    const translateTextNode = (node: Text) => {
      if (isInsideProtectedElement(node)) return;
      const current = node.nodeValue ?? '';
      if (!current || !hasBengaliChars(current)) return;
      if (!textMap.has(node)) {
        textMap.set(node, current);
      }
      const next = translateUiTextToEnglish(current);
      if (next !== current) {
        node.nodeValue = next;
        trackedTexts.add(node);
      }
    };

    const translateElementAttrs = (el: Element) => {
      if (SKIP_TAGS.has(el.tagName) || el.getAttribute('data-no-translate') === 'true') return;
      if (isInsideProtectedElement(el)) return;
      let stored = attrMap.get(el);
      for (const attr of ATTRS_TO_TRANSLATE) {
        const val = el.getAttribute(attr);
        if (!val || !hasBengaliChars(val)) continue;
        if (!stored) {
          stored = {};
          attrMap.set(el, stored);
        }
        if (!(attr in stored)) {
          stored[attr] = val;
        }
        const next = translateUiTextToEnglish(val);
        if (next !== val) {
          el.setAttribute(attr, next);
          trackedEls.add(el);
        }
      }
    };

    const walk = (start: Node) => {
      if (start.nodeType === Node.TEXT_NODE) {
        translateTextNode(start as Text);
        return;
      }
      if (start.nodeType !== Node.ELEMENT_NODE) return;
      const el = start as Element;
      if (SKIP_TAGS.has(el.tagName) || el.getAttribute('data-no-translate') === 'true') return;
      translateElementAttrs(el);
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      let current: Node | null = walker.nextNode();
      while (current) {
        if (current.nodeType === Node.TEXT_NODE) {
          translateTextNode(current as Text);
        } else if (current.nodeType === Node.ELEMENT_NODE) {
          translateElementAttrs(current as Element);
        }
        current = walker.nextNode();
      }
    };

    walk(root);

    let rafId: number | null = null;
    const pendingNodes = new Set<Node>();

    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'characterData' && m.target) {
          pendingNodes.add(m.target);
        } else if (m.type === 'childList') {
          m.addedNodes.forEach((n) => pendingNodes.add(n));
        } else if (m.type === 'attributes' && m.target) {
          pendingNodes.add(m.target);
        }
      }
      if (pendingNodes.size > 0 && rafId === null) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          const batch = Array.from(pendingNodes);
          pendingNodes.clear();
          for (const node of batch) {
            walk(node);
          }
        });
      }
    });

    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['placeholder', 'aria-label', 'title'],
    });

    return () => {
      observer.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      restoreAll();
    };
  }, [language]);
}

interface PreferencesProviderProps {
  uid: string | null;
  portal?: AuthPortalScope;
  children: React.ReactNode;
}

export function PreferencesProvider({ uid, portal, children }: PreferencesProviderProps) {
  const [prefs, setPrefs] = useState<UserPreferences>(() => loadLocalPreferences());
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  );
  const [systemReduceMotion, setSystemReduceMotion] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  );

  // Track system theme & reduced-motion changes live
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const darkMq = window.matchMedia('(prefers-color-scheme: dark)');
    const motionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onDarkChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    const onMotionChange = (e: MediaQueryListEvent) => setSystemReduceMotion(e.matches);
    darkMq.addEventListener('change', onDarkChange);
    motionMq.addEventListener('change', onMotionChange);
    return () => {
      darkMq.removeEventListener('change', onDarkChange);
      motionMq.removeEventListener('change', onMotionChange);
    };
  }, []);

  // Sync per-account preferences from Firestore userPreferences/{uid}
  useEffect(() => {
    if (!uid) return;
    const prefRef = doc(getPortalDb(portal), 'userPreferences', uid);
    const unsub = onSnapshot(
      prefRef,
      (snap) => {
        if (!snap.exists()) return;
        const remote = sanitizeUserPreferences(snap.data());
        setPrefs(remote);
        saveLocalPreferences(remote);
      },
      () => {
        // Offline or rules fallback — keep local preferences intact
      }
    );
    return unsub;
  }, [uid, portal]);

  const effectiveTheme = resolveEffectiveTheme(prefs.theme, systemPrefersDark);
  const effectiveReduceMotion = prefs.reduceMotion || systemReduceMotion;

  // Apply root HTML attributes immediately on every change
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.setAttribute('data-theme', effectiveTheme);
    root.classList.toggle('dark', effectiveTheme === 'dark');
    root.setAttribute('lang', prefs.language);
    root.setAttribute('data-text-size', prefs.textSize);
    root.setAttribute('data-contrast', prefs.highContrast ? 'high' : 'normal');
    root.setAttribute('data-reduce-motion', effectiveReduceMotion ? 'true' : 'false');

    // Sync theme-color meta tag for PWA toolbar / status bar
    let meta = document.head.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', effectiveTheme === 'dark' ? '#0F1F1C' : '#0E6B5C');
  }, [effectiveTheme, prefs.language, prefs.textSize, prefs.highContrast, effectiveReduceMotion]);

  // Activate lossless UI-chrome translator when in English mode
  useDomUiChromeTranslator(prefs.language);

  const persistRemote = useCallback(
    (next: UserPreferences) => {
      if (!uid) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const prefRef = doc(getPortalDb(portal), 'userPreferences', uid);
      void setDoc(
        prefRef,
        {
          theme: next.theme,
          language: next.language,
          textSize: next.textSize,
          highContrast: next.highContrast,
          reduceMotion: next.reduceMotion,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      ).catch(() => {
        // Non-fatal: localStorage already preserved
      });
    },
    [uid, portal]
  );

  const updatePreferences = useCallback(
    (patch: Partial<UserPreferences>) => {
      setPrefs((prev) => {
        const next = sanitizeUserPreferences({ ...prev, ...patch });
        saveLocalPreferences(next);
        persistRemote(next);
        return next;
      });
    },
    [persistRemote]
  );

  const value = useMemo<PreferencesContextValue>(
    () => ({
      prefs,
      effectiveTheme,
      effectiveReduceMotion,
      language: prefs.language,
      updatePreferences,
      setTheme: (theme) => updatePreferences({ theme }),
      setLanguage: (language) => updatePreferences({ language }),
      setTextSize: (textSize) => updatePreferences({ textSize }),
      setHighContrast: (highContrast) => updatePreferences({ highContrast }),
      setReduceMotion: (reduceMotion) => updatePreferences({ reduceMotion }),
      tr: (bn, en) => (prefs.language === 'en' ? en : bn),
      formatDateTime: (ms) => formatLocalizedDateTime(ms, prefs.language),
    }),
    [prefs, effectiveTheme, effectiveReduceMotion, updatePreferences]
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}
