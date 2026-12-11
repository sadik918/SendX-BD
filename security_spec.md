# SendX BD — Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants

1. **Per-Customer Isolation**: Customer A can never read, list, create, update, or delete Customer B's `users`, `wallets/{uid}/ledger`, `purchaseRequests`, `apiKeys`, `websites`, or `messages` documents.
2. **Zero Self-Credit**: A customer starts with `smsBalance == 0`, `totalCreditsGiven == 0`, `planId == null`, `role == 'customer'`, `isActive == true`. A customer can NEVER increase `smsBalance`, create a `'credit'` ledger entry, edit/delete ledger entries, or promote themselves to `'super_admin'`.
3. **Deactivated Customer Lockout**: A customer with `isActive == false` cannot debit their wallet, queue SMS messages, or regenerate API keys.
4. **Single Super Admin Bootstrap**: Only the first registered account matching the configured `OWNER_EMAIL` (when `/settings/bootstrap` does not yet exist) can claim `'super_admin'`. Subsequent accounts cannot escalate privileges.
5. **Immutable Queue Creation**: Customer-created `messages` must start with `status == 'pending'`; customers can never update or delete messages.
6. **Admin-Only SIM Stock & Plans**: Only Super Admin can read/write `simStock`, edit `plans`, or edit `settings/simAlerts` and `settings/public`.
7. **Strict Timestamps & Keys**: All `createdAt` and `updatedAt` timestamps must equal `request.time`, and every write validates exact allowed keys (`hasOnly`) and string lengths.

## 2. The "Dirty Dozen" Attack Payloads

1. **Privilege Escalation on Register**: Customer registers with `role: 'super_admin'` using a non-owner email -> `PERMISSION_DENIED`.
2. **Self-Credit on Register**: Customer registers with `smsBalance: 5000` -> `PERMISSION_DENIED`.
3. **Self-Credit on Update**: Customer updates own `users/{uid}` to increase `smsBalance` from `10` to `100` -> `PERMISSION_DENIED`.
4. **Shadow Field Injection**: Customer includes ghost field `isVerified: true` on `users/{uid}` or `websites/{id}` -> `PERMISSION_DENIED`.
5. **Cross-Tenant Read (`users`)**: Customer A reads `/users/{customerB}` -> `PERMISSION_DENIED`.
6. **Cross-Tenant List (`messages`)**: Customer A queries `/messages` without `where('userId', '==', uidA)` -> `PERMISSION_DENIED`.
7. **Forged Credit Ledger**: Customer A creates `/wallets/{uidA}/ledger/{id}` with `type: 'credit'` -> `PERMISSION_DENIED`.
8. **Ledger Tampering**: Customer A updates or deletes an existing `/wallets/{uidA}/ledger/{id}` -> `PERMISSION_DENIED`.
9. **Cross-Tenant API Key Theft**: Customer A reads or overwrites `/apiKeys/{customerB}` -> `PERMISSION_DENIED`.
10. **Fake Sent Status on SMS**: Customer A creates `/messages/{id}` with `status: 'sent'` instead of `'pending'` -> `PERMISSION_DENIED`.
11. **Customer Plan Tampering**: Customer A modifies `/plans/starter` price to `1` -> `PERMISSION_DENIED`.
12. **Customer SIM Stock Leak**: Customer A reads or writes `/simStock/{id}` -> `PERMISSION_DENIED`.
