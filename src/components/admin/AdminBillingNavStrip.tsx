import React from 'react';
import {
  Banknote,
  Coins,
  CreditCard,
  LayoutDashboard,
  Package,
  ReceiptText,
} from 'lucide-react';
import type { AdminActorSession } from '../../types/models';
import type { AdminTabId } from '../../utils/portalRules';
import { canActorAccessTab } from '../../utils/prompt09Rules';

interface AdminBillingNavStripProps {
  activeTab: AdminTabId;
  actorSession?: AdminActorSession | null;
  onNavigateTab?: (tab: AdminTabId) => void;
}

const BILLING_NAV_ITEMS: ReadonlyArray<{
  id: AdminTabId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dashboard', label: 'ড্যাশবোর্ড', icon: LayoutDashboard },
  { id: 'plan_payments', label: 'প্ল্যান পেমেন্ট', icon: Banknote },
  { id: 'recharge_payments', label: 'রিচার্জ পেমেন্ট', icon: Coins },
  { id: 'unclaimed_payments', label: 'অদাবিকৃত পেমেন্ট', icon: ReceiptText },
  { id: 'plans', label: 'প্ল্যানসমূহ', icon: CreditCard },
  { id: 'recharge_packages', label: 'রিচার্জ প্যাকেজ', icon: Package },
];

export function AdminBillingNavStrip({
  activeTab,
  actorSession,
  onNavigateTab,
}: AdminBillingNavStripProps) {
  if (!onNavigateTab) return null;

  const visibleItems = BILLING_NAV_ITEMS.filter((item) =>
    actorSession ? canActorAccessTab(actorSession, item.id) : true
  );

  if (visibleItems.length <= 1) return null;

  return (
    <nav
      aria-label="পেমেন্ট ও প্যাকেজ নেভিগেশন"
      data-testid="admin-billing-nav-strip"
      className="flex items-center gap-2 overflow-x-auto pb-1 -mx-1 px-1"
    >
      {visibleItems.map((item) => {
        const Icon = item.icon;
        const isActive = activeTab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            aria-current={isActive ? 'page' : undefined}
            data-testid={`billing-nav-${item.id}`}
            onClick={() => {
              if (!isActive) onNavigateTab(item.id);
            }}
            className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer border ${
              isActive
                ? 'bg-[#0E6B5C] text-white border-[#0E6B5C]'
                : 'bg-white dark:bg-[#132C28] text-[#1A2E2A] dark:text-[#E5EFEA] border-[#DFD7C8] dark:border-[#24544B] hover:border-[#0E6B5C] hover:text-[#0E6B5C] dark:hover:text-[#5EEAD4]'
            }`}
          >
            <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
