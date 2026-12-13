# Clock Screen (exact time, moon, leap cycle) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A page, opened from a clock button in the top bar, that shows the server-checked time on a cream analog dial with day/date windows and a moon window, plus moon, UTC and leap-cycle readouts.

**Architecture:** Pure maths (moon phases, leap position, clock-offset pick) lives in `index.html` with a tested mirror in `wrotate_test.js`. A new unauthenticated edge function `server-time` returns the server clock; the page samples it and applies the offset. The dial is one inline SVG styled by classes that read new tokens in `design-system.css`.

**Tech Stack:** Vanilla JS, SVG, Supabase edge function (Deno), vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-13-atomic-clock-design.md`. Mock-up source: `/private/tmp/claude-501/s/443744246218/scratchpad/clock-mock/index.html` (geometry and layout to copy; its moon maths is NOT to be copied).

Stable commit before this work: `7ce48dcc`.

## Global Constraints

- No name on the screen. The header button's `aria-label` and `title` are `Clock`. No page heading.
- No accuracy or "your phone is fast" text anywhere. A failed time check is silent: the page runs on the device clock.
- No experiment or feature flag. Visible to every signed-in member.
- Dial colours are fixed in both themes: face `#f6f0e1`, ink `#2a2416`, seconds hand = gold `#87661a`, window boxes `#fffdf7`, dial line `#d9cfb6`, moon `#f3dfa0`, sky `#22346b` to `#4c79b8`. They are new tokens in `design-system.css` (`--dial-face`, `--dial-ink`, `--dial-box`, `--dial-line`, `--dial-moon`, `--dial-sky-1`, `--dial-sky-2`); the seconds hand reads `--gold-deep-fixed` if that is `#87661a`, else a `--dial-acc` token.
- No hand-typed colour, size, spacing, radius or weight outside `design-system.css`; ratchet budgets never rise. Run `node scripts/ds-stamp.mjs` after every `design-system.css` edit.
- Every label goes through the translation dictionary (`tx()` / static markup); follow `docs/i18n.md` for the six languages. Dates use `I18N_LOCALE`.
- No emoji. Vanilla JS.
- Bump `sw.js` `wristlog-vNN` once per pushed commit that touches HTML/JS/CSS.
- Every new export in `wrotate_test.js` needs tests on all its branches (`npm run test:coverage`).
- Bottom row is three blocks: Moon (disc, phase name with percent lit, "Last full moon <date> · <N> days ago"), UTC (time and date), Leap cycle (L/1/2/3 pointer and "Leap year" or "Leap + N"). No "next full moon", no "last leap".

## Review Focus

- Device clock wrong by hours or days: the corrected time, date, UTC and moon all follow the server offset, not the device.
- Time check fails or is slow (offline, function down): the page still draws at once on the device clock and shows no error.
- Page left open or phone slept: hands and offset are right again on return (re-check on `visibilitychange`), and the animation loop stops when the page is not the active one.
- Full moon close to local midnight: "Last full moon" date and day count use the member's local calendar days, and read "today" on the day itself.
- Member in a non-English language and 24-hour locale: no AM/PM shown, labels translated, date in their locale.

---

### Task 1: Moon, leap and offset maths

**Files:**
- Modify: `wrotate_test.js` (append exports), `index.html` (same functions near `_isFullMoon`, ~line 8083)
- Test: `tests/clock-maths.test.js`

**Interfaces (produces):**
- `moonPhaseTime(k: number): number` — epoch ms (UTC) of the phase with lunation number `k` (integer = new moon, `.5` = full moon), Meeus *Astronomical Algorithms* ch. 49 with the periodic terms for new and full moon, converted from dynamical time with a fixed 69 s.
- `moonLastPhase(ms: number, full: boolean): number` — latest full (or new) moon at or before `ms`.
- `moonInfo(ms: number): { lastNew: number, lastFull: number, fraction: number, lit: number, name: string }` — `fraction` 0..1 = position between the surrounding new moons; `lit` = `(1 - cos(2π·fraction)) / 2`; `name` one of `New moon`, `Waxing crescent`, `First quarter`, `Waxing gibbous`, `Full moon`, `Waning gibbous`, `Last quarter`, `Waning crescent` at the mock-up's cut points (0.03 / 0.22 / 0.28 / 0.47 / 0.53 / 0.72 / 0.78 / 0.97).
- `daysBetweenLocal(fromMs: number, toMs: number, tzOffsetMinFrom: number, tzOffsetMinTo: number): number` — whole local calendar days.
- `leapCyclePos(year: number): 0|1|2|3` — `year % 4`, the position on a four-year watch indicator (0 = L).
- `pickClockOffset(samples: {t0:number,t1:number,server:number,local:number}[]): number|null` — offset in ms (server minus device) from the sample with the smallest `t1 - t0`, as `server + (t1 - t0) / 2 - local`; `null` for no samples; samples with a round trip over 2000 ms or non-finite values are ignored.

- [ ] **Step 1: Write failing tests** in `tests/clock-maths.test.js`:

```js
const MIN = 60000, near = (a, iso, tol = 10 * MIN) => expect(Math.abs(a - Date.parse(iso))).toBeLessThan(tol);
test('full moons match published times', () => {
  near(moonLastPhase(Date.parse('2026-12-13T20:00Z'), true), '2026-11-24T14:53Z');
  near(moonLastPhase(Date.parse('2026-12-25T00:00Z'), true), '2026-12-24T01:28Z');
  near(moonLastPhase(Date.parse('2024-02-01T00:00Z'), true), '2024-01-25T17:54Z');
  near(moonLastPhase(Date.parse('2000-01-22T00:00Z'), true), '2000-01-21T04:40Z');
});
test('new moon and the instant itself', () => {
  near(moonLastPhase(Date.parse('2026-12-13T20:00Z'), false), '2026-12-09T00:52Z');
  const f = moonLastPhase(Date.parse('2026-12-13T20:00Z'), true);
  expect(moonLastPhase(f, true)).toBe(f);          // "at or before"
  expect(moonLastPhase(f - 1, true)).toBeLessThan(f - 29 * 864e5);
});
test('moonInfo on 2026-12-13', () => {
  const m = moonInfo(Date.parse('2026-12-13T20:55Z'));
  expect(m.name).toBe('Waxing crescent');
  expect(m.lit).toBeGreaterThan(0.15); expect(m.lit).toBeLessThan(0.27);
});
test('every phase name is reachable', () => { /* step fraction 0..1 over one lunation, collect names, expect all 8 */ });
test('daysBetweenLocal', () => {
  // full moon 2026-11-24T14:53Z, now 2026-12-13T12:35 PST (offset 480)
  expect(daysBetweenLocal(Date.parse('2026-11-24T14:53Z'), Date.parse('2026-12-13T20:35Z'), 480, 480)).toBe(19);
  expect(daysBetweenLocal(Date.parse('2026-12-24T01:28Z'), Date.parse('2026-12-24T07:59Z'), 480, 480)).toBe(0); // both Dec 23 local
});
test('leapCyclePos', () => {
  expect([2024, 2025, 2026, 2027, 2028].map(leapCyclePos)).toEqual([0, 1, 2, 3, 0]);
  expect(leapCyclePos(2000)).toBe(0);
  expect(leapCyclePos(2100)).toBe(0); // shown as position L of the 4-year dial even though 2100 has no Feb 29
});
test('pickClockOffset', () => {
  expect(pickClockOffset([])).toBeNull();
  expect(pickClockOffset([{ t0: 0, t1: 300, server: 10000, local: 9000 }, { t0: 0, t1: 40, server: 5020, local: 5000 }])).toBe(40);
  expect(pickClockOffset([{ t0: 0, t1: 2500, server: 1, local: 1 }, { t0: 0, t1: NaN, server: 1, local: 1 }])).toBeNull();
});
```

- [ ] **Step 2:** `npx vitest run tests/clock-maths.test.js` → fails (not exported).
- [ ] **Step 3:** Implement in `wrotate_test.js`, then paste the identical bodies into `index.html` (no `export`). If a published-time test misses by more than the tolerance, check the published time against a second source before touching the maths.
- [ ] **Step 4:** `npx vitest run tests/clock-maths.test.js` → pass; `npm run test:coverage` → thresholds hold.
- [ ] **Step 5:** Commit (`wrotate_test.js`, test file only; `index.html` is committed with Task 3).

### Task 2: `server-time` edge function

**Files:**
- Create: `supabase/functions/server-time/index.ts`
- Modify: `scripts/smoke-test-functions.js` (one case)

**Interfaces (produces):** `GET https://api.wrotate.com/functions/v1/server-time` → `200 {"t": <epoch ms>}` with `Cache-Control: no-store`, `Access-Control-Allow-Origin: *`, `Timing-Allow-Origin: *`; `OPTIONS` → 204 with the same CORS headers; any other method → 405. No auth, no body read, no database, no logging of the caller.

- [ ] **Step 1:** Add the smoke case: GET returns 200, `t` within 5000 ms of `Date.now()`, header `cache-control: no-store`.
- [ ] **Step 2:** Write the function (about 20 lines; look at `supabase/functions/fetch-image/index.ts` for the serve/CORS shape, but origin is `*` so the local dev server can call it).
- [ ] **Step 3:** Deploy needs the owner's go-ahead for the `--yes` flag: `npx supabase functions deploy server-time --no-verify-jwt`. Then `npm run test:smoke` → green.
- [ ] **Step 4:** Commit.

### Task 3: The page, the header button, the dial

**Files:**
- Modify: `index.html` (header button after `#admin-nav-btn`; `<div id="page-clock" class="page">`; script: `showClockPage()`, `clockSync()`, `clockDraw()`), `design-system.css` (tokens + `.clock-*` component rules), `sw.js` (version), i18n dictionaries per `docs/i18n.md`
- Test: `e2e/clock.spec.js` (mocked), `tests/clock-page.test.js` (static wiring)

**Interfaces (consumes):** Task 1 functions; Task 2 endpoint through the page's existing functions base URL constant.

Behaviour to build:
- Button: `<button id="clock-btn" class="btn-round" aria-label="Clock" title="Clock" onclick="showClockPage()">` with the mock-up's clock icon at an allowed icon size; hidden while signed out, shown where the other header buttons are shown after sign-in.
- `showClockPage()` activates `#page-clock` the way `showHelpPage()` does, starts `clockSync()` and the `requestAnimationFrame` loop; the loop stops itself when `#page-clock` is no longer `.active` or the document is hidden; `visibilitychange` → visible re-runs `clockSync()` and restarts the loop if the page is active.
- `clockSync()`: 5 sequential `fetch` calls (cache `no-store`, 3 s abort each), each recording `performance.now()` before and after plus `Date.now()` after; result through `pickClockOffset`; store in a module variable `_clockOffsetMs` (0 until known, kept on failure). All shown times are `Date.now() + _clockOffsetMs`.
- Layout and SVG geometry as in the mock-up: date line; AM/PM (only when the locale is 12-hour, via `Intl.DateTimeFormat(I18N_LOCALE,{hour:'numeric'}).resolvedOptions().hour12`), `h:mm` large, `ss.t` small; time zone abbreviation + GMT offset; dial 300×300 viewBox with day/month windows under 12, date window at 3, moon window base at y=238 (A=44, R=27, r=15, moon angle `(fraction - 0.5) · π` from vertical); three-block bottom row (grid `2.2fr 1fr 1fr`).
- Moon values from `moonInfo(now)`; the last-full-moon line is `Last full moon` + date (`I18N_LOCALE`, short month + day) + ` · ` + `today` / `1 day ago` / `{n} days ago` from `daysBetweenLocal`.
- Per-second work (text, moon, leap) runs once a second; only the three hand rotations and the tenths digit run per frame.
- SVG elements carry classes (`clock-face`, `clock-ink`, `clock-hand`, `clock-sec`, `clock-box`, `clock-moon`, `clock-sky`…) whose fill/stroke rules live in `design-system.css`; no colour in markup.

- [ ] **Step 1:** Write `tests/clock-page.test.js`: `index.html` contains `id="clock-btn"` with `aria-label="Clock"`, `id="page-clock"`, no text `fast` / `accurate to` inside the `#page-clock` block, no `experiment('clock` or `featureFlag('clock`; the index.html copies of the six Task 1 functions equal the `wrotate_test.js` bodies (follow how an existing mirror test compares them, or compare outputs by evaluating the extracted source).
- [ ] **Step 2:** Write `e2e/clock.spec.js` (mocked Supabase as the other specs do; route `**/functions/v1/server-time` to return `{t: Date.now() + 3600000}`): open the clock from `#clock-btn`; the UTC readout is one hour ahead of the device's UTC (±2 s); the moon block shows a phase name and `Last full moon`; the leap block shows `Leap + 2` when the page clock is frozen to 2026; with the route aborted the page still shows a time and no error text; navigating to Feed stops the loop (expose `window.__clockRunning` for the test).
- [ ] **Step 3:** Run both → fail.
- [ ] **Step 4:** Build tokens + CSS, `node scripts/ds-stamp.mjs`, `node scripts/ds-count.mjs`, `node scripts/ds-buttons.mjs`, `node scripts/ds-shapes.mjs --list` → budgets unchanged. Regenerate `docs/design/design-system.md` and the token JSON per CLAUDE.md.
- [ ] **Step 5:** Build markup + script; add translations.
- [ ] **Step 6:** `npm test`, `npm run test:coverage`, `npx playwright test e2e/clock.spec.js` → pass. Open `http://localhost:3000`, sign in as the test account, screenshot the page in light and dark at 390 px wide, compare with the mock-up. `scripts/design-system/compare.sh landing` → 0.
- [ ] **Step 7:** Bump `sw.js`, commit.

### Task 4: Full Moon badge reads the real full moon (own commit)

**Files:** Modify `index.html` (`_isFullMoon`, ~8083) and its mirror/test if one exists; Test: `tests/clock-maths.test.js`.

- [ ] **Step 1 (data first):** `npx supabase db query --linked --read-only` — list `user_badges` rows for badge ref 101 with their award dates; compare each date with the real full and new moon dates from `moonLastPhase`. Record what it shows in the commit message. Proceed only if awards cluster on new moons (or there are none and the reference date is confirmed a new moon by the Task 1 maths: `moonLastPhase(Date.UTC(2000,0,7), false)` ≈ 2000-01-06T18:14Z).
- [ ] **Step 2:** Test: `_isFullMoon(new Date('2026-11-24T14:53Z'))` true; `2026-12-09T00:52Z` false; 1.4 days either side of the full moon true; 1.6 days false.
- [ ] **Step 3:** `_isFullMoon(date)` = within 1.5 days of the nearest full moon (check `moonLastPhase(ms, true)` and that plus the next one). Earned badges are untouched.
- [ ] **Step 4:** Tests pass; commit separately.

### Task 5: Help, What's New, feature list, ship

**Files:** Modify `index.html` (Help page section + What's New entry above the `data-i18n-skip` block, translated), `docs/WROTATE-FEATURES.md`, `sw.js`.

- [ ] **Step 1:** Help entry: what the clock button opens, that the time is checked against our server, how to use "Last full moon … N days ago" to set a moon phase (set to full moon, then one press per day), what the L/1/2/3 pointer means. What's New: one feature line. No product name for the screen.
- [ ] **Step 2:** `npm test && npm run test:coverage && npm run test:functions && npm run test:e2e`, each checked by its own exit status.
- [ ] **Step 3:** Commit, `git push origin main`, confirm the `Deploy site` run is green, load wrotate.com and open the clock once.

## Not in this plan

The native time check in the iOS and Android shells (iOS 2.13 / Android 1.10) and the accuracy caption that ships with it: a separate plan when those builds are next opened.
