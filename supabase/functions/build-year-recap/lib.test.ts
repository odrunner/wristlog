import { assertEquals } from "jsr:@std/assert";
import { buildCutoffError, CARD, computeSlides, computeYearRecap, kudosLogIds, PAGE, parseBuildRequest, pickType, tallyKudos, YR, YT } from "./lib.ts";
import type { Slide, YearInput } from "./lib.ts";

type Log = YearInput["logs"][number];
type Watch = YearInput["watches"][number];
type Reading = YearInput["readings"][number];

const W = (id: string, brand = "Brand " + id.toUpperCase(), extra: Partial<Watch> = {}): Watch => ({
  id, brand, name: "Model " + id, image: null, watch_privacy: null, created_at: "2024-06-01T12:00:00Z", purchase_date: null, ...extra,
});
let logSeq = 0;
const L = (watch_id: string | null, date: string, extra: Partial<Log> = {}): Log => ({
  id: "l" + (++logSeq), watch_id, date, use_case: "work", visibility: "private", photo_url: null, moderation_status: null, ...extra,
});
const R = (watch_id: string, rate: number | null, created_at: string, tick_count: number | null = 100): Reading => ({
  watch_id, rate, created_at, tick_count,
});

// "YYYY-MM-DD" n days after 2026-01-01.
function day(n: number, from = "2026-01-01"): string {
  const d = new Date(from + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// A member. `wears: { a: 7, b: 2 }` gives watch a seven wears and b two, every
// wear on its own day, one after another from January 1. Readings may be full
// rows or `[watchId, rate]` pairs, one day apart from March 1 in the order
// given. Watches named in `wears` or `readings` exist unless `watches` is
// given; `privateIds` marks some of those private. Extra logs go on top.
function mk(o: {
  wears?: Record<string, number>;
  watches?: Watch[];
  privateIds?: string[];
  logs?: Log[];
  readings?: (Reading | [string, number | null])[];
  likesByLog?: Record<string, number>;
  kudosGiven?: number;
  topFan?: YearInput["topFan"];
} = {}): YearInput {
  const logs: Log[] = [];
  let n = 0;
  for (const [id, count] of Object.entries(o.wears || {})) {
    for (let i = 0; i < count; i++) logs.push(L(id, day(n++)));
  }
  const readings = (o.readings || []).map((r, i) =>
    Array.isArray(r) ? R(r[0], r[1], day(i, "2026-03-01") + "T10:00:00Z") : r
  );
  const ids = [...new Set([...Object.keys(o.wears || {}), ...readings.map((r) => r.watch_id)])];
  const priv = new Set(o.privateIds || []);
  return {
    year: 2026,
    cutoff: "2026-12-11",
    displayName: "Test User",
    collectionVisibility: "public",
    watches: o.watches || ids.map((id) => W(id, undefined, priv.has(id) ? { watch_privacy: "private" } : {})),
    logs: [...logs, ...(o.logs || [])],
    readings,
    likesByLog: o.likesByLog || {},
    kudosGiven: o.kudosGiven || 0,
    topFan: o.topFan ?? null,
  };
}

function slide<K extends Slide["kind"]>(s: Slide[], kind: K): Extract<Slide, { kind: K }> | undefined {
  return s.find((x) => x.kind === kind) as Extract<Slide, { kind: K }> | undefined;
}
const has = (s: Slide[], kind: Slide["kind"]) => s.some((x) => x.kind === kind);

Deno.test("YR holds the starting thresholds", () => {
  assertEquals(YR, {
    MIN_WEARS: 10, MIN_WEARS_DEEP: 20, MIN_TOP_WATCHES: 2, MIN_STREAK: 5, COMEBACK_DAYS: 60,
    MIN_BRAND_WATCHES: 3, MIN_READINGS: 2, MAX_SANE_RATE: 60, MIN_KUDOS: 3, MIN_FAN_KUDOS: 3, MAX_ARRIVALS_SHOWN: 6,
    MIN_ACCURATE_WATCHES: 2, MIN_DAY_OWNER_WEARS: 3,
  });
});

// ── numbers ────────────────────────────────────────────────────────────────

Deno.test("numbers: wears deduped on watch+date, days distinct, watches distinct worn", () => {
  const input = mk({
    wears: { a: 8, b: 2 }, // ten wears on ten days
    watches: [W("a"), W("b"), W("c")], // c owned, never worn
    logs: [
      L("a", day(0), { use_case: "casual" }), // a again on day 0: same wear
      L("b", day(0)), // b on day 0: a new wear, not a new day
    ],
  });
  assertEquals(slide(computeSlides(input), "numbers"), { kind: "numbers", wears: 11, days: 10, watches: 2 });
});

Deno.test("numbers: absent under ten wears", () => {
  assertEquals(computeSlides(mk({ wears: { a: 9 } })).some((x) => x.kind === "numbers"), false);
  assertEquals(has(computeSlides(mk({ wears: { a: 10 } })), "numbers"), true);
});

// ── the rules every slide shares ───────────────────────────────────────────

Deno.test("a measurement log and a no_watch log are never wears", () => {
  const input = mk({
    wears: { a: 9 },
    logs: [L("a", day(100), { use_case: "measurement" }), L(null, day(101), { use_case: "no_watch" })],
  });
  assertEquals(has(computeSlides(input), "numbers"), false);
});

Deno.test("a log before the year or after the cutoff is ignored for counts", () => {
  const input = mk({
    wears: { a: 9 },
    logs: [L("a", "2025-12-31"), L("a", "2026-12-12"), L("a", "2027-01-05")],
  });
  assertEquals(has(computeSlides(input), "numbers"), false);
  // The two bounds themselves count.
  const edges = mk({ wears: { a: 8 }, logs: [L("a", "2026-12-11"), L("a", "2026-12-10")] });
  assertEquals(slide(computeSlides(edges), "numbers")?.wears, 10);
});

Deno.test("a log for a watch not in watches is ignored", () => {
  const input = mk({ wears: { a: 9 }, logs: [L("gone", day(200))] });
  assertEquals(has(computeSlides(input), "numbers"), false);
});

// ── top ────────────────────────────────────────────────────────────────────

Deno.test("top: needs two watches, orders by days then id", () => {
  const s = computeSlides(mk({ wears: { a: 7, b: 7, c: 2 } }));
  const top = s.find((x) => x.kind === "top")!;
  assertEquals((top as Extract<Slide, { kind: "top" }>).top.map((t) => [t.watch.id, t.days]), [["a", 7], ["b", 7], [
    "c",
    2,
  ]]);
});

Deno.test("top: at most three, absent with one watch or under ten wears", () => {
  const four = slide(computeSlides(mk({ wears: { d: 2, c: 3, b: 4, a: 5 } })), "top")!;
  assertEquals(four.top.map((t) => t.watch.id), ["a", "b", "c"]);
  assertEquals(four.top[0].watch, { id: "a", brand: "Brand A", name: "Model a", image: null, private: false });
  assertEquals(has(computeSlides(mk({ wears: { a: 12 } })), "top"), false);
  assertEquals(has(computeSlides(mk({ wears: { a: 5, b: 4 } })), "top"), false);
});

Deno.test("top: a private watch is marked private", () => {
  const input = mk({ wears: { a: 6, b: 4 }, watches: [W("a", "X", { watch_privacy: "private" }), W("b")] });
  assertEquals(slide(computeSlides(input), "top")!.top[0].watch.private, true);
});

// ── day ────────────────────────────────────────────────────────────────────

// 2026-01-07 is a Wednesday (dow 3); 2026-01-01 a Thursday (dow 4).
const WED = (k: number) => day(7 * k, "2026-01-07");

Deno.test("day: one weekday strictly ahead earns the slide; a watch owns it at three wears and double its share", () => {
  // 20 wears on 20 consecutive days from Thursday Jan 1: every weekday three
  // times except Wednesday, twice. Four more Wednesdays on watch w put
  // Wednesday ahead at 6, and w has 4 of those 6 (67%) against 4 of 24 overall.
  const input = mk({
    wears: { a: 10, b: 10 },
    watches: [W("a"), W("b"), W("w")],
    logs: [L("w", WED(10)), L("w", WED(11)), L("w", WED(12)), L("w", WED(13))],
  });
  assertEquals(slide(computeSlides(input), "day"), {
    kind: "day",
    dow: 3,
    wears: 6,
    watch: { id: "w", brand: "Brand W", name: "Model w", image: null, private: false },
  });
});

Deno.test("day: two wears on the leading weekday do not own it", () => {
  // Wednesday leads at 4; w has 2 of them (50% against 2 of 22 overall).
  const input = mk({ wears: { a: 10, b: 10 }, watches: [W("a"), W("b"), W("w")], logs: [L("w", WED(10)), L("w", WED(11))] });
  const d = slide(computeSlides(input), "day")!;
  assertEquals([d.dow, d.wears, d.watch], [3, 4, null]);
});

Deno.test("day: three wears there but under double the overall share own nothing", () => {
  // Wednesday leads at 5; w has 3 of them (60%), but w is also worn once on
  // each other weekday of the week of April 13, so its overall share is 9 of
  // 29 (31%), and 60% is under double that.
  const others = [0, 1, 3, 4, 5, 6].map((i) => L("w", day(i, "2026-04-13")));
  const input = mk({
    wears: { a: 10, b: 10 },
    watches: [W("a"), W("b"), W("w")],
    logs: [L("w", WED(10)), L("w", WED(11)), L("w", WED(12)), ...others],
  });
  const d = slide(computeSlides(input), "day")!;
  assertEquals([d.dow, d.wears, d.watch], [3, 5, null]);
  // One watch alone is never double its own share.
  const solo = slide(computeSlides(mk({ wears: { a: 20 }, logs: [L("a", WED(10)), L("a", WED(11))] })), "day")!;
  assertEquals([solo.dow, solo.wears, solo.watch], [3, 4, null]);
});

Deno.test("day: a tie for the leading weekday means no slide; under twenty wears no slide", () => {
  // 21 consecutive days: every weekday exactly three times.
  assertEquals(has(computeSlides(mk({ wears: { a: 11, b: 10 } })), "day"), false);
  // 19 wears, Thursday ahead at 3 against Wednesday's 2, but too few wears.
  assertEquals(has(computeSlides(mk({ wears: { a: 10, b: 9 } })), "day"), false);
});

// ── month ──────────────────────────────────────────────────────────────────

Deno.test("month: busiest month by deduped wears, ties to the earlier month", () => {
  const logs = [
    ...Array.from({ length: 10 }, (_, i) => L("a", day(i * 2, "2026-03-01"))), // March: 10
    ...Array.from({ length: 10 }, (_, i) => L("b", day(i * 2, "2026-07-01"))), // July: 10
    L("b", day(0, "2026-07-01")), // July duplicate: still 10
  ];
  const m = slide(computeSlides(mk({ watches: [W("a"), W("b")], logs })), "month")!;
  assertEquals([m.month, m.wears], [3, 10]);
  const more = mk({ watches: [W("a"), W("b")], logs: [...logs, L("a", "2026-07-30")] });
  assertEquals([slide(computeSlides(more), "month")!.month, slide(computeSlides(more), "month")!.wears], [7, 11]);
  // Under twenty wears there is no month slide.
  assertEquals(has(computeSlides(mk({ wears: { a: 19 } })), "month"), false);
});

Deno.test("month: streak needs five consecutive logged days", () => {
  // Every other day: no streak at all.
  const sparse = mk({ watches: [W("a")], logs: Array.from({ length: 20 }, (_, i) => L("a", day(i * 2, "2026-02-01"))) });
  assertEquals(slide(computeSlides(sparse), "month")!.streak, null);
  // Four in a row is not enough; five is, and the longest run wins.
  const runs = mk({
    watches: [W("a"), W("b")],
    logs: [
      ...Array.from({ length: 12 }, (_, i) => L("a", day(i * 2, "2026-02-01"))),
      ...Array.from({ length: 4 }, (_, i) => L("a", day(i, "2026-05-01"))),
      ...Array.from({ length: 5 }, (_, i) => L("a", day(i, "2026-06-10"))),
      L("b", "2026-06-12"), // two watches on one day: one logged day
    ],
  });
  assertEquals(slide(computeSlides(runs), "month")!.streak, { days: 5, start: "2026-06-10", end: "2026-06-14" });
  const four = mk({
    watches: [W("a")],
    logs: [
      ...Array.from({ length: 16 }, (_, i) => L("a", day(i * 2, "2026-02-01"))),
      ...Array.from({ length: 4 }, (_, i) => L("a", day(i, "2026-05-01"))),
    ],
  });
  assertEquals(slide(computeSlides(four), "month")!.streak, null);
});

Deno.test("month: streak is cut at the year start and at the cutoff", () => {
  const input = mk({
    watches: [W("a")],
    logs: [
      ...Array.from({ length: 11 }, (_, i) => L("a", day(i, "2025-12-25"))), // Dec 25 to Jan 4
      ...Array.from({ length: 6 }, (_, i) => L("a", day(i, "2026-03-01"))), // Mar 1-6
      ...Array.from({ length: 10 }, (_, i) => L("a", day(i, "2026-12-07"))), // Dec 7-16, cutoff Dec 11
      ...Array.from({ length: 10 }, (_, i) => L("a", day(i * 2, "2026-08-01"))), // filler
    ],
  });
  // The year start cuts the first run to 4 days (Jan 1-4), the cutoff the last
  // to 5 (Dec 7-11); March's 6 is the longest that remains.
  const m = slide(computeSlides(input), "month")!;
  assertEquals(m.streak, { days: 6, start: "2026-03-01", end: "2026-03-06" });
  const tail = mk({
    watches: [W("a")],
    logs: [
      ...Array.from({ length: 10 }, (_, i) => L("a", day(i, "2026-12-07"))),
      ...Array.from({ length: 15 }, (_, i) => L("a", day(i * 2, "2026-08-01"))),
    ],
  });
  assertEquals(slide(computeSlides(tail), "month")!.streak, { days: 5, start: "2026-12-07", end: "2026-12-11" });
});

// ── comeback ───────────────────────────────────────────────────────────────

Deno.test("comeback: a wear 60+ days after the previous one, which may be in 2025", () => {
  const input = mk({
    watches: [W("a"), W("b"), W("c")],
    logs: [
      L("a", "2025-10-01"), L("a", "2026-02-01"), // 123 days
      L("b", "2025-12-01"), L("b", "2026-01-30"), // 60 days: earned, but shorter
      L("c", "2026-01-15"), // never worn before: not a comeback
    ],
  });
  assertEquals(slide(computeSlides(input), "comeback"), {
    kind: "comeback",
    watch: { id: "a", brand: "Brand A", name: "Model a", image: null, private: false },
    gapDays: 123,
  });
});

Deno.test("comeback: a gap inside the year counts; one wholly before the year does not", () => {
  const input = mk({
    watches: [W("a"), W("b")],
    logs: [
      L("a", "2025-12-20"), L("a", "2026-01-05"), L("a", "2026-02-01"), L("a", "2026-08-01"), // Feb to Aug: 181 days
      L("b", "2024-01-01"), L("b", "2025-06-01"), // 517 days, all before the year
      L("b", "2025-12-01"), L("b", "2026-01-10"), // b's only return in the year: 40 days
    ],
  });
  assertEquals(slide(computeSlides(input), "comeback"), {
    kind: "comeback",
    watch: { id: "a", brand: "Brand A", name: "Model a", image: null, private: false },
    gapDays: 181,
  });
});

Deno.test("comeback: 59 days is not a comeback; 60 is", () => {
  const at = (prev: string) => computeSlides(mk({ watches: [W("a")], logs: [L("a", prev), L("a", "2026-01-30")] }));
  assertEquals(has(at("2025-12-02"), "comeback"), false);
  assertEquals(slide(at("2025-12-01"), "comeback")?.gapDays, 60);
});

Deno.test("comeback: measurement logs, unowned watches and a return after the cutoff do not count", () => {
  const input = mk({
    watches: [W("a"), W("b")],
    logs: [
      L("a", "2025-01-01"), L("a", "2025-12-20", { use_case: "measurement" }), L("a", "2026-01-10"), // 374 days
      L("b", "2025-01-01"), L("b", "2026-12-20"), // returns after the cutoff
      L("gone", "2024-01-01"), L("gone", "2026-06-01"),
    ],
  });
  assertEquals(slide(computeSlides(input), "comeback")?.watch.id, "a");
  assertEquals(slide(computeSlides(input), "comeback")?.gapDays, 374);
});

Deno.test("comeback: an equal gap goes to the lower watch id", () => {
  const input = mk({
    watches: [W("b"), W("a")],
    logs: [L("b", "2025-10-01"), L("b", "2026-01-01"), L("a", "2025-10-02"), L("a", "2026-01-02")],
  });
  assertEquals(slide(computeSlides(input), "comeback")?.watch.id, "a");
});

// ── arrivals ───────────────────────────────────────────────────────────────

Deno.test("arrivals: counts every watch added in the year, shows the first six by created_at", () => {
  const added = (id: string, at: string) => W(id, "B", { created_at: at });
  const input = mk({
    watches: [
      added("old", "2025-12-31T23:59:59Z"),
      added("late", "2026-12-12T00:00:00Z"), // after the cutoff
      added("g", "2026-07-01T00:00:00Z"),
      added("b", "2026-02-01T00:00:00Z"),
      added("a", "2026-01-01T00:00:00Z"),
      added("f", "2026-06-01T00:00:00Z"),
      added("c", "2026-03-01T00:00:00Z"),
      added("e", "2026-05-01T00:00:00Z"),
      added("d", "2026-04-01T00:00:00Z"),
      added("edge", "2026-12-11T23:59:59Z"), // the cutoff day counts
    ],
  });
  const a = slide(computeSlides(input), "arrivals")!;
  assertEquals(a.count, 8);
  assertEquals(a.watches.map((w) => w.id), ["a", "b", "c", "d", "e", "f"]);
  assertEquals(has(computeSlides(mk({ watches: [added("old", "2025-06-01T00:00:00Z")] })), "arrivals"), false);
});

Deno.test("arrivals: a watch bought before the year is not counted as added; no, empty, bad, in-year or later dates are", () => {
  const at = "2026-03-01T00:00:00Z";
  const input = mk({
    watches: [
      W("before", "B", { created_at: at, purchase_date: "2025-12-31" }),
      W("long", "B", { created_at: at, purchase_date: "1998-05-20" }),
      W("none", "B", { created_at: at, purchase_date: null }),
      W("empty", "B", { created_at: at, purchase_date: "" }),
      W("bad", "B", { created_at: at, purchase_date: "2025-02-30" }),
      W("text", "B", { created_at: at, purchase_date: "last spring" }),
      W("first", "B", { created_at: at, purchase_date: "2026-01-01" }),
      W("later", "B", { created_at: at, purchase_date: "2027-02-01" }),
    ],
  });
  const a = slide(computeSlides(input), "arrivals")!;
  assertEquals(a.count, 6);
  assertEquals(a.watches.map((w) => w.id).sort(), ["bad", "empty", "first", "later", "none", "text"]);
  // Only watches bought before the year: no arrivals slide at all.
  const old = mk({ watches: [W("before", "B", { created_at: at, purchase_date: "2025-12-31" })] });
  assertEquals(has(computeSlides(old), "arrivals"), false);
  assertEquals(computeYearRecap(old).pub.slides.some((s) => s.kind === "arrivals"), false);
});

// ── brands ─────────────────────────────────────────────────────────────────

Deno.test("brands: by wears when there are ten, share rounded", () => {
  const input = mk({
    wears: { a: 4, b: 3, c: 3, d: 2 }, // Omega 4+3 = 7 of 12 = 58.3%
    watches: [W("a", "Omega"), W("b", "Omega"), W("c", "Rolex"), W("d", "Seiko")],
  });
  assertEquals(slide(computeSlides(input), "brands"), { kind: "brands", brand: "Omega", share: 58, basis: "wears" });
});

Deno.test("brands: by collection under ten wears; ties go to the alphabetically first brand", () => {
  const input = mk({
    wears: { a: 5 },
    watches: [W("a", "Tudor"), W("b", "Tudor"), W("c", "Omega"), W("d", "Omega"), W("e", "Seiko"), W("f", "")],
  });
  // Tudor and Omega tie at 2 of 6 owned (33%); Omega comes first.
  assertEquals(slide(computeSlides(input), "brands"), { kind: "brands", brand: "Omega", share: 33, basis: "collection" });
});

Deno.test("brands: a watch with no brand is ignored; under three watches there is no slide", () => {
  const input = mk({ wears: { a: 8, b: 1, c: 1 }, watches: [W("a", ""), W("b", "Seiko"), W("c", "Rolex")] });
  // a's eight wears belong to no brand; Rolex and Seiko tie at 1 of 10.
  assertEquals(slide(computeSlides(input), "brands"), { kind: "brands", brand: "Rolex", share: 10, basis: "wears" });
  assertEquals(has(computeSlides(mk({ wears: { a: 10, b: 2 } })), "brands"), false);
});

// ── bench ──────────────────────────────────────────────────────────────────

Deno.test("bench: readings, watches measured, ticks with nulls as 0", () => {
  const input = mk({
    watches: [W("a"), W("b")],
    readings: [
      R("a", 2, "2026-03-01T10:00:00Z", 300),
      R("a", 75, "2026-03-02T10:00:00Z", null), // counted, never quoted
      R("b", null, "2026-04-01T10:00:00Z", 120),
      R("a", 1, "2025-12-31T23:00:00Z", 999), // before the year
      R("a", 1, "2026-12-12T00:00:00Z", 999), // after the cutoff
      R("gone", 1, "2026-05-01T00:00:00Z", 999), // not owned
    ],
  });
  assertEquals(slide(computeSlides(input), "bench"), { kind: "bench", readings: 3, watches: 2, ticks: 420 });
  assertEquals(has(computeSlides(mk({ watches: [W("a")], readings: [R("a", 1, "2026-03-01T00:00:00Z")] })), "bench"), false);
});

// ── accurate ───────────────────────────────────────────────────────────────

Deno.test("accurate: each watch speaks through its latest sane reading; smallest |rate| wins", () => {
  const input = mk({
    watches: [W("a"), W("b"), W("c")],
    readings: [
      R("a", 0.5, "2026-03-01T10:00:00Z"), // a's earlier reading
      R("a", -4, "2026-05-01T10:00:00Z"), // a's latest sane reading
      R("a", 75, "2026-06-01T10:00:00Z"), // later but not sane
      R("b", -3, "2026-04-01T10:00:00Z"),
      R("c", 60, "2026-04-01T10:00:00Z"), // sane at the limit
    ],
  });
  assertEquals(slide(computeSlides(input), "accurate"), {
    kind: "accurate",
    watch: { id: "b", brand: "Brand B", name: "Model b", image: null, private: false },
    rate: -3,
  });
});

Deno.test("accurate: a reading of rate 75 raises bench.readings but can never be accurate", () => {
  const input = mk({
    watches: [W("a"), W("b")],
    readings: [R("a", 75, "2026-03-01T10:00:00Z"), R("b", 5, "2026-03-02T10:00:00Z")],
  });
  const s = computeSlides(input);
  assertEquals(slide(s, "bench")?.readings, 2);
  assertEquals(has(s, "accurate"), false, "only one watch has a believable reading");
  const neg = computeSlides(mk({
    watches: [W("a"), W("b"), W("c")],
    readings: [R("a", -75, "2026-03-01T10:00:00Z"), R("b", 5, "2026-03-02T10:00:00Z"), R("c", 9, "2026-03-02T10:00:00Z")],
  }));
  assertEquals(slide(neg, "accurate")?.watch.id, "b");
});

Deno.test("accurate: an equal |rate| goes to the lower watch id", () => {
  const input = mk({
    watches: [W("b"), W("a")],
    readings: [R("b", 2, "2026-03-01T10:00:00Z"), R("a", -2, "2026-03-01T10:00:00Z")],
  });
  assertEquals(slide(computeSlides(input), "accurate"), {
    kind: "accurate",
    watch: { id: "a", brand: "Brand A", name: "Model a", image: null, private: false },
    rate: -2,
  });
});

// ── kudos ──────────────────────────────────────────────────────────────────

Deno.test("kudos: received is the sum, post is the most-liked wear log, ties to the later date", () => {
  const early = L("a", "2026-02-01", { visibility: "public", photo_url: "https://x/early.jpg" });
  const late = L("a", "2026-05-01", { visibility: "followers", photo_url: "https://x/late.jpg" });
  const meas = L("a", "2026-06-01", { use_case: "measurement", visibility: "public" });
  const input = mk({
    watches: [W("a")],
    logs: [early, late, meas],
    likesByLog: { [early.id]: 4, [late.id]: 4, [meas.id]: 9 },
    kudosGiven: 7,
  });
  assertEquals(slide(computeSlides(input), "kudos"), {
    kind: "kudos",
    received: 17,
    given: 7,
    post: {
      logId: late.id,
      watch: { id: "a", brand: "Brand A", name: "Model a", image: null, private: false },
      likes: 4,
      photoUrl: "https://x/late.jpg",
      public: false,
    },
  });
});

Deno.test("kudos: public is visibility === 'public'; under three received there is no slide", () => {
  const log = L("a", "2026-02-01", { visibility: "public" });
  const s = computeSlides(mk({ watches: [W("a")], logs: [log], likesByLog: { [log.id]: 3 } }));
  assertEquals(slide(s, "kudos")?.post?.public, true);
  assertEquals(slide(s, "kudos")?.post?.photoUrl, null);
  assertEquals(has(computeSlides(mk({ watches: [W("a")], logs: [log], likesByLog: { [log.id]: 2 } })), "kudos"), false);
});

Deno.test("kudos: no post when no liked wear log of the year remains", () => {
  const meas = L("a", "2026-06-01", { use_case: "measurement" });
  const gone = L("gone", "2026-06-02");
  const s = computeSlides(mk({ watches: [W("a")], logs: [meas, gone], likesByLog: { [meas.id]: 2, [gone.id]: 2 } }));
  assertEquals(slide(s, "kudos"), { kind: "kudos", received: 4, given: 0, post: null });
});

// A moderated post is never served (share-post: visibility public AND
// moderation_status null), so it is never the most-liked post; its kudos are
// still the member's.
Deno.test("kudos: a moderated post is never the post, its kudos still count", () => {
  const flagged = L("a", "2026-03-01", { visibility: "public", photo_url: "https://x/flagged.jpg", moderation_status: "hidden" });
  const plain = L("a", "2026-02-01", { visibility: "public", photo_url: "https://x/plain.jpg" });
  const input = mk({ watches: [W("a")], logs: [flagged, plain], likesByLog: { [flagged.id]: 9, [plain.id]: 2 } });
  const s = slide(computeSlides(input), "kudos");
  assertEquals(s?.received, 11);
  assertEquals(s?.post?.logId, plain.id);
  assertEquals(s?.post?.likes, 2);
  const pub = computeYearRecap(input).pub.slides.find((x) => x.kind === "kudos") as Extract<Slide, { kind: "kudos" }>;
  assertEquals(pub.post?.photoUrl, "https://x/plain.jpg");
  assertEquals(JSON.stringify(computeYearRecap(input)).includes("flagged.jpg"), false);
});

Deno.test("kudos: when the only liked post is moderated there is no post, and the slide stays", () => {
  const flagged = L("a", "2026-03-01", { visibility: "public", photo_url: "https://x/flagged.jpg", moderation_status: "pending" });
  const s = slide(computeSlides(mk({ watches: [W("a")], logs: [flagged], likesByLog: { [flagged.id]: 5 } })), "kudos");
  assertEquals(s, { kind: "kudos", received: 5, given: 0, post: null });
});

// ── fan ────────────────────────────────────────────────────────────────────

Deno.test("fan: passes the top fan through at three kudos", () => {
  const fan = { name: "Ana", avatar: "https://x/a.jpg", kudos: 3 };
  assertEquals(slide(computeSlides(mk({ topFan: fan })), "fan"), { kind: "fan", ...fan });
  assertEquals(has(computeSlides(mk({ topFan: { ...fan, kudos: 2 } })), "fan"), false);
  assertEquals(has(computeSlides(mk({ topFan: null })), "fan"), false);
});

// ── order ──────────────────────────────────────────────────────────────────

Deno.test("slides come out in the table's order", () => {
  const added = W("n", "Omega", { created_at: "2026-03-01T00:00:00Z" });
  const liked = L("a", "2026-11-01");
  const input = mk({
    wears: { a: 15, b: 10 },
    watches: [W("a", "Omega"), W("b", "Rolex"), added],
    logs: [
      liked, L("b", "2025-01-01"), L("a", "2026-01-01"), // b's first 2026 wear is day 15
      L("a", WED(10)), L("a", WED(11)), L("a", WED(12)), L("a", WED(13)),
    ],
    readings: [R("a", 3, "2026-03-01T00:00:00Z"), R("b", 4, "2026-03-01T00:00:00Z")],
    likesByLog: { [liked.id]: 5 },
    topFan: { name: "Ana", avatar: null, kudos: 4 },
  });
  assertEquals(computeSlides(input).map((s) => s.kind), [
    "numbers", "top", "day", "month", "comeback", "arrivals", "brands", "bench", "accurate", "kudos", "fan",
  ]);
});

Deno.test("brands: brands differing only in case are one brand, shown as the lowest watch id spells it", () => {
  const input = mk({ watches: [W("b", "Omega"), W("a", " OMEGA "), W("c", "Rolex")] });
  assertEquals(slide(computeSlides(input), "brands"), { kind: "brands", brand: "OMEGA", share: 67, basis: "collection" });
  const worn = mk({
    wears: { b: 4, a: 3, c: 5 },
    watches: [W("b", "omega"), W("a", "Omega"), W("c", "Rolex")],
  });
  assertEquals(slide(computeSlides(worn), "brands"), { kind: "brands", brand: "Omega", share: 58, basis: "wears" });
});

// ── type ───────────────────────────────────────────────────────────────────

Deno.test("YT and CARD hold the type ladder's and the card's thresholds", () => {
  assertEquals(YT, {
    DAILY_MIN_DAYS: 60, DAILY_MIN_SHARE: 60,
    LOYALIST_MIN_WEARS: 10, LOYALIST_TOP_SHARE: 50,
    WEEKENDER_MIN_WEARS: 10, WEEKENDER_MIN_SHARE: 60,
    ROTATOR_MIN_WEARS: 20, ROTATOR_MIN_WATCHES: 4, ROTATOR_MAX_TOP_SHARE: 35,
    REGULATOR_MIN_READINGS: 12, REGULATOR_MIN_SPREAD_READINGS: 6, REGULATOR_MIN_SPREAD_WATCHES: 3,
    COLLECTOR_MIN_ARRIVALS: 2,
  });
  assertEquals(CARD, { MAX_NUMBERS: 4, MIN_WEARS: 10, MIN_WATCHES: 2 });
});

// `count` wears of watch a on consecutive days from `from`.
const run = (count: number, from: string) => Array.from({ length: count }, (_, i) => L("a", day(i, from)));

Deno.test("type daily: 60% of the days from the first 2026 wear to the cutoff, both ends counted", () => {
  // Sep 3 to Dec 11 is 100 days; 60 of them worn is exactly 60%.
  assertEquals(pickType(mk({ watches: [W("a")], logs: run(60, "2026-09-03") })), "daily");
  // From Sep 2 it is 101 days, and 60 of 101 is under 60%.
  assertEquals(pickType(mk({ watches: [W("a")], logs: run(60, "2026-09-02") })), "loyalist");
  // A 2025 wear does not move the start.
  assertEquals(pickType(mk({ watches: [W("a")], logs: [L("a", "2025-06-01"), ...run(60, "2026-09-03")] })), "daily");
});

Deno.test("type daily: needs 60 wear days, however dense", () => {
  // Oct 14 to Dec 11 is 59 days, every one worn: 100%, but only 59 days.
  assertEquals(pickType(mk({ watches: [W("a")], logs: run(59, "2026-10-14") })), "loyalist");
  assertEquals(pickType(mk({ watches: [W("a")], logs: run(60, "2026-10-13") })), "daily");
  // Two watches on one day are one wear day.
  const twice = mk({ watches: [W("a"), W("b")], logs: [...run(59, "2026-10-14"), L("b", "2026-10-14")] });
  assertEquals(pickType(twice), "loyalist");
});

Deno.test("type loyalist: the top watch holds more than half, at ten wears", () => {
  assertEquals(pickType(mk({ wears: { a: 50, b: 50 } })), "newcomer");
  assertEquals(pickType(mk({ wears: { a: 51, b: 49 } })), "loyalist");
  assertEquals(pickType(mk({ wears: { a: 9 } })), "newcomer");
  assertEquals(pickType(mk({ wears: { a: 10 } })), "loyalist");
});

// Distinct Saturdays and Sundays from Jan 3, distinct Mondays to Fridays from Jan 5.
const weekendDates = (k: number) => Array.from({ length: k }, (_, i) => day(7 * Math.floor(i / 2) + (i % 2), "2026-01-03"));
const weekdayDates = (k: number) => Array.from({ length: k }, (_, i) => day(7 * Math.floor(i / 5) + (i % 5), "2026-01-05"));
// Dates worn round-robin by watches a, b and c, so no watch holds half.
const spread = (dates: string[]) =>
  mk({ watches: [W("a"), W("b"), W("c")], logs: dates.map((d, i) => L("abc"[i % 3], d)) });

Deno.test("type weekender: Saturday and Sunday hold 60% of ten or more wears", () => {
  assertEquals(pickType(spread([...weekendDates(6), ...weekdayDates(4)])), "weekender");
  // 10 of 17 is 58.8%.
  assertEquals(pickType(spread([...weekendDates(10), ...weekdayDates(7)])), "newcomer");
  // All weekend, but nine wears.
  assertEquals(pickType(spread(weekendDates(9))), "newcomer");
  // A watch worn twice on a Saturday counts once.
  const dup = spread([...weekendDates(5), ...weekdayDates(4)]);
  dup.logs.push(L("a", weekendDates(1)[0]), L("a", weekendDates(1)[0]));
  assertEquals(pickType(dup), "newcomer");
});

Deno.test("type rotator: twenty wears over four watches, top watch at most 35%", () => {
  assertEquals(pickType(mk({ wears: { a: 7, b: 5, c: 4, d: 4 } })), "rotator"); // 35%
  assertEquals(pickType(mk({ wears: { a: 9, b: 6, c: 5, d: 5 } })), "newcomer"); // 36%
  assertEquals(pickType(mk({ wears: { a: 5, b: 5, c: 5, d: 4 } })), "newcomer"); // 19 wears
  assertEquals(pickType(mk({ wears: { a: 7, b: 7, c: 6 } })), "newcomer"); // three watches
});

Deno.test("type regulator: twelve readings, or six across three watches", () => {
  const of = (ids: string[]) => ids.map((id, i): [string, number] => [id, i + 1]);
  assertEquals(pickType(mk({ readings: of(Array(12).fill("a")) })), "regulator");
  assertEquals(pickType(mk({ readings: of(Array(11).fill("a")) })), "newcomer");
  assertEquals(pickType(mk({ readings: of(["a", "a", "a", "a", "b", "c"]) })), "regulator");
  assertEquals(pickType(mk({ readings: of(["a", "a", "a", "b", "c"]) })), "newcomer"); // five across three
  assertEquals(pickType(mk({ readings: of(["a", "a", "a", "b", "b", "b"]) })), "newcomer"); // six across two
  // A reading of an unowned watch, or before the year, does not count.
  const outside = mk({
    watches: [W("a"), W("b")],
    readings: [R("a", 1, "2026-03-01T00:00:00Z"), R("b", 2, "2026-03-02T00:00:00Z"), R("gone", 3, "2026-03-03T00:00:00Z"),
      R("a", 4, "2025-12-31T00:00:00Z")],
  });
  assertEquals(pickType(outside), "newcomer");
});

Deno.test("type collector: two watches added in the year", () => {
  const added = (id: string, at: string) => W(id, "B", { created_at: at });
  const two = [added("a", "2026-02-01T00:00:00Z"), added("b", "2026-12-11T12:00:00Z")];
  assertEquals(pickType(mk({ watches: two })), "collector");
  // One in the year; one after the cutoff and one before the year do not count.
  const late = [two[0], added("c", "2026-12-12T00:00:00Z"), added("d", "2025-12-31T00:00:00Z")];
  assertEquals(pickType(mk({ watches: late })), "newcomer");
});

Deno.test("type collector: a watch bought before the year is not an arrival", () => {
  const two = [
    W("a", "B", { created_at: "2026-02-01T00:00:00Z", purchase_date: "2026-01-20" }),
    W("b", "B", { created_at: "2026-03-01T00:00:00Z", purchase_date: "2019-07-01" }),
  ];
  assertEquals(pickType(mk({ watches: two })), "newcomer");
  assertEquals(pickType(mk({ watches: [two[0], { ...two[1], purchase_date: null }] })), "collector");
});

Deno.test("type: the ladder's first match wins; nothing at all is a newcomer", () => {
  // Loyalist and regulator both match.
  const both = mk({ wears: { a: 10 }, readings: Array.from({ length: 12 }, (_, i): [string, number] => ["a", i + 1]) });
  assertEquals(pickType(both), "loyalist");
  assertEquals(computeYearRecap(both).type, "loyalist");
  assertEquals(pickType(mk()), "newcomer");
});

// ── eligibility ────────────────────────────────────────────────────────────

Deno.test("eligible: false with one slide, true with two", () => {
  const n = W("n", "B", { created_at: "2026-03-01T00:00:00Z" });
  const one = computeYearRecap(mk({ watches: [n] }));
  assertEquals(one.slides.map((s) => s.kind), ["arrivals"]);
  assertEquals(one.eligible, false);
  const two = computeYearRecap(mk({ watches: [n], readings: [R("n", 1, "2026-04-01T00:00:00Z"), R("n", 2, "2026-04-02T00:00:00Z")] }));
  assertEquals(two.slides.map((s) => s.kind), ["arrivals", "bench"]);
  assertEquals(two.eligible, true);
  assertEquals(computeYearRecap(mk()).eligible, false);
});

Deno.test("computeYearRecap carries year, cutoff, display name and the in-app slides", () => {
  const input = mk({ wears: { a: 6, b: 5 } });
  const r = computeYearRecap(input);
  assertEquals([r.year, r.cutoff, r.displayName], [2026, "2026-12-11", "Test User"]);
  assertEquals(r.slides, computeSlides(input));
});

// ── the public view ────────────────────────────────────────────────────────

Deno.test("readings only: short story, hero is the measured watch", () => {
  const r = computeYearRecap(mk({ readings: [["a", 2], ["a", 4], ["b", -1], ["b", 3], ["a", 5]] }));
  assertEquals(r.slides.map((s) => s.kind), ["bench", "accurate"]);
  assertEquals(r.eligible, true);
  assertEquals(r.type, "newcomer"); // five readings are short of a regulator
  assertEquals(r.pub.hero?.id, "b");
  // Fewer than three numbers available: the card holds what there is.
  assertEquals(r.pub.numbers, [{ key: "readings", value: 5 }, { key: "best_rate", value: 3 }]);
});

Deno.test("all watches private: public view names and pictures nothing", () => {
  const r = computeYearRecap(mk({ wears: { a: 12, b: 9 }, privateIds: ["a", "b"] }));
  const text = JSON.stringify(r.pub);
  assertEquals(r.pub.hero, null);
  assertEquals(/"name":"[^"]+"/.test(text), false);
  assertEquals(/"image":"/.test(text), false);
  assertEquals(/"brand":"[^"]+"/.test(text), false);
  assertEquals(/"id":"[^"]+"/.test(text), false);
  assertEquals(r.pub.numbers.length >= 2, true);
  assertEquals(r.pub.numbers, [{ key: "wears", value: 21 }, { key: "watches", value: 2 }, { key: "days", value: 21 }]);
  // Counted in the public view, only unnamed.
  const top = slide(r.pub.slides, "top")!;
  assertEquals(top.top.map((t) => t.days), [12, 9]);
  assertEquals(top.top[0].watch, { id: "", brand: "", name: "", image: null, private: true });
});

Deno.test("followers-only top post: counted, photo withheld in public view", () => {
  const post = L("a", "2026-05-01", { visibility: "followers", photo_url: "https://x/p.jpg" });
  const input = mk({ watches: [W("a"), W("b")], logs: [post], likesByLog: { [post.id]: 5 } });
  const r = computeYearRecap(input);
  const inApp = slide(r.slides, "kudos")!;
  const pub = slide(r.pub.slides, "kudos")!;
  assertEquals(inApp.received, 5);
  assertEquals(pub.received, 5);
  assertEquals(inApp.post?.photoUrl, "https://x/p.jpg");
  assertEquals(pub.post?.photoUrl, null);
  assertEquals(pub.post?.logId, "", "the post cannot be looked up either");
  assertEquals(inApp.post?.logId, post.id);
  assertEquals(pub.post?.likes, 5);
  assertEquals(pub.post?.watch.id, "a", "the watch itself is publicly nameable");
  assertEquals(JSON.stringify(r.pub).includes("https://x/p.jpg"), false);
  // A public post of a public watch keeps its photo and log id.
  const open = L("a", "2026-05-01", { visibility: "public", photo_url: "https://x/q.jpg" });
  const r2 = computeYearRecap(mk({ watches: [W("a", "A", { watch_privacy: "public" })], logs: [open], likesByLog: { [open.id]: 5 } }));
  assertEquals(slide(r2.pub.slides, "kudos")?.post?.photoUrl, "https://x/q.jpg");
  assertEquals(slide(r2.pub.slides, "kudos")?.post?.logId, open.id);
});

Deno.test("a public post of a private or followers-only watch: watch blanked, photo and log id withheld in public view", () => {
  for (const privacy of ["private", "followers"]) {
    const open = L("a", "2026-05-01", { visibility: "public", photo_url: "https://x/q.jpg" });
    const r = computeYearRecap(mk({ watches: [W("a", "X", { watch_privacy: privacy })], logs: [open], likesByLog: { [open.id]: 5 } }));
    const pub = slide(r.pub.slides, "kudos")!;
    assertEquals(pub.post, { logId: "", watch: { id: "", brand: "", name: "", image: null, private: true }, likes: 5, photoUrl: null, public: false }, privacy);
    assertEquals(slide(r.slides, "kudos")?.post?.photoUrl, "https://x/q.jpg");
    assertEquals(slide(r.slides, "kudos")?.post?.logId, open.id);
  }
});

Deno.test("only no privacy setting or 'public' is publicly nameable; every other value is blanked", () => {
  const at = (i: number) => `2026-0${i + 1}-01T00:00:00Z`;
  const named = [null, "", "public"];
  const hidden = ["followers", "friends_only", "friends", "private", "something-new"];
  const recap = (values: (string | null)[]) =>
    computeYearRecap(mk({ watches: values.map((v, i) => W("w" + i, "B" + i, { watch_privacy: v, created_at: at(i) })) }));
  const open = recap(named);
  assertEquals(slide(open.slides, "arrivals")!.watches.map((w) => w.private), [false, false, false]);
  assertEquals(slide(open.pub.slides, "arrivals")!.watches.map((w) => w.id), ["w0", "w1", "w2"]);
  const shut = recap(hidden);
  // In-app the member still sees every watch named, flagged private.
  assertEquals(slide(shut.slides, "arrivals")!.watches.map((w) => [w.name, w.private]), hidden.map((_, i) => ["Model w" + i, true]));
  assertEquals(slide(shut.pub.slides, "arrivals")!.watches.map((w) => w.id), ["", "", "", "", ""]);
  assertEquals(shut.pub.hero, null);
});

Deno.test("brands: dropped from the public view when only private watches carry the leading brand", () => {
  const input = mk({
    watches: [W("a", "Omega", { watch_privacy: "private" }), W("b", "Omega", { watch_privacy: "followers" }),
      W("c", "Rolex", { watch_privacy: "friends_only" })],
  });
  const r = computeYearRecap(input);
  assertEquals(slide(r.slides, "brands"), { kind: "brands", brand: "Omega", share: 67, basis: "collection" });
  assertEquals(has(r.pub.slides, "brands"), false);
  const text = JSON.stringify(r.pub);
  assertEquals(text.includes("Omega"), false);
  assertEquals(text.includes("Rolex"), false);
  assertEquals(/"brand":"[^"]+"/.test(text), false);
  // One publicly nameable watch of the leading brand (any case) keeps it.
  const kept = computeYearRecap(mk({
    watches: [W("a", "Omega", { watch_privacy: "private" }), W("b", " OMEGA", { watch_privacy: "public" }),
      W("c", "Rolex", { watch_privacy: "friends_only" })],
  }));
  assertEquals(slide(kept.pub.slides, "brands"), { kind: "brands", brand: "Omega", share: 67, basis: "collection" });
});

Deno.test("public view never contains the fan slide", () => {
  const fan = { name: "Ana Fan", avatar: "https://x/ana.jpg", kudos: 4 };
  const r = computeYearRecap(mk({ wears: { a: 6, b: 6 }, topFan: fan }));
  assertEquals(has(r.slides, "fan"), true);
  assertEquals(has(r.pub.slides, "fan"), false);
  assertEquals(r.pub.slides.map((s) => s.kind), r.slides.filter((s) => s.kind !== "fan").map((s) => s.kind));
  const text = JSON.stringify(r.pub);
  assertEquals(text.includes("Ana Fan"), false);
  assertEquals(text.includes("https://x/ana.jpg"), false);
});

Deno.test("public view blanks a private watch on every slide that names one, and only there", () => {
  const added = W("n", "Omega", { created_at: "2026-03-01T00:00:00Z", watch_privacy: "friends_only", image: "https://x/n.jpg" });
  const liked = L("a", "2026-11-01", { visibility: "public", photo_url: "https://x/liked.jpg" });
  const input = mk({
    wears: { a: 15, b: 10 },
    watches: [
      W("a", "Omega", { watch_privacy: "private", image: "https://x/a.jpg" }),
      W("b", "Rolex", { watch_privacy: "public" }),
      W("w", "Seiko", { watch_privacy: "followers" }),
      added,
    ],
    logs: [
      liked, L("b", "2025-01-01"), L("a", "2026-01-01"),
      L("w", WED(10)), L("w", WED(11)), L("w", WED(12)), L("w", WED(13)), // w owns Wednesday
    ],
    readings: [R("a", 3, "2026-03-01T00:00:00Z"), R("b", 4, "2026-03-01T00:00:00Z")],
    likesByLog: { [liked.id]: 5 },
  });
  const r = computeYearRecap(input);
  const blank = { id: "", brand: "", name: "", image: null, private: true };
  assertEquals(r.slides, computeSlides(input), "the in-app slides are untouched");
  assertEquals(slide(r.slides, "top")!.top[0].watch.name, "Model a");
  const p = r.pub.slides;
  assertEquals(slide(p, "top")!.top.map((t) => t.watch), [
    blank, { id: "b", brand: "Rolex", name: "Model b", image: null, private: false }, blank,
  ]);
  assertEquals(slide(r.slides, "day")!.watch?.id, "w");
  assertEquals(slide(p, "day")!.watch, blank);
  assertEquals(slide(p, "comeback")!.watch.id, "b");
  assertEquals(slide(p, "arrivals")!.watches, [blank]);
  assertEquals(slide(p, "accurate"), { kind: "accurate", watch: blank, rate: 3 });
  assertEquals(slide(p, "kudos")!.post?.watch, blank);
  assertEquals(slide(p, "kudos")!.post?.photoUrl, null);
  assertEquals(slide(p, "kudos")!.post?.logId, "");
  // Omega leads, but only a (private) and n (friends only) carry it.
  assertEquals(slide(r.slides, "brands")?.brand, "Omega");
  assertEquals(has(p, "brands"), false);
  assertEquals(p.map((s) => s.kind), ["numbers", "top", "day", "month", "comeback", "arrivals", "bench", "accurate", "kudos"]);
  const text = JSON.stringify(r.pub);
  for (const s of ["Model a", "Model n", "Model w", "Omega", "Seiko", "https://x/a.jpg", "https://x/n.jpg", "https://x/liked.jpg", liked.id]) {
    assertEquals(text.includes(s), false, s);
  }
  // a is the top worn and the most accurate, n the newest, none publicly
  // nameable: the hero is the lowest owned id that is.
  assertEquals(r.pub.hero, { id: "b", brand: "Rolex", name: "Model b", image: null, private: false });
});

Deno.test("hero: the most worn that can be shown, else most accurate, else newest arrival, else the lowest owned id", () => {
  const priv = { watch_privacy: "private" };
  // The top worn, even when no top slide is earned.
  assertEquals(computeYearRecap(mk({ wears: { b: 5, a: 3 } })).pub.hero,
    { id: "b", brand: "Brand B", name: "Model b", image: null, private: false });
  // Top worn private: the most accurate, as a copy of the slide's watch.
  const acc = mk({
    wears: { a: 5 },
    watches: [W("a", "A", priv), W("b"), W("c")],
    readings: [R("b", 4, "2026-03-01T00:00:00Z"), R("c", 1, "2026-03-01T00:00:00Z")],
  });
  const accR = computeYearRecap(acc);
  assertEquals(accR.pub.hero?.id, "c");
  assertEquals(accR.pub.hero === slide(accR.slides, "accurate")!.watch, false);
  // Top worn private but another worn watch can be shown: the next most worn,
  // ahead of the most accurate and the newest arrival.
  const next = mk({
    wears: { a: 9, b: 6, c: 2 },
    watches: [W("a", "A", priv), W("b"), W("c"), W("d"), W("e", "E", { created_at: "2026-09-01T00:00:00Z" })],
    readings: [R("d", 1, "2026-03-01T00:00:00Z"), R("c", 4, "2026-03-01T00:00:00Z")],
  });
  assertEquals(computeYearRecap(next).pub.hero?.id, "b");
  // Only a public collection has public watches (the app's own rule): in a
  // close-friends collection neither a watch with no setting of its own nor one
  // set to "public" is named, and there is no cover.
  const dflt = { ...mk({ wears: { a: 9, b: 6 }, watches: [W("a"), W("b", "B", { watch_privacy: "public" })] }), collectionVisibility: "friends" };
  const dfltR = computeYearRecap(dflt);
  assertEquals(dfltR.pub.hero, null);
  assertEquals(slide(dfltR.pub.slides, "top")!.top.map((t) => [t.watch.id, t.watch.private]), [["", true], ["", true]]);
  // The member's own view still names them.
  assertEquals(slide(dfltR.slides, "top")!.top[0].watch.name, "Model a");
  for (const vis of ["private", "followers", "friends", null]) {
    assertEquals(computeYearRecap({ ...mk({ wears: { a: 9, b: 6 } }), collectionVisibility: vis }).pub.hero, null, String(vis));
  }
  // In a public collection a watch set to something else is still passed over.
  assertEquals(computeYearRecap(mk({ wears: { a: 9, b: 6 }, watches: [W("a", "A", priv), W("b")] })).pub.hero?.id, "b");

  const fol = mk({ wears: { a: 5, b: 1 }, watches: [W("a", "A", { watch_privacy: "followers" }), W("b")] });
  assertEquals(computeYearRecap(fol).pub.hero?.id, "b");
  // A single measured watch is no accurate slide: the newest arrival.
  const arr = mk({
    watches: [
      W("a"), W("b", "B", { created_at: "2026-04-01T00:00:00Z" }), W("c", "C", { created_at: "2026-09-01T00:00:00Z" }),
      W("d", "D", { created_at: "2026-12-20T00:00:00Z" }), // after the cutoff
    ],
    readings: [R("a", 1, "2026-03-01T00:00:00Z")],
  });
  assertEquals(computeYearRecap(arr).pub.hero?.id, "c");
  // Newest arrival private, nothing worn or measured: the lowest owned id that is not private.
  const any = mk({ watches: [W("d"), W("a", "A", priv), W("c", "C", { ...priv, created_at: "2026-09-01T00:00:00Z" }), W("b")] });
  assertEquals(computeYearRecap(any).pub.hero?.id, "b");
  assertEquals(computeYearRecap(mk()).pub.hero, null);
});

Deno.test("numbers: the first four available, zeros skipped, best_rate kept at zero", () => {
  const liked = L("a", "2026-06-01");
  const input = mk({
    wears: { a: 5 },
    watches: [W("a"), W("b"), W("n", "N", { created_at: "2026-02-01T00:00:00Z" })],
    logs: [liked],
    readings: [R("a", 0, "2026-03-01T00:00:00Z"), R("b", 2, "2026-03-01T00:00:00Z")],
    likesByLog: { [liked.id]: 3 },
  });
  // wears (6, under ten) and watches (1 worn) are skipped; days comes fifth and is cut.
  assertEquals(computeYearRecap(input).pub.numbers, [
    { key: "readings", value: 2 }, { key: "best_rate", value: 0 }, { key: "arrivals", value: 1 }, { key: "kudos", value: 3 },
  ]);
});

Deno.test("numbers and hero: a watch bought before the year is neither an arrival nor the newest arrival", () => {
  const input = mk({
    watches: [
      W("a"), W("b", "B", { created_at: "2026-04-01T00:00:00Z" }),
      W("c", "C", { created_at: "2026-09-01T00:00:00Z", purchase_date: "2024-11-02" }),
    ],
    readings: [R("a", 1, "2026-03-01T00:00:00Z")],
  });
  const r = computeYearRecap(input);
  assertEquals(r.pub.hero?.id, "b");
  assertEquals(r.pub.numbers.find((n) => n.key === "arrivals"), { key: "arrivals", value: 1 });
  // Every arrival bought earlier: no arrivals number at all.
  const none = computeYearRecap(mk({
    watches: [W("a"), W("c", "C", { created_at: "2026-09-01T00:00:00Z", purchase_date: "2024-11-02" })],
    readings: [R("a", 1, "2026-03-01T00:00:00Z")],
  }));
  assertEquals(none.pub.numbers.some((n) => n.key === "arrivals"), false);
  assertEquals(none.pub.hero?.id, "a");
});

Deno.test("numbers: wears and watches lead when earned; best_rate may be negative", () => {
  const input = mk({ wears: { a: 6, b: 4 }, readings: [R("a", -2, "2026-03-01T00:00:00Z"), R("b", 5, "2026-03-01T00:00:00Z")] });
  assertEquals(computeYearRecap(input).pub.numbers, [
    { key: "wears", value: 10 }, { key: "watches", value: 2 }, { key: "readings", value: 2 }, { key: "best_rate", value: -2 },
  ]);
});

Deno.test("numbers: best_rate only with an accurate slide; kudos counts below the slide's minimum; days without the numbers slide", () => {
  const liked = L("a", "2026-06-01");
  const input = mk({
    wears: { a: 4 },
    logs: [liked],
    readings: [R("a", 1, "2026-03-01T00:00:00Z")],
    likesByLog: { [liked.id]: 1 },
  });
  const r = computeYearRecap(input);
  assertEquals(has(r.slides, "accurate"), false);
  assertEquals(r.pub.numbers, [{ key: "readings", value: 1 }, { key: "kudos", value: 1 }, { key: "days", value: 5 }]);
});

// ── index.ts helpers ────────────────────────────────────────────────────────

Deno.test("kudosLogIds: the year's wear logs of owned watches, every post of a day", () => {
  const logs = [
    { id: "a", watch_id: "w1", date: "2026-01-01", use_case: "work" },
    { id: "b", watch_id: "w1", date: "2026-01-01", use_case: "casual" }, // a second post the same day still counts
    { id: "c", watch_id: "w1", date: "2025-12-31", use_case: "work" }, // before the year
    { id: "d", watch_id: "w1", date: "2026-12-12", use_case: "work" }, // after the cutoff
    { id: "e", watch_id: "w1", date: "2026-12-11", use_case: "work" }, // the cutoff day counts
    { id: "f", watch_id: "w1", date: "2026-03-01", use_case: "measurement" },
    { id: "g", watch_id: null, date: "2026-03-01", use_case: "no_watch" },
    { id: "h", watch_id: "gone", date: "2026-03-01", use_case: "work" }, // a watch no longer owned
  ];
  assertEquals(kudosLogIds([{ id: "w1" }], logs, 2026, "2026-12-11"), ["a", "b", "e"]);
  assertEquals(kudosLogIds([], logs, 2026, "2026-12-11"), []);
});

Deno.test("tallyKudos: per-log counts and the top fan, the owner's own likes left out", () => {
  const t = tallyKudos([
    { log_id: "a", user_id: "me" },
    { log_id: "a", user_id: "u2" },
    { log_id: "a", user_id: "u1" },
    { log_id: "b", user_id: "u2" },
    { log_id: "b", user_id: "u1" },
    { log_id: "c", user_id: "u3" },
  ], "me");
  assertEquals(t.likesByLog, { a: 2, b: 2, c: 1 });
  assertEquals(t.top, { userId: "u1", kudos: 2 }); // u1 and u2 tie: the lower id
});

Deno.test("tallyKudos: nothing, or only the owner's own likes, means no fan", () => {
  assertEquals(tallyKudos([], "me"), { likesByLog: {}, top: null });
  assertEquals(tallyKudos([{ log_id: "a", user_id: "me" }], "me"), { likesByLog: {}, top: null });
});

Deno.test("parseBuildRequest: defaults and a full request", () => {
  assertEquals(parseBuildRequest({ year: 2026, cutoff: "2026-12-11" }), {
    year: 2026, cutoff: "2026-12-11", after: null, limit: PAGE.DEFAULT, only: null, dryRun: false,
  });
  const id = "00000000-0000-4000-8000-000000000001";
  assertEquals(parseBuildRequest({ year: 2026, cutoff: "2026-12-11", after: id, limit: 100, only: [id], dry_run: true }), {
    year: 2026, cutoff: "2026-12-11", after: id, limit: 100, only: [id], dryRun: true,
  });
});

Deno.test("parseBuildRequest: refuses what would reach a filter malformed", () => {
  const ok = { year: 2026, cutoff: "2026-12-11" };
  const bad = (extra: Record<string, unknown>) => "error" in parseBuildRequest({ ...ok, ...extra });
  assertEquals("error" in parseBuildRequest(null), true);
  assertEquals(bad({ year: "2026" }), true);
  assertEquals(bad({ cutoff: "2026-13-40" }), true);
  assertEquals(bad({ cutoff: "2025-12-11" }), true); // outside the year
  assertEquals(bad({ cutoff: "2026-12-11T00:00:00Z" }), true);
  assertEquals(bad({ after: "x" }), true);
  assertEquals(bad({ limit: 0 }), true);
  assertEquals(bad({ limit: 101 }), true);
  assertEquals(bad({ limit: 1.5 }), true);
  assertEquals(bad({ only: [] }), true);
  assertEquals(bad({ only: ["nope"] }), true);
  assertEquals(bad({ only: "00000000-0000-4000-8000-000000000001" }), true);
  assertEquals(bad({ dry_run: "yes" }), true); // a mistyped dry run must not write
  assertEquals(bad({ dry_run: null }), true); // nor a null one
  assertEquals(bad({ dry_run: 1 }), true);
  assertEquals(bad({ dry_run: false }), false);
});

// A real build writes rows that are frozen at once, and year_recap_finalize
// counts the community up to year_recap_meta.cutoff: the two must agree, so a
// real run needs the meta row first and the same cutoff.
Deno.test("buildCutoffError: a real run needs year_recap_meta with the same cutoff", () => {
  assertEquals(buildCutoffError({ cutoff: "2026-12-11" }, "2026-12-11"), null);
  assertEquals(typeof buildCutoffError(null, "2026-12-11"), "string", "no meta row for the year");
  assertEquals(typeof buildCutoffError(undefined, "2026-12-11"), "string");
  assertEquals(typeof buildCutoffError({ cutoff: "2026-12-10" }, "2026-12-11"), "string", "another cutoff");
  assertEquals(typeof buildCutoffError({ cutoff: null }, "2026-12-11"), "string");
  assertEquals(buildCutoffError({ cutoff: "2026-12-10" }, "2026-12-11"), "cutoff 2026-12-11 does not match year_recap_meta (2026-12-10)");
});

Deno.test("publicCollectionVisibility: only a public profile keeps its collection setting", async () => {
  const { publicCollectionVisibility } = await import("./lib.ts");
  assertEquals(publicCollectionVisibility("public", "public"), "public");
  assertEquals(publicCollectionVisibility(null, "public"), "public");
  assertEquals(publicCollectionVisibility(undefined, "followers"), "followers");
  assertEquals(publicCollectionVisibility("public", null), null);
  for (const p of ["followers", "private", "friends_only", "anything"]) assertEquals(publicCollectionVisibility(p, "public"), "private");
});
