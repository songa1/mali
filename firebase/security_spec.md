# Mali Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Strict Ownership Isolation**: Every financial document under `/users/{userId}/...` can only be read, listed, created, updated, or deleted when `request.auth != null && request.auth.token.email_verified == true && request.auth.uid == userId`.
2. **Owner Field Integrity**: Every document carries `ownerId == request.auth.uid` on creation, and `ownerId` and `createdAt` are strictly immutable on updates.
3. **Integer Money Invariant**: Monetary fields (`amount`, `openingBalance`, `currentBalance`, `plannedAmount`, `spentAmount`, `principalTotal`, `paidTotal`, `remainingBalance`, `expectedAmount`, `actualAmount`, `totalAmount`, `totalSpent`) MUST be `int` (`is int`), never floats or negative where disallowed (`amount > 0`).
4. **No Shadow Fields**: Every `create` validates exact required and allowed keys (`hasAll(...) && hasOnly(...)`), and every `update` validates `affectedKeys().hasOnly(...)` per action plus the full `isValid[Entity]` schema helper.
5. **Temporal Integrity**: `createdAt == request.time` on `create`; `updatedAt == request.time` on `update` and `createdAt == existing().createdAt`.
6. **Zero-PII Referral Privacy**: `/referralCodes/{code}` stores only `{ code, ownerId, createdAt }`. `/users/{userId}/referralEvents/{referredUid}` stores only `{ code, createdAt }` (no email, name, or invitee PII) and can only be created once by `request.auth.uid == referredUid` when `referredUid != userId`.

## 2. "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Cross-user read**: User B attempts `get` on `/users/userA`.
2. **Cross-user list**: User B attempts `list` on `/users/userA/transactions`.
3. **Unverified email write**: User A with `email_verified: false` attempts `create` on `/users/userA/accounts/a1`.
4. **Identity spoofing on create**: User A creates `/users/userA/transactions/t1` with `ownerId: "userB"`.
5. **Shadow / ghost field injection**: User A creates `/users/userA/accounts/a1` with extra `isAdmin: true`.
6. **Float money injection**: User A creates `/users/userA/transactions/t1` with `amount: 100.5`.
7. **Negative transaction amount**: User A creates `/users/userA/transactions/t1` with `amount: -500`.
8. **Oversized ID poisoning**: User A creates a doc with a 200-char ID or invalid characters (`../bad`).
9. **Immutable field tampering**: User A updates `/users/userA/transactions/t1` attempting to mutate `createdAt` or `ownerId`.
10. **Client-forged timestamp**: User A creates `/users/userA/people/p1` with `createdAt: Timestamp.fromDate(new Date('2020-01-01'))` instead of `request.time`.
11. **Oversized array DoS**: User A creates `/users/userA/tasks/t1` with `subtasks` array exceeding 50 items or invalid element type.
12. **Self-referral or hijack**: User A attempts to create `/users/userA/referralEvents/userA` (self-referral) or overwrite `/referralCodes/EXISTING`.
