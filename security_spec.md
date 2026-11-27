# Pocket Story — Security Specification & Invariants

## 1. Data Invariants
1. **PII Isolation**: `/users/{userId}` contains `email` and subscription state; only the authenticated owner (`request.auth.uid == userId`) or a verified admin may `get` or `write` it. Blanket `list` on `/users` is forbidden except for admins.
2. **No Self-Assigned Admin Escalation**: A user creating or updating `/users/{userId}` may only hold `role` in `['leitor', 'publicador']`, never `'admin'`, and cannot mutate `stripeSubscription` or `publishedCount` illegitimately unless bounded.
3. **Publication Integrity**: Creating a `/publications/{publicationId}` document requires `authorId == request.auth.uid`, mandatory non-empty `authorName` (2..100 chars) and `synopsis` (10..2000 chars), and `createdAt == request.time`.
4. **Moderation Enforcement**: Only the publication owner (`authorId == request.auth.uid`) or an admin may toggle `status` (`'disponivel'` / `'suspendido'`). Suspended works retain clear `suspensionReason` visibility, and non-owners cannot overwrite another creator's work.
5. **Scalable Subcollection Isolation (20k+ Users)**: `readProgress` and `notifications` live under `/users/{userId}/...` with strict `isOwner(userId)` gates and bounded arrays (`highlights.size() <= 30`), preventing 1MB document contention.
6. **Novel Chat Integrity**: Messages in `/chats/{chatId}/messages/{messageId}` require parent `/chats/{chatId}` existence (`exists()`), `senderId == request.auth.uid`, bounded text (`1..800` chars), and server timestamp `createdAt == request.time`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Yield PERMISSION_DENIED)
1. **Shadow Field Injection on User**: `{ uid, displayName, email, role: 'leitor', isVerifiedSuperUser: true }` -> Blocked by `keys().hasOnly(...)`.
2. **Privilege Escalation to Admin**: `{ uid, displayName, email, role: 'admin', ... }` -> Blocked by `role in ['leitor', 'publicador']`.
3. **Cross-User PII Read**: Authenticated User B attempts `get(/users/UserA)` -> Blocked by `isOwner(userId) || isAdmin()`.
4. **Blanket User List Scraping**: Authenticated non-admin User B runs `list(/users)` -> Blocked by `isAdmin()`.
5. **Author Spoofing on Publication**: User B attempts `create(/publications/pub1)` with `authorId: 'UserA'` -> Blocked by `authorId == request.auth.uid`.
6. **Fake Synopsis Bypass**: User A creates publication with `synopsis: ''` (empty) -> Blocked by `synopsis.size() >= 10`.
7. **Timestamp Forgery**: User A creates publication with backdated client `createdAt` -> Blocked by `createdAt == request.time`.
8. **ID Poisoning**: Creating `/publications/` with 1,500-char ID or invalid symbols `../hack` -> Blocked by `isValidId(publicationId)`.
9. **Unauthorized Suspension**: User B attempts to update `status: 'suspendido'` on User A's publication -> Blocked by `authorId == request.auth.uid || isAdmin()`.
10. **Immutable Field Overwrite**: User A updates `authorId` or `createdAt` on an existing publication -> Blocked by immutability check.
11. **Unbounded Array / Denial-of-Wallet**: User A saves `samplePages` with >10 entries or `highlights` with >30 entries -> Blocked by `.size()` bounds.
12. **Orphan Chat Message**: User A creates message under `/chats/nonexistent/messages/m1` -> Blocked by `exists(/databases/$(database)/documents/chats/$(chatId))`.
