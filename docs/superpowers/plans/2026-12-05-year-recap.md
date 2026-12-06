# Year on the Wrist Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A once-a-year full-screen recap story that opens at first app open after launch (target 2026-12-12 to 12-15), ends on a postable picture with a link, and is also reachable from a feed card and from Stats.

**Architecture:** Each member's year is computed once on the server by a new edge function (`build-year-recap`, pure logic in its `lib.ts`), stored frozen in `year_recaps`, and served to the app through one RPC. The app only renders what it is given: a story overlay, a canvas picture, and the share. The public page is a year mode of the existing `share-recap` function reading the same stored row, so the story, the picture and the link can never disagree.

**Tech Stack:** Vanilla JS in `index.html` (pure helpers mirrored in `wrotate_test.js`), Supabase Postgres + RLS + SECURITY DEFINER RPCs, Deno edge functions, vitest, deno test, Playwright (mocked).

**Spec:** `docs/superpowers/specs/2026-12-05-year-recap-design.md` — read it first; this plan argues from it.

## Global Constraints

- Counts 2026-01-01 up to and including the cutoff (the day before launch). Nothing on screen says "full year". Title: "Your 2026 on the wrist".
- Frozen: a stored row is never rebuilt or updated except `seen_at`. Type shares and the community slide are computed once, before launch is switched on.
- Never shown or stored for sharing: prices, values, cost per wear, locations, `@username`, other members' names. Private watches are counted, never named or pictured, in the public view.
- No "least worn", no ranks against other members, no AI-written text, no emoji, no email or push.
- Display name is shown; `@username` never.
- A measurement share is not a wear (`use_case = 'measurement'`); `no_watch` logs are not wears; a watch worn twice in a day counts once; a reading with |rate| > 60 s/day is counted but never quoted; logs for a watch no longer owned are not counted.
- Never select `timegrapher_results.tick_data` or any blob column. Reads are per member, with explicit column lists. No bulk read of a production table through PostgREST.
- Internal accounts (`internal_accounts` table) are excluded from type shares and community numbers, but do get a row so the test accounts can be used for UAT.
- Every visual value comes from `design-system.css`; run `node scripts/ds-stamp.mjs` after editing it. Canvas code reads tokens through `dsNum()` / `dsColor()` / `dsFamily()`. Budgets in `tests/design-system-*.json` never go up.
- Buttons are `.btn` + variant + size, or a library button.
- All member-facing text goes through `tx()` and exists in all seven languages before launch.
- Bump `sw.js` `wristlog-vNN` in every commit that touches HTML/JS/CSS.
- New tables and functions carry explicit GRANTs in the same SQL file; after creating an RPC run `NOTIFY pgrst, 'reload schema'`.
- Edge functions deploy with `--no-verify-jwt`; run `npm run test:smoke` after each deploy.
- Before every push: `npm test`, `npm run test:coverage`, `npm run test:functions`, `npm run test:e2e`, each checked by its own exit status. Before committing, check `git diff HEAD -- index.html` (the pre-commit hook re-adds it).
- UAT only with the test accounts, private visibility. Do not modify the sign-in screen (`scripts/design-system/compare.sh landing` must report 0).
- Nothing reaches members until Task 10, which needs the owner's go-ahead.

## Review Focus

1. **Member with readings but no wears** opens the story: expects a short timegrapher-led story and a picture with a watch on it, not blank photo slots. (Tests in Task 3 and Task 6.)
2. **Every watch marked private:** expects a public view and picture with counts and type but no names or photos, and still looking deliberate. (Task 3.)
3. **A watch photo that fails to load onto the canvas** (dead link, cross-origin): expects the picture to draw with initials and the share to still work. (Task 6.)
4. **App opened from an email button, a push, a shared-post link, during onboarding, or with the age block showing:** expects no takeover on that open, and the takeover on the next plain open. (Task 5.)
5. **Second device, or closed on first slide:** expects it never to auto-open again anywhere. (Task 5.)

---

## File Structure

| File | Responsibility |
|---|---|
| `sql/2026-12-06-year-recap.sql` (create) | Tables `year_recaps`, `year_recap_meta`; RPCs; widened `recap_shares.period` check |
| `supabase/functions/build-year-recap/lib.ts` (create) | Pure: `computeYearRecap`, `pickType`, constants, types |
| `supabase/functions/build-year-recap/lib.test.ts` (create) | Deno tests for the above |
| `supabase/functions/build-year-recap/index.ts` (create) | IO: page through members, read, compute, store |
| `supabase/functions/share-recap/year.ts` (create) | Pure: `renderYearPage`, `generateYearSvg` |
| `supabase/functions/share-recap/lib.ts`, `index.ts` (modify) | Accept a `YYYY` period and route to `year.ts` |
| `supabase/functions/_shared/share-strings.ts` (modify) | Year page text in seven languages |
| `index.html` (modify) | Story overlay, picture, share, feed-card action, Stats entry, Help, What's New |
| `wrotate_test.js` (modify) | Mirrors of the pure client helpers |
| `tests/year-recap.test.js` (create) | Unit tests for the client helpers |
| `tests/e2e/year-recap.spec.js` (create, mocked project) | Story opens, advances, closes, does not reopen |
| `design-system.css` (modify) | Story and picture tokens/classes that do not already exist |
| `scripts/smoke-test-functions.js` (modify) | Smoke checks for the two functions |

## The stored shape (used by every task)

```ts
// supabase/functions/build-year-recap/lib.ts
export type WatchRef = { id: string; brand: string; name: string; image: string | null; private: boolean };
export type Slide =
  | { kind: "numbers";  wears: number; days: number; watches: number }
  | { kind: "top";      top: { watch: WatchRef; days: number }[] }          // 1 to 3 entries
  | { kind: "day";      dow: number; wears: number; watch: WatchRef | null } // dow 0=Sunday
  | { kind: "month";    month: number; wears: number; streak: { days: number; start: string; end: string } | null }
  | { kind: "comeback"; watch: WatchRef; gapDays: number }
  | { kind: "arrivals"; count: number; watches: WatchRef[] }                 // up to 6 shown
  | { kind: "brands";   brand: string; share: number; basis: "wears" | "collection" } // share 0..100 integer
  | { kind: "bench";    readings: number; watches: number; ticks: number }
  | { kind: "accurate"; watch: WatchRef; rate: number }
  | { kind: "kudos";    received: number; given: number; post: { logId: string; watch: WatchRef; likes: number; photoUrl: string | null; public: boolean } | null }
  | { kind: "fan";      name: string; avatar: string | null; kudos: number };
export type YearType = "daily" | "loyalist" | "weekender" | "rotator" | "regulator" | "collector" | "newcomer";
export type CardNumber = { key: "wears" | "days" | "watches" | "arrivals" | "readings" | "best_rate" | "kudos"; value: number };
export type YearRecap = {
  year: number; cutoff: string;            // "2026-12-11"
  displayName: string;
  eligible: boolean;                       // at least 2 earned slides
  slides: Slide[];                         // earned slides only, in spec order; in-app view
  type: YearType;
  pub: {                                   // the ONLY part the picture and public page may read
    hero: WatchRef | null;                 // never a private watch
    numbers: CardNumber[];                 // 3 or 4
    slides: Slide[];                       // same order; private watches blanked, non-public post photo removed, no "fan"
  };
};
```

"Blanked" means `{ id: "", brand: "", name: "", image: null, private: true }`. Cover, community, type and summary are not stored; the app adds them around `slides`.

---

### Task 1: Database

**Files:**
- Create: `sql/2026-12-06-year-recap.sql`

**Interfaces:**
- Produces:
  - `year_recaps(user_id uuid references auth.users on delete cascade, year int, payload jsonb not null, type text not null, eligible boolean not null, built_at timestamptz default now(), seen_at timestamptz, primary key (user_id, year))`. RLS enabled, no policies. `GRANT SELECT, INSERT ON year_recaps TO service_role`.
  - `year_recap_meta(year int primary key, cutoff date not null, type_shares jsonb, community jsonb, frozen_at timestamptz, live boolean not null default false)`. RLS enabled, no policies. `GRANT SELECT, INSERT, UPDATE ON year_recap_meta TO service_role`.
  - `year_recap_get(p_year int) returns jsonb` — SECURITY DEFINER, `authenticated`. Returns `null` unless the meta row is `live`, or the caller is in `internal_accounts` (so UAT works before launch), and the caller's row exists with `eligible`. Otherwise `{ recap: payload, type_share: int, community: {...}, seen: bool }`.
  - `year_recap_mark_seen(p_year int) returns void` — SECURITY DEFINER, `authenticated`; sets `seen_at = now()` where it is null, for `auth.uid()` only.
  - `year_recap_finalize(p_year int) returns jsonb` — SECURITY DEFINER, no grant to client roles. Writes `type_shares` (`{type: percent}` integers, of eligible rows whose user is not internal, summing to 100 by largest remainder) and `community` (`{ top_brand text, wears int, readings int, members int }` over non-internal members, year start to cutoff, same wear rules as Global Constraints), sets `frozen_at`. Raises if `frozen_at` is already set.
  - `recap_shares.period` check becomes `^\d{4}(-(0[1-9]|1[0-2]))?$`.

- [ ] **Step 1:** Read `sql/2026-08-08-recap-shares-and-feedback.sql` and `sql/2026-11-15-security-defaults-visits-clubs.sql` for the house style of checks, grants and `search_path`. Confirm the columns used exist: `logs(user_id, watch_id, date, use_case)`, `watches(id, user_id, brand)`, `timegrapher_results(user_id, created_at)`, `internal_accounts(user_id)`.
- [ ] **Step 2:** Write the SQL file with the objects above. Every function sets `search_path = public`.
- [ ] **Step 3:** Apply it: `npx supabase db query --linked --file sql/2026-12-06-year-recap.sql`, then `NOTIFY pgrst, 'reload schema'`.
- [ ] **Step 4:** Verify closed by default. As a test account (`set_config('request.jwt.claims', '{"sub":"<test uuid>","role":"authenticated"}', true)`): `SELECT year_recap_get(2026);` returns null; `SELECT * FROM year_recaps;` as `authenticated` fails with permission denied; `SELECT year_recap_finalize(2026);` as `authenticated` fails with permission denied.
- [ ] **Step 5:** Verify the widened check: inserting `period = '2026'` into `recap_shares` for the test user succeeds and `'20261'` fails; delete the test row.
- [ ] **Step 6:** Commit `sql/2026-12-06-year-recap.sql`.

---

### Task 2: Compute the year — wear, collection, timegrapher and kudos slides

**Files:**
- Create: `supabase/functions/build-year-recap/lib.ts`
- Test: `supabase/functions/build-year-recap/lib.test.ts`

**Interfaces:**
- Produces:

```ts
export type YearInput = {
  year: number; cutoff: string; displayName: string;
  watches: { id: string; brand: string; name: string; image: string | null; watch_privacy: string | null; created_at: string }[];
  logs: { id: string; watch_id: string | null; date: string; use_case: string | null; visibility: string | null; photo_url: string | null }[]; // ALL of the member's logs, any year (comeback needs the past)
  readings: { watch_id: string; rate: number | null; created_at: string; tick_count: number | null }[]; // this year only
  likesByLog: Record<string, number>;      // kudos received this year, per log id, excluding the member's own
  kudosGiven: number;
  topFan: { name: string; avatar: string | null; kudos: number } | null;
};
export function computeSlides(input: YearInput): Slide[];
export const YR = {
  MIN_WEARS: 10, MIN_WEARS_DEEP: 20, MIN_TOP_WATCHES: 2, MIN_STREAK: 5, COMEBACK_DAYS: 60,
  MIN_BRAND_WATCHES: 3, MIN_READINGS: 2, MAX_SANE_RATE: 60, MIN_KUDOS: 3, MIN_FAN_KUDOS: 3, MAX_ARRIVALS_SHOWN: 6,
} as const;
```

Slide rules (each is one test, named after the slide; build inputs with a small `mk()` helper):

| Slide | Earned when | Notes the tests must pin |
|---|---|---|
| `numbers` | wears ≥ 10 | wears deduped on watch+date; days = distinct dates; watches = distinct worn |
| `top` | wears ≥ 10 and ≥ 2 watches worn | up to 3, days desc then watch id asc |
| `day` | wears ≥ 20 and one weekday strictly ahead of the rest | `watch` set only when one watch has ≥ 3 wears on that weekday and at least double its overall share; else null |
| `month` | wears ≥ 20 | busiest month by deduped wears, ties to the earlier month; `streak` only when ≥ 5 consecutive logged days, cut at year start and cutoff |
| `comeback` | a watch's first 2026 wear came ≥ 60 days after its previous wear | longest gap wins; the previous wear may be in 2025 |
| `arrivals` | ≥ 1 watch with `created_at` in the year and ≤ cutoff | count is all of them; `watches` is the first 6 by `created_at` |
| `brands` | ≥ 3 watches owned | `basis: "wears"` when wears ≥ 10, else `"collection"`; share rounded to an integer |
| `bench` | ≥ 2 readings | `ticks` = sum of `tick_count`, nulls as 0 |
| `accurate` | ≥ 2 watches each with a reading of |rate| ≤ 60 | each watch speaks through its latest such reading; smallest |rate| wins |
| `kudos` | received ≥ 3 | `post` = most-liked wear log of the year, ties to the later date; `public` is `visibility === 'public'` |
| `fan` | `topFan.kudos ≥ 3` | passes the input through |

- [ ] **Step 1:** Write the failing tests, one per row, plus: a `measurement` log and a `no_watch` log are never wears; a log dated after the cutoff or before the year is ignored for counts; a log for a watch not in `watches` is ignored; a reading of rate 75 raises `bench.readings` but can never be `accurate`. Example:

```ts
Deno.test("top: needs two watches, orders by days then id", () => {
  const s = computeSlides(mk({ wears: { a: 7, b: 7, c: 2 } }));
  const top = s.find((x) => x.kind === "top")!;
  assertEquals(top.top.map((t) => [t.watch.id, t.days]), [["a", 7], ["b", 7], ["c", 2]]);
});
Deno.test("numbers: absent under ten wears", () => {
  assertEquals(computeSlides(mk({ wears: { a: 9 } })).some((x) => x.kind === "numbers"), false);
});
```

- [ ] **Step 2:** Run `deno test --allow-read supabase/functions/build-year-recap/` — expect failures (module not found).
- [ ] **Step 3:** Implement `computeSlides` and `YR`. Output order is the table's order. `WatchRef.private` is `watch_privacy === 'private'`.
- [ ] **Step 4:** Run the same command — expect all passing.
- [ ] **Step 5:** Commit both files.

---

### Task 3: Type, eligibility and the public view

**Files:**
- Modify: `supabase/functions/build-year-recap/lib.ts`
- Test: `supabase/functions/build-year-recap/lib.test.ts`

**Interfaces:**
- Consumes: `computeSlides`, `YearInput`, `YR`.
- Produces:

```ts
export function pickType(input: YearInput): YearType;
export function computeYearRecap(input: YearInput): YearRecap;
```

`pickType` is a ladder, first match wins (wears and shares use the same counting as Task 2):

| Order | Type | Rule |
|---|---|---|
| 1 | `daily` | ≥ 60 wear days, and wear days ≥ 60% of the days from the first 2026 wear to the cutoff |
| 2 | `loyalist` | wears ≥ 10 and the top watch holds > 50% of them |
| 3 | `weekender` | wears ≥ 10 and Saturday + Sunday hold ≥ 60% |
| 4 | `rotator` | wears ≥ 20, ≥ 4 watches worn, top watch ≤ 35% |
| 5 | `regulator` | readings ≥ 5, or readings ≥ 3 across ≥ 2 watches |
| 6 | `collector` | ≥ 3 watches added in the year |
| 7 | `newcomer` | otherwise |

`computeYearRecap`: `eligible` is `slides.length >= 2`. `pub.slides` is `slides` without `fan`, with every private `WatchRef` blanked, and with `kudos.post.photoUrl` set to null when `post.public` is false. `pub.hero` is the first non-private watch from, in order: the top worn, the most accurate, the newest arrival, any owned watch; null when none. `pub.numbers` takes the first 4 available, in this order, skipping zeros: `wears` (if ≥ 10), `watches` worn (if ≥ 2), `readings`, `best_rate` (the `accurate` rate; may be negative or zero and is never skipped for being zero), `arrivals`, `kudos`, `days`. If fewer than 3 are available, `pub.numbers` holds what there is.

- [ ] **Step 1:** Write failing tests: one per ladder row at its boundary (for example 50% exactly is not `loyalist`, 51% is); a member matching both `loyalist` and `regulator` gets `loyalist`; `eligible` false with one slide and true with two.
- [ ] **Step 2:** Write the failing Review Focus tests:

```ts
Deno.test("readings only: short story, hero is the measured watch", () => {
  const r = computeYearRecap(mk({ readings: [["a", 2], ["a", 4], ["b", -1], ["b", 3], ["a", 5]] }));
  assertEquals(r.slides.map((s) => s.kind), ["bench", "accurate"]);
  assertEquals(r.eligible, true);
  assertEquals(r.type, "regulator");
  assertEquals(r.pub.hero?.id, "b");
});
Deno.test("all watches private: public view names and pictures nothing", () => {
  const r = computeYearRecap(mk({ wears: { a: 12, b: 9 }, privateIds: ["a", "b"] }));
  const text = JSON.stringify(r.pub);
  assertEquals(r.pub.hero, null);
  assertEquals(/"name":"[^"]+"/.test(text), false);
  assertEquals(/"image":"/.test(text), false);
  assertEquals(r.pub.numbers.length >= 2, true);
});
Deno.test("followers-only top post: counted, photo withheld in public view", () => { /* kudos.received kept, pub post.photoUrl null, in-app slide keeps the photo */ });
Deno.test("public view never contains the fan slide", () => { /* ... */ });
```

- [ ] **Step 3:** Run `deno test --allow-read supabase/functions/build-year-recap/` — expect the new tests failing.
- [ ] **Step 4:** Implement `pickType` and `computeYearRecap`.
- [ ] **Step 5:** Run again — all passing. Commit.

---

### Task 4: Build function, dry run against real data, tune

**Files:**
- Create: `supabase/functions/build-year-recap/index.ts`
- Modify: `scripts/smoke-test-functions.js`

**Interfaces:**
- Consumes: `computeYearRecap`; `dataSecretOk` from `_shared/trigger-auth.ts`; `serviceKey` from `_shared/keys.ts`.
- Produces: `POST /build-year-recap` with header `x-campaign-secret` = `DATA_TRIGGER_SECRET` and body `{ year: number, cutoff: "YYYY-MM-DD", after?: uuid, limit?: number (default 40, max 100), only?: uuid[], dry_run?: boolean }`. Response `{ processed, eligible, next: uuid | null, types: {type: count}, slides: {kind: count} }`. Without `dry_run` it inserts into `year_recaps` with `ignoreDuplicates` (an existing row is never changed). `dry_run` writes nothing. With `only`, just those members.

Per member, the reads are (explicit columns, all filtered by that member's id):
- `profiles`: display name.
- `watches`: `id, brand, name, image, watch_privacy, created_at`.
- `logs`: `id, watch_id, date, use_case, visibility, photo_url`, all years, `.range(0, 4999)`.
- `timegrapher_results`: `watch_id, rate, created_at, tick_count` for the year up to the cutoff. Never `tick_data`.
- `likes` on that member's 2026 log ids, `created_at` within the year and ≤ cutoff, liker ≠ owner: per-log counts, and the top liker's display name and avatar.
- `likes` given by the member in the same window: a count only (`head: true, count: 'exact'`).

Members are paged by `profiles.id` ascending after `after`. A member with no watches, logs or readings is skipped without the detail reads.

- [ ] **Step 1:** Read `supabase/functions/translate-facts/index.ts` for the data-job pattern (secret check, service client, JSON errors) and follow it. Check the `profiles` column names for display name and avatar before writing the selects.
- [ ] **Step 2:** Implement `index.ts`. Wrong or missing secret returns 401 before any read.
- [ ] **Step 3:** Add smoke checks: no secret → 401; with the secret, `{ year: 2026, cutoff: <today>, dry_run: true, limit: 1 }` → 200 with a numeric `processed`.
- [ ] **Step 4:** Deploy: `npx supabase functions deploy build-year-recap --no-verify-jwt`; run `npm run test:smoke`.
- [ ] **Step 5:** Dry-run every member in pages of 40 (loop on `next`, one second between calls; the secret is in `~/.config/wrotate/supabase.env`). Sum `eligible`, `types` and `slides`.
- [ ] **Step 6:** Tune. The targets: eligible members in the hundreds (the spec expects roughly 500 to 800); no type above about 35% of eligible members; no slide earned by fewer than 10 members unless it is `fan`, `comeback` or `day`. If a target is missed, change only the numbers in `YR` and the `pickType` thresholds, update the boundary tests to the new values, redeploy, and dry-run again. Record the final histogram in the commit message.
- [ ] **Step 7:** Run `npm run test:functions`. Commit.

---

### Task 5: The story in the app

**Files:**
- Modify: `index.html`, `wrotate_test.js`, `design-system.css`, `sw.js`
- Test: `tests/year-recap.test.js`, `tests/e2e/year-recap.spec.js`

**Interfaces:**
- Consumes: RPCs `year_recap_get(p_year)`, `year_recap_mark_seen(p_year)`; `experiment('year_recap')`; `tx()`; `feature_events` inserts (pattern at `index.html` "profile_posts_feed").
- Produces (in `index.html`, pure ones mirrored verbatim in `wrotate_test.js`):

```js
const YEAR_RECAP_YEAR = 2026;
const YEAR_RECAP_TAKEOVER_UNTIL = '2027-01-10';     // local date, inclusive
let _yearRecap = null;                              // { recap, type_share, community, seen } or null
async function loadYearRecap()                      // called from bootApp after data load; no-op unless experiment('year_recap')
function yearRecapDeck(data)                        // PURE → [{kind:'cover'}, ...data.recap.slides, {kind:'community'}, {kind:'type'}, {kind:'summary'}]
function yearRecapShouldAutoOpen({ today, data, seenLocal, blocked })   // PURE → boolean
function yearRecapTypeCopy(type)                    // PURE → { name, why } English keys for tx()
function openYearRecap(source)                      // source: 'auto' | 'card' | 'stats'
function closeYearRecap()
```

`yearRecapShouldAutoOpen` is true only when `data` exists, `data.seen` is false, `seenLocal` is false, `today <= YEAR_RECAP_TAKEOVER_UNTIL`, and `blocked` is false. The caller computes `blocked` as any of: onboarding or welcome showing; any `.overlay` or sheet not hidden; the URL carried `?go=`, a shared-post id, or a `/open` hand-off this load; the demo mode flag; the native age block. `seenLocal` is `safeLS` key `wr_year_recap_seen_2026`.

Behaviour:
- Opening for any source sets the local key and calls `year_recap_mark_seen` once; so closing on the first slide still counts as seen.
- Tap right half or ArrowRight: next. Tap left half or ArrowLeft: back. Escape or the close button: close. The close button is visible on every slide. On the last slide, next does nothing.
- Progress: one bar segment per slide across the top.
- Slides advance only by tap; no auto-advance timer.
- Numbers count up over one motion step; under `prefers-reduced-motion` they appear at once.
- Overlay markup follows `#whats-new-modal` (`class="overlay hidden" role="dialog" aria-modal="true"`), id `year-recap`, focus moved in on open and restored on close.
- Each slide kind has one renderer. Text per slide follows the spec's "Says" column. `arrivals` says "Watches you added this year" (not "bought"). `brands` with `basis: 'collection'` says the share is of the collection. `type` shows the name, the one-line why, and "{0}% of members" from `type_share`. `community` shows `top_brand`, `wears`, `readings`.
- Type copy (English keys):

| Type | Name | Why line |
|---|---|---|
| daily | The Daily | You logged a watch most days of the year. |
| loyalist | The Loyalist | One watch took more than half your year. |
| weekender | The Weekender | Your watches came out on Saturdays and Sundays. |
| rotator | The Rotator | You spread the year across the whole box. |
| regulator | The Regulator | You kept your watches on the timegrapher. |
| collector | The Collector | Your collection grew this year. |
| newcomer | The Newcomer | Your first chapter on WRotate. |

- Events (`feature_events`, skipped in demo mode): `year_recap_open {source}`, `year_recap_close {index, kind, of}`, `year_recap_done` (first time the last slide is shown per open).

- [ ] **Step 1:** Write failing unit tests in `tests/year-recap.test.js` (import from `wrotate_test.js`, as `tests/promo-recap.test.js` does): deck order and wrapping; `yearRecapShouldAutoOpen` false for each single reason (no data, server seen, local seen, date after the window, blocked) and true otherwise; `yearRecapTypeCopy` returns a name and why for all seven types and for an unknown type falls back to `newcomer`.
- [ ] **Step 2:** Run `npx vitest run tests/year-recap.test.js` — failing.
- [ ] **Step 3:** Add the pure helpers to `wrotate_test.js` and verbatim to `index.html` (see `tests/mirror-drift.test.js` for how mirrors are checked; register the new ones the same way). Run the test — passing. Run `npm run test:coverage` — thresholds hold.
- [ ] **Step 4:** Write the failing e2e test (mocked project; mock `year_recap_get` to return a fixture with `numbers`, `top`, `bench`, and the experiment forced on the way other mocked specs force one): the story opens by itself on a plain load; three taps move three slides; the close button closes it; a reload does not reopen it; loading with `?go=open_measure` does not open it.
- [ ] **Step 5:** Build the overlay, styles and renderers. Reuse role classes and tokens; add a token or class to `design-system.css` only where none fits, then `node scripts/ds-stamp.mjs`. Hook `loadYearRecap()` into `bootApp` after the promo slots load, and the auto-open check after `maybeShowLogAgainBanner()`.
- [ ] **Step 6:** Run `npm test`, `npm run test:coverage`, `npm run test:e2e`, `node scripts/ds-count.mjs`, `node scripts/ds-buttons.mjs`, `node scripts/ds-shapes.mjs --list` — all green, no budget raised.
- [ ] **Step 7:** Bump the SW cache version. Commit.

---

### Task 6: The picture and the share

**Files:**
- Modify: `index.html`, `wrotate_test.js`, `design-system.css`, `sw.js`
- Test: `tests/year-recap.test.js`, `tests/e2e/year-recap.spec.js`

**Interfaces:**
- Consumes: `_yearRecap.recap.pub`, `_yearRecap.type_share`, `ensureRecapShareToken(period)` (called with `'2026'`), `renderMsrShareCard` and the share code after it as the pattern for canvas drawing and `navigator.share({ files })`.
- Produces:

```js
function yearCardLines(pub, type, typeShare)        // PURE → { title, hero: {brand,name}|null, type: {name, share}, numbers: [{label, value}] }
function yearRecapShareUrl(token)                   // PURE → `${SUPABASE_FUNCTIONS_URL}/share-recap?t=${token}` (use the constant the monthly share uses)
async function renderYearShareCard(data)            // → HTMLCanvasElement, 1080 × 1920
async function shareYearRecap()                     // picture + link; link alone where files cannot be shared
async function copyYearRecapLink()
```

- The token is minted when the story opens, not on the Share tap (an `await` before `navigator.share` loses the tap on iOS, as the monthly recap notes).
- The picture reads only `pub`. It shows: "2026 ON THE WRIST"; the hero photo, or the hero's initials tile, or no tile when `pub.hero` is null; hero brand and name; type name and "{0}% of members"; the 3 or 4 `pub.numbers` with labels; the display name; "wrotate.com". `best_rate` is formatted like rates elsewhere in the app, with sign and "s/d". Long names are cut with an ellipsis to fit one line.
- The hero photo is loaded with `crossOrigin = 'anonymous'` through the same route the measurement card or collection images use; on load error or a tainted canvas the initials tile is drawn.
- `shareYearRecap`: `navigator.canShare({ files })` true → `navigator.share({ files: [file], text, url })`; else `navigator.share({ title, url })`; else copy the link and toast "Link copied". File name `wrotate-2026.jpg`.
- The summary slide shows the picture, a primary "Share" button, and a ghost "Copy link" button.
- Events: `year_recap_share {how: 'image' | 'link' | 'copy'}`.

- [ ] **Step 1:** Write failing unit tests: `yearCardLines` with a full `pub`; with `hero: null`; with a negative `best_rate`; with only two numbers; label text for each `CardNumber.key`. `yearRecapShareUrl` shape.
- [ ] **Step 2:** Add the two pure helpers (and mirrors); tests pass.
- [ ] **Step 3:** Write the failing e2e tests: the summary slide shows a canvas-backed picture and both buttons; with the hero image route mocked to 404 the picture still appears and Share still calls the stubbed `navigator.share`; with `navigator.share` undefined, Share copies the link.
- [ ] **Step 4:** Implement the canvas, the share and the copy. New fixed sizes are `--card-*` px tokens; run `node scripts/ds-stamp.mjs`; `node scripts/ds-count.mjs --canvas` stays at 0.
- [ ] **Step 5:** Check the native shells. Read how the Android shell handles `navigator.share` today (search `android/app/src/main/java` and `index.html` for the bridge), and confirm on the iOS simulator or a device whether `navigator.canShare({ files })` is true inside the WebView. Write the result in the commit message. If a shell cannot share files, it uses the link path already built; do not change native code in this task — report it to the owner as a possible follow-up for the next app version.
- [ ] **Step 6:** Full test run as in Task 5 Step 6. Bump SW. Commit.

---

### Task 7: The public year page

**Files:**
- Create: `supabase/functions/share-recap/year.ts`, golden files `supabase/functions/share-recap/golden/year.html`, `year-private.html`
- Modify: `supabase/functions/share-recap/lib.ts`, `index.ts`, `lib.test.ts`, `supabase/functions/_shared/share-strings.ts`, `scripts/smoke-test-functions.js`

**Interfaces:**
- Consumes: `YearRecap` type from `../build-year-recap/lib.ts`; `htmlPage`, `esc`, `initials` from `./lib.ts`; `pageLang`; page tokens from `_shared/page-tokens.ts`.
- Produces:

```ts
export function isYearPeriod(m: string | null | undefined): boolean;                 // exactly four digits
export function renderYearPage(d: { recap: YearRecap; typeShare: number; canonicalUrl: string; imageUrl: string; signupUrl: string }, lang?: Lang): string;
export function generateYearSvg(recap: YearRecap, typeShare: number, lang?: Lang): string;   // 1200 × 630 link preview
```

- `isValidPeriod` also accepts a year. In `index.ts`, when the resolved period is a year: a token is required (no `?u=` path for years); load the member's `year_recaps` row and `year_recap_meta`; if there is no row, not `eligible`, or the meta is not `live`, return the existing "bad" state page; otherwise render. Views are recorded in `recap_share_views` exactly as for months.
- The page reads only `recap.pub`, `recap.displayName`, `recap.type` and the type share. It shows the summary (same content as the picture), then the `pub.slides` in order as short sections, then one button "Make yours" linking to `signupUrl` = `https://wrotate.com/?utm_source=year_recap&utm_campaign=2026`.
- Text for the page and the seven type names and why-lines go in `_shared/share-strings.ts` in all seven languages; English output is pinned by the golden files.

- [ ] **Step 1:** Read `renderRecapPage`, `generateRecapSvg` and `lib.test.ts` to see how the monthly page is built and how golden files are compared and regenerated.
- [ ] **Step 2:** Write failing tests: `isYearPeriod`; `renderYearPage` equals `golden/year.html` for a full fixture; for the all-private fixture it equals `golden/year-private.html` and contains no watch name from the fixture; the page HTML contains no `@`, no price, and not the fan's name; `generateYearSvg` is well-formed and contains the type name.
- [ ] **Step 3:** Implement `year.ts`, wire `index.ts`, add the strings. Generate the golden files once, read them, then lock them.
- [ ] **Step 4:** Check how a visit with `utm_source` is recorded today (`trackVisit` in `index.html` and the `page_visits` columns). If `utm_source` is already stored, nothing to do; if not, record `year_recap` in the existing referrer or source field the same way other sources are, with no schema change.
- [ ] **Step 5:** `npm run test:functions`. Add a smoke check: `share-recap?t=<nonsense 32 hex>` returns the bad-state page with status 200 or 404 as the monthly path does. Deploy `share-recap`; `npm run test:smoke`. Commit.

---

### Task 8: Feed card and Stats entry

**Files:**
- Modify: `index.html`, `wrotate_test.js`, `sw.js`
- Test: `tests/year-recap.test.js`, `tests/promo-eligible.test.js`

**Interfaces:**
- Consumes: `PROMO_ACTIONS`, the promo eligibility function tested by `tests/promo-eligible.test.js`, `openYearRecap(source)`, `_yearRecap`.
- Produces: promo action key `open_year_recap` → `openYearRecap('card')`. A slot whose `cta_action` is `open_year_recap` is eligible only when `_yearRecap` is loaded; this rule lives in the existing eligibility function as one more context field, `hasYearRecap`.

- The feed card is an ordinary promo slot (`variant` 'classic' or 'band', the implementer picks the one that reads best), so the Admin composer, the dismiss rules, the impression counting and the automatic translation all apply unchanged. Seed it as a **draft** by SQL: eyebrow "2026", heading "Your 2026 on the wrist", body "Your year in watches is ready. You can also find it any time in Stats.", CTA "See your year", `cta_action = 'open_year_recap'`, `ends_at = '2027-01-11'`, audience everyone. It stays a draft until Task 10.
- Stats: directly above `#year-in-review`, a row shown only when `_yearRecap` is loaded: text "Your 2026 on the wrist" and a `.btn btn-primary btn-sm` "Play" that calls `openYearRecap('stats')`. No end date.

- [ ] **Step 1:** Write failing tests: eligibility is false for an `open_year_recap` slot when `hasYearRecap` is false and true when it is true; other slots are unaffected by the field.
- [ ] **Step 2:** Implement the action, the context field, and the Stats row. Tests pass.
- [ ] **Step 3:** Add to the e2e spec: with the mock recap present, the Stats row appears and "Play" opens the story even though it was already seen.
- [ ] **Step 4:** Seed the draft slot (`npx supabase db query --linked` with the insert; check the `promo_slots` column list first). Confirm it shows in Admin → Broadcast's promo list as a draft and is not served.
- [ ] **Step 5:** Full test run. Bump SW. Commit.

---

### Task 9: Languages, Help, What's New, and the owner's look

**Files:**
- Modify: `index.html`, `i18n/*.js` (through the extractor in `docs/i18n.md`), `sw.js`

- [ ] **Step 1:** Run the i18n extraction and build described in `docs/i18n.md` so every new `tx()` string and static label has an entry in all six non-English dictionaries. `npm test` (the i18n tests fail on a missing key).
- [ ] **Step 2:** Add a Help entry "Year on the Wrist" beside "Year in Review": what it is, that it counts up to the day before it launched, that slides appear only when there is something to show, that Share sends a picture and a link anyone can open, that private watches are never named or pictured there, and that it stays in Stats. Add a What's New entry above the `data-i18n-skip` block. Both are written now and ship with the code; they describe a feature members cannot see until Task 10, so place the What's New entry behind the same `_yearRecap` check.
- [ ] **Step 3:** Build rows for the two test accounts only: call `build-year-recap` with `only: [<the two test uuids>]`, `cutoff` = today. If a test account is not eligible, add private wear logs and readings to it (test-owned data only) until it is, then delete its row and rebuild. Insert the `year_recap_meta` row for 2026 with that cutoff, `live = false`, and placeholder `type_shares` / `community` taken from the Task 4 dry run.
- [ ] **Step 4:** On the local dev server (`http://ozgurs-mac-mini-4.local:3000`), signed in as a test account with the experiment forced on in the Dev tab: walk the whole story in English and one other language, light and dark, at 375 px and desktop width; produce the picture; open the share link signed out. Fix what is off.
- [ ] **Step 5:** Run `scripts/design-system/compare.sh landing` (must be 0) and `compare.sh skew`.
- [ ] **Step 6:** Full test run, each command's exit status checked. Bump SW. Commit and push to `main`. This is safe to deploy: members see nothing while the experiment does not exist and `live` is false.
- [ ] **Step 7:** Hand the owner a short walkthrough: screenshots of every slide kind, the picture, and the public page, from the test account, plus the eligible count and type histogram from Task 4 and the native-share finding from Task 6. **Stop here for the owner's approval and launch date.**

---

### Task 10: Launch (needs the owner's go-ahead)

Rules that hold for every step (final review, 2026-12-05):
- **Experiment assignment is sticky.** A member who logs in while `year_recap` runs below 100% is `control` for good and never gets a recap. The experiment is created and started at **100% only**; never start it lower, never lower it later.
- **Kill is one-way.** `admin_experiment_set_status` has no path from `killed` back to `running`. Kill only to end the feature for good. **The pause switch is `UPDATE year_recap_meta SET live = false WHERE year = 2026;`**: `year_recap_get` then returns null for every member who is not internal, and the public year pages stop serving within their 5-minute cache. `live = true` resumes.
- Internal accounts read their year without the arm (`experiment('year_recap') || _promoIsInternal` in `loadYearRecap`), so Step 4 works before Step 5, on web and in both shells.

- [ ] **Step 0 (pre-switch checks):**
  - Apply `sql/2026-12-07-year-recap-top-brand.sql` (community top brand grouped ignoring case) before Step 3: the community numbers are frozen once written.
  - Redeploy `build-year-recap` and `share-recap` with `--no-verify-jwt` after the final fix wave, then `npm run test:smoke`.
  - Confirm `promo_slots.translations` on the draft year slot (`cta_action = 'open_year_recap'`) has all six languages (es, it, fr, tr, de, pt).
  - Confirm the not-live path for a member who is not internal: `select set_config('request.jwt.claims', '{"sub":"<a random non-internal uuid>"}', true); select year_recap_get(2026);` returns null while `live = false`.
- [ ] **Step 1:** Remove the UAT state: delete the two test rows from `year_recaps` and the 2026 row from `year_recap_meta`. These deletes run **as postgres through `npx supabase db query --linked`**: `service_role` has no DELETE on either table (by design; rows are frozen). On every test device clear the localStorage key `wr_year_recap_seen_2026_<user id>` (otherwise the takeover will not re-open there), or replay from Stats → Play.
- [ ] **Step 1b (re-tune):** Once the owner has decided how arrivals are counted and that change is deployed: re-run the dry run, re-tune `YT` in `build-year-recap/lib.ts` (and redeploy), and recount eligible. No type may come out at 0% or above about a third of eligible members. This must happen before Step 2: rows are frozen once built.
- [ ] **Step 2:** On launch morning set the cutoff to yesterday. **First** insert `year_recap_meta (year, cutoff)` for 2026: a real (not dry-run) `build-year-recap` call answers 400 unless that row exists with the same `cutoff` it is given (`finalize` counts the community up to `year_recap_meta.cutoff`, so the two must agree). Then run `build-year-recap` without `dry_run`, with that same `cutoff`, over all members in pages of 40, one second apart, looping on `next`. Confirm the row count equals the sum of `processed` for members with any data and that no call returned an error.
- [ ] **Step 3:** `SELECT year_recap_finalize(2026);` Read back `type_shares` (sums to 100) and `community`.
- [ ] **Step 4:** As a test account (internal, so `year_recap_get` already answers and the page needs no arm): play the real story end to end on web, in the iOS app and in the Android app; share; open the link signed out. Device checks:
  - iOS: `navigator.canShare({ files })` is true and the share sheet gets the picture and the link.
  - The hero photo is drawn on the canvas in Safari and in WKWebView (storage CORS).
  - The summary slide in German and Turkish at 375x667: nothing cut, nothing scrolls.
- [ ] **Step 5:** Switch on, in this order: `UPDATE year_recap_meta SET live = true WHERE year = 2026;` then create the experiment `year_recap` in Admin → Experiments **at 100%** and Start (see the rules above: never lower); then set the feed-card slot from draft to active.
- [ ] **Step 6:** Within the hour and again next morning, read: `feature_events` counts for `year_recap_open`, `year_recap_done`, `year_recap_late` (the takeover missed its 4-second deadline) and `year_recap_share` by `how`. **Count sharers from the `year_recap_share` event**, not from `recap_shares` rows: a `recap_shares` row with `period = '2026'` is minted when the story opens, whether or not the member shares. Also read human rows in `recap_share_views` for those tokens and visits with the `year_recap` source. Report them to the owner. To pause, use `live = false` (above); Kill only ends it for good.
- [ ] **Step 7:** Update `CLAUDE.md` with a short "Year recap" note (tables, the build and finalize steps, the pause switch `live = false` and that Kill is one-way, that rows are frozen) and add the January 11 follow-up to `TODO.md`: remove the takeover check for 2026 and the `experiment('year_recap')` branch (with the internal-account bypass beside it), keep the Stats entry; reword the Help entry (it says the story opens by itself, which stops after 2027-01-10); and drop the typed "2026" in the Stats row title (`#year-recap-entry`; use `yearRecapTitle(YEAR_RECAP_YEAR)`).
