import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAdminTabPath,
  buildMerchantTabPath,
  evaluateServerAdminEligibility,
  evaluateServerMerchantEligibility,
  isAdminPortalPath,
  isEmailInSuperAdminList,
  isMerchantPortalPath,
  isSafePortalRedirectPath,
  resolvePortalFromLocation,
} from './portalRules';

const TEST_ADMINS = ['admin@sendxbd.com', 'sadikulislam45974@gmail.com'] as const;

test('portal route resolver cleanly separates public, /login merchant, /admin, and /recharge', () => {
  const pub = resolvePortalFromLocation('/');
  assert.equal(pub.portal, 'public');

  const terms = resolvePortalFromLocation('/terms');
  assert.equal(terms.portal, 'public');
  assert.equal(terms.legalDoc, 'terms');

  const merchLogin = resolvePortalFromLocation('/login');
  assert.equal(merchLogin.portal, 'merchant');
  assert.equal(merchLogin.merchantTab, 'dashboard');
  assert.equal(merchLogin.authMode, 'login');

  const merchDeep = resolvePortalFromLocation('/login/apikey');
  assert.equal(merchDeep.portal, 'merchant');
  assert.equal(merchDeep.merchantTab, 'apikey');

  const merchDocs = resolvePortalFromLocation('/login/docs');
  assert.equal(merchDocs.portal, 'merchant');
  assert.equal(merchDocs.merchantTab, 'apikey');
  assert.equal(merchDocs.merchantApiSubTab, 'docs');

  const merchRegister = resolvePortalFromLocation('/login', '?mode=register');
  assert.equal(merchRegister.portal, 'merchant');
  assert.equal(merchRegister.authMode, 'register');

  const adminRoot = resolvePortalFromLocation('/admin');
  assert.equal(adminRoot.portal, 'admin');
  assert.equal(adminRoot.adminTab, 'dashboard');

  const adminDeep = resolvePortalFromLocation('/admin/customers/');
  assert.equal(adminDeep.portal, 'admin');
  assert.equal(adminDeep.adminTab, 'customers');

  const adminAbuse = resolvePortalFromLocation('/admin/abuse');
  assert.equal(adminAbuse.portal, 'admin');
  assert.equal(adminAbuse.adminTab, 'abuse');

  const adminSupport = resolvePortalFromLocation('/admin/support');
  assert.equal(adminSupport.portal, 'admin');
  assert.equal(adminSupport.adminTab, 'support');

  const adminStaff = resolvePortalFromLocation('/admin/staff');
  assert.equal(adminStaff.portal, 'admin');
  assert.equal(adminStaff.adminTab, 'staff');
  assert.equal(adminStaff.adminInviteToken, null);

  const adminProfit = resolvePortalFromLocation('/admin/profit');
  assert.equal(adminProfit.portal, 'admin');
  assert.equal(adminProfit.adminTab, 'profit');

  const adminRechargePkgs = resolvePortalFromLocation('/admin/recharge-packages');
  assert.equal(adminRechargePkgs.portal, 'admin');
  assert.equal(adminRechargePkgs.adminTab, 'recharge_packages');
  assert.equal(buildAdminTabPath('recharge_packages'), '/admin/recharge-packages');

  const adminPlanPayments = resolvePortalFromLocation('/admin/plan-payments');
  assert.equal(adminPlanPayments.portal, 'admin');
  assert.equal(adminPlanPayments.adminTab, 'plan_payments');
  assert.equal(buildAdminTabPath('plan_payments'), '/admin/plan-payments');

  const adminRechargePayments = resolvePortalFromLocation('/admin/recharge-payments');
  assert.equal(adminRechargePayments.portal, 'admin');
  assert.equal(adminRechargePayments.adminTab, 'recharge_payments');
  assert.equal(buildAdminTabPath('recharge_payments'), '/admin/recharge-payments');

  const adminInvite = resolvePortalFromLocation('/admin/invite/Tok_Staff_99');
  assert.equal(adminInvite.portal, 'admin');
  assert.equal(adminInvite.adminInviteToken, 'Tok_Staff_99');

  const merchSupport = resolvePortalFromLocation('/login/support');
  assert.equal(merchSupport.portal, 'merchant');
  assert.equal(merchSupport.merchantTab, 'support');

  const merchRecharge = resolvePortalFromLocation('/login/recharge');
  assert.equal(merchRecharge.portal, 'merchant');
  assert.equal(merchRecharge.merchantTab, 'recharge');
  assert.equal(buildMerchantTabPath('recharge'), '/login/recharge');
  assert.equal(isSafePortalRedirectPath('/login/recharge', 'merchant'), true);

  const merchRechargeReturn = resolvePortalFromLocation('/login/recharge', '?payment=return&ref=SX-PKG-1');
  assert.equal(merchRechargeReturn.portal, 'merchant');
  assert.equal(merchRechargeReturn.merchantTab, 'recharge');
  assert.equal(merchRechargeReturn.paymentReturnRef, 'SX-PKG-1');

  const recharge = resolvePortalFromLocation('/recharge/tok_abc123');
  assert.equal(recharge.portal, 'recharge');
  assert.equal(recharge.rechargeToken, 'tok_abc123');

  const guestCheckout = resolvePortalFromLocation('/checkout/starter');
  assert.equal(guestCheckout.portal, 'checkout');
  assert.equal(guestCheckout.checkoutPlanId, 'starter');
  assert.equal(guestCheckout.paymentReturnRef, null);

  const guestReturn = resolvePortalFromLocation('/checkout/growth', '?reference=SXG-ABC-123&payment=return');
  assert.equal(guestReturn.portal, 'checkout');
  assert.equal(guestReturn.checkoutPlanId, 'growth');
  assert.equal(guestReturn.paymentReturnRef, 'SXG-ABC-123');

  const checkoutReturnOnly = resolvePortalFromLocation('/checkout/return', '?reference=SXG-RET-99');
  assert.equal(checkoutReturnOnly.portal, 'checkout');
  assert.equal(checkoutReturnOnly.checkoutPlanId, null);
  assert.equal(checkoutReturnOnly.paymentReturnRef, 'SXG-RET-99');
  assert.equal(checkoutReturnOnly.paymentReturnStatus, null);

  const checkoutFail = resolvePortalFromLocation('/checkout/return', '?ref=SXB-FAIL-1&payment=fail');
  assert.equal(checkoutFail.portal, 'checkout');
  assert.equal(checkoutFail.paymentReturnRef, 'SXB-FAIL-1');
  assert.equal(checkoutFail.paymentReturnStatus, 'fail');

  const checkoutCancelled = resolvePortalFromLocation('/checkout/return', '?ref=SXB-CANC-1&status=cancelled');
  assert.equal(checkoutCancelled.portal, 'checkout');
  assert.equal(checkoutCancelled.paymentReturnRef, 'SXB-CANC-1');
  assert.equal(checkoutCancelled.paymentReturnStatus, 'cancelled');

  const checkoutSuccess = resolvePortalFromLocation('/checkout/return', '?order_id=SXB-OK-1&payment=success');
  assert.equal(checkoutSuccess.portal, 'checkout');
  assert.equal(checkoutSuccess.paymentReturnRef, 'SXB-OK-1');
  assert.equal(checkoutSuccess.paymentReturnStatus, 'success');

  const claimRoute = resolvePortalFromLocation('/claim');
  assert.equal(claimRoute.portal, 'claim');
});

test('portal deep-link builders and same-portal guards never cross between /login and /admin', () => {
  assert.equal(buildMerchantTabPath('dashboard'), '/login');
  assert.equal(buildMerchantTabPath('websites'), '/login/websites');
  assert.equal(buildAdminTabPath('dashboard'), '/admin');
  assert.equal(buildAdminTabPath('licences'), '/admin/licences');

  assert.equal(isAdminPortalPath('/admin/reports'), true);
  assert.equal(isAdminPortalPath('/login/reports'), false);
  assert.equal(isMerchantPortalPath('/login/campaigns'), true);
  assert.equal(isMerchantPortalPath('/admin'), false);

  assert.equal(isSafePortalRedirectPath('/admin/customers', 'admin'), true);
  assert.equal(isSafePortalRedirectPath('/login/plans', 'admin'), false);
  assert.equal(isSafePortalRedirectPath('/login/plans', 'merchant'), true);
  assert.equal(isSafePortalRedirectPath('/admin', 'merchant'), false);
  assert.equal(isSafePortalRedirectPath('//evil.com/admin', 'admin'), false);
});

test('SUPER_ADMIN_EMAILS + stored role gate rejects non-admins and spoofed client flags', () => {
  assert.equal(isEmailInSuperAdminList('ADMIN@sendxbd.com', TEST_ADMINS), true);
  assert.equal(isEmailInSuperAdminList('merchant@example.com', TEST_ADMINS), false);

  // Regular merchant rejected at /admin
  const merchantAtAdmin = evaluateServerAdminEligibility({
    email: 'merchant@example.com',
    storedRole: 'customer',
    superAdminEmails: TEST_ADMINS,
  });
  assert.equal(merchantAtAdmin.allowed, false);
  assert.equal(merchantAtAdmin.messageBn, 'এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই');

  // Even if storedRole were somehow tampered outside SUPER_ADMIN_EMAILS, still rejected!
  const nonListedAdminRole = evaluateServerAdminEligibility({
    email: 'hacker@example.com',
    storedRole: 'super_admin',
    superAdminEmails: TEST_ADMINS,
  });
  assert.equal(nonListedAdminRole.allowed, false);

  // Legitimate Super Admin succeeds even if customer-side isActive were toggled
  const validAdmin = evaluateServerAdminEligibility({
    email: 'admin@sendxbd.com',
    storedRole: 'super_admin',
    superAdminEmails: TEST_ADMINS,
  });
  assert.equal(validAdmin.allowed, true);
});

test('merchant portal blocks deactivated customers and non-owners in single-user mode, and enforces logout-all timestamps', () => {
  const deactivatedCustomer = evaluateServerMerchantEligibility({
    isActive: false,
    editionMode: 'provider',
    ownerUid: null,
    uid: 'cust_1',
    isSuperAdmin: false,
  });
  assert.equal(deactivatedCustomer.allowed, false);
  assert.equal(deactivatedCustomer.deactivated, true);

  const nonOwnerSingleUser = evaluateServerMerchantEligibility({
    isActive: true,
    editionMode: 'single_user',
    ownerUid: 'owner_1',
    uid: 'cust_2',
    isSuperAdmin: false,
  });
  assert.equal(nonOwnerSingleUser.allowed, false);
  assert.equal(nonOwnerSingleUser.singleUserBlocked, true);

  // Dual-role owner / Super Admin can access merchant portal cleanly in single-user mode
  const ownerAtLogin = evaluateServerMerchantEligibility({
    isActive: true,
    editionMode: 'single_user',
    ownerUid: 'owner_1',
    uid: 'owner_1',
    isSuperAdmin: true,
  });
  assert.equal(ownerAtLogin.allowed, true);

  // All-device logout invalidates older auth_time sessions on both merchant and admin
  const revokedMerchant = evaluateServerMerchantEligibility({
    isActive: true,
    editionMode: 'provider',
    ownerUid: null,
    uid: 'cust_1',
    isSuperAdmin: false,
    tokenAuthTimeMs: 1_700_000_000_000,
    sessionInvalidBeforeMs: 1_700_000_050_000,
  });
  assert.equal(revokedMerchant.allowed, false);
  assert.equal(revokedMerchant.sessionRevoked, true);

  const revokedAdmin = evaluateServerAdminEligibility({
    email: 'admin@sendxbd.com',
    storedRole: 'super_admin',
    superAdminEmails: TEST_ADMINS,
    tokenAuthTimeMs: 1_700_000_000_000,
    sessionInvalidBeforeMs: 1_700_000_050_000,
  });
  assert.equal(revokedAdmin.allowed, false);
  assert.equal(revokedAdmin.sessionRevoked, true);
});
