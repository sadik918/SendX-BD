import React from 'react';
import { FlaskConical, ShieldAlert } from 'lucide-react';
import {
  FIREBASE_ENV_SELECTION,
  IS_TEST_ENVIRONMENT,
} from '../config/firebaseConfig';

/**
 * High-contrast amber TEST environment bar rendered on every page in TEST mode.
 * Returns null unconditionally in PRODUCTION — zero DOM nodes, zero visual impact.
 */
export function TestEnvironmentBar() {
  if (!IS_TEST_ENVIRONMENT) {
    return null;
  }

  const { isTestProjectConfigured, isIsolated, config } = FIREBASE_ENV_SELECTION;

  return (
    <div
      role="status"
      aria-label="Test Environment Notice"
      data-testid="test-environment-bar"
      className="w-full bg-[#F59E0B] text-[#1A1405] border-b border-[#D97706] px-3 py-1.5 text-xs font-semibold"
    >
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-center">
        <span className="inline-flex items-center gap-1.5 font-bold tracking-wide uppercase">
          <FlaskConical className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>TEST মোড</span>
        </span>
        <span aria-hidden="true" className="opacity-50">
          ·
        </span>
        <span>পরীক্ষামূলক পরিবেশ — প্রোডাকশন ডেটা থেকে আলাদা</span>
        {isTestProjectConfigured && isIsolated ? (
          <>
            <span aria-hidden="true" className="opacity-50 hidden sm:inline">
              ·
            </span>
            <span className="font-mono text-[11px] bg-[#1A1405]/10 px-1.5 py-0.5 rounded">
              {config.projectId}
            </span>
          </>
        ) : (
          <>
            <span aria-hidden="true" className="opacity-50">
              ·
            </span>
            <span className="inline-flex items-center gap-1 bg-[#7C2D12] text-[#FEF3C7] px-2 py-0.5 rounded text-[11px] font-semibold">
              <ShieldAlert className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>টেস্ট Firebase কনফিগ (sendx-bd-test) এখনো যুক্ত হয়নি</span>
            </span>
          </>
        )}
      </div>
    </div>
  );
}
