import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  Check,
  CheckCheck,
  CreditCard,
  LifeBuoy,
  Megaphone,
  Send,
  ShieldAlert,
  Wallet,
} from 'lucide-react';
import type { MerchantNotificationItem } from '../../utils/merchantFeatureRules';
import type { MerchantTabId } from '../../utils/portalRules';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { usePreferences } from '../PreferencesContext';

interface CustomerNotificationsProps {
  notifications: MerchantNotificationItem[];
  onMarkRead: (item: MerchantNotificationItem) => Promise<void> | void;
  onMarkAllRead: () => Promise<void> | void;
  onNavigateTab: (tab: MerchantTabId) => void;
}

export function CustomerNotifications({
  notifications,
  onMarkRead,
  onMarkAllRead,
  onNavigateTab,
}: CustomerNotificationsProps) {
  const { language, tr } = usePreferences();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [busyAll, setBusyAll] = useState(false);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.isRead).length,
    [notifications]
  );

  const visibleItems = useMemo(
    () => (filter === 'unread' ? notifications.filter((n) => !n.isRead) : notifications),
    [notifications, filter]
  );

  const getCategoryIcon = (item: MerchantNotificationItem) => {
    switch (item.category) {
      case 'balance':
        return Wallet;
      case 'payment':
        return CreditCard;
      case 'campaign':
        return Send;
      case 'delivery':
        return AlertTriangle;
      case 'support':
        return LifeBuoy;
      case 'announcement':
        return Megaphone;
      default:
        return ShieldAlert;
    }
  };

  const getCategoryLabel = (item: MerchantNotificationItem) => {
    switch (item.category) {
      case 'balance':
        return tr('ব্যালেন্স', 'Balance');
      case 'payment':
        return tr('রিচার্জ ও পেমেন্ট', 'Recharge & Payment');
      case 'campaign':
        return tr('ক্যাম্পেইন', 'Campaign');
      case 'delivery':
        return tr('ডেলিভারি সতর্কতা', 'Delivery Alert');
      case 'support':
        return tr('সাপোর্ট', 'Support');
      case 'announcement':
        return tr('সিস্টেম ঘোষণা', 'Announcement');
      default:
        return tr('অ্যাকাউন্ট', 'Account');
    }
  };

  const getNodeToneClass = (item: MerchantNotificationItem) => {
    if (item.severity === 'critical') {
      return 'bg-[#FDF2F2] text-[#9B1C1C] border-[#F5C6C6]';
    }
    if (item.severity === 'warning') {
      return 'bg-[#FFF8EB] text-[#9A6204] border-[#F3D79B]';
    }
    if (item.severity === 'success') {
      return 'bg-[#EEF6F4] text-[#0E6B5C] border-[#C6E2DC]';
    }
    return 'bg-[#FAF6F0] text-[#3B4B46] border-[#E2DBD0]';
  };

  const handleMarkAll = async () => {
    if (unreadCount === 0 || busyAll) return;
    setBusyAll(true);
    try {
      await onMarkAllRead();
    } finally {
      setBusyAll(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl" data-testid="customer-notifications-page">
      {/* Header + Filter Controls */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
            {tr('নোটিফিকেশন সেন্টার', 'Notifications')}
          </h1>
          <p className="text-xs sm:text-sm text-[#5A6A65] tabular-nums">
            {unreadCount > 0
              ? tr(
                  `${formatNumber(unreadCount)}টি অপঠিত এবং মোট ${formatNumber(notifications.length)}টি ইভেন্ট`,
                  `${formatNumber(unreadCount)} unread · ${formatNumber(notifications.length)} total events`
                )
              : tr(
                  `সব নোটিফিকেশন পঠিত · মোট ${formatNumber(notifications.length)}টি ইভেন্ট`,
                  `All caught up · ${formatNumber(notifications.length)} total events`
                )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label={tr('নোটিফিকেশন ফিল্টার', 'Notification filter')}
            className="inline-flex rounded-xl bg-white border border-[#E5DED3] p-1 gap-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={filter === 'all'}
              onClick={() => setFilter('all')}
              className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
                filter === 'all'
                  ? 'brand-bg text-white'
                  : 'text-[#4E5E59] hover:text-[#122622]'
              }`}
            >
              {tr('সব', 'All')} ({formatNumber(notifications.length)})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filter === 'unread'}
              onClick={() => setFilter('unread')}
              className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
                filter === 'unread'
                  ? 'brand-bg text-white'
                  : 'text-[#4E5E59] hover:text-[#122622]'
              }`}
            >
              {tr('অপঠিত', 'Unread')} ({formatNumber(unreadCount)})
            </button>
          </div>

          <button
            type="button"
            disabled={unreadCount === 0 || busyAll}
            onClick={() => void handleMarkAll()}
            data-testid="notifications-mark-all-btn"
            className="min-h-[42px] px-3.5 py-2 rounded-xl border border-[#DFD8CC] bg-white text-xs sm:text-sm font-semibold text-[#122622] hover:bg-[#FAF6F0] disabled:opacity-45 disabled:cursor-not-allowed inline-flex items-center gap-1.5 cursor-pointer"
          >
            <CheckCheck className="w-4 h-4 brand-text" />
            {tr('সব পঠিত করুন', 'Mark all read')}
          </button>
        </div>
      </div>

      {/* Chronological Vertical Timeline Surface */}
      {visibleItems.length === 0 ? (
        <div className="card-surface p-10 border border-[#ECE5DA] text-center space-y-2.5">
          <div className="w-12 h-12 rounded-2xl bg-[#FAF6F0] border border-[#E8E2D9] text-[#5A6A65] mx-auto flex items-center justify-center">
            <Bell className="w-5 h-5" />
          </div>
          <p className="text-base font-semibold text-[#122622]">
            {filter === 'unread'
              ? tr('কোনো অপঠিত নোটিফিকেশন নেই', 'No unread notifications')
              : tr('এখনও কোনো নোটিফিকেশন নেই', 'No notifications yet')}
          </p>
          <p className="text-sm text-[#5A6A65] max-w-md mx-auto">
            {filter === 'unread'
              ? tr(
                  'আপনার সব সাম্প্রতিক সতর্কতা ও আপডেট পড়া হয়ে গেছে।',
                  'You have read all recent account alerts and updates.'
                )
              : tr(
                  'ব্যালেন্স সতর্কতা, রিচার্জ নিশ্চিতকরণ, ক্যাম্পেইন ফলাফল এবং সাপোর্ট উত্তর এখানে সময়ক্রম অনুযায়ী দেখাবে।',
                  'Balance alerts, recharge confirmations, campaign results, and support replies will appear here chronologically.'
                )}
          </p>
        </div>
      ) : (
        <div className="card-surface border border-[#ECE5DA] p-5 sm:p-6">
          <ol className="relative space-y-0">
            {visibleItems.map((item, idx) => {
              const Icon = getCategoryIcon(item);
              const isLast = idx === visibleItems.length - 1;
              return (
                <li
                  key={item.id}
                  data-testid="notification-timeline-item"
                  data-read={item.isRead ? 'true' : 'false'}
                  className="relative pl-12 pb-6 last:pb-0"
                >
                  {/* Vertical Timeline Rail */}
                  {!isLast && (
                    <span
                      aria-hidden="true"
                      className="absolute left-[17px] top-9 bottom-0 w-px bg-[#E8E2D9]"
                    />
                  )}

                  {/* Category Node */}
                  <span
                    className={`absolute left-0 top-0.5 w-9 h-9 rounded-full border flex items-center justify-center ${getNodeToneClass(item)}`}
                  >
                    <Icon className="w-4 h-4" />
                  </span>

                  {/* Event Body */}
                  <div
                    className={`rounded-2xl border p-4 transition-colors ${
                      item.isRead
                        ? 'bg-white border-[#F0EAE1]'
                        : 'bg-[#FAF6F0]/75 border-[#DCE8E4]'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-xs text-[#5A6A65] tabular-nums">
                          {!item.isRead && (
                            <span
                              className="w-2 h-2 rounded-full bg-[#0E6B5C] shrink-0"
                              aria-label={tr('অপঠিত', 'Unread')}
                            />
                          )}
                          <span className="font-semibold text-[#3B4B46]">
                            {getCategoryLabel(item)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {item.timestampMs > 0
                              ? formatDateTime(new Date(item.timestampMs))
                              : tr('সাম্প্রতিক', 'Recent')}
                          </span>
                        </div>

                        <h3 className="text-sm sm:text-base font-bold text-[#122622]">
                          {language === 'en' ? item.titleEn : item.titleBn}
                        </h3>

                        {(item.bodyBn || item.bodyEn) && (
                          <p className="text-xs sm:text-sm text-[#4E5E59] leading-relaxed">
                            {language === 'en' ? item.bodyEn : item.bodyBn}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 pt-2.5 border-t border-[#F0EAE1] flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (!item.isRead) void onMarkRead(item);
                          onNavigateTab(item.targetTab);
                        }}
                        className="text-xs font-bold brand-text hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        {language === 'en' ? item.actionLabelEn : item.actionLabelBn}
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>

                      {!item.isRead ? (
                        <button
                          type="button"
                          onClick={() => void onMarkRead(item)}
                          className="text-xs font-semibold text-[#4E5E59] hover:text-[#122622] inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          {tr('পঠিত করুন', 'Mark read')}
                        </button>
                      ) : (
                        <span className="text-[11px] text-[#7A8A85]">
                          {tr('পঠিত', 'Read')}
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </div>
  );
}
