import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeSmsText,
  canSendSms,
  computeSimStockSummary,
  maskApiKey,
  normalizeAndValidateDomain,
  validateBdPhone,
} from './smsUtils';

test('English GSM SMS counting: 160 single, 153 multi-part', () => {
  assert.deepEqual(analyzeSmsText(''), {
    encoding: 'gsm',
    charCount: 0,
    parts: 0,
    singleLimit: 160,
    multiLimit: 153,
    remainingInPart: 160,
  });

  const exactly160 = 'a'.repeat(160);
  const res160 = analyzeSmsText(exactly160);
  assert.equal(res160.encoding, 'gsm');
  assert.equal(res160.parts, 1);
  assert.equal(res160.remainingInPart, 0);

  const chars161 = 'a'.repeat(161);
  const res161 = analyzeSmsText(chars161);
  assert.equal(res161.encoding, 'gsm');
  assert.equal(res161.parts, 2);
  assert.equal(res161.remainingInPart, 306 - 161);

  const chars307 = 'a'.repeat(307);
  const res307 = analyzeSmsText(chars307);
  assert.equal(res307.parts, 3);
});

test('Bangla Unicode SMS counting: 70 single, 67 multi-part', () => {
  const bangla70 = 'অ'.repeat(70);
  const res70 = analyzeSmsText(bangla70);
  assert.equal(res70.encoding, 'unicode');
  assert.equal(res70.charCount, 70);
  assert.equal(res70.parts, 1);
  assert.equal(res70.remainingInPart, 0);

  const bangla71 = 'অ'.repeat(71);
  const res71 = analyzeSmsText(bangla71);
  assert.equal(res71.encoding, 'unicode');
  assert.equal(res71.charCount, 71);
  assert.equal(res71.parts, 2);
  assert.equal(res71.remainingInPart, 134 - 71);

  const bangla135 = 'অ'.repeat(135);
  const res135 = analyzeSmsText(bangla135);
  assert.equal(res135.parts, 3);
});

test('Bangladesh phone number validation', () => {
  assert.equal(validateBdPhone('01712345678').valid, true);
  assert.equal(validateBdPhone('+8801812345678').valid, true);
  assert.equal(validateBdPhone('8801912345678').valid, true);
  assert.equal(validateBdPhone('01212345678').valid, false);
  assert.equal(validateBdPhone('0171234').valid, false);
});

test('Domain normalization and validation', () => {
  const res = normalizeAndValidateDomain('https://www.MyShopBD.com/checkout');
  assert.equal(res.valid, true);
  assert.equal(res.normalized, 'myshopbd.com');
  assert.equal(normalizeAndValidateDomain('invalid-domain').valid, false);
});

test('API key masking reveals only first 6 and last 4 chars', () => {
  const masked = maskApiKey('sxb_1234567890abcdefghijklmnop9f2k');
  assert.equal(masked.startsWith('sxb_12'), true);
  assert.equal(masked.endsWith('9f2k'), true);
  assert.equal(masked.includes('7890'), false);
});

test('Balance & active account gate for sending SMS', () => {
  assert.equal(canSendSms(0, 1, true).allowed, false);
  assert.equal(canSendSms(1, 2, true).allowed, false);
  assert.equal(canSendSms(2, 2, true).allowed, true);
  assert.equal(canSendSms(50, 1, false).allowed, false);
});

test('SIM stock summary detects sold credit exceeding stock and thresholds', () => {
  const summary = computeSimStockSummary(
    [
      { totalSmsBought: 500, sentSmsCount: 0 },
      { totalSmsBought: 300, sentSmsCount: 100 },
    ],
    950,
    { thresholdHigh: 200, thresholdMedium: 100, thresholdLow: 50 }
  );
  assert.equal(summary.totalBought, 800);
  assert.equal(summary.totalSent, 100);
  assert.equal(summary.remaining, 700);
  assert.equal(summary.soldExceedsStock, true);
  assert.equal(summary.deficit, 250);
  assert.equal(summary.alertLevel, 'ok');

  const lowSummary = computeSimStockSummary(
    [{ totalSmsBought: 45, sentSmsCount: 0 }],
    0,
    { thresholdHigh: 200, thresholdMedium: 100, thresholdLow: 50 }
  );
  assert.equal(lowSummary.alertLevel, 'low');
});
