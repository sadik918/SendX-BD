import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Banknote,
  BarChart3,
  Bell,
  BookOpen,
  Building2,
  CheckCircle2,
  ClipboardList,
  Clock,
  Coins,
  CreditCard,
  Download,
  HardDriveDownload,
  HeartPulse,
  LayoutDashboard,
  LifeBuoy,
  ListChecks,
  Lock,
  LogOut,
  Megaphone,
  MoreHorizontal,
  Package,
  Palette,
  Radio,
  ReceiptText,
  RefreshCw,
  Send,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Tag,
  TrendingUp,
  Unlink2,
  UserCog,
  Users,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import { DEFAULT_SIM_ALERT_SETTINGS } from '../../config/appConfig';
import {
  evaluateOwnerAlertsApi,
  fetchAdminMessagesOnce,
  fetchGatewayDevicesOnce,
  fetchPayVerifyStatusSummaryOnce,
  fetchUnclaimedPurchasesOnceForAdmin,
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
  subscribeAllRechargePackagesForAdmin,
  subscribeAllUsers,
  subscribeAnnouncements,
  subscribeEditionAudits,
  subscribeGatewayAlerts,
  subscribeGatewayCommands,
  subscribeGatewayDevices,
  subscribeLicenceAudits,
  subscribeLicences,
  subscribeOwnerAlertRules,
  subscribeOwnerAlerts,
  subscribePaymentAudits,
  subscribePaymentPublicSettings,
  subscribeSimAlertSettings,
  subscribeSimStock,
  subscribeUnclaimedPurchasesForAdmin,
  subscribeWebhookRejections,
  type PayVerifyDashboardSummaryDto,
  type PortalSessionStatus,
} from '../../services/firestoreService';
import {
  fetchTenantLicenceStatusApi,
  type TenantLicenceStatusResponse,
} from '../../services/prompt13Service';
import type {
  AdminActorSession,
  AdminAuditRecord,
  AnnouncementRecord,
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
  PaymentPublicSettings,
  PlanRecord,
  PublicSettings,
  PublicSiteContent,
  PurchaseRecord,
  RechargePackageRecord,
  SimAlertSettings,
  SimStockEntry,
  SmsMessageRecord,
  SupportTicketRecord,
  UserProfile,
  WebhookRejectionRecord,
} from '../../types/models';
import {
  computePhoneSyncedBundleSummary,
  getTodayDateKey,
  isDeviceOnline,
} from '../../utils/gatewayRules';
import { formatRelativeLastSeenBn } from '../../utils/adminTabHelpers';
import type { AdminTabId } from '../../utils/portalRules';
import { getLicenceStatusLabelBn } from '../../utils/prompt04Rules';
import {
  canActorAccessTab,
  createOwnerActorSession,
  getFirstAllowedAdminTab,
  sanitizeStaffPermissions,
  STAFF_ROLE_LABELS_BN,
} from '../../utils/prompt09Rules';
import {
  buildLiveGatewayOfflineAlert,
  hasPlaceholderOrMissingFooterContact,
  validateBdContactPhone,
} from '../../utils/adminTabHelpers';
import {
  formatWaitingDurationBn,
  isUnclaimedPaymentRecord,
  mapPurchaseDocToUnclaimedRow,
  type UnclaimedPaymentRow,
} from '../../utils/checkoutRecoveryRules';
import { formatDateTime, formatNumber } from '../../utils/smsUtils';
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
import { AdminAnnouncements } from './AdminAnnouncements';
import { AdminAudits } from './AdminAudits';
import { AdminBackupRestore } from './AdminBackupRestore';
import { AdminBranding } from './AdminBranding';
import { AdminCostMarginWidget } from './AdminCostMarginWidget';
import { AdminCoupons } from './AdminCoupons';
import { AdminCustomers } from './AdminCustomers';
import { AdminGatewayHealth } from './AdminGatewayHealth';
import { AdminGatewayPhone } from './AdminGatewayPhone';
import { AdminHealthStatus } from './AdminHealthStatus';
import { AdminLaunchChecklist } from './AdminLaunchChecklist';
import { AdminLicences } from './AdminLicences';
import { AdminPayments } from './AdminPayments';
import { AdminPlanPayments } from './AdminPlanPayments';
import { AdminPlansEditor } from './AdminPlansEditor';
import { AdminProfit } from './AdminProfit';
import { AdminProviders } from './AdminProviders';
import { AdminRechargePackages } from './AdminRechargePackages';
import { AdminRechargePayments } from './AdminRechargePayments';
import { AdminReports } from './AdminReports';
import { AdminSecuritySettings } from './AdminSecuritySettings';
import { AdminAppUpdate } from './AdminAppUpdate';
import { AdminSetupGuide } from './AdminSetupGuide';
import { AdminSimStock } from './AdminSimStock';
import { AdminStaff } from './AdminStaff';
import { AdminSupport } from './AdminSupport';
import { AdminUnclaimedPayments } from './AdminUnclaimedPayments';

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
  const isPlatformOwner = Boolean(portalSession?.isOwner && !portalSession?.isTenantOwner);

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
        candidate === 'recharge_packages' ||
        candidate === 'coupons' ||
        candidate === 'payments' ||
        candidate === 'plan_payments' ||
        candidate === 'recharge_payments' ||
        candidate === 'unclaimed_payments' ||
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
  const [rechargePackages, setRechargePackages] = useState<RechargePackageRecord[]>([]);
  const [rechargePackagesLoading, setRechargePackagesLoading] = useState<boolean>(true);
  const [rechargePackagesError, setRechargePackagesError] = useState<string | null>(null);
  const [unclaimedRows, setUnclaimedRows] = useState<UnclaimedPaymentRow[]>([]);
  const [unclaimedLoading, setUnclaimedLoading] = useState<boolean>(true);
  const [unclaimedError, setUnclaimedError] = useState<string | null>(null);
  const [paymentAudits, setPaymentAudits] = useState<PaymentAuditRecord[]>([]);
  const [webhookRejections, setWebhookRejections] = useState<WebhookRejectionRecord[]>([]);
  const [paymentPublic, setPaymentPublic] = useState<PaymentPublicSettings>({
    topUpRateBdt: 0.3,
    minTopUpSms: 100,
    payverifyConfigured: false,
    payverifyConnected: false,
    lastTestOk: null,
    lastTestedAt: null,
    lastTestMessageBn: null,
    updatedAt: null,
  });
  const [payverifySummary, setPayverifySummary] = useState<PayVerifyDashboardSummaryDto | null>(
    null
  );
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
  const [announcements, setAnnouncements] = useState<AnnouncementRecord[]>([]);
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
  const [contactWhatsapp, setContactWhatsapp] = useState(publicSettings.contactWhatsapp ?? '');
  const [contactEmail, setContactEmail] = useState(publicSettings.contactEmail);
  const [contactAddress, setContactAddress] = useState(publicSettings.contactAddress);
  const [contactSaving, setContactSaving] = useState(false);
  const [contactNotice, setContactNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [contactFieldErrors, setContactFieldErrors] = useState<
    Partial<Record<'phone' | 'whatsapp' | 'email', string>>
  >({});

  const footerContactAudit = useMemo(
    () => hasPlaceholderOrMissingFooterContact(publicSettings),
    [publicSettings]
  );

  // Admin Security & Session Modal
  const [securityModalOpen, setSecurityModalOpen] = useState(false);
  const [securityNotice, setSecurityNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [securityBusy, setSecurityBusy] = useState(false);

  // Appearance & Accessibility Modal
  const [appearanceModalOpen, setAppearanceModalOpen] = useState(false);

  // SMS Queue refresh & status filter
  const [queueStatusFilter, setQueueStatusFilter] = useState<
    'all' | 'pending' | 'sent' | 'delivered' | 'failed'
  >('all');
  const [queueAutoRefresh, setQueueAutoRefresh] = useState(false);
  const [queueRefreshing, setQueueRefreshing] = useState(false);
  const [queueLastRefreshedAt, setQueueLastRefreshedAt] = useState<number | null>(null);

  const handleRefreshQueue = useCallback(
    async (silent = false) => {
      if (!isOnline) {
        if (!silent) showToast(getBlockedMessage(), 'error');
        return;
      }
      setQueueRefreshing(true);
      try {
        const fresh = await fetchAdminMessagesOnce(effectiveTenantId);
        setAllMessages(fresh);
        setPendingMessages(fresh.filter((m) => m.status === 'pending'));
        setQueueLastRefreshedAt(Date.now());
        markSynced();
        if (!silent) {
          showToast('SMS কিউ রিফ্রেশ করা হয়েছে।', 'success');
        }
      } catch (err) {
        if (!silent) {
          showToast(
            err instanceof Error ? err.message : 'SMS কিউ রিফ্রেশ করা যায়নি।',
            'error'
          );
        }
      } finally {
        setQueueRefreshing(false);
      }
    },
    [effectiveTenantId, isOnline, getBlockedMessage, markSynced]
  );

  const handleRefreshGatewayDevices = useCallback(async () => {
    if (!isOnline) return;
    try {
      const fresh = await fetchGatewayDevicesOnce(effectiveTenantId, {
        includeUnscopedOwnerDevices: isPlatformOwner,
      });
      setGatewayDevices(fresh);
      markSynced();
    } catch {
      // Keep previous devices intact on transient refresh errors (no-flap UI)
    }
  }, [effectiveTenantId, isPlatformOwner, isOnline, markSynced]);

  const handleReloadUnclaimedPayments = useCallback(async () => {
    setUnclaimedLoading(true);
    setUnclaimedError(null);
    try {
      const fresh = await fetchUnclaimedPurchasesOnceForAdmin(effectiveTenantId);
      setUnclaimedRows(fresh);
      markSynced();
    } catch (err) {
      setUnclaimedError(
        err instanceof Error ? err.message : 'অদাবিকৃত পেমেন্ট লোড করা যায়নি।'
      );
    } finally {
      setUnclaimedLoading(false);
    }
  }, [effectiveTenantId, markSynced]);

  useEffect(() => {
    if (activeTab !== 'queue' || !queueAutoRefresh || !isOnline) return;
    const interval = setInterval(() => {
      void handleRefreshQueue(true);
    }, 10000);
    return () => clearInterval(interval);
  }, [activeTab, queueAutoRefresh, isOnline, handleRefreshQueue]);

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
      if (!isSingleUser) {
        void fetchPayVerifyStatusSummaryOnce()
          .then((res) => {
            if (res) setPayverifySummary(res);
          })
          .catch(() => {});
      }
      if (effectiveTenantId) {
        void fetchTenantLicenceStatusApi()
          .then((res) => setTenantLicenceStatus(res))
          .catch(() => {});
      } else {
        setTenantLicenceStatus(null);
      }
    }

    const unsubs: Array<() => void> = [
      subscribePaymentPublicSettings((settings) => {
        setPaymentPublic(settings);
      }, effectiveTenantId),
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
      subscribeGatewayDevices(
        (items) => {
          setGatewayDevices(items);
          markSynced();
        },
        effectiveTenantId,
        { includeUnscopedOwnerDevices: isPlatformOwner }
      ),
      subscribeGatewayAlerts(setGatewayAlerts, effectiveTenantId),
      subscribeGatewayCommands(setGatewayCommands, effectiveTenantId),
      subscribeSimAlertSettings(setSimAlerts, effectiveTenantId),
      subscribeAllPurchasesForAdmin(setAllPurchases, effectiveTenantId),
      subscribeOwnerAlerts(setOwnerAlerts, effectiveTenantId),
      subscribeAllCampaignsForAdmin(setAllCampaigns, effectiveTenantId),
      subscribeAdminSupportTickets(setSupportTickets, effectiveTenantId),
      subscribeAnnouncements(setAnnouncements, effectiveTenantId),
    ];

    if (!isSingleUser) {
      unsubs.push(
        subscribeAllRechargePackagesForAdmin(
          (items) => {
            setRechargePackages(items);
            setRechargePackagesLoading(false);
            setRechargePackagesError(null);
            markSynced();
          },
          effectiveTenantId,
          (errMsg) => {
            setRechargePackagesLoading(false);
            setRechargePackagesError(errMsg);
          }
        ),
        subscribeUnclaimedPurchasesForAdmin(
          (rows) => {
            setUnclaimedRows(rows);
            setUnclaimedLoading(false);
            setUnclaimedError(null);
            markSynced();
          },
          (errMsg) => {
            setUnclaimedLoading(false);
            setUnclaimedError(errMsg);
          },
          effectiveTenantId
        )
      );
    }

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
  }, [adminUser.uid, actorSession.isOwner, effectiveTenantId, isPlatformOwner, isSingleUser, markSynced]);

  useEffect(() => {
    if (reconnectTick === 0 || !actorSession.isOwner) return;
    void evaluateOwnerAlertsApi()
      .then(() => markSynced())
      .catch(() => {});
  }, [reconnectTick, actorSession.isOwner, markSynced]);

  useEffect(() => {
    if (contactModalOpen) {
      setContactPhone(publicSettings.contactPhone);
      setContactWhatsapp(publicSettings.contactWhatsapp ?? '');
      setContactEmail(publicSettings.contactEmail);
      setContactAddress(publicSettings.contactAddress);
      setContactNotice(null);
      setContactFieldErrors({});
    }
  }, [contactModalOpen, publicSettings]);

  const customers = allUsers.filter((u) => u.role === 'customer');
  const totalSmsSold = customers.reduce((sum, c) => sum + (c.totalCreditsGiven || 0), 0);
  const totalPendingParts = pendingMessages.reduce((sum, m) => sum + (m.parts || 0), 0);

  const activeDevices = gatewayDevices.filter((d) => d.status === 'active');
  const onlineDevices = activeDevices.filter((d) => {
    const ms =
      d.lastSeenAt && typeof d.lastSeenAt.toMillis === 'function' ? d.lastSeenAt.toMillis() : null;
    return isDeviceOnline(d.status, ms, nowMs);
  });
  const phoneBundleSummary = useMemo(
    () => computePhoneSyncedBundleSummary(gatewayDevices, simAlerts, nowMs),
    [gatewayDevices, simAlerts, nowMs]
  );
  const effectiveSimRemaining = phoneBundleSummary.remainingSms ?? 0;
  const soldExceedsPhoneBundle =
    phoneBundleSummary.hasSyncedData && totalSmsSold > effectiveSimRemaining;
  const soldPhoneBundleDeficit = soldExceedsPhoneBundle
    ? totalSmsSold - effectiveSimRemaining
    : 0;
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
  const liveGatewayOfflineAlert = useMemo(
    () => buildLiveGatewayOfflineAlert(gatewayDevices, ownerAlerts, nowMs),
    [gatewayDevices, ownerAlerts, nowMs]
  );
  const effectiveActiveAlerts = useMemo(
    () =>
      liveGatewayOfflineAlert ? [liveGatewayOfflineAlert, ...activeOwnerAlerts] : activeOwnerAlerts,
    [liveGatewayOfflineAlert, activeOwnerAlerts]
  );
  const unreadOwnerAlertsCount = effectiveActiveAlerts.filter((a) => !a.isRead).length;
  const pendingApprovalCount = allCampaigns.filter(
    (c) => c.status === 'pending_approval' || c.status === 'reduced_pending_confirm'
  ).length;
  const unreadTicketsCount = supportTickets.filter((t) => t.unreadByAdmin).length;
  const mergedUnclaimedRows = useMemo(() => {
    const byId = new Map<string, UnclaimedPaymentRow>();
    for (const row of unclaimedRows) {
      byId.set(row.id, {
        ...row,
        waitingDurationBn: formatWaitingDurationBn(row.paidAtMs ?? row.createdAtMs, nowMs),
      });
    }
    for (const p of allPurchases) {
      if (byId.has(p.id)) continue;
      const raw = p as unknown as Record<string, unknown>;
      if (!isUnclaimedPaymentRecord(raw)) continue;
      const mapped = mapPurchaseDocToUnclaimedRow(p.id, raw, nowMs);
      if (effectiveTenantId ? mapped.tenantId !== effectiveTenantId : Boolean(mapped.tenantId)) {
        continue;
      }
      byId.set(p.id, mapped);
    }
    return Array.from(byId.values()).sort((a, b) => b.sortMs - a.sortMs);
  }, [unclaimedRows, allPurchases, effectiveTenantId, nowMs]);
  const unclaimedPaidCount = mergedUnclaimedRows.length;

  const queueCounts = useMemo(() => {
    let pending = 0;
    let sent = 0;
    let delivered = 0;
    let failed = 0;
    for (const m of allMessages) {
      if (m.status === 'pending') pending += 1;
      else if (m.status === 'sent') sent += 1;
      else if (m.status === 'delivered') delivered += 1;
      else if (m.status === 'failed') failed += 1;
    }
    return {
      all: allMessages.length,
      pending: Math.max(pending, pendingMessages.length),
      sent,
      delivered,
      failed,
    };
  }, [allMessages, pendingMessages.length]);

  const filteredQueueMessages = useMemo(() => {
    if (queueStatusFilter === 'pending') {
      return pendingMessages.length > 0
        ? pendingMessages
        : allMessages.filter((m) => m.status === 'pending');
    }
    if (queueStatusFilter === 'all') return allMessages;
    return allMessages.filter((m) => m.status === queueStatusFilter);
  }, [allMessages, pendingMessages, queueStatusFilter]);

  const allCandidateSidebarItems: {
    id: AdminTabId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badgeCount?: number;
  }[] = isSingleUser
    ? [
        { id: 'dashboard', label: tr('ড্যাশবোর্ড', 'Dashboard'), icon: LayoutDashboard },
        {
          id: 'alerts',
          label: tr('অ্যালার্ট', 'Alerts'),
          icon: Bell,
          badgeCount: unreadOwnerAlertsCount,
        },
        { id: 'gateway', label: tr('গেটওয়ে ফোন', 'Gateway Phone'), icon: Radio },
        { id: 'gateway_health', label: tr('গেটওয়ে হেলথ', 'Gateway Health'), icon: HeartPulse },
        { id: 'profit', label: tr('খরচের হিসাব', 'Cost Summary'), icon: TrendingUp },
        { id: 'reports', label: tr('রিপোর্ট', 'Reports'), icon: BarChart3 },
        { id: 'simstock', label: tr('SIM স্টক', 'SIM Stock'), icon: Smartphone },
        { id: 'queue', label: tr('SMS কিউ', 'SMS Queue'), icon: ListChecks },
        { id: 'providers', label: tr('প্রোভাইডার', 'Providers'), icon: Building2 },
        { id: 'licences', label: tr('লাইসেন্স', 'Licences'), icon: ShieldCheck },
        { id: 'branding', label: tr('ব্র্যান্ডিং ও CMS', 'Branding & CMS'), icon: Palette },
        { id: 'staff', label: tr('স্টাফ ও অনুমতি', 'Staff & Permissions'), icon: UserCog },
        { id: 'security', label: tr('নিরাপত্তা ও ডোমেইন', 'Security & Domain'), icon: Shield },
        { id: 'app_update', label: tr('অ্যাপ আপডেট', 'App Update'), icon: Download },
        { id: 'backup', label: tr('ব্যাকআপ ও রিস্টোর', 'Backup & Restore'), icon: HardDriveDownload },
        { id: 'health', label: tr('সিস্টেম হেলথ', 'System Health'), icon: Activity },
        { id: 'audits', label: tr('অডিট লগ', 'Audit Log'), icon: ClipboardList },
        { id: 'guide', label: tr('সেটআপ গাইড', 'Setup Guide'), icon: BookOpen },
      ]
    : [
        { id: 'dashboard', label: tr('ড্যাশবোর্ড', 'Dashboard'), icon: LayoutDashboard },
        {
          id: 'alerts',
          label: tr('অ্যালার্ট', 'Alerts'),
          icon: Bell,
          badgeCount: unreadOwnerAlertsCount,
        },
        { id: 'gateway', label: tr('গেটওয়ে ফোন', 'Gateway Phone'), icon: Radio },
        { id: 'gateway_health', label: tr('গেটওয়ে হেলথ', 'Gateway Health'), icon: HeartPulse },
        { id: 'payments', label: tr('পেমেন্ট সেটিংস', 'Payment Settings'), icon: Wallet },
        { id: 'plan_payments', label: tr('প্ল্যান পেমেন্ট', 'Plan Payments'), icon: Banknote },
        { id: 'recharge_payments', label: tr('রিচার্জ পেমেন্ট', 'Recharge Payments'), icon: Coins },
        {
          id: 'unclaimed_payments',
          label: tr('অদাবিকৃত পেমেন্ট', 'Unclaimed Payments'),
          icon: ReceiptText,
          badgeCount: unclaimedPaidCount,
        },
        { id: 'profit', label: tr('লাভের হিসাব', 'Profit & Cost'), icon: TrendingUp },
        { id: 'reports', label: tr('রিপোর্ট', 'Reports'), icon: BarChart3 },
        { id: 'customers', label: tr('গ্রাহক তালিকা', 'Customers'), icon: Users },
        {
          id: 'abuse',
          label: tr('সুরক্ষা ও অনুমোদন', 'Abuse & Approvals'),
          icon: ShieldAlert,
          badgeCount: pendingApprovalCount,
        },
        {
          id: 'support',
          label: tr('সাপোর্ট', 'Support'),
          icon: LifeBuoy,
          badgeCount: unreadTicketsCount,
        },
        { id: 'announcements', label: tr('ঘোষণা ব্যানার', 'Announcements'), icon: Megaphone },
        { id: 'plans', label: tr('প্ল্যান সম্পাদনা', 'Plans'), icon: CreditCard },
        { id: 'recharge_packages', label: tr('রিচার্জ প্যাকেজ', 'Recharge Packages'), icon: Package },
        { id: 'coupons', label: tr('কুপন', 'Coupons'), icon: Tag },
        { id: 'simstock', label: tr('SIM স্টক', 'SIM Stock'), icon: Smartphone },
        { id: 'queue', label: tr('SMS কিউ', 'SMS Queue'), icon: ListChecks },
        { id: 'providers', label: tr('প্রোভাইডার', 'Providers'), icon: Building2 },
        { id: 'licences', label: tr('লাইসেন্স', 'Licences'), icon: ShieldCheck },
        { id: 'branding', label: tr('ব্র্যান্ডিং ও CMS', 'Branding & CMS'), icon: Palette },
        { id: 'staff', label: tr('স্টাফ ও অনুমতি', 'Staff & Permissions'), icon: UserCog },
        { id: 'security', label: tr('নিরাপত্তা ও ডোমেইন', 'Security & Domain'), icon: Shield },
        { id: 'app_update', label: tr('অ্যাপ আপডেট', 'App Update'), icon: Download },
        { id: 'backup', label: tr('ব্যাকআপ ও রিস্টোর', 'Backup & Restore'), icon: HardDriveDownload },
        { id: 'health', label: tr('সিস্টেম হেলথ', 'System Health'), icon: Activity },
        { id: 'audits', label: tr('অডিট লগ', 'Audit Log'), icon: ClipboardList },
        { id: 'guide', label: tr('সেটআপ গাইড', 'Setup Guide'), icon: BookOpen },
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
  const activePageTitle =
    sidebarItems.find((item) => item.id === activeTab)?.label ?? tr('ড্যাশবোর্ড', 'Dashboard');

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
    await logoutAccount('admin');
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
      await logoutAllDevicesApi('admin');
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
    if (contactSaving) return;
    setContactNotice(null);
    setContactFieldErrors({});

    if (!isOnline) {
      const msg = getBlockedMessage();
      setContactNotice({ ok: false, text: msg });
      showToast(msg, 'error');
      return;
    }

    const errors: Partial<Record<'phone' | 'whatsapp' | 'email', string>> = {};
    const phoneCheck = validateBdContactPhone(contactPhone);
    if (!phoneCheck.ok) {
      errors.phone = tr(phoneCheck.errorBn, phoneCheck.errorEn);
    }
    const waCheck = validateBdContactPhone(contactWhatsapp);
    if (!waCheck.ok) {
      errors.whatsapp = tr(waCheck.errorBn, waCheck.errorEn);
    }
    const trimmedEmail = contactEmail.trim();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      errors.email = tr('সঠিক সাপোর্ট ইমেইল ঠিকানা দিন।', 'Enter a valid support email address.');
    }

    if (Object.keys(errors).length > 0) {
      setContactFieldErrors(errors);
      const firstErr = Object.values(errors)[0];
      if (firstErr) showToast(firstErr, 'error');
      return;
    }

    setContactSaving(true);
    try {
      await savePublicContactSettings({
        contactPhone: phoneCheck.ok ? phoneCheck.normalized : contactPhone.trim(),
        contactWhatsapp: waCheck.ok ? waCheck.normalized : contactWhatsapp.trim(),
        contactEmail: trimmedEmail,
        contactAddress: contactAddress.trim(),
      });
      const okMsg = tr('যোগাযোগের তথ্য সংরক্ষিত হয়েছে।', 'Footer contact details saved.');
      setContactNotice({ ok: true, text: okMsg });
      showToast(okMsg, 'success');
      setTimeout(() => setContactModalOpen(false), 500);
    } catch (err) {
      const errMsg =
        err instanceof Error
          ? err.message
          : tr('যোগাযোগের তথ্য সংরক্ষণ করা যায়নি।', 'Failed to save contact details.');
      setContactNotice({ ok: false, text: errMsg });
      showToast(errMsg, 'error');
    } finally {
      setContactSaving(false);
    }
  };

  return (
    <div
      className="min-h-screen page-canvas-warm bg-[#FAF6F0] text-[#1A2E2A] flex flex-col lg:flex-row"
      data-testid="admin-panel-shell"
    >
      <a href="#main-content" className="skip-to-content">
        {tr('মূল অংশে যান', 'Skip to content')}
      </a>
      {/* Desktop Sidebar */}
      <aside className="no-print sidebar-teal hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-[#E8E2D9] z-30">
        <div className="sidebar-divider h-16 px-5 flex items-center justify-between border-b border-[#F0EAE1]">
          <button
            type="button"
            onClick={() => handleSelectTab('dashboard')}
            aria-label="অ্যাডমিন ড্যাশবোর্ড"
            className="cursor-pointer min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E9A426] rounded-lg"
          >
            <BrandWordmark size="md" />
          </button>
          <span className="sidebar-role-badge px-2 py-0.5 rounded-md text-[11px] font-bold shrink-0">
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
                aria-current={active ? 'page' : undefined}
                data-active={active ? 'true' : 'false'}
                onClick={() => handleSelectTab(item.id)}
                className={`sidebar-nav-item w-full min-h-[42px] px-3.5 py-2 rounded-xl text-sm font-semibold flex items-center justify-between gap-2 transition-all cursor-pointer ${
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
                  <span
                    data-testid={
                      item.id === 'alerts'
                        ? 'sidebar-alerts-unread-badge'
                        : `sidebar-badge-${item.id}`
                    }
                    className="px-2 py-0.5 rounded-full bg-[#E9A426] text-[#1A2E2A] text-[11px] font-bold tabular-nums shrink-0"
                  >
                    {formatNumber(item.badgeCount)}
                  </span>
                )}
              </button>
            );
          })}

          <div className="sidebar-divider pt-3 mt-3 border-t border-[#F0EAE1] space-y-1">
            {actorSession.isOwner && (
              <button
                type="button"
                onClick={() => setContactModalOpen(true)}
                className="sidebar-nav-item w-full min-h-[42px] px-3.5 py-2 rounded-xl text-sm font-semibold text-[#44544F] hover:bg-[#FAF6F0] hover:text-[#122622] flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Settings className="sidebar-icon w-4 h-4 shrink-0" />
                  <span className="truncate">{tr('ফুটার যোগাযোগ', 'Footer Contact')}</span>
                </span>
                {footerContactAudit.needsAttention && (
                  <span
                    aria-label={tr('যোগাযোগ তথ্য অসম্পূর্ণ', 'Incomplete footer contact info')}
                    className="w-2.5 h-2.5 rounded-full bg-[#E9A426] shrink-0"
                  />
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => setAppearanceModalOpen(true)}
              data-testid="admin-appearance-btn"
              className="sidebar-nav-item w-full min-h-[42px] px-3.5 py-2 rounded-xl text-sm font-semibold text-[#44544F] hover:bg-[#FAF6F0] hover:text-[#122622] flex items-center gap-3 cursor-pointer"
            >
              <SlidersHorizontal className="sidebar-icon w-4 h-4 shrink-0" />
              <span>{tr('থিম ও ভাষা', 'Theme & Language')}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSecurityNotice(null);
                setSecurityModalOpen(true);
              }}
              className="sidebar-nav-item w-full min-h-[42px] px-3.5 py-2 rounded-xl text-sm font-semibold text-[#44544F] hover:bg-[#FAF6F0] hover:text-[#122622] flex items-center gap-3 cursor-pointer"
            >
              <Lock className="sidebar-icon w-4 h-4 shrink-0" />
              <span>{tr('নিরাপত্তা ও সেশন', 'Security & Sessions')}</span>
            </button>
          </div>
        </nav>

        <div className="sidebar-divider p-4 border-t border-[#F0EAE1] space-y-3">
          <div className="min-w-0">
            <div data-no-translate="true" className="sidebar-user-name text-sm font-bold text-[#122622] truncate">{adminUser.name}</div>
            <div data-no-translate="true" className="sidebar-user-email text-xs text-[#5A6A65] truncate">{adminUser.email}</div>
          </div>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            data-testid="admin-signout-btn"
            className="sidebar-footer-btn sidebar-footer-btn-danger w-full min-h-[42px] px-3.5 py-2 rounded-xl border border-[#E5DED3] text-sm font-semibold text-[#5A6A65] hover:text-[#9B1C1C] hover:border-[#F0C8C8] hover:bg-[#FDF2F2] flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            {tr('অ্যাডমিন লগআউট', 'Admin Sign Out')}
          </button>
        </div>
      </aside>

      {/* Mobile Compact Header + Always-Visible Admin Identity */}
      <header className="no-print topbar-warm lg:hidden sticky top-0 z-30 bg-[#FAF6F0]/95 backdrop-blur-md border-b border-[#E6DDD0]">
        <div className="min-h-[54px] px-3 py-1.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => handleSelectTab('dashboard')}
              aria-label="সুপার অ্যাডমিন ড্যাশবোর্ড"
              className="cursor-pointer min-w-0"
            >
              <BrandWordmark size="sm" />
            </button>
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
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#4E5E59] hover:bg-white cursor-pointer"
            >
              <Lock className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              aria-label="লগআউট"
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#5C6B66] hover:bg-white cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
        <div
          data-testid="admin-mobile-identity"
          className="px-3 py-1.5 border-t border-[#E6DDD0]/80 bg-[#FAF6F0]/95 flex items-center justify-between gap-2 text-[11px]"
        >
          <div className="min-w-0 flex items-center gap-1.5 truncate">
            <span
              data-testid="admin-mobile-page-title"
              className="font-bold text-[#1A2E2A] shrink-0"
            >
              {activePageTitle}
            </span>
            <span className="text-[#8E9B96] shrink-0">·</span>
            <span data-no-translate="true" className="font-semibold text-[#1A2E2A] truncate">
              {adminUser.name}
            </span>
          </div>
          <span
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-bold shrink-0 ${
              actorSession.isOwner
                ? 'bg-[#EAF4F2] text-[#0E6B5C] border-[#CBE5DF]'
                : 'bg-[#FEF3D9] text-[#7A4B00] border-[#F1CF85]'
            }`}
          >
            <ShieldCheck className="w-3 h-3" />
            {actorSession.isOwner ? tr('মালিক', 'Owner') : roleBadgeLabel}
          </span>
        </div>
      </header>

      {/* Main Content */}
      <main id="main-content" className="flex-1 lg:pl-64 pb-24 lg:pb-10">
        {toast && (
          <div
            role="status"
            className={`no-print dark-toast-raised fixed bottom-20 lg:bottom-6 right-4 lg:right-6 z-50 max-w-sm rounded-xl px-4 py-3 shadow-lg border border-l-4 text-sm font-semibold ${
              toast.type === 'error'
                ? 'bg-[#FDF2F2] border-[#F5C6C6] border-l-[#B42318] dark:border-l-[#FCA5A5] text-[#9B1C1C]'
                : 'bg-[#ECF7F4] border-[#B8E2D7] border-l-[#0E6B5C] dark:border-l-[#2FBF9B] text-[#0A5247]'
            }`}
          >
            {toast.msg}
          </div>
        )}

        {/* Desktop Admin Identity Strip */}
        <div
          className="no-print topbar-warm hidden lg:flex h-15 bg-[#FAF6F0]/95 backdrop-blur-sm border-b border-[#E6DDD0] px-8 items-center justify-between gap-4"
          data-testid="admin-header-identity"
        >
          <div className="flex items-center gap-3 text-xs font-semibold text-[#1A2E2A] min-w-0">
            <span
              data-testid="admin-desktop-page-title"
              className="text-base font-bold text-[#1A2E2A] shrink-0"
            >
              {activePageTitle}
            </span>
            <span className="h-4 w-px bg-[#DFD7C8] shrink-0" aria-hidden="true" />
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-bold shrink-0 ${
                actorSession.isOwner
                  ? 'bg-[#EAF4F2] text-[#0E6B5C] border-[#CBE5DF]'
                  : 'bg-[#FEF3D9] text-[#7A4B00] border-[#F1CF85]'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              {roleBadgeLabel}
            </span>
            <span data-no-translate="true" className="text-[#1A2E2A] font-bold truncate">
              {adminUser.name}
            </span>
            <span className="text-[#B8B0A2] shrink-0">·</span>
            <span data-no-translate="true" className="text-[#5C6B66] truncate">
              {adminUser.email}
            </span>
          </div>
          <div className="flex items-center gap-2.5 text-xs text-[#5C6B66] shrink-0">
            <span>{isSingleUser ? 'Single-User মোড' : 'Provider মোড'}</span>
            <QuickThemeLangControls />
            <button
              type="button"
              onClick={() => {
                setSecurityNotice(null);
                setSecurityModalOpen(true);
              }}
              className="btn-secondary-teal min-h-[40px] px-3 py-1 rounded-xl font-semibold cursor-pointer"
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
                <AdminLaunchChecklist
                  onNavigateTab={handleSelectTab}
                  plans={plans}
                  gatewayDevices={gatewayDevices}
                  simStockEntries={simStockEntries}
                  messages={allMessages}
                  publicSettings={publicSettings}
                  isSingleUser={isSingleUser}
                />
              )}

              {/* Unread Owner Proactive Alerts Strip */}
              {effectiveActiveAlerts.length > 0 && (
                <div
                  role="alert"
                  data-testid="dashboard-owner-alerts-banner"
                  className="card-surface p-4 border-2 border-[#9B1C1C]/30 bg-[#FDF2F2] flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Bell className="w-5 h-5 text-[#9B1C1C] shrink-0" />
                    <div className="text-sm text-[#7F1D1D] leading-snug">
                      <strong className="font-bold">
                        {formatNumber(effectiveActiveAlerts.length)}টি সক্রিয় সিস্টেম অ্যালার্ট
                      </strong>
                      {unreadOwnerAlertsCount > 0 && (
                        <span className="ml-1.5 text-xs">
                          ({formatNumber(unreadOwnerAlertsCount)}টি অপঠিত)
                        </span>
                      )}
                      : {effectiveActiveAlerts[0].titleBn}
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

              {/* Sold Credit Exceeds Phone-Synced SIM Bundle Warning Card (Provider mode only) */}
              {!isSingleUser && soldExceedsPhoneBundle && (
                <div
                  role="alert"
                  data-testid="sold-exceeds-stock-warning"
                  className="card-surface p-5 border-2 border-[#E9A426] bg-[#FFFDF8] flex items-start gap-3.5"
                >
                  <AlertTriangle className="w-6 h-6 text-[#E9A426] shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <div className="text-base font-bold text-[#7A4F00]">
                      বিক্রি করা SMS ক্রেডিট ফোনের SIM বান্ডেলের চেয়ে বেশি!
                    </div>
                    <p className="text-sm text-[#6B4A0D] leading-relaxed tabular-nums">
                      গ্রাহকদের দেওয়া মোট ক্রেডিট <strong>{formatNumber(totalSmsSold)} SMS</strong>, কিন্তু ফোনে অবশিষ্ট SIM বান্ডেল আছে{' '}
                      <strong>{formatNumber(effectiveSimRemaining)} SMS</strong> (ঘাটতি {formatNumber(soldPhoneBundleDeficit)} SMS)।
                    </p>
                  </div>
                </div>
              )}

              {/* Live Operational KPI Layout — Distinct Tinted Header Rhythm */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <button
                  type="button"
                  onClick={() => handleSelectTab('gateway')}
                  data-testid="dashboard-kpi-gateway"
                  className="card-surface overflow-hidden text-left cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0E6B5C]"
                >
                  <div className="card-header-teal px-4 py-2.5 flex items-center justify-between gap-1">
                    <div className="flex items-center gap-2 text-xs font-bold text-[#0E6B5C]">
                      <Smartphone className="w-3.5 h-3.5 shrink-0" />
                      <span>গেটওয়ে ফোন</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <LastKnownBadge />
                      <ArrowUpRight className="w-3.5 h-3.5 text-[#5C6B66] group-hover:text-[#0E6B5C] transition-colors" />
                    </div>
                  </div>
                  <div className="p-4 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                          onlineDevices.length > 0 ? 'bg-[#16A34A]' : 'bg-[#9AA8A3]'
                        }`}
                      />
                      <div
                        data-testid="admin-gateway-status"
                        className="text-2xl font-bold text-[#1A2E2A] tabular-nums"
                      >
                        {onlineDevices.length > 0
                          ? `${formatNumber(onlineDevices.length)} অনলাইন`
                          : 'অফলাইন'}
                      </div>
                    </div>
                    <div className="text-xs text-[#5C6B66] tabular-nums">
                      সক্রিয় যুক্ত ফোন: {formatNumber(activeDevices.length)}টি
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectTab('simstock')}
                  data-testid="dashboard-kpi-simstock"
                  className="card-surface overflow-hidden text-left cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0E6B5C]"
                >
                  <div className="card-header-teal px-4 py-2.5 flex items-center justify-between gap-1">
                    <div className="flex items-center gap-2 text-xs font-bold text-[#0E6B5C]">
                      <Wallet className="w-3.5 h-3.5 shrink-0" />
                      <span>অবশিষ্ট SIM বান্ডেল</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <LastKnownBadge />
                      <ArrowUpRight className="w-3.5 h-3.5 text-[#5C6B66] group-hover:text-[#0E6B5C] transition-colors" />
                    </div>
                  </div>
                  <div className="p-4 space-y-1.5">
                    <div
                      data-testid="admin-sim-remaining"
                      className={`text-3xl font-bold tabular-nums ${
                        phoneBundleSummary.hasSyncedData &&
                        (effectiveSimRemaining <= simAlerts.thresholdLow ||
                          (!isSingleUser && soldExceedsPhoneBundle))
                          ? 'text-[#9B1C1C]'
                          : 'brand-text'
                      }`}
                    >
                      {phoneBundleSummary.hasSyncedData ? formatNumber(effectiveSimRemaining) : '—'}
                    </div>
                    <div className="text-xs text-[#5C6B66] tabular-nums">
                      {phoneBundleSummary.hasSyncedData
                        ? phoneBundleSummary.anyPhoneOnline
                          ? 'ফোন থেকে sync করা'
                          : `শেষ sync: ${formatRelativeLastSeenBn(phoneBundleSummary.lastSyncedMs, nowMs)}, ফোন অফলাইন`
                        : 'ফোন থেকে sync হয়নি'}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleSelectTab('queue')}
                  data-testid="dashboard-kpi-queue"
                  className="card-surface overflow-hidden text-left cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0E6B5C]"
                >
                  <div className="card-header-marigold px-4 py-2.5 flex items-center justify-between gap-1">
                    <div className="flex items-center gap-2 text-xs font-bold text-[#8A5600]">
                      <Clock className="w-3.5 h-3.5 shrink-0" />
                      <span>কিউতে অপেক্ষমাণ</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <LastKnownBadge />
                      <ArrowUpRight className="w-3.5 h-3.5 text-[#8A5600] transition-colors" />
                    </div>
                  </div>
                  <div className="p-4 space-y-1.5">
                    <div
                      data-testid="admin-total-queue"
                      className="text-3xl font-bold text-[#9A5E06] tabular-nums"
                    >
                      {formatNumber(pendingMessages.length)}
                    </div>
                    <div className="text-xs text-[#5C6B66] tabular-nums">
                      মোট পার্ট: {formatNumber(totalPendingParts)} SMS
                    </div>
                  </div>
                </button>

                {isSingleUser ? (
                  <button
                    type="button"
                    onClick={() => handleSelectTab('reports')}
                    data-testid="dashboard-kpi-reports"
                    className="card-surface overflow-hidden text-left cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0E6B5C]"
                  >
                    <div className="card-header-ivory px-4 py-2.5 flex items-center justify-between gap-1">
                      <div className="flex items-center gap-2 text-xs font-bold text-[#1A2E2A]">
                        <BarChart3 className="w-3.5 h-3.5 brand-text shrink-0" />
                        <span>আজ পাঠানো / ব্যর্থ</span>
                      </div>
                      <ArrowUpRight className="w-3.5 h-3.5 text-[#5C6B66] group-hover:text-[#0E6B5C] transition-colors" />
                    </div>
                    <div className="p-4 space-y-1.5">
                      <div className="text-2xl font-bold text-[#1A2E2A] tabular-nums">
                        {formatNumber(todayStats.sent)} /{' '}
                        <span className="text-[#9B1C1C]">{formatNumber(todayStats.failed)}</span>
                      </div>
                      <div className="text-xs brand-text font-semibold tabular-nums">
                        ডেলিভারি: {formatNumber(todayStats.delivered)}
                      </div>
                    </div>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleSelectTab('customers')}
                    data-testid="dashboard-kpi-customers"
                    className="card-surface overflow-hidden text-left cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0E6B5C]"
                  >
                    <div className="card-header-ivory px-4 py-2.5 flex items-center justify-between gap-1">
                      <div className="flex items-center gap-2 text-xs font-bold text-[#1A2E2A]">
                        <Users className="w-3.5 h-3.5 brand-text shrink-0" />
                        <span>মোট গ্রাহক ও বিক্রি</span>
                      </div>
                      <ArrowUpRight className="w-3.5 h-3.5 text-[#5C6B66] group-hover:text-[#0E6B5C] transition-colors" />
                    </div>
                    <div className="p-4 space-y-1.5">
                      <div
                        data-testid="admin-total-customers"
                        className="text-3xl font-bold text-[#1A2E2A] tabular-nums"
                      >
                        {formatNumber(customers.length)}
                      </div>
                      <div data-testid="admin-total-sold" className="text-xs brand-text font-semibold tabular-nums">
                        বিক্রি: {formatNumber(totalSmsSold)} SMS
                      </div>
                    </div>
                  </button>
                )}
              </div>

              {isSingleUser && boundLicenceDevice && (
                <div className="card-surface p-4 flex flex-wrap items-center justify-between gap-2 text-sm">
                  <div className="flex items-center gap-2 font-semibold text-[#1A2E2A]">
                    <ShieldCheck className="w-4 h-4 brand-text" />
                    <span>
                      লাইসেন্স অবস্থা:{' '}
                      {getLicenceStatusLabelBn(boundLicenceDevice.licenceStatus || 'active')}
                    </span>
                  </div>
                  <div className="text-xs text-[#5C6B66] tabular-nums">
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
                    className="card-surface p-5 text-left cursor-pointer flex items-start gap-3.5"
                  >
                    <span className="w-10 h-10 rounded-xl icon-tile-teal flex items-center justify-center shrink-0">
                      <Smartphone className="w-5 h-5" />
                    </span>
                    <div className="space-y-1 min-w-0">
                      <div className="text-sm font-bold text-[#1A2E2A]">গেটওয়ে ফোন</div>
                      <div className="text-xs text-[#5C6B66]">ফোন পেয়ারিং, রিমোট কন্ট্রোল ও SIM লাইভ স্ট্যাটাস</div>
                    </div>
                  </button>
                )}

                {canActorAccessTab(actorSession, 'reports') && (
                  <button
                    type="button"
                    onClick={() => handleSelectTab('reports')}
                    className="card-surface p-5 text-left cursor-pointer flex items-start gap-3.5"
                  >
                    <span className="w-10 h-10 rounded-xl icon-tile-teal flex items-center justify-center shrink-0">
                      <BarChart3 className="w-5 h-5" />
                    </span>
                    <div className="space-y-1 min-w-0">
                      <div className="text-sm font-bold text-[#1A2E2A]">সম্পূর্ণ রিপোর্ট</div>
                      <div className="text-xs text-[#5C6B66]">SMS ডেলিভারি, ফিল্টার ও ব্যর্থতার কারণ</div>
                    </div>
                  </button>
                )}

                {canActorAccessTab(actorSession, 'profit') && (
                  <button
                    type="button"
                    onClick={() => handleSelectTab('profit')}
                    className="card-surface p-5 text-left cursor-pointer flex items-start gap-3.5"
                  >
                    <span className="w-10 h-10 rounded-xl icon-tile-marigold flex items-center justify-center shrink-0">
                      <TrendingUp className="w-5 h-5" />
                    </span>
                    <div className="space-y-1 min-w-0">
                      <div className="text-sm font-bold text-[#1A2E2A]">
                        {isSingleUser ? 'খরচের হিসাব' : 'লাভ ও খরচের হিসাব'}
                      </div>
                      <div className="text-xs text-[#5C6B66]">
                        {isSingleUser
                          ? 'SIM বান্ডেল খরচ ও প্রতি SMS ব্যয় বিশ্লেষণ'
                          : 'নিশ্চিত আয়, বান্ডেল খরচ ও আনুমানিক লাভ'}
                      </div>
                    </div>
                  </button>
                )}

                {!isSingleUser && canActorAccessTab(actorSession, 'payments') && (() => {
                  const pvDash = payverifySummary
                    ? {
                        status: payverifySummary.status,
                        labelBn:
                          payverifySummary.status === 'connected'
                            ? 'সংযুক্ত আছে'
                            : payverifySummary.status === 'untested'
                              ? 'পরীক্ষা করা হয়নি'
                              : 'সংযোগ বিচ্ছিন্ন',
                        lastTestedAt:
                          payverifySummary.lastTestedAt ?? paymentPublic.lastTestedAt ?? null,
                        reasonBn: payverifySummary.reasonBn,
                      }
                    : paymentPublic.payverifyConnected
                      ? {
                          status: 'connected' as const,
                          labelBn: 'সংযুক্ত আছে',
                          lastTestedAt: paymentPublic.lastTestedAt ?? null,
                          reasonBn: null,
                        }
                      : paymentPublic.payverifyConfigured && paymentPublic.lastTestOk !== false
                        ? {
                            status: 'untested' as const,
                            labelBn: 'পরীক্ষা করা হয়নি',
                            lastTestedAt: paymentPublic.lastTestedAt ?? null,
                            reasonBn: 'সংরক্ষিত তথ্য যাচাই করতে পরীক্ষা করুন।',
                          }
                        : {
                            status: 'disconnected' as const,
                            labelBn: 'সংযোগ বিচ্ছিন্ন',
                            lastTestedAt: paymentPublic.lastTestedAt ?? null,
                            reasonBn:
                              paymentPublic.lastTestOk === false &&
                              paymentPublic.lastTestMessageBn
                                ? paymentPublic.lastTestMessageBn
                                : null,
                          };
                  return (
                    <button
                      type="button"
                      onClick={() => handleSelectTab('payments')}
                      data-testid="admin-payverify-integration-card"
                      className="card-surface p-5 text-left cursor-pointer space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-9 h-9 rounded-xl icon-tile-teal flex items-center justify-center shrink-0">
                            <CreditCard className="w-4 h-4" />
                          </span>
                          <div className="text-sm font-bold text-[#1A2E2A] truncate">
                            PayVerify ইন্টিগ্রেশন
                          </div>
                        </div>
                        <span
                          data-testid="admin-payverify-card-badge"
                          className={`shrink-0 ${
                            pvDash.status === 'connected'
                              ? 'status-pill-success'
                              : pvDash.status === 'untested'
                                ? 'status-pill-neutral'
                                : 'status-pill-danger'
                          }`}
                        >
                          {pvDash.status === 'connected' ? (
                            <span
                              className="w-2 h-2 rounded-full bg-[#16A34A]"
                              aria-hidden="true"
                            />
                          ) : pvDash.status === 'untested' ? (
                            <Clock className="w-3 h-3" aria-hidden="true" />
                          ) : (
                            <Unlink2 className="w-3 h-3" aria-hidden="true" />
                          )}
                          {pvDash.labelBn}
                        </span>
                      </div>
                      {pvDash.reasonBn && pvDash.status !== 'connected' && (
                        <div
                          className={`text-xs leading-snug line-clamp-2 ${
                            pvDash.status === 'disconnected'
                              ? 'text-[#9B1C1C]'
                              : 'text-[#5C6B66]'
                          }`}
                        >
                          {pvDash.reasonBn}
                        </div>
                      )}
                      <div className="text-xs text-[#5C6B66] tabular-nums">
                        সর্বশেষ পরীক্ষা:{' '}
                        {pvDash.lastTestedAt
                          ? formatDateTime(new Date(pvDash.lastTestedAt))
                          : 'এখনও পরীক্ষা করা হয়নি'}
                      </div>
                    </button>
                  );
                })()}

                {actorSession.isOwner && (
                  <button
                    type="button"
                    onClick={() => handleSelectTab(isSingleUser ? 'branding' : 'licences')}
                    className="card-surface p-5 text-left cursor-pointer flex items-start gap-3.5"
                  >
                    <span className="w-10 h-10 rounded-xl icon-tile-marigold flex items-center justify-center shrink-0">
                      <Shield className="w-5 h-5" />
                    </span>
                    <div className="space-y-1 min-w-0">
                      <div className="text-sm font-bold text-[#1A2E2A]">
                        {isSingleUser ? 'ব্র্যান্ডিং ও এডিশন' : 'লাইসেন্স ব্যবস্থাপনা'}
                      </div>
                      <div className="text-xs text-[#5C6B66]">
                        {isSingleUser
                          ? 'ব্র্যান্ডের নাম, লোগো, রঙ এবং এডিশন মোড নিয়ন্ত্রণ করুন'
                          : 'ক্রেতার লাইসেন্স তৈরি, মেয়াদ, বাইন্ডিং ও অডিট লগ'}
                      </div>
                    </div>
                  </button>
                )}
              </div>

              {canActorAccessTab(actorSession, 'profit') && (
                <AdminCostMarginWidget
                  simStockEntries={simStockEntries}
                  purchases={allPurchases}
                  plans={plans}
                  isSingleUser={isSingleUser}
                  onNavigateTab={handleSelectTab}
                />
              )}
            </div>
          )}

          {activeTab === 'alerts' && canActorAccessTab(actorSession, 'alerts') && (
            <AdminAlerts
              actorSession={actorSession}
              alerts={ownerAlerts}
              rules={ownerAlertRules}
              gatewayDevices={gatewayDevices}
              onNavigateTab={handleAlertTargetNavigate}
              onShowToast={showToast}
            />
          )}

          {activeTab === 'gateway' && canActorAccessTab(actorSession, 'gateway') && (
            <AdminGatewayPhone
              adminUid={adminUser.uid}
              actorSession={actorSession}
              devices={gatewayDevices}
              messages={allMessages}
              alerts={gatewayAlerts}
              alertSettings={simAlerts}
              commands={gatewayCommands}
              onRefreshDevices={handleRefreshGatewayDevices}
              onShowToast={showToast}
            />
          )}

          {activeTab === 'gateway_health' && canActorAccessTab(actorSession, 'gateway_health') && (
            <AdminGatewayHealth
              devices={gatewayDevices}
              messages={allMessages}
              simStockEntries={simStockEntries}
              gatewayAlerts={gatewayAlerts}
              ownerAlerts={ownerAlerts}
              nowMs={nowMs}
              onNavigateTab={handleSelectTab}
            />
          )}

          {activeTab === 'payments' && !isSingleUser && canActorAccessTab(actorSession, 'payments') && (
            <AdminPayments
              actorSession={actorSession}
              purchases={allPurchases}
              audits={paymentAudits}
              rejections={webhookRejections}
              onShowToast={showToast}
              onPaymentConfigChanged={setPayverifySummary}
            />
          )}

          {activeTab === 'plan_payments' &&
            !isSingleUser &&
            canActorAccessTab(actorSession, 'plan_payments') && (
              <AdminPlanPayments
                purchases={allPurchases}
                plans={plans}
                users={allUsers}
                nowMs={nowMs}
                onShowToast={showToast}
              />
            )}

          {activeTab === 'recharge_payments' &&
            !isSingleUser &&
            canActorAccessTab(actorSession, 'recharge_payments') && (
              <AdminRechargePayments
                purchases={allPurchases}
                users={allUsers}
                nowMs={nowMs}
                onShowToast={showToast}
              />
            )}

          {activeTab === 'profit' && canActorAccessTab(actorSession, 'profit') && (
            <AdminProfit
              actorSession={actorSession}
              brandName={branding.brandName}
              isSingleUserMode={isSingleUser}
              purchases={allPurchases}
              simStock={simStockEntries}
              gatewayDevices={gatewayDevices}
              nowMs={nowMs}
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
              supportTickets={supportTickets}
              inspectUserId={inspectCustomerId}
              onClearInspectUser={() => setInspectCustomerId(null)}
              onShowToast={showToast}
            />
          )}

          {activeTab === 'abuse' && !isSingleUser && canActorAccessTab(actorSession, 'abuse') && (
            <AdminAbuseControl
              actorSession={actorSession}
              campaigns={allCampaigns}
              onShowToast={showToast}
            />
          )}

          {activeTab === 'support' && !isSingleUser && canActorAccessTab(actorSession, 'support') && (
            <AdminSupport tickets={supportTickets} onShowToast={showToast} />
          )}

          {activeTab === 'announcements' && !isSingleUser && actorSession.isOwner && (
            <AdminAnnouncements
              adminUid={adminUser.uid}
              tenantId={effectiveTenantId}
              announcements={announcements}
              onShowToast={showToast}
            />
          )}

          {activeTab === 'plans' && !isSingleUser && canActorAccessTab(actorSession, 'plans') && (
            <AdminPlansEditor plans={plans} loading={plansLoading} onShowToast={showToast} />
          )}

          {activeTab === 'recharge_packages' &&
            !isSingleUser &&
            canActorAccessTab(actorSession, 'recharge_packages') && (
              <AdminRechargePackages
                packages={rechargePackages}
                loading={rechargePackagesLoading}
                errorMsg={rechargePackagesError}
                tenantId={effectiveTenantId}
                onShowToast={showToast}
              />
            )}

          {activeTab === 'coupons' && !isSingleUser && canActorAccessTab(actorSession, 'coupons') && (
            <AdminCoupons actorSession={actorSession} onShowToast={showToast} />
          )}

          {activeTab === 'simstock' && canActorAccessTab(actorSession, 'simstock') && (
            <AdminSimStock
              adminUid={adminUser.uid}
              actorSession={actorSession}
              entries={simStockEntries}
              gatewayDevices={gatewayDevices}
              nowMs={nowMs}
              alertSettings={simAlerts}
              totalCreditsSold={isSingleUser ? 0 : totalSmsSold}
              onShowToast={showToast}
            />
          )}

          {activeTab === 'providers' && actorSession.isOwner && !effectiveTenantId && (
            <AdminProviders onShowToast={showToast} />
          )}

          {activeTab === 'licences' && actorSession.isOwner && (
            <AdminLicences
              licences={licences}
              audits={licenceAudits}
              tenantStatus={effectiveTenantId ? tenantLicenceStatus : null}
              onRefreshTenantStatus={refreshTenantLicence}
              onShowToast={showToast}
            />
          )}

          {activeTab === 'branding' && actorSession.isOwner && (
            <AdminBranding
              editionAudits={editionAudits}
              publicSiteContent={publicSiteContent}
              onShowToast={showToast}
            />
          )}

          {activeTab === 'staff' && actorSession.isOwner && (
            <AdminStaff onShowToast={showToast} />
          )}

          {activeTab === 'unclaimed_payments' &&
            !isSingleUser &&
            canActorAccessTab(actorSession, 'unclaimed_payments') && (
              <AdminUnclaimedPayments
                items={mergedUnclaimedRows}
                loading={unclaimedLoading}
                errorMsg={unclaimedError}
                onRetry={handleReloadUnclaimedPayments}
                onShowToast={showToast}
                nowMs={nowMs}
              />
            )}

          {activeTab === 'security' && actorSession.isOwner && (
            <AdminSecuritySettings customers={customers} onShowToast={showToast} />
          )}

          {activeTab === 'app_update' && actorSession.isOwner && !effectiveTenantId && (
            <AdminAppUpdate
              onShowToast={showToast}
              publisherName={adminUser.name}
              publisherEmail={adminUser.email}
            />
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
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-2xl sm:text-3xl font-bold text-[#122622]">SMS কিউ</h1>
                  <p className="text-xs text-[#5A6A65] mt-0.5 tabular-nums">
                    অপেক্ষমাণ: {formatNumber(queueCounts.pending)}টি · মোট রেকর্ড: {formatNumber(queueCounts.all)}টি
                    {queueLastRefreshedAt
                      ? ` · সর্বশেষ রিফ্রেশ: ${new Date(queueLastRefreshedAt).toLocaleTimeString('bn-BD')}`
                      : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    data-testid="sms-queue-refresh-btn"
                    disabled={queueRefreshing || !isOnline}
                    onClick={() => void handleRefreshQueue(false)}
                    className="btn-secondary-teal min-h-[40px] px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`w-4 h-4 ${queueRefreshing ? 'animate-spin' : ''}`} />
                    {queueRefreshing ? 'রিফ্রেশ হচ্ছে...' : 'রিফ্রেশ'}
                  </button>

                  <label className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#ECE5DA] bg-white inline-flex items-center gap-2 text-xs sm:text-sm font-semibold text-[#2A3A35] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      data-testid="sms-queue-autorefresh-toggle"
                      checked={queueAutoRefresh}
                      onChange={(e) => setQueueAutoRefresh(e.target.checked)}
                      className="w-4 h-4 accent-[#0E6B5C]"
                    />
                    <span>অটো-রিফ্রেশ (১০ সে.)</span>
                  </label>
                </div>
              </div>

              {/* Status Filter Bar */}
              <div
                className="flex flex-wrap items-center gap-2"
                role="tablist"
                aria-label="SMS কিউ স্ট্যাটাস ফিল্টার"
              >
                {(
                  [
                    { id: 'all', label: 'সব', count: queueCounts.all },
                    { id: 'pending', label: 'অপেক্ষমাণ', count: queueCounts.pending },
                    { id: 'sent', label: 'পাঠানো হয়েছে', count: queueCounts.sent },
                    { id: 'delivered', label: 'ডেলিভার্ড', count: queueCounts.delivered },
                    { id: 'failed', label: 'ব্যর্থ', count: queueCounts.failed },
                  ] as const
                ).map((item) => {
                  const selected = queueStatusFilter === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      data-testid={`sms-queue-filter-${item.id}`}
                      onClick={() => setQueueStatusFilter(item.id)}
                      className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs sm:text-sm font-semibold border transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                        selected
                          ? 'bg-[#0E6B5C] text-white border-[#0E6B5C]'
                          : 'bg-white text-[#4E5E59] border-[#E5DED3] hover:bg-[#FAF6F0]'
                      }`}
                    >
                      <span>{item.label}</span>
                      <span
                        className={`text-[11px] tabular-nums px-1.5 py-0.5 rounded-md ${
                          selected ? 'bg-white/20 text-white' : 'bg-[#FAF6F0] text-[#5A6A65]'
                        }`}
                      >
                        {formatNumber(item.count)}
                      </span>
                    </button>
                  );
                })}
              </div>

              {filteredQueueMessages.length === 0 ? (
                <div className="card-surface p-8 border border-[#ECE5DA] text-center space-y-2">
                  <p className="text-base font-semibold text-[#122622]">
                    {queueStatusFilter === 'pending'
                      ? 'কিউতে কোনো অপেক্ষমাণ SMS নেই'
                      : queueStatusFilter === 'all'
                        ? 'এখনো কোনো SMS রেকর্ড পাওয়া যায়নি'
                        : 'এই স্ট্যাটাসে কোনো SMS নেই'}
                  </p>
                  <p className="text-sm text-[#5A6A65]">
                    {queueStatusFilter === 'pending'
                      ? 'নতুন SMS পাঠালে তা এখানে অপেক্ষমাণ অবস্থায় তালিকাভুক্ত হবে।'
                      : 'অন্য ফিল্টার বেছে নিন অথবা নতুন SMS পাঠালে এখানে লাইভ দেখতে পাবেন।'}
                  </p>
                </div>
              ) : (
                <div className="card-surface overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr>
                          <th className="px-4 py-3 font-semibold">প্রেরক</th>
                          <th className="px-4 py-3 font-semibold">নম্বর</th>
                          <th className="px-4 py-3 font-semibold">বার্তা</th>
                          <th className="px-4 py-3 font-semibold text-right">পার্ট</th>
                          <th className="px-4 py-3 font-semibold">অবস্থা</th>
                          <th className="px-4 py-3 font-semibold">সময়</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredQueueMessages.map((msg) => (
                          <tr key={msg.id}>
                            <td data-no-translate="true" className="px-4 py-3.5 font-semibold text-[#1A2E2A] whitespace-nowrap">
                              {msg.userName}
                            </td>
                            <td className="px-4 py-3.5 font-mono text-xs sm:text-sm tabular-nums whitespace-nowrap">
                              {msg.recipient}
                            </td>
                            <td data-no-translate="true" className="px-4 py-3.5 text-[#2A3A35] max-w-xs break-words">
                              {msg.text}
                            </td>
                            <td className="px-4 py-3.5 text-right font-bold tabular-nums">
                              {msg.parts}
                            </td>
                            <td className="px-4 py-3.5 whitespace-nowrap">
                              {msg.status === 'pending' && (
                                <span className="status-pill-warning inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold">
                                  <Clock className="w-3.5 h-3.5" />
                                  অপেক্ষমাণ
                                </span>
                              )}
                              {msg.status === 'sent' && (
                                <span className="status-pill-success inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold">
                                  <Send className="w-3.5 h-3.5" />
                                  পাঠানো হয়েছে
                                </span>
                              )}
                              {msg.status === 'delivered' && (
                                <span className="status-pill-success inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  ডেলিভার্ড
                                </span>
                              )}
                              {msg.status === 'failed' && (
                                <span className="status-pill-danger inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold">
                                  <XCircle className="w-3.5 h-3.5" />
                                  ব্যর্থ
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3.5 text-xs text-[#5C6B66] tabular-nums whitespace-nowrap">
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
        className="no-print lg:hidden fixed bottom-0 left-0 right-0 z-30 min-h-[62px] py-1.5 bg-white/95 dark:!bg-[#071714]/95 backdrop-blur-md border-t border-[#E6DDD0] dark:border-[#24544B] shadow-[0_-4px_16px_rgba(26,46,42,0.06)] dark:shadow-[0_-6px_24px_rgba(0,0,0,0.48)] grid grid-cols-5 items-center"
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
              className={`min-h-[52px] px-1 relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
                active ? 'brand-text' : 'text-[#5C6B66]'
              }`}
            >
              <span
                className={`relative px-3 py-1 rounded-full transition-colors ${
                  active ? 'brand-soft-bg' : ''
                }`}
              >
                <Icon className="w-5 h-5 shrink-0" />
                {item.id === 'alerts' && unreadOwnerAlertsCount > 0 && (
                  <span
                    aria-label="অপঠিত অ্যালার্ট"
                    className="absolute top-0.5 right-1.5 w-2.5 h-2.5 rounded-full bg-[#9B1C1C]"
                  />
                )}
              </span>
              <span className="mobile-nav-label">{item.label}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setMoreSheetOpen(true)}
          className={`min-h-[52px] px-1 flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
            mobileMoreTabs.some((t) => t.id === activeTab) ? 'brand-text' : 'text-[#5C6B66]'
          }`}
        >
          <span
            className={`px-3 py-1 rounded-full transition-colors ${
              mobileMoreTabs.some((t) => t.id === activeTab) ? 'brand-soft-bg' : ''
            }`}
          >
            <MoreHorizontal className="w-5 h-5 shrink-0" />
          </span>
          <span className="mobile-nav-label">আরও</span>
        </button>
      </nav>

      {/* Mobile "More" Bottom Sheet */}
      {moreSheetOpen && (
        <div
          className="no-print lg:hidden fixed inset-0 z-50 bg-[#10231F]/45 dark:bg-[#04110E]/70 flex items-end"
          role="dialog"
          aria-modal="true"
          aria-label="অতিরিক্ত অ্যাডমিন মেনু"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMoreSheetOpen(false);
          }}
        >
          <div className="w-full max-h-[82vh] overflow-y-auto bg-white dark:!bg-[#1A3B35] border-t border-transparent dark:border-[#24544B] rounded-t-[20px] p-4 pb-6 space-y-2">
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
                    <span className="px-2 py-0.5 rounded-full bg-[#E9A426] text-[#1A2E2A] text-[11px] font-bold tabular-nums">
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
              <span>{tr('থিম ও ভাষা', 'Theme & Language')}</span>
            </button>
            {actorSession.isOwner && (
              <button
                type="button"
                onClick={() => {
                  setMoreSheetOpen(false);
                  setContactModalOpen(true);
                }}
                className="w-full min-h-[48px] px-4 py-3 rounded-xl flex items-center justify-between gap-3 text-sm font-semibold text-[#1A2421] hover:bg-[#FAF6F0] cursor-pointer"
              >
                <span className="flex items-center gap-3">
                  <Settings className="w-5 h-5 shrink-0" />
                  <span>{tr('ফুটার যোগাযোগ', 'Footer Contact')}</span>
                </span>
                {footerContactAudit.needsAttention && (
                  <span className="w-2.5 h-2.5 rounded-full bg-[#E9A426] shrink-0" />
                )}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Footer Contact Settings Popup */}
      <Modal
        open={contactModalOpen}
        title={tr('ফুটার যোগাযোগ তথ্য', 'Footer Contact Details')}
        onClose={() => !contactSaving && setContactModalOpen(false)}
      >
        <form onSubmit={handleSaveContact} className="space-y-4" noValidate>
          {footerContactAudit.needsAttention && (
            <div
              role="status"
              data-testid="footer-contact-warning"
              className="rounded-xl bg-[#FFF8EB] border border-[#E9A426] px-3.5 py-2.5 text-xs text-[#7A4F00] space-y-1"
            >
              <div className="font-bold flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[#C27803]" />
                {tr('পাবলিক সাইটে যোগাযোগ তথ্য অসম্পূর্ণ', 'Public footer contact info needs attention')}
              </div>
              <ul className="list-disc pl-4 space-y-0.5">
                {footerContactAudit.issuesBn.map((issueBn, i) => (
                  <li key={issueBn}>{tr(issueBn, footerContactAudit.issuesEn[i] ?? issueBn)}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="contact-phone" className="block text-sm font-medium text-[#2A3A35]">
              {tr('ফোন নম্বর (বাংলাদেশি মোবাইল)', 'Phone Number (BD Mobile)')}
            </label>
            <input
              id="contact-phone"
              type="tel"
              value={contactPhone}
              onChange={(e) => {
                setContactPhone(e.target.value);
                if (contactFieldErrors.phone) {
                  setContactFieldErrors((prev) => ({ ...prev, phone: undefined }));
                }
              }}
              placeholder="01712345678"
              maxLength={20}
              className={`w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm font-mono focus:outline-none ${
                contactFieldErrors.phone
                  ? 'border-[#9B1C1C] bg-[#FDF2F2]/40'
                  : 'border-[#D8D1C5] focus:border-[var(--brand-primary)]'
              }`}
            />
            {contactFieldErrors.phone ? (
              <p role="alert" className="text-xs text-[#9B1C1C]">
                {contactFieldErrors.phone}
              </p>
            ) : (
              <p className="text-[11px] text-[#5A6A65]">
                {tr(
                  'ফরম্যাট: 01712345678 বা +8801712345678 (নমুনা নম্বর পাবলিক সাইটে দেখানো হবে না)।',
                  'Format: 01712345678 or +8801712345678 (placeholders are never published).'
                )}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="contact-whatsapp" className="block text-sm font-medium text-[#2A3A35]">
              {tr('হোয়াটসঅ্যাপ নম্বর (ঐচ্ছিক)', 'WhatsApp Number (Optional)')}
            </label>
            <input
              id="contact-whatsapp"
              type="tel"
              value={contactWhatsapp}
              onChange={(e) => {
                setContactWhatsapp(e.target.value);
                if (contactFieldErrors.whatsapp) {
                  setContactFieldErrors((prev) => ({ ...prev, whatsapp: undefined }));
                }
              }}
              placeholder="01712345678"
              maxLength={20}
              className={`w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm font-mono focus:outline-none ${
                contactFieldErrors.whatsapp
                  ? 'border-[#9B1C1C] bg-[#FDF2F2]/40'
                  : 'border-[#D8D1C5] focus:border-[var(--brand-primary)]'
              }`}
            />
            {contactFieldErrors.whatsapp && (
              <p role="alert" className="text-xs text-[#9B1C1C]">
                {contactFieldErrors.whatsapp}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="contact-email" className="block text-sm font-medium text-[#2A3A35]">
              {tr('সাপোর্ট ইমেইল', 'Support Email')}
            </label>
            <input
              id="contact-email"
              type="email"
              value={contactEmail}
              onChange={(e) => {
                setContactEmail(e.target.value);
                if (contactFieldErrors.email) {
                  setContactFieldErrors((prev) => ({ ...prev, email: undefined }));
                }
              }}
              placeholder="support@yourdomain.com"
              maxLength={120}
              className={`w-full min-h-[44px] px-3.5 py-2 rounded-xl border text-sm focus:outline-none ${
                contactFieldErrors.email
                  ? 'border-[#9B1C1C] bg-[#FDF2F2]/40'
                  : 'border-[#D8D1C5] focus:border-[var(--brand-primary)]'
              }`}
            />
            {contactFieldErrors.email && (
              <p role="alert" className="text-xs text-[#9B1C1C]">
                {contactFieldErrors.email}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="contact-address" className="block text-sm font-medium text-[#2A3A35]">
              {tr('ঠিকানা', 'Address')}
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
              className={`rounded-xl border px-3.5 py-2.5 text-sm ${
                contactNotice.ok
                  ? 'brand-soft-bg border-[var(--brand-primary)]/20 brand-text'
                  : 'bg-[#FDF2F2] border-[#F0C8C8] text-[#9B1C1C]'
              }`}
            >
              {contactNotice.text}
            </div>
          )}

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={contactSaving}
              onClick={() => setContactModalOpen(false)}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#D8D1C5] text-sm font-semibold text-[#4E5E59] cursor-pointer"
            >
              {tr('বাতিল', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={contactSaving}
              className="min-h-[44px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold disabled:opacity-60 cursor-pointer"
            >
              {contactSaving ? tr('সংরক্ষণ হচ্ছে...', 'Saving...') : tr('সংরক্ষণ করুন', 'Save')}
            </button>
          </div>
        </form>
      </Modal>

      {/* Admin Security & Session Modal */}
      <Modal
        open={securityModalOpen}
        title={tr('অ্যাডমিন নিরাপত্তা, 2FA ও সেশন', 'Admin Security, 2FA & Sessions')}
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
        <div className="space-y-4">
          <AppearanceAccessibilityPanel />
          <div className="pt-2 border-t border-[#F0EAE1] flex justify-end">
            <button
              type="button"
              onClick={() => setAppearanceModalOpen(false)}
              className="min-h-[42px] px-5 py-2 rounded-xl brand-bg text-white text-sm font-semibold cursor-pointer"
            >
              {tr('সম্পন্ন', 'Done')}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
