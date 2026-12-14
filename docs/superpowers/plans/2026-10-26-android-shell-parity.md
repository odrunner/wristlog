# Android Shell Parity (Android Port, Plan 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The four shell features Plan 2 punted — share target, app shortcuts, Play in-app review, offline/error recovery — plus the app-links file, so the Android app reaches iOS shell parity (push excepted; it is Plan 4, blocked on the Firebase project).

**Architecture:** Mirror the iOS shell mechanics 1:1 against the live web app with zero web edits: the page already exposes `handleSharedImage(dataUrl)`, `nav(btn)`, `openNewPost()`, and posts `appAction {action:'requestReview'}` to any shim that registers the handler. All pending hand-offs (share image, quick action) use the iOS `drainPending()` pattern — persist until the page's IIFE returns `true`, drain on page-finished and on resume. Pure decision logic lives in small JVM-testable files; Activities stay thin.

**Tech Stack:** Kotlin, Android WebView shell (`android/app`), `com.google.android.play:review:2.0.2`. No Firebase in this plan.

**Spec:** `docs/superpowers/specs/2026-10-22-android-port-design.md` §4 (Shell, sign-in, links, share). iOS reference mechanics: `ios/Wrotate/WRotateShare/ShareViewController.swift`, `ios/Wrotate/Wrotate/{ContentView,QuickActionManager,NetworkMonitor,WebView}.swift`.

## Global Constraints

- Zero web edits: `index.html`/`sw.js` untouched (exception: Task 5 adds `.well-known/assetlinks.json` to `SITE_FILES` — a new published file, no page change).
- No emoji anywhere; monochrome vector glyphs only for shortcut icons.
- Android never sets `_iosAppVersion` and never writes `platform='ios'` rows (spec anti-goal).
- Every JS evaluated into the WebView is origin-gated on `isWrotateHost(currentHost)`.
- Strings interpolated into JS literals pass a charset guard (the AuthHandler pattern); the share image is base64 (`[A-Za-z0-9+/=]`), enforced by construction via `Base64.NO_WRAP`.
- All unit tests are plain JVM (`kotlin.test`), run by `:app:testReleaseUnitTest`; run the FULL android suite + `npm test` (site-build test covers Task 5) before each commit.
- Commit per task; messages end with the repo's Co-Authored-By trailer.
- Final task bumps `versionCode` 4 → 5, `versionName` 1.0.2 → 1.1, builds `:app:bundleRelease`.

## Review Focus

1. **HEIC/PNG share** (Pixel camera can shoot HEIF; the iOS extension has a known latent bug here): the shared bytes must be decoded and re-encoded JPEG before the `data:image/jpeg;base64,` hand-off, or the chooser shows a broken preview. → Task 1 re-encodes via `BitmapFactory`; its pure test pins that the JS prefix is always `image/jpeg`.
2. **Share lost on cold start / signed-out** — the page returns `false` (function missing) or holds the image for `bootApp`: the pending file+pref must be deleted ONLY on the exact string `"true"`. → Task 1 `PendingShare` test: `"false"`, `null`, `"null"` all keep the pending share.
3. **Shortcut fired before page load / Measure button hidden** — `nav(null)` throws in the page. → Task 2 JS strings guard with `typeof`/null-check exactly like iOS `dispatchPendingQuickAction`, and dispatch uses the drain-on-page-finished pattern; test pins the guard text.
4. **`appAction` actions other than `requestReview`** (`requestPushPermission`, `openAppSettings`, future ones) must be safely ignored on Android — no crash, no throw into the WebView thread. → Task 3 routing test: unknown action is a no-op.
5. **Subresource error must not show the offline overlay** (modern `onReceivedError` fires per-resource): only a main-frame error or offline-at-load shows it. → Task 4 pure-decision test: `isForMainFrame=false` → no overlay.

---

### Task 1: Share target (receive a photo from any app)

**Files:**
- Create: `android/app/src/main/kotlin/com/wrotate/app/ShareHandoff.kt` (pure), `android/app/src/main/kotlin/com/wrotate/app/ShareActivity.kt` (thin IO)
- Modify: `android/app/src/main/AndroidManifest.xml` (ShareActivity + ACTION_SEND image/* filter), `android/app/src/main/kotlin/com/wrotate/app/ShellActivity.kt` (drainPending)
- Test: `android/app/src/test/kotlin/com/wrotate/app/ShareHandoffTest.kt`

**Interfaces:**
- Produces: `ShareHandoff.injectionJs(b64: String): String` — the iOS IIFE verbatim: `(function(){ if (typeof handleSharedImage !== 'function') return false; handleSharedImage('data:image/jpeg;base64,<b64>'); return true; })();`
- Produces: `class PendingShare(load: () -> String?, clear: () -> Unit)` with `fun drain(evaluate: (js: String, onResult: (String?) -> Unit) -> Unit)` — clears only when the evaluator reports exactly `"true"`.
- Produces (used by Task 2): the ShellActivity `drainPending()` hook called from `onPageFinished` and `onResume`.

- [ ] **Step 1: Write failing tests** in `ShareHandoffTest.kt`:
  - `injectionJsWrapsBase64AsJpegDataUrl` — contains `typeof handleSharedImage !== 'function'`, `data:image/jpeg;base64,AAAA`, `return true`.
  - `drainClearsOnlyOnTrue` — evaluator returns `"true"` → `clear` called once; returns `"false"` / `null` / `"null"` → `clear` never called, pending survives for the next drain.
  - `drainWithNothingPendingEvaluatesNothing`.
- [ ] **Step 2: Run** `JAVA_HOME=/opt/homebrew/opt/openjdk@17 ./gradlew :app:testReleaseUnitTest` — expect compile failure (missing `ShareHandoff`).
- [ ] **Step 3: Implement** `ShareHandoff.kt` (object + `PendingShare` class as specced).
- [ ] **Step 4: Implement the IO shells.** `ShareActivity`: `ACTION_SEND` + `type image/*`; read `EXTRA_STREAM` uri bytes via `contentResolver`, decode `BitmapFactory.decodeByteArray`, re-encode JPEG q85, write `cacheDir/shared-image.jpg`, store the path in `SharedPreferences("share")` key `sharedImagePath` (delete any older file first — single slot, iOS parity), then `startActivity(ShellActivity, FLAG_ACTIVITY_NEW_TASK or FLAG_ACTIVITY_SINGLE_TOP)` and `finish()`. Undecodable/empty input → silent finish (iOS parity). `ShellActivity`: build `PendingShare` over those prefs (base64 the file with `Base64.NO_WRAP` at drain time); `drainPending()` runs on `onPageFinished` (after the pendingInjectJs flush) and `onResume` when `pageLoaded`, gated on `isWrotateHost(currentHost)`; evaluator = `webView.evaluateJavascript(js) { result -> ... }`. Manifest: `android:exported="true"`, no launcher category, `android:theme` translucent-noDisplay.
- [ ] **Step 5: Run the full android suite** — green.
- [ ] **Step 6: Commit** `feat(android): share target — share a photo into WRotate`.

### Task 2: App shortcuts (long-press icon: Log Wear / Measure / New Post)

**Files:**
- Create: `android/app/src/main/kotlin/com/wrotate/app/QuickActions.kt` (pure), `android/app/src/main/res/xml/shortcuts.xml`, three vector drawables `res/drawable/ic_shortcut_{wear,measure,post}.xml`
- Modify: `AndroidManifest.xml` (shortcuts meta-data on ShellActivity), `ShellActivity.kt` (parse + hold-until-loaded dispatch via Task 1's `drainPending`)
- Test: `android/app/src/test/kotlin/com/wrotate/app/QuickActionsTest.kt`

**Interfaces:**
- Produces: `QuickActions.parse(dataUri: String?): String?` — `"wrotate://quick/logwear"` → `"logwear"`; only `logwear|measure|post` are valid, anything else null.
- Produces: `QuickActions.dispatchJs(action: String): String?` — the iOS dispatch JS verbatim: `logwear`/`measure` → `(function(){ var b=document.querySelector('nav button[data-page="track|measure"]'); if(b && typeof nav==='function') nav(b); })();`, `post` → `if(typeof openNewPost==='function') openNewPost();`

- [ ] **Step 1: Write failing tests**: `parseAcceptsTheThreeActions`, `parseRejectsUnknownAndNull`, `dispatchJsTargetsTrackMeasurePost` (asserts the `data-page` selector per action and the `typeof` guards; Review Focus 3).
- [ ] **Step 2: Run suite** — compile failure expected.
- [ ] **Step 3: Implement** `QuickActions.kt`.
- [ ] **Step 4: Wire the IO.** `shortcuts.xml`: three static shortcuts, `android:data="wrotate://quick/<action>"`, targeting ShellActivity; shortcut labels "Log Wear" / "Measure" / "New Post"; plain monochrome vector glyphs. ShellActivity: in `onCreate`/`onNewIntent`, `QuickActions.parse(intent?.data?.toString())` → store `pendingQuickAction`; `drainPending()` evaluates `dispatchJs` (fire-and-forget) before the share drain and clears it. Manifest intent-filter on ShellActivity: `VIEW` + `BROWSABLE` + `scheme wrotate, host quick` (keep the existing `auth-callback` filter separate).
- [ ] **Step 5: Run the full android suite** — green.
- [ ] **Step 6: Commit** `feat(android): app shortcuts — log wear, measure, new post`.

### Task 3: Play in-app review

**Files:**
- Modify: `android/app/src/main/kotlin/com/wrotate/app/BridgeScript.kt` (add `appAction` handler name), `ShellActivity.kt` (route it), `android/app/build.gradle.kts` (add `com.google.android.play:review:2.0.2`)
- Test: extend `android/app/src/test/kotlin/com/wrotate/app/BridgeScriptTest.kt`

**Interfaces:**
- Consumes: the page's `maybeShowReviewPrompt` posts `appAction {action:'requestReview'}` whenever the handler exists (index.html L18573 — its ONLY native gate).
- Produces: shim handler `appAction` forwarding to `AndroidBridge.post("appAction", json)`.

- [ ] **Step 1: Write failing tests**: `shimRegistersAppActionHandler` (BridgeScriptTest: built script contains `appAction`); `appActionUnknownActionIsIgnored` (routing helper returns no-op for `requestPushPermission`/`openAppSettings`/garbage — Review Focus 4; extract `parseAppAction(json): String?` into `BridgeMessages.kt` if no pure seam exists).
- [ ] **Step 2: Run suite** — fail.
- [ ] **Step 3: Implement**: shim line (same forwarding shape as `haptic`), `AndroidBridge.post` case `"appAction"` → if parsed action == `requestReview`, on the main thread: `ReviewManagerFactory.create(this).requestReviewFlow()` → on success `launchReviewFlow(this, info)`; all failures swallowed (fire-and-forget, iOS parity). Everything else: no-op.
- [ ] **Step 4: Run the full android suite** — green.
- [ ] **Step 5: Commit** `feat(android): Play in-app review via the appAction bridge`.

### Task 4: Offline / load-error recovery

**Files:**
- Create: `android/app/src/main/kotlin/com/wrotate/app/LoadErrorPolicy.kt` (pure)
- Modify: `ShellActivity.kt` (native error view + retry)
- Test: `android/app/src/test/kotlin/com/wrotate/app/LoadErrorPolicyTest.kt`

**Interfaces:**
- Produces: `LoadErrorPolicy.showOverlay(isForMainFrame: Boolean, errorCode: Int): Boolean` — true only for main-frame errors, and never for `ERROR_UNKNOWN` raised after a successful commit (use `WebViewClient.ERROR_*` constants as plain Ints so the file stays JVM-pure).

- [ ] **Step 1: Write failing tests**: `mainFrameErrorShowsOverlay`, `subresourceErrorDoesNot` (Review Focus 5).
- [ ] **Step 2: Run suite** — fail.
- [ ] **Step 3: Implement** the policy + the UI: in `onReceivedError(view, request, error)`, when `LoadErrorPolicy.showOverlay(request.isForMainFrame, error.errorCode)` show a native overlay over the WebView — centered text "No Connection" / "Check your internet connection and try again." + a "Try Again" button (`webView.reload()`, hide overlay); `onPageFinished` hides it. iOS parity: overlay only on error, not on mere disconnect while idle (the page's own `#offline-banner` covers that).
- [ ] **Step 4: Run the full android suite** — green.
- [ ] **Step 5: Commit** `feat(android): native offline/error overlay with retry`.

### Task 5: App links (assetlinks.json) — needs the Play App Signing SHA-256 from the user

**Files:**
- Create: `.well-known/assetlinks.json` (repo root, published)
- Modify: `scripts/build-site.mjs` `SITE_FILES` (+ dev server list if separate), `AndroidManifest.xml` (autoVerify https intent filter)
- Test: `tests/site-build.test.js` already fails on unpublished references; add an explicit entry if the test enumerates `.well-known`.

**Interfaces:**
- Consumes: the Play App Signing key certificate SHA-256 (user supplies from Play Console → Setup → App signing). The UPLOAD key fingerprint is wrong (spec §6).

- [ ] **Step 1: BLOCKED-ON-USER** — obtain the SHA-256. Do not ship a placeholder: an assetlinks.json with a wrong fingerprint caches as a failed verification on devices.
- [ ] **Step 2:** Write `assetlinks.json` (`relation delegate_permission/common.handle_all_urls`, `package_name com.wrotate.app`, the fingerprint), add to `SITE_FILES`, manifest filter: `autoVerify="true"`, `https` scheme, hosts `wrotate.com` + `www.wrotate.com` on ShellActivity.
- [ ] **Step 3:** `npm test` (site-build) + full android suite green; deploy, then verify `curl -s https://wrotate.com/.well-known/assetlinks.json` serves it.
- [ ] **Step 4: Commit** `feat(android): app links — assetlinks.json + autoVerify intent filter`.

### Task 6: Version bump + release bundle

- [ ] **Step 1:** `versionCode = 5`, `versionName = "1.1"` in `android/app/build.gradle.kts`.
- [ ] **Step 2:** Full android suite + `npm test` green; `./gradlew :app:bundleRelease`.
- [ ] **Step 3: Commit** `release(android): 1.1 — share target, shortcuts, in-app review, offline recovery`; push after repo gates (`test:coverage`, `test:functions`).
- [ ] **Step 4:** On-device checklist for the user (Play test track): share a photo from Google Photos → chooser appears with preview → post flow works; long-press icon → three shortcuts, each lands right (cold + warm); airplane-mode cold open → overlay → Try Again recovers; review prompt fires after the 5th post/wear (Play-installed build only).
