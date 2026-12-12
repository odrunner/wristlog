// build-year-recap — pure logic extracted for testability (no Deno/IO/network).
// index.ts imports these; lib.test.ts tests them.
//
// "Your 2026 on the wrist": one member's year turned into the slides of their
// story. computeSlides() decides which slides the member earned and what each
// says; the type and the public view are built on top of it.
//
// The counting rules match the monthly recap (share-recap/lib.ts computeRecap):
// a measurement share is not a wear, a no_watch entry is not a wear, a log for
// a watch no longer in the collection does not count, and a watch worn twice in
// one day counts once. A reading past MAX_SANE_RATE s/day is counted but never
// quoted. The year runs from January 1 up to and including `cutoff`; for logs
// that is the local date the member logged, for readings and new watches the
// UTC date of the timestamp. A watch entered in the year counts as added unless
// its purchase date is before the year.
export * from "../_shared/year-recap-types.ts";
import type { CardNumber, Slide, WatchRef, YearRecap, YearType } from "../_shared/year-recap-types.ts";

export type YearInput = {
  year: number;
  cutoff: string;
  displayName: string;
  // profiles.collection_visibility: what a watch with no privacy of its own
  // ("Default") follows. Only "public" makes such a watch publicly nameable.
  collectionVisibility: string | null;
  // purchase_date is the member's own "YYYY-MM-DD" text, often null.
  watches: {
    id: string; brand: string; name: string; image: string | null; watch_privacy: string | null; created_at: string;
    purchase_date: string | null;
  }[];
  // ALL of the member's logs, any year (comeback needs the past). moderation_status
  // is null unless moderation acted on the post (share-post serves only null).
  logs: {
    id: string; watch_id: string | null; date: string; use_case: string | null;
    visibility: string | null; photo_url: string | null; moderation_status: string | null;
  }[];
  readings: { watch_id: string; rate: number | null; created_at: string; tick_count: number | null }[]; // this year only
  likesByLog: Record<string, number>; // kudos received this year, per log id, excluding the member's own
  kudosGiven: number;
  topFan: { name: string; avatar: string | null; kudos: number } | null;
};

// Starting thresholds, tuned against real data before launch.
export const YR = {
  MIN_WEARS: 10, MIN_WEARS_DEEP: 20, MIN_TOP_WATCHES: 2, MIN_STREAK: 5, COMEBACK_DAYS: 60,
  MIN_BRAND_WATCHES: 3, MIN_READINGS: 2, MAX_SANE_RATE: 60, MIN_KUDOS: 3, MIN_FAN_KUDOS: 3, MAX_ARRIVALS_SHOWN: 6,
  MIN_ACCURATE_WATCHES: 2, MIN_DAY_OWNER_WEARS: 3,
} as const;

// The type ladder's thresholds (pickType). Shares are whole percentages.
export const YT = {
  DAILY_MIN_DAYS: 60, DAILY_MIN_SHARE: 60, // of the days from the first wear of the year to the cutoff
  LOYALIST_MIN_WEARS: 10, LOYALIST_TOP_SHARE: 50, // the top watch holds MORE than this
  WEEKENDER_MIN_WEARS: 10, WEEKENDER_MIN_SHARE: 60,
  ROTATOR_MIN_WEARS: 20, ROTATOR_MIN_WATCHES: 4, ROTATOR_MAX_TOP_SHARE: 35,
  // Tuned 2026-12-05 against a dry run of every member: at 5 readings (or 3
  // across 2 watches) regulator was 54% of eligible members, and with
  // collector at 3 arrivals newcomer would have taken what regulator lost.
  REGULATOR_MIN_READINGS: 12, REGULATOR_MIN_SPREAD_READINGS: 6, REGULATOR_MIN_SPREAD_WATCHES: 3,
  COLLECTOR_MIN_ARRIVALS: 2,
} as const;

// The public card's numbers (computeYearRecap pub.numbers).
export const CARD = { MAX_NUMBERS: 4, MIN_WEARS: 10, MIN_WATCHES: 2 } as const;

// The public view of a private (not publicly nameable) watch.
const BLANK: WatchRef = { id: "", brand: "", name: "", image: null, private: true };

const DAY_MS = 86_400_000;
const dayNum = (date: string) => Math.round(Date.parse(date + "T00:00:00Z") / DAY_MS);
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

type Wear = { watchId: string; date: string };
type Log = YearInput["logs"][number];
type Reading = YearInput["readings"][number];

// What computeSlides, pickType and computeYearRecap all count, counted once
// with the rules in the header.
type YearCounts = {
  inYear: (date: string) => boolean;
  owned: Map<string, YearInput["watches"][number]>;
  ref: (id: string) => WatchRef;
  isWearLog: (l: Log) => boolean;
  allWears: Wear[]; // up to the cutoff, any year, one per watch per day
  wears: Wear[]; // the same, in the year only
  perWatch: Map<string, number>; // wears per watch in the year
  days: Set<string>; // distinct wear days in the year
  topWorn: [string, number][]; // perWatch by wears desc, then watch id
  added: YearInput["watches"]; // watches added in the year (not bought before it), by created_at then watch id
  readings: Reading[]; // the year's readings of watches still owned
};

// A log that is a wear, up to the cutoff (any year): a watch still owned, not
// a measurement share, not a no_watch entry. The one statement of the rule.
export function isWear(
  l: Pick<Log, "watch_id" | "date" | "use_case">,
  owned: { has(id: string): boolean },
  cutoff: string,
): boolean {
  return !!l.watch_id && owned.has(l.watch_id) && l.use_case !== "measurement" && l.use_case !== "no_watch" &&
    typeof l.date === "string" && l.date.slice(0, 10) <= cutoff;
}

function countYear(input: YearInput): YearCounts {
  const start = `${input.year}-01-01`;
  const end = input.cutoff;
  const inYear = (date: string) => date >= start && date <= end;

  const owned = new Map(input.watches.map((w) => [w.id, w]));
  const ref = (id: string): WatchRef => {
    const w = owned.get(id)!;
    return { id: w.id, brand: w.brand, name: w.name, image: w.image, private: !publiclyNameable(w.watch_privacy, input.collectionVisibility) };
  };
  const isWearLog = (l: Log) => isWear(l, owned, end);

  const allWears: Wear[] = [];
  const seen = new Set<string>();
  for (const l of input.logs || []) {
    if (!isWearLog(l)) continue;
    const date = l.date.slice(0, 10);
    const k = l.watch_id + "|" + date;
    if (seen.has(k)) continue;
    seen.add(k);
    allWears.push({ watchId: l.watch_id!, date });
  }
  const wears = allWears.filter((w) => inYear(w.date));

  const perWatch = new Map<string, number>();
  const days = new Set<string>();
  for (const w of wears) {
    perWatch.set(w.watchId, (perWatch.get(w.watchId) || 0) + 1);
    days.add(w.date);
  }
  const topWorn = [...perWatch.entries()].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]));

  // Added in the year: entered in the app in the year, unless the member gave
  // a real purchase date before it (a watch already owned, entered late). No,
  // empty or unreadable purchase date keeps the watch.
  const added = input.watches
    .filter((w) => typeof w.created_at === "string" && inYear(utcDate(w.created_at)))
    .filter((w) => !(isDate(w.purchase_date) && w.purchase_date < start))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || cmp(a.id, b.id));

  const readings = (input.readings || []).filter((r) =>
    owned.has(r.watch_id) && typeof r.created_at === "string" && inYear(utcDate(r.created_at))
  );

  return { inYear, owned, ref, isWearLog, allWears, wears, perWatch, days, topWorn, added, readings };
}

export function computeSlides(input: YearInput): Slide[] {
  const { inYear, owned, ref, isWearLog, allWears, wears, perWatch, days, topWorn, added, readings } = countYear(input);
  const total = wears.length;

  const slides: Slide[] = [];

  // numbers
  if (total >= YR.MIN_WEARS) {
    slides.push({ kind: "numbers", wears: total, days: days.size, watches: perWatch.size });
  }

  // top: days desc, then watch id asc
  if (total >= YR.MIN_WEARS && perWatch.size >= YR.MIN_TOP_WATCHES) {
    const top = topWorn
      .slice(0, 3)
      .map(([id, n]) => ({ watch: ref(id), days: n }));
    slides.push({ kind: "top", top });
  }

  // day: the leading weekday must be strictly ahead of every other
  if (total >= YR.MIN_WEARS_DEEP) {
    const byDow = new Array(7).fill(0);
    for (const w of wears) byDow[new Date(w.date + "T00:00:00Z").getUTCDay()]++;
    const max = Math.max(...byDow);
    const dow = byDow.indexOf(max);
    if (byDow.filter((n) => n === max).length === 1) {
      // A watch owns the day when it has MIN_DAY_OWNER_WEARS+ wears there and
      // its share of the day is at least double its share of the year (integer form of
      // onDay/max >= 2 * all/total). Most wears there wins, then watch id.
      const onDay = new Map<string, number>();
      for (const w of wears) {
        if (new Date(w.date + "T00:00:00Z").getUTCDay() === dow) onDay.set(w.watchId, (onDay.get(w.watchId) || 0) + 1);
      }
      const owner = [...onDay.entries()]
        .filter(([id, n]) => n >= YR.MIN_DAY_OWNER_WEARS && n * total >= 2 * perWatch.get(id)! * max)
        .sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))[0];
      slides.push({ kind: "day", dow, wears: max, watch: owner ? ref(owner[0]) : null });
    }
  }

  // month: busiest month, ties to the earlier; the longest run of logged days
  if (total >= YR.MIN_WEARS_DEEP) {
    const byMonth = new Array(12).fill(0);
    for (const w of wears) byMonth[Number(w.date.slice(5, 7)) - 1]++;
    const mWears = Math.max(...byMonth);
    const month = byMonth.indexOf(mWears) + 1;
    // Only in-year days are considered, so a run is cut at the year start and
    // at the cutoff. Ties go to the earlier run.
    const sorted = [...days].sort();
    let best = 0, run = 0, bestEnd = "";
    for (let i = 0; i < sorted.length; i++) {
      run = i > 0 && dayNum(sorted[i]) - dayNum(sorted[i - 1]) === 1 ? run + 1 : 1;
      if (run > best) { best = run; bestEnd = sorted[i]; }
    }
    const streak = best >= YR.MIN_STREAK
      ? { days: best, start: sorted[sorted.indexOf(bestEnd) - best + 1], end: bestEnd }
      : null;
    slides.push({ kind: "month", month, wears: mWears, streak });
  }

  // comeback: any wear in the year, measured from that watch's previous wear,
  // which may be last year or earlier this year. Longest gap, then watch id.
  {
    const datesByWatch = new Map<string, string[]>();
    for (const w of allWears) {
      const list = datesByWatch.get(w.watchId);
      if (list) list.push(w.date);
      else datesByWatch.set(w.watchId, [w.date]);
    }
    let best: { id: string; gap: number } | null = null;
    for (const [id, dates] of datesByWatch) {
      dates.sort();
      for (let i = 1; i < dates.length; i++) {
        if (!inYear(dates[i])) continue;
        const gap = dayNum(dates[i]) - dayNum(dates[i - 1]);
        if (gap < YR.COMEBACK_DAYS) continue;
        if (!best || gap > best.gap || (gap === best.gap && id < best.id)) best = { id, gap };
      }
    }
    if (best) slides.push({ kind: "comeback", watch: ref(best.id), gapDays: best.gap });
  }

  // arrivals: by created_at, then watch id
  if (added.length >= 1) {
    slides.push({ kind: "arrivals", count: added.length, watches: added.slice(0, YR.MAX_ARRIVALS_SHOWN).map((w) => ref(w.id)) });
  }

  // brands: share of wears for members with enough of them, else of the
  // collection. Brands are grouped ignoring case and shown as the watch with
  // the lowest id spells them. A watch with no brand is ignored; ties go to
  // the alphabetically first brand.
  if (input.watches.length >= YR.MIN_BRAND_WATCHES) {
    const basis: "wears" | "collection" = total >= YR.MIN_WEARS ? "wears" : "collection";
    const brandOf = (w: YearInput["watches"][number]) => (w.brand || "").trim();
    const spelling = new Map<string, string>();
    for (const w of [...input.watches].sort((a, b) => cmp(a.id, b.id))) {
      const b = brandOf(w);
      if (b && !spelling.has(b.toLowerCase())) spelling.set(b.toLowerCase(), b);
    }
    const counts = new Map<string, number>();
    const tally = (w: YearInput["watches"][number]) => {
      const k = brandOf(w).toLowerCase();
      if (k) counts.set(k, (counts.get(k) || 0) + 1);
    };
    if (basis === "wears") for (const w of wears) tally(owned.get(w.watchId)!);
    else for (const w of input.watches) tally(w);
    const lead = [...counts.entries()].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))[0];
    if (lead) {
      const of = basis === "wears" ? total : input.watches.length;
      slides.push({ kind: "brands", brand: spelling.get(lead[0])!, share: Math.round((lead[1] / of) * 100), basis });
    }
  }

  // bench and accurate read the year's readings of watches still owned
  if (readings.length >= YR.MIN_READINGS) {
    slides.push({
      kind: "bench",
      readings: readings.length,
      watches: new Set(readings.map((r) => r.watch_id)).size,
      ticks: readings.reduce((s, r) => s + (r.tick_count || 0), 0),
    });
  }

  // accurate: each watch speaks through its latest sane reading (an equal
  // timestamp keeps the smaller |rate|); smallest |rate| wins, then watch id.
  {
    const latest = new Map<string, { rate: number; at: number }>();
    for (const r of readings) {
      if (typeof r.rate !== "number" || !Number.isFinite(r.rate) || Math.abs(r.rate) > YR.MAX_SANE_RATE) continue;
      const at = Date.parse(r.created_at);
      const cur = latest.get(r.watch_id);
      if (!cur || at > cur.at || (at === cur.at && Math.abs(r.rate) < Math.abs(cur.rate))) {
        latest.set(r.watch_id, { rate: r.rate, at });
      }
    }
    if (latest.size >= YR.MIN_ACCURATE_WATCHES) {
      const [id, { rate }] = [...latest.entries()]
        .sort((a, b) => Math.abs(a[1].rate) - Math.abs(b[1].rate) || cmp(a[0], b[0]))[0];
      slides.push({ kind: "accurate", watch: ref(id), rate });
    }
  }

  // kudos: the post is the most-liked wear log of the year; ties go to the
  // later date, then the lower log id. A moderated post is never the post (it
  // is not served anywhere), but its kudos are counted in received.
  {
    const likes = input.likesByLog || {};
    const received = Object.values(likes).reduce((s, n) => s + (Number(n) || 0), 0);
    if (received >= YR.MIN_KUDOS) {
      let post: Extract<Slide, { kind: "kudos" }>["post"] = null;
      let postDate = "";
      for (const l of input.logs || []) {
        const n = Number(likes[l.id]) || 0;
        if (n <= 0 || l.moderation_status != null || !isWearLog(l) || !inYear(l.date.slice(0, 10))) continue;
        const date = l.date.slice(0, 10);
        if (
          !post || n > post.likes ||
          (n === post.likes && (date > postDate || (date === postDate && l.id < post.logId)))
        ) {
          post = { logId: l.id, watch: ref(l.watch_id!), likes: n, photoUrl: l.photo_url ?? null, public: l.visibility === "public" };
          postDate = date;
        }
      }
      slides.push({ kind: "kudos", received, given: input.kudosGiven || 0, post });
    }
  }

  // fan
  if (input.topFan && input.topFan.kudos >= YR.MIN_FAN_KUDOS) {
    slides.push({ kind: "fan", name: input.topFan.name, avatar: input.topFan.avatar, kudos: input.topFan.kudos });
  }

  return slides;
}

// The member's type: a fixed ladder, first match wins, so the same year always
// gives the same type. Shares compare in whole numbers (a * 100 vs b * pct).
export function pickType(input: YearInput): YearType {
  const { wears, perWatch, days, topWorn, added, readings } = countYear(input);
  const total = wears.length;
  const top = topWorn.length ? topWorn[0][1] : 0;

  // daily: from the first wear of the year to the cutoff, both days counted
  if (days.size >= YT.DAILY_MIN_DAYS) {
    const first = [...days].sort()[0];
    const span = dayNum(input.cutoff) - dayNum(first) + 1;
    if (days.size * 100 >= YT.DAILY_MIN_SHARE * span) return "daily";
  }
  if (total >= YT.LOYALIST_MIN_WEARS && top * 100 > YT.LOYALIST_TOP_SHARE * total) return "loyalist";
  if (total >= YT.WEEKENDER_MIN_WEARS) {
    const weekend = wears.filter((w) => {
      const dow = new Date(w.date + "T00:00:00Z").getUTCDay();
      return dow === 0 || dow === 6;
    }).length;
    if (weekend * 100 >= YT.WEEKENDER_MIN_SHARE * total) return "weekender";
  }
  if (
    total >= YT.ROTATOR_MIN_WEARS && perWatch.size >= YT.ROTATOR_MIN_WATCHES &&
    top * 100 <= YT.ROTATOR_MAX_TOP_SHARE * total
  ) return "rotator";
  const measured = new Set(readings.map((r) => r.watch_id)).size;
  if (
    readings.length >= YT.REGULATOR_MIN_READINGS ||
    (readings.length >= YT.REGULATOR_MIN_SPREAD_READINGS && measured >= YT.REGULATOR_MIN_SPREAD_WATCHES)
  ) return "regulator";
  if (added.length >= YT.COLLECTOR_MIN_ARRIVALS) return "collector";
  return "newcomer";
}

// The whole stored recap. `pub` is the privacy boundary: the share picture and
// the public page read nothing else, so it never names or pictures a private
// watch (publiclyNameable: only a public collection has public watches), never shows the
// photo or log id of a post that was not public (or of a private watch), never
// names a brand only private watches carry, and never carries the fan slide
// (another member's name).
export function computeYearRecap(input: YearInput): YearRecap {
  const counts = countYear(input);
  const slides = computeSlides(input);
  const find = <K extends Slide["kind"]>(kind: K) =>
    slides.find((s) => s.kind === kind) as Extract<Slide, { kind: K }> | undefined;
  const accurate = find("accurate");

  // hero: the first candidate that is not private. The most worn come first,
  // all of them in order: when the most-worn watch is private the cover is the
  // next most worn that can be shown, not the most accurate or the newest.
  const newest = [...counts.added]
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || cmp(a.id, b.id))[0];
  const anyOwned = [...counts.owned.keys()].sort(cmp).find((id) => !counts.ref(id).private);
  const candidates = [
    ...counts.topWorn.map(([id]) => counts.ref(id)),
    accurate ? { ...accurate.watch } : null,
    newest ? counts.ref(newest.id) : null,
    anyOwned !== undefined ? counts.ref(anyOwned) : null,
  ];
  const hero = candidates.find((w) => w && !w.private) ?? null;

  // numbers: the first four available, in this order
  const total = counts.wears.length;
  const kudos = Object.values(input.likesByLog || {}).reduce((s, n) => s + (Number(n) || 0), 0);
  const available: (CardNumber | null)[] = [
    total >= CARD.MIN_WEARS ? { key: "wears", value: total } : null,
    counts.perWatch.size >= CARD.MIN_WATCHES ? { key: "watches", value: counts.perWatch.size } : null,
    counts.readings.length ? { key: "readings", value: counts.readings.length } : null,
    accurate ? { key: "best_rate", value: accurate.rate } : null,
    counts.added.length ? { key: "arrivals", value: counts.added.length } : null,
    kudos ? { key: "kudos", value: kudos } : null,
    counts.days.size ? { key: "days", value: counts.days.size } : null,
  ];
  const numbers = available.filter((n): n is CardNumber => n !== null).slice(0, CARD.MAX_NUMBERS);

  // A brand may be shown publicly only when a publicly nameable watch carries it.
  const publicBrands = new Set(
    input.watches.filter((w) => publiclyNameable(w.watch_privacy, input.collectionVisibility)).map((w) => (w.brand || "").trim().toLowerCase()),
  );
  const pubSlides = slides
    .map((s) => publicSlide(s, publicBrands))
    .filter((s): s is Slide => s !== null);

  return {
    year: input.year,
    cutoff: input.cutoff,
    displayName: input.displayName,
    eligible: slides.length >= 2,
    slides,
    type: pickType(input),
    pub: { hero, numbers, slides: pubSlides },
  };
}

// What "the collection is public" means to a stranger: the collection setting
// only counts while the PROFILE is public too. A followers-only or private
// profile hides the whole collection from non-followers in the app
// (can_view_collection_item), but leaves collection_visibility on its default
// of "public" (audit 2026-12-12, S-3). Anything but a public profile reads as
// a private collection here.
export function publicCollectionVisibility(profilePrivacy: string | null | undefined, collectionVisibility: string | null | undefined): string | null {
  return (!profilePrivacy || profilePrivacy === "public") ? (collectionVisibility ?? null) : "private";
}

// A watch may be named or pictured publicly only when a stranger could see it
// in the app: the member's collection is public AND the watch is "public" or
// has no setting of its own ("Default", which follows the collection). This is
// the app's own rule (can_view_collection_item, the profile showcase, the
// model pages). In a followers, close-friends or private collection no watch
// is public, whatever its own setting (found 2026-12-09: a close-friends
// collection's default watch was on a share picture). Anything but exactly
// "public" on the collection counts as not public.
export function publiclyNameable(privacy: string | null | undefined, collectionVisibility: string | null | undefined): boolean {
  return collectionVisibility === "public" && (!privacy || privacy === "public");
}

const pubRef = (w: WatchRef): WatchRef => (w.private ? { ...BLANK } : { ...w });

// A slide as the public view may show it, or null when it must not appear
// there: a copy, the in-app slide untouched. Every kind is listed; a new kind
// fails to compile here, and anything unlisted is dropped, never passed through.
function publicSlide(s: Slide, publicBrands: Set<string>): Slide | null {
  switch (s.kind) {
    case "numbers":
    case "bench":
      return { ...s };
    case "month":
      return { ...s, streak: s.streak ? { ...s.streak } : null };
    case "top":
      return { ...s, top: s.top.map((t) => ({ ...t, watch: pubRef(t.watch) })) };
    case "day":
      return { ...s, watch: s.watch ? pubRef(s.watch) : null };
    case "comeback":
    case "accurate":
      return { ...s, watch: pubRef(s.watch) };
    case "arrivals":
      return { ...s, watches: s.watches.map(pubRef) };
    case "brands":
      return publicBrands.has(s.brand.toLowerCase()) ? { ...s } : null;
    case "kudos": {
      if (!s.post) return { ...s, post: null };
      const showPhoto = s.post.public && !s.post.watch.private;
      return {
        ...s,
        post: {
          ...s.post,
          logId: showPhoto ? s.post.logId : "",
          watch: pubRef(s.post.watch),
          photoUrl: showPhoto ? s.post.photoUrl : null,
          // A withheld photo is not a public one: share-recap compares this
          // stored shape with what it shows (redactionRemovedNothing).
          public: showPhoto,
        },
      };
    }
    case "fan":
      return null;
    default: {
      const unknown: never = s;
      void unknown;
      return null;
    }
  }
}

// A real "YYYY-MM-DD" calendar date (2025-02-30 is not).
function isDate(d: string | null | undefined): d is string {
  return typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && utcDate(d + "T00:00:00Z") === d;
}

// The UTC calendar date of a timestamp, "" when it does not parse.
function utcDate(ts: string): string {
  const t = Date.parse(ts);
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : "";
}

// ── What index.ts reads kudos for ───────────────────────────────────────────

// The logs whose kudos count: the year's wear logs, by the same rules as every
// other count (owned watch, not a measurement share, not no_watch, January 1
// up to and including the cutoff). Every log of a day counts here, not one per
// watch per day: kudos belong to the post.
export function kudosLogIds(
  watches: { id: string }[],
  logs: Pick<YearInput["logs"][number], "id" | "watch_id" | "date" | "use_case">[],
  year: number,
  cutoff: string,
): string[] {
  const owned = new Set(watches.map((w) => w.id));
  const start = `${year}-01-01`;
  return (logs || [])
    .filter((l) => isWear(l, owned, cutoff) && l.date.slice(0, 10) >= start)
    .map((l) => l.id);
}

// Kudos per log and the member who gave the most, from the raw likes on the
// member's logs. The member's own likes never count. Ties for the top fan go
// to the lower user id.
export function tallyKudos(
  likes: { log_id: string; user_id: string }[],
  ownerId: string,
): { likesByLog: Record<string, number>; top: { userId: string; kudos: number } | null } {
  const likesByLog: Record<string, number> = {};
  const byFan = new Map<string, number>();
  for (const k of likes || []) {
    if (!k.user_id || k.user_id === ownerId) continue;
    likesByLog[k.log_id] = (likesByLog[k.log_id] || 0) + 1;
    byFan.set(k.user_id, (byFan.get(k.user_id) || 0) + 1);
  }
  const lead = [...byFan.entries()].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))[0];
  return { likesByLog, top: lead ? { userId: lead[0], kudos: lead[1] } : null };
}

// The request body of build-year-recap, checked. An error is the 400 message.
export type BuildRequest = { year: number; cutoff: string; after: string | null; limit: number; only: string[] | null; dryRun: boolean };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PAGE = { DEFAULT: 40, MAX: 100 } as const;

// deno-lint-ignore no-explicit-any
export function parseBuildRequest(body: any): BuildRequest | { error: string } {
  const year = body?.year;
  if (!Number.isInteger(year) || year < 2020 || year > 2100) return { error: "year must be a whole number" };
  const cutoff = body?.cutoff;
  if (
    typeof cutoff !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(cutoff) || utcDate(cutoff + "T00:00:00Z") !== cutoff ||
    !cutoff.startsWith(year + "-")
  ) return { error: "cutoff must be a YYYY-MM-DD date inside the year" };
  const after = body?.after ?? null;
  if (after !== null && (typeof after !== "string" || !UUID.test(after))) return { error: "after must be a uuid" };
  const limit = body?.limit ?? PAGE.DEFAULT;
  if (!Number.isInteger(limit) || limit < 1 || limit > PAGE.MAX) return { error: `limit must be 1 to ${PAGE.MAX}` };
  const only = body?.only ?? null;
  if (
    only !== null &&
    (!Array.isArray(only) || !only.length || only.length > PAGE.MAX || only.some((id) => typeof id !== "string" || !UUID.test(id)))
  ) return { error: `only must be 1 to ${PAGE.MAX} uuids` };
  // A dry run that was mistyped must not turn into a real one.
  // Only an absent dry_run means false; null is refused like any other non-boolean.
  const dryRun = body?.dry_run === undefined ? false : body.dry_run;
  if (typeof dryRun !== "boolean") return { error: "dry_run must be true or false" };
  return { year, cutoff, after, limit, only, dryRun };
}

// A real (not dry) run writes rows that are frozen at once, and
// year_recap_finalize counts the community up to year_recap_meta.cutoff, so a
// real run needs that row first and the same cutoff. null means go ahead;
// otherwise the 400 message. `meta` is the year's row, null when there is none.
export function buildCutoffError(meta: { cutoff: string | null } | null | undefined, cutoff: string): string | null {
  if (!meta) return "insert year_recap_meta for the year before a real run";
  if (meta.cutoff !== cutoff) return `cutoff ${cutoff} does not match year_recap_meta (${meta.cutoff})`;
  return null;
}
