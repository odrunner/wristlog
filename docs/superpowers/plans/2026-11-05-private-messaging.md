# Private Messaging (DMs) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 1:1 private messages with a request/accept gate (reply = accept), post sharing into threads, push via the existing notifications webhook, dark-launched behind an internal-accounts guard.

**Architecture:** Two new RLS tables (`dm_conversations`, `dm_messages`) written only through SECURITY DEFINER RPCs that enforce blocks, suspension, rate limits and the request gate; reads are plain client SELECTs under participant-only policies. Notification rows of two new types fan out to push/email through the existing `send-push`/`send-email` webhooks. Client is vanilla JS inside index.html: an off-tab `page-messages` reached from a header envelope icon, polling (no realtime).

**Tech Stack:** Supabase (Postgres RPCs + RLS), Deno edge functions, vanilla JS in index.html, node:test units in wrotate_test.js mirrors, Playwright mocked E2E.

**Spec:** docs/superpowers/specs/2026-11-05-private-messaging-design.md

## Global Constraints

- Vanilla JS, no frameworks; no emoji anywhere; browser `confirm()`/`alert()` forbidden — inline toast UI.
- No hand-typed colour/size/spacing/radius/shadow/weight/duration/opacity: design-system tokens + role classes only; `node scripts/ds-count.mjs` must show no budget increase (index.html is a counted file; never raise `tests/design-system-budget.json`).
- Message body: trimmed, 1–2000 chars; a message may instead carry only `shared_log_id` (empty body allowed then, not both empty).
- Rate limits: `dm_start` max 5 new pending requests/sender/day; `dm_send` max 60/hour and 500/day per sender.
- Dark-launch guard: until the enable-for-all release, `dm_start` requires the **sender** to be in `internal_accounts`.
- SQL house style: `SECURITY DEFINER SET search_path = public`, `REVOKE EXECUTE … FROM PUBLIC, anon` + `GRANT … TO authenticated` per RPC, explicit table GRANTs in the same file, no hardcoded UUIDs, file ends `NOTIFY pgrst, 'reload schema';`, deploy via `npx supabase db query --linked --file sql/2026-11-05-dms.sql`.
- Every new export in wrotate_test.js needs tests hitting its branches (`npm run test:coverage`, ≥94% branches) — run it before every push, plus `npm run test:functions` when edge libs change.
- `sw.js` PRECACHE version `wristlog-vNN` bumped once, in the final ship task.
- Pre-commit hook does an unconditional `git add index.html`: before every commit that isn't meant to touch index.html, check `git diff HEAD -- index.html` is empty of unrelated changes.
- UAT with testuser/testuser2 only; never post publicly with them; never message real users.
- Edge function deploys (`--no-verify-jwt` + `npm run test:smoke`) and any user-visible enablement are USER-GATED — marked in Task 9.

## Review Focus

1. **Message body containing HTML** (`<img onerror=…>`) must render as inert text — pinned: XSS assertion in Task 8's thread spec (render path uses the existing `esc()`).
2. **Block created after acceptance**: `dm_send` into that conversation must error and `dm_inbox` must omit it — pinned: live verification step in Task 2.
3. **Requester acting while 'pending'**: a second `dm_start` to the same target and any `dm_send` by the requester must both error — pinned: live verification in Task 2.
4. **iOS badge drift**: `dm_mark_read` must flip the matching unread `message`/`message_request` notification rows to `is_read=true`, or the server-computed badge inflates forever — pinned: live verification in Task 2.
5. **Shared post the recipient cannot see** (friends-only log): thread shows the "Post unavailable" placeholder, no error and no data — pinned: mocked-E2E case in Task 8.

---

### Task 1: Schema — tables, RLS, grants, notification types

**Files:**
- Create: `sql/2026-11-05-dms.sql` (header comment: path, spec reference, deploy command, guarding test)
- Test: `tests/dms-sql.test.js`

**Interfaces:**
- Produces: tables `dm_conversations(id uuid pk, user_lo uuid, user_hi uuid, requester_id uuid, status text, created_at, accepted_at, last_message_at, lo_last_read_at, hi_last_read_at)` with `CHECK (user_lo < user_hi)`, `CHECK (status IN ('pending','accepted','declined'))`, `UNIQUE(user_lo, user_hi)`; `dm_messages(id uuid pk, conversation_id uuid REFERENCES dm_conversations ON DELETE CASCADE, sender_id uuid, body text, shared_log_id text, created_at)` with `CHECK (char_length(body) <= 2000)`. Both FK user columns `REFERENCES auth.users(id) ON DELETE CASCADE` (the `follows` pattern — account deletion needs no `delete-user` change). `notifications.type` CHECK extended with `'message'`,`'message_request'`. `profiles.dm_privacy text NOT NULL DEFAULT 'everyone'` with `CHECK (dm_privacy IN ('everyone','following','nobody'))` (readable through the existing profiles SELECT; writable by the owner through the existing own-row UPDATE policy).

- [ ] **Step 1: Write the failing test** — `tests/dms-sql.test.js` (node:test, same style as the newest `tests/*-sql.test.js`), reading `sql/2026-11-05-dms.sql` as text and asserting: both CREATE TABLEs present; `ENABLE ROW LEVEL SECURITY` twice; participant-only SELECT policies on both tables (regex for `user_lo` and `user_hi` in the conversations policy, an EXISTS against `dm_conversations` in the messages policy); sender-only DELETE policy on `dm_messages`; **no** INSERT or UPDATE policy on either table; `GRANT SELECT` to `authenticated` on both + `GRANT DELETE ON public.dm_messages TO authenticated`; `ON DELETE CASCADE` ≥ 3 times; index on `dm_messages (conversation_id, created_at`; the two new notification types in an ALTER of the notifications CHECK constraint; `ALTER TABLE public.profiles ADD COLUMN` with `dm_privacy` and its three-value CHECK; no literal UUIDs (regex); file ends with `NOTIFY pgrst, 'reload schema';`.
- [ ] **Step 2: Run** `node --test tests/dms-sql.test.js` — Expected: FAIL (file missing).
- [ ] **Step 3: Write the SQL** for everything in Produces, plus indexes `dm_messages(conversation_id, created_at DESC)`, `dm_conversations(user_lo)`, `dm_conversations(user_hi)`, partial `dm_conversations(status) WHERE status='pending'`. Comment on the tables: "writes via SECURITY DEFINER RPCs only". Extend the notifications type CHECK by `ALTER TABLE … DROP CONSTRAINT … ADD CONSTRAINT` listing all existing types (copy the current list from `sql/schema.sql`) plus the two new ones.
- [ ] **Step 4: Run** `node --test tests/dms-sql.test.js` — Expected: PASS. Also `npm test` stays green.
- [ ] **Step 5: Commit** `git add sql/2026-11-05-dms.sql tests/dms-sql.test.js && git commit -m "feat(dms): schema for private messaging"` (check `git diff HEAD -- index.html` is clean first).

### Task 2: RPCs — the whole DM state machine, deployed and live-verified

**Files:**
- Modify: `sql/2026-11-05-dms.sql` (append RPCs)
- Modify: `tests/dms-sql.test.js` (extend assertions)

**Interfaces:**
- Produces (all `SECURITY DEFINER SET search_path = public`, REVOKE PUBLIC/anon, GRANT authenticated unless noted):
  - `dm_start(p_target uuid, p_body text, p_log_id text DEFAULT NULL) RETURNS jsonb` → `{"conversation_id": uuid, "status": "pending"|"accepted"}`
  - `dm_send(p_conversation uuid, p_body text, p_log_id text DEFAULT NULL) RETURNS jsonb` → `{"message_id": uuid}`
  - `dm_respond(p_conversation uuid, p_accept boolean) RETURNS void`
  - `dm_mark_read(p_conversation uuid) RETURNS void`
  - `dm_inbox() RETURNS jsonb` → `{"unread": int, "requests_in": [{"id","created_at","first":{"body","shared_log_id","created_at"},"profile":{"id","username","display_name","avatar_url"}}], "requests_out": [{"id","created_at","profile":{…}}], "conversations": [{"id","last_message_at","unread":bool,"last":{"body","shared_log_id","sender_id","created_at"},"profile":{…}}]}` (profile = the other party; conversations sorted by `last_message_at` DESC; rows with a block in either direction omitted everywhere)
  - `dm_unread_count() RETURNS integer` (conversations with messages newer than my read marker + incoming pending requests; block-filtered)
  - `dm_report_message(p_message_id uuid, p_reason text, p_details text) RETURNS void` — caller must be a participant; inserts `content_reports(content_type='message', content_id=message id, reported_user_id=sender, details = reason + server-side snapshot of body/shared_log_id/sender)`
  - `dm_rate_ok(p_sender uuid) RETURNS boolean` — internal; REVOKE from authenticated too.
- Behavior pinned by the spec (implementer follows exactly): `dm_start` checks not-self → sender not suspended → **sender in `internal_accounts` (dark-launch guard, marked `-- DARK LAUNCH: remove in enable-for-all release`)** → no block either direction → target's `dm_privacy` ('nobody' = error `dm_not_allowed` always, even when the target follows the sender; 'following' = error unless the target follows the sender; the check applies only to incoming starts — reviving a 'declined' row as the original decliner is an outward act and skips it) → existing pair row: 'pending' from me = error; 'pending' from them = accept + append (same as reply); 'declined' where I was requester = error; 'declined' where I was target = revive as 'accepted' + append; none = create ('accepted' when target follows sender or close friends via `friend_requests.status='accepted'` + mutual follow, else 'pending', ≤5 new pending/day) → insert message → insert notification (`message_request` when pending, else `message`, `ref_id` = conversation id, actor = sender, recipient = other party). `dm_send`: participant, 'accepted' only — except target replying to 'pending' which first flips it to 'accepted'; requester on 'pending' = error; re-check block/suspension; `dm_rate_ok`; touch `last_message_at` + sender's own read marker; insert `message` notification. `p_log_id` when present must exist in `logs`. Body rules from Global Constraints. `dm_mark_read`: set caller's side marker AND `UPDATE notifications SET is_read=true WHERE user_id=auth.uid() AND type IN ('message','message_request') AND ref_id = p_conversation::text AND is_read=false`.

- [ ] **Step 1: Extend the sql test (failing)** — assert: each public RPC name appears with `SECURITY DEFINER`; `REVOKE` + `GRANT EXECUTE` per public RPC; `dm_rate_ok` revoked from `authenticated`; the dark-launch marker comment `DARK LAUNCH` present; `internal_accounts` referenced; `user_blocks` referenced in both directions (two symmetric EXISTS); the `UPDATE notifications` in `dm_mark_read`.
- [ ] **Step 2: Run** `node --test tests/dms-sql.test.js` — Expected: FAIL on the new assertions.
- [ ] **Step 3: Write the RPCs** (plpgsql; validate inputs in SQL; RAISE EXCEPTION with short stable codes like `dm_blocked`, `dm_pending`, `dm_declined`, `dm_rate_limited`, `dm_not_participant`, `dm_bad_body`, `dm_not_allowed` — the client switches on these).
- [ ] **Step 4: Run** `node --test tests/dms-sql.test.js && npm test` — Expected: PASS.
- [ ] **Step 5: Deploy** `npx supabase db query --linked --file sql/2026-11-05-dms.sql` (safe: tables empty, dm_start guarded to internal accounts).
- [ ] **Step 6: Live verification with simulated auth** (`npx supabase db query --linked` + `set_config('request.jwt.claims','{"sub":"<uuid>"}',true)`; look up testuser/testuser2 uuids first — never hardcode them in committed files). Verify and record output for: (a) testuser `dm_start` → testuser2 returns `status:'accepted'` (mutual follows); (b) delete that row, remove one follow edge, `dm_start` → `'pending'`, second `dm_start` errors `dm_pending`, requester `dm_send` errors `dm_pending` (Review Focus 3); (c) testuser2 `dm_send` reply flips to accepted; (d) insert a `user_blocks` row, `dm_send` errors `dm_blocked` and `dm_inbox` omits the conversation (Review Focus 2), then remove the block; (e) `dm_unread_count` > 0 for testuser2, `dm_mark_read` returns it to 0 AND `SELECT is_read FROM notifications WHERE ref_id=<conv>` is all true (Review Focus 4); (f) `dm_report_message` by a participant inserts a `content_reports` row whose `details` contains the body, by a non-participant errors; (g) confirm the dark-launch guard: `dm_start` for a sender not in `internal_accounts` errors (temporarily remove one test uuid from the table, or read the function source); (h) set testuser2 `dm_privacy='nobody'` → testuser `dm_start` errors `dm_not_allowed`; set `'following'` with the follow edge absent → same error; with it present → succeeds; reset to `'everyone'`. Restore the follow edge and clean up all test rows (conversations CASCADE).
- [ ] **Step 7: Commit** `git commit -m "feat(dms): DM state-machine RPCs (dark-launched)"`.

### Task 3: Push + email fan-out for the two new types

**Files:**
- Modify: `supabase/functions/send-push/lib.ts` (`buildMessage`, `buildRoute`)
- Modify: `supabase/functions/send-push/lib.test.ts`
- Modify: `supabase/functions/send-email/lib.ts` (`TYPE_TO_CATEGORY` + request template)
- Modify: `supabase/functions/send-email/lib.test.ts`

**Interfaces:**
- Produces: `buildRoute` maps `message` and `message_request` → `{route:'messages', id:<ref_id = conversation id>}`. `buildMessage` texts, exactly: `message_request` → `"<display name> wants to send you a message"`; `message` → `"<display name> sent you a message"` (no body preview — privacy). `TYPE_TO_CATEGORY['message_request'] = 'social'`; `message` deliberately absent (push-only). Email CTA links `https://wrotate.com/open` (never bare root).

- [ ] **Step 1: Write failing tests** in both `lib.test.ts` files: route mapping for both types; the two exact alert strings; `message_request` category is `'social'` and its email body contains the request framing + `/open` CTA and **no `var(--`**; `TYPE_TO_CATEGORY['message']` is `undefined`.
- [ ] **Step 2: Run** `npm run test:functions` — Expected: FAIL.
- [ ] **Step 3: Implement** the new cases following each file's existing case style.
- [ ] **Step 4: Run** `npm run test:functions` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(dms): push route + request email for message types"`. **No deploy here** — deploys are user-gated in Task 9.

### Task 4: Client pure helpers (mirrored) + unit tests

**Files:**
- Modify: `wrotate_test.js` (new exports), `index.html` (identical mirrored functions, near the other pure helpers)
- Test: the project's existing unit-test file arrangement for wrotate_test.js exports (follow where neighbouring helpers are tested)

**Interfaces:**
- Produces (exact signatures, used by Tasks 5–7):
  - `dmValidateBody(body, hasLog)` → `{ok:true, body:<trimmed>}` | `{ok:false, error:'empty'|'too_long'}` (empty ok when `hasLog`)
  - `dmInboxToState(raw)` → `{unread:0, requestsIn:[], requestsOut:[], conversations:[]}` with defensive defaults for null/missing fields, conversations re-sorted by `last_message_at` DESC
  - `dmGroupMessages(messages, myId)` → ordered array of `{kind:'day', date:'YYYY-MM-DD'}` separators and `{kind:'msg', id, own:bool, body, sharedLogId, senderId, createdAt}` items (ascending time)
  - `dmErrorText(code)` → user-facing plain-language string for each RPC error code from Task 2 (`dm_blocked` → neutral "Couldn't send" — never reveal a block; `dm_not_allowed` → "They aren't accepting message requests"; `dm_rate_limited`, `dm_pending`, `dm_declined`, `dm_bad_body`, default)
  - `dmCanMessage(targetProfile, iFollowThem, theyFollowMe)` → bool from `targetProfile.dm_privacy` ('everyone' → true; 'following' → `theyFollowMe`; 'nobody' → false) — drives hiding the profile Message button
- Consumes: Task 2's `dm_inbox()` jsonb shape and error codes.

- [ ] **Step 1: Write failing tests** covering every branch of all five exports: empty/whitespace/2001-char/exact-2000 bodies, hasLog with empty body; null raw, missing arrays, unsorted input; day-boundary grouping, own vs other, empty list; every error code + unknown code; all three `dm_privacy` values plus a missing/unknown value (treat as 'everyone').
- [ ] **Step 2: Run** `npm test` — Expected: new tests FAIL.
- [ ] **Step 3: Implement** in wrotate_test.js and mirror verbatim into index.html.
- [ ] **Step 4: Run** `npm test && npm run test:coverage` — Expected: PASS, branch threshold holds.
- [ ] **Step 5: Commit** `git commit -m "feat(dms): pure DM helpers + tests"`.

### Task 5: Messages page — envelope, badge, inbox, requests, polling, push route

**Files:**
- Modify: `index.html` — header buttons (~:3236-3247), new `<div id="page-messages" class="page">`, `loadNotifications` (~:10872), the 30s poll site (~:17576), `openPushRoute` (~:31499)

**Interfaces:**
- Consumes: `dm_inbox`/`dm_unread_count` RPCs, Task 4 helpers.
- Produces (used by Tasks 6–7): `openMessagesPage()` (off-tab activation, the `showExplorePage()` pattern), `loadDmInbox()` → `renderDmInbox(state)`, `loadDmUnread()` → `updateDmBadge(n)`, `respondDmRequest(convId, accept)`, global `dmState`. Envelope button id `#dm-btn`, badge `#dm-badge`.

- [ ] **Step 1: Header + page skeleton** — envelope glyph button (monochrome text glyph, not emoji) with badge span, styled with existing role classes/tokens only; `page-messages` with page-title, Requests section container, conversations list container, empty state ("No messages yet" + one plain sentence).
- [ ] **Step 2: Inbox logic** — `loadDmInbox()` calls `rpc('dm_inbox')` → `dmInboxToState` → render: incoming requests show the first message body (escaped) + Accept / Decline / Block row; outgoing show "Request sent"; conversation rows show avatar, name, escaped preview (shared-post-only last message previews as "Shared a post"), unread dot, relative time. `respondDmRequest` calls `rpc('dm_respond')`, re-renders, toast on error via `dmErrorText`.
- [ ] **Step 3: Badge + polling** — `loadDmUnread()` calls `rpc('dm_unread_count')`; invoke it inside the existing 30s notification poll handler and on sign-in bootstrap; clear interval state on sign-out exactly where `_notifPollId` is cleared.
- [ ] **Step 4: Bell exclusion** — add `.not('type','in','("message","message_request")')` (query-level) to the `loadNotifications` fetch.
- [ ] **Step 5: Push route** — `openPushRoute`: `case 'messages'` → `openMessagesPage()` then, when `id` present, `openDmThread(id)` (Task 6; guard with `typeof openDmThread === 'function'` until then — remove guard in Task 6).
- [ ] **Step 6: Gate the UI** — envelope hidden unless `featureFlag('dms')`.
- [ ] **Step 7: Verify** — `npm test` green (ratchet unchanged: `node scripts/ds-count.mjs` shows no increase); manual check on http://localhost:3000 with the flag on: page opens, empty state renders, badge polls without console errors.
- [ ] **Step 8: Commit** `git commit -m "feat(dms): messages page, inbox, badge, push route (flag-gated)"`.

### Task 6: Thread view — messages, composer, shared-post card, delete, report

**Files:**
- Modify: `index.html`

**Interfaces:**
- Consumes: Tasks 4–5; `dm_send`, `dm_mark_read`, `dm_report_message` RPCs; direct `dm_messages` select; existing `esc()`, toast helpers, `scrollToFeedPost`.
- Produces: `openDmThread(convId)` (loads newest 50 via `.from('dm_messages').select().eq('conversation_id',…).order('created_at',{ascending:false}).limit(50)`, reversed for display), `sendDmMessage(convId, body, logId)` (optimistic append, failure toast + removal), `startDmWith(userId, body, logId)` wrapping `dm_start` (used by Task 7).

- [ ] **Step 1: Thread render** — bubbles from `dmGroupMessages` (own right / theirs left, role classes + tokens only, every body through `esc()`), day separators, back-to-inbox control; `dm_mark_read` on open and after new messages arrive while open; per-message ⋮: own → Delete (direct RLS DELETE + re-render), theirs → Report (reason picker reusing the existing report reasons UI → `dm_report_message`).
- [ ] **Step 2: Shared-post card** — when `sharedLogId` present, fetch the log via normal client select (RLS decides): found → compact card (photo thumb if any, watch/brand line, caption excerpt) tapping through to the post (`scrollToFeedPost`); not found → "Post unavailable" placeholder card (Review Focus 5).
- [ ] **Step 3: Composer** — pinned bottom, input at the 16px iOS no-zoom size via its existing role class, send button; `dmValidateBody` client-side; optimistic send; while the conversation is an incoming 'pending' request, the composer sits under an inline "Replying accepts the request" note; for an outgoing pending request the composer is replaced by "Waiting for <name> to accept".
- [ ] **Step 4: Thread polling** — 10s interval fetching messages newer than the last-rendered `created_at`, active only while the thread is open AND the document is visible (reuse the visibilitychange pattern); interval cleared on leaving the thread and on sign-out.
- [ ] **Step 5: Verify** — `npm test` + ratchet unchanged; manual local two-browser check (testuser in one, testuser2 in another): send, reply, delete, report round-trip.
- [ ] **Step 6: Commit** `git commit -m "feat(dms): thread view, composer, shared-post card"`.

### Task 7: Entry points — profile Message button, post "Send to…"

**Files:**
- Modify: `index.html` — profile action row (~:8960-8967), post ⋮ overflow (~:15294-15302)

**Interfaces:**
- Consumes: `startDmWith` / `openDmThread` (Task 6), `dmState` (Task 5), `followingProfiles`, `sharePost` neighbourhood.

- [ ] **Step 1: Profile button** — in the other-user action row, flag-gated: existing accepted conversation → "Message" opens the thread; outgoing pending → disabled "Requested"; blocked either way, own profile, or `dmCanMessage(...) === false` → no button; otherwise "Message" opens a minimal first-message composer (inline panel, not `prompt()`) that calls `startDmWith`. (Server still enforces — the hidden button is courtesy, `dm_not_allowed` the backstop.)
- [ ] **Step 1b: Settings control** — "Who can message me" three-option control (Everyone / People I follow / Nobody) next to the existing privacy settings (collection/wishlist visibility), writing `profiles.dm_privacy` via the normal own-profile update; flag-gated with the rest.
- [ ] **Step 2: Send-to picker** — "Send to…" item in the post ⋮ menu (flag-gated): panel listing accepted conversations first, then followed users not yet in one; choosing a target sends the post (`dm_send` with `p_log_id`, or `startDmWith(user, '', logId)` — a request carrying the post); success toast "Sent", gate errors via `dmErrorText`.
- [ ] **Step 3: Verify** — `npm test` + ratchet; manual: share a friends-only post testuser→testuser2 and confirm the card renders for a close friend; profile button states cycle correctly.
- [ ] **Step 4: Commit** `git commit -m "feat(dms): profile message button + send-post picker"`.

### Task 8: Mocked E2E

**Files:**
- Create: `tests/e2e/dms.spec.js` (follow the route-mocking pattern of the newest spec in tests/e2e/)

- [ ] **Step 1: Write the spec** (mock `rpc/dm_inbox`, `rpc/dm_unread_count`, `rpc/dm_send`, `rpc/dm_respond`, `dm_messages` select, `logs` select; flag forced on): (a) badge shows mocked unread count; (b) inbox renders a request with the first message and Accept/Decline; accepting calls `dm_respond` and the row moves to conversations; (c) thread renders mocked messages — one body is `<img src=x onerror="document.title='xss'">` and the spec asserts it appears as text and `document.title` is unchanged (Review Focus 1); (d) a message with `shared_log_id` whose mocked `logs` select returns `[]` renders the "Post unavailable" placeholder (Review Focus 5); (e) composer send appends optimistically and posts to `dm_send`.
- [ ] **Step 2: Run** `npm run test:e2e` — Expected: new spec PASSES, all 179 existing still green.
- [ ] **Step 3: Commit** `git commit -m "test(dms): mocked e2e for inbox, thread, xss, shared-post gate"`.

### Task 9: Ship — docs, SW bump, deploys, UAT, enable-for-all

**Files:**
- Modify: `sw.js` (PRECACHE `wristlog-vNN` +1), `index.html` (Help page + What's New feature entry: "Private messages" — features-only rule), later a new `sql/2026-11-XX-dms-enable.sql`

- [ ] **Step 1: Help + What's New** — one feature entry ("Private messages: send a message request from any profile; sharing a post works too"), Help section covering requests, accepting by replying, blocking, reporting. Plain language, no emoji.
- [ ] **Step 2: SW bump** + full gate: `npm test && npm run test:coverage && npm run test:functions && npm run test:e2e` — all green, each command's own exit status checked.
- [ ] **Step 3: Commit** `git commit -m "feat(dms): help, whats-new, sw bump"`.
- [ ] **Step 4: USER GATE — deploy** (ask before each): `npx supabase functions deploy send-push --no-verify-jwt`, same for `send-email`, then `npm run test:smoke`; `git push origin main` (publishes the flag-gated client).
- [ ] **Step 5: UAT (dark)** — flag on for test accounts only; run the full matrix from the spec on the production stack: auto-accept path (mutual follows), request path (temporarily remove one follow edge, restore after), reply-accepts, decline, block freeze + inbox hide, report (admin email arrives via report-notify), shared friends-only post visible to close friend, push tap deep-links to the thread on a real device, badge clears after reading, "Who can message me" = Nobody hides the other account's Message button and `dm_start` is refused server-side.
- [ ] **Step 6: USER GATE — enable for all**: new `sql/2026-11-XX-dms-enable.sql` removing the `DARK LAUNCH` internal-accounts check from `dm_start` (re-CREATE OR REPLACE, NOTIFY pgrst); remove the `featureFlag('dms')` gates entirely (flags are personal-testing only — house rule), SW bump again, full test gate, push. Optionally register an `experiments` row at rollout 100 only if the user wants the admin kill switch.
- [ ] **Step 7: Post-ship** — update Help/What's New already done in Step 1; confirm `node scripts/ds-count.mjs` unchanged; update the spec's status line to SHIPPED with date.

---

## Post-review follow-ups (final whole-branch review, 2026-11-05 — none block the push or the enable)

Fixed in the final fix wave (5d1a7d78): non-blocking profile inbox load, iOS badge sync (BADGE_UPDATE includes DM unreads), dm_send check order matches dm_start, load-specific error toast.

Follow-up backlog (ship later, small):
- Thread poll re-render force-scrolls a reader who scrolled up; only scroll when near bottom.
- `loadDmInbox`/`dmClearState` update `dmState.unread` without calling `updateBellBadge` — icon badge can lag until the next `loadDmUnread`.
- `dmEnsureInbox` retries + re-toasts on every profile view after a failed inbox load; Message-button state degrades to default.
- Post-send `loadDmInbox` failure can toast an error after a successful send.
- Shared-post card and picker rows: keyboard access (role=button without keydown).
- E2E: positive-path shared-card case; request-gate composer states ("Replying accepts" / "Waiting for X").
- `sql/schema.sql` reference dump not yet refreshed with the DM tables/types.
- Decline has no confirm/undo (product call).
- `_profileLoadingId` never reset (harmless; one-line clear in goBackFromProfile tightens it).
- Deferred cosmetics: textContent initials show HTML entities for &/<'/" initials; declined request visible to requester (accepted, Reddit-like).

Device-only UAT item: composer position above the iOS tab bar.
