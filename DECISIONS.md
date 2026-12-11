# Architectural Decisions (DECISIONS.md)

1. **Frontend placement at repository root (`src/`, `index.html`, `vite.config.ts`)**:
   - The live preview/build runtime expects Vite's entrypoint at the workspace root. Keeping the frontend at root while housing `/shared`, `/worker`, and `/firebase` as sibling directories lets the PWA compile, lint, and run without nested workspace proxies while keeping strict monorepo separation.

2. **Integer currency units**:
   - All monetary amounts (`amount`, `currentBalance`, `plannedAmount`, `remainingBalance`) are stored as integers (`int` enforced in both Zod and Firestore Security Rules). RWF/KES/UGX use 0 decimal places; USD/EUR/GBP store cents.

3. **Debt Rule A/B/C & Business Loan Draw**:
   - Open debts are stored once per `(personId | businessId, direction)` in `users/{uid}/debts`. Borrowing more tops up the existing open row (`principalTotal` + `remainingBalance`), partial payments increment `paidTotal` and reduce `remainingBalance`, and starting a new month automatically carries every open balance into the new month's `budgetItems` with `status: 'carried'`.

4. **Zero-PII Referral Counting**:
   - `/referralCodes/{code}` stores only `{ code, ownerId, createdAt }`. When a referred user signs up, they write a single non-PII marker at `users/{referrerUid}/referralEvents/{newUid}` so the inviter sees only the aggregate count via `getCountFromServer`.

5. **Graceful Worker Fallback**:
   - Core budgeting, atomic transactions, offline sync, task linking, expected-income confirmation, and CSV export work directly against Firestore offline persistence without requiring `VITE_WORKER_URL`. When `VITE_WORKER_URL` is configured, email reports, Web Push delivery, and R2 30-day reset archiving run through the Cloudflare Worker.
