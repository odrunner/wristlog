import { assertEquals } from "jsr:@std/assert";
import { computeSlides, YR } from "./lib.ts";
import type { Slide, YearInput } from "./lib.ts";

type Log = YearInput["logs"][number];
type Watch = YearInput["watches"][number];
type Reading = YearInput["readings"][number];

const W = (id: string, brand = "Brand " + id.toUpperCase(), extra: Partial<Watch> = {}): Watch => ({
  id, brand, name: "Model " + id, image: null, watch_privacy: null, created_at: "2024-06-01T12:00:00Z", ...extra,
});
let logSeq = 0;
const L = (watch_id: string | null, date: string, extra: Partial<Log> = {}): Log => ({
  id: "l" + (++logSeq), watch_id, date, use_case: "work", visibility: "private", photo_url: null, ...extra,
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
// wear on its own day, one after another from January 1. Watches named in
// `wears` exist unless `watches` is given; extra logs and readings go on top.
function mk(o: {
  wears?: Record<string, number>;
  watches?: Watch[];
  logs?: Log[];
  readings?: Reading[];
  likesByLog?: Record<string, number>;
  kudosGiven?: number;
  topFan?: YearInput["topFan"];
} = {}): YearInput {
  const logs: Log[] = [];
  let n = 0;
  for (const [id, count] of Object.entries(o.wears || {})) {
    for (let i = 0; i < count; i++) logs.push(L(id, day(n++)));
  }
  return {
    year: 2026,
    cutoff: "2026-12-11",
    displayName: "Test User",
    watches: o.watches || Object.keys(o.wears || {}).map((id) => W(id)),
    logs: [...logs, ...(o.logs || [])],
    readings: o.readings || [],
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
