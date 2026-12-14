import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { WifiOff, Clock } from 'lucide-react';
import {
  formatLastKnownBadgeText,
  formatOfflineBannerText,
  getOfflineBlockedMessage,
} from '../utils/prompt10Rules';
import { usePreferences } from './PreferencesContext';

const LAST_SYNC_PREFIX = 'sendx_last_sync_';
const SNAPSHOT_PREFIX = 'sendx_offline_snap_';
const DRAFT_PREFIX = 'sendx_offline_draft_';

export interface OfflineContextValue {
  isOnline: boolean;
  lastSyncAtMs: number | null;
  reconnectTick: number;
  markSynced: (scopeKey?: string) => void;
  getBlockedMessage: () => string;
  clearPortalOfflineData: (portal: 'merchant' | 'admin' | 'all', uid?: string | null) => void;
}

const OfflineContext = createContext<OfflineContextValue>({
  isOnline: true,
  lastSyncAtMs: null,
  reconnectTick: 0,
  markSynced: () => {},
  getBlockedMessage: () => getOfflineBlockedMessage('bn'),
  clearPortalOfflineData: () => {},
});

export function useOffline(): OfflineContextValue {
  return useContext(OfflineContext);
}

export function clearPortalOfflineStorageAndSw(
  portal: 'merchant' | 'admin' | 'all',
  uid?: string | null
): void {
  if (typeof window !== 'undefined') {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (!key) continue;
        const isOfflineKey =
          key.startsWith(LAST_SYNC_PREFIX) ||
          key.startsWith(SNAPSHOT_PREFIX) ||
          key.startsWith(DRAFT_PREFIX);
        if (!isOfflineKey) continue;
        if (portal === 'all') {
          toRemove.push(key);
        } else if (uid) {
          if (key.includes(uid)) {
            toRemove.push(key);
          }
        } else if (key.includes(portal)) {
          toRemove.push(key);
        }
      }
      for (const k of toRemove) {
        localStorage.removeItem(k);
      }
    } catch {
      // ignore storage errors
    }
  }

  // Notify service worker to purge any cached runtime shell data for this portal
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    try {
      navigator.serviceWorker.controller?.postMessage({
        type: 'CLEAR_PORTAL_CACHE',
        portal,
      });
    } catch {
      // ignore SW postMessage errors
    }
  }
}

export function saveOfflineSnapshot<T>(scopeKey: string, data: T): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      `${SNAPSHOT_PREFIX}${scopeKey}`,
      JSON.stringify({ savedAtMs: Date.now(), data })
    );
  } catch {
    // ignore quota errors
  }
}

export function loadOfflineSnapshot<T>(scopeKey: string): { savedAtMs: number; data: T } | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${SNAPSHOT_PREFIX}${scopeKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAtMs?: number; data?: T };
    if (typeof parsed.savedAtMs === 'number' && parsed.data !== undefined) {
      return { savedAtMs: parsed.savedAtMs, data: parsed.data };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Preserves form draft text locally on the device scoped by uid.
 * Restores automatically on return and marks the draft as unsent;
 * never sends automatically on reconnect. Cleared on explicit send or sign-out.
 */
export function useOfflineDraft<T extends Record<string, string>>(
  draftName: string,
  uid: string | null | undefined,
  initial: T
) {
  const storageKey = uid ? `${DRAFT_PREFIX}${draftName}_${uid}` : null;
  const [restoredFromDraft, setRestoredFromDraft] = useState(false);

  const loadDraft = useCallback((): T | null => {
    if (!storageKey || typeof window === 'undefined') return null;
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<T>;
      const hasAnyValue = Object.values(parsed).some(
        (v) => typeof v === 'string' && v.trim().length > 0
      );
      if (!hasAnyValue) return null;
      return { ...initial, ...parsed };
    } catch {
      return null;
    }
  }, [storageKey]);

  const saveDraft = useCallback(
    (values: T) => {
      if (!storageKey || typeof window === 'undefined') return;
      const hasAnyValue = Object.values(values).some(
        (v) => typeof v === 'string' && v.trim().length > 0
      );
      try {
        if (!hasAnyValue) {
          localStorage.removeItem(storageKey);
          setRestoredFromDraft(false);
        } else {
          localStorage.setItem(storageKey, JSON.stringify(values));
        }
      } catch {
        // ignore storage errors
      }
    },
    [storageKey]
  );

  const clearDraft = useCallback(() => {
    if (!storageKey || typeof window === 'undefined') return;
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // ignore
    }
    setRestoredFromDraft(false);
  }, [storageKey]);

  return {
    loadDraft,
    saveDraft,
    clearDraft,
    restoredFromDraft,
    setRestoredFromDraft,
  };
}

interface OfflineProviderProps {
  scopeKey: string;
  children: React.ReactNode;
}

export function OfflineProvider({ scopeKey, children }: OfflineProviderProps) {
  const { language } = usePreferences();
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [reconnectTick, setReconnectTick] = useState(0);
  const [lastSyncAtMs, setLastSyncAtMs] = useState<number | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const stored = localStorage.getItem(`${LAST_SYNC_PREFIX}${scopeKey}`);
      const num = stored ? Number(stored) : NaN;
      return Number.isFinite(num) && num > 0 ? num : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const stored = localStorage.getItem(`${LAST_SYNC_PREFIX}${scopeKey}`);
      const num = stored ? Number(stored) : NaN;
      if (Number.isFinite(num) && num > 0) {
        setLastSyncAtMs(num);
      }
    } catch {
      // ignore
    }
  }, [scopeKey]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOnline = () => {
      setIsOnline(true);
      setReconnectTick((c) => c + 1);
    };
    const onOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const markSynced = useCallback(
    (overrideScope?: string) => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const now = Date.now();
      setLastSyncAtMs(now);
      try {
        localStorage.setItem(`${LAST_SYNC_PREFIX}${overrideScope || scopeKey}`, String(now));
      } catch {
        // ignore
      }
    },
    [scopeKey]
  );

  const getBlockedMessage = useCallback(() => getOfflineBlockedMessage(language), [language]);

  const clearPortalOfflineData = useCallback(
    (portal: 'merchant' | 'admin' | 'all', uid?: string | null) => {
      clearPortalOfflineStorageAndSw(portal, uid);
      setLastSyncAtMs(null);
    },
    []
  );

  const value = useMemo<OfflineContextValue>(
    () => ({
      isOnline,
      lastSyncAtMs,
      reconnectTick,
      markSynced,
      getBlockedMessage,
      clearPortalOfflineData,
    }),
    [isOnline, lastSyncAtMs, reconnectTick, markSynced, getBlockedMessage, clearPortalOfflineData]
  );

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function OfflineBanner({ className = '' }: { className?: string }) {
  const { isOnline, lastSyncAtMs } = useOffline();
  const { language, tr } = usePreferences();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="offline-honesty-banner"
      className={`rounded-2xl border-2 border-[#E9A426] bg-[#FFF8EB] dark:bg-[#2A2416] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-sm text-[#7A4F00] dark:text-[#F6D58E] ${className}`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <WifiOff className="w-4 h-4 text-[#E9A426] shrink-0" aria-hidden="true" />
        <span className="font-bold">{formatOfflineBannerText(lastSyncAtMs, language)}</span>
      </div>
      <span className="text-xs font-medium opacity-90">
        {tr(
          'সর্বশেষ সংরক্ষিত তথ্য দেখা যাচ্ছে — পাঠানো ও পেমেন্ট বন্ধ আছে',
          'Viewing last-known data — sending & payments are paused'
        )}
      </span>
    </div>
  );
}

export function LastKnownBadge() {
  const { isOnline, lastSyncAtMs } = useOffline();
  const { language } = usePreferences();

  if (isOnline) return null;

  return (
    <span
      data-testid="last-known-badge"
      className="inline-flex items-center gap-1 rounded-lg bg-[#FFF8EB] dark:bg-[#2A2416] border border-[#E9A426]/60 px-2 py-0.5 text-[11px] font-bold text-[#8A5A00] dark:text-[#F6D58E] tabular-nums"
    >
      <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
      {formatLastKnownBadgeText(lastSyncAtMs, language)}
    </span>
  );
}
