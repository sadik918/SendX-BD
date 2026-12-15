import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  ChevronRight,
  CreditCard,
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
  Wallet,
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
  subscribeRechargePackages,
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
  RechargePackageRecord,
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
import { formatNumber } from '../../utils/smsUtils';
import { computeDeliveryIntelligence, type DeliveryRange, type FailureCategory } from '../../utils/prompt08Rules';
import { evaluateMerchantGoingLiveChecklist } from '../../utils/prompt12Rules';
import { isAnnouncementCurrentlyVisible } from '../../utils/adminTabHelpers';
import {
  buildMerchantNotifications,
  type MerchantNotificationItem,
} from '../../utils/merchantFeatureRules';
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
import { CustomerHistoryReports } from './CustomerHistoryReports';
import { CustomerLedger } from './CustomerLedger';
import { CustomerNotifications } from './CustomerNotifications';
import { CustomerPlans } from './CustomerPlans';
import { CustomerPlayground } from './CustomerPlayground';
import { CustomerRecharge } from './CustomerRecharge';
import { CustomerSandboxLog } from './CustomerSandboxLog';
import { CustomerSendSms } from './CustomerSendSms';
import { CustomerSupport } from './CustomerSupport';
import { CustomerTemplates } from './CustomerTemplates';
import { CustomerWebhookLogs } from './CustomerWebhookLogs';
import { CustomerWebsites } from './CustomerWebsites';

const FAILURE_CATEGORY_LABELS_EN: Record<FailureCategory, string> = {
  network_radio: 'Network / Signal Error',
  invalid_number: 'Invalid Number',
  bundle_finished: 'SIM Bundle Empty',
  cap_reached: 'Daily / Gateway Cap Reached',
  roaming: 'Roaming / Operator Block',
  duplicate_otp_guard: 'Duplicate OTP Guard',
  opt_out_blocked: 'Opt-Out Blocked',
  server_other: 'Server / Timeout Error',
  unknown: 'Unknown Reason',
};

function getMessageTypeLabelEn(key: string, fallback: string): string {
  switch (key) {
    case 'otp':
      return 'OTP';
    case 'alert':
      return 'Alert';
    case 'campaign':
      return 'Campaign';
    case 'transactional':
      return 'Transactional';
    case 'promotional':
      return 'Promotional';
    case 'general':
      return 'General';
    default:
      return fallback;
  }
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
  initialPlanId?: string | null;
  onClearInitialPlan?: () => void;
  onNavigateTab?: (tab: MerchantTabId) => void;
  onBackHome: () => void;
  onNotifyToast?: (kind: 'success' | 'error', message: string) => void;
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
  initialPlanId = null,
  onClearInitialPlan,
  onNavigateTab,
  onBackHome,
  onNotifyToast,
  onAfterSignOut,
}: CustomerPanelProps) {
  const { branding, edition, tenantId } = useBrand();
  const { language, tr } = usePreferences();
  const { isOnline, reconnectTick, markSynced, getBlockedMessage, clearPortalOfflineData } =
    useOffline();
  const isSingleUser = edition.mode === 'single_user';

  const sanitizeTab = (candidate: MerchantTabId): MerchantTabId => {
    if (
      isSingleUser &&
      (candidate === 'plans' ||
        candidate === 'recharge' ||
        candidate === 'ledger' ||
        candidate === 'support')
    ) {
      return 'dashboard';
    }
    return candidate;
  };

  const [activeTab, setActiveTab] = useState<MerchantTabId>(() => {
    const params = new URLSearchParams(window.location.search);
    if (!isSingleUser && params.get('payment') === 'return' && params.get('ref')) {
      return initialTab === 'recharge' ? 'recharge' : 'plans';
    }
    return sanitizeTab(initialTab);
  });

  const [returnRef, setReturnRef] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('payment') === 'return' ? params.get('ref') : null;
  });
  const autoRoutedReturnRef = useRef<string | null>(null);
  const [preselectedPlanId, setPreselectedPlanId] = useState<string | null>(() => {
    if (initialPlanId && initialPlanId.trim()) return initialPlanId.trim();
    const params = new URLSearchParams(window.location.search);
    const p = params.get('plan');
    return p && p.trim() ? p.trim() : null;
  });

  useEffect(() => {
    if (initialPlanId && initialPlanId.trim()) {
      setPreselectedPlanId(initialPlanId.trim());
      if (!isSingleUser) {
        setActiveTab('plans');
      }
    }
  }, [initialPlanId, isSingleUser]);
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);

  const [apiKey, setApiKey] = useState<ApiKeyRecord | null>(null);
  const [apiKeyLoading, setApiKeyLoading] = useState(true);
  const [sandboxKey, setSandboxKey] = useState<SandboxKeyRecord | null>(null);
  const [sandboxKeyLoading, setSandboxKeyLoading] = useState(true);
  const [sandboxMessages, setSandboxMessages] = useState<SandboxMessageRecord[]>([]);
  const [sandboxMessagesLoading, setSandboxMessagesLoading] = useState(true);
  const [playgroundHistory, setPlaygroundHistory] = useState<PlaygroundHistoryRecord[]>([]);
  const [sandboxUsage, setSandboxUsage] = useState<CustomerSandboxUsageState | null>(null);
  const [readDerivedNotifIds, setReadDerivedNotifIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(`sendx_merchant_notif_read_${user.uid}`);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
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
  const [rechargePackages, setRechargePackages] = useState<RechargePackageRecord[]>([]);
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
    try {
      const raw = localStorage.getItem(`sendx_merchant_notif_read_${user.uid}`);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      setReadDerivedNotifIds(
        Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
      );
    } catch {
      setReadDerivedNotifIds([]);
    }
  }, [user.uid]);

  useEffect(() => {
    if (!settingsMsg?.ok) return;
    const timer = window.setTimeout(() => setSettingsMsg(null), 5000);
    return () => window.clearTimeout(timer);
  }, [settingsMsg]);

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
    setSandboxMessagesLoading(true);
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
      setSandboxMessagesLoading(false);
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
    const unsubRechargePackages = isSingleUser
      ? () => {}
      : subscribeRechargePackages(setRechargePackages, tenantId ?? null);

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
      unsubRechargePackages();
    };
  }, [user.uid, isSingleUser, tenantId, markSynced]);

  useEffect(() => {
    if (isSingleUser || !returnRef || purchases.length === 0) return;
    if (autoRoutedReturnRef.current === returnRef) return;
    const matched = purchases.find((p) => p.reference === returnRef);
    if (!matched) return;
    autoRoutedReturnRef.current = returnRef;
    if ((matched.type === 'topup' || matched.type === 'package') && activeTab === 'plans') {
      setActiveTab('recharge');
      onNavigateTab?.('recharge');
    } else if (matched.type === 'plan' && activeTab === 'recharge') {
      setActiveTab('plans');
      onNavigateTab?.('plans');
    }
  }, [isSingleUser, returnRef, purchases, activeTab, onNavigateTab]);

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

  const activeAnnouncements = useMemo(() => {
    const now = Date.now();
    return announcements.filter((a) => isAnnouncementCurrentlyVisible(a, now));
  }, [announcements]);

  const visibleAnnouncements = useMemo(() => {
    return activeAnnouncements.filter((a) => !dismissedAnnouncementIds.includes(a.id));
  }, [activeAnnouncements, dismissedAnnouncementIds]);

  const readDerivedSet = useMemo(() => new Set(readDerivedNotifIds), [readDerivedNotifIds]);

  const allNotifications = useMemo(
    () =>
      buildMerchantNotifications({
        user,
        singleUserOwnerMode: isSingleUser,
        persistedNotifications: notifications,
        purchases,
        campaigns,
        messages,
        supportTickets,
        announcements: activeAnnouncements.map((a) => ({
          id: a.id,
          titleBn: a.title,
          titleEn: a.title,
          bodyBn: a.message,
          bodyEn: a.message,
          type: a.tone,
          createdAt: a.createdAt,
        })),
        readDerivedIds: readDerivedSet,
      }),
    [
      user,
      isSingleUser,
      notifications,
      purchases,
      campaigns,
      messages,
      supportTickets,
      activeAnnouncements,
      readDerivedSet,
    ]
  );

  const unreadNotificationCount = useMemo(
    () => allNotifications.filter((n) => !n.isRead).length,
    [allNotifications]
  );

  const persistReadDerivedIds = (ids: string[]) => {
    setReadDerivedNotifIds(ids);
    try {
      localStorage.setItem(`sendx_merchant_notif_read_${user.uid}`, JSON.stringify(ids));
    } catch {
      // ignore storage errors
    }
  };

  const handleMarkNotificationRead = async (item: MerchantNotificationItem) => {
    if (item.source === 'persisted' && item.persistedId) {
      await markCustomerNotificationReadApi(item.persistedId).catch(() => {});
      return;
    }
    if (!readDerivedSet.has(item.id)) {
      persistReadDerivedIds([...readDerivedNotifIds, item.id]);
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    const unreadPersisted = allNotifications.filter(
      (n) => !n.isRead && n.source === 'persisted' && n.persistedId
    );
    const unreadDerivedIds = allNotifications
      .filter((n) => !n.isRead && n.source === 'derived')
      .map((n) => n.id);

    if (unreadDerivedIds.length > 0) {
      const merged = Array.from(new Set([...readDerivedNotifIds, ...unreadDerivedIds]));
      persistReadDerivedIds(merged);
    }

    if (unreadPersisted.length > 0) {
      await Promise.allSettled(
        unreadPersisted.map((n) => markCustomerNotificationReadApi(n.persistedId as string))
      );
    }
  };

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
      { id: 'dashboard', label: tr('ড্যাশবোর্ড', 'Dashboard'), icon: LayoutDashboard },
      { id: 'send', label: tr('SMS পাঠান', 'Send SMS'), icon: Send },
      { id: 'campaigns', label: tr('ক্যাম্পেইন', 'Campaigns'), icon: Rocket },
      { id: 'contacts', label: tr('কনট্যাক্ট', 'Contacts'), icon: Users },
      { id: 'templates', label: tr('টেমপ্লেট', 'Templates'), icon: FileText },
      { id: 'plans', label: tr('প্ল্যান', 'Plans'), icon: CreditCard, providerOnly: true },
      { id: 'recharge', label: tr('রিচার্জ', 'Recharge'), icon: Wallet, providerOnly: true },
      { id: 'apikey', label: tr('API Key', 'API Keys'), icon: KeyRound },
      { id: 'playground', label: tr('API টেস্ট করুন', 'API Playground'), icon: Play },
      { id: 'sandbox', label: tr('স্যান্ডবক্স লগ', 'Sandbox Logs'), icon: FlaskConical },
      { id: 'webhooks', label: tr('Webhook লগ', 'Webhook Logs'), icon: Webhook },
      { id: 'websites', label: tr('ওয়েবসাইট', 'Websites'), icon: Globe },
      { id: 'history', label: tr('হিস্ট্রি ও রিপোর্ট', 'History & Reports'), icon: History },
      { id: 'ledger', label: tr('লেনদেন', 'Ledger'), icon: ReceiptText, providerOnly: true },
      {
        id: 'notifications',
        label: tr('নোটিফিকেশন', 'Notifications'),
        icon: Bell,
        badgeCount: unreadNotificationCount,
      },
      {
        id: 'support',
        label: tr('সাপোর্ট', 'Support'),
        icon: LifeBuoy,
        providerOnly: true,
        badgeCount: unreadTicketCount,
      },
      { id: 'settings', label: tr('সেটিংস', 'Settings'), icon: Settings },
    ];
    return isSingleUser ? all.filter((i) => !i.providerOnly) : all;
  }, [isSingleUser, unreadTicketCount, unreadNotificationCount, tr]);

  const mobilePrimaryTabs = useMemo(() => {
    if (isSingleUser) {
      return [
        { id: 'dashboard' as const, label: tr('ড্যাশবোর্ড', 'Home'), icon: LayoutDashboard },
        { id: 'send' as const, label: tr('পাঠান', 'Send'), icon: Send },
        { id: 'campaigns' as const, label: tr('ক্যাম্পেইন', 'Campaigns'), icon: Rocket },
        { id: 'apikey' as const, label: tr('API Key', 'API Keys'), icon: KeyRound },
      ];
    }
    return [
      { id: 'dashboard' as const, label: tr('ড্যাশবোর্ড', 'Home'), icon: LayoutDashboard },
      { id: 'send' as const, label: tr('পাঠান', 'Send'), icon: Send },
      { id: 'plans' as const, label: tr('প্ল্যান', 'Plans'), icon: CreditCard },
      { id: 'recharge' as const, label: tr('রিচার্জ', 'Recharge'), icon: Wallet },
    ];
  }, [isSingleUser, tr]);

  const mobileMoreTabs = navItems.filter(
    (item) => !mobilePrimaryTabs.some((p) => p.id === item.id)
  );
  const activePageTitle =
    navItems.find((item) => item.id === activeTab)?.label ?? tr('ড্যাশবোর্ড', 'Dashboard');

  const handleSelectTab = (tab: MerchantTabId) => {
    const safe = sanitizeTab(tab);
    if (safe !== 'apikey') {
      setDocsAnchor(null);
    }
    setSettingsMsg(null);
    setActiveTab(safe);
    setMoreSheetOpen(false);
    onNavigateTab?.(safe);
  };

  const openApiKeySection = (subTab: 'key' | 'webhook' | 'docs', anchor?: string | null) => {
    setApiSubTabOverride(subTab);
    setDocsAnchor(anchor ?? null);
    setSettingsMsg(null);
    setActiveTab('apikey');
    setMoreSheetOpen(false);
    onNavigateTab?.('apikey');
  };

  const handleSignOut = async () => {
    clearPortalOfflineData('merchant', user.uid);
    await logoutAccount('merchant');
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
      setSettingsMsg({
        ok: true,
        text: tr('প্রোফাইলের নাম আপডেট হয়েছে।', 'Profile name updated.'),
      });
    } catch (err) {
      setSettingsMsg({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : tr('নাম সংরক্ষণ করা যায়নি।', 'Failed to save profile name.'),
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
        text: tr(
          'পাসওয়ার্ড রিসেট লিংক আপনার ইমেইলে পাঠানো হয়েছে। রিসেটের পর /login পেজে ফিরে আসুন।',
          'Password reset link sent to your email. Return to /login after resetting.'
        ),
      });
    } catch (err) {
      setSettingsMsg({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : tr('পাসওয়ার্ড রিসেট ইমেইল পাঠানো যায়নি।', 'Failed to send password reset email.'),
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
      await logoutAllDevicesApi('merchant');
      onAfterSignOut();
    } catch (err) {
      setSettingsMsg({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : tr('সব ডিভাইস থেকে লগআউট করা যায়নি।', 'Failed to sign out from all devices.'),
      });
      setLoggingOutAll(false);
    }
  };

  return (
    <div
      className="min-h-screen page-canvas-warm bg-[#FAF6F0] text-[#1A2E2A] flex flex-col lg:flex-row"
      data-testid="merchant-panel-shell"
    >
      <a href="#main-content" className="skip-to-content">
        {tr('মূল অংশে যান', 'Skip to content')}
      </a>
      {/* Desktop Sidebar */}
      <aside className="sidebar-teal hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-[#E8E2D9] z-30">
        <div className="sidebar-divider h-16 px-5 flex items-center justify-between border-b border-[#F0EAE1]">
          <button
            type="button"
            onClick={() => handleSelectTab('dashboard')}
            className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E9A426] rounded-lg"
            aria-label={tr('মার্চেন্ট ড্যাশবোর্ড', 'Merchant Dashboard')}
          >
            <BrandWordmark size="md" />
          </button>
          <span className="sidebar-role-badge px-2 py-0.5 rounded-md text-[11px] font-bold shrink-0">
            {tr('মার্চেন্ট', 'Merchant')}
          </span>
        </div>

        <nav
          aria-label={tr('মার্চেন্ট প্যানেল নেভিগেশন', 'Merchant Panel Navigation')}
          className="flex-1 px-3 py-4 space-y-1 overflow-y-auto"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                data-active={active ? 'true' : 'false'}
                data-testid={`merchant-nav-${item.id}`}
                onClick={() => handleSelectTab(item.id)}
                className={`sidebar-nav-item w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-semibold flex items-center justify-between gap-2 transition-all cursor-pointer ${
                  active
                    ? 'brand-soft-bg brand-text'
                    : 'text-[#44544F] hover:bg-[#FAF6F0] hover:text-[#122622]'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="sidebar-icon w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {typeof item.badgeCount === 'number' && item.badgeCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-[#E9A426] text-[#1A2E2A] text-[11px] font-bold tabular-nums shrink-0">
                    {formatNumber(item.badgeCount)}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-divider p-4 border-t border-[#F0EAE1] space-y-2.5">
          <div className="min-w-0">
            <div data-no-translate="true" className="sidebar-user-name text-sm font-bold text-[#122622] truncate">
              {user.name}
            </div>
            <div data-no-translate="true" className="sidebar-user-email text-xs text-[#5A6A65] truncate">
              {user.email}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onBackHome}
              className="sidebar-footer-btn min-h-[40px] px-3 py-2 rounded-xl border border-[#E5DED3] text-xs font-semibold text-[#44544F] hover:bg-[#FAF6F0] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              aria-label={tr('হোমে ফিরুন', 'Return Home')}
            >
              <Home className="w-3.5 h-3.5" />
              {tr('হোম', 'Home')}
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              data-testid="merchant-signout-btn"
              className="sidebar-footer-btn sidebar-footer-btn-danger flex-1 min-h-[40px] px-3 py-2 rounded-xl border border-[#E5DED3] text-xs font-semibold text-[#5A6A65] hover:text-[#9B1C1C] hover:border-[#F0C8C8] hover:bg-[#FDF2F2] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              {tr('লগআউট', 'Log out')}
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Compact Top Bar + Always-Visible Tab Account Identity */}
      <header className="topbar-warm lg:hidden sticky top-0 z-30 bg-[#FAF6F0]/95 backdrop-blur-md border-b border-[#E6DDD0]">
        <div className="min-h-[54px] px-3 py-1.5 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => handleSelectTab('dashboard')}
            aria-label={tr('মার্চেন্ট ড্যাশবোর্ড', 'Merchant Dashboard')}
            className="cursor-pointer min-w-0"
          >
            <BrandWordmark size="sm" />
          </button>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => handleSelectTab('notifications')}
              data-testid="merchant-notifications-bell-mobile"
              aria-label={
                unreadNotificationCount > 0
                  ? tr(
                      `নোটিফিকেশন (${formatNumber(unreadNotificationCount)} অপঠিত)`,
                      `Notifications (${formatNumber(unreadNotificationCount)} unread)`
                    )
                  : tr('নোটিফিকেশন', 'Notifications')
              }
              className={`relative min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                activeTab === 'notifications'
                  ? 'brand-soft-bg brand-text'
                  : 'text-[#5C6B66] hover:bg-white'
              }`}
            >
              <Bell className="w-4 h-4" />
              {unreadNotificationCount > 0 && (
                <span className="absolute top-1.5 right-1.5 min-w-[17px] h-[17px] px-1 rounded-full bg-[#E9A426] text-[#1A2E2A] text-[10px] font-bold tabular-nums flex items-center justify-center">
                  {unreadNotificationCount > 99 ? '99+' : formatNumber(unreadNotificationCount)}
                </span>
              )}
            </button>
            <QuickThemeLangControls compact />
            <button
              type="button"
              onClick={() => handleSelectTab('settings')}
              aria-label={tr('সেটিংস', 'Settings')}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#5C6B66] hover:bg-white cursor-pointer"
            >
              <Settings className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              aria-label={tr('লগআউট', 'Log out')}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#5C6B66] hover:bg-white cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
        <div
          data-testid="merchant-mobile-identity"
          className="px-3 py-1.5 border-t border-[#E6DDD0]/80 bg-[#FAF6F0]/95 flex items-center justify-between gap-2 text-[11px]"
        >
          <div className="min-w-0 flex items-center gap-1.5 truncate">
            <span
              data-testid="merchant-mobile-page-title"
              className="font-bold text-[#1A2E2A] shrink-0"
            >
              {activePageTitle}
            </span>
            <span className="text-[#8E9B96] shrink-0">·</span>
            <span data-no-translate="true" className="font-semibold text-[#1A2E2A] truncate">
              {user.name}
            </span>
            <span className="text-[#8E9B96] shrink-0 hidden min-[390px]:inline">·</span>
            <span data-no-translate="true" className="text-[#5C6B66] truncate hidden min-[390px]:inline">
              {user.email}
            </span>
          </div>
          {!isSingleUser && (
            <span className="px-2 py-0.5 rounded-md bg-[#EAF4F2] border border-[#CBE5DF] brand-text font-bold tabular-nums shrink-0">
              {formatNumber(user.smsBalance)} SMS
            </span>
          )}
        </div>
      </header>

      {/* Main Content Area */}
      <main id="main-content" className="flex-1 lg:pl-64 pb-24 lg:pb-10">
        {/* Desktop Merchant Header Strip */}
        <div
          data-testid="merchant-header-identity"
          className="no-print topbar-warm hidden lg:flex h-15 bg-[#FAF6F0]/95 backdrop-blur-sm border-b border-[#E6DDD0] px-8 items-center justify-between gap-4"
        >
          <div className="flex items-center gap-3 min-w-0">
            <span
              data-testid="merchant-desktop-page-title"
              className="text-base font-bold text-[#1A2E2A] shrink-0"
            >
              {activePageTitle}
            </span>
            <span className="h-4 w-px bg-[#DFD7C8] shrink-0" aria-hidden="true" />
            <div className="flex items-center gap-2 text-xs font-semibold text-[#5C6B66] min-w-0">
              <span data-no-translate="true" className="text-[#1A2E2A] font-bold truncate">
                {user.name}
              </span>
              <span className="text-[#B8B0A2] shrink-0">·</span>
              <span data-no-translate="true" className="text-[#5C6B66] truncate">
                {user.email}
              </span>
              {!isSingleUser && (
                <span className="px-2.5 py-0.5 rounded-lg bg-[#EAF4F2] border border-[#CBE5DF] brand-text font-bold tabular-nums shrink-0">
                  {formatNumber(user.smsBalance)} SMS
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleSelectTab('notifications')}
              data-testid="merchant-notifications-bell"
              aria-label={
                unreadNotificationCount > 0
                  ? tr(
                      `নোটিফিকেশন (${formatNumber(unreadNotificationCount)} অপঠিত)`,
                      `Notifications (${formatNumber(unreadNotificationCount)} unread)`
                    )
                  : tr('নোটিফিকেশন', 'Notifications')
              }
              className={`relative min-h-[38px] min-w-[38px] px-2.5 rounded-xl border transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                activeTab === 'notifications'
                  ? 'brand-soft-bg brand-text border-[#C6E2DC]'
                  : 'bg-white border-[#E5DED3] text-[#44544F] hover:bg-[#EDF7F4] hover:text-[#1A2E2A]'
              }`}
            >
              <Bell className="w-4 h-4" />
              {unreadNotificationCount > 0 && (
                <span
                  data-testid="merchant-notifications-unread-badge"
                  className="px-1.5 py-0.5 rounded-full bg-[#E9A426] text-[#1A2E2A] text-[10px] font-bold tabular-nums leading-none"
                >
                  {unreadNotificationCount > 99 ? '99+' : formatNumber(unreadNotificationCount)}
                </span>
              )}
            </button>
            <QuickThemeLangControls />
          </div>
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
                <div className="font-bold">
                  {tr('সিস্টেম রক্ষণাবেক্ষণ চলছে', 'System Maintenance in Progress')}
                </div>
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
                {tr('ঠিক আছে', 'Got it')}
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
                <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
                  {tr('ড্যাশবোর্ড', 'Dashboard')}
                </h1>
                <button
                  type="button"
                  onClick={() => handleSelectTab('send')}
                  className="min-h-[44px] px-4 py-2 rounded-xl brand-bg text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  {tr('SMS পাঠান', 'Send SMS')}
                </button>
              </div>

              {!user.isActive && (
                <div
                  role="alert"
                  className="rounded-[16px] bg-[#FDF2F2] border border-[#F5C6C6] p-4 text-sm text-[#9B1C1C]"
                >
                  {tr(
                    'আপনার অ্যাকাউন্টটি নিষ্ক্রিয় রয়েছে। পুনরায় চালু করতে সাপোর্টে যোগাযোগ করুন।',
                    'Your account is currently inactive. Contact support to reactivate it.'
                  )}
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
                        {tr(
                          'আপনার অ্যাকাউন্ট থেকে SMS পাঠানো সাময়িকভাবে স্থগিত করা হয়েছে',
                          'SMS sending from your account is temporarily suspended'
                        )}
                      </div>
                      <p className="text-xs text-[#7F1D1D]">
                        {abuseStatus.sendingSuspendedReasonBn ||
                          tr(
                            'অতিরিক্ত ভুল নম্বর বা নীতিমালা যাচাইয়ের জন্য প্রেরণ সাময়িকভাবে বন্ধ আছে। আপনার ব্যালেন্স ও ইতিহাস সুরক্ষিত রয়েছে।',
                            'Sending is paused pending review of invalid numbers or policy checks. Your balance and history remain safe.'
                          )}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSelectTab('support')}
                    className="min-h-[40px] px-4 py-2 rounded-xl bg-[#9B1C1C] text-white text-xs font-semibold cursor-pointer shrink-0"
                  >
                    {tr('সাপোর্ট টিকিট খুলুন', 'Open Support Ticket')}
                  </button>
                </div>
              )}

              {!isSingleUser && unreadNotifs.length > 0 && (
                <div className="space-y-2">
                  {unreadNotifs.slice(0, 3).map((notif) => {
                    const matchedLocalized = allNotifications.find(
                      (item) => item.source === 'persisted' && item.persistedId === notif.id
                    );
                    const displayTitle =
                      language === 'en'
                        ? matchedLocalized?.titleEn || notif.titleBn
                        : notif.titleBn;
                    const displayBody =
                      language === 'en'
                        ? matchedLocalized?.bodyEn || notif.messageBn
                        : notif.messageBn;
                    return (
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
                            <div className="text-sm font-bold text-[#122622]">{displayTitle}</div>
                            <p className="text-xs text-[#3B4B46] leading-relaxed">{displayBody}</p>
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
                              {tr('দেখুন', 'View')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void markCustomerNotificationReadApi(notif.id).catch(() => {})}
                            className="min-h-[34px] px-2.5 rounded-lg border border-[#D8D1C5] bg-white text-xs font-semibold text-[#4E5E59] cursor-pointer"
                          >
                            {tr('পঠিত', 'Mark read')}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Going-Live Checklist (Real state from sandbox/webhooks/balance/messages) */}
              {checklistHidden ? (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => toggleChecklistVisibility(false)}
                    data-testid="going-live-show-btn"
                    className="min-h-[34px] px-3.5 py-1 rounded-xl border border-[#DDD2C1] bg-white text-xs font-semibold text-[#2A3F3A] hover:bg-[#FAF6F0] inline-flex items-center gap-1.5 shadow-2xs cursor-pointer"
                  >
                    <ListChecks className="w-3.5 h-3.5 brand-text" />
                    {tr('Going-Live চেকলিস্ট দেখান', 'Show Going-Live Checklist')}
                  </button>
                </div>
              ) : (
                <div
                  data-testid="going-live-checklist-card"
                  className="card-surface overflow-hidden"
                >
                  <div className="card-header-teal px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="w-8 h-8 rounded-lg icon-tile-teal flex items-center justify-center shrink-0">
                        <ListChecks className="w-4 h-4" />
                      </span>
                      <h2 className="text-base font-bold text-[#1A2E2A]">
                        {tr('Going-Live চেকলিস্ট', 'Going-Live Checklist')}
                      </h2>
                      <span className="marigold-badge px-2.5 py-0.5 rounded-full text-xs font-bold tabular-nums">
                        {formatNumber(goingLiveChecklist.completedCount)}/{formatNumber(goingLiveChecklist.totalCount)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleChecklistVisibility(true)}
                      data-testid="going-live-hide-btn"
                      className="text-xs font-semibold text-[#5C6B66] hover:text-[#1A2E2A] underline cursor-pointer"
                    >
                      {tr('চেকলিস্ট লুকান', 'Hide checklist')}
                    </button>
                  </div>

                  <div className="p-5 space-y-4">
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
                              ? 'bg-[#EEF6F4]/75 border-[#BBDAD3] text-[#0E6B5C]'
                              : 'bg-[#FAF6F0] border-[#E5DACB] text-[#1A2E2A] hover:border-[var(--brand-primary)]/40 hover:bg-[#F6FBF9]'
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
                          {!item.done && <ChevronRight className="w-4 h-4 text-[#5C6B66] shrink-0" />}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Focal Merchant Overview (Bespoke Wallet Hero + Distinct Activity Cards) */}
              {isSingleUser ? (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-5 hero-teal-surface rounded-[16px] p-6 flex flex-col justify-between gap-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white/80">
                        {tr('মোট পাঠানো SMS', 'Total Sent SMS')}
                      </span>
                      <span className="px-2.5 py-0.5 rounded-lg bg-[#E9A426]/20 border border-[#E9A426]/45 text-[#FFE4A8] text-[11px] font-bold">
                        Single-User
                      </span>
                    </div>
                    <div className="text-4xl sm:text-[42px] font-bold tracking-tight tabular-nums text-white">
                      {formatNumber(sentCount)}
                    </div>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleSelectTab('send')}
                        className="min-h-[40px] px-4 py-2 rounded-xl bg-[#E9A426] hover:bg-[#D9951B] text-[#1A2E2A] text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        {tr('SMS পাঠান', 'Send SMS')}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectTab('campaigns')}
                        className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/14 hover:bg-white/22 border border-white/20 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Rocket className="w-3.5 h-3.5" />
                        {tr('ক্যাম্পেইন', 'Campaigns')}
                      </button>
                    </div>
                  </div>

                  <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="card-surface p-5 flex flex-col justify-between gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="w-9 h-9 rounded-xl icon-tile-marigold flex items-center justify-center shrink-0">
                          <History className="w-4 h-4" />
                        </span>
                        <LastKnownBadge />
                      </div>
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-[#5C6B66]">
                          {tr('কিউতে অপেক্ষমাণ', 'Queued')}
                        </div>
                        <div
                          data-testid="customer-pending-count"
                          className="text-2xl sm:text-3xl font-bold text-[#9A5E06] tabular-nums"
                        >
                          {formatNumber(pendingCount)}
                        </div>
                      </div>
                    </div>

                    <div className="card-surface p-5 flex flex-col justify-between gap-3">
                      <span className="w-9 h-9 rounded-xl icon-tile-teal flex items-center justify-center shrink-0">
                        <Globe className="w-4 h-4" />
                      </span>
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-[#5C6B66]">
                          {tr('যুক্ত ওয়েবসাইট', 'Connected Websites')}
                        </div>
                        <div className="text-2xl sm:text-3xl font-bold brand-text tabular-nums">
                          {formatNumber(websites.length)}
                        </div>
                      </div>
                    </div>

                    <div
                      data-testid="dashboard-api-key-status"
                      className="card-surface p-5 flex flex-col justify-between gap-3"
                    >
                      <span className="w-9 h-9 rounded-xl icon-tile-teal flex items-center justify-center shrink-0">
                        <KeyRound className="w-4 h-4" />
                      </span>
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-[#5C6B66]">
                          {tr('API Key অবস্থা', 'API Keys')}
                        </div>
                        <div className="space-y-1 text-xs">
                          <div className="font-semibold text-[#1A2E2A] truncate">
                            {tr('লাইভ:', 'Live:')}{' '}
                            <span className={apiKey ? 'font-mono text-[#0E6B5C]' : 'text-[#5C6B66]'}>
                              {apiKey ? apiKey.maskedKey : tr('তৈরি হয়নি', 'Not created')}
                            </span>
                          </div>
                          <div className="font-semibold text-[#1A2E2A] truncate">
                            {tr('স্যান্ডবক্স:', 'Sandbox:')}{' '}
                            <span className={sandboxKey ? 'font-mono text-[#8A5600]' : 'text-[#5C6B66]'}>
                              {sandboxKey ? sandboxKey.maskedKey : tr('তৈরি হয়নি', 'Not created')}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  {/* Focal Deep Teal Wallet Anchor */}
                  <div className="lg:col-span-5 hero-teal-surface rounded-[16px] p-6 flex flex-col justify-between gap-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-semibold text-white/85">
                        {tr('SMS ব্যালেন্স', 'SMS Balance')}
                      </div>
                      <LastKnownBadge />
                    </div>
                    <div className="space-y-1.5">
                      <div
                        data-testid="customer-sms-balance"
                        className="text-4xl sm:text-[42px] font-bold tracking-tight text-white tabular-nums leading-none"
                      >
                        {formatNumber(user.smsBalance)}
                      </div>
                      <div className="text-xs text-white/80">
                        {tr('বর্তমান প্ল্যান:', 'Current Plan:')}{' '}
                        <span
                          data-no-translate={user.planName ? 'true' : undefined}
                          className="font-bold text-[#FFE4A8]"
                        >
                          {user.planName ?? tr('কোনো প্ল্যান নেই', 'No active plan')}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => handleSelectTab('recharge')}
                        className="min-h-[40px] px-4 py-2 rounded-xl bg-[#E9A426] hover:bg-[#D9951B] text-[#1A2E2A] text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Wallet className="w-3.5 h-3.5" />
                        {tr('রিচার্জ করুন', 'Recharge')}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectTab('plans')}
                        className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/14 hover:bg-white/22 border border-white/20 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                        {tr('প্ল্যান', 'Plans')}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSelectTab('send')}
                        className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/14 hover:bg-white/22 border border-white/20 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Send className="w-3.5 h-3.5" />
                        {tr('SMS পাঠান', 'Send SMS')}
                      </button>
                    </div>
                  </div>

                  {/* Secondary Activity Cards with Distinct Visual Rhythm */}
                  <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="card-surface p-5 flex flex-col justify-between gap-3">
                      <span className="w-9 h-9 rounded-xl icon-tile-teal flex items-center justify-center shrink-0">
                        <Send className="w-4 h-4" />
                      </span>
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-[#5C6B66]">
                          {tr('মোট পাঠানো', 'Total Sent')}
                        </div>
                        <div className="text-2xl sm:text-3xl font-bold text-[#1A2E2A] tabular-nums">
                          {formatNumber(sentCount)}
                        </div>
                      </div>
                    </div>

                    <div className="card-surface p-5 flex flex-col justify-between gap-3">
                      <div className="flex items-center justify-between gap-1">
                        <span className="w-9 h-9 rounded-xl icon-tile-marigold flex items-center justify-center shrink-0">
                          <History className="w-4 h-4" />
                        </span>
                        <LastKnownBadge />
                      </div>
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-[#5C6B66]">
                          {tr('কিউতে অপেক্ষমাণ', 'Queued')}
                        </div>
                        <div
                          data-testid="customer-pending-count"
                          className="text-2xl sm:text-3xl font-bold text-[#9A5E06] tabular-nums"
                        >
                          {formatNumber(pendingCount)}
                        </div>
                      </div>
                    </div>

                    <div className="card-surface p-5 flex flex-col justify-between gap-3">
                      <span className="w-9 h-9 rounded-xl icon-tile-teal flex items-center justify-center shrink-0">
                        <CreditCard className="w-4 h-4" />
                      </span>
                      <div className="space-y-1">
                        <div className="text-xs font-semibold text-[#5C6B66]">
                          {tr('বর্তমান প্ল্যান', 'Current Plan')}
                        </div>
                        <div
                          data-no-translate={user.planName ? 'true' : undefined}
                          className="text-base sm:text-lg font-bold text-[#1A2E2A] truncate"
                        >
                          {user.planName ?? tr('কোনো প্ল্যান নেই', 'No active plan')}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Daily Usage & Limits Card (Provider mode) */}
              {!isSingleUser && abuseStatus && (
                <div className="card-surface overflow-hidden">
                  <div className="card-header-marigold px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-bold text-[#1A2E2A]">
                      {tr('আজকের প্রেরণ ব্যবহার ও সীমা', "Today's Sending Usage & Limits")}
                    </h2>
                    {abuseStatus.unlimited && (
                      <span className="marigold-badge px-2.5 py-0.5 rounded-full text-xs font-bold">
                        {tr('সীমাহীন সীমা সক্রিয়', 'Unlimited Quota Active')}
                      </span>
                    )}
                  </div>
                  <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs tabular-nums">
                    <div className="rounded-xl bg-[#FAF6F0] p-3.5 border border-[#E6DDD0] flex items-center justify-between">
                      <span className="text-[#5C6B66] font-medium">
                        {tr('সাধারণ ও ক্যাম্পেইন (আজ)', 'General & Campaigns (Today)')}
                      </span>
                      <strong className="text-[#1A2E2A] text-sm">
                        {formatNumber(abuseStatus.usage.usedCampaignPartsToday)} /{' '}
                        {abuseStatus.limits.maxCampaignPartsPerDay !== null
                          ? formatNumber(abuseStatus.limits.maxCampaignPartsPerDay)
                          : tr('সীমাহীন', 'Unlimited')}
                      </strong>
                    </div>
                    <div className="rounded-xl bg-[#FAF6F0] p-3.5 border border-[#E6DDD0] flex items-center justify-between">
                      <span className="text-[#5C6B66] font-medium">
                        {tr('OTP ও জরুরি অ্যালার্ট (আজ)', 'OTP & Urgent Alerts (Today)')}
                      </span>
                      <strong className="text-[#0E6B5C] text-sm">
                        {formatNumber(abuseStatus.usage.usedOtpPartsToday)} /{' '}
                        {abuseStatus.limits.maxOtpPartsPerDay !== null
                          ? formatNumber(abuseStatus.limits.maxOtpPartsPerDay)
                          : tr('সীমাহীন', 'Unlimited')}
                      </strong>
                    </div>
                  </div>
                </div>
              )}

              {/* Own Delivery Intelligence Summary (Shown for both Customer & Single-User Owner) */}
              <div
                data-testid="merchant-delivery-intelligence-card"
                className="card-surface overflow-hidden"
              >
                <div className="card-header-ivory px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <span className="w-8 h-8 rounded-lg icon-tile-teal flex items-center justify-center shrink-0">
                      <Activity className="w-4 h-4" />
                    </span>
                    <h2 className="text-base font-bold text-[#1A2E2A]">
                      {tr('নিজস্ব ডেলিভারি বিশ্লেষণ', 'Delivery Intelligence')}
                    </h2>
                  </div>
                  <div className="inline-flex rounded-xl bg-white p-1 border border-[#E6DDD0]">
                    {(
                      [
                        { id: 'today', label: tr('আজ', 'Today') },
                        { id: '7d', label: tr('৭ দিন', '7 Days') },
                        { id: '30d', label: tr('৩০ দিন', '30 Days') },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setOwnIntelRange(opt.id)}
                        className={`min-h-[30px] px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                          ownIntelRange === opt.id
                            ? 'brand-bg text-white'
                            : 'text-[#5C6B66] hover:text-[#1A2E2A]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="p-5">
                  {ownDeliveryIntel.totalMessages === 0 ? (
                    <p className="text-xs text-[#5C6B66]">
                      {tr(
                        'নির্বাচিত সময়কালে কোনো SMS ইতিহাস নেই।',
                        'No SMS history recorded in the selected period.'
                      )}
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                      <div className="rounded-xl bg-[#FAF6F0] p-4 border border-[#E6DDD0] space-y-1 tabular-nums">
                        <div className="text-[#5C6B66] font-medium">
                          {tr('ডেলিভারি সাফল্যের হার', 'Delivery Success Rate')}
                        </div>
                        <div className="text-2xl font-bold brand-text">
                          {ownDeliveryIntel.lowData || ownDeliveryIntel.deliveryRatePct === null
                            ? tr('তথ্য কম (< ২০)', 'Low data (< 20)')
                            : `${formatNumber(ownDeliveryIntel.deliveryRatePct)}%`}
                        </div>
                        <div className="text-[#5C6B66]">
                          {tr('সফল:', 'Succeeded:')}{' '}
                          <strong className="text-[#1A2E2A]">{formatNumber(ownDeliveryIntel.sentAndDeliveredCount)}</strong> ·{' '}
                          {tr('ব্যর্থ:', 'Failed:')}{' '}
                          <strong className="text-[#B42318]">{formatNumber(ownDeliveryIntel.failedCount)}</strong>
                        </div>
                      </div>

                      <div className="rounded-xl bg-[#FAF6F0] p-4 border border-[#E6DDD0] space-y-1.5">
                        <div className="text-[#5C6B66] font-medium">
                          {tr('বার্তার ধরন অনুযায়ী', 'By Message Type')}
                        </div>
                        {ownDeliveryIntel.byMessageType.map((t) => (
                          <div key={t.key} className="flex justify-between tabular-nums">
                            <span className="font-semibold text-[#1A2E2A]">
                              {language === 'en' ? getMessageTypeLabelEn(t.key, t.label) : t.label}
                            </span>
                            <span className="text-[#5C6B66]">
                              {formatNumber(t.sentAndDelivered)}/{formatNumber(t.total)}
                            </span>
                          </div>
                        ))}
                      </div>

                      <div className="rounded-xl bg-[#FAF6F0] p-4 border border-[#E6DDD0] space-y-1.5">
                        <div className="text-[#5C6B66] font-medium">
                          {tr('প্রধান ব্যর্থতার কারণ', 'Top Failure Reasons')}
                        </div>
                        {ownDeliveryIntel.failureBreakdown.length === 0 ? (
                          <div className="text-[#0E6B5C] font-semibold">
                            {tr('কোনো ব্যর্থতা নেই', 'No failures')}
                          </div>
                        ) : (
                          ownDeliveryIntel.failureBreakdown.slice(0, 3).map((f) => (
                            <div key={f.category} className="flex justify-between tabular-nums">
                              <span className="text-[#1A2E2A] truncate">
                                {language === 'en'
                                  ? FAILURE_CATEGORY_LABELS_EN[f.category]
                                  : f.labelBn}
                              </span>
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
              </div>

              {/* Quick Actions */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {!isSingleUser ? (
                  <button
                    type="button"
                    onClick={() => handleSelectTab('recharge')}
                    className="card-surface p-5 text-left cursor-pointer space-y-3"
                  >
                    <span className="w-10 h-10 rounded-xl icon-tile-marigold flex items-center justify-center">
                      <Wallet className="w-5 h-5" />
                    </span>
                    <div className="space-y-1">
                      <div className="text-sm font-bold text-[#1A2E2A]">
                        {tr('SMS রিচার্জ', 'SMS Recharge')}
                      </div>
                      <div className="text-xs text-[#5C6B66]">
                        {tr('কাস্টম টপ-আপ বা রিচার্জ প্যাকেজ কিনুন', 'Buy custom top-up or recharge packages')}
                      </div>
                    </div>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleSelectTab('campaigns')}
                    className="card-surface p-5 text-left cursor-pointer space-y-3"
                  >
                    <span className="w-10 h-10 rounded-xl icon-tile-marigold flex items-center justify-center">
                      <Rocket className="w-5 h-5" />
                    </span>
                    <div className="space-y-1">
                      <div className="text-sm font-bold text-[#1A2E2A]">
                        {tr('বাল্ক ক্যাম্পেইন', 'Bulk Campaigns')}
                      </div>
                      <div className="text-xs text-[#5C6B66]">
                        {tr(
                          'একাধিক গ্রাহককে একসাথে SMS পাঠান',
                          'Send SMS campaigns to multiple recipients'
                        )}
                      </div>
                    </div>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => handleSelectTab('apikey')}
                  data-testid="dashboard-apikey-card"
                  className="card-surface p-5 text-left cursor-pointer space-y-3"
                >
                  <span className="w-10 h-10 rounded-xl icon-tile-teal flex items-center justify-center">
                    <KeyRound className="w-5 h-5" />
                  </span>
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-[#1A2E2A]">
                      {tr('API Key ও স্যান্ডবক্স', 'API Keys & Sandbox')}
                    </div>
                    <div className="text-xs text-[#5C6B66] space-y-0.5">
                      <div className="truncate">
                        {tr('লাইভ Key:', 'Live Key:')}{' '}
                        <span className={apiKey ? 'font-mono font-semibold text-[#0E6B5C]' : ''}>
                          {apiKey ? apiKey.maskedKey : tr('তৈরি হয়নি', 'Not created')}
                        </span>
                      </div>
                      <div className="truncate">
                        {tr('স্যান্ডবক্স Key:', 'Sandbox Key:')}{' '}
                        <span className={sandboxKey ? 'font-mono font-semibold text-[#8A5600]' : ''}>
                          {sandboxKey ? sandboxKey.maskedKey : tr('তৈরি হয়নি', 'Not created')}
                        </span>
                      </div>
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectTab('websites')}
                  className="card-surface p-5 text-left cursor-pointer space-y-3"
                >
                  <span className="w-10 h-10 rounded-xl icon-tile-teal flex items-center justify-center">
                    <Globe className="w-5 h-5" />
                  </span>
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-[#1A2E2A]">
                      {tr('ওয়েবসাইট', 'Websites')}
                    </div>
                    <div className="text-xs text-[#5C6B66] tabular-nums">
                      {tr(
                        `যুক্ত ওয়েবসাইট: ${formatNumber(websites.length)}টি`,
                        `Connected Websites: ${formatNumber(websites.length)}`
                      )}
                    </div>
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
              onGoToRecharge={() => handleSelectTab(isSingleUser ? 'dashboard' : 'recharge')}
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
              onNotifyToast={onNotifyToast}
              onClearReturnRef={() => {
                setReturnRef(null);
                window.history.replaceState({}, '', window.location.pathname);
              }}
              preselectedPlanId={preselectedPlanId}
              onClearPreselectedPlan={() => {
                setPreselectedPlanId(null);
                if (onClearInitialPlan) {
                  onClearInitialPlan();
                } else {
                  const params = new URLSearchParams(window.location.search);
                  if (params.has('plan')) {
                    params.delete('plan');
                    const qs = params.toString();
                    window.history.replaceState(
                      {},
                      '',
                      window.location.pathname + (qs ? `?${qs}` : '')
                    );
                  }
                }
              }}
            />
          )}

          {activeTab === 'recharge' && !isSingleUser && (
            <CustomerRecharge
              user={user}
              paymentSettings={paymentSettings}
              packages={rechargePackages}
              purchases={purchases}
              returnReference={returnRef}
              onNotifyToast={onNotifyToast}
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
              loading={sandboxMessagesLoading}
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
            <CustomerHistoryReports
              messages={messages}
              onGoToSendSms={() => handleSelectTab('send')}
            />
          )}

          {activeTab === 'ledger' && !isSingleUser && (
            <CustomerLedger
              currentBalance={user.smsBalance}
              ledger={ledger}
              purchases={purchases}
              onGoToPlans={() => handleSelectTab('recharge')}
            />
          )}

          {activeTab === 'notifications' && (
            <CustomerNotifications
              notifications={allNotifications}
              onMarkRead={handleMarkNotificationRead}
              onMarkAllRead={handleMarkAllNotificationsRead}
              onNavigateTab={handleSelectTab}
            />
          )}

          {activeTab === 'support' && !isSingleUser && (
            <CustomerSupport
              tickets={supportTickets}
              sendingSuspended={Boolean(abuseStatus?.sendingSuspended)}
            />
          )}

          {activeTab === 'settings' && (
            <div className="space-y-6 max-w-2xl">
              <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
                {tr('অ্যাকাউন্ট সেটিংস', 'Account Settings')}
              </h1>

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
                className="card-surface overflow-hidden"
              >
                <div className="card-header-teal px-5 sm:px-6 py-4">
                  <h2 className="text-base font-bold text-[#1A2E2A]">
                    {tr('প্রোফাইল তথ্য', 'Profile Information')}
                  </h2>
                </div>
                <div className="p-5 sm:p-6 space-y-4">
                  <div className="space-y-1.5">
                    <label htmlFor="settings-name" className="block text-sm font-medium text-[#2A3A35]">
                      {tr('আপনার নাম', 'Your Name')}
                    </label>
                    <input
                      id="settings-name"
                      type="text"
                      value={profileName}
                      onChange={(e) => {
                        setProfileName(e.target.value);
                        setSettingsMsg(null);
                      }}
                      maxLength={100}
                      required
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-white border border-[#D8D1C5] text-sm text-[#1A2421] focus:outline-none focus:border-[var(--brand-primary)]"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-sm font-medium text-[#2A3A35]">
                      {tr('ইমেইল', 'Email')}
                    </label>
                    <input
                      type="email"
                      value={user.email}
                      readOnly
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#E8E2D9] text-sm text-[#5C6B66]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={nameSaving}
                    className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
                  >
                    {nameSaving
                      ? tr('সংরক্ষণ হচ্ছে...', 'Saving...')
                      : tr('নাম সংরক্ষণ করুন', 'Save Name')}
                  </button>
                </div>
              </form>

              <div className="card-surface overflow-hidden">
                <div className="card-header-marigold px-5 sm:px-6 py-4">
                  <h2 className="text-base font-bold text-[#1A2E2A]">
                    {tr('থিম, ভাষা ও সহজ ব্যবহার', 'Appearance, Language & Accessibility')}
                  </h2>
                </div>
                <div className="p-5 sm:p-6">
                  <AppearanceAccessibilityPanel />
                </div>
              </div>

              <AccountSecurityPanel
                portal="merchant"
                userEmail={user.email}
                pendingEmailChange={user.pendingEmailChange ?? null}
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
        aria-label={tr('মোবাইল নেভিগেশন', 'Mobile Navigation')}
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 min-h-[62px] py-1.5 bg-white/95 dark:!bg-[#071714]/95 backdrop-blur-md border-t border-[#E6DDD0] dark:border-[#24544B] shadow-[0_-4px_16px_rgba(26,46,42,0.06)] dark:shadow-[0_-6px_24px_rgba(0,0,0,0.48)] grid grid-cols-5 items-center"
      >
        {mobilePrimaryTabs.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              data-active={active ? 'true' : 'false'}
              onClick={() => handleSelectTab(item.id)}
              className={`min-h-[52px] px-1 flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
                active ? 'brand-text' : 'text-[#5C6B66]'
              }`}
            >
              <span
                className={`px-3 py-1 rounded-full transition-colors ${
                  active ? 'brand-soft-bg' : ''
                }`}
              >
                <Icon className="w-5 h-5 shrink-0" />
              </span>
              <span className="mobile-nav-label">{item.label}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setMoreSheetOpen(true)}
          data-active={
            !mobilePrimaryTabs.some((p) => p.id === activeTab) &&
            mobileMoreTabs.some((t) => t.id === activeTab)
              ? 'true'
              : 'false'
          }
          className={`min-h-[52px] px-1 flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
            !mobilePrimaryTabs.some((p) => p.id === activeTab) &&
            mobileMoreTabs.some((t) => t.id === activeTab)
              ? 'brand-text'
              : 'text-[#5C6B66]'
          }`}
        >
          <span
            className={`px-3 py-1 rounded-full transition-colors ${
              !mobilePrimaryTabs.some((p) => p.id === activeTab) &&
              mobileMoreTabs.some((t) => t.id === activeTab)
                ? 'brand-soft-bg'
                : ''
            }`}
          >
            <MoreHorizontal className="w-5 h-5 shrink-0" />
          </span>
          <span className="mobile-nav-label">{tr('আরও', 'More')}</span>
        </button>
      </nav>

      {/* Mobile "More" Bottom Sheet */}
      {moreSheetOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 bg-[#10231F]/45 dark:bg-[#04110E]/70 flex items-end"
          role="dialog"
          aria-modal="true"
          aria-label={tr('অতিরিক্ত মেনু', 'More Menu')}
          onClick={(e) => {
            if (e.target === e.currentTarget) setMoreSheetOpen(false);
          }}
        >
          <div className="w-full max-h-[82vh] overflow-y-auto bg-white dark:!bg-[#1A3B35] border-t border-transparent dark:border-[#24544B] rounded-t-[20px] p-4 pb-6 space-y-2">
            <div className="flex items-center justify-between pb-2 border-b border-[#F0EAE1]">
              <span className="font-bold text-base text-[#122622]">
                {tr('আরও অপশন', 'More Options')}
              </span>
              <button
                type="button"
                onClick={() => setMoreSheetOpen(false)}
                aria-label={tr('বন্ধ করুন', 'Close')}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#5A6A65] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {mobileMoreTabs.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  data-active={active ? 'true' : 'false'}
                  onClick={() => handleSelectTab(item.id)}
                  className={`w-full min-h-[48px] px-4 py-3 rounded-xl flex items-center justify-between gap-3 text-sm font-semibold cursor-pointer ${
                    active ? 'brand-soft-bg brand-text' : 'text-[#1A2421] hover:bg-[#FAF6F0]'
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
              <span>{tr('হোম পেজে ফিরুন', 'Back to Home')}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
