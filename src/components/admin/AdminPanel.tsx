import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  ClipboardList,
  Clock,
  CreditCard,
  HardDriveDownload,
  LayoutDashboard,
  LifeBuoy,
  ListChecks,
  Lock,
  LogOut,
  MoreHorizontal,
  Palette,
  Radio,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  TrendingUp,
  UserCog,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { DEFAULT_SIM_ALERT_SETTINGS } from '../../config/appConfig';
import {
  evaluateOwnerAlertsApi,
  logoutAccount,
  logoutAllDevicesApi,
  savePublicContactSettings,
  seedInitialAdminDataIfEmpty,
  sendPortalPasswordResetEmail,
  subscribeAdminAudits,
  subscribeAdminSupportTickets,
  subscribeAllCampaignsForAdmin,
  subscribeAllMessagesForAdmin,
  subscribeAllPendingMessages,
  subscribeAllPurchasesForAdmin,
  subscribeAllUsers,
  subscribeEditionAudits,
  subscribeGatewayAlerts,
  subscribeGatewayCommands,
  subscribeGatewayDevices,
  subscribeLicenceAudits,
  subscribeLicences,
  subscribeOwnerAlertRules,
  subscribeOwnerAlerts,
  subscribePaymentAudits,
  subscribeSimAlertSettings,
  subscribeSimStock,
  subscribeWebhookRejections,
  type PortalSessionStatus,
} from '../../services/firestoreService';
import {
  fetchTenantLicenceStatusApi,
  type TenantLicenceStatusResponse,
} from '../../services/prompt13Service';
import type {
  AdminActorSession,
  AdminAuditRecord,
  CampaignRecord,
  EditionAuditRecord,
  GatewayAlertRecord,
  GatewayDeviceRecord,
  GatewayRemoteCommandRecord,
  LicenceAuditRecord,
  LicenceRecord,
  OwnerAlertRecord,
  OwnerAlertRuleSettings,
  OwnerAlertTargetTab,
  PaymentAuditRecord,
  PlanRecord,
  PublicSettings,
  PublicSiteContent,
  PurchaseRecord,
  SimAlertSettings,
  SimStockEntry,
  SmsMessageRecord,
  SupportTicketRecord,
  UserProfile,
  WebhookRejectionRecord,
} from '../../types/models';
import { getTodayDateKey, isDeviceOnline } from '../../utils/gatewayRules';
import type { AdminTabId } from '../../utils/portalRules';
import { getLicenceStatusLabelBn } from '../../utils/prompt04Rules';
import {
  canActorAccessTab,
  createOwnerActorSession,
  getFirstAllowedAdminTab,
  sanitizeStaffPermissions,
  STAFF_ROLE_LABELS_BN,
} from '../../utils/prompt09Rules';
import { computeSimStockSummary, formatDateTime, formatNumber } from '../../utils/smsUtils';
import { AccountSecurityPanel } from '../AccountSecurityPanel';
import { useBrand } from '../BrandContext';
import { BrandWordmark } from '../BrandWordmark';
import { Modal } from '../Modal';
import { LastKnownBadge, OfflineBanner, useOffline } from '../OfflineContext';
import { AppearanceAccessibilityPanel, QuickThemeLangControls } from '../PreferenceControls';
import { usePreferences } from '../PreferencesContext';
import { PWAInstallBanner } from '../PWAInstallBanner';
import { AdminAbuseControl } from './AdminAbuseControl';
import { AdminAlerts } from './AdminAlerts';
import { AdminAudits } from './AdminAudits';
import { AdminBackupRestore } from './AdminBackupRestore';
import { AdminBranding } from './AdminBranding';
import { AdminCustomers } from './AdminCustomers';
import { AdminGatewayPhone } from './AdminGatewayPhone';
import { AdminHealthStatus } from './AdminHealthStatus';
import { AdminLaunchChecklist } from './AdminLaunchChecklist';
import { AdminLicences } from './AdminLicences';
import { AdminPayments } from './AdminPayments';
import { AdminPlansEditor } from './AdminPlansEditor';
import { AdminProfit } from './AdminProfit';
import { AdminProviders } from './AdminProviders';
import { AdminReports } from './AdminReports';
import { AdminSecuritySettings } from './AdminSecuritySettings';
import { AdminSetupGuide } from './AdminSetupGuide';
import { AdminSimStock } from './AdminSimStock';
import { AdminStaff } from './AdminStaff';
import { AdminSupport } from './AdminSupport';

interface AdminPanelProps {
  adminUser: UserProfile;
  portalSession?: PortalSessionStatus | null;
  plans: PlanRecord[];
  plansLoading: boolean;
  publicSettings: PublicSettings;
  publicSiteContent: PublicSiteContent;
  initialTab?: AdminTabId;
  loginSecurityNotice?: string | null;
  onDismissLoginSecurityNotice?: () => void;
  onNavigateTab?: (tab: AdminTabId) => void;
  onAfterSignOut: () => void;
}

export function AdminPanel({
  adminUser,
  portalSession = null,
  plans,
  plansLoading,
  publicSettings,
  publicSiteContent,
  initialTab = 'dashboard',
  loginSecurityNotice = null,
  onDismissLoginSecurityNotice,
  onNavigateTab,
  onAfterSignOut,
}: AdminPanelProps) {
  const { branding, edition, tenantId } = useBrand();
  const { tr } = usePreferences();
  const { isOnline, reconnectTick, markSynced, getBlockedMessage, clearPortalOfflineData } =
    useOffline();
  const isSingleUser = edition.mode === 'single_user';
  const effectiveTenantId = portalSession?.tenantId ?? tenantId ?? null;

  const actorSession: AdminActorSession = useMemo(() => {
    if (
      portalSession &&
      portalSession.isStaff &&
      !portalSession.isOwner &&
      !portalSession.isTenantOwner
    ) {
      return {
        isOwner: false,
        isStaff: true,
        staffId: portalSession.staffId ?? adminUser.uid,
        staffName: portalSession.staffName ?? adminUser.name,
        staffRole: portalSession.staffRole ?? 'custom',
        permissions: sanitizeStaffPermissions(portalSession.staffPermissions),
        tenantId: effectiveTenantId,
      };
    }
    return {
      ...createOwnerActorSession(),
      tenantId: effectiveTenantId,
    };
  }, [portalSession, adminUser.uid, adminUser.name, effectiveTenantId]);

  const roleBadgeLabel = actorSession.isOwner
    ? effectiveTenantId
      ? 'প্রোভাইডার মালিক'
      : 'মালিক · সুপার অ্যাডমিন'
    : STAFF_ROLE_LABELS_BN[actorSession.staffRole ?? 'custom'];

  const sanitizeAdminTab = (candidate: AdminTabId): AdminTabId => {
    const blockedInSingleUser =
      isSingleUser &&
      (candidate === 'customers' ||
        candidate === 'plans' ||
        candidate === 'payments' ||
        candidate === 'abuse' ||
        candidate === 'support');
    if (blockedInSingleUser || !canActorAccessTab(actorSession, candidate)) {
      return getFirstAllowedAdminTab(actorSession, isSingleUser);
    }
    return candidate;
  };

  const [activeTab, setActiveTab] = useState<AdminTabId>(() => sanitizeAdminTab(initialTab));
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);

  const showToast = (msg: string, type: 'success' | 'error' = 'success') => {
    setToast({ msg, type });
  };

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [allMessages, setAllMessages] = useState<SmsMessageRecord[]>([]);
  const [pendingMessages, setPendingMessages] = useState<SmsMessageRecord[]>([]);
  const [simStockEntries, setSimStockEntries] = useState<SimStockEntry[]>([]);
  const [gatewayDevices, setGatewayDevices] = useState<GatewayDeviceRecord[]>([]);
  const [gatewayAlerts, setGatewayAlerts] = useState<GatewayAlertRecord[]>([]);
  const [gatewayCommands, setGatewayCommands] = useState<GatewayRemoteCommandRecord[]>([]);
  const [allPurchases, setAllPurchases] = useState<PurchaseRecord[]>([]);
  const [paymentAudits, setPaymentAudits] = useState<PaymentAuditRecord[]>([]);
  const [webhookRejections, setWebhookRejections] = useState<WebhookRejectionRecord[]>([]);
  const [licences, setLicences] = useState<LicenceRecord[]>([]);
  const [licenceAudits, setLicenceAudits] = useState<LicenceAuditRecord[]>([]);
  const [editionAudits, setEditionAudits] = useState<EditionAuditRecord[]>([]);
  const [simAlerts, setSimAlerts] = useState<SimAlertSettings>({
    ...DEFAULT_SIM_ALERT_SETTINGS,
  });

  const [ownerAlerts, setOwnerAlerts] = useState<OwnerAlertRecord[]>([]);
  const [ownerAlertRules, setOwnerAlertRules] = useState<OwnerAlertRuleSettings>({
    offlineMinutesThreshold: 15,
    failureSpikePerHourThreshold: 20,
    licenceExpiryWarningDays: 7,
    updatedAt: null,
  });
  const [adminAudits, setAdminAudits] = useState<AdminAuditRecord[]>([]);
  const [allCampaigns, setAllCampaigns] = useState<CampaignRecord[]>([]);
  const [supportTickets, setSupportTickets] = useState<SupportTicketRecord[]>([]);
  const [inspectCustomerId, setInspectCustomerId] = useState<string | null>(null);
  const [tenantLicenceStatus, setTenantLicenceStatus] =
    useState<TenantLicenceStatusResponse | null>(null);
  const [lifecycleBannerDismissed, setLifecycleBannerDismissed] = useState(false);

  const refreshTenantLicence = useCallback(() => {
    if (!effectiveTenantId || !actorSession.isOwner) return;
    void fetchTenantLicenceStatusApi()
      .then((res) => setTenantLicenceStatus(res))
      .catch(() => {});
  }, [effectiveTenantId, actorSession.isOwner]);

  // Footer contact settings popup
  const [contactModalOpen, setContactModalOpen] = useState(false);
  const [contactPhone, setContactPhone] = useState(publicSettings.contactPhone);
  const [contactEmail, setContactEmail] = useState(publicSettings.contactEmail);
  const [contactAddress, setContactAddress] = useState(publicSettings.contactAddress);
  const [contactSaving, setContactSaving] = useState(false);
  const [contactNotice, setContactNotice] = useState<string | null>(null);

  // Admin Security & Session Modal
  const [securityModalOpen, setSecurityModalOpen] = useState(false);
  const [securityNotice, setSecurityNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [securityBusy, setSecurityBusy] = useState(false);

  // Appearance & Accessibility Modal
  const [appearanceModalOpen, setAppearanceModalOpen] = useState(false);

  useEffect(() => {
    setActiveTab(sanitizeAdminTab(initialTab));
  }, [initialTab, isSingleUser, actorSession]);

  useEffect(() => {
    sessionStorage.setItem('sendx_admin_tab', activeTab);
  }, [activeTab]);

  useEffect(() => {
    const safe = sanitizeAdminTab(activeTab);
    if (safe !== activeTab) {
      setActiveTab(safe);
      onNavigateTab?.(safe);
    }
  }, [isSingleUser, activeTab, actorSession, onNavigateTab]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (actorSession.isOwner && !effectiveTenantId) {
      void seedInitialAdminDataIfEmpty();
    }
    if (actorSession.isOwner) {
      void evaluateOwnerAlertsApi().catch(() => {});
      if (effectiveTenantId) {
        void fetchTenantLicenceStatusApi()
          .then((res) => setTenantLicenceStatus(res))
          .catch(() => {});
      } else {
        setTenantLicenceStatus(null);
      }
    }

    const unsubs: Array<() => void> = [
      subscribeAllUsers((items) => {
        setAllUsers(items);
        markSynced();
      }, effectiveTenantId),
      subscribeAllMessagesForAdmin((items) => {
        setAllMessages(items);
        markSynced();
      }, effectiveTenantId),
      subscribeAllPendingMessages((items) => {
        setPendingMessages(items);
        markSynced();
      }, effectiveTenantId),
      subscribeSimStock((items) => {
        setSimStockEntries(items);
        markSynced();
      }, effectiveTenantId),
      subscribeGatewayDevices((items) => {
        setGatewayDevices(items);
        markSynced();
      }, effectiveTenantId),
      subscribeGatewayAlerts(setGatewayAlerts, effectiveTenantId),
      subscribeGatewayCommands(setGatewayCommands, effectiveTenantId),
      subscribeSimAlertSettings(setSimAlerts, effectiveTenantId),
      subscribeAllPurchasesForAdmin(setAllPurchases, effectiveTenantId),
      subscribeOwnerAlerts(setOwnerAlerts, effectiveTenantId),
      subscribeAllCampaignsForAdmin(setAllCampaigns, effectiveTenantId),
      subscribeAdminSupportTickets(setSupportTickets, effectiveTenantId),
    ];

    if (actorSession.isOwner) {
      unsubs.push(
        subscribePaymentAudits(setPaymentAudits, effectiveTenantId),
        subscribeWebhookRejections(setWebhookRejections, effectiveTenantId),
        subscribeEditionAudits(setEditionAudits, effectiveTenantId),
        subscribeOwnerAlertRules(setOwnerAlertRules, effectiveTenantId),
        subscribeAdminAudits(setAdminAudits, effectiveTenantId)
      );
      if (!effectiveTenantId) {
        unsubs.push(
          subscribeLicences(setLicences),
          subscribeLicenceAudits(setLicenceAudits)
        );
      }
    }

    return () => {
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {
          // ignore
        }
      }
    };
  }, [adminUser.uid, actorSession.isOwner, effectiveTenantId, markSynced]);

  useEffect(() => {
    if (reconnectTick === 0 || !actorSession.isOwner) return;
    void evaluateOwnerAlertsApi()
      .then(() => markSynced())
      .catch(() => {});
  }, [reconnectTick, actorSession.isOwner, markSynced]);

  useEffect(() => {
    if (contactModalOpen) {
      setContactPhone(publicSettings.contactPhone);
      setContactEmail(publicSettings.contactEmail);
      setContactAddress(publicSettings.contactAddress);
      setContactNotice(null);
    }
  }, [contactModalOpen, publicSettings]);

  const customers = allUsers.filter((u) => u.role === 'customer');
  const totalSmsSold = customers.reduce((sum, c) => sum + (c.totalCreditsGiven || 0), 0);
  const totalPendingParts = pendingMessages.reduce((sum, m) => sum + (m.parts || 0), 0);
  const simSummary = computeSimStockSummary(simStockEntries, totalSmsSold, simAlerts);

  const activeDevices = gatewayDevices.filter((d) => d.status === 'active');
  const onlineDevices = activeDevices.filter((d) => {
    const ms =
      d.lastSeenAt && typeof d.lastSeenAt.toMillis === 'function' ? d.lastSeenAt.toMillis() : null;
    return isDeviceOnline(d.status, ms, nowMs);
  });
  const reportedPhoneBundle = activeDevices.reduce(
    (sum, d) => sum + (d.sims ?? []).reduce((s, sim) => s + (sim.bundleRemaining || 0), 0),
    0
  );
  const hasReportedPhoneSims = activeDevices.some((d) => (d.sims ?? []).length > 0);
  const effectiveSimRemaining = hasReportedPhoneSims ? reportedPhoneBundle : simSummary.remaining;
  const lowBundleDevices = activeDevices.filter(
    (d) => d.lastAlertLevel && d.lastAlertLevel !== 'ok'
  );

  const todayStats = useMemo(() => {
    const todayKey = getTodayDateKey(new Date(nowMs));
    let sent = 0;
    let delivered = 0;
    let failed = 0;
    for (const m of allMessages) {
      const ms =
        m.createdAt && typeof m.createdAt.toMillis === 'function' ? m.createdAt.toMillis() : null;
      if (!ms) continue;
      if (getTodayDateKey(new Date(ms)) !== todayKey) continue;
      if (m.status === 'sent') sent += 1;
      else if (m.status === 'delivered') delivered += 1;
      else if (m.status === 'failed') failed += 1;
    }
    return { sent: sent + delivered, delivered, failed };
  }, [allMessages, nowMs]);

  const boundLicenceDevice = activeDevices.find((d) => Boolean(d.licenceId)) ?? null;
  const activeOwnerAlerts = ownerAlerts.filter((a) => a.status === 'active');
  const unreadOwnerAlertsCount = activeOwnerAlerts.filter((a) => !a.isRead).length;
  const pendingApprovalCount = allCampaigns.filter(
    (c) => c.status === 'pending_approval' || c.status === 'reduced_pending_confirm'
  ).length;
  const unreadTicketsCount = supportTickets.filter((t) => t.unreadByAdmin).length;

  const allCandidateSidebarItems: {
    id: AdminTabId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badgeCount?: number;
  }[] = isSingleUser
    ? [
        { id: 'dashboard', label: 'ড্যাশবোর্ড', icon: LayoutDashboard },
        { id: 'alerts', label: 'অ্যালার্ট', icon: Bell, badgeCount: unreadOwnerAlertsCount },
        { id: 'gateway', label: 'গেটওয়ে ফোন', icon: Radio },
        { id: 'profit', label: 'খরচের হিসাব', icon: TrendingUp },
        { id: 'reports', label: 'রিপোর্ট', icon: BarChart3 },
        { id: 'simstock', label: 'SIM স্টক', icon: Smartphone },
        { id: 'queue', label: 'SMS কিউ', icon: ListChecks },
        { id: 'providers', label: 'প্রোভাইডার', icon: Building2 },
        { id: 'licences', label: 'লাইসেন্স', icon: ShieldCheck },
        { id: 'branding', label: 'ব্র্যান্ডিং ও CMS', icon: Palette },
        { id: 'staff', label: 'স্টাফ ও অনুমতি', icon: UserCog },
        { id: 'security', label: 'নিরাপত্তা ও ডোমেইন', icon: Shield },
        { id: 'backup', label: 'ব্যাকআপ ও রিস্টোর', icon: HardDriveDownload },
        { id: 'health', label: 'সিস্টেম হেলথ', icon: Activity },
        { id: 'audits', label: 'অডিট লগ', icon: ClipboardList },
        { id: 'guide', label: 'সেটআপ গাইড', icon: BookOpen },
      ]
    : [
        { id: 'dashboard', label: 'ড্যাশবোর্ড', icon: LayoutDashboard },
        { id: 'alerts', label: 'অ্যালার্ট', icon: Bell, badgeCount: unreadOwnerAlertsCount },
        { id: 'gateway', label: 'গেটওয়ে ফোন', icon: Radio },
        { id: 'payments', label: 'পেমেন্ট সেটিংস', icon: Wallet },
        { id: 'profit', label: 'লাভের হিসাব', icon: TrendingUp },
        { id: 'reports', label: 'রিপোর্ট', icon: BarChart3 },
        { id: 'customers', label: 'গ্রাহক তালিকা', icon: Users },
        {
          id: 'abuse',
          label: 'সুরক্ষা ও অনুমোদন',
          icon: ShieldAlert,
          badgeCount: pendingApprovalCount,
        },
        {
          id: 'support',
          label: 'সাপোর্ট',
          icon: LifeBuoy,
          badgeCount: unreadTicketsCount,
        },
        { id: 'plans', label: 'প্ল্যান সম্পাদনা', icon: CreditCard },
        { id: 'simstock', label: 'SIM স্টক', icon: Smartphone },
        { id: 'queue', label: 'SMS কিউ', icon: ListChecks },
        { id: 'providers', label: 'প্রোভাইডার', icon: Building2 },
        { id: 'licences', label: 'লাইসেন্স', icon: ShieldCheck },
        { id: 'branding', label: 'ব্র্যান্ডিং ও CMS', icon: Palette },
        { id: 'staff', label: 'স্টাফ ও অনুমতি', icon: UserCog },
        { id: 'security', label: 'নিরাপত্তা ও ডোমেইন', icon: Shield },
        { id: 'backup', label: 'ব্যাকআপ ও রিস্টোর', icon: HardDriveDownload },
        { id: 'health', label: 'সিস্টেম হেলথ', icon: Activity },
        { id: 'audits', label: 'অডিট লগ', icon: ClipboardList },
        { id: 'guide', label: 'সেটআপ গাইড', icon: BookOpen },
      ];

  const sidebarItems = allCandidateSidebarItems.filter((item) =>
    canActorAccessTab(actorSession, item.id)
  );

  const preferredMobileIds: AdminTabId[] = isSingleUser
    ? ['dashboard', 'gateway', 'alerts', 'reports']
    : ['dashboard', 'alerts', 'reports', 'customers'];

  const preferredAllowedMobile = preferredMobileIds
    .map((id) => sidebarItems.find((s) => s.id === id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));

  const mobilePrimaryTabs =
    preferredAllowedMobile.length >= 4
      ? preferredAllowedMobile.slice(0, 4)
      : [
          ...preferredAllowedMobile,
          ...sidebarItems.filter((s) => !preferredAllowedMobile.some((p) => p.id === s.id)),
        ].slice(0, 4);

  const mobileMoreTabs = sidebarItems.filter(
    (item) => !mobilePrimaryTabs.some((p) => p.id === item.id)
  );

  const handleSelectTab = (tab: AdminTabId) => {
    const safe = sanitizeAdminTab(tab);
    setActiveTab(safe);
    setMoreSheetOpen(false);
    onNavigateTab?.(safe);
  };

  const handleAlertTargetNavigate = (target: OwnerAlertTargetTab) => {
    if (target === 'owner_campaigns') {
      handleSelectTab('reports');
      return;
    }
    if (
      isSingleUser &&
      (target === 'payments' || target === 'abuse' || target === 'support' || target === 'customers')
    ) {
      handleSelectTab('reports');
      return;
    }
    handleSelectTab(target as AdminTabId);
  };

  const handleSignOut = async () => {
    clearPortalOfflineData('admin', adminUser.uid);
    await logoutAccount();
    onAfterSignOut();
  };

  const handleAdminResetPassword = async () => {
    setSecurityNotice(null);
    if (!isOnline) {
      setSecurityNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    setSecurityBusy(true);
    try {
      await sendPortalPasswordResetEmail(adminUser.email, 'admin');
      setSecurityNotice({
        ok: true,
        text: 'পাসওয়ার্ড রিসেট লিংক পাঠানো হয়েছে। রিসেটের পর /admin পেজে ফিরে আসুন।',
      });
    } catch (err) {
      setSecurityNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'রিসেট ইমেইল পাঠানো যায়নি।',
      });
    } finally {
      setSecurityBusy(false);
    }
  };

  const handleAdminLogoutAllDevices = async () => {
    setSecurityNotice(null);
    if (!isOnline) {
      setSecurityNotice({ ok: false, text: getBlockedMessage() });
      return;
    }
    setSecurityBusy(true);
    try {
      clearPortalOfflineData('admin', adminUser.uid);
      await logoutAllDevicesApi();
      setSecurityModalOpen(false);
      onAfterSignOut();
    } catch (err) {
      setSecurityNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'সব ডিভাইস থেকে লগআউট করা যায়নি।',
      });
      setSecurityBusy(false);
    }
  };

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOnline) {
      setContactNotice(getBlockedMessage());
      return;
    }
    setContactSaving(true);
    try {
      await savePublicContactSettings({
        contactPhone,
        contactEmail,
        contactAddress,
      });
      setContactNotice('যোগাযোগের তথ্য সংরক্ষিত হয়েছে।');
      setTimeout(() => setContactModalOpen(false), 700);
    } finally {
      setContactSaving(false);
    }
  };

  return (
    <div
      className="min-h-screen bg-[#FAF6F0] text-[#1A2421] flex flex-col lg:flex-row"
      data-testid="admin-panel-shell"
    >
      <a href="#main-content" className="skip-to-content">
        {tr('মূল অংশে যান', 'Skip to content')}
      </a>
      {/* Desktop Sidebar */}
      <aside className="no-print hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-[#E8E2D9] z-30">
        <div className="h-16 px-5 flex items-center justify-between border-b border-[#F0EAE1]">
          <button
            type="button"
            onClick={() => handleSelectTab('dashboard')}
            aria-label="অ্যাডমিন ড্যাশবোর্ড"
            className="cursor-pointer min-w-0"
          >
            <BrandWordmark size="md" />
          </button>
          <span
            className={`text-[11px] font-bold shrink-0 ${
              actorSession.isOwner ? 'text-[#A66E0A]' : 'text-[#0E6B5C]'
            }`}
          >
            {actorSession.isOwner ? 'মালিক' : 'স্টাফ'}
          </span>
        </div>

        <nav aria-label="সুপার অ্যাডমিন নেভিগেশন" className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {sidebarItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelectTab(item.id)}
                className={`w-full min-h-[42px] px-3.5 py-2 rounded-xl text-sm font-semibold flex items-center justify-between gap-2 transition-colors cursor-pointer ${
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
                  <span
                    data-testid="sidebar-alerts-unread-badge"
                    className="px-2 py-0.5 rounded-full bg-[#9B1C1C] text-white text-[11px] font-bold tabular-nums shrink-0"
                  >
                    {formatNumber(item.badgeCount)}
                  </span>
                )}
              </button>
            );
          })}

          <div className="pt-3 mt-3 border-t border-[#F0EAE1] space-y-1">
            {actorSession.isOwner && (
              <button
                type="button"
                onClick={() => setContactModalOpen(true)}
                className="w-full min-h-[42px] px-3.5 py-2 rounded-xl text-sm font-semibold text-[#44544F] hover:bg-[#FAF6F0] hover:text-[#122622] flex items-center gap-3 cursor-pointer"
              >
                <Settings className="w-4 h-4 shrink-0" />
                <span>ফুটার যোগাযোগ</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setAppearanceModalOpen(true)}
              data-testid="admin-appearance-btn"
              className="w-full min-h-[42px] px-3.5 py-2 rounded-xl text-sm font-semibold text-[#44544F] hover:bg-[#FAF6F0] hover:text-[#122622] flex items-center gap-3 cursor-pointer"
            >
              <SlidersHorizontal className="w-4 h-4 shrink-0" />
              <span>থিম ও ভাষা</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSecurityNotice(null);
                setSecurityModalOpen(true);
              }}
              className="w-full min-h-[42px] px-3.5 py-2 rounded-xl text-sm font-semibold text-[#44544F] hover:bg-[#FAF6F0] hover:text-[#122622] flex items-center gap-3 cursor-pointer"
            >
              <Lock className="w-4 h-4 shrink-0" />
              <span>নিরাপত্তা ও সেশন</span>
            </button>
          </div>
        </nav>

        <div className="p-4 border-t border-[#F0EAE1] space-y-3">
          <div className="min-w-0">
            <div data-no-translate="true" className="text-sm font-bold text-[#122622] truncate">{adminUser.name}</div>
            <div data-no-translate="true" className="text-xs text-[#5A6A65] truncate">{adminUser.email}</div>
          </div>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            data-testid="admin-signout-btn"
            className="w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-[#E5DED3] text-sm font-semibold text-[#5A6A65] hover:text-[#9B1C1C] hover:border-[#F0C8C8] hover:bg-[#FDF2F2] flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            অ্যাডমিন লগআউট
          </button>
        </div>
      </aside>

      {/* Mobile Compact Header */}
      <header className="no-print lg:hidden sticky top-0 z-30 min-h-[56px] bg-white/95 backdrop-blur-md border-b border-[#E8E2D9] px-3 py-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => handleSelectTab('dashboard')}
            aria-label="সুপার অ্যাডমিন ড্যাশবোর্ড"
            className="cursor-pointer min-w-0"
          >
            <BrandWordmark size="sm" />
          </button>
          <span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-bold text-[#0E6B5C] bg-[#EAF4F2] px-2 py-0.5 rounded-lg shrink-0">
            <ShieldCheck className="w-3 h-3" />
            {actorSession.isOwner ? 'মালিক' : roleBadgeLabel}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <QuickThemeLangControls compact />
          <button
            type="button"
            onClick={() => {
              setSecurityNotice(null);
              setSecurityModalOpen(true);
            }}
            aria-label="নিরাপত্তা ও সেশন"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#4E5E59] hover:bg-[#FAF6F0] cursor-pointer"
          >
            <Lock className="w-4 h-4" />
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

      {/* Main Content */}
      <main id="main-content" className="flex-1 lg:pl-64 pb-24 lg:pb-10">
        {toast && (
          <div
            role="status"
            className={`no-print fixed bottom-20 lg:bottom-6 right-4 lg:right-6 z-50 max-w-sm rounded-xl px-4 py-3 shadow-lg border text-sm font-semibold ${
              toast.type === 'error'
                ? 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
                : 'bg-[#ECF7F4] border-[#B8E2D7] text-[#0A5247]'
            }`}
          >
            {toast.msg}
          </div>
        )}

        {/* Desktop Admin Identity Strip */}
        <div
          className="no-print hidden lg:flex h-14 bg-white/90 backdrop-blur-sm border-b border-[#E8E2D9] px-8 items-center justify-between gap-4"
          data-testid="admin-header-identity"
        >
          <div className="flex items-center gap-2.5 text-xs font-semibold text-[#122622] min-w-0">
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-bold shrink-0 ${
                actorSession.isOwner
                  ? 'bg-[#EAF4F2] text-[#0E6B5C] border-[#CBE5DF]'
                  : 'bg-[#FFF8EB] text-[#8F5B00] border-[#F2D59B]'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {roleBadgeLabel}
            </span>
            <span data-no-translate="true" className="text-[#5A6A65] truncate">{adminUser.email}</span>
          </div>
          <div className="flex items-center gap-2.5 text-xs text-[#5A6A65] shrink-0">
            <span>{isSingleUser ? 'Single-User মোড' : 'Provider মোড'}</span>
            <QuickThemeLangControls />
            <button
              type="button"
              onClick={() => {
                setSecurityNotice(null);
                setSecurityModalOpen(true);
              }}
              className="min-h-[40px] px-3 py-1 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] font-semibold text-[#1A2421] hover:bg-[#F2ECE2] cursor-pointer"
            >
              সেশন ও নিরাপত্তা
            </button>
          </div>
        </div>

        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-5">
          <OfflineBanner />
          {loginSecurityNotice && (
            <div
              role="status"
              data-testid="admin-login-security-notice"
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
          <PWAInstallBanner portal="admin" brandName={branding.brandName} />
          {effectiveTenantId &&
            tenantLicenceStatus?.lifecycle?.bannerBn &&
            !lifecycleBannerDismissed && (
              <div
                role="alert"
                data-testid="tenant-lifecycle-banner"
                className={`rounded-[16px] border px-4 py-3 flex items-start justify-between gap-3 text-xs sm:text-sm ${
                  tenantLicenceStatus.lifecycle.phase === 'tenant_suspended' ||
                  tenantLicenceStatus.lifecycle.phase === 'tenant_deleted' ||
                  tenantLicenceStatus.lifecycle.phase === 'revoked' ||
                  tenantLicenceStatus.lifecycle.phase === 'expired_paused'
                    ? 'bg-[#FDF2F2] border-[#F5C6C6] text-[#9B1C1C]'
                    : 'bg-[#FFF8EB] border-[#F3D79B] text-[#7A4F00]'
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="font-bold">
                      {tr(
                        tenantLicenceStatus.lifecycle.bannerBn,
                        tenantLicenceStatus.lifecycle.bannerEn ||
                          tenantLicenceStatus.lifecycle.bannerBn
                      )}
                    </div>
                    {actorSession.isOwner && (
                      <button
                        type="button"
                        onClick={() => handleSelectTab('licences')}
                        className="text-xs font-bold underline cursor-pointer"
                      >
                        {tr('লাইসেন্স ও সীমা দেখুন', 'View licence & limits')}
                      </button>
                    )}
                  </div>
                </div>
                {tenantLicenceStatus.lifecycle.phase === 'expiring_soon' && (
                  <button
                    type="button"
                    onClick={() => setLifecycleBannerDismissed(true)}
                    className="text-xs font-bold underline shrink-0 cursor-pointer"
                  >
                    {tr('ঠিক আছে', 'Dismiss')}
                  </button>
                )}
              </div>
            )}
          {activeTab === 'dashboard' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">
                  {actorSession.isOwner
                    ? effectiveTenantId
                      ? 'প্রোভাইডার অ্যাডমিন ড্যাশবোর্ড'
                      : 'সুপার অ্যাডমিন ড্যাশবোর্ড'
                    : 'অ্যাডমিন ড্যাশবোর্ড'}
                </h1>
                {isSingleUser && (
                  <span
                    data-testid="single-user-dashboard-badge"
                    className="px-3 py-1 rounded-lg brand-soft-bg brand-text text-xs font-bold"
                  >
                    Single-User Edition
                  </span>
                )}
              </div>

              {actorSession.isOwner && (
                <AdminLaunchChecklist onNavigateTab={handleSelectTab} />
              )}

              {/* Unread Owner Proactive Alerts Strip */}
              {activeOwnerAlerts.length > 0 && (
                <div
                  role="alert"
                  data-testid="dashboard-owner-alerts-banner"
                  className="card-surface p-4 border-2 border-[#9B1C1C]/30 bg-[#FDF2F2] flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Bell className="w-5 h-5 text-[#9B1C1C] shrink-0" />
                    <div className="text-sm text-[#7F1D1D] leading-snug">
                      <strong className="font-bold">
                        {formatNumber(activeOwnerAlerts.length)}টি সক্রিয় সিস্টেম অ্যালার্ট
                      </strong>
                      {unreadOwnerAlertsCount > 0 && (
                        <span className="ml-1.5 text-xs">
                          ({formatNumber(unreadOwnerAlertsCount)}টি অপঠিত)
                        </span>
                      )}
                      : {activeOwnerAlerts[0].titleBn}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSelectTab('alerts')}
                    className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#9B1C1C] text-white text-xs font-semibold cursor-pointer shrink-0"
                  >
                    অ্যালার্ট দেখুন
                  </button>
                </div>
              )}

              {/* Low-Bundle Warning Banner from Gateway Phone Heartbeats */}
              {lowBundleDevices.length > 0 && (
                <div
                  role="alert"
                  data-testid="dashboard-low-bundle-warning"
                  className="card-surface p-5 border-2 border-[#E9A426] bg-[#FFFDF8] flex items-start justify-between gap-3.5"
                >
                  <div className="flex items-start gap-3.5 min-w-0">
                    <AlertTriangle className="w-6 h-6 text-[#E9A426] shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="text-base font-bold text-[#7A4F00]">
                        গেটওয়ে ফোনের SIM বান্ডেল সতর্কতা!
                      </div>
                      <p className="text-sm text-[#6B4A0D] leading-relaxed tabular-nums">
                        {lowBundleDevices
                          .map((d) => {
                            const rem = (d.sims ?? []).reduce(
                              (s, sim) => s + (sim.bundleRemaining || 0),
                              0
                            );
                            return `${d.deviceName} (${formatNumber(rem)} SMS বাকি)`;
                          })
                          .join(' · ')}
                        {lowBundleDevices.some(
                          (d) =>
                            (d.sims ?? []).reduce((s, sim) => s + (sim.bundleRemaining || 0), 0) <=
                            0
                        ) && simAlerts.hardStopOnEmptyStock
                          ? ' — হার্ড-স্টপ চালু থাকায় SMS পাঠানো বন্ধ আছে।'
                          : ''}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleSelectTab('gateway')}
                    className="text-xs font-bold brand-text underline underline-offset-2 shrink-0 cursor-pointer"
                  >
                    বিস্তারিত
                  </button>
                </div>
              )}

              {/* Sold Credit Exceeds SIM Stock Warning Card (Provider mode only) */}
              {!isSingleUser && simSummary.soldExceedsStock && (
                <div
                  role="alert"
                  data-testid="sold-exceeds-stock-warning"
                  className="card-surface p-5 border-2 border-[#E9A426] bg-[#FFFDF8] flex items-start gap-3.5"
                >
                  <AlertTriangle className="w-6 h-6 text-[#E9A426] shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="text-base font-bold text-[#7A4F00]">
                      বিক্রি করা SMS ক্রেডিট SIM স্টকের চেয়ে বেশি!
                    </div>
                    <p className="text-sm text-[#6B4A0D] leading-relaxed tabular-nums">
                      গ্রাহকদের দেওয়া মোট ক্রেডিট <strong>{formatNumber(totalSmsSold)} SMS</strong>, কিন্তু অবশিষ্ট SIM স্টক আছে{' '}
                      <strong>{formatNumber(simSummary.remaining)} SMS</strong> (ঘাটতি {formatNumber(simSummary.deficit)} SMS)।
                    </p>
                  </div>
                </div>
              )}

              {/* Live KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="card-surface p-5 border border-[#ECE5DA] space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <div className="text-xs font-medium text-[#5A6A65]">গেটওয়ে ফোন</div>
                    <LastKnownBadge />
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                        onlineDevices.length > 0 ? 'brand-bg' : 'bg-[#9AA8A3]'
                      }`}
                    />
                    <div
                      data-testid="admin-gateway-status"
                      className="text-2xl font-bold text-[#122622] tabular-nums"
                    >
                      {onlineDevices.length > 0
                        ? `${formatNumber(onlineDevices.length)} অনলাইন`
                        : 'অফলাইন'}
                    </div>
                  </div>
                  <div className="text-xs text-[#6B7A75] tabular-nums">
                    সক্রিয় যুক্ত ফোন: {formatNumber(activeDevices.length)}টি
                  </div>
                </div>

                <div className="card-surface p-5 border border-[#ECE5DA] space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <div className="text-xs font-medium text-[#5A6A65]">অবশিষ্ট SIM বান্ডেল</div>
                    <LastKnownBadge />
                  </div>
                  <div
                    data-testid="admin-sim-remaining"
                    className={`text-3xl font-bold tabular-nums ${
                      (hasReportedPhoneSims
                        ? reportedPhoneBundle <= simAlerts.thresholdLow
                        : !isSingleUser && simSummary.soldExceedsStock)
                        ? 'text-[#9B1C1C]'
                        : 'brand-text'
                    }`}
                  >
                    {formatNumber(effectiveSimRemaining)}
                  </div>
                  <div className="text-xs text-[#6B7A75] tabular-nums">
                    {hasReportedPhoneSims ? 'ফোন SIM রিপোর্ট অনুযায়ী' : 'SIM স্টক তালিকা অনুযায়ী'}
                  </div>
                </div>

                <div className="card-surface p-5 border border-[#ECE5DA] space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <div className="text-xs font-medium text-[#5A6A65]">কিউতে অপেক্ষমাণ</div>
                    <LastKnownBadge />
                  </div>
                  <div
                    data-testid="admin-total-queue"
                    className="text-3xl font-bold text-[#A66E0A] tabular-nums"
                  >
                    {formatNumber(pendingMessages.length)}
                  </div>
                  <div className="text-xs text-[#6B7A75] tabular-nums">
                    মোট পার্ট: {formatNumber(totalPendingParts)} SMS
                  </div>
                </div>

                {isSingleUser ? (
                  <div className="card-surface p-5 border border-[#ECE5DA] space-y-1.5">
                    <div className="text-xs font-medium text-[#5A6A65]">আজ পাঠানো / ব্যর্থ</div>
                    <div className="text-2xl font-bold text-[#122622] tabular-nums">
                      {formatNumber(todayStats.sent)} /{' '}
                      <span className="text-[#9B1C1C]">{formatNumber(todayStats.failed)}</span>
                    </div>
                    <div className="text-xs brand-text font-semibold tabular-nums">
                      ডেলিভারি: {formatNumber(todayStats.delivered)}
                    </div>
                  </div>
                ) : (
                  <div className="card-surface p-5 border border-[#ECE5DA] space-y-1.5">
                    <div className="text-xs font-medium text-[#5A6A65]">মোট গ্রাহক ও বিক্রি</div>
                    <div
                      data-testid="admin-total-customers"
                      className="text-3xl font-bold text-[#122622] tabular-nums"
                    >
                      {formatNumber(customers.length)}
                    </div>
                    <div data-testid="admin-total-sold" className="text-xs brand-text font-semibold tabular-nums">
                      বিক্রি: {formatNumber(totalSmsSold)} SMS
                    </div>
                  </div>
                )}
              </div>

              {isSingleUser && boundLicenceDevice && (
                <div className="card-surface p-4 border border-[#ECE5DA] flex flex-wrap items-center justify-between gap-2 text-sm">
                  <div className="flex items-center gap-2 font-semibold text-[#122622]">
                    <ShieldCheck className="w-4 h-4 brand-text" />
                    <span>
                      লাইসেন্স অবস্থা:{' '}
                      {getLicenceStatusLabelBn(boundLicenceDevice.licenceStatus || 'active')}
                    </span>
                  </div>
                  <div className="text-xs text-[#5A6A65] tabular-nums">
                    মেয়াদ:{' '}
                    {boundLicenceDevice.licenceExpiryIso
                      ? new Date(boundLicenceDevice.licenceExpiryIso).toLocaleDateString('bn-BD')
                      : 'আজীবন'}
                  </div>
                </div>
              )}

              {/* Quick Navigation Cards (Strictly Permitted Features Only) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {canActorAccessTab(actorSession, 'gateway') && (
                  <button
                    type="button"
                    onClick={() => handleSelectTab('gateway')}
                    className="card-surface p-5 border border-[#ECE5DA] text-left hover:border-[var(--brand-primary)]/40 transition-colors cursor-pointer space-y-1"
                  >
                    <div className="text-sm font-bold text-[#122622]">গেটওয়ে ফোন</div>
                    <div className="text-xs text-[#5A6A65]">ফোন পেয়ারিং, রিমোট কন্ট্রোল ও SIM লাইভ স্ট্যাটাস</div>
                  </button>
                )}

                {canActorAccessTab(actorSession, 'reports') && (
                  <button
                    type="button"
                    onClick={() => handleSelectTab('reports')}
                    className="card-surface p-5 border border-[#ECE5DA] text-left hover:border-[var(--brand-primary)]/40 transition-colors cursor-pointer space-y-1"
                  >
                    <div className="text-sm font-bold text-[#122622]">সম্পূর্ণ রিপোর্ট</div>
                    <div className="text-xs text-[#5A6A65]">SMS ডেলিভারি, ফিল্টার ও ব্যর্থতার কারণ</div>
                  </button>
                )}

                {canActorAccessTab(actorSession, 'profit') && (
                  <button
                    type="button"
                    onClick={() => handleSelectTab('profit')}
                    className="card-surface p-5 border border-[#ECE5DA] text-left hover:border-[var(--brand-primary)]/40 transition-colors cursor-pointer space-y-1"
                  >
                    <div className="text-sm font-bold text-[#122622]">
                      {isSingleUser ? 'খরচের হিসাব' : 'লাভ ও খরচের হিসাব'}
                    </div>
                    <div className="text-xs text-[#5A6A65]">
                      {isSingleUser
                        ? 'SIM বান্ডেল খরচ ও প্রতি SMS ব্যয় বিশ্লেষণ'
                        : 'নিশ্চিত আয়, বান্ডেল খরচ ও আনুমানিক লাভ'}
                    </div>
                  </button>
                )}

                {actorSession.isOwner && (
                  <button
                    type="button"
                    onClick={() => handleSelectTab(isSingleUser ? 'branding' : 'licences')}
                    className="card-surface p-5 border border-[#ECE5DA] text-left hover:border-[var(--brand-primary)]/40 transition-colors cursor-pointer space-y-1"
                  >
                    <div className="text-sm font-bold text-[#122622]">
                      {isSingleUser ? 'ব্র্যান্ডিং ও এডিশন' : 'লাইসেন্স ব্যবস্থাপনা'}
                    </div>
                    <div className="text-xs text-[#5A6A65]">
                      {isSingleUser
                        ? 'ব্র্যান্ডের নাম, লোগো, রঙ এবং এডিশন মোড নিয়ন্ত্রণ করুন'
                        : 'ক্রেতার লাইসেন্স তৈরি, মেয়াদ, বাইন্ডিং ও অডিট লগ'}
                    </div>
                  </button>
                )}
              </div>
            </div>
          )}

          {activeTab === 'alerts' && canActorAccessTab(actorSession, 'alerts') && (
            <AdminAlerts
              actorSession={actorSession}
              alerts={ownerAlerts}
              rules={ownerAlertRules}
              onNavigateTab={handleAlertTargetNavigate}
            />
          )}

          {activeTab === 'gateway' && canActorAccessTab(actorSession, 'gateway') && (
            <AdminGatewayPhone
              adminUid={adminUser.uid}
              actorSession={actorSession}
              devices={gatewayDevices}
              alerts={gatewayAlerts}
              alertSettings={simAlerts}
              commands={gatewayCommands}
            />
          )}

          {activeTab === 'payments' && !isSingleUser && canActorAccessTab(actorSession, 'payments') && (
            <AdminPayments
              actorSession={actorSession}
              purchases={allPurchases}
              audits={paymentAudits}
              rejections={webhookRejections}
            />
          )}

          {activeTab === 'profit' && canActorAccessTab(actorSession, 'profit') && (
            <AdminProfit
              actorSession={actorSession}
              brandName={branding.brandName}
              isSingleUserMode={isSingleUser}
              purchases={allPurchases}
              simStock={simStockEntries}
              messages={allMessages}
              users={customers}
              plans={plans}
              onGoToSimStock={() => handleSelectTab('simstock')}
              onShowToast={showToast}
            />
          )}

          {activeTab === 'reports' && canActorAccessTab(actorSession, 'reports') && (
            <AdminReports
              actorSession={actorSession}
              messages={allMessages}
              customers={isSingleUser ? [] : customers}
              purchases={isSingleUser ? [] : allPurchases}
              devices={gatewayDevices}
              singleUserMode={isSingleUser}
              onOpenCustomer={
                isSingleUser || !canActorAccessTab(actorSession, 'customers')
                  ? undefined
                  : (uid) => {
                      setInspectCustomerId(uid);
                      handleSelectTab('customers');
                    }
              }
            />
          )}

          {activeTab === 'customers' && !isSingleUser && canActorAccessTab(actorSession, 'customers') && (
            <AdminCustomers
              adminUid={adminUser.uid}
              actorSession={actorSession}
              customers={customers}
              plans={plans}
              inspectUserId={inspectCustomerId}
              onClearInspectUser={() => setInspectCustomerId(null)}
            />
          )}

          {activeTab === 'abuse' && !isSingleUser && canActorAccessTab(actorSession, 'abuse') && (
            <AdminAbuseControl actorSession={actorSession} campaigns={allCampaigns} />
          )}

          {activeTab === 'support' && !isSingleUser && canActorAccessTab(actorSession, 'support') && (
            <AdminSupport tickets={supportTickets} />
          )}

          {activeTab === 'plans' && !isSingleUser && canActorAccessTab(actorSession, 'plans') && (
            <AdminPlansEditor plans={plans} loading={plansLoading} />
          )}

          {activeTab === 'simstock' && canActorAccessTab(actorSession, 'simstock') && (
            <AdminSimStock
              adminUid={adminUser.uid}
              actorSession={actorSession}
              entries={simStockEntries}
              alertSettings={simAlerts}
              totalCreditsSold={isSingleUser ? 0 : totalSmsSold}
            />
          )}

          {activeTab === 'providers' && actorSession.isOwner && !effectiveTenantId && (
            <AdminProviders />
          )}

          {activeTab === 'licences' && actorSession.isOwner && (
            <AdminLicences
              licences={licences}
              audits={licenceAudits}
              tenantStatus={effectiveTenantId ? tenantLicenceStatus : null}
              onRefreshTenantStatus={refreshTenantLicence}
            />
          )}

          {activeTab === 'branding' && actorSession.isOwner && (
            <AdminBranding editionAudits={editionAudits} publicSiteContent={publicSiteContent} />
          )}

          {activeTab === 'staff' && actorSession.isOwner && (
            <AdminStaff onShowToast={showToast} />
          )}

          {activeTab === 'security' && actorSession.isOwner && (
            <AdminSecuritySettings customers={customers} onShowToast={showToast} />
          )}

          {activeTab === 'backup' && actorSession.isOwner && !effectiveTenantId && (
            <AdminBackupRestore onShowToast={showToast} />
          )}

          {activeTab === 'health' && canActorAccessTab(actorSession, 'health') && (
            <AdminHealthStatus isOwner={actorSession.isOwner} onShowToast={showToast} />
          )}

          {activeTab === 'audits' && canActorAccessTab(actorSession, 'audits') && (
            <AdminAudits
              audits={adminAudits}
              actorSession={actorSession}
              onShowToast={showToast}
            />
          )}

          {activeTab === 'guide' && actorSession.isOwner && <AdminSetupGuide />}

          {activeTab === 'queue' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">SMS কিউ</h1>
                <span className="text-xs font-medium text-[#5A6A65] tabular-nums">
                  অপেক্ষমাণ: {formatNumber(pendingMessages.length)}টি
                </span>
              </div>

              {pendingMessages.length === 0 ? (
                <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
                  <p className="text-base font-semibold text-[#122622]">কিউতে কোনো অপেক্ষমাণ SMS নেই</p>
                  <p className="text-sm text-[#5A6A65]">
                    নতুন SMS পাঠালে তা এখানে অপেক্ষমাণ অবস্থায় তালিকাভুক্ত হবে।
                  </p>
                </div>
              ) : (
                <div className="card-surface border border-[#ECE5DA] overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-[#FAF6F0] text-[#4E5E59] border-b border-[#ECE5DA]">
                        <tr>
                          <th className="px-4 py-3 font-semibold">প্রেরক</th>
                          <th className="px-4 py-3 font-semibold">নম্বর</th>
                          <th className="px-4 py-3 font-semibold">বার্তা</th>
                          <th className="px-4 py-3 font-semibold text-right">পার্ট</th>
                          <th className="px-4 py-3 font-semibold">অবস্থা</th>
                          <th className="px-4 py-3 font-semibold">সময়</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F0EAE1]">
                        {pendingMessages.map((msg) => (
                          <tr key={msg.id} className="hover:bg-[#FAF6F0]/50">
                            <td data-no-translate="true" className="px-4 py-3 font-semibold text-[#122622] whitespace-nowrap">
                              {msg.userName}
                            </td>
                            <td className="px-4 py-3 font-mono text-xs sm:text-sm tabular-nums whitespace-nowrap">
                              {msg.recipient}
                            </td>
                            <td data-no-translate="true" className="px-4 py-3 text-[#2A3A35] max-w-xs break-words">
                              {msg.text}
                            </td>
                            <td className="px-4 py-3 text-right font-bold tabular-nums">
                              {msg.parts}
                            </td>
                            <td className="px-4 py-3 whitespace-nowrap">
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#A66E0A]">
                                <Clock className="w-3.5 h-3.5" />
                                অপেক্ষমাণ
                              </span>
                            </td>
                            <td className="px-4 py-3 text-xs text-[#5A6A65] tabular-nums whitespace-nowrap">
                              {formatDateTime(msg.createdAt)}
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
        </div>
      </main>

      {/* Mobile Bottom Navigation (5 items) */}
      <nav
        aria-label="সুপার অ্যাডমিন মোবাইল নেভিগেশন"
        className="no-print lg:hidden fixed bottom-0 left-0 right-0 z-30 min-h-[60px] py-1 bg-white/95 backdrop-blur-md border-t border-[#E8E2D9] grid grid-cols-5 items-center"
      >
        {mobilePrimaryTabs.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelectTab(item.id)}
              className={`min-h-[52px] px-1 relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
                active ? 'brand-text' : 'text-[#5A6A65]'
              }`}
            >
              <div className="relative">
                <Icon className="w-5 h-5 shrink-0" />
                {item.id === 'alerts' && unreadOwnerAlertsCount > 0 && (
                  <span
                    aria-label="অপঠিত অ্যালার্ট"
                    className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-[#9B1C1C]"
                  />
                )}
              </div>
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
          className="no-print lg:hidden fixed inset-0 z-50 bg-[#10231F]/45 flex items-end"
          role="dialog"
          aria-modal="true"
          aria-label="অতিরিক্ত অ্যাডমিন মেনু"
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
                    <span className="px-2 py-0.5 rounded-full bg-[#9B1C1C] text-white text-[11px] font-bold tabular-nums">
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
                setAppearanceModalOpen(true);
              }}
              className="w-full min-h-[48px] px-4 py-3 rounded-xl flex items-center gap-3 text-sm font-semibold text-[#1A2421] hover:bg-[#FAF6F0] cursor-pointer"
            >
              <SlidersHorizontal className="w-5 h-5 shrink-0" />
              <span>থিম ও ভাষা</span>
            </button>
            {actorSession.isOwner && (
              <button
                type="button"
                onClick={() => {
                  setMoreSheetOpen(false);
                  setContactModalOpen(true);
                }}
                className="w-full min-h-[48px] px-4 py-3 rounded-xl flex items-center gap-3 text-sm font-semibold text-[#1A2421] hover:bg-[#FAF6F0] cursor-pointer"
              >
                <Settings className="w-5 h-5 shrink-0" />
                <span>ফুটার যোগাযোগ</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Footer Contact Settings Popup */}
      <Modal
        open={contactModalOpen}
        title="ফুটার যোগাযোগ তথ্য"
        onClose={() => !contactSaving && setContactModalOpen(false)}
      >
        <form onSubmit={handleSaveContact} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="contact-phone" className="block text-sm font-medium text-[#2A3A35]">
              ফোন নম্বর
            </label>
            <input
              id="contact-phone"
              type="text"
              value={contactPhone}
              onChange={(e) => setContactPhone(e.target.value)}
              maxLength={40}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[var(--brand-primary)]"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="contact-email" className="block text-sm font-medium text-[#2A3A35]">
              সাপোর্ট ইমেইল
            </label>
            <input
              id="contact-email"
              type="email"
              value={contactEmail}
              onChange={(e) => setContactEmail(e.target.value)}
              maxLength={120}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[var(--brand-primary)]"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="contact-address" className="block text-sm font-medium text-[#2A3A35]">
              ঠিকানা
            </label>
            <input
              id="contact-address"
              type="text"
              value={contactAddress}
              onChange={(e) => setContactAddress(e.target.value)}
              maxLength={200}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#D8D1C5] text-sm focus:outline-none focus:border-[var(--brand-primary)]"
            />
          </div>

          {contactNotice && (
            <div
              role="status"
              className="rounded-xl brand-soft-bg border border-[var(--brand-primary)]/20 px-3.5 py-2.5 text-sm brand-text"
            >
              {contactNotice}
            </div>
          )}

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={contactSaving}
              onClick={() => setContactModalOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
            >
              বাতিল
            </button>
            <button
              type="submit"
              disabled={contactSaving}
              className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
            >
              {contactSaving ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ করুন'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Admin Security & Session Modal */}
      <Modal
        open={securityModalOpen}
        title="অ্যাডমিন নিরাপত্তা, 2FA ও সেশন"
        onClose={() => !securityBusy && setSecurityModalOpen(false)}
        maxWidthClass="max-w-2xl"
      >
        <div className="max-h-[75vh] overflow-y-auto pr-1">
          <AccountSecurityPanel
            portal="admin"
            userEmail={adminUser.email}
            onSendPasswordReset={handleAdminResetPassword}
            onLogoutAllDevices={handleAdminLogoutAllDevices}
          />
        </div>
      </Modal>
      {/* Appearance, Language & Accessibility Modal */}
      <Modal
        open={appearanceModalOpen}
        title={tr('থিম, ভাষা ও সহজ ব্যবহার', 'Appearance, Language & Accessibility')}
        onClose={() => setAppearanceModalOpen(false)}
        maxWidthClass="max-w-lg"
      >
        <AppearanceAccessibilityPanel />
      </Modal>
    </div>
  );
}
