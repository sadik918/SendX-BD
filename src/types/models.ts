import type { Timestamp } from 'firebase/firestore';
import type { BdOperator } from '../config/appConfig';
import type {
  BundleAlertLevel,
  ExtendedSmsStatus,
  GatewayConnectionLogEntry,
  GatewaySimInfo,
  MessagePriority,
} from '../utils/gatewayRules';

export type UserRole = 'customer' | 'super_admin';

export interface UserProfile {
  uid: string;
  name: string;
  email: string;
  phone?: string | null;
  role: UserRole;
  isActive: boolean;
  planId: string | null;
  planName: string | null;
  planStartedAt?: Timestamp | null;
  planRenewedAt?: Timestamp | null;
  planUpdatedAt?: Timestamp | null;
  smsBalance: number;
  totalCreditsGiven: number;
  totalSent: number;
  totalPending: number;
  sessionInvalidBeforeMs?: number | null;
  linkedProviders?: string[];
  googleEmail?: string | null;
  pendingEmailChange?: string | null;
  tenantId?: string | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface PlanRecord {
  id: string;
  name: string;
  smsCount: number;
  priceBdt: number;
  isPopular: boolean;
  isActive?: boolean;
  sortOrder: number;
  tenantId?: string | null;
  updatedAt: Timestamp | null;
}

export interface RechargePackageRecord {
  id: string;
  name: string;
  smsCount: number;
  priceBdt: number;
  validityLabel?: string | null;
  offerLabel?: string | null;
  isPopular?: boolean;
  isActive: boolean;
  sortOrder: number;
  tenantId?: string | null;
  updatedAt?: Timestamp | null;
}

export type CouponDiscountType = 'percent' | 'flat';

export interface CouponRecord {
  id: string;
  code: string;
  discountType: CouponDiscountType;
  discountValue: number;
  maxUses: number | null;
  usedCount: number;
  expiresAt: string | null;
  isActive: boolean;
  note?: string | null;
  tenantId?: string | null;
  createdBy?: string | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export type LedgerType = 'credit' | 'debit';

export interface LedgerEntry {
  id: string;
  userId: string;
  type: LedgerType;
  amount: number;
  balanceAfter: number;
  reason: string;
  createdBy: string;
  tenantId?: string | null;
  createdAt: Timestamp | null;
}

export type PurchaseStatus = 'payment_pending' | 'approved' | 'cancelled';

export interface PurchaseRequest {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  planId: string;
  planName: string;
  smsCount: number;
  priceBdt: number;
  status: PurchaseStatus;
  createdAt: Timestamp | null;
}

export interface ApiKeyRecord {
  userId: string;
  maskedKey: string;
  keyHash: string;
  status: 'active';
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface WebsiteRecord {
  id: string;
  userId: string;
  name: string;
  domain: string;
  rechargeToken?: string | null;
  tenantId?: string | null;
  createdAt: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export type SmsEncoding = 'gsm' | 'unicode';
export type SmsStatus = ExtendedSmsStatus;

export interface SmsMessageRecord {
  id: string;
  userId: string;
  userName: string;
  websiteId?: string | null;
  websiteName?: string | null;
  campaignId?: string | null;
  campaignName?: string | null;
  smsType?: 'otp' | 'alert' | 'campaign';
  source?: 'panel' | 'api';
  priority?: MessagePriority;
  recipient: string;
  text: string;
  encoding: SmsEncoding;
  charCount: number;
  parts: number;
  status: SmsStatus;
  claimedByDeviceId?: string | null;
  claimedByDeviceName?: string | null;
  claimedAt?: Timestamp | null;
  sentAt?: Timestamp | null;
  deliveredAt?: Timestamp | null;
  failedAt?: Timestamp | null;
  simSlot?: number | null;
  simNumber?: string | null;
  failureReason?: string | null;
  failureCategory?: string | null;
  refunded?: boolean;
  stuckReturnCount?: number;
  lastStuckNote?: string | null;
  tenantId?: string | null;
  createdAt: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface SimStockEntry {
  id: string;
  simNumber: string;
  operator: BdOperator;
  totalSmsBought: number;
  sentSmsCount: number;
  expiryDate: string;
  pricePaidBdt?: number | null;
  boughtDate?: string | null;
  boughtFromNote?: string | null;
  costUpdatedAt?: Timestamp | null;
  createdBy: string;
  tenantId?: string | null;
  createdAt: Timestamp | null;
}

export interface GatewayDeviceRecord {
  id: string;
  uid: string;
  deviceId: string;
  installationId?: string | null;
  deviceName: string;
  model?: string | null;
  manufacturer?: string | null;
  androidVersion?: string | null;
  appVersion?: string | null;
  batteryLevel?: number | null;
  batteryCharging?: boolean | null;
  networkType?: string | null;
  deviceInfo?: Record<string, unknown> | null;
  maskedKey: string;
  keyHash: string;
  pairingToken: string;
  status: 'active' | 'disconnected' | 'blocked';
  paused: boolean;
  blocked?: boolean;
  blockedAt?: Timestamp | null;
  blockedAtMs?: number | null;
  queuePaused: boolean;
  pauseReason?: string | null;
  remotePaused?: boolean;
  remotePauseUpdatedAt?: Timestamp | null;
  licenceId?: string | null;
  licenceEdition?: 'single_user' | 'provider' | null;
  licenceStatus?: 'active' | 'expired' | 'revoked' | null;
  licenceExpiryIso?: string | null;
  deviceFingerprint?: string | null;
  sims: GatewaySimInfo[];
  todaySentCount: number;
  todayDate: string;
  totalSentCount?: number | null;
  lastAlertLevel: BundleAlertLevel;
  pairedAt: Timestamp | null;
  pairedAtMs?: number | null;
  firstPairedAt?: Timestamp | null;
  firstPairedAtMs?: number | null;
  lastSeenAt: Timestamp | null;
  lastSeenAtMs?: number | null;
  connectionLog?: GatewayConnectionLogEntry[];
  archived?: boolean;
  mergedIntoUid?: string | null;
  mergedUids?: string[];
  tenantId?: string | null;
  updatedAt: Timestamp | null;
  updatedAtMs?: number | null;
}

export interface GatewayAlertRecord {
  id: string;
  deviceId: string;
  deviceName: string;
  level: 'high' | 'medium' | 'low' | 'empty';
  bundleRemaining: number;
  threshold: number;
  messageBn: string;
  tenantId?: string | null;
  createdAt: Timestamp | null;
}

export interface PublicSettings {
  contactPhone: string;
  contactWhatsapp?: string;
  contactEmail: string;
  contactAddress: string;
  updatedAt?: Timestamp | null;
}

export interface SimAlertSettings {
  thresholdHigh: number;
  thresholdMedium: number;
  thresholdLow: number;
  hardStopOnEmptyStock: boolean;
  updatedAt?: Timestamp | null;
}

// =============================================================================
// Prompt 03: PayVerify Payments, Delivery Webhooks, Audits & Public Pricing
// =============================================================================

export interface PaymentPublicSettings {
  topUpRateBdt: number;
  minTopUpSms: number;
  payverifyConfigured: boolean;
  payverifyConnected?: boolean;
  lastTestOk?: boolean | null;
  lastTestedAt?: string | null;
  lastTestMessageBn?: string | null;
  paymentMethods?: string[];
  updatedAt?: Timestamp | null;
}

export interface PaymentAdminConfig {
  baseUrl: string;
  storeId?: string | null;
  storeIdMasked: string | null;
  storeIdSavedAt: Timestamp | null;
  storeKeyMasked: string | null;
  storeKeySavedAt: Timestamp | null;
  webhookSecretMasked: string | null;
  webhookSecretSavedAt: Timestamp | null;
  lastTestOk?: boolean | null;
  lastTestedAt?: Timestamp | null;
  lastTestMessageBn?: string | null;
  topUpRateBdt: number;
  minTopUpSms: number;
  updatedAt: Timestamp | null;
}

export interface PurchaseRecord {
  id: string;
  reference: string;
  userId: string;
  userName: string;
  userEmail: string;
  type: 'plan' | 'topup' | 'package';
  planId: string | null;
  planName: string | null;
  packageId?: string | null;
  packageName?: string | null;
  changeType?: string | null;
  smsCount: number;
  amountBdt: number;
  status:
    | 'payment_pending'
    | 'paid'
    | 'paid_unclaimed'
    | 'failed'
    | 'expired'
    | 'amount_mismatch'
    | 'refunded';
  source: 'panel' | 'recharge_link' | 'guest_checkout' | 'manual';
  failureReasonBn?: string | null;
  failureCode?: string | null;
  failureHttpStatus?: number | null;
  attemptCount?: number | null;
  isManual?: boolean;
  paymentMethod?: string | null;
  manualNote?: string | null;
  originalAmountBdt?: number | null;
  priceOverrideReason?: string | null;
  idempotencyKey?: string | null;
  isReversal?: boolean;
  reversalOfPurchaseId?: string | null;
  reversalOfReference?: string | null;
  reversedById?: string | null;
  reversedByUid?: string | null;
  reversedByName?: string | null;
  reversedAt?: Timestamp | null;
  reversalReason?: string | null;
  buyerName?: string | null;
  buyerPhone?: string | null;
  buyerEmail?: string | null;
  submittedTrxId?: string | null;
  claimedByUid?: string | null;
  claimedAt?: Timestamp | null;
  claimExpiresAtMs?: number | null;
  refundReason?: string | null;
  refundedAt?: Timestamp | null;
  websiteId: string | null;
  websiteName: string | null;
  checkoutUrl: string | null;
  transactionId: string | null;
  paidAmountBdt: number | null;
  paidAt: Timestamp | null;
  expiresAt: Timestamp | null;
  manualMarkReason: string | null;
  manualMarkedBy: string | null;
  manualMarkedByName: string | null;
  tenantId?: string | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export type AppUpdateDownloadSource = 'link' | 'apk' | 'both';

export interface AppVersionConfigDto {
  configured?: boolean;
  latestVersion: string;
  latestVersionCode: number;
  apkUrl: string;
  uploadedApkUrl?: string | null;
  backupApkUrl?: string | null;
  apkFileName?: string | null;
  apkFileSize?: number | null;
  downloadSource?: AppUpdateDownloadSource;
  releaseNotesBn: string;
  mandatory: boolean;
  updatedAtIso: string | null;
  updatedByName?: string | null;
  updatedByEmail?: string | null;
}

export interface AppUpdateLogEntry {
  id: string;
  latestVersion: string;
  latestVersionCode: number;
  apkUrl: string;
  uploadedApkUrl: string | null;
  backupApkUrl: string | null;
  apkFileName: string | null;
  apkFileSize: number | null;
  downloadSource: AppUpdateDownloadSource;
  releaseNotesBn: string;
  mandatory: boolean;
  publishedAtIso: string | null;
  publishedByName: string;
  publishedByEmail: string | null;
  isRollback?: boolean;
  isBackfilledFromCurrent?: boolean;
}

export interface UnclaimedPaymentItem {
  id: string;
  reference: string;
  status: string;
  planId: string | null;
  planName: string | null;
  smsCount: number;
  amountBdt: number;
  paidAmountBdt: number | null;
  transactionId: string | null;
  submittedTrxId: string | null;
  buyerName: string;
  buyerPhone: string;
  buyerEmail: string;
  webhookVerified: boolean;
  claimedByUid: string | null;
  claimedByEmail: string | null;
  claimMethod?: string | null;
  claimExpiresAtMs: number | null;
  isExpired: boolean;
  expiredWindow?: boolean;
  refundReason: string | null;
  manualAssignReason: string | null;
  paidAtIso: string | null;
  claimedAtIso: string | null;
  createdAtIso: string | null;
}

export interface PaymentAuditRecord {
  id: string;
  purchaseId: string;
  reference: string;
  userId: string;
  userName: string;
  smsCount: number;
  amountBdt: number;
  reason: string;
  action?: 'manual_order_created' | 'manual_mark_paid' | 'manual_order_reversed';
  orderCategory?: 'plan' | 'recharge';
  paymentMethod?: string | null;
  trxId?: string | null;
  note?: string | null;
  reversalOfPurchaseId?: string | null;
  adminUid: string;
  adminName: string;
  adminEmail: string;
  tenantId?: string | null;
  createdAt: Timestamp | null;
}

export interface WebhookRejectionRecord {
  id: string;
  reason: string;
  referenceHint: string | null;
  tenantId?: string | null;
  createdAt: Timestamp | null;
}

export interface CustomerWebhookConfig {
  userId: string;
  url: string | null;
  maskedSecret: string | null;
  secretSavedAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface CustomerWebhookLog {
  id: string;
  userId: string;
  messageId: string;
  event: string;
  url: string;
  attempt: number;
  ok: boolean;
  httpStatus: number | null;
  errorMessage: string | null;
  createdAt: Timestamp | null;
}

// =============================================================================
// Prompt 04: Licences, Branding, Single-User Edition Mode & Phone Remote Control
// =============================================================================

export interface LicenceBoundPhone {
  fingerprint: string;
  deviceName: string;
  deviceUid: string | null;
  boundAtIso: string;
}

export interface LicenceLimitsConfig {
  maxCustomers: number; // 0 = unlimited
  allowedPhones: number;
  maxWebsitesPerCustomer: number; // 0 = unlimited
  monthlySmsCap: number; // 0 = unlimited
  allowedDomains: string[];
  supportLevelNote: string | null;
}

export interface LicenceRecord {
  id: string;
  buyerName: string;
  buyerContact: string | null;
  edition: 'single_user' | 'provider';
  boundDomain: string;
  allowedDomains?: string[];
  isLifetime: boolean;
  expiresAt: Timestamp | null;
  allowedPhones: number;
  maxCustomers?: number;
  maxWebsitesPerCustomer?: number;
  monthlySmsCap?: number;
  supportLevelNote?: string | null;
  tenantId?: string | null;
  pricePaidBdt: number | null;
  note: string | null;
  maskedKey: string;
  keyHash: string;
  status: 'active' | 'revoked';
  boundPhones: LicenceBoundPhone[];
  createdBy: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface LicenceAuditRecord {
  id: string;
  licenceId: string;
  action:
    | 'created'
    | 'activated'
    | 'extended'
    | 'revoked'
    | 'reactivated'
    | 'binding_reset'
    | 'note_updated';
  actorType: 'admin' | 'device';
  actorId: string;
  actorName: string;
  reason: string | null;
  detailBn: string;
  createdAt: Timestamp | null;
}

export interface BrandingSettings {
  brandName: string;
  logoUrl: string | null;
  logoSavedAt: Timestamp | null;
  accentColor: string;
  accentHover: string;
  accentSoft: string;
  supportPhone: string;
  supportEmail: string;
  minAppVersion: string;
  latestVersion: string;
  seoTitle?: string | null;
  seoDescription?: string | null;
  ogImageUrl?: string | null;
  updatedAt: Timestamp | null;
}

export interface EditionSettings {
  mode: 'provider' | 'single_user';
  ownerUid: string | null;
  updatedBy: string | null;
  updatedAt: Timestamp | null;
}

export interface EditionAuditRecord {
  id: string;
  previousMode: 'provider' | 'single_user';
  newMode: 'provider' | 'single_user';
  adminUid: string;
  adminName: string;
  adminEmail: string;
  tenantId?: string | null;
  createdAt: Timestamp | null;
}

export interface GatewayRemoteCommandRecord {
  id: string;
  commandId: string;
  deviceUid: string;
  deviceId: string;
  deviceName: string;
  command: 'pause' | 'resume' | 'sync_now' | 'test_sms';
  testNumberMasked: string | null;
  status: 'pending' | 'sent' | 'completed' | 'timed_out';
  resultNote: string | null;
  sentAt: Timestamp | null;
  completedAt: Timestamp | null;
  createdBy: string;
  createdByName: string;
  tenantId?: string | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

// =============================================================================
// Prompt 05: Contacts, Templates, Campaigns, Owner Alerts, Audit Log & CMS
// =============================================================================

export interface ContactGroupRecord {
  id: string;
  userId: string;
  name: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface ContactRecord {
  id: string;
  userId: string;
  name: string;
  phone: string;
  groupIds: string[];
  optedOut: boolean;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface SmsTemplateRecord {
  id: string;
  userId: string;
  title: string;
  body: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface CampaignRecipientSnapshot {
  phone: string;
  name: string;
  renderedText: string;
  encoding: SmsEncoding;
  charCount: number;
  parts: number;
}

export type CampaignStatus =
  | 'scheduled'
  | 'pending_approval'
  | 'reduced_pending_confirm'
  | 'rejected'
  | 'queuing'
  | 'running'
  | 'completed'
  | 'cancelled'
  | 'failed_to_queue';

export interface CampaignRecord {
  id: string;
  userId: string;
  userName: string;
  name: string;
  templateId: string | null;
  messageBody: string;
  selectedGroupIds: string[];
  selectedContactIds: string[];
  pastedNumbersText: string;
  mode: 'now' | 'scheduled';
  status: CampaignStatus;
  singleUserMode: boolean;
  totalRecipients: number;
  optedOutExcludedCount: number;
  globalOptOutExcludedCount?: number;
  duplicatesRemoved: number;
  totalParts: number;
  reservedParts: number;
  pendingCount: number;
  sentCount: number;
  deliveredCount: number;
  failedCount: number;
  scheduledAtMs: number | null;
  queuedAt: Timestamp | null;
  cancelledAt: Timestamp | null;
  failureReason: string | null;
  matchedBlockedWord?: string | null;
  approvalReasonBn?: string | null;
  rejectionReasonBn?: string | null;
  proposedReducedCount?: number | null;
  approvedBy?: string | null;
  recipientsSnapshot: CampaignRecipientSnapshot[];
  tenantId?: string | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export type OwnerAlertType =
  | 'gateway_offline'
  | 'sim_bundle_low'
  | 'sold_exceeds_stock'
  | 'failure_spike'
  | 'payment_mismatch'
  | 'licence_expiring'
  | 'campaign_queue_failed'
  | 'invalid_rate_spike'
  | 'support_ticket'
  | 'campaign_approval_pending';

export type OwnerAlertTargetTab =
  | 'gateway'
  | 'simstock'
  | 'reports'
  | 'payments'
  | 'licences'
  | 'providers'
  | 'owner_campaigns'
  | 'abuse'
  | 'support'
  | 'customers';

export interface OwnerAlertRecord {
  id: string;
  conditionKey: string;
  type: OwnerAlertType;
  severity: 'critical' | 'warning';
  titleBn: string;
  messageBn: string;
  targetTab: OwnerAlertTargetTab;
  status: 'active' | 'resolved';
  isRead: boolean;
  tenantId?: string | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
  resolvedAt: Timestamp | null;
}

export interface OwnerAlertRuleSettings {
  offlineMinutesThreshold: number;
  failureSpikePerHourThreshold: number;
  licenceExpiryWarningDays: number;
  updatedAt: Timestamp | null;
}

export type AdminAuditCategory =
  | 'money'
  | 'customer'
  | 'licence'
  | 'edition'
  | 'branding'
  | 'gateway'
  | 'abuse'
  | 'support'
  | 'staff'
  | 'auth'
  | 'simstock'
  | 'plans'
  | 'export'
  | 'security'
  | 'provider';

export interface AdminAuditRecord {
  id: string;
  category: AdminAuditCategory;
  action: string;
  detailBn: string;
  reason: string | null;
  targetId: string | null;
  targetLabel?: string | null;
  beforeValue?: string | null;
  afterValue?: string | null;
  actorRole?: 'owner' | 'staff';
  actorEmailMasked?: string | null;
  tenantId?: string | null;
  adminUid: string;
  adminName: string;
  adminEmail: string;
  createdAt: Timestamp | null;
}

export interface PublicFaqItem {
  id: string;
  question: string;
  answer: string;
}

export interface PublicSiteContent {
  faqs: PublicFaqItem[];
  termsText: string;
  privacyText: string;
  refundText: string;
  updatedAt: Timestamp | null;
}

// =============================================================================
// Prompt 08: Delivery Intelligence, Abuse Protection & Support Tickets
// =============================================================================

export interface GlobalAbuseSettings {
  defaultMaxCampaignPartsPerDay: number;
  defaultMaxRecipientsPerCampaign: number;
  defaultMaxIdenticalCampaignPerHour: number;
  defaultMaxOtpPartsPerDay: number;
  newCustomerApprovalEnabled: boolean;
  minAccountAgeDays: number;
  minTotalSentCount: number;
  approvalRecipientThreshold: number;
  blockedWords: string[];
  invalidRateWarningThresholdPct: number;
  invalidRateMinSends24h: number;
  autoSuspendOnInvalidRate: boolean;
  cooldownHours: number;
  updatedAt?: Timestamp | null;
}

export interface CustomerAbuseLimitRecord {
  userId: string;
  maxCampaignPartsPerDay: number;
  maxRecipientsPerCampaign: number;
  maxIdenticalCampaignPerHour: number;
  maxOtpPartsPerDay: number;
  unlimited: boolean;
  isTrustedCustomer: boolean;
  sendingSuspended: boolean;
  sendingSuspendedReasonBn: string | null;
  lastInvalidRateWarnAtMs?: number | null;
  updatedAt: Timestamp | null;
}

export interface GlobalOptOutEntry {
  id: string;
  phoneHash: string;
  maskedPhone: string;
  reason: string | null;
  addedBy: string;
  addedByName: string;
  createdAt: Timestamp | null;
}

export interface CustomerNotificationRecord {
  id: string;
  userId: string;
  type: 'abuse_warning' | 'campaign_review' | 'support_reply' | 'account_status';
  titleBn: string;
  messageBn: string;
  targetTab: 'dashboard' | 'campaigns' | 'support';
  isRead: boolean;
  createdAt: Timestamp | null;
  readAt?: Timestamp | null;
}

export type SupportTicketCategory = 'payment' | 'delivery' | 'api' | 'account' | 'other';
export type SupportTicketStatus = 'open' | 'replied' | 'closed';

export interface SupportTicketRecord {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  category: SupportTicketCategory;
  subject: string;
  status: SupportTicketStatus;
  relatedTicketId: string | null;
  unreadByAdmin: boolean;
  unreadByCustomer: boolean;
  lastMessagePreview: string;
  lastSenderRole: 'customer' | 'super_admin';
  messageCount: number;
  closedAt: Timestamp | null;
  tenantId?: string | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface SupportTicketMessageRecord {
  id: string;
  ticketId: string;
  userId: string;
  senderRole: 'customer' | 'super_admin';
  senderUid: string;
  senderName: string;
  body: string;
  createdAt: Timestamp | null;
}

export interface SupportInternalNoteRecord {
  id: string;
  ticketId: string;
  note: string;
  adminUid: string;
  adminName: string;
  createdAt: Timestamp | null;
}

// =============================================================================
// Prompt 09: Admin Staff Roles, Complete Immutable Audit & Bundle Cost/Profit
// =============================================================================

export type StaffRolePreset = 'support' | 'operations' | 'accounts' | 'custom';

export type StaffPermissionKey =
  | 'viewDashboard'
  | 'viewCustomers'
  | 'toggleCustomerStatus'
  | 'adjustCustomerBalance'
  | 'viewPayments'
  | 'manualMarkPaid'
  | 'managePlans'
  | 'manageCoupons'
  | 'manageReferrals'
  | 'viewGatewayPhones'
  | 'remotePhoneCommands'
  | 'pairDisconnectPhone'
  | 'viewReports'
  | 'campaignApproval'
  | 'manageBlockedWordsOptOut'
  | 'replySupportTickets'
  | 'viewProfitCost'
  | 'exportData'
  | 'viewAudits';

export type StaffPermissionsMap = Record<StaffPermissionKey, boolean>;

export type AdminStaffStatus = 'invited' | 'active' | 'disabled';

export interface AdminStaffRecord {
  id: string;
  uid: string | null;
  name: string;
  email: string;
  rolePreset: StaffRolePreset;
  permissions: StaffPermissionsMap;
  status: AdminStaffStatus;
  sessionInvalidBeforeMs?: number | null;
  lastLoginAt: Timestamp | null;
  invitedAt: Timestamp | null;
  activatedAt: Timestamp | null;
  inviteExpiresAtMs?: number | null;
  createdBy: string;
  createdByName: string;
  tenantId?: string | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface PendingPhoneBundleRecord {
  id: string;
  deviceUid: string;
  deviceId: string;
  deviceName: string;
  simNumber: string;
  operator: BdOperator;
  totalSmsBought: number;
  pricePaidBdt: number | null;
  boughtDate: string;
  expiryDate: string;
  note: string | null;
  status: 'pending' | 'confirmed' | 'dismissed';
  confirmedSimStockId?: string | null;
  tenantId?: string | null;
  reportedAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface AdminActorSession {
  isOwner: boolean;
  isStaff: boolean;
  staffId: string | null;
  staffName: string | null;
  staffRole: StaffRolePreset | null;
  permissions: StaffPermissionsMap;
  tenantId?: string | null;
  isTenantOwner?: boolean;
}

// =============================================================================
// Prompt 10: User Theme, Language & Accessibility Preferences
// =============================================================================

export type ThemePreference = 'system' | 'light' | 'dark';
export type LanguagePreference = 'bn' | 'en';
export type TextSizePreference = 'sm' | 'md' | 'lg' | 'xl';

export interface UserPreferences {
  theme: ThemePreference;
  language: LanguagePreference;
  textSize: TextSizePreference;
  highContrast: boolean;
  reduceMotion: boolean;
  updatedAt?: Timestamp | null;
}

// =============================================================================
// Prompt 11: Account Security, Hardening, Backup/Restore, Status & Launch
// =============================================================================

export type BackupReminderInterval = 'weekly' | 'monthly' | 'off';

export interface RateLimitConfig {
  authPerMinPerIp: number;
  rechargePerMinPerIp: number;
  sendApiPerMinPerKey: number;
  sandboxApiPerMinPerKey?: number;
  sendApiPerMinPerIp: number;
  gatewayPerMinPerDevice: number;
  licencePerMinPerIp: number;
  supportTicketPerHourPerUser: number;
}

export interface SecuritySettings {
  maxFailedAttempts: number;
  lockoutMinutes: number;
  merchantIdleTimeoutHours: number;
  adminIdleTimeoutHours: number;
  rateLimits: RateLimitConfig;
  captchaEnabled: boolean;
  captchaSiteKey: string;
  captchaSecretConfigured: boolean;
  captchaSecretMasked: string;
  backupReminderInterval: BackupReminderInterval;
  canonicalUrl: string;
  canonicalUrlLocked: boolean;
  checklistHiddenWhenComplete: boolean;
  updatedAt: Timestamp | null;
}

export interface MaintenanceSettings {
  enabled: boolean;
  messageBn: string;
  messageEn: string;
  estimatedEndIso: string | null;
  plannedBannerActive: boolean;
  plannedBannerBn: string;
  plannedBannerEn: string;
  statusPagePublished: boolean;
  updatedAt: Timestamp | null;
}

export interface CheckoutReturnSessionDiagnostic {
  reference: string;
  purchaseType: 'plan' | 'topup' | 'package' | 'guest_plan';
  source: string;
  environment: 'production' | 'test';
  frontendOrigin: string;
  returnUrl: string;
  successUrl: string;
  failUrl: string;
  cancelUrl: string;
  canonicalUrlUsed: string | null;
  payverifyBaseUrlHost: string | null;
  payverifySessionOk: boolean;
  payverifyHttpStatus: number | null;
  errorCode: string | null;
  recordedAtIso: string;
  recordedAtMs: number;
}

export interface UserSessionRecord {
  id: string;
  uid: string;
  portal: 'merchant' | 'admin';
  deviceLabel: string;
  browser?: string | null;
  os?: string | null;
  deviceType?: 'mobile' | 'tablet' | 'desktop' | null;
  maskedIp: string;
  location?: string | null;
  totpVerified: boolean;
  createdAtMs: number;
  lastActiveAtMs: number;
  revokedAtMs: number | null;
  status?: 'active' | 'revoked' | 'expired';
  isCurrent?: boolean;
  isNewDevice?: boolean;
}

export interface LockedAccountEntry {
  id: string;
  kind: 'email' | 'ip';
  maskedTarget: string;
  failedCount: number;
  lockedUntilMs: number;
  lastFailedAtMs: number;
}

export interface DataDeletionRequestRecord {
  id: string;
  userId: string;
  userName: string;
  maskedEmail: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedAtIso: string;
  processedAtIso: string | null;
  processedByName: string | null;
}

export interface LaunchChecklistItem {
  id: string;
  labelBn: string;
  labelEn: string;
  done: boolean;
  targetTab: string;
}

export interface LaunchChecklistResult {
  items: LaunchChecklistItem[];
  completedCount: number;
  totalCount: number;
  allComplete: boolean;
}

export interface PublicStatusPayload {
  ok: boolean;
  statusPagePublished: boolean;
  websiteApiStatus: 'operational' | 'degraded';
  onlineGatewayCount: number;
  gatewayCountKnown?: boolean;
  queueWaitingBand: '0' | '1–50' | '50+';
  queueBandKnown?: boolean;
  lastSmsSentAtIso: string | null;
  maintenance: {
    enabled: boolean;
    messageBn: string;
    messageEn: string;
    estimatedEndIso: string | null;
  };
  plannedMaintenance: {
    active: boolean;
    bannerBn: string;
    bannerEn: string;
  };
  checkedAtIso: string;
  checkedAtMs: number;
}

export interface AdminHealthPayload {
  ok: boolean;
  uptimeSeconds: number;
  dbCheck: {
    readOk: boolean;
    writeOk: boolean;
    latencyMs: number | null;
    checkedAtIso: string;
  };
  phones: Array<{
    deviceId: string;
    deviceName: string;
    online: boolean;
    lastSeenIso: string | null;
    paused: boolean;
  }>;
  queueDepth: number;
  oldestWaitingAgeSec: number | null;
  failedRateTodayPct: number | null;
  failedTodayCount: number;
  totalTodayCount: number;
  webhookFailuresToday: number;
  backupAgeDays: number | null;
  lastBackupAtIso: string | null;
  backupOverdue: boolean;
  storageUsageEstimate: string;
  documentCounts: Record<string, number>;
  maintenance: MaintenanceSettings;
}

// =============================================================================
// Prompt 12: Developer Sandbox, API Playground, Docs & Webhook Logs
// =============================================================================

export type ApiKeyMode = 'sandbox' | 'live';
export type WebhookFinalState = 'delivered' | 'retrying' | 'failed';
export type WebhookFailureCategory = 'timeout' | 'http_4xx' | 'http_5xx' | 'tls_or_network';

export interface SandboxKeyRecord {
  userId: string;
  maskedKey: string;
  keyHash: string;
  status: 'active' | 'revoked';
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface SandboxMessageRecord {
  id: string;
  userId: string;
  websiteId: string | null;
  websiteName: string | null;
  recipient: string;
  text: string;
  encoding: 'gsm' | 'unicode';
  charCount: number;
  parts: number;
  smsType: 'otp' | 'alert' | 'campaign';
  priority: 'high' | 'normal';
  status: 'pending' | 'sent' | 'delivered' | 'failed';
  testScenario: 'always_delivered' | 'always_failed' | 'normal_simulated';
  failureReason: string | null;
  webhookDispatched: boolean;
  createdAtMs: number;
  sentAtMs: number | null;
  deliveredAtMs: number | null;
  failedAtMs: number | null;
  createdAt: Timestamp | null;
}

export interface ExtendedCustomerWebhookConfig extends CustomerWebhookConfig {
  sandboxUrl?: string | null;
  sandboxMaskedSecret?: string | null;
  sandboxSecretSavedAt?: Timestamp | null;
  webhooksPaused?: boolean;
  webhooksPausedReasonBn?: string | null;
  consecutiveFailures?: number;
  totalFailures?: number;
}

export interface ExtendedCustomerWebhookLog extends CustomerWebhookLog {
  eventId?: string;
  mode?: 'live' | 'sandbox';
  durationMs?: number | null;
  nextRetryAtMs?: number | null;
  finalState?: WebhookFinalState;
  isResend?: boolean;
  failureCategory?: WebhookFailureCategory | null;
  failureHintBn?: string | null;
  failureHintEn?: string | null;
  maskedSignature?: string | null;
  requestPreview?: string | null;
  responsePreview?: string | null;
}

export interface PlaygroundHistoryRecord {
  id: string;
  userId: string;
  endpoint: string;
  method: 'GET' | 'POST';
  mode: ApiKeyMode;
  httpStatus: number;
  durationMs: number;
  maskedRecipient: string | null;
  summaryBn: string;
  summaryEn: string;
  createdAtMs: number;
  createdAt: Timestamp | null;
}

export interface DeveloperFaqItem {
  id: string;
  questionBn: string;
  questionEn: string;
  answerBn: string;
  answerEn: string;
}

export interface DeveloperDocsCmsConfig {
  introBn: string;
  introEn: string;
  faqs: DeveloperFaqItem[];
  updatedAt: Timestamp | null;
}

export interface CustomerSandboxAdminSummary {
  userId: string;
  sandboxCallsTotal: number;
  sandboxDisabledByAdmin: boolean;
  lastSandboxCallAtIso: string | null;
  webhookFailuresTotal: number;
  webhooksPaused: boolean;
  webhooksPausedReasonBn: string | null;
}

export interface GoingLiveChecklistItem {
  id: 'sandbox_test' | 'webhook_ok' | 'live_balance' | 'first_live_sms';
  labelBn: string;
  labelEn: string;
  done: boolean;
  targetTab: string;
}

export interface GoingLiveChecklistResult {
  items: GoingLiveChecklistItem[];
  completedCount: number;
  totalCount: number;
  allComplete: boolean;
}

// =============================================================================
// Prompt 13: Provider Edition (Reseller Tenants), Isolation & Licence Limits
// =============================================================================

export interface TenantSetupStepState {
  accountClaimed: boolean;
  brandingConfigured: boolean;
  domainConfigured: boolean;
  payverifyConfigured: boolean;
  firstPlanCreated: boolean;
  phonePaired: boolean;
  testSmsVerified: boolean;
  launchConfirmed: boolean;
}

export interface TenantSupportAccessGrant {
  enabled: boolean;
  grantedByUid?: string | null;
  grantedByEmailMasked?: string | null;
  grantedAtMs?: number | null;
  expiresAtMs: number | null;
  lastOwnerInspectionAtMs?: number | null;
  lastOwnerEmailMasked?: string | null;
}

export type TenantStatus = 'pending_setup' | 'active' | 'suspended' | 'deleted';

export interface TenantRecord {
  id: string;
  slug: string;
  brandName: string;
  ownerUid: string | null;
  ownerEmail: string | null;
  ownerName: string | null;
  contactPhone: string | null;
  licenceId: string;
  edition: 'single_user' | 'provider';
  boundDomain: string;
  allowedDomains: string[];
  status: TenantStatus;
  suspendedReasonBn?: string | null;
  suspendedAtMs?: number | null;
  deletedAtMs?: number | null;
  purgeAfterMs?: number | null;
  deletedByEmailMasked?: string | null;
  setupCompleted: boolean;
  setupSteps: TenantSetupStepState;
  setupTokenHash?: string | null;
  setupTokenMasked?: string | null;
  supportAccess?: TenantSupportAccessGrant | null;
  lastActivityAtMs?: number | null;
  createdBy: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface LicencePaymentRecord {
  id: string;
  tenantId: string | null;
  tenantSlug?: string | null;
  tenantBrandName: string;
  licenceId: string;
  amountBdt: number;
  paymentMethod: string;
  reference: string;
  note: string | null;
  paidAtMs: number;
  recordedByUid: string;
  recordedByName: string;
  createdAtMs: number;
}

export interface TenantOwnerAggregateRow {
  tenant: TenantRecord;
  licence: {
    id: string;
    maskedKey: string;
    edition: 'single_user' | 'provider';
    status: 'active' | 'revoked';
    isLifetime: boolean;
    expiresAtMs: number | null;
    limits: LicenceLimitsConfig;
  } | null;
  lifecycle: {
    phase: string;
    warningTier: string;
    daysRemainingBeforeExpiry: number | null;
    graceDaysRemaining: number | null;
    bannerBn: string | null;
  };
  aggregates: {
    customerCount: number;
    maxCustomers: number;
    onlinePhonesCount: number;
    totalPhonesCount: number;
    allowedPhones: number;
    monthlySmsUsed: number;
    monthlySmsCap: number;
    totalLicencePaidBdt: number;
    lastActivityAtMs: number | null;
  };
  supportAccessActive: boolean;
  softDeleteState: {
    isDeleted: boolean;
    canRestore: boolean;
    canPurgePermanently: boolean;
    daysUntilPurge: number | null;
  };
}

export type AnnouncementTone = 'info' | 'warning' | 'success';

export interface AnnouncementRecord {
  id: string;
  title: string;
  message: string;
  tone: AnnouncementTone;
  startsAtMs: number | null;
  endsAtMs: number | null;
  isActive: boolean;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  tenantId?: string | null;
  createdBy?: string | null;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}



