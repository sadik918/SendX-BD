import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFilteredSmsCsv,
  buildMerchantLedgerCsv,
  buildMerchantNotifications,
  computeMerchantLedgerSummary,
  filterMerchantSmsMessages,
  summarizeFilteredSmsMessages,
} from './merchantFeatureRules';
import { buildMerchantTabPath, parseMerchantTabFromPath } from './portalRules';
import { analyzeTemplatePreview } from './prompt05Rules';
import {
  normalizePlaygroundHistoryRecord,
  resolveEffectiveSandboxStatus,
} from './prompt12Rules';
import type {
  CampaignRecord,
  CustomerNotificationRecord,
  LedgerEntry,
  PurchaseRecord,
  SmsMessageRecord,
  SupportTicketRecord,
} from '../types/models';

const makeTs = (ms: number) => ({ toMillis: () => ms, toDate: () => new Date(ms) }) as never;

test('Template preview classifies English text with {name} variable as GSM-7, not Unicode', () => {
  const enResult = analyzeTemplatePreview('Hello {name}, your OTP is 482910. Valid for 5 minutes.');
  assert.equal(enResult.encoding, 'gsm');
  assert.equal(enResult.singleLimit, 160);
  assert.equal(enResult.parts, 1);

  const bnResult = analyzeTemplatePreview('প্রিয় {name}, আপনার অর্ডার নিশ্চিত হয়েছে।');
  assert.equal(bnResult.encoding, 'unicode');
  assert.equal(bnResult.singleLimit, 70);
  assert.equal(bnResult.parts, 1);
});

test('Sandbox status progresses live from pending -> sent -> delivered/failed without reload', () => {
  const created = 1_700_000_000_000;

  // Success test number 01700000001 (even if Worker omitted testScenario)
  assert.equal(
    resolveEffectiveSandboxStatus({
      storedStatus: 'pending',
      recipient: '01700000001',
      createdAtMs: created,
      nowMs: created + 200,
    }).status,
    'pending'
  );
  assert.equal(
    resolveEffectiveSandboxStatus({
      storedStatus: 'pending',
      recipient: '01700000001',
      createdAtMs: created,
      nowMs: created + 1_100,
    }).status,
    'sent'
  );
  assert.equal(
    resolveEffectiveSandboxStatus({
      storedStatus: 'pending',
      recipient: '01700000001',
      createdAtMs: created,
      nowMs: created + 2_500,
    }).status,
    'delivered'
  );

  // Failure test number 01700000002
  const failedState = resolveEffectiveSandboxStatus({
    storedStatus: 'pending',
    recipient: '01700000002',
    createdAtMs: created,
    nowMs: created + 2_500,
  });
  assert.equal(failedState.status, 'failed');
  assert.ok(failedState.failureReason && failedState.failureReason.length > 0);
});

test('Playground history normalizer resolves HTTP status and latency from alternate keys', () => {
  const fromAltKeys = normalizePlaygroundHistoryRecord('run1', {
    userId: 'u1',
    endpoint: '/api/v1/sms/send',
    method: 'POST',
    mode: 'sandbox',
    apiHttpStatus: 201,
    latencyMs: 142,
    summaryEn: 'Accepted',
  });
  assert.equal(fromAltKeys.httpStatus, 201);
  assert.equal(fromAltKeys.durationMs, 142);

  const fromSummaryFallback = normalizePlaygroundHistoryRecord('run2', {
    userId: 'u1',
    endpoint: '/api/v1/balance',
    method: 'GET',
    mode: 'live',
    responseTimeMs: 88,
    summaryEn: 'Completed with HTTP 200 OK',
  });
  assert.equal(fromSummaryFallback.httpStatus, 200);
  assert.equal(fromSummaryFallback.durationMs, 88);
});

test('Merchant notifications aggregate real events only and respect read state', () => {
  const now = new Date('2026-12-14T10:00:00.000Z').getTime();

  // Healthy fresh account -> zero notifications
  const emptyList = buildMerchantNotifications({
    user: {
      uid: 'u1',
      smsBalance: 500,
      isActive: true,
      createdAt: makeTs(now - 10_000),
      updatedAt: makeTs(now - 5_000),
    },
    singleUserOwnerMode: false,
    persistedNotifications: [],
    purchases: [],
    campaigns: [],
    messages: [],
    supportTickets: [],
    announcements: [],
    readDerivedIds: new Set(),
    nowMs: now,
  });
  assert.equal(emptyList.length, 0);

  // Real events present
  const persisted: CustomerNotificationRecord[] = [
    {
      id: 'n1',
      userId: 'u1',
      type: 'support_reply',
      titleBn: 'সাপোর্ট উত্তর',
      messageBn: 'আপনার টিকেটে উত্তর দেওয়া হয়েছে।',
      isRead: false,
      targetTab: 'support',
      createdAt: makeTs(now - 60_000),
    },
  ];
  const purchases: PurchaseRecord[] = [
    {
      id: 'p1',
      userId: 'u1',
      type: 'plan',
      planName: 'Starter 500',
      smsCount: 500,
      amountBdt: 250,
      status: 'paid',
      paidAt: makeTs(now - 120_000),
      createdAt: makeTs(now - 120_000),
    } as unknown as PurchaseRecord,
  ];
  const campaigns: CampaignRecord[] = [
    {
      id: 'c1',
      userId: 'u1',
      name: 'Winter Promo',
      status: 'completed',
      totalRecipients: 100,
      deliveredCount: 95,
      failedCount: 5,
      updatedAt: makeTs(now - 180_000),
      createdAt: makeTs(now - 240_000),
    } as unknown as CampaignRecord,
  ];
  const failedMsgs: SmsMessageRecord[] = [1, 2, 3].map(
    (idx) =>
      ({
        id: `m${idx}`,
        userId: 'u1',
        recipient: `0171100000${idx}`,
        text: 'Test OTP',
        parts: 1,
        encoding: 'gsm',
        status: 'failed',
        createdAt: makeTs(now - idx * 30_000),
        failedAt: makeTs(now - idx * 20_000),
      }) as unknown as SmsMessageRecord
  );
  const tickets: SupportTicketRecord[] = [
    {
      id: 't1',
      userId: 'u1',
      subject: 'Sender ID help',
      unreadByCustomer: true,
      messageCount: 2,
      lastMessagePreview: 'We checked your account.',
      updatedAt: makeTs(now - 45_000),
      createdAt: makeTs(now - 90_000),
    } as unknown as SupportTicketRecord,
  ];

  const built = buildMerchantNotifications({
    user: {
      uid: 'u1',
      smsBalance: 0,
      isActive: true,
      createdAt: makeTs(now - 500_000),
      updatedAt: makeTs(now - 10_000),
    },
    singleUserOwnerMode: false,
    persistedNotifications: persisted,
    purchases,
    campaigns,
    messages: failedMsgs,
    supportTickets: tickets,
    announcements: [
      { id: 'a1', titleBn: 'Maintenance', bodyBn: 'Scheduled window', createdAt: makeTs(now - 300_000) },
    ],
    readDerivedIds: new Set(['derived:purchase:p1']),
    nowMs: now,
  });

  assert.equal(built.length, 7);
  const purchaseNotif = built.find((i) => i.id === 'derived:purchase:p1');
  assert.equal(purchaseNotif?.isRead, true);
  const balanceNotif = built.find((i) => i.id === 'derived:balance:zero');
  assert.equal(balanceNotif?.severity, 'critical');
  assert.equal(balanceNotif?.isRead, false);
});

test('History & Reports filters messages, computes 4-metric summary, and exports filtered CSV safely', () => {
  const now = new Date('2026-12-14T15:00:00.000Z').getTime();
  const oldMs = new Date('2026-10-01T10:00:00.000Z').getTime();

  const msgs: SmsMessageRecord[] = [
    {
      id: 'm1',
      userId: 'u1',
      recipient: '01711111111',
      text: '=SUM(A1:A2) Promo',
      parts: 2,
      encoding: 'gsm',
      status: 'delivered',
      source: 'panel',
      createdAt: makeTs(now - 1_000),
    } as unknown as SmsMessageRecord,
    {
      id: 'm2',
      userId: 'u1',
      recipient: '01822222222',
      text: 'OTP code 9999',
      parts: 1,
      encoding: 'gsm',
      status: 'failed',
      source: 'api',
      createdAt: makeTs(now - 2_000),
    } as unknown as SmsMessageRecord,
    {
      id: 'm3',
      userId: 'u1',
      recipient: '01933333333',
      text: 'Old alert',
      parts: 3,
      encoding: 'unicode',
      status: 'sent',
      source: 'panel',
      createdAt: makeTs(oldMs),
    } as unknown as SmsMessageRecord,
  ];

  const last7 = filterMerchantSmsMessages(msgs, {
    datePreset: '7d',
    status: 'all',
    query: '',
    nowMs: now,
  });
  assert.equal(last7.length, 2);

  const summary = summarizeFilteredSmsMessages(last7);
  assert.equal(summary.sent, 1);
  assert.equal(summary.delivered, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.totalParts, 3);

  const deliveredOnly = filterMerchantSmsMessages(msgs, {
    datePreset: 'all',
    status: 'delivered',
    query: '017111',
    nowMs: now,
  });
  assert.equal(deliveredOnly.length, 1);

  const csv = buildFilteredSmsCsv(deliveredOnly);
  const lines = csv.split('\r\n');
  assert.equal(lines.length, 2); // header + 1 filtered row only
  assert.ok(lines[1].includes("'=SUM(A1:A2) Promo"));
});

test('Ledger summary calculates current balance, total credits, total debits, and last recharge', () => {
  const now = new Date('2026-12-14T12:00:00.000Z').getTime();
  const ledger: LedgerEntry[] = [
    {
      id: 'l1',
      userId: 'u1',
      type: 'credit',
      amount: 1000,
      balanceAfter: 1000,
      reason: 'Plan purchase',
      createdAt: makeTs(now - 50_000),
    } as unknown as LedgerEntry,
    {
      id: 'l2',
      userId: 'u1',
      type: 'debit',
      amount: 120,
      balanceAfter: 880,
      reason: 'Bulk SMS',
      createdAt: makeTs(now - 20_000),
    } as unknown as LedgerEntry,
    {
      id: 'l3',
      userId: 'u1',
      type: 'credit',
      amount: 20,
      balanceAfter: 900,
      reason: 'Failed SMS refund',
      createdAt: makeTs(now - 10_000),
    } as unknown as LedgerEntry,
  ];
  const purchases: PurchaseRecord[] = [
    {
      id: 'p1',
      userId: 'u1',
      type: 'plan',
      planName: 'Growth 1000',
      smsCount: 1000,
      amountBdt: 450,
      status: 'paid',
      paidAt: makeTs(now - 50_000),
      createdAt: makeTs(now - 50_000),
    } as unknown as PurchaseRecord,
  ];

  const summary = computeMerchantLedgerSummary({ currentBalance: 900, ledger, purchases });
  assert.equal(summary.currentBalance, 900);
  assert.equal(summary.totalCredits, 1020);
  assert.equal(summary.totalDebits, 120);
  assert.equal(summary.lastRecharge?.smsAmount, 1000);
  assert.equal(summary.lastRecharge?.amountBdt, 450);

  const emptySummary = computeMerchantLedgerSummary({ currentBalance: 0, ledger: [], purchases: [] });
  assert.equal(emptySummary.lastRecharge, null);

  const csv = buildMerchantLedgerCsv(ledger);
  assert.equal(csv.split('\r\n').length, 4);
});

test('Portal routing supports /login/notifications cleanly', () => {
  assert.equal(parseMerchantTabFromPath('/login/notifications').tab, 'notifications');
  assert.equal(buildMerchantTabPath('notifications'), '/login/notifications');
});
