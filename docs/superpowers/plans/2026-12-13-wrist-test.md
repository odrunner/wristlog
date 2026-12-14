# Wrist Test Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A member takes a start photo and a finish photo of a watch at least 12 hours apart, enters the time the watch shows in each, and gets a rate in s/day saved into the accuracy history.

**Architecture:** Pure arithmetic and the photo-time reader live in `index.html` with verbatim mirrors in `wrotate_test.js` (unit-tested). A capture screen tries a live camera first and falls back to the phone's camera, reading the shot time from the photo. Tests are rows in a new `wrist_tests` table with photos in a private bucket; finishing writes a `timegrapher_results` row with `source = 'wrist'`. A pg_cron job creates one reminder notification per test at 24 hours.

**Tech Stack:** Vanilla JS in `index.html`, tokens from `design-system.css`, Supabase (Postgres, RLS, storage, pg_cron, `send-push` edge function), vitest, Playwright, Kotlin for the Android shell.

**Spec:** `docs/superpowers/specs/2026-12-13-wrist-test-design.md` (approved 2026-12-13). Read it first; this plan argues from it.

## Global Constraints

- Project rules in `CLAUDE.md` apply to every task: no hand-typed visual values (ratchet tests), buttons are `.btn` + variant + size, inputs 16px, no emoji, `tx()` for every user-visible string, bump `sw.js` `wristlog-vNN` on every page change, run `node scripts/ds-stamp.mjs` after any `design-system.css` edit.
- Before every push: `npm test`, `npm run test:coverage`, `npm run test:functions`, each checked by its own exit code. Every new export in `wrotate_test.js` needs tests on all its branches (94% branch gate).
- Everything a member can see is behind `experiment('wrist_test')`. Unknown key = false, so code can ship before the experiment row exists.
- Values from the spec, verbatim: minimum gap 12 hours; expiry 14 days; one running test per watch; ask "stopped or set?" beyond ±60 s/day; ± = 1.4 s divided by days elapsed; reminder at 24 hours, push and bell, no email; drift taken to the nearest multiple of 15 minutes.
- A wrist reading counts everywhere a reading counts except the day-3 / day-7 / day-14 re-measure nudges (owner, 2026-12-13).
- Database writes and edge-function deploys need the owner's go-ahead at the moment they are run (`--yes` is only for an approved change). The steps that need it say so.
- Test accounts only (testuser, testuser2); never post publicly.
- Member-facing name: **Wear test** (owner, 2026-12-13). Wherever this plan quotes UI text with "wrist test" / "Wrist test", write "wear test" / "Wear test". Identifiers (`wrist_tests`, `wristRate`, route `wrist`, experiment `wrist_test`) keep their names.

## Review Focus

1. Phone clock wrong and the server time check failed (offline, timeout): the shot must be refused with "a connection is needed", never stamped with the raw phone clock. Pinned in Task 3.
2. Time zone or daylight-saving change between the photos, and a 24-hour entry against a 12-hour dial: the rate must be unchanged. Pinned in Task 1.
3. A library photo or an old photo offered through the Android chooser, or a photo with no time in it (iPhone): rejected with "Take a new photo with the camera", test not started. Pinned in Tasks 1 and 3.
4. Camera permission refused on iPhone: the member sees how to allow camera access, not a blank screen. Pinned in Task 3.
5. Save tapped twice, or the result screen left open on two devices: exactly one reading and one finished test. Pinned in Tasks 2 and 4.

---

### Task 1: Arithmetic and photo-time reader

**Files:**
- Modify: `index.html` (new block directly above the `// ── Clock page ──` comment; the throwaway `ptReadExif` / `ptExifEpoch` there become the two photo functions below, renamed)
- Modify: `wrotate_test.js` (verbatim copies, exported)
- Modify: `tests/mirror-drift.test.js` (add the new names to `VERBATIM`)
- Create: `tests/wrist-test-maths.test.js`

**Interfaces — Produces:**
- `WRIST_MIN_GAP_MS = 43200000`, `WRIST_EXPIRE_MS = 1209600000`, `WRIST_ASK_RATE = 60`, `WRIST_READ_S = 1.4`
- `wristWatchErrorMs(h, m, s, trueMs, tzOffsetMin) -> number`: entered time minus true local time on a 12-hour dial, in ms, in (−21600000, 21600000]. `tzOffsetMin` is `Date.getTimezoneOffset()` at the shot. `h` may be 0–23.
- `wristDriftMs(startErrMs, endErrMs) -> number`: `d = end − start`, minus the nearest multiple of 900000; result in (−450000, 450000].
- `wristRate(startErrMs, endErrMs, startTrueMs, endTrueMs) -> { rate, driftS, days, pm }`: `rate = driftS / days` (s/day), `pm = WRIST_READ_S / days`; `null` when `endTrueMs <= startTrueMs`.
- `wristTestPhase(startTrueMs, nowMs) -> 'too_early' | 'ready' | 'expired'`
- `wristCompareLine(rate, pm, micRate) -> 'differ' | 'match' | null`: `null` when `micRate` is not a finite number; `'match'` when `Math.abs(rate - micRate) <= pm`; else `'differ'`. The screen maps `'differ'` to "It is normal for these to differ. A watch runs differently through a day of wear than lying on a desk." and `'match'` to "This matches your microphone reading."; tests: `(5.5, 1.4, 2.4)` differ, `(5.5, 1.4, 4.1)` match, `(5.5, 1.4, null)` and `(5.5, 1.4, undefined)` null.
- `photoExifTimes(buf: ArrayBuffer) -> { make, model, dateTime, original, digitized, offset, offsetOriginal, subSec, subSecOriginal, subSecDigitized } | null`
- `photoShotEpoch(exif) -> number | null` (device-clock ms; "taken" fields first, else "saved"; no zone = phone local)
- `photoShotAcceptable(shotMs, tappedMs, nowMs) -> boolean`: true only when `shotMs !== null`, `shotMs >= tappedMs − 2000` and `shotMs <= nowMs + 2000` (all in device-clock ms).

- [ ] **Step 1: Write the failing tests** in `tests/wrist-test-maths.test.js`

```js
const T = Date.UTC(2026, 11, 13, 19, 14, 0, 0);          // 11:14:00.000 at UTC-8
test('error on a 12-hour dial', () => {
  expect(wristWatchErrorMs(11, 14, 5, T, 480)).toBe(5000);
  expect(wristWatchErrorMs(23, 14, 5, T, 480)).toBe(5000);      // 24-hour entry
  expect(wristWatchErrorMs(11, 13, 55, T, 480)).toBe(-5000);    // the owner's case
  expect(wristWatchErrorMs(12, 0, 2, Date.UTC(2026, 11, 13, 19, 59, 58), 480)).toBe(4000); // across the hour
  expect(wristWatchErrorMs(5, 14, 0, T, 480)).toBe(21600000);   // exactly +6 h stays positive
});
test('drift ignores zone and daylight-saving jumps', () => {
  expect(wristDriftMs(5000, 10500)).toBe(5500);
  expect(wristDriftMs(5000, 10500 + 3600000)).toBe(5500);   // one hour
  expect(wristDriftMs(5000, 10500 - 1800000)).toBe(5500);   // half-hour zone
  expect(wristDriftMs(0, 450000)).toBe(450000);
});
test('rate, days and ±', () => {
  const r = wristRate(5000, 10500, T, T + 86400000);
  expect(r).toEqual({ rate: 5.5, driftS: 5.5, days: 1, pm: 1.4 });
  expect(wristRate(0, 0, T, T + 43200000).pm).toBeCloseTo(2.8);
  expect(wristRate(0, 0, T, T)).toBeNull();
});
test('phase', () => {
  expect(wristTestPhase(T, T + 43199999)).toBe('too_early');
  expect(wristTestPhase(T, T + 43200000)).toBe('ready');
  expect(wristTestPhase(T, T + 1209600000)).toBe('expired');
});
```

Photo tests build JPEG bytes in the test (helper that writes an APP1 Exif block, little- and big-endian): a file with "taken" + fraction `437` + zone `-08:00` gives `Date.UTC(2026,11,13,21,26,5,437)`; a file with only "saved" + fraction + zone (the Pixel case) uses those; no zone reads as local time; a JPEG with an Exif block but no time gives `photoShotEpoch(...) === null`; a PNG, an empty buffer and a truncated block give `photoExifTimes(...) === null` without throwing. `photoShotAcceptable`: null shot false; shot 3 s before the tap false; shot 1 s before the tap true; shot 3 s in the future false.

- [ ] **Step 2: Run** `npx vitest run tests/wrist-test-maths.test.js` — expected: FAIL, functions not exported.
- [ ] **Step 3: Implement** the functions in `index.html`, copy them verbatim into `wrotate_test.js` with `export`, add the names to `VERBATIM`. Leave the Dev panel working by pointing it at the renamed functions.
- [ ] **Step 4: Run** `npm test && npm run test:coverage` — expected: both exit 0.
- [ ] **Step 5: Commit** `Wrist test: arithmetic and photo-time reader with tests`.

### Task 2: Table, bucket, reminder job, nudge filter

**Files:**
- Create: `sql/2026-12-13-wrist-tests.sql`
- Reference while writing: `sql/2026-09-25-receipts-private-bucket.sql` (private bucket, own-folder rules), `sql/2026-12-13-announcements-and-scheduled-broadcasts.sql` (inserting `notifications` rows from a cron function, the type check constraint), `sql/2026-06-24-wear-reminders.sql` (the reminders opt-out), `sql/2026-09-11-remeasure-d7.sql` and `sql/2026-11-26-remeasure-steps.sql` (the two eligibility functions).

**Interfaces — Produces:**
- Table `public.wrist_tests`: `id uuid pk default gen_random_uuid()`, `user_id uuid not null references auth.users on delete cascade`, `watch_id text not null`, `state text not null default 'running' check (state in ('running','finished','discarded'))`, `start_true_at timestamptz not null`, `start_error_ms integer not null`, `start_tz_min integer not null`, `start_route text not null check (start_route in ('live','photo'))`, `start_photo text not null`, the same five `end_*` columns nullable, `result_id uuid references timegrapher_results(id) on delete set null`, `reminded_at timestamptz`, `created_at timestamptz not null default now()`.
- Unique index on `(user_id, watch_id) where state = 'running'`.
- RLS: one policy per command for `authenticated`, own rows only (`user_id = (select auth.uid())`). `GRANT SELECT, INSERT, UPDATE, DELETE ... TO authenticated`. Nothing for `anon`.
- Private bucket `wrist-photos`; object path `<user id>/<test id>-start.jpg` and `-end.jpg`; own-folder read / insert / delete rules as `receipts` has.
- `notifications` type check gains `'wrist_test'`.
- `public.wrist_test_reminders() returns integer` (SECURITY DEFINER, no client grant): for each running test with `start_true_at <= now() - interval '24 hours'`, `reminded_at is null`, younger than 14 days, whose owner has not turned off reminders, insert one `notifications` row (`type 'wrist_test'`, `ref_id` = the watch id) and set `reminded_at`. Returns the count.
- pg_cron job `wrist-test-reminders`, `7 * * * *`, `SELECT public.wrist_test_reminders();`
- `remeasure_d7_eligible()` and `remeasure_step_eligible()`: "first kept reading" ignores rows with `source = 'wrist'` (`CREATE OR REPLACE`, so grants stay).

- [ ] **Step 1:** Read the current definition of both eligibility functions from the database (`pg_get_functiondef`), not from the repo files, and write the replacement from that.
- [ ] **Step 2:** Write the SQL file. End it with `NOTIFY pgrst, 'reload schema';`.
- [ ] **Step 3:** Show the owner the file and ask for the go-ahead to apply it to production.
- [ ] **Step 4:** Apply, then verify with read-only queries: table and index exist; as testuser (`set_config('request.jwt.claims', ...)`) an insert of an own row succeeds and a second running row for the same watch fails on the unique index (Review Focus 5); a select as testuser2 returns no rows of testuser; `SELECT public.wrist_test_reminders()` returns 0 on an empty table; `remeasure_d7_targets(true)` still returns its candidates.
- [ ] **Step 5:** Add `e2e/wrist-test.int.spec.js`: testuser inserts, reads, cannot read testuser2's row, cannot read testuser2's photo path. Run `npm run test:e2e:int -- wrist-test`.
- [ ] **Step 6: Commit** `Wrist test: table, private photo bucket, 24-hour reminder job; re-measure nudges ignore wrist readings`.

### Task 3: Capture screen

**Files:**
- Modify: `index.html` (markup for one overlay `#wrist-cam`, the capture code beside Task 1's block, `clockSync()`)
- Modify: `design-system.css` only if a library role is missing (then `node scripts/ds-stamp.mjs`)
- Create: `e2e/wrist-capture.spec.js` (mocked suite; Chromium flags `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`)

**Interfaces:**
- Consumes: `photoExifTimes`, `photoShotEpoch`, `photoShotAcceptable`, `pickClockOffset`.
- Produces:
  - `clockSync() -> Promise<boolean>`: unchanged behaviour, now resolves `true` when a usable sample set the correction, `false` otherwise.
  - `wristCapture() -> Promise<{ blob: Blob, shotMs: number, tzMin: number, route: 'live' | 'photo' } | null>`: opens `#wrist-cam`, resolves with a JPEG blob (long side at most 1600 px) and the corrected true time of the shot, or `null` when the member closes it. It never resolves a shot without a successful `clockSync()` in this call.

Behaviour the tests pin:
- Live route: `getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })`. `shotMs` is `Date.now() + _clockOffsetMs` read in the shutter's `pointerdown` handler, before anything else. All tracks are stopped when the overlay closes, for any reason.
- Fallback when `mediaDevices` is missing or `getUserMedia` rejects: a hidden `<input type="file" accept="image/*" capture="environment">`. `tappedMs` is taken when the member taps the button that opens it. The photo is accepted only if `photoShotAcceptable(...)`; `shotMs` is the photo's epoch plus `_clockOffsetMs`.
- Rejected photo: the overlay stays open and shows "Take a new photo with the camera." On the iOS shell (`nativePlatform() === 'ios'`) or after a `NotAllowedError`, it adds "Allow camera access for WRotate in Settings."
- Failed time check: the overlay shows "A connection is needed to check the time." with a retry, and no shot can be taken.

- [ ] **Step 1: Write the failing e2e tests:** (a) fake camera, tap shutter: resolves `route: 'live'`, `shotMs` within 500 ms of the page's corrected clock, blob is `image/jpeg`; (b) `getUserMedia` stubbed to reject with `NotAllowedError` and a file with a fresh time supplied: resolves `route: 'photo'`; (c) same with a file whose time is ten minutes old: stays open, shows the rejection text, promise unresolved (Review Focus 3); (d) same with a file with no time, on a stubbed iOS shell: shows the Settings line (Review Focus 4); (e) `server-time` route answering 500: shutter disabled, connection text shown (Review Focus 1); (f) closing the overlay stops the stream's tracks.
- [ ] **Step 2: Run** `npx playwright test e2e/wrist-capture.spec.js` — expected: FAIL.
- [ ] **Step 3: Implement.** The Dev panel's three buttons stay until Task 6.
- [ ] **Step 4: Run** the e2e file, then `npm test` (ratchets) — expected: pass.
- [ ] **Step 5: Commit** `Wrist test: capture screen (live camera first, phone camera with photo time as fallback)`.

### Task 4: Start, running, finish, result

**Files:**
- Modify: `index.html`: Measure page (`#page-measure`, near `#msr-select-row`), `openPushRoute()`, the account-deletion list next to `del('timegrapher_results', ...)`, the notification list renderer and tap handler, `CAMPAIGN`/`PROMO_ACTIONS` untouched
- Create: `e2e/wrist-flow.spec.js` (mocked)

**Interfaces:**
- Consumes: `wristCapture()`, `wristWatchErrorMs`, `wristRate`, `wristTestPhase`, the constants, table `wrist_tests`, bucket `wrist-photos`, `checkAndAwardBadges('measurement')`, the existing `timegrapher_results` insert shape used by the manual save in `openMeasureModal`'s save path.
- Produces: `loadWristTest(watchId)`, `startWristTest(watchId)`, `finishWristTest(testId)`, `cancelWristTest(testId)`, `openWristTest(watchId)` (used by the push route and the bell row), push route `'wrist'` with the watch id.

Decisions:
- Entry: a secondary button "Wear test" with the line "Two photos, a day apart." beneath it, under the watch card on the Measure page (Measure only, owner's decision), shown for the selected watch when `experiment('wrist_test')`. With a running test for that watch the same place shows the running panel instead: start day and time, "A reading is possible after <time>" or "Ready to finish", "Finish" (hidden while `too_early`), "Cancel test".
- The time question: three numeric inputs (hour, minute, second), prefilled from `shotMs` in the phone's own 12/24-hour style, with the frozen photo above them, "Retake" and "Save".
- Start saves: upload the photo, then insert the row. If the insert fails, remove the photo.
- Finish: capture, question, then compute. `Math.abs(rate) > WRIST_ASK_RATE` shows "Did the watch stop or get set since the first photo?" with "Yes, discard" (row `state = 'discarded'`, both photos removed) and "No, show the result".
- Result screen as drawn in the spec: rate to one decimal with sign, "±<pm> s/day over <Xd Yh>", "The watch gained|lost <driftS> s in that time.", the latest non-wrist reading for the watch when there is one ("Microphone, on the desk  +2.4 s/d") with one line under it from `wristCompareLine(rate, pm, micRate)`, both photos (signed URLs) each with its day and time and "watch <entered time>", "Discard" and "Save".
- Save: insert `timegrapher_results` `{ watch_id, rate, rate_std: pm, duration_seconds, bph: <the watch's beat rate as the manual save resolves it>, source: 'wrist', notes: null }`, then update the test `state = 'finished', result_id`. The update is `.eq('state','running')`; when it matches no row, delete the reading just inserted (Review Focus 5). Then `checkAndAwardBadges('measurement')` and `posthog.capture('accuracy_reading_saved', { source: 'wrist' })`.
- After Save: "Start the next test from this photo" inserts a new running row whose start fields are the finished test's end fields and whose `start_photo` is a copy of the finish photo under the new test's id (storage `copy`), so each test owns its files.
- Expiry: `loadWristTest` deletes an own running test whose `wristTestPhase` is `expired`, with its photos, and shows nothing.
- A test whose watch no longer exists is deleted the same way.
- `openPushRoute('wrist', id)`: open Measure, select the watch as the `'measure'` route does, then `openWristTest(id)`.
- Bell row for type `wrist_test`: text "Your wrist test is ready to finish.", tap = `openWristTest(ref_id)`.
- Account deletion: remove the member's objects in `wrist-photos` and `del('wrist_tests', { eq: ['user_id', uid] })` before `timegrapher_results`.

- [ ] **Step 1: Write the failing e2e tests** with mocked Supabase routes and the fake camera: start creates one row and one upload and shows the running panel; a running test 6 hours old hides Finish and names the time; one 24 hours old finishes to a result reading "+5.5" and "±1.4 s/day over 1d 0h" for entered times 5 s and 10.5 s fast; a result of +300 s/day shows the stopped-or-set question and "Yes, discard" writes no reading; Save tapped twice posts one reading (Review Focus 5); a running test 15 days old is removed on load; with the experiment off nothing renders.
- [ ] **Step 2: Run** `npx playwright test e2e/wrist-flow.spec.js` — expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run test:e2e` — expected: pass (the three pre-existing failures noted in the project memory aside; check any failure against the prior commit before blaming this work).
- [ ] **Step 5:** UAT on the local server as testuser with the experiment forced in Admin → Dev: start a test, set `start_true_at` back 13 hours with a query the owner approves, finish it, save, see it in history, delete it.
- [ ] **Step 6: Commit** `Wrist test: start, running panel, finish and result behind experiment wrist_test`.

### Task 5: History, reminder push, admin line

**Files:**
- Modify: `index.html`: `renderMsrHistoryView()` and the row builder it uses, the delete path at the `timegrapher_results` delete in the history code, the admin Usage tab
- Modify: `supabase/functions/send-push/lib.ts`, `strings.ts`, `lib.test.ts`
- Check: `supabase/functions/send-email/` ignores the new type as it ignores `announcement`

**Interfaces — Consumes:** `timegrapher_results.source = 'wrist'`, `wrist_tests.result_id`, notification type `wrist_test`.

- [ ] **Step 1: Write failing tests.** `send-push/lib.test.ts`: `buildMessage('wrist_test', ...)` returns "Your wrist test is ready to finish." in English (byte-exact) and a non-empty different string in each of es, it, fr, tr, de, pt; `buildRoute('wrist_test', '<watch id>', ...)` returns route `wrist` with that id. A unit test for the history row label: a `source: 'wrist'` row renders "On the wrist", its duration and ±, and no beat error or amplitude.
- [ ] **Step 2: Run** `npm run test:functions` and `npm test` — expected: FAIL.
- [ ] **Step 3: Implement.** History: label and ± for wrist rows; deleting a wrist reading also deletes its `wrist_tests` row and both photos. Admin → Usage: one line "Wrist readings saved" (count of `source = 'wrist'`, internal accounts excluded the way the neighbouring counts are). The push text carries no watch name (the sender has only the id); the bell row and the screen it opens name the watch.
- [ ] **Step 4: Run** both test commands — expected: pass.
- [ ] **Step 5:** Ask the owner for the go-ahead, then `npx supabase functions deploy send-push --no-verify-jwt` and `npm run test:smoke`.
- [ ] **Step 6:** End-to-end reminder check on testuser: with a running test older than 24 hours, `SELECT public.wrist_test_reminders();` returns 1, a bell row appears, the push arrives on the owner's test device and a tap opens the finish step.
- [ ] **Step 7: Commit** `Wrist readings in accuracy history; reminder push and bell row; admin count`.

### Task 6: Languages, help, experiment, clean-up, ship

**Files:**
- Modify: `i18n/*.json` and generated files (`node scripts/i18n.mjs extract`, `status --missing`, add the strings in six languages, `build`)
- Modify: `index.html`: Help page section and What's New entry; remove the Admin → Dev "Photo time test" panel and its `pt*` functions
- Modify: `docs/WROTATE-FEATURES.md`, `CLAUDE.md` (a short "Wrist test" section: table, bucket, job, the nudge exception, the Android release dependency), `sw.js`
- Create: the experiment row through Admin → Experiments (key `wrist_test`, target metric `accuracy_reading_saved`, guardrail `d7_retained`, rollout 20%, draft)

- [ ] **Step 1:** Translations, then `npm test` (the i18n and stamp tests) — expected: pass.
- [ ] **Step 2:** Help and What's New text; remove the Dev panel; delete the `photo-time-test` rows from `timegrapher_tick_logs` only with the owner's go-ahead (they also age out in 30 days).
- [ ] **Step 3:** `npm test && npm run test:coverage && npm run test:functions && npm run test:e2e`, each exit code checked.
- [ ] **Step 4:** Commit and push. Confirm the `Deploy site` run is green and the live page carries the new `sw.js` version.
- [ ] **Step 5:** Owner checks on their iPhone and Android phone with their variant forced on (Admin → Dev): one full test on each. Then the owner presses Start on the experiment.

### Task 7: Android live camera (release 1.10) — blocked until 1.9 is live on Play

**Files:**
- Modify: `android/app/src/main/AndroidManifest.xml` (`CAMERA` permission), `android/app/src/main/kotlin/com/wrotate/app/ShellActivity.kt` (`WebChromeClient.onPermissionRequest`, `launchPhotoChooser`), `android/app/build.gradle.kts` (`versionCode = 10`, `versionName = "1.10"`)
- Create: `android/app/src/main/kotlin/com/wrotate/app/CameraGrant.kt`, `android/app/src/test/kotlin/com/wrotate/app/CameraGrantTest.kt`

**Interfaces — Produces:**
- `fun shouldGrantCamera(originHost: String?, resources: Array<String>): Boolean`: true only for the app's own hosts (the same list `HostPolicy` uses) asking for `PermissionRequest.RESOURCE_VIDEO_CAPTURE` and nothing else.
- `fun captureOnly(isCaptureEnabled: Boolean, acceptTypes: String): Boolean`: true when the input asked for camera-only images; then the camera intent is launched directly with no chooser.

- [ ] **Step 1: Write failing unit tests:** own host + video capture grants; another host denies; video + audio together denies; `captureOnly(true, "image/*")` true; `captureOnly(false, "image/*")` false; `captureOnly(true, "video/*")` false.
- [ ] **Step 2: Run** `cd android && JAVA_HOME=/opt/homebrew/opt/openjdk@17 ./gradlew :app:testDebugUnitTest` — expected: FAIL.
- [ ] **Step 3: Implement.** `onPermissionRequest` asks for the Android runtime `CAMERA` permission when it is not yet held, then grants or denies the web request; a denied runtime permission denies the request, and the page falls back to the photo route by itself.
- [ ] **Step 4: Run** the unit tests — expected: pass. Install a debug build on the Pixel and confirm the wrist test opens the live camera and that the camera-only input opens the camera with no chooser.
- [ ] **Step 5:** `./gradlew :app:bundleRelease`, commit `Android 1.10: live camera for the wrist test, camera-only photo requests skip the chooser`. The owner uploads the bundle in Play Console.

## Not in this plan

- iOS: no change. If the owner sees the camera permission question every session during Task 6 Step 5, a grant handler (`requestMediaCapturePermissionFor`) goes into iOS 2.13 as its own small task.
