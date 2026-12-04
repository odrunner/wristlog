# One-Tap Wear Log on Collection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A member can log today's wear with one tap on a watch in Collection (cards, gallery) and on the watch's own screen, with Undo and Add details.

**Architecture:** Everything is client-side in `index.html`. The existing `quickLog(watchId)` does the write; a new confirmation strip (`#wear-strip`) carries Undo / Add details; the card and gallery branches of `renderCollection()` and the watch modal gain a mark. All of it sits behind `experiment('collection_wear')`. Two small pure helpers live in `wrotate_test.js` and are mirrored verbatim into `index.html`.

**Tech Stack:** Vanilla JS, `design-system.css` tokens, vitest (`npm test`, `npm run test:coverage`), Playwright mocked e2e (`npm run test:e2e`).

**Spec:** `docs/superpowers/specs/2026-12-03-collection-one-tap-wear-design.md` (sketch: https://claude.ai/artifact/G6PDgjCSWFDnobgqKZgDG5)

## Global Constraints

- Note the stable commit before starting: `86f135da`.
- NO experiment (user decision 2026-12-03: ship to everyone). Ignore every mention of `experiment('collection_wear')`, the `on` argument and the "arm off" test below; `collWearMarkShown` takes `{ selecting, sim, seg, view }`.
- No hand-typed colour, size, spacing, radius, weight or duration: tokens only. `tests/design-system-ratchet.test.js` budget never rises. Run `node scripts/ds-stamp.mjs` after any `design-system.css` edit.
- No emoji. No `confirm()` / `alert()`.
- Every new user-visible string goes through `tx()` or is whole-string static text the i18n walker can match.
- Do not touch `#auth-screen` (landing).
- Strip duration: 6000 ms. Strip copy: `Logged for today: {name}` / `Already logged today: {name}`; buttons `Undo`, `Add details`. Card row copy: `Wear today` / `Worn today`.
- The list view is unreachable today (`collViewFromStore('list')` returns `'grid'`, and the view button cycles grid → gallery → compact), so `renderCollectionList()` is NOT touched.
- No mark in compact view, in the wishlist segment, in Share select mode (`_collSelect`), or in the simulator (`simMode`).
- Every new export in `wrotate_test.js` needs tests covering its branches (coverage gate: branches ≥ 94%).
- Bump `sw.js` `wristlog-v1478` → `v1479` once, in the last task.
- Commit per task; do not push until the user says so. Check `git diff HEAD -- index.html` before each commit (the pre-commit hook re-adds `index.html`).

## Review Focus

1. **Tapping a filled mark on a wear that has a photo or notes** (logged earlier from Track): Undo there would delete a real post. Expected: that strip offers only `Add details`, no `Undo`. (Deviation from the spec's "same two actions"; test in Task 1 + Task 2.)
2. **Undo before the wear has synced**: the row must not appear on the server afterwards, and Undo after it synced must delete it there. (Task 2.)
3. **Undo while the fun fact is still loading**: `attachFunFact()` resolves after the wear is gone; it must not re-add the wear or show a fact toast. (Task 2.)
4. **Fast double tap on an empty mark**: one wear, not two; the second tap shows the "already logged" strip. (Task 2 e2e in Task 3.)
5. **Strip left open across a re-render or view switch**: Undo still acts on the same wear id, and the strip is cleared when Collection is left or select / sim mode starts. (Task 3.)

---

### Task 1: Pure helpers

**Files:**
- Modify: `wrotate_test.js` (next to `noWatchRowState`, ~line 281)
- Modify: `index.html` (next to `noWatchRowState`, ~line 8810; add the `// VERBATIM mirror of wrotate_test.js` comment used elsewhere so `tests/mirror-drift.test.js` covers them — read that test first to see how mirrors are registered)
- Test: `tests/collection-wear.test.js` (new)

**Interfaces — Produces:**
- `todayWearFor(logs, watchId, today) -> log | null` — the wear entry (`isWearEntry`) for that watch dated `today`; when several, the last one in array order; null-safe on `logs`.
- `wearUndoAllowed(log) -> boolean` — true only when the entry has no `photoUrl`, empty/whitespace `notes`, and `useCase` is `'unspecified'` or missing.
- `collWearMarkShown({ on, selecting, sim, seg, view }) -> boolean` — true only when `on` is true, `selecting` and `sim` are falsy, `seg === 'collection'`, and `view !== 'compact'`.

- [ ] **Step 1: Write failing tests** in `tests/collection-wear.test.js`:

```js
import { describe, it, expect } from 'vitest';
import { todayWearFor, wearUndoAllowed, collWearMarkShown } from '../wrotate_test.js';
const T = '2026-12-03';
describe('todayWearFor', () => {
  const logs = [
    { id: 'a', watchId: 'w1', date: '2026-12-02' },
    { id: 'b', watchId: 'w1', date: T },
    { id: 'c', watchId: 'w2', date: T },
    { id: 'n', watchId: null, date: T, useCase: 'no_watch' },
    { id: 'd', watchId: 'w1', date: T },
  ];
  it('returns the last wear of that watch today', () => expect(todayWearFor(logs, 'w1', T).id).toBe('d'));
  it('ignores other watches, other days and no-watch notes', () => {
    expect(todayWearFor(logs, 'w3', T)).toBe(null);
    expect(todayWearFor(logs, null, T)).toBe(null);
  });
  it('is null-safe', () => { expect(todayWearFor(null, 'w1', T)).toBe(null); expect(todayWearFor([null], 'w1', T)).toBe(null); });
});
describe('wearUndoAllowed', () => {
  it('allows a bare quick log', () => {
    expect(wearUndoAllowed({ useCase: 'unspecified', notes: '' })).toBe(true);
    expect(wearUndoAllowed({ notes: '  ' })).toBe(true);
  });
  it('refuses anything the member put work into', () => {
    expect(wearUndoAllowed({ photoUrl: 'x' })).toBe(false);
    expect(wearUndoAllowed({ notes: 'dinner' })).toBe(false);
    expect(wearUndoAllowed({ useCase: 'work' })).toBe(false);
    expect(wearUndoAllowed(null)).toBe(false);
  });
});
describe('collWearMarkShown', () => {
  const base = { on: true, selecting: false, sim: false, seg: 'collection', view: 'grid' };
  it('shows in grid and gallery', () => ['grid', 'gallery'].forEach(view => expect(collWearMarkShown({ ...base, view })).toBe(true)));
  it('hides for each blocker', () => {
    expect(collWearMarkShown({ ...base, on: false })).toBe(false);
    expect(collWearMarkShown({ ...base, selecting: true })).toBe(false);
    expect(collWearMarkShown({ ...base, sim: true })).toBe(false);
    expect(collWearMarkShown({ ...base, seg: 'wishlist' })).toBe(false);
    expect(collWearMarkShown({ ...base, view: 'compact' })).toBe(false);
  });
});
```

- [ ] **Step 2:** `npx vitest run tests/collection-wear.test.js` → FAIL (exports missing).
- [ ] **Step 3:** Implement the three functions in `wrotate_test.js`, then mirror them byte-identically into `index.html`.
- [ ] **Step 4:** `npm test` → PASS (including mirror-drift).
- [ ] **Step 5:** Commit `Collection wear log: pure helpers`.

### Task 2: Quick log returns its wear; confirmation strip with Undo / Add details

**Files:**
- Modify: `index.html` — `quickLog()` (~28994), new functions beside it, new `#wear-strip` element next to `#toast` (~6408), strip CSS next to `.toast` (~1202)
- Test: `tests/collection-wear.test.js` (source-shape assertions, the style used by `tests/experiments-wiring.test.js` — read it first)

**Interfaces:**
- Consumes: `todayWearFor`, `wearUndoAllowed` (Task 1); existing `openEditLog(id)`, `queueDelete`, `cloudSync`, `clearNoWatchFor`, `updateStreakChip`, `attachFunFact`, `demoGuard`, `tx`.
- Produces:
  - `quickLog(watchId) -> string | null` — unchanged behaviour, but returns the new wear's id (null when demo-guarded or already worn today), and now also calls `updateStreakChip()`. The reminder caller at ~34847 ignores the return value and stays as is.
  - `collWearTap(watchId)` — no wear today → `quickLog` then `showWearStrip(id, false)`; wear today → `showWearStrip(todayWearFor(...).id, true)`. Does not call `toast('Wear logged!')` twice: when called through `collWearTap`, the strip replaces the plain toast (give `quickLog` a second parameter `quiet` that skips its own `toast('Wear logged!')`; the fun-fact toast is kept).
  - `showWearStrip(logId, again)` — fills and shows `#wear-strip`; hides the Undo button when `again && !wearUndoAllowed(log)`; auto-hides after 6000 ms; a new call replaces the previous strip.
  - `hideWearStrip()`.
  - `undoWearLog(logId)` — removes that entry from `logs`, `save()`, `queueDelete('logs', id)` when signed in, `cloudSync()`, `updateStreakChip()`, re-renders Collection / Track if active, hides the strip. No "Sure?" step.
  - `wearStripDetails()` — hides the strip and calls `openEditLog(logId)`.

- [ ] **Step 1: Failing tests.** Add to `tests/collection-wear.test.js`: read `index.html` as text and assert (a) `quickLog` returns `qId`; (b) `undoWearLog` calls `queueDelete('logs'`; (c) `#wear-strip` exists with `role="status"` and two buttons whose text is `Undo` and `Add details`; (d) the string `6000` appears in `showWearStrip`; (e) the `attachFunFact(...).then` in `quickLog` checks the wear still exists (`logs.some(l => l.id === qId)`) before toasting.
- [ ] **Step 2:** run → FAIL.
- [ ] **Step 3: Implement.** Strip markup: a fixed element like `.toast` but with `pointer-events: auto`, built from existing tokens and the named button sizes; reuse `.toast.success` colours through a shared role class rather than copying values. Before writing `undoWearLog`, read how `markDirty` / `queueDelete` interact in `tests/dirty-sync-race.test.js` and make an un-synced wear's Undo drop the pending upsert instead of sending upsert-then-delete out of order.
- [ ] **Step 4:** `npm test` and `node scripts/ds-count.mjs` (no category above budget) → PASS.
- [ ] **Step 5:** Commit `Collection wear log: confirmation strip with Undo and Add details`.

### Task 3: The marks, behind the experiment

**Files:**
- Modify: `index.html` — `renderCollection()` gallery branch (~27500–27523, non-compact tile only), card branch (~27565–27622), watch modal (`#watch-modal` ~5235 + `openEditWatch` ~28796), CSS near `.btn-quicklog` (~1394), `enterCollectionSelect` / `enterCollectionSim` / `nav()` (call `hideWearStrip()`)
- Modify: `design-system.css` only if a role class for the round mark belongs there; then `node scripts/ds-stamp.mjs`
- Test: `e2e/collection-wear.mock.spec.js` (new; copy the setup of `e2e/collection-gallery.mock.spec.js`, and force the arm the way `e2e/admin-experiments.mock.spec.js` or `_expOverrides()` allows — read `_expOverrides` first)

**Interfaces — Consumes:** `collWearMarkShown`, `todayWearFor` (Task 1); `collWearTap` (Task 2).

Decisions:
- One local in `renderCollection`: `const wearOn = collWearMarkShown({ on: experiment('collection_wear'), selecting, sim: simMode, seg: /* active Collection/Wishlist segment, see collSeg() ~23974 */, view: collView })`. With `wearOn` false every branch must emit exactly today's markup.
- Card: a full-width `button.btn-quicklog.coll-wear-row` as the last child of `.watch-card` (after `mpHTML`), text `Wear today`; when worn, class `logged` and text `Worn today` with the check glyph `✓` in front. `.btn-quicklog.logged` currently sets `cursor: default` — the row stays tappable, so override the cursor on `.coll-wear-row`.
- Gallery: `button.wear-mark` absolutely placed top-right inside `.wl-tile` (the select box uses top-left); `.wear-mark.on` filled with `--gold`; worn tile gets class `worn-today` with a `--gold` border. `onclick` uses `event.stopPropagation()`.
- Watch screen: a `button.btn-quicklog#watch-modal-wear` inside `#edit-identity-strip`, shown only in edit mode with the experiment on; same two states; refreshed after `collWearTap`.
- Every mark: `aria-pressed`, `aria-label` = `tx('Wear today')` / `tx('Worn today')` + watch name; minimum tap size from an existing `--size-*` token ≥ 28px.

- [ ] **Step 1: Failing e2e** `e2e/collection-wear.mock.spec.js`:
  - arm off: no `.wear-mark` and no `.coll-wear-row` in any view.
  - arm on, cards: click `Wear today` on the first card → row reads `Worn today`, that card's Total Wears is +1, `#wear-strip` shows `Logged for today:`; click `Undo` → row reads `Wear today`, count back, strip hidden.
  - double click fast on an empty mark → Total Wears is +1 only, strip reads `Already logged today:`.
  - gallery: click `.wear-mark` → it has class `on`; the watch modal did NOT open. Switch back to cards → that watch's row reads `Worn today`.
  - `Add details` → `#edit-log-modal` (confirm the id in the page) is visible.
  - a today wear seeded with `notes: 'dinner'` → tapping its filled mark shows the strip without an `Undo` button.
  - compact view and Share select mode → no marks; entering select mode hides an open strip.
- [ ] **Step 2:** `npx playwright test --project=mocked e2e/collection-wear.mock.spec.js` → FAIL.
- [ ] **Step 3:** Implement per the decisions above.
- [ ] **Step 4:** `npm test && npm run test:e2e` → PASS (three failures are known on clean main per project notes: verify any failure against `86f135da` before blaming this work). `node scripts/ds-count.mjs` within budget; `scripts/design-system/compare.sh landing` reports 0.
- [ ] **Step 5:** Commit `Collection wear log: marks on cards, gallery and the watch screen (experiment collection_wear)`.

### Task 4: Words, translations, cache, full verification

**Files:** `index.html` (Help page "log wears" step ~4744 area; a What's New entry above the `data-i18n-skip` block), `i18n/*` (generated), `sw.js`

- [ ] **Step 1:** Help: one sentence that a wear can be logged from a watch in Collection. What's New: one feature line, same voice as neighbours. (Both are visible to control users too — word them as "rolling out".)
- [ ] **Step 2:** `node scripts/i18n.mjs extract`, translate the new keys per `docs/i18n.md`, `node scripts/i18n.mjs build`.
- [ ] **Step 3:** `sw.js` → `wristlog-v1479`.
- [ ] **Step 4:** `npm run test:coverage` (exit 0), `npm run test:e2e` (exit 0 or only the known failures). Check each command's own exit status.
- [ ] **Step 5:** Local UAT at http://ozgurs-mac-mini-4.local:3000 with the test account, arm forced in Dev tab → "Experiments — force my variant", default visibility set to private first (test accounts never post publicly): log, undo, add details, in cards and gallery, light and dark.
- [ ] **Step 6:** Commit `Collection wear log: help, What's New, translations (sw v1479)`. Stop and report; pushing and starting the experiment are the user's go-ahead.

### After the push (user)

Admin → Experiments → New: key `collection_wear`, target metric `log_created` ("Logged a wear / post"), guardrail `active_days`, then Start. Internal accounts are never assigned, so use the Dev tab override to see it.
