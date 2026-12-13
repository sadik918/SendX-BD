import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  FlaskConical,
  Globe,
  History,
  Home,
  Info,
  KeyRound,
  LayoutDashboard,
  LifeBuoy,
  ListChecks,
  LogOut,
  MoreHorizontal,
  Play,
  ReceiptText,
  Rocket,
  Send,
  Settings,
  ShieldAlert,
  Users,
  Webhook,
  X,
} from 'lucide-react';
import {
  fetchCustomerAbuseStatusApi,
  logoutAccount,
  logoutAllDevicesApi,
  markCustomerNotificationReadApi,
  sendPortalPasswordResetEmail,
  subscribeAnnouncements,
  subscribeContactGroups,
  subscribeContacts,
  subscribeCustomerApiKey,
  subscribeCustomerLedger,
  subscribeCustomerMessages,
  subscribeCustomerNotifications,
  subscribeCustomerPurchaseRequests,
  subscribeCustomerPurchases,
  subscribeCustomerSupportTickets,
  subscribeCustomerWebhookConfig,
  subscribeCustomerWebhookLogs,
  subscribeCustomerWebsites,
  subscribePaymentPublicSettings,
  subscribeTemplates,
  subscribeUserCampaigns,
  updateCustomerProfileName,
  type CustomerAbuseStatusPayload,
} from '../../services/firestoreService';
import {
  subscribeCustomerSandboxUsage,
  subscribePlaygroundHistory,
  subscribeSandboxKey,
  subscribeSandboxMessages,
  type CustomerSandboxUsageState,
} from '../../services/prompt12Service';
import { fetchPublicTenantContextApi } from '../../services/prompt13Service';
import type {
  AnnouncementRecord,
  ApiKeyRecord,
  CampaignRecord,
  ContactGroupRecord,
  ContactRecord,
  CustomerNotificationRecord,
  CustomerWebhookConfig,
  CustomerWebhookLog,
  LedgerEntry,
  MaintenanceSettings,
  PaymentPublicSettings,
  PlanRecord,
  PlaygroundHistoryRecord,
  PurchaseRecord,
  PurchaseRequest,
  SandboxKeyRecord,
  SandboxMessageRecord,
  SmsMessageRecord,
  SmsTemplateRecord,
  SupportTicketRecord,
  UserProfile,
  WebsiteRecord,
} from '../../types/models';
import {
  DEFAULT_MIN_TOPUP_SMS,
  DEFAULT_TOPUP_RATE_BDT,
} from '../../utils/paymentClientUtils';
import type { MerchantTabId } from '../../utils/portalRules';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
import { getStatusLabelBn, getTodayDateKey } from '../../utils/gatewayRules';
import { exportLedgerToCsv, exportMessagesToCsv } from '../../utils/prompt05Rules';
import { computeDeliveryIntelligence, type DeliveryRange } from '../../utils/prompt08Rules';
import { evaluateMerchantGoingLiveChecklist } from '../../utils/prompt12Rules';
import { isAnnouncementCurrentlyVisible } from '../../utils/adminTabHelpers';
import { AccountSecurityPanel } from '../AccountSecurityPanel';
import { useBrand } from '../BrandContext';
import { BrandWordmark } from '../BrandWordmark';
import { LastKnownBadge, OfflineBanner, useOffline } from '../OfflineContext';
import { AppearanceAccessibilityPanel, QuickThemeLangControls } from '../PreferenceControls';
import { usePreferences } from '../PreferencesContext';
import { PWAInstallBanner } from '../PWAInstallBanner';
import { CustomerApiKey } from './CustomerApiKey';
import { CustomerCampaigns } from './CustomerCampaigns';
import { CustomerContacts } from './CustomerContacts';
import { CustomerPlans } from './CustomerPlans';
import { CustomerPlayground } from './CustomerPlayground';
import { CustomerSandboxLog } from './CustomerSandboxLog';
import { CustomerSendSms } from './CustomerSendSms';
import { CustomerSupport } from './CustomerSupport';
import { CustomerTemplates } from './CustomerTemplates';
import { CustomerWebhookLogs } from './CustomerWebhookLogs';
import { CustomerWebsites } from './CustomerWebsites';

function downloadCsvFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

interface CustomerPanelProps {
  user: UserProfile;
  plans: PlanRecord[];
  plansLoading: boolean;
  maintenance?: MaintenanceSettings | null;
  loginSecurityNotice?: string | null;
  onDismissLoginSecurityNotice?: () => void;
  initialTab?: MerchantTabId;
  initialApiSubTab?: 'key' | 'webhook' | 'docs' | null;
  onNavigateTab?: (tab: MerchantTabId) => void;
  onBackHome: () => void;
  onAfterSignOut: () => void;
}

export function CustomerPanel({
  user,
  plans,
  plansLoading,
  maintenance = null,
  loginSecurityNotice = null,
  onDismissLoginSecurityNotice,
  initialTab = 'dashboard',
  initialApiSubTab = null,
  onNavigateTab,
  onBackHome,
  onAfterSignOut,
}: CustomerPanelProps) {
  const { branding, edition, tenantId } = useBrand();
  const { language, tr } = usePreferences();
  const { isOnline, reconnectTick, markSynced, getBlockedMessage, clearPortalOfflineData } =
    useOffline();
  const isSingleUser = edition.mode === 'single_user';

  const sanitizeTab = (candidate: MerchantTabId): MerchantTabId => {
    if (isSingleUser && (candidate === 'plans' || candidate === 'ledger' || candidate === 'support')) {
      return 'dashboard';
    }
    return candidate;
  };

  const [activeTab, setActiveTab] = useState<MerchantTabId>(() => {
    const params = new URLSearchParams(window.location.search);
    if (!isSingleUser && params.get('payment') === 'return' && params.get('ref')) {
      return 'plans';
    }
    return sanitizeTab(initialTab);
  });

  const [returnRef, setReturnRef] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('payment') === 'return' ? params.get('ref') : null;
  });
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);

  const [apiKey, setApiKey] = useState<ApiKeyRecord | null>(null);
  const [apiKeyLoading, setApiKeyLoading] = useState(true);
  const [sandboxKey, setSandboxKey] = useState<SandboxKeyRecord | null>(null);
  const [sandboxKeyLoading, setSandboxKeyLoading] = useState(true);
  const [sandboxMessages, setSandboxMessages] = useState<SandboxMessageRecord[]>([]);
  const [playgroundHistory, setPlaygroundHistory] = useState<PlaygroundHistoryRecord[]>([]);
  const [sandboxUsage, setSandboxUsage] = useState<CustomerSandboxUsageState | null>(null);
  const [apiSubTabOverride, setApiSubTabOverride] = useState<'key' | 'webhook' | 'docs' | null>(
    initialApiSubTab
  );
  const [docsAnchor, setDocsAnchor] = useState<string | null>(null);
  const [checklistHidden, setChecklistHidden] = useState<boolean>(() => {
    try {
      return localStorage.getItem(`sendx_going_live_hidden_${user.uid}`) === '1';
    } catch {
      return false;
    }
  });

  const [websites, setWebsites] = useState<WebsiteRecord[]>([]);
  const [messages, setMessages] = useState<SmsMessageRecord[]>([]);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [purchases, setPurchases] = useState<PurchaseRecord[]>([]);
  const [purchaseRequests, setPurchaseRequests] = useState<PurchaseRequest[]>([]);
  const [webhookConfig, setWebhookConfig] = useState<CustomerWebhookConfig | null>(null);
  const [webhookLogs, setWebhookLogs] = useState<CustomerWebhookLog[]>([]);
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [contactGroups, setContactGroups] = useState<ContactGroupRecord[]>([]);
  const [templates, setTemplates] = useState<SmsTemplateRecord[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignRecord[]>([]);
  const [pendingTemplateForCampaign, setPendingTemplateForCampaign] =
    useState<SmsTemplateRecord | null>(null);
  const [abuseStatus, setAbuseStatus] = useState<CustomerAbuseStatusPayload | null>(null);
  const [notifications, setNotifications] = useState<CustomerNotificationRecord[]>([]);
  const [supportTickets, setSupportTickets] = useState<SupportTicketRecord[]>([]);
  const [announcements, setAnnouncements] = useState<AnnouncementRecord[]>([]);
  const [dismissedAnnouncementIds, setDismissedAnnouncementIds] = useState<string[]>(() => {
    try {
      const raw = sessionStorage.getItem('sendx_dismissed_announcements');
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [ownIntelRange, setOwnIntelRange] = useState<DeliveryRange>('7d');

  const [paymentSettings, setPaymentSettings] = useState<PaymentPublicSettings>({
    topUpRateBdt: DEFAULT_TOPUP_RATE_BDT,
    minTopUpSms: DEFAULT_MIN_TOPUP_SMS,
    payverifyConfigured: false,
  });

  // Settings tab state
  const [profileName, setProfileName] = useState(user.name);
  const [nameSaving, setNameSaving] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [resetSending, setResetSending] = useState(false);
  const [loggingOutAll, setLoggingOutAll] = useState(false);

  useEffect(() => {
    setProfileName(user.name);
  }, [user.name]);

  useEffect(() => {
    const safe = sanitizeTab(initialTab);
    setActiveTab(safe);
  }, [initialTab, isSingleUser]);

  useEffect(() => {
    if (initialApiSubTab) {
      setApiSubTabOverride(initialApiSubTab);
    }
  }, [initialApiSubTab]);

  useEffect(() => {
    sessionStorage.setItem('sendx_customer_tab', activeTab);
  }, [activeTab]);

  useEffect(() => {
    setApiKeyLoading(true);
    setSandboxKeyLoading(true);
    const unsubKey = subscribeCustomerApiKey(user.uid, (rec) => {
      setApiKey(rec);
      setApiKeyLoading(false);
    });
    const unsubSandboxKey = subscribeSandboxKey(user.uid, (rec) => {
      setSandboxKey(rec);
      setSandboxKeyLoading(false);
    });
    const unsubSandboxMsgs = subscribeSandboxMessages(user.uid, (items) => {
      setSandboxMessages(items);
      markSynced();
    });
    const unsubPlaygroundHist = subscribePlaygroundHistory(user.uid, setPlaygroundHistory);
    const unsubSandboxUsage = subscribeCustomerSandboxUsage(user.uid, setSandboxUsage);
    const unsubWeb = subscribeCustomerWebsites(user.uid, (items) => {
      setWebsites(items);
      markSynced();
    });
    const unsubMsg = subscribeCustomerMessages(user.uid, (items) => {
      setMessages(items);
      markSynced();
    });
    const unsubLedger = subscribeCustomerLedger(user.uid, (items) => {
      setLedger(items);
      markSynced();
    });
    const unsubPurchases = subscribeCustomerPurchases(user.uid, (items) => {
      setPurchases(items);
      markSynced();
    });
    const unsubReqs = subscribeCustomerPurchaseRequests(user.uid, setPurchaseRequests);
    const unsubWhCfg = subscribeCustomerWebhookConfig(user.uid, setWebhookConfig);
    const unsubWhLogs = subscribeCustomerWebhookLogs(user.uid, setWebhookLogs);
    let payCancelled = false;
    let unsubPaySettings: () => void = () => {};
    if (tenantId) {
      void fetchPublicTenantContextApi({ tenantId })
        .then((ctx) => {
          if (!payCancelled && ctx.paymentPublic) {
            setPaymentSettings(ctx.paymentPublic);
          }
        })
        .catch(() => {});
      unsubPaySettings = () => {
        payCancelled = true;
      };
    } else {
      unsubPaySettings = subscribePaymentPublicSettings(setPaymentSettings, null);
    }
    const unsubContacts = subscribeContacts(user.uid, setContacts);
    const unsubGroups = subscribeContactGroups(user.uid, setContactGroups);
    const unsubTemplates = subscribeTemplates(user.uid, setTemplates);
    const unsubCampaigns = subscribeUserCampaigns(user.uid, setCampaigns);
    const unsubNotifs = isSingleUser
      ? () => {}
      : subscribeCustomerNotifications(user.uid, setNotifications);
    const unsubTickets = isSingleUser
      ? () => {}
      : subscribeCustomerSupportTickets(user.uid, setSupportTickets);
    const unsubAnnouncements = subscribeAnnouncements(setAnnouncements, tenantId ?? null);

    if (!isSingleUser) {
      void fetchCustomerAbuseStatusApi()
        .then((res) => {
          setAbuseStatus(res);
          markSynced();
        })
        .catch(() => {});
    }

    return () => {
      unsubKey();
      unsubSandboxKey();
      unsubSandboxMsgs();
      unsubPlaygroundHist();
      unsubSandboxUsage();
      unsubWeb();
      unsubMsg();
      unsubLedger();
      unsubPurchases();
      unsubReqs();
      unsubWhCfg();
      unsubWhLogs();
      unsubPaySettings();
      unsubContacts();
      unsubGroups();
      unsubTemplates();
      unsubCampaigns();
      unsubNotifs();
      unsubTickets();
      unsubAnnouncements();
    };
  }, [user.uid, isSingleUser, tenantId, markSynced]);

  useEffect(() => {
    if (reconnectTick === 0 || isSingleUser) return;
    void fetchCustomerAbuseStatusApi()
      .then((res) => {
        setAbuseStatus(res);
        markSynced();
      })
      .catch(() => {});
  }, [reconnectTick, isSingleUser, markSynced]);

  const pendingCount = messages.filter((m) => m.status === 'pending' || m.status === 'claimed').length;
  const sentCount = messages.filter((m) => m.status === 'sent' || m.status === 'delivered').length;
  const unreadTicketCount = supportTickets.filter((t) => t.unreadByCustomer).length;
  const unreadNotifs = notifications.filter((n) => !n.isRead);

  const visibleAnnouncements = useMemo(() => {
    const now = Date.now();
    return announcements.filter(
      (a) => isAnnouncementCurrentlyVisible(a, now) && !dismissedAnnouncementIds.includes(a.id)
    );
  }, [announcements, dismissedAnnouncementIds]);

  const handleDismissAnnouncement = (id: string) => {
    setDismissedAnnouncementIds((prev) => {
      const next = prev.includes(id) ? prev : [...prev, id];
      try {
        sessionStorage.setItem('sendx_dismissed_announcements', JSON.stringify(next));
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  };

  const ownDeliveryIntel = useMemo(
    () =>
      computeDeliveryIntelligence({
        messages: messages.map((m) => ({
          id: m.id,
          userId: m.userId,
          userName: m.userName,
          campaignId: m.campaignId ?? null,
          campaignName: m.campaignName ?? null,
          recipient: m.recipient,
          smsType: m.smsType ?? null,
          priority: m.priority ?? null,
          status: m.status,
          parts: m.parts,
          claimedByDeviceId: m.claimedByDeviceId ?? null,
          claimedByDeviceName: m.claimedByDeviceName ?? null,
          simSlot: m.simSlot ?? null,
          simNumber: m.simNumber ?? null,
          failureReason: m.failureReason ?? null,
          failureCategory: m.failureCategory ?? null,
          createdAtMs: m.createdAt ? m.createdAt.toMillis() : null,
          claimedAtMs: m.claimedAt ? m.claimedAt.toMillis() : null,
          sentAtMs: m.sentAt ? m.sentAt.toMillis() : null,
          deliveredAtMs: m.deliveredAt ? m.deliveredAt.toMillis() : null,
        })),
        devices: [],
        range: ownIntelRange,
        singleUserMode: true,
        targetUserId: user.uid,
      }),
    [messages, ownIntelRange, user.uid]
  );

  const goingLiveChecklist = useMemo(
    () =>
      evaluateMerchantGoingLiveChecklist({
        sandboxMessageCount: sandboxMessages.length,
        hasSuccessfulWebhook: webhookLogs.some((l) => l.ok),
        liveSmsBalance: user.smsBalance,
        totalCreditsGiven: user.totalCreditsGiven,
        totalLiveMessages: messages.length,
        isSingleUserMode: isSingleUser,
      }),
    [sandboxMessages.length, webhookLogs, user.smsBalance, user.totalCreditsGiven, messages.length, isSingleUser]
  );

  const toggleChecklistVisibility = (hide: boolean) => {
    setChecklistHidden(hide);
    try {
      if (hide) localStorage.setItem(`sendx_going_live_hidden_${user.uid}`, '1');
      else localStorage.removeItem(`sendx_going_live_hidden_${user.uid}`);
    } catch {
      // ignore storage errors
    }
  };

  const navItems = useMemo(() => {
    const all: {
      id: MerchantTabId;
      label: string;
      icon: React.ComponentType<{ className?: string }>;
      providerOnly?: boolean;
      badgeCount?: number;
    }[] = [
      { id: 'dashboard', label: 'ড্যাশবোর্ড', icon: LayoutDashboard },
      { id: 'send', label: 'SMS পাঠান', icon: Send },
      { id: 'campaigns', label: 'ক্যাম্পেইন', icon: Rocket },
      { id: 'contacts', label: 'কনট্যাক্ট', icon: Users },
      { id: 'templates', label: 'টেমপ্লেট', icon: FileText },
      { id: 'plans', label: 'প্ল্যান ও রিচার্জ', icon: CreditCard, providerOnly: true },
      { id: 'apikey', label: 'API Key', icon: KeyRound },
      { id: 'playground', label: tr('API টেস্ট করুন', 'API Playground'), icon: Play },
      { id: 'sandbox', label: tr('স্যান্ডবক্স লগ', 'Sandbox Logs'), icon: FlaskConical },
      { id: 'webhooks', label: tr('Webhook লগ', 'Webhook Logs'), icon: Webhook },
      { id: 'websites', label: 'ওয়েবসাইট', icon: Globe },
      { id: 'history', label: 'ইতিহাস', icon: History },
      { id: 'ledger', label: 'লেনদেন', icon: ReceiptText, providerOnly: true },
      {
        id: 'support',
        label: 'সাপোর্ট',
        icon: LifeBuoy,
        providerOnly: true,
        badgeCount: unreadTicketCount,
      },
      { id: 'settings', label: 'সেটিংস', icon: Settings },
    ];
    return isSingleUser ? all.filter((i) => !i.providerOnly) : all;
  }, [isSingleUser, unreadTicketCount, tr]);

  const mobilePrimaryTabs = useMemo(() => {
    if (isSingleUser) {
      return [
        { id: 'dashboard' as const, label: 'ড্যাশবোর্ড', icon: LayoutDashboard },
        { id: 'send' as const, label: 'পাঠান', icon: Send },
        { id: 'campaigns' as const, label: 'ক্যাম্পেইন', icon: Rocket },
        { id: 'apikey' as const, label: 'API Key', icon: KeyRound },
      ];
    }
    return [
      { id: 'dashboard' as const, label: 'ড্যাশবোর্ড', icon: LayoutDashboard },
      { id: 'send' as const, label: 'পাঠান', icon: Send },
      { id: 'campaigns' as const, label: 'ক্যাম্পেইন', icon: Rocket },
      { id: 'plans' as const, label: 'প্ল্যান', icon: CreditCard },
    ];
  }, [isSingleUser]);

  const mobileMoreTabs = navItems.filter(
    (item) => !mobilePrimaryTabs.some((p) => p.id === item.id)
  );

  const handleSelectTab = (tab: MerchantTabId) => {
    const safe = sanitizeTab(tab);
    if (safe !== 'apikey') {
      setDocsAnchor(null);
    }
    setActiveTab(safe);
    setMoreSheetOpen(false);
    onNavigateTab?.(safe);
  };

  const openApiKeySection = (subTab: 'key' | 'webhook' | 'docs', anchor?: string | null) => {
    setApiSubTabOverride(subTab);
    setDocsAnchor(anchor ?? null);
    setActiveTab('apikey');
    setMoreSheetOpen(false);
    onNavigateTab?.('apikey');
  };

  const handleSignOut = async () => {
    clearPortalOfflineData('merchant', user.uid);
    await logoutAccount();
    onAfterSignOut();
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsMsg(null);
    if (!isOnline) {
      setSettingsMsg({ ok: false, text: getBlockedMessage() });
      return;
    }
    setNameSaving(true);
    try {
      await updateCustomerProfileName(user.uid, profileName);
      setSettingsMsg({ ok: true, text: 'প্রোফাইলের নাম আপডেট হয়েছে।' });
    } catch (err) {
      setSettingsMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'নাম সংরক্ষণ করা যায়নি।',
      });
    } finally {
      setNameSaving(false);
    }
  };

  const handleSendPasswordReset = async () => {
    setSettingsMsg(null);
    if (!isOnline) {
      setSettingsMsg({ ok: false, text: getBlockedMessage() });
      return;
    }
    setResetSending(true);
    try {
      await sendPortalPasswordResetEmail(user.email, 'merchant');
      setSettingsMsg({
        ok: true,
        text: 'পাসওয়ার্ড রিসেট লিংক আপনার ইমেইলে পাঠানো হয়েছে। রিসেটের পর /login পেজে ফিরে আসুন।',
      });
    } catch (err) {
      setSettingsMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'পাসওয়ার্ড রিসেট ইমেইল পাঠানো যায়নি।',
      });
    } finally {
      setResetSending(false);
    }
  };

  const handleLogoutAllDevices = async () => {
    setSettingsMsg(null);
    if (!isOnline) {
      setSettingsMsg({ ok: false, text: getBlockedMessage() });
      return;
    }
    setLoggingOutAll(true);
    try {
      clearPortalOfflineData('merchant', user.uid);
      await logoutAllDevicesApi();
      onAfterSignOut();
    } catch (err) {
      setSettingsMsg({
        ok: false,
        text: err instanceof Error ? err.message : 'সব ডিভাইস থেকে লগআউট করা যায়নি।',
      });
      setLoggingOutAll(false);
    }
  };

  const handleExportMessagesCsv = () => {
    const csv = exportMessagesToCsv(
      messages.map((m) => ({
        createdAtIso:
          m.createdAt && typeof m.createdAt.toDate === 'function'
            ? m.createdAt.toDate().toISOString()
            : '',
        recipient: m.recipient,
        text: m.text,
        parts: m.parts,
        status: m.status,
        websiteName: m.websiteName || null,
        failureReason: m.failureReason || null,
      }))
    );
    downloadCsvFile(`sendx-sms-history-${getTodayDateKey()}.csv`, csv);
  };

  const handleExportLedgerCsv = () => {
    const csv = exportLedgerToCsv(
      ledger.map((l) => ({
        createdAtIso:
          l.createdAt && typeof l.createdAt.toDate === 'function'
            ? l.createdAt.toDate().toISOString()
            : '',
        type: l.type,
        amount: l.amount,
        balanceAfter: l.balanceAfter,
        reason: l.reason,
      }))
    );
    downloadCsvFile(`sendx-wallet-ledger-${getTodayDateKey()}.csv`, csv);
  };

  return (
    <div
      className="min-h-screen bg-[#FAF6F0] text-[#1A2421] flex flex-col lg:flex-row"
      data-testid="merchant-panel-shell"
    >
      <a href="#main-content" className="skip-to-content">
        {tr('মূল অংশে যান', 'Skip to content')}
      </a>
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-[#E8E2D9] z-30">
        <div className="h-16 px-5 flex items-center justify-between border-b border-[#F0EAE1]">
          <button
            type="button"
            onClick={() => handleSelectTab('dashboard')}
            className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] rounded-lg"
            aria-label="মার্চেন্ট ড্যাশবোর্ড"
          >
            <BrandWordmark size="md" />
          </button>
          <span className="text-[11px] font-bold brand-text shrink-0">মার্চেন্ট</span>
        </div>

        <nav aria-label="মার্চেন্ট প্যানেল নেভিগেশন" className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectTab(item.id)}
                className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-semibold flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                  active
                    ? 'brand-soft-bg brand-text'
                    : 'text-[#44544F] hover:bg-[#FAF6F0] hover:text-[#122622]'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-[#E9A426] text-[#122622] text-[11px] font-bold tabular-nums shrink-0">
                    {formatNumber(item.badgeCount)}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#F0EAE1] space-y-2.5">
          <div className="min-w-0">
            <div data-no-translate="true" className="text-sm font-bold text-[#122622] truncate">{user.name}</div>
            <div data-no-translate="true" className="text-xs text-[#5A6A65] truncate">{user.email}</div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onBackHome}
              className="min-h-[40px] px-3 py-2 rounded-xl border border-[#E5DED3] text-xs font-semibold text-[#44544F] hover:bg-[#FAF6F0] flex items-center justify-center gap-1.5 cursor-pointer"
              aria-label="হোমে ফিরুন"
            >
              <Home className="w-3.5 h-3.5" />
              হোম
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              data-testid="merchant-signout-btn"
              className="flex-1 min-h-[40px] px-3 py-2 rounded-xl border border-[#E5DED3] text-xs font-semibold text-[#5A6A65] hover:text-[#9B1C1C] hover:border-[#F0C8C8] hover:bg-[#FDF2F2] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              লগআউট
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Compact Top Bar */}
      <header className="lg:hidden sticky top-0 z-30 min-h-[56px] bg-white/95 backdrop-blur-md border-b border-[#E8E2D9] px-3 py-1.5 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => handleSelectTab('dashboard')}
          aria-label="মার্চেন্ট ড্যাশবোর্ড"
          className="cursor-pointer min-w-0"
        >
          <BrandWordmark size="sm" />
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          {!isSingleUser && (
            <span className="hidden sm:inline text-xs font-bold brand-text tabular-nums">
              {formatNumber(user.smsBalance)} SMS
            </span>
          )}
          <QuickThemeLangControls compact />
          <button
            type="button"
            onClick={() => handleSelectTab('settings')}
            aria-label="সেটিংস"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#5A6A65] hover:bg-[#FAF6F0] cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            aria-label="লগআউট"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#5A6A65] hover:bg-[#FAF6F0] cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main id="main-content" className="flex-1 lg:pl-64 pb-24 lg:pb-10">
        {/* Desktop Merchant Header Strip */}
        <div className="no-print hidden lg:flex h-14 bg-white/90 backdrop-blur-sm border-b border-[#E8E2D9] px-8 items-center justify-between gap-4">
          <div className="flex items-center gap-3 text-xs font-semibold text-[#5A6A65] min-w-0">
            <span data-no-translate="true" className="text-[#122622] font-bold truncate">
              {user.name}
            </span>
            {!isSingleUser && (
              <span className="brand-text font-bold tabular-nums shrink-0">
                {formatNumber(user.smsBalance)} SMS
              </span>
            )}
          </div>
          <QuickThemeLangControls />
        </div>

        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-5">
          <OfflineBanner />
          {maintenance?.enabled && (
            <div
              role="status"
              data-testid="merchant-maintenance-banner"
              className="rounded-[16px] bg-[#FFF8EB] border border-[#E9A426] p-4 flex items-start gap-3 text-sm text-[#7A4F00]"
            >
              <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5 text-[#C27803]" />
              <div className="space-y-0.5">
                <div className="font-bold">সিস্টেম রক্ষণাবেক্ষণ চলছে</div>
                <p className="text-xs sm:text-sm">
                  {language === 'en' ? maintenance.messageEn : maintenance.messageBn}
                </p>
              </div>
            </div>
          )}
          {loginSecurityNotice && (
            <div
              role="status"
              data-testid="merchant-login-security-notice"
              className="rounded-[16px] bg-[#FFF8EB] border border-[#F3D79B] px-4 py-3 flex items-center justify-between gap-3 text-xs sm:text-sm text-[#7A4F00]"
            >
              <div className="flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{loginSecurityNotice}</span>
              </div>
              <button
                type="button"
                onClick={onDismissLoginSecurityNotice}
                className="text-xs font-bold underline shrink-0 cursor-pointer"
              >
                ঠিক আছে
              </button>
            </div>
          )}
          {visibleAnnouncements.map((ann) => {
            const toneBox =
              ann.tone === 'warning'
                ? 'bg-[#FFF8EB] border-[#E9A426] text-[#7A4F00]'
                : ann.tone === 'success'
                  ? 'bg-[#ECFDF5] border-[#0E6B5C]/40 text-[#0A4F43]'
                  : 'bg-[#EEF6F4] border-[#0E6B5C]/30 text-[#122622]';
            const ToneIcon =
              ann.tone === 'warning'
                ? AlertTriangle
                : ann.tone === 'success'
                  ? CheckCircle2
                  : Info;
            return (
              <div
                key={ann.id}
                role="status"
                data-testid="merchant-announcement-banner"
                className={`rounded-[16px] border px-4 py-3.5 flex items-start justify-between gap-3 text-xs sm:text-sm ${toneBox}`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <ToneIcon className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="min-w-0 space-y-0.5">
                    <div data-no-translate="true" className="font-bold break-words">
                      {ann.title}
                    </div>
                    <p data-no-translate="true" className="opacity-95 break-words">
                      {ann.message}
                    </p>
                    {ann.ctaLabel && ann.ctaUrl && (
                      <div className="pt-1">
                        <a
                          href={ann.ctaUrl}
                          target={/^https?:\/\//i.test(ann.ctaUrl) ? '_blank' : undefined}
                          rel={/^https?:\/\//i.test(ann.ctaUrl) ? 'noopener noreferrer' : undefined}
                          className="inline-flex items-center gap-1 font-bold underline"
                        >
                          <span data-no-translate="true">{ann.ctaLabel}</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      </div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleDismissAnnouncement(ann.id)}
                  aria-label={tr('ঘোষণা বন্ধ করুন', 'Dismiss announcement')}
                  className="min-h-[32px] min-w-[32px] rounded-lg hover:bg-black/5 flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            );
          })}
          <PWAInstallBanner portal="merchant" brandName={branding.brandName} />
          {activeTab === 'dashboard' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">ড্যাশবোর্ড</h1>
                <button
                  type="button"
                  onClick={() => handleSelectTab('send')}
                  className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  SMS পাঠান
                </button>
              </div>

              {!user.isActive && (
                <div
                  role="alert"
                  className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 text-sm text-[#9B1C1C]"
                >
                  আপনার অ্যাকাউন্টটি নিষ্ক্রিয় রয়েছে। পুনরায় চালু করতে সাপোর্টে যোগাযোগ করুন।
                </div>
              )}

              {!isSingleUser && abuseStatus?.sendingSuspended && (
                <div
                  role="alert"
                  data-testid="customer-sending-suspended-banner"
                  className="card-surface p-5 border-2 border-[#9B1C1C]/40 bg-[#FDF2F2] flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="w-5 h-5 text-[#9B1C1C] shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="text-sm font-bold text-[#9B1C1C]">
                        আপনার অ্যাকাউন্ট থেকে SMS পাঠানো সাময়িকভাবে স্থগিত করা হয়েছে
                      </div>
                      <p className="text-xs text-[#7F1D1D]">
                        {abuseStatus.sendingSuspendedReasonBn ||
                          'অতিরিক্ত ভুল নম্বর বা নীতিমালা যাচাইয়ের জন্য প্রেরণ সাময়িকভাবে বন্ধ আছে। আপনার ব্যালেন্স ও ইতিহাস সুরক্ষিত রয়েছে।'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSelectTab('support')}
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-[#9B1C1C] text-white text-xs font-semibold cursor-pointer shrink-0"
                  >
                    সাপোর্ট টিকিট খুলুন
                  </button>
                </div>
              )}

              {!isSingleUser && unreadNotifs.length > 0 && (
                <div className="space-y-2">
                  {unreadNotifs.slice(0, 3).map((notif) => (
                    <div
                      key={notif.id}
                      className={`card-surface p-4 border flex flex-wrap items-start justify-between gap-3 ${
                        notif.type === 'abuse_warning'
                          ? 'bg-[#FDF2F2] border-[#F5C6C6]'
                          : notif.type === 'campaign_review' || notif.type === 'account_status'
                            ? 'bg-[#FFFDF8] border-[#F3D79B]'
                            : 'bg-[#EEF6F4] border-[#C8DFDA]'
                      }`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <Bell className="w-4 h-4 text-[#8A5A00] shrink-0 mt-0.5" />
                        <div className="space-y-0.5">
                          <div className="text-sm font-bold text-[#122622]">{notif.titleBn}</div>
                          <p className="text-xs text-[#3B4B46] leading-relaxed">{notif.messageBn}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {notif.targetTab && (
                          <button
                            type="button"
                            onClick={() => {
                              void markCustomerNotificationReadApi(notif.id).catch(() => {});
                              handleSelectTab(notif.targetTab as MerchantTabId);
                            }}
                            className="min-h-[34px] px-3 rounded-lg bg-[#0E6B5C] text-white text-xs font-semibold cursor-pointer"
                          >
                            দেখুন
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void markCustomerNotificationReadApi(notif.id).catch(() => {})}
                          className="min-h-[34px] px-2.5 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold text-[#4E5E59] cursor-pointer"
                        >
                          পঠিত
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Going-Live Checklist (Real state from sandbox/webhooks/balance/messages) */}
              {checklistHidden ? (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => toggleChecklistVisibility(false)}
                    data-testid="going-live-show-btn"
                    className="min-h-[34px] px-3 py-1 rounded-xl border border-[#D8D1C5] bg-white text-xs font-semibold text-[#3B4B46] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ListChecks className="w-3.5 h-3.5 brand-text" />
                    {tr('Going-Live চেকলিস্ট দেখান', 'Show Going-Live Checklist')}
                  </button>
                </div>
              ) : (
                <div
                  data-testid="going-live-checklist-card"
                  className="card-surface p-5 border border-[#ECE5DA] space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ListChecks className="w-5 h-5 brand-text" />
                      <h2 className="text-base font-bold text-[#122622]">
                        {tr('Going-Live চেকলিস্ট', 'Going-Live Checklist')}
                      </h2>
                      <span className="px-2 py-0.5 rounded-full bg-[#EEF6F4] text-[#0E6B5C] text-xs font-bold tabular-nums">
                        {formatNumber(goingLiveChecklist.completedCount)}/{formatNumber(goingLiveChecklist.totalCount)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleChecklistVisibility(true)}
                      data-testid="going-live-hide-btn"
                      className="text-xs font-semibold text-[#5A6A65] hover:text-[#122622] underline cursor-pointer"
                    >
                      {tr('চেকলিস্ট লুকান', 'Hide checklist')}
                    </button>
                  </div>

                  {goingLiveChecklist.allComplete && (
                    <div className="rounded-xl bg-[#EEF6F4] border border-[#BBDAD3] px-3.5 py-2.5 text-xs font-semibold text-[#0E6B5C] flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>
                        {tr(
                          'অভিনন্দন! আপনার ইন্টিগ্রেশন লাইভ ব্যবহারের জন্য সম্পূর্ণ প্রস্তুত।',
                          'Great! All going-live milestones are complete.'
                        )}
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {goingLiveChecklist.items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          if (item.id === 'webhook_ok') {
                            openApiKeySection('webhook');
                          } else {
                            handleSelectTab(item.targetTab as MerchantTabId);
                          }
                        }}
                        className={`min-h-[46px] px-3.5 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                          item.done
                            ? 'bg-[#EEF6F4]/70 border-[#BBDAD3] text-[#0E6B5C]'
                            : 'bg-[#FAF6F0] border-[#E5DED3] text-[#122622] hover:border-[var(--brand-primary)]/40'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 text-xs sm:text-sm font-semibold">
                          <span
                            className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                              item.done
                                ? 'bg-[#0E6B5C] text-white'
                                : 'border-2 border-[#B9C5C0] bg-white'
                            }`}
                          >
                            {item.done && <Check className="w-3 h-3" />}
                          </span>
                          <span>{language === 'en' ? item.labelEn : item.labelBn}</span>
                        </span>
                        {!item.done && <ChevronRight className="w-4 h-4 text-[#5A6A65] shrink-0" />}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* KPI Strip (Wallet/Plan metrics hidden cleanly in Single-User mode) */}
              {isSingleUser ? (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="card-surface p-5 border border-[#ECE5DA] space-y-1.5">
                    <div className="text-xs font-medium text-[#5A6A65]">মোট পাঠানো</div>
                    <div className="text-2xl sm:text-3xl font-bold text-[#122622] tabular-nums">
                      {formatNumber(sentCount)}
                    </div>
                  </div>
                  <div className="card-surface p-5 border border-[#ECE5DA] space-y-1.5">
                    <div className="flex items-center justify-between gap-1">
                      <div className="text-xs font-medium text-[#5A6A65]">কিউতে অপেক্ষমাণ</div>
                      <LastKnownBadge />
                    </div>
                    <div
                      data-testid="customer-pending-count"
                      className="text-2xl sm:text-3xl font-bold text-[#A66E0A] tabular-nums"
                    >
                      {formatNumber(pendingCount)}
                    </div>
                  </div>
                  <div className="card-surface p-5 border border-[#ECE5DA] space-y-1.5">
                    <div className="text-xs font-medium text-[#5A6A65]">যুক্ত ওয়েবসাইট</div>
                    <div className="text-2xl sm:text-3xl font-bold brand-text tabular-nums">
                      {formatNumber(websites.length)}
                    </div>
                  </div>
                  <div className="card-surface p-5 border border-[#ECE5DA] space-y-1.5">
                    <div className="text-xs font-medium text-[#5A6A65]">API Key</div>
                    <div className="text-sm font-bold text-[#122622] truncate">
                      {apiKey ? apiKey.maskedKey : 'তৈরি করা হয়নি'}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="card-surface p-5 border border-[#ECE5DA] col-span-2 lg:col-span-1 space-y-1.5">
                    <div className="flex items-center justify-between gap-1">
                      <div className="text-xs font-medium text-[#5A6A65]">SMS ব্যালেন্স</div>
                      <LastKnownBadge />
                    </div>
                    <div
                      data-testid="customer-sms-balance"
                      className="text-3xl sm:text-4xl font-bold brand-text tabular-nums"
                    >
                      {formatNumber(user.smsBalance)}
                    </div>
                  </div>

                  <div className="card-surface p-5 border border-[#ECE5DA] space-y-1.5">
                    <div className="text-xs font-medium text-[#5A6A65]">বর্তমান প্ল্যান</div>
                    <div
                      data-no-translate={user.planName ? 'true' : undefined}
                      className="text-lg sm:text-xl font-bold text-[#122622] truncate"
                    >
                      {user.planName ?? 'কোনো প্ল্যান নেই'}
                    </div>
                  </div>

                  <div className="card-surface p-5 border border-[#ECE5DA] space-y-1.5">
                    <div className="text-xs font-medium text-[#5A6A65]">মোট পাঠানো</div>
                    <div className="text-2xl sm:text-3xl font-bold text-[#122622] tabular-nums">
                      {formatNumber(sentCount)}
                    </div>
                  </div>

                  <div className="card-surface p-5 border border-[#ECE5DA] space-y-1.5">
                    <div className="flex items-center justify-between gap-1">
                      <div className="text-xs font-medium text-[#5A6A65]">কিউতে অপেক্ষমাণ</div>
                      <LastKnownBadge />
                    </div>
                    <div
                      data-testid="customer-pending-count"
                      className="text-2xl sm:text-3xl font-bold text-[#A66E0A] tabular-nums"
                    >
                      {formatNumber(pendingCount)}
                    </div>
                  </div>
                </div>
              )}

              {/* Daily Usage & Limits Card (Provider mode) */}
              {!isSingleUser && abuseStatus && (
                <div className="card-surface p-5 border border-[#ECE5DA] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-bold text-[#122622]">আজকের প্রেরণ ব্যবহার ও সীমা</h2>
                    {abuseStatus.unlimited && (
                      <span className="px-2.5 py-0.5 rounded-full bg-[#FFF3DC] text-[#8A5A00] text-xs font-bold">
                        সীমাহীন সীমা সক্রিয়
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs tabular-nums">
                    <div className="rounded-xl bg-[#FAF6F0] p-3 border border-[#E8E2D9] flex items-center justify-between">
                      <span className="text-[#4E5E59]">সাধারণ ও ক্যাম্পেইন (আজ)</span>
                      <strong className="text-[#122622]">
                        {formatNumber(abuseStatus.usage.usedCampaignPartsToday)} /{' '}
                        {abuseStatus.limits.maxCampaignPartsPerDay !== null
                          ? formatNumber(abuseStatus.limits.maxCampaignPartsPerDay)
                          : 'সীমাহীন'}
                      </strong>
                    </div>
                    <div className="rounded-xl bg-[#FAF6F0] p-3 border border-[#E8E2D9] flex items-center justify-between">
                      <span className="text-[#4E5E59]">OTP ও জরুরি অ্যালার্ট (আজ)</span>
                      <strong className="text-[#0E6B5C]">
                        {formatNumber(abuseStatus.usage.usedOtpPartsToday)} /{' '}
                        {abuseStatus.limits.maxOtpPartsPerDay !== null
                          ? formatNumber(abuseStatus.limits.maxOtpPartsPerDay)
                          : 'সীমাহীন'}
                      </strong>
                    </div>
                  </div>
                </div>
              )}

              {/* Own Delivery Intelligence Summary (Shown for both Customer & Single-User Owner) */}
              <div
                data-testid="merchant-delivery-intelligence-card"
                className="card-surface p-5 border border-[#ECE5DA] space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Activity className="w-5 h-5 brand-text" />
                    <h2 className="text-base font-bold text-[#122622]">নিজস্ব ডেলিভারি বিশ্লেষণ</h2>
                  </div>
                  <div className="inline-flex rounded-xl bg-[#FAF6F0] p-1 border border-[#E8E2D9]">
                    {(
                      [
                        { id: 'today', label: 'আজ' },
                        { id: '7d', label: '৭ দিন' },
                        { id: '30d', label: '৩০ দিন' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setOwnIntelRange(opt.id)}
                        className={`min-h-[30px] px-2.5 rounded-lg text-xs font-semibold cursor-pointer ${
                          ownIntelRange === opt.id
                            ? 'bg-white brand-text shadow-xs'
                            : 'text-[#5A6A65]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {ownDeliveryIntel.totalMessages === 0 ? (
                  <p className="text-xs text-[#5A6A65]">
                    নির্বাচিত সময়কালে কোনো SMS ইতিহাস নেই।
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                    <div className="rounded-xl bg-[#FAF6F0] p-3.5 border border-[#E8E2D9] space-y-1 tabular-nums">
                      <div className="text-[#5A6A65]">ডেলিভারি সাফল্যের হার</div>
                      <div className="text-xl font-bold brand-text">
                        {ownDeliveryIntel.lowData || ownDeliveryIntel.deliveryRatePct === null
                          ? 'তথ্য কম (< ২০)'
                          : `${formatNumber(ownDeliveryIntel.deliveryRatePct)}%`}
                      </div>
                      <div className="text-[#4E5E59]">
                        সফল: {formatNumber(ownDeliveryIntel.sentAndDeliveredCount)} · ব্যর্থ:{' '}
                        {formatNumber(ownDeliveryIntel.failedCount)}
                      </div>
                    </div>

                    <div className="rounded-xl bg-[#FAF6F0] p-3.5 border border-[#E8E2D9] space-y-1.5">
                      <div className="text-[#5A6A65]">বার্তার ধরন অনুযায়ী</div>
                      {ownDeliveryIntel.byMessageType.map((t) => (
                        <div key={t.key} className="flex justify-between tabular-nums">
                          <span className="font-semibold text-[#122622]">{t.label}</span>
                          <span className="text-[#4E5E59]">
                            {formatNumber(t.sentAndDelivered)}/{formatNumber(t.total)}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="rounded-xl bg-[#FAF6F0] p-3.5 border border-[#E8E2D9] space-y-1.5">
                      <div className="text-[#5A6A65]">প্রধান ব্যর্থতার কারণ</div>
                      {ownDeliveryIntel.failureBreakdown.length === 0 ? (
                        <div className="text-[#0E6B5C] font-semibold">কোনো ব্যর্থতা নেই</div>
                      ) : (
                        ownDeliveryIntel.failureBreakdown.slice(0, 3).map((f) => (
                          <div key={f.category} className="flex justify-between tabular-nums">
                            <span className="text-[#122622] truncate">{f.labelBn}</span>
                            <span className="font-bold text-[#9B1C1C] shrink-0">
                              {formatNumber(f.count)}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Quick Actions */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {!isSingleUser ? (
                  <button
                    type="button"
                    onClick={() => handleSelectTab('plans')}
                    className="card-surface p-5 border border-[#ECE5DA] text-left hover:border-[var(--brand-primary)]/40 transition-colors cursor-pointer space-y-1"
                  >
                    <div className="text-sm font-bold text-[#122622]">প্ল্যান ও রিচার্জ</div>
                    <div className="text-xs text-[#5A6A65]">SMS প্যাকেজ দেখুন ও অনুরোধ করুন</div>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleSelectTab('campaigns')}
                    className="card-surface p-5 border border-[#ECE5DA] text-left hover:border-[var(--brand-primary)]/40 transition-colors cursor-pointer space-y-1"
                  >
                    <div className="text-sm font-bold text-[#122622]">বাল্ক ক্যাম্পেইন</div>
                    <div className="text-xs text-[#5A6A65]">একাধিক গ্রাহককে একসাথে SMS পাঠান</div>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => handleSelectTab('apikey')}
                  className="card-surface p-5 border border-[#ECE5DA] text-left hover:border-[var(--brand-primary)]/40 transition-colors cursor-pointer space-y-1"
                >
                  <div className="text-sm font-bold text-[#122622]">API Key</div>
                  <div className="text-xs text-[#5A6A65]">
                    {apiKey ? `সংরক্ষিত · ${apiKey.maskedKey}` : 'এখনও তৈরি করা হয়নি'}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectTab('websites')}
                  className="card-surface p-5 border border-[#ECE5DA] text-left hover:border-[var(--brand-primary)]/40 transition-colors cursor-pointer space-y-1"
                >
                  <div className="text-sm font-bold text-[#122622]">ওয়েবসাইট</div>
                  <div className="text-xs text-[#5A6A65] tabular-nums">
                    যুক্ত ওয়েবসাইট: {websites.length}টি
                  </div>
                </button>
              </div>
            </div>
          )}

          {activeTab === 'send' && (
            <CustomerSendSms
              user={user}
              websites={websites}
              onGoToPlans={() => handleSelectTab(isSingleUser ? 'dashboard' : 'plans')}
              singleUserOwnerMode={isSingleUser}
            />
          )}

          {activeTab === 'plans' && !isSingleUser && (
            <CustomerPlans
              user={user}
              plans={plans}
              plansLoading={plansLoading}
              paymentSettings={paymentSettings}
              purchases={purchases}
              legacyRequests={purchaseRequests}
              returnReference={returnRef}
              onClearReturnRef={() => {
                setReturnRef(null);
                window.history.replaceState({}, '', window.location.pathname);
              }}
            />
          )}

          {activeTab === 'apikey' && (
            <CustomerApiKey
              user={user}
              apiKey={apiKey}
              loading={apiKeyLoading}
              sandboxKey={sandboxKey}
              sandboxKeyLoading={sandboxKeyLoading}
              sandboxUsage={sandboxUsage}
              webhookConfig={webhookConfig}
              webhookLogs={webhookLogs}
              initialSubTab={apiSubTabOverride}
              docsAnchor={docsAnchor}
              onOpenPlayground={() => handleSelectTab('playground')}
              onOpenWebhookLogs={() => handleSelectTab('webhooks')}
            />
          )}

          {activeTab === 'playground' && (
            <CustomerPlayground
              apiKey={apiKey}
              sandboxKey={sandboxKey}
              websites={websites}
              history={playgroundHistory}
              isSingleUserMode={isSingleUser}
              onOpenApiKeyPage={() => openApiKeySection('key')}
              onOpenDocsAnchor={(anchor) => openApiKeySection('docs', anchor)}
            />
          )}

          {activeTab === 'sandbox' && (
            <CustomerSandboxLog
              messages={sandboxMessages}
              usageState={sandboxUsage}
              onOpenPlayground={() => handleSelectTab('playground')}
            />
          )}

          {activeTab === 'webhooks' && (
            <CustomerWebhookLogs
              webhookConfig={webhookConfig}
              webhookLogs={webhookLogs}
              usageState={sandboxUsage}
              onOpenWebhookSettings={() => openApiKeySection('webhook')}
            />
          )}

          {activeTab === 'websites' && (
            <CustomerWebsites
              user={user}
              websites={websites}
              hideRechargeLinks={isSingleUser}
            />
          )}

          {activeTab === 'contacts' && (
            <CustomerContacts uid={user.uid} contacts={contacts} groups={contactGroups} />
          )}

          {activeTab === 'templates' && (
            <CustomerTemplates
              uid={user.uid}
              templates={templates}
              onStartCampaignWithTemplate={(tpl) => {
                setPendingTemplateForCampaign(tpl);
                handleSelectTab('campaigns');
              }}
            />
          )}

          {activeTab === 'campaigns' && (
            <CustomerCampaigns
              userBalance={user.smsBalance}
              singleUserOwnerMode={isSingleUser}
              campaigns={campaigns}
              contacts={contacts}
              groups={contactGroups}
              templates={templates}
              initialTemplate={pendingTemplateForCampaign}
              onClearInitialTemplate={() => setPendingTemplateForCampaign(null)}
            />
          )}

          {activeTab === 'history' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">ইতিহাস</h1>
                <div className="flex items-center gap-2.5">
                  <span className="text-xs font-medium text-[#5A6A65] tabular-nums">
                    মোট বার্তা: {formatNumber(messages.length)}টি
                  </span>
                  {messages.length > 0 && (
                    <button
                      type="button"
                      onClick={handleExportMessagesCsv}
                      data-testid="customer-history-csv-export"
                      className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 brand-text" />
                      CSV ডাউনলোড
                    </button>
                  )}
                </div>
              </div>

              {messages.length === 0 ? (
                <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
                  <p className="text-base font-semibold text-[#122622]">এখনও কোনো SMS পাঠানো হয়নি</p>
                  <p className="text-sm text-[#5A6A65]">
                    আপনি SMS কিউ করলে এখানে তার তালিকা ও লাইভ ডেলিভারি অবস্থা দেখা যাবে।
                  </p>
                </div>
              ) : (
                <>
                  {/* Mobile Cards */}
                  <div className="space-y-3 md:hidden">
                    {messages.map((msg) => {
                      const statusColor =
                        msg.status === 'delivered' || msg.status === 'sent'
                          ? 'brand-text'
                          : msg.status === 'failed'
                            ? 'text-[#9B1C1C]'
                            : 'text-[#A66E0A]';
                      return (
                        <div
                          key={msg.id}
                          className="card-surface p-4 border border-[#ECE5DA] space-y-2.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="font-mono text-sm font-bold text-[#122622] tabular-nums">
                                {msg.recipient}
                              </div>
                              {msg.websiteName && (
                                <div data-no-translate="true" className="text-xs text-[#5A6A65]">{msg.websiteName}</div>
                              )}
                            </div>
                            <span className={`text-xs font-bold ${statusColor} shrink-0`}>
                              {getStatusLabelBn(msg.status)}
                            </span>
                          </div>

                          <p data-no-translate="true" className="text-sm text-[#2A3A35] break-words leading-relaxed">
                            {msg.text}
                          </p>

                          {msg.status === 'failed' && msg.failureReason && (
                            <div className="rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] px-3 py-2 text-xs text-[#9B1C1C]">
                              কারণ: {msg.failureReason}
                            </div>
                          )}

                          {msg.lastStuckNote && msg.status !== 'failed' && (
                            <div className="rounded-xl bg-[#FFF8EB] border border-[#F3D79B] px-3 py-2 text-xs text-[#8A5A00]">
                              {msg.lastStuckNote}
                            </div>
                          )}

                          {msg.refunded && !isSingleUser && (
                            <div className="text-xs font-semibold brand-text">
                              ব্যর্থ SMS ফেরত — {msg.parts} SMS আপনার ব্যালেন্সে ফেরত দেওয়া হয়েছে
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#F0EAE1] text-xs text-[#5A6A65] tabular-nums">
                            <span>পার্ট: {msg.parts}</span>
                            <span>{formatDateTime(msg.deliveredAt || msg.sentAt || msg.failedAt || msg.createdAt)}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Desktop Table */}
                  <div className="hidden md:block card-surface border border-[#ECE5DA] overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                          <tr>
                            <th className="px-4 py-3 font-semibold">নম্বর</th>
                            <th className="px-4 py-3 font-semibold">বার্তা</th>
                            <th className="px-4 py-3 font-semibold text-right">পার্ট</th>
                            <th className="px-4 py-3 font-semibold">অবস্থা</th>
                            <th className="px-4 py-3 font-semibold">সময়</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#F0EAE1]">
                          {messages.map((msg) => {
                            const statusColor =
                              msg.status === 'delivered' || msg.status === 'sent'
                                ? 'brand-text'
                                : msg.status === 'failed'
                                  ? 'text-[#9B1C1C]'
                                  : 'text-[#A66E0A]';
                            return (
                              <tr key={msg.id} className="hover:bg-[#FAF6F0]/50 align-top">
                                <td className="px-4 py-3 whitespace-nowrap">
                                  <div className="font-mono text-sm text-[#122622] tabular-nums">
                                    {msg.recipient}
                                  </div>
                                  {msg.websiteName && (
                                    <div data-no-translate="true" className="text-xs text-[#5A6A65] mt-0.5">{msg.websiteName}</div>
                                  )}
                                </td>
                                <td className="px-4 py-3 text-[#2A3A35] max-w-xs break-words">
                                  <div data-no-translate="true">{msg.text}</div>
                                  {msg.status === 'failed' && msg.failureReason && (
                                    <div className="text-xs text-[#9B1C1C] mt-1">
                                      কারণ: {msg.failureReason}
                                    </div>
                                  )}
                                  {msg.lastStuckNote && msg.status !== 'failed' && (
                                    <div className="text-xs text-[#8A5A00] mt-1">{msg.lastStuckNote}</div>
                                  )}
                                </td>
                                <td className="px-4 py-3 text-right font-semibold tabular-nums">
                                  {msg.parts}
                                </td>
                                <td className="px-4 py-3 whitespace-nowrap">
                                  <span className={`inline-flex items-center gap-1 text-xs font-semibold ${statusColor}`}>
                                    {(msg.status === 'pending' || msg.status === 'claimed') && (
                                      <Clock className="w-3.5 h-3.5" />
                                    )}
                                    {getStatusLabelBn(msg.status)}
                                  </span>
                                  {msg.refunded && !isSingleUser && (
                                    <div className="text-[11px] font-semibold brand-text mt-0.5">
                                      ব্যর্থ SMS ফেরত হয়েছে
                                    </div>
                                  )}
                                </td>
                                <td className="px-4 py-3 text-xs text-[#5A6A65] tabular-nums whitespace-nowrap">
                                  <div>তৈরি: {formatDateTime(msg.createdAt)}</div>
                                  {msg.deliveredAt && (
                                    <div className="brand-text mt-0.5">
                                      ডেলিভারি: {formatDateTime(msg.deliveredAt)}
                                    </div>
                                  )}
                                  {!msg.deliveredAt && msg.sentAt && (
                                    <div className="brand-text mt-0.5">
                                      পাঠানো: {formatDateTime(msg.sentAt)}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {activeTab === 'ledger' && !isSingleUser && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">লেনদেন</h1>
                <div className="flex items-center gap-2.5">
                  <span className="text-xs font-medium text-[#5A6A65]">শুধুমাত্র দেখার জন্য (লক করা)</span>
                  {ledger.length > 0 && (
                    <button
                      type="button"
                      onClick={handleExportLedgerCsv}
                      data-testid="customer-ledger-csv-export"
                      className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white border border-[#D8D1C5] text-xs font-semibold text-[#122622] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5 brand-text" />
                      CSV ডাউনলোড
                    </button>
                  )}
                </div>
              </div>

              {ledger.length === 0 ? (
                <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
                  <p className="text-base font-semibold text-[#122622]">কোনো লেনদেন নেই</p>
                  <p className="text-sm text-[#5A6A65]">
                    আপনার অ্যাকাউন্টে SMS যোগ বা খরচ হলে এখানে তার হিসাব থাকবে।
                  </p>
                </div>
              ) : (
                <div className="card-surface border border-[#ECE5DA] overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                        <tr>
                          <th className="px-4 py-3 font-semibold">তারিখ</th>
                          <th className="px-4 py-3 font-semibold">কারণ</th>
                          <th className="px-4 py-3 font-semibold text-right">পরিমাণ</th>
                          <th className="px-4 py-3 font-semibold text-right">পরবর্তী ব্যালেন্স</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F0EAE1]">
                        {ledger.map((entry) => (
                          <tr key={entry.id} className="hover:bg-[#FAF6F0]/50">
                            <td className="px-4 py-3 text-xs text-[#5A6A65] tabular-nums whitespace-nowrap">
                              {formatDateTime(entry.createdAt)}
                            </td>
                            <td data-no-translate="true" className="px-4 py-3 text-[#1A2421]">{entry.reason}</td>
                            <td
                              className={`px-4 py-3 text-right font-bold tabular-nums whitespace-nowrap ${
                                entry.type === 'credit' ? 'brand-text' : 'text-[#9B1C1C]'
                              }`}
                            >
                              {entry.type === 'credit' ? '+' : '-'}
                              {formatNumber(entry.amount)} SMS
                            </td>
                            <td className="px-4 py-3 text-right font-semibold text-[#122622] tabular-nums whitespace-nowrap">
                              {formatNumber(entry.balanceAfter)} SMS
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'support' && !isSingleUser && (
            <CustomerSupport
              tickets={supportTickets}
              sendingSuspended={Boolean(abuseStatus?.sendingSuspended)}
            />
          )}

          {activeTab === 'settings' && (
            <div className="space-y-6 max-w-2xl">
              <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">অ্যাকাউন্ট সেটিংস</h1>

              {settingsMsg && (
                <div
                  role={settingsMsg.ok ? 'status' : 'alert'}
                  className={`rounded-[16px] px-4 py-3 border text-sm flex items-start gap-2.5 ${
                    settingsMsg.ok
                      ? 'bg-[#ECF7F4] border-[#B8E2D7] text-[#0A5247]'
                      : 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
                  }`}
                >
                  {settingsMsg.ok ? (
                    <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  )}
                  <span>{settingsMsg.text}</span>
                </div>
              )}

              <form
                onSubmit={handleSaveName}
                className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4"
              >
                <h2 className="text-base font-bold text-[#122622]">প্রোফাইল তথ্য</h2>
                <div className="space-y-1.5">
                  <label htmlFor="settings-name" className="block text-sm font-medium text-[#2A3A35]">
                    আপনার নাম
                  </label>
                  <input
                    id="settings-name"
                    type="text"
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                    maxLength={100}
                    required
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-sm text-[#1A2421] focus:outline-none focus:border-[var(--brand-primary)]"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-sm font-medium text-[#2A3A35]">ইমেইল</label>
                  <input
                    type="email"
                    value={user.email}
                    readOnly
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#E8E2D9] text-sm text-[#5A6A65]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={nameSaving}
                  className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
                >
                  {nameSaving ? 'সংরক্ষণ হচ্ছে...' : 'নাম সংরক্ষণ করুন'}
                </button>
              </form>

              <div className="card-surface p-5 sm:p-6 border border-[#ECE5DA] space-y-4">
                <h2 className="text-base font-bold text-[#122622]">
                  {tr('থিম, ভাষা ও সহজ ব্যবহার', 'Appearance, Language & Accessibility')}
                </h2>
                <AppearanceAccessibilityPanel />
              </div>

              <AccountSecurityPanel
                portal="merchant"
                userEmail={user.email}
                isSingleUser={isSingleUser}
                onSendPasswordReset={handleSendPasswordReset}
                onLogoutAllDevices={handleLogoutAllDevices}
              />
            </div>
          )}
        </div>
      </main>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="মোবাইল নেভিগেশন"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 min-h-[60px] py-1 bg-white/95 backdrop-blur-md border-t border-[#E8E2D9] grid grid-cols-5 items-center"
      >
        {mobilePrimaryTabs.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelectTab(item.id)}
              className={`min-h-[52px] px-1 flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
                active ? 'brand-text' : 'text-[#5A6A65]'
              }`}
            >
              <Icon className="w-5 h-5 shrink-0" />
              <span className="mobile-nav-label">{item.label}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setMoreSheetOpen(true)}
          className={`min-h-[52px] px-1 flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
            mobileMoreTabs.some((t) => t.id === activeTab) ? 'brand-text' : 'text-[#5A6A65]'
          }`}
        >
          <MoreHorizontal className="w-5 h-5 shrink-0" />
          <span className="mobile-nav-label">আরও</span>
        </button>
      </nav>

      {/* Mobile "More" Bottom Sheet */}
      {moreSheetOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 bg-[#10231F]/45 flex items-end"
          role="dialog"
          aria-modal="true"
          aria-label="অতিরিক্ত মেনু"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMoreSheetOpen(false);
          }}
        >
          <div className="w-full max-h-[82vh] overflow-y-auto bg-white rounded-t-[20px] p-4 pb-6 space-y-2">
            <div className="flex items-center justify-between pb-2 border-b border-[#F0EAE1]">
              <span className="font-bold text-base text-[#122622]">আরও অপশন</span>
              <button
                type="button"
                onClick={() => setMoreSheetOpen(false)}
                aria-label="বন্ধ করুন"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#5A6A65] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {mobileMoreTabs.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectTab(item.id)}
                  className={`w-full min-h-[48px] px-4 py-3 rounded-xl flex items-center justify-between gap-3 text-sm font-semibold cursor-pointer ${
                    activeTab === item.id
                      ? 'brand-soft-bg brand-text'
                      : 'text-[#1A2421] hover:bg-[#FAF6F0]'
                  }`}
                >
                  <span className="flex items-center gap-3">
                    <Icon className="w-5 h-5 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                  {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-[#E9A426] text-[#122622] text-[11px] font-bold tabular-nums">
                      {formatNumber(item.badgeCount)}
                    </span>
                  )}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => {
                setMoreSheetOpen(false);
                onBackHome();
              }}
              className="w-full min-h-[48px] px-4 py-3 rounded-xl flex items-center gap-3 text-sm font-semibold text-[#1A2421] hover:bg-[#FAF6F0] cursor-pointer"
            >
              <Home className="w-5 h-5 shrink-0" />
              <span>হোম পেজে ফিরুন</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
