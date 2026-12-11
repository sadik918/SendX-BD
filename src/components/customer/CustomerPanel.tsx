import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  FileText,
  Globe,
  History,
  Home,
  KeyRound,
  LayoutDashboard,
  LogOut,
  MoreHorizontal,
  ReceiptText,
  Rocket,
  Send,
  Settings,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import {
  logoutAccount,
  logoutAllDevicesApi,
  sendPortalPasswordResetEmail,
  subscribeContactGroups,
  subscribeContacts,
  subscribeCustomerApiKey,
  subscribeCustomerLedger,
  subscribeCustomerMessages,
  subscribeCustomerPurchaseRequests,
  subscribeCustomerPurchases,
  subscribeCustomerWebhookConfig,
  subscribeCustomerWebhookLogs,
  subscribeCustomerWebsites,
  subscribePaymentPublicSettings,
  subscribeTemplates,
  subscribeUserCampaigns,
  updateCustomerProfileName,
} from '../../services/firestoreService';
import type {
  ApiKeyRecord,
  CampaignRecord,
  ContactGroupRecord,
  ContactRecord,
  CustomerWebhookConfig,
  CustomerWebhookLog,
  LedgerEntry,
  PaymentPublicSettings,
  PlanRecord,
  PurchaseRecord,
  PurchaseRequest,
  SmsMessageRecord,
  SmsTemplateRecord,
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
import { useBrand } from '../BrandContext';
import { BrandWordmark } from '../BrandWordmark';
import { CustomerApiKey } from './CustomerApiKey';
import { CustomerCampaigns } from './CustomerCampaigns';
import { CustomerContacts } from './CustomerContacts';
import { CustomerPlans } from './CustomerPlans';
import { CustomerSendSms } from './CustomerSendSms';
import { CustomerTemplates } from './CustomerTemplates';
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
  initialTab = 'dashboard',
  initialApiSubTab = null,
  onNavigateTab,
  onBackHome,
  onAfterSignOut,
}: CustomerPanelProps) {
  const { edition } = useBrand();
  const isSingleUser = edition.mode === 'single_user';

  const sanitizeTab = (candidate: MerchantTabId): MerchantTabId => {
    if (isSingleUser && (candidate === 'plans' || candidate === 'ledger')) {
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
    sessionStorage.setItem('sendx_customer_tab', activeTab);
  }, [activeTab]);

  useEffect(() => {
    setApiKeyLoading(true);
    const unsubKey = subscribeCustomerApiKey(user.uid, (rec) => {
      setApiKey(rec);
      setApiKeyLoading(false);
    });
    const unsubWeb = subscribeCustomerWebsites(user.uid, setWebsites);
    const unsubMsg = subscribeCustomerMessages(user.uid, setMessages);
    const unsubLedger = subscribeCustomerLedger(user.uid, setLedger);
    const unsubPurchases = subscribeCustomerPurchases(user.uid, setPurchases);
    const unsubReqs = subscribeCustomerPurchaseRequests(user.uid, setPurchaseRequests);
    const unsubWhCfg = subscribeCustomerWebhookConfig(user.uid, setWebhookConfig);
    const unsubWhLogs = subscribeCustomerWebhookLogs(user.uid, setWebhookLogs);
    const unsubPaySettings = subscribePaymentPublicSettings(setPaymentSettings);
    const unsubContacts = subscribeContacts(user.uid, setContacts);
    const unsubGroups = subscribeContactGroups(user.uid, setContactGroups);
    const unsubTemplates = subscribeTemplates(user.uid, setTemplates);
    const unsubCampaigns = subscribeUserCampaigns(user.uid, setCampaigns);

    return () => {
      unsubKey();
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
    };
  }, [user.uid]);

  const pendingCount = messages.filter((m) => m.status === 'pending' || m.status === 'claimed').length;
  const sentCount = messages.filter((m) => m.status === 'sent' || m.status === 'delivered').length;

  const navItems = useMemo(() => {
    const all: {
      id: MerchantTabId;
      label: string;
      icon: React.ComponentType<{ className?: string }>;
      providerOnly?: boolean;
    }[] = [
      { id: 'dashboard', label: 'ড্যাশবোর্ড', icon: LayoutDashboard },
      { id: 'send', label: 'SMS পাঠান', icon: Send },
      { id: 'campaigns', label: 'ক্যাম্পেইন', icon: Rocket },
      { id: 'contacts', label: 'কনট্যাক্ট', icon: Users },
      { id: 'templates', label: 'টেমপ্লেট', icon: FileText },
      { id: 'plans', label: 'প্ল্যান ও রিচার্জ', icon: CreditCard, providerOnly: true },
      { id: 'apikey', label: 'API Key', icon: KeyRound },
      { id: 'websites', label: 'ওয়েবসাইট', icon: Globe },
      { id: 'history', label: 'ইতিহাস', icon: History },
      { id: 'ledger', label: 'লেনদেন', icon: ReceiptText, providerOnly: true },
      { id: 'settings', label: 'সেটিংস', icon: Settings },
    ];
    return isSingleUser ? all.filter((i) => !i.providerOnly) : all;
  }, [isSingleUser]);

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
    setActiveTab(safe);
    setMoreSheetOpen(false);
    onNavigateTab?.(safe);
  };

  const handleSignOut = async () => {
    await logoutAccount();
    onAfterSignOut();
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsMsg(null);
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
    setLoggingOutAll(true);
    try {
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
                className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-xl text-sm font-semibold flex items-center gap-3 transition-colors cursor-pointer ${
                  active
                    ? 'brand-soft-bg brand-text'
                    : 'text-[#44544F] hover:bg-[#FAF6F0] hover:text-[#122622]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#F0EAE1] space-y-2.5">
          <div className="min-w-0">
            <div className="text-sm font-bold text-[#122622] truncate">{user.name}</div>
            <div className="text-xs text-[#5A6A65] truncate">{user.email}</div>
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
      <header className="lg:hidden sticky top-0 z-30 h-[52px] bg-white/95 backdrop-blur-md border-b border-[#E8E2D9] px-4 flex items-center justify-between">
        <button
          type="button"
          onClick={() => handleSelectTab('dashboard')}
          aria-label="মার্চেন্ট ড্যাশবোর্ড"
          className="cursor-pointer"
        >
          <BrandWordmark size="sm" />
        </button>

        <div className="flex items-center gap-2">
          {!isSingleUser && (
            <span className="text-xs font-bold brand-text tabular-nums">
              {formatNumber(user.smsBalance)} SMS
            </span>
          )}
          <button
            type="button"
            onClick={() => handleSelectTab('settings')}
            aria-label="সেটিংস"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#5A6A65] hover:bg-[#FAF6F0] cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            aria-label="লগআউট"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#5A6A65] hover:bg-[#FAF6F0] cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 lg:pl-64 pb-24 lg:pb-10">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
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
                    <div className="text-xs font-medium text-[#5A6A65]">কিউতে অপেক্ষমাণ</div>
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
                    <div className="text-xs font-medium text-[#5A6A65]">SMS ব্যালেন্স</div>
                    <div
                      data-testid="customer-sms-balance"
                      className="text-3xl sm:text-4xl font-bold brand-text tabular-nums"
                    >
                      {formatNumber(user.smsBalance)}
                    </div>
                  </div>

                  <div className="card-surface p-5 border border-[#ECE5DA] space-y-1.5">
                    <div className="text-xs font-medium text-[#5A6A65]">বর্তমান প্ল্যান</div>
                    <div className="text-lg sm:text-xl font-bold text-[#122622] truncate">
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
                    <div className="text-xs font-medium text-[#5A6A65]">কিউতে অপেক্ষমাণ</div>
                    <div
                      data-testid="customer-pending-count"
                      className="text-2xl sm:text-3xl font-bold text-[#A66E0A] tabular-nums"
                    >
                      {formatNumber(pendingCount)}
                    </div>
                  </div>
                </div>
              )}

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
              webhookConfig={webhookConfig}
              webhookLogs={webhookLogs}
              initialSubTab={initialApiSubTab}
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
                                <div className="text-xs text-[#5A6A65]">{msg.websiteName}</div>
                              )}
                            </div>
                            <span className={`text-xs font-bold ${statusColor} shrink-0`}>
                              {getStatusLabelBn(msg.status)}
                            </span>
                          </div>

                          <p className="text-sm text-[#2A3A35] break-words leading-relaxed">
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
                                    <div className="text-xs text-[#5A6A65] mt-0.5">{msg.websiteName}</div>
                                  )}
                                </td>
                                <td className="px-4 py-3 text-[#2A3A35] max-w-xs break-words">
                                  <div>{msg.text}</div>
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
                            <td className="px-4 py-3 text-[#1A2421]">{entry.reason}</td>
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
                <h2 className="text-base font-bold text-[#122622]">নিরাপত্তা ও সেশন</h2>
                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={resetSending}
                    onClick={handleSendPasswordReset}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-[#FAF6F0] border border-[#D8D1C5] text-sm font-semibold text-[#122622] hover:bg-[#F2ECE2] disabled:opacity-60 cursor-pointer"
                  >
                    {resetSending ? 'পাঠানো হচ্ছে...' : 'পাসওয়ার্ড রিসেট ইমেইল পাঠান'}
                  </button>
                  <button
                    type="button"
                    disabled={loggingOutAll}
                    onClick={handleLogoutAllDevices}
                    data-testid="merchant-logout-all-btn"
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-[#FDF2F2] border border-[#F5C6C6] text-sm font-semibold text-[#9B1C1C] hover:bg-[#FCE8E8] disabled:opacity-60 cursor-pointer"
                  >
                    {loggingOutAll ? 'প্রক্রিয়াকরণ চলছে...' : 'সব ডিভাইস থেকে লগআউট'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Mobile Bottom Navigation (60px height) */}
      <nav
        aria-label="মোবাইল নেভিগেশন"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 h-[60px] bg-white/95 backdrop-blur-md border-t border-[#E8E2D9] grid grid-cols-5 items-center"
      >
        {mobilePrimaryTabs.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelectTab(item.id)}
              className={`h-full flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
                active ? 'brand-text' : 'text-[#5A6A65]'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="truncate max-w-[68px]">{item.label}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setMoreSheetOpen(true)}
          className={`h-full flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold cursor-pointer ${
            mobileMoreTabs.some((t) => t.id === activeTab) ? 'brand-text' : 'text-[#5A6A65]'
          }`}
        >
          <MoreHorizontal className="w-5 h-5" />
          <span>আরও</span>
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
                  className={`w-full min-h-[48px] px-4 py-3 rounded-xl flex items-center gap-3 text-sm font-semibold cursor-pointer ${
                    activeTab === item.id
                      ? 'brand-soft-bg brand-text'
                      : 'text-[#1A2421] hover:bg-[#FAF6F0]'
                  }`}
                >
                  <Icon className="w-5 h-5 shrink-0" />
                  <span>{item.label}</span>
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
