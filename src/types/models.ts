import type { Timestamp } from 'firebase/firestore';
import type { BdOperator } from '../config/appConfig';
import type {
  BundleAlertLevel,
  ExtendedSmsStatus,
  GatewaySimInfo,
  MessagePriority,
} from '../utils/gatewayRules';

export type UserRole = 'customer' | 'super_admin';

export interface UserProfile {
  uid: string;
  name: string;
  email: string;
  role: UserRole;
  isActive: boolean;
  planId: string | null;
  planName: string | null;
  smsBalance: number;
  totalCreditsGiven: number;
  totalSent: number;
  totalPending: number;
  sessionInvalidBeforeMs?: number | null;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface PlanRecord {
  id: string;
  name: string;
  smsCount: number;
  priceBdt: number;
  isPopular: boolean;
  sortOrder: number;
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
  createdBy: string;
  createdAt: Timestamp | null;
}

export interface GatewayDeviceRecord {
  id: string;
  uid: string;
  deviceId: string;
  deviceName: string;
  maskedKey: string;
  keyHash: string;
  pairingToken: string;
  status: 'active' | 'disconnected';
  paused: boolean;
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
  lastAlertLevel: BundleAlertLevel;
  pairedAt: Timestamp | null;
  lastSeenAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface GatewayAlertRecord {
  id: string;
  deviceId: string;
  deviceName: string;
  level: 'high' | 'medium' | 'low' | 'empty';
  bundleRemaining: number;
  threshold: number;
  messageBn: string;
  createdAt: Timestamp | null;
}

export interface PublicSettings {
  contactPhone: string;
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
  updatedAt?: Timestamp | null;
}

export interface PaymentAdminConfig {
  baseUrl: string;
  storeKeyMasked: string | null;
  storeKeySavedAt: Timestamp | null;
  webhookSecretMasked: string | null;
  webhookSecretSavedAt: Timestamp | null;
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
  type: 'plan' | 'topup';
  planId: string | null;
  planName: string | null;
  smsCount: number;
  amountBdt: number;
  status: 'payment_pending' | 'paid' | 'expired' | 'amount_mismatch';
  source: 'panel' | 'recharge_link';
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
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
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
  adminUid: string;
  adminName: string;
  adminEmail: string;
  createdAt: Timestamp | null;
}

export interface WebhookRejectionRecord {
  id: string;
  reason: string;
  referenceHint: string | null;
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

export interface LicenceRecord {
  id: string;
  buyerName: string;
  buyerContact: string | null;
  edition: 'single_user' | 'provider';
  boundDomain: string;
  isLifetime: boolean;
  expiresAt: Timestamp | null;
  allowedPhones: number;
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
  | 'support';

export interface AdminAuditRecord {
  id: string;
  category: AdminAuditCategory;
  action: string;
  detailBn: string;
  reason: string | null;
  targetId: string | null;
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
  updatedAt: Timestamp | null;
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



