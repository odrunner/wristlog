import { assert, assertEquals, assertNotMatch, assertStringIncludes } from "jsr:@std/assert";
import {
  buildRecapOg,
  computeRecap,
  esc,
  generateRecapSvg,
  htmlPage,
  isCrawlerUA,
  isRecapViewable,
  isValidPeriod,
  monthLabel,
} from "./lib.ts";

const owned = (...ids: string[]) => new Set(ids);
const L = (watch_id: string, date: string, use_case = "work") => ({ watch_id, date, use_case });

Deno.test("isValidPeriod accepts a well-formed month", () => {
  assertEquals(isValidPeriod("2026-07"), true);
  assertEquals(isValidPeriod("2026-12"), true);
  assertEquals(isValidPeriod("2020-01"), true);
});

// The month arrives from a URL anyone can edit and is interpolated into date
// filters and page copy, so anything not exactly YYYY-MM is refused outright.
Deno.test("isValidPeriod rejects anything malformed or out of range", () => {
  for (
    const bad of [
      null, "", "2026", "2026-7", "2026-13", "2026-00", "26-07",
      "2026-07-01", "1999-07", "2200-01", "2026-0a", "'; drop table logs;--",
    ]
  ) {
    assertEquals(isValidPeriod(bad as string), false, `should reject ${bad}`);
  }
});

Deno.test("monthLabel renders with and without the year", () => {
  assertEquals(monthLabel("2026-07"), "July 2026");
  assertEquals(monthLabel("2026-07", false), "July");
  assertEquals(monthLabel("2026-12"), "December 2026");
});

Deno.test("isRecapViewable requires a public profile and a public collection", () => {
  assertEquals(isRecapViewable({ profile_privacy: "public", collection_visibility: "public" }, null), true);
  assertEquals(isRecapViewable({}, null), false, "absent visibility = followers, as in the app");
  assertEquals(isRecapViewable({ collection_visibility: "followers" }, null), false);
  assertEquals(isRecapViewable({ collection_visibility: "friends" }, null), false);
  assertEquals(isRecapViewable({ profile_privacy: "private" }, null), false);
  assertEquals(isRecapViewable({ collection_visibility: "private" }, null), false);
  assertEquals(isRecapViewable(null, null), false);
  assertEquals(isRecapViewable({ profile_privacy: "public" }, new Error("boom")), false);
});

// These rules must match monthRecap() in index.html — a sharer who sends their
// July and then sees different numbers on the page has caught us contradicting
// ourselves.
Deno.test("computeRecap counts a watch worn twice in one day once", () => {
  const r = computeRecap(
    [L("a", "2026-07-01"), L("a", "2026-07-01", "casual"), L("b", "2026-07-02")],
    owned("a", "b"), owned("a", "b"), "2026-07",
  );
  assertEquals(r.totalWears, 2);
  assertEquals(r.wearDays, 2);
});

Deno.test("computeRecap excludes measurement shares", () => {
  const r = computeRecap(
    [L("a", "2026-07-01"), L("a", "2026-07-02", "measurement")],
    owned("a"), owned("a"), "2026-07",
  );
  assertEquals(r.totalWears, 1);
});

Deno.test("computeRecap excludes logs for a watch no longer owned", () => {
  const r = computeRecap(
    [L("a", "2026-07-01"), L("gone", "2026-07-02")],
    owned("a"), owned("a"), "2026-07",
  );
  assertEquals(r.totalWears, 1);
  assertEquals(r.uniqueCount, 1);
});

Deno.test("computeRecap ignores other months", () => {
  const r = computeRecap(
    [L("a", "2026-07-01"), L("a", "2026-06-30"), L("a", "2026-08-01")],
    owned("a"), owned("a"), "2026-07",
  );
  assertEquals(r.totalWears, 1);
});

// The whole point of the owned/public split: a private watch still counts
// towards the aggregate (so the numbers match what the sharer saw), but it must
// never be named on a page anyone with the link can open.
Deno.test("computeRecap counts a private watch but never names it", () => {
  const r = computeRecap(
    [
      L("secret", "2026-07-01"), L("secret", "2026-07-02"), L("secret", "2026-07-03"),
      L("shown", "2026-07-04"),
    ],
    owned("secret", "shown"), owned("shown"), "2026-07",
  );
  assertEquals(r.totalWears, 4, "the private watch still counts");
  assertEquals(r.uniqueCount, 2);
  assertEquals(r.top.map((t) => t.id), ["shown"], "but it is not on the podium");
});

Deno.test("computeRecap ranks the podium by wears, capped at three", () => {
  const r = computeRecap(
    [
      L("a", "2026-07-01"), L("a", "2026-07-02"), L("a", "2026-07-03"),
      L("b", "2026-07-04"), L("b", "2026-07-05"),
      L("c", "2026-07-06"), L("d", "2026-07-07"),
    ],
    owned("a", "b", "c", "d"), owned("a", "b", "c", "d"), "2026-07",
  );
  assertEquals(r.top.length, 3);
  assertEquals(r.top.map((t) => t.id), ["a", "b", "c"]);
  assertEquals(r.top[0].count, 3);
});

Deno.test("computeRecap finds the longest streak and drops short ones", () => {
  const long = computeRecap(
    [L("a", "2026-07-01"), L("a", "2026-07-02"), L("b", "2026-07-03"), L("b", "2026-07-09")],
    owned("a", "b"), owned("a", "b"), "2026-07",
  );
  assertEquals(long.streak, { days: 3, start: "2026-07-01", end: "2026-07-03" });

  const short = computeRecap(
    [L("a", "2026-07-01"), L("a", "2026-07-02"), L("b", "2026-07-09")],
    owned("a", "b"), owned("a", "b"), "2026-07",
  );
  assertEquals(short.streak, null);
});

Deno.test("computeRecap survives an empty month", () => {
  const r = computeRecap([], owned("a"), owned("a"), "2026-07");
  assertEquals(r.totalWears, 0);
  assertEquals(r.top, []);
  assertEquals(r.streak, null);
});

Deno.test("buildRecapOg summarises the month", () => {
  const recap = { period: "2026-07", totalWears: 37, wearDays: 28, uniqueCount: 14, top: [], streak: null };
  const { ogTitle, ogDescription } = buildRecapOg("Ozgur", recap, "Vacheron Overseas");
  assertEquals(ogTitle, "Ozgur's July 2026 — WRotate");
  assertStringIncludes(ogDescription, "37 wears");
  assertStringIncludes(ogDescription, "14 watches");
  assertStringIncludes(ogDescription, "28 days logged");
  assertStringIncludes(ogDescription, "Most worn: Vacheron Overseas");
});

Deno.test("buildRecapOg singularises and omits an absent most-worn", () => {
  const recap = { period: "2026-01", totalWears: 1, wearDays: 1, uniqueCount: 1, top: [], streak: null };
  const { ogDescription } = buildRecapOg("Sam", recap, null);
  assertEquals(ogDescription, "1 wear · 1 watch · 1 day logged");
});

Deno.test("generateRecapSvg renders the headline numbers and the podium", () => {
  const recap = {
    period: "2026-07",
    totalWears: 37,
    wearDays: 28,
    uniqueCount: 14,
    top: [{ id: "a", count: 8 }, { id: "b", count: 5 }],
    streak: null,
  };
  const svg = generateRecapSvg("Ozgur", recap, {
    a: { brand: "Vacheron", name: "Overseas", image: "https://x/a.jpg" },
    b: { brand: "Omega", name: "Speedmaster" },
  });
  assertStringIncludes(svg, "1200");
  assertStringIncludes(svg, "July 2026");
  assertStringIncludes(svg, ">37<");
  assertStringIncludes(svg, ">14<");
  assertStringIncludes(svg, "Overseas");
  assertStringIncludes(svg, "8 wears");
  assertStringIncludes(svg, "https://x/a.jpg");
  assertStringIncludes(svg, ">OS<", "a watch with no image falls back to initials");
});

Deno.test("generateRecapSvg escapes hostile names", () => {
  const recap = {
    period: "2026-07",
    totalWears: 1,
    wearDays: 1,
    uniqueCount: 1,
    top: [{ id: "a", count: 1 }],
    streak: null,
  };
  const svg = generateRecapSvg("</text><script>alert(1)</script>", recap, {
    a: { brand: "X", name: `"><script>alert(2)</script>` },
  });
  assertNotMatch(svg, /<script>/);
});

Deno.test("htmlPage carries the OG tags and keeps the page out of search", () => {
  const html = htmlPage("T", "D", "https://img/x", "https://c/x", "<p>body</p>");
  assertStringIncludes(html, `<meta property="og:title" content="T">`);
  assertStringIncludes(html, `<meta property="og:image" content="https://img/x">`);
  assertStringIncludes(html, `<meta name="twitter:card" content="summary_large_image">`);
  assertStringIncludes(html, `<meta name="robots" content="noindex">`);
  assertStringIncludes(html, "<p>body</p>");
});

Deno.test("esc neutralises markup", () => {
  assertEquals(esc(`<script>"&`), "&lt;script&gt;&quot;&amp;");
});

Deno.test("isCrawlerUA separates link-preview bots from people", () => {
  assertEquals(isCrawlerUA("facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)"), true);
  assertEquals(isCrawlerUA("WhatsApp/2.23.20.0"), true);
  assertEquals(isCrawlerUA("Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)"), true);
  assertEquals(isCrawlerUA("Twitterbot/1.0"), true);
  assertEquals(isCrawlerUA("curl/8.4.0"), true);
  assertEquals(isCrawlerUA(null), true);
  assertEquals(isCrawlerUA(""), true);
  assertEquals(isCrawlerUA("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1"), false);
  assertEquals(isCrawlerUA("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36"), false);
});

// ── Languages ────────────────────────────────────────────────────────────────
// The golden files are the page exactly as it was served before it learned any
// other language (captured from the pre-change function, 2026-11-14). English,
// and every request with no usable language, must still produce them byte for
// byte.
const golden = (name: string) => Deno.readTextFileSync(new URL(`./golden/${name}.html`, import.meta.url));
const API = "https://api.wrotate.com";
const PROFILE = { id: "u1", username: "alice", display_name: "Alice <B> & Co", bio: 'Collector of "things"', avatar_url: null, is_official: true };
import { recapStatePage, renderRecapPage } from "./lib.ts";
import { LANGS } from "../_shared/lang.ts";

const RWATCHES = [
  { id: "w1", brand: "Rolex", name: "Submariner", image: "https://x/sub.jpg" },
  { id: "w2", brand: "Omega", name: "Speedmaster", image: null },
  { id: "w3", brand: "", name: "", image: null },
];
const JULY: { watch_id: string; date: string; use_case: string | null }[] = [];
for (let d = 1; d <= 9; d++) JULY.push({ watch_id: d % 3 === 0 ? "w2" : "w1", date: `2026-07-0${d}`, use_case: "casual" });
JULY.push({ watch_id: "w3", date: "2026-07-20", use_case: null });
const IDS = new Set(["w1", "w2", "w3"]);
// deno-lint-ignore no-explicit-any
const BY_ID: Record<string, any> = Object.fromEntries(RWATCHES.map((w) => [w.id, w]));
const RECAP = { supabaseUrl: API, token: null, username: "alice", profile: PROFILE, recap: computeRecap(JULY, IDS, IDS, "2026-07"), watchById: BY_ID };
const NO_WEARS = { ...RECAP, recap: computeRecap([], IDS, IDS, "2026-07") };

Deno.test("share-recap — English pages are byte-identical to the pre-translation pages", () => {
  assertEquals(renderRecapPage(RECAP), golden("recap"));
  assertEquals(renderRecapPage(RECAP, "en"), golden("recap"));
  assertEquals(renderRecapPage(NO_WEARS), golden("no-wears"));
  assertEquals(recapStatePage("bad", API), golden("bad"));
  assertEquals(recapStatePage("private", API), golden("private"));
});

Deno.test("share-recap — German page: German chrome and month, lang=de, the member's words untouched", () => {
  const html = renderRecapPage(RECAP, "de");
  assertStringIncludes(html, '<html lang="de">');
  assertStringIncludes(html, "<title>Alice &lt;B&gt; &amp; Co · Juli 2026 — WRotate</title>");
  assertStringIncludes(html, 'content="10× getragen · 3 Uhren · 10 Tage erfasst · Meistgetragen: Rolex Submariner"');
  assertStringIncludes(html, '<div class="rc-eyebrow">Monatsrückblick</div>');
  assertStringIncludes(html, '<div class="rc-month">Juli</div>');
  assertStringIncludes(html, '<div class="rc-stat-lbl">Trageeinträge</div>');
  assertStringIncludes(html, '<div class="rc-streak-lbl">Tage in Folge erfasst</div>');
  assertStringIncludes(html, ">Erfasse deine eigene Rotation</a>");
  assertStringIncludes(html, '<div class="rc-name">Submariner</div>');
  for (const en of ["Month in review", "Most worn", "Track your own rotation", "days logged in a row", ">July<"]) {
    assertEquals(html.includes(en), false, en);
  }
  assertEquals(html.split("\n").length, golden("recap").split("\n").length);
});

Deno.test("share-recap — German state pages", () => {
  const none = renderRecapPage(NO_WEARS, "de");
  assertStringIncludes(none, '<div class="state-title">Keine Trageeinträge in diesem Monat</div>');
  assertStringIncludes(none, "Alice &lt;B&gt; &amp; Co hat im Juli 2026 nichts eingetragen.");
  assertStringIncludes(recapStatePage("bad", API, "de"), "Hier gibt es nichts zu sehen");
  const priv = recapStatePage("private", API, "de");
  assertStringIncludes(priv, "<title>Privat — WRotate</title>");
  assertStringIncludes(priv, "Diese Sammlung ist privat oder nicht mehr verfügbar.");
});

Deno.test("share-recap — every language renders with its own lang attribute and no leftover hole", () => {
  for (const lang of LANGS) {
    for (const html of [renderRecapPage(RECAP, lang), renderRecapPage(NO_WEARS, lang), recapStatePage("bad", API, lang), recapStatePage("private", API, lang)]) {
      assertStringIncludes(html, `<html lang="${lang}">`);
      assertEquals(/\{[a-z]\}|undefined/.test(html.replace(/<style>[\s\S]*?<\/style>/, "")), false, lang);
    }
  }
});

Deno.test("monthLabel — the locale's own month; English and the og:image unchanged", () => {
  assertEquals(monthLabel("2026-07"), "July 2026");
  assertEquals(monthLabel("2026-07", false), "July");
  assertEquals(monthLabel("2026-07", true, "es"), "julio de 2026");
  assertEquals(monthLabel("2026-07", false, "es"), "Julio", "alone it is a heading, so it gets a capital");
  assertEquals(monthLabel("2026-03", true, "fr"), "mars 2026");
  assertEquals(monthLabel("2026-12", false, "tr"), "Aralık");
  assertEquals(monthLabel("2026-01", true, "pt"), "janeiro de 2026");
  assertEquals(monthLabel("2026-13", true, "de"), " 2026", "a month that does not exist behaves as it does in English");
  assertStringIncludes(generateRecapSvg("Ozgur", RECAP.recap, BY_ID), "MONTH IN REVIEW");
});

// ── Year on the wrist: the public year page (year.ts) ───────────────────────
// The page and its picture read only recap.pub, recap.displayName, recap.type
// and the type share. The in-app slides below carry what the public view must
// never show (a private watch's name and photo, the biggest fan), so a page
// that reads past pub gives itself away in these tests.
import { isYearPeriod } from "./lib.ts";
import { generateYearSvg, renderYearPage, yearSignupUrl, yearViewable } from "./year.ts";
import type { Slide, WatchRef, YearRecap } from "../_shared/year-recap-types.ts";
import { FIXED_COLOURS, FIXED_TOKENS } from "../_shared/page-tokens.ts";
import { SHARE_STRINGS } from "../_shared/share-strings.ts";

const YW = (id: string, brand: string, name: string, image: string | null = null, priv = false): WatchRef =>
  ({ id, brand, name, image, private: priv });
const BLANK: WatchRef = { id: "", brand: "", name: "", image: null, private: true };
const SUB = YW("w1", "Rolex", "Submariner", "https://x/sub.jpg");
const SPEEDY = YW("w2", "Omega", "Speedmaster");
const SECRET = YW("w9", "Patek", "Secret Nautilus", "https://x/secret.jpg", true);
const FAN = { kind: "fan" as const, name: "Fanny Fan", avatar: "https://x/fan.jpg", kudos: 6 };

const YEAR_FULL: YearRecap = {
  year: 2026, cutoff: "2026-12-11", displayName: "Alice <B> & Co", eligible: true, type: "rotator",
  slides: [
    { kind: "top", top: [{ watch: SUB, days: 90 }, { watch: SECRET, days: 60 }] },
    { kind: "comeback", watch: SECRET, gapDays: 75 },
    FAN,
  ],
  pub: {
    hero: SUB,
    numbers: [
      { key: "wears", value: 214 }, { key: "watches", value: 9 },
      { key: "readings", value: 31 }, { key: "best_rate", value: -2.4 },
    ],
    slides: [
      { kind: "numbers", wears: 214, days: 180, watches: 9 },
      { kind: "top", top: [{ watch: SUB, days: 90 }, { watch: BLANK, days: 60 }, { watch: SPEEDY, days: 30 }] },
      { kind: "day", dow: 3, wears: 40, watch: SUB },
      { kind: "month", month: 7, wears: 30, streak: { days: 21, start: "2026-07-01", end: "2026-07-21" } },
      { kind: "comeback", watch: BLANK, gapDays: 75 },
      { kind: "arrivals", count: 3, watches: [SPEEDY, BLANK] },
      { kind: "brands", brand: "Rolex", share: 42, basis: "wears" },
      { kind: "bench", readings: 31, watches: 4, ticks: 12345 },
      { kind: "accurate", watch: SPEEDY, rate: -2.4 },
      { kind: "kudos", received: 12, given: 7, post: { logId: "l1", watch: SUB, likes: 5, photoUrl: "https://x/post.jpg", public: true } },
    ],
  },
};

// Every watch private: nothing nameable, no hero, no brand slide, a kudos post
// that was not public (photo and log id removed).
const YEAR_PRIVATE: YearRecap = {
  year: 2026, cutoff: "2026-12-11", displayName: "Sam", eligible: true, type: "newcomer",
  slides: [
    { kind: "arrivals", count: 2, watches: [SECRET, SECRET] },
    { kind: "brands", brand: "Patek", share: 100, basis: "collection" },
    { kind: "kudos", received: 4, given: 0, post: { logId: "l9", watch: SECRET, likes: 3, photoUrl: "https://x/secret-post.jpg", public: false } },
    FAN,
  ],
  pub: {
    hero: null,
    numbers: [{ key: "arrivals", value: 2 }, { key: "kudos", value: 4 }],
    slides: [
      { kind: "arrivals", count: 2, watches: [BLANK, BLANK] },
      { kind: "kudos", received: 4, given: 0, post: { logId: "", watch: BLANK, likes: 3, photoUrl: null, public: false } },
    ],
  },
};

const YEAR_PAGE = {
  canonicalUrl: `${API}/functions/v1/share-recap?t=tok`,
  imageUrl: `${API}/functions/v1/share-recap?img=1&t=tok`,
  signupUrl: yearSignupUrl(2026),
};
const withoutStyle = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "");

Deno.test("isYearPeriod: exactly four digits, in range; a month is not a year", () => {
  assertEquals(isYearPeriod("2026"), true);
  assertEquals(isYearPeriod("2020"), true);
  for (const bad of [null, undefined, "", "2026-07", "26", "20266", " 2026", "2026 ", "abcd", "1999", "2101", "2O26"]) {
    assertEquals(isYearPeriod(bad as string), false, `should reject ${bad}`);
  }
});

Deno.test("yearSignupUrl is the one Make yours link", () => {
  assertEquals(yearSignupUrl(2026), "https://wrotate.com/?utm_source=year_recap&utm_campaign=2026");
});

Deno.test("renderYearPage: English page equals golden/year.html", () => {
  assertEquals(renderYearPage({ recap: YEAR_FULL, typeShare: 12, ...YEAR_PAGE }), golden("year"));
  assertEquals(renderYearPage({ recap: YEAR_FULL, typeShare: 12, ...YEAR_PAGE }, "en"), golden("year"));
});

Deno.test("renderYearPage: every watch private equals golden/year-private.html and names none of them", () => {
  const html = renderYearPage({ recap: YEAR_PRIVATE, typeShare: 9, ...YEAR_PAGE });
  assertEquals(html, golden("year-private"));
  for (const leak of ["Secret", "Nautilus", "Patek", "secret.jpg", "secret-post.jpg", "l9"]) {
    assertEquals(html.includes(leak), false, leak);
  }
  assertStringIncludes(html, "A private watch");
  assertStringIncludes(html, "2 watches added this year", "a private watch is still counted");
});

Deno.test("renderYearPage: no @username, no price, not the fan, nothing from the in-app slides", () => {
  for (const html of [
    renderYearPage({ recap: YEAR_FULL, typeShare: 12, ...YEAR_PAGE }),
    renderYearPage({ recap: YEAR_PRIVATE, typeShare: 9, ...YEAR_PAGE }),
  ]) {
    const body = withoutStyle(html);
    assertEquals(body.includes("@"), false, "no @");
    assertNotMatch(body, /[$€£]|price|value/i);
    for (const leak of ["Fanny", "fan.jpg", "Secret", "Patek"]) assertEquals(html.includes(leak), false, leak);
  }
});

Deno.test("renderYearPage: the member's words are escaped, the type and its share are shown", () => {
  const html = renderYearPage({ recap: YEAR_FULL, typeShare: 12, ...YEAR_PAGE });
  assertEquals(html.includes("Alice <B>"), false);
  assertStringIncludes(html, "Alice &lt;B&gt; &amp; Co");
  assertStringIncludes(html, ">The Rotator<");
  assertStringIncludes(html, "12% of members");
  assertStringIncludes(html, `href="https://wrotate.com/?utm_source=year_recap&amp;utm_campaign=2026" class="btn-cta">Make yours</a>`);
  assertStringIncludes(html, "-2.4");
});

Deno.test("renderYearPage: no type share means no % of members line", () => {
  const html = renderYearPage({ recap: YEAR_FULL, typeShare: null, ...YEAR_PAGE });
  assertEquals(html.includes("of members"), false);
  assertStringIncludes(html, ">The Rotator<");
});

Deno.test("renderYearPage: a fan slide that reached pub is still never shown", () => {
  const leaky = { ...YEAR_FULL, pub: { ...YEAR_FULL.pub, slides: [...YEAR_FULL.pub.slides, FAN] } };
  assertEquals(renderYearPage({ recap: leaky, typeShare: 12, ...YEAR_PAGE }).includes("Fanny"), false);
});

Deno.test("renderYearPage: every language and type renders with its lang and no leftover hole", () => {
  const types = ["daily", "loyalist", "weekender", "rotator", "regulator", "collector", "newcomer"] as const;
  for (const lang of LANGS) {
    for (const type of types) {
      for (const recap of [YEAR_FULL, YEAR_PRIVATE]) {
        const html = renderYearPage({ recap: { ...recap, type }, typeShare: 12, ...YEAR_PAGE }, lang);
        assertStringIncludes(html, `<html lang="${lang}">`);
        assertEquals(/\{[a-z]\}|undefined|NaN/.test(withoutStyle(html)), false, `${lang} ${type}`);
      }
    }
  }
  const de = renderYearPage({ recap: YEAR_FULL, typeShare: 12, ...YEAR_PAGE }, "de");
  assertStringIncludes(de, "Mittwoch");
  assertStringIncludes(de, "-2,4");
  assertEquals(de.includes("Make yours"), false);
});

// A count of one is singular wherever a label sits under it (2026-12-05 look
// pass: "1 WATCHES MEASURED"), and a count that came out 0 is not a stat.
const YEAR_ONES: YearRecap = {
  ...YEAR_FULL,
  pub: {
    hero: SPEEDY,
    numbers: [{ key: "wears", value: 12 }, { key: "arrivals", value: 1 }, { key: "readings", value: 1 }, { key: "days", value: 1 }],
    slides: [
      { kind: "numbers", wears: 12, days: 1, watches: 1 },
      { kind: "bench", readings: 2, watches: 1, ticks: 0 },
      { kind: "kudos", received: 3, given: 1, post: null },
    ],
  },
};
const cells = (html: string) =>
  [...html.matchAll(/<div class="rc-stat-val">([^<]*)<\/div><div class="rc-stat-lbl">([^<]*)<\/div>/g)].map((m) => `${m[1]} ${m[2]}`);

Deno.test("renderYearPage: one is singular, in every stat and every language", () => {
  assertEquals(cells(renderYearPage({ recap: YEAR_ONES, typeShare: 12, ...YEAR_PAGE })), [
    "12 Wears", "1 Watch added", "1 Reading", "1 Day",           // the summary numbers
    "12 Wears", "1 Day", "1 Watch",                            // the year in numbers
    "2 Readings", "1 Watch measured",                          // the timegrapher, no ticks
    "3 Received", "1 Given",
  ]);
  const de = cells(renderYearPage({ recap: YEAR_ONES, typeShare: 12, ...YEAR_PAGE }, "de"));
  for (const c of ["1 Hinzugefügte Uhr", "1 Messung", "1 Tag", "1 Uhr", "1 Uhr gemessen"]) assert(de.includes(c), `de ${c}: ${de}`);
  const es = cells(renderYearPage({ recap: YEAR_ONES, typeShare: 12, ...YEAR_PAGE }, "es"));
  for (const c of ["1 Reloj añadido", "1 Reloj medido", "1 Dado"]) assert(es.includes(c), `es ${c}: ${es}`);
  // More than one stays plural.
  assertStringIncludes(renderYearPage({ recap: YEAR_FULL, typeShare: 12, ...YEAR_PAGE }), "Watches measured");
  // Turkish never puts a plural noun after a number: one form for every count.
  const tr = cells(renderYearPage({ recap: YEAR_FULL, typeShare: 12, ...YEAR_PAGE }, "tr"));
  for (const c of ["214 Kullanım", "9 Saat", "31 Ölçüm", "180 Gün", "4 Ölçülen saat", "12.345 Dinlenen tik"]) assert(tr.includes(c), `tr ${c}: ${tr}`);
  assertEquals(tr.some((c) => /(ler|lar)$/.test(c)), false, `tr: ${tr}`);
  for (const [k, v] of Object.entries(SHARE_STRINGS.tr.year.stat)) assertEquals(v[0], v[1], `tr stat.${k}`);
  for (const k of ["benchWatches", "benchTicks", "given"] as const) assertEquals(SHARE_STRINGS.tr.year[k][0], SHARE_STRINGS.tr.year[k][1], `tr ${k}`);
});

Deno.test("renderYearPage: a stat that is 0 is left out (no ticks, no kudos given)", () => {
  const html = renderYearPage({ recap: YEAR_ONES, typeShare: 12, ...YEAR_PAGE });
  assertEquals(html.includes("Ticks heard") || html.includes("Tick heard"), false);
  const priv = renderYearPage({ recap: YEAR_PRIVATE, typeShare: 9, ...YEAR_PAGE });
  assertEquals(priv.includes(">Given<"), false, "given 0 is not shown");
  assertStringIncludes(priv, ">Received<");
  for (const lang of LANGS) {
    const page = renderYearPage({ recap: YEAR_ONES, typeShare: 12, ...YEAR_PAGE }, lang);
    assertEquals(cells(page).some((c) => c.startsWith("0 ")), false, lang);
  }
  // Ticks there: shown, and one tick is one.
  const tick = { ...YEAR_ONES, pub: { ...YEAR_ONES.pub, slides: [{ kind: "bench" as const, readings: 2, watches: 2, ticks: 1 }] } };
  assert(cells(renderYearPage({ recap: tick, typeShare: 12, ...YEAR_PAGE })).includes("1 Tick heard"));
});

Deno.test("generateYearSvg: a label under a 1 is singular", () => {
  const svg = generateYearSvg(YEAR_ONES, 12);
  for (const l of ["WATCH ADDED<", "READING<", "DAY<", "WEARS<"]) assertStringIncludes(svg, l);
  assertEquals(svg.includes("WATCHES ADDED"), false);
});

// The initials disc for a watch with no photo is the app's: the watch gold with
// black initials, not a pale grey that reads as a missing picture.
Deno.test("renderYearPage + generateYearSvg: a watch with no photo gets the gold initials disc", () => {
  const html = renderYearPage({ recap: YEAR_FULL, typeShare: 12, ...YEAR_PAGE });
  assertStringIncludes(html, `<div class="rc-thumb yr-ini">OS</div>`);
  assertStringIncludes(html, `:root { ${FIXED_TOKENS} }`);
  assertStringIncludes(html, ".yr-ini { background: var(--watch-default); color: var(--black); }");
  // A private watch is not an initials fallback: its disc stays empty and plain.
  assertStringIncludes(html, `<div class="rc-thumb"></div>`);
  // A photo is a photo.
  assertStringIncludes(html, `<div class="rc-thumb"><img src="https://x/sub.jpg"`);
  const svg = generateYearSvg(YEAR_ONES, 12);
  assertStringIncludes(svg, `fill="${FIXED_COLOURS["--watch-default"]}"/>`);
  assertStringIncludes(svg, `fill="${FIXED_COLOURS["--black"]}" font-family="Arial, Helvetica, sans-serif">OS</text>`);
  // The month page keeps its own look (golden/recap.html above) and never carries the year's tokens.
  assertEquals(renderRecapPage(RECAP).includes("--watch-default"), false);
});

// A long name wraps to a second line before it is cut; the line under it stays level with its neighbours'.
Deno.test("renderYearPage: the model is the name, the brand its own line under it", () => {
  const html = renderYearPage({ recap: YEAR_FULL, typeShare: 12, ...YEAR_PAGE });
  // On the podium: model, then the brand and the count together at the item's foot.
  assertStringIncludes(html, `<div class="rc-name">Speedmaster</div>
        <div class="yr-foot"><div class="yr-brand">Omega</div><div class="rc-count">30 days worn</div></div>`);
  // In the arrivals grid the brand is the foot.
  assertStringIncludes(html, `<div class="rc-name">Speedmaster</div>
        <div class="yr-foot"><div class="yr-brand">Omega</div></div>`);
  assertEquals(html.includes("Omega Speedmaster"), false, "never one brand + model label");
  // A hidden watch: one line, no brand line.
  assertStringIncludes(html, `<div class="rc-name">A private watch</div>
        <div class="yr-foot"><div class="rc-count">60 days worn</div></div>`);
  assertStringIncludes(html, ".yr-brand { font-size: var(--fs-sm); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }");
  assertStringIncludes(html, ".yr-foot { margin-top: auto; }");
});

Deno.test("renderYearPage: watch names wrap to two lines, then ellipsis", () => {
  const html = renderYearPage({ recap: YEAR_FULL, typeShare: 12, ...YEAR_PAGE });
  assertStringIncludes(html, ".rc-name { white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2;");
  assertStringIncludes(html, ".rc-item { display: flex; flex-direction: column; }");
});

// A link preview is the payload most recipients see: it must parse as XML.
function assertWellFormed(svg: string) {
  const stack: string[] = [];
  for (const m of svg.matchAll(/<(\/?)([a-zA-Z][\w:-]*)\b[^>]*?(\/?)>/g)) {
    if (m[3]) continue;
    if (m[1]) assertEquals(stack.pop(), m[2], "closing tag matches");
    else stack.push(m[2]);
  }
  assertEquals(stack, [], "every tag is closed");
  assertNotMatch(svg, /&(?!amp;|lt;|gt;|quot;|#\d+;)/, "every & is an entity");
}

Deno.test("generateYearSvg: well-formed 1200x630 with the type, numbers and hero", () => {
  const svg = generateYearSvg(YEAR_FULL, 12);
  assertWellFormed(svg);
  assertStringIncludes(svg, `width="1200" height="630"`);
  assertStringIncludes(svg, "2026 ON THE WRIST");
  assertStringIncludes(svg, "The Rotator");
  assertStringIncludes(svg, "12% of members");
  assertStringIncludes(svg, ">214<");
  assertStringIncludes(svg, "-2.4");
  assertStringIncludes(svg, "https://x/sub.jpg");
  assertStringIncludes(svg, "Alice &lt;B&gt; &amp; Co");
  assertStringIncludes(svg, "wrotate.com");
});

Deno.test("generateYearSvg: no hero, no share, private fixture, every language", () => {
  const svg = generateYearSvg(YEAR_PRIVATE, null);
  assertWellFormed(svg);
  assertStringIncludes(svg, "The Newcomer");
  assertEquals(svg.includes("of members"), false);
  for (const leak of ["Secret", "Patek", "Fanny", "<image"]) assertEquals(svg.includes(leak), false, leak);
  for (const lang of LANGS) assertWellFormed(generateYearSvg(YEAR_FULL, 12, lang));
  assertStringIncludes(generateYearSvg(YEAR_FULL, 12, "de"), "2026 AM HANDGELENK");
  const hostile = generateYearSvg({ ...YEAR_FULL, displayName: "</text><script>alert(1)</script>" }, 12);
  assertNotMatch(hostile, /<script>/);
});

// The public link serves a year only when it is live, except for internal
// accounts (so the owner can check a real link before launch), and never a
// row that is missing, not eligible or not the stored shape.
Deno.test("yearViewable: live, or internal before launch; never a bad row", () => {
  const row = { payload: YEAR_FULL, eligible: true };
  const live = { live: true }, dark = { live: false };
  assertEquals(yearViewable(null, live, false), false, "no row");
  assertEquals(yearViewable(null, live, true), false, "no row, even internal");
  assertEquals(yearViewable({ ...row, eligible: false }, live, true), false, "not eligible");
  assertEquals(yearViewable(row, null, true), false, "no meta");
  assertEquals(yearViewable(row, dark, false), false, "not live, not internal");
  assertEquals(yearViewable(row, {}, false), false, "live missing counts as not live");
  assertEquals(yearViewable(row, dark, true), true, "not live, internal");
  assertEquals(yearViewable(row, live, false), true, "live");
  for (const payload of [null, "x", {}, { ...YEAR_FULL, pub: null }, { ...YEAR_FULL, pub: { ...YEAR_FULL.pub, slides: null } }, { ...YEAR_FULL, pub: { ...YEAR_FULL.pub, numbers: undefined } }]) {
    assertEquals(yearViewable({ payload, eligible: true }, live, true), false, `malformed ${JSON.stringify(payload)?.slice(0, 40)}`);
  }
});

// build-year-recap blanks private watches and strips non-public photos; the
// page checks again, so a pub written wrong still names and pictures nothing.
Deno.test("renderYearPage: an un-blanked private watch in pub is never named or pictured", () => {
  const leaky: YearRecap = {
    ...YEAR_FULL,
    pub: {
      hero: SECRET,
      numbers: YEAR_FULL.pub.numbers,
      slides: [
        { kind: "top", top: [{ watch: SECRET, days: 60 }, { watch: SUB, days: 30 }] },
        { kind: "comeback", watch: SECRET, gapDays: 90 },
        { kind: "accurate", watch: SECRET, rate: 1 },
        { kind: "kudos", received: 5, given: 1, post: { logId: "l9", watch: SECRET, likes: 4, photoUrl: "https://x/secret-post.jpg", public: true } },
      ],
    },
  };
  const html = renderYearPage({ recap: leaky, typeShare: 12, ...YEAR_PAGE });
  const svg = generateYearSvg(leaky, 12);
  for (const leak of ["Secret", "Nautilus", "Patek", "secret.jpg", "secret-post.jpg"]) {
    assertEquals(html.includes(leak), false, `page: ${leak}`);
    assertEquals(svg.includes(leak), false, `svg: ${leak}`);
  }
  assertStringIncludes(html, "A private watch");
  assertStringIncludes(html, `<div class="rc-name">Submariner</div>`);
});

Deno.test("renderYearPage: a post that was not public shows no photo, even with a photoUrl", () => {
  const leaky: YearRecap = {
    ...YEAR_FULL,
    pub: {
      ...YEAR_FULL.pub,
      slides: [{ kind: "kudos", received: 5, given: 1, post: { logId: "l1", watch: SUB, likes: 4, photoUrl: "https://x/post.jpg", public: false } }],
    },
  };
  const html = renderYearPage({ recap: leaky, typeShare: 12, ...YEAR_PAGE });
  assertEquals(html.includes("post.jpg"), false);
  assertEquals(html.includes("yr-photo\""), false);
  assertStringIncludes(html, "4 likes on the most-liked post", "the post is still counted");
});

// The longest labels (watches added, best rate) beside a hero, four to a row:
// every language fits them whole, with no ellipsis.
Deno.test("generateYearSvg: number labels are never cut, in any language", () => {
  const long: YearRecap = {
    ...YEAR_FULL,
    displayName: "Al",
    pub: {
      ...YEAR_FULL.pub,
      hero: YW("w1", "Rolex", "Sub"),
      numbers: [{ key: "arrivals", value: 3 }, { key: "best_rate", value: 1.5 }, { key: "readings", value: 31 }, { key: "watches", value: 9 }],
    },
  };
  for (const lang of LANGS) {
    const svg = generateYearSvg(long, 12, lang);
    assertEquals(svg.includes("…"), false, lang);
    let labels = 0;
    for (const m of svg.matchAll(/y="474" font-size="(\d+)"[^>]*letter-spacing="(\d)">([^<]*)</g)) {
      const size = Number(m[1]), spacing = Number(m[2]), label = m[3];
      labels++;
      // the same estimate the layout uses: 0.7em a capital plus the spacing, in a
      // (1110 - 460) / 4 = 162.5px column less 12
      assert(label.length * (0.7 * size + spacing) <= 150.5, `${lang} ${label} at ${size}px`);
      assert(size >= 10, `${lang} ${label} readable`);
    }
    assertEquals(labels, 4, lang);
  }
  // Spacing is dropped only where the spaced label cannot fit at 10px.
  assertStringIncludes(generateYearSvg(long, 12, "pt"), `letter-spacing="0">RELÓGIOS ADICIONADOS<`);
  assertStringIncludes(generateYearSvg(long, 12, "en"), `letter-spacing="1">WATCHES ADDED<`);
});

// A value never runs into the next column: the widest rate ("-59.9 s/d") and a
// five-digit count shrink to fit, by the layout's estimate (0.6em a digit, ~50px unit).
Deno.test("generateYearSvg: number values fit their column, in any language", () => {
  const wide: YearRecap = {
    ...YEAR_FULL,
    pub: {
      ...YEAR_FULL.pub,
      numbers: [{ key: "best_rate", value: -59.9 }, { key: "wears", value: 12345 }, { key: "readings", value: 31 }, { key: "watches", value: 9 }],
    },
  };
  for (const lang of LANGS) {
    const values = [...generateYearSvg(wide, 12, lang).matchAll(/y="440" font-size="(\d+)"[^>]*>([^<]*)(<tspan)?/g)];
    assertEquals(values.length, 4, lang);
    for (const [, size, text, unit] of values) {
      assert(text.length * 0.6 * Number(size) + (unit ? 50 : 0) <= 150.5, `${lang} ${text} at ${size}px`);
    }
    assertEquals(values[2][1], "52", `${lang}: a short value keeps the full size`);
  }
});

// ── A post's photo_url is a URL or a JSON array of URLs, videos among them ──
// (parsePhotoUrl in index.html). The page shows one still: the first entry
// that is not a video, or nothing.
import { postStillPublic, publicBrandSet, publicWatchIdSet, redactYear, stillPhoto, yearRefs } from "./year.ts";

Deno.test("stillPhoto: a plain image URL is itself", () => {
  assertEquals(stillPhoto("https://x/post.jpg"), "https://x/post.jpg");
  assertEquals(stillPhoto("https://x/post.jpg?v=2"), "https://x/post.jpg?v=2");
});

Deno.test("stillPhoto: an array gives its first still, skipping videos and non-strings", () => {
  assertEquals(stillPhoto(JSON.stringify(["https://x/clip.mp4", 7, "", "https://x/b.jpg", "https://x/c.jpg"])), "https://x/b.jpg");
  assertEquals(stillPhoto(JSON.stringify(["https://x/a.jpg", "https://x/b.jpg"])), "https://x/a.jpg");
});

Deno.test("stillPhoto: video only, malformed JSON, empty, or not a string means no photo", () => {
  for (const bad of [
    JSON.stringify(["https://x/a.mp4", "https://x/b.MOV?token=1", "https://x/c.webm", "https://x/d.m3u8"]),
    "https://x/clip.mp4", "https://x/clip.mov?x=1",
    "[not json", "[]", JSON.stringify([null, 3]), "[{\"a\":1}]", "", null, undefined,
  ]) {
    assertEquals(stillPhoto(bad as string | null), null, String(bad));
  }
});

Deno.test("renderYearPage: a multi-photo post shows its first still, never the raw array", () => {
  const raw = JSON.stringify(["https://x/clip.mp4", "https://x/still.jpg"]);
  const multi: YearRecap = {
    ...YEAR_FULL,
    pub: { ...YEAR_FULL.pub, slides: [{ kind: "kudos", received: 5, given: 1, post: { logId: "l1", watch: SUB, likes: 4, photoUrl: raw, public: true } }] },
  };
  const html = renderYearPage({ recap: multi, typeShare: 12, ...YEAR_PAGE });
  assertStringIncludes(html, `<img class="yr-photo" src="https://x/still.jpg"`);
  assertEquals(html.includes("clip.mp4"), false);
  assertEquals(html.includes("[&quot;"), false);
  const video: YearRecap = {
    ...YEAR_FULL,
    pub: { ...YEAR_FULL.pub, slides: [{ kind: "kudos", received: 5, given: 1, post: { logId: "l1", watch: SUB, likes: 4, photoUrl: JSON.stringify(["https://x/clip.mp4"]), public: true } }] },
  };
  const vhtml = renderYearPage({ recap: video, typeShare: 12, ...YEAR_PAGE });
  assertEquals(vhtml.includes("yr-photo\""), false, "a video-only post shows no picture");
  assertStringIncludes(vhtml, "4 likes on the most-liked post", "the post is still shown");
});

// ── Privacy changed after the freeze ────────────────────────────────────────
// The numbers are frozen; who may be named is not. index.ts reads the watches
// and the post the page would show, as they are now, and redactYear blanks
// whatever is no longer public.
const ROLEX = new Set(["rolex"]);

Deno.test("yearRefs: every watch id pub names, once, the kudos post's log id and the brand", () => {
  assertEquals(yearRefs(YEAR_FULL), { watchIds: ["w1", "w2"], postLogId: "l1", brand: "Rolex" });
  assertEquals(yearRefs(YEAR_PRIVATE), { watchIds: [], postLogId: null, brand: null });
});

Deno.test("publicWatchIdSet and postStillPublic: the monthly page's rules, as the rows stand now", () => {
  assertEquals(
    [...publicWatchIdSet([
      { id: "a", watch_privacy: null }, { id: "b", watch_privacy: "public" }, { id: "c", watch_privacy: "" },
      { id: "d", watch_privacy: "private" }, { id: "e", watch_privacy: "followers" },
    ], "public")].sort(),
    ["a", "b", "c"],
  );
  // Only a public collection has public watches: in anything else none is
  // named, not even a watch set to "public" itself.
  for (const vis of ["friends", "followers", "private", null, undefined, ""]) {
    assertEquals(
      [...publicWatchIdSet([
        { id: "a", watch_privacy: null }, { id: "b", watch_privacy: "public" }, { id: "c", watch_privacy: "" },
        { id: "d", watch_privacy: "private" },
      ], vis)],
      [],
      `collection ${vis}`,
    );
  }
  assertEquals(publicWatchIdSet(null, "public").size, 0);
  assertEquals(postStillPublic({ visibility: "public", moderation_status: null }), true);
  assertEquals(postStillPublic({ visibility: "public", moderation_status: "flagged" }), false);
  assertEquals(postStillPublic({ visibility: "followers", moderation_status: null }), false);
  assertEquals(postStillPublic(null), false, "a deleted post");
});

Deno.test("redactYear: a watch made private or deleted after the freeze is blanked everywhere; numbers stay", () => {
  const out = redactYear(YEAR_FULL, new Set(["w2"]), true, ROLEX);   // w1 (Submariner) is no longer public
  const html = renderYearPage({ recap: out, typeShare: 12, ...YEAR_PAGE });
  const svg = generateYearSvg(out, 12);
  for (const leak of ["Submariner", "sub.jpg", "post.jpg"]) {
    assertEquals(html.includes(leak), false, `page: ${leak}`);
    assertEquals(svg.includes(leak), false, `svg: ${leak}`);
  }
  assertStringIncludes(html, "Speedmaster", "a watch still public is still named");
  assertEquals(out.pub.hero, null);
  assertEquals(out.pub.numbers, YEAR_FULL.pub.numbers);
  assertEquals(out.pub.slides.length, YEAR_FULL.pub.slides.length);
  const kudos = out.pub.slides.find((s) => s.kind === "kudos") as Extract<Slide, { kind: "kudos" }>;
  assertEquals(kudos.post, { logId: "", watch: BLANK, likes: 5, photoUrl: null, public: false });
  assertEquals(kudos.received, 12);
  assertStringIncludes(html, "214");
  // the stored recap is untouched
  assertEquals(YEAR_FULL.pub.hero, SUB);
});

Deno.test("redactYear: a post no longer public loses its photo, its watch stays named", () => {
  const out = redactYear(YEAR_FULL, new Set(["w1", "w2"]), false, ROLEX);
  const html = renderYearPage({ recap: out, typeShare: 12, ...YEAR_PAGE });
  assertEquals(html.includes("post.jpg"), false);
  assertStringIncludes(html, "sub.jpg", "the hero is still public");
  const kudos = out.pub.slides.find((s) => s.kind === "kudos") as Extract<Slide, { kind: "kudos" }>;
  assertEquals(kudos.post, { logId: "", watch: SUB, likes: 5, photoUrl: null, public: false });
});

Deno.test("redactYear: nothing still public (or a failed lookup) blanks every watch and the photo", () => {
  const out = redactYear(YEAR_FULL, new Set(), false, new Set());
  const html = renderYearPage({ recap: out, typeShare: 12, ...YEAR_PAGE });
  for (const leak of ["Submariner", "Speedmaster", "Rolex", "sub.jpg", "post.jpg"]) {
    assertEquals(html.includes(leak), false, leak);
  }
  assertStringIncludes(html, "A private watch");
  assertStringIncludes(html, "3 watches added this year", "still counted");
});

Deno.test("redactYear: everything still public changes nothing", () => {
  assertEquals(redactYear(YEAR_FULL, new Set(["w1", "w2"]), true, ROLEX), YEAR_FULL);
  assertEquals(renderYearPage({ recap: redactYear(YEAR_FULL, new Set(["w1", "w2"]), true, ROLEX), typeShare: 12, ...YEAR_PAGE }), golden("year"));
});

Deno.test("publicBrandSet: the brands public watches carry now, trimmed and lower-cased", () => {
  assertEquals(
    [...publicBrandSet([
      { watch_privacy: null, brand: " Rolex " }, { watch_privacy: "public", brand: "OMEGA" }, { watch_privacy: "", brand: "Seiko" },
      { watch_privacy: "private", brand: "Patek" }, { watch_privacy: "followers", brand: "Tudor" },
      { watch_privacy: null, brand: null }, { watch_privacy: null, brand: "  " },
    ], "public")].sort(),
    ["omega", "rolex", "seiko"],
  );
  assertEquals(
    [...publicBrandSet([{ watch_privacy: null, brand: "Rolex" }, { watch_privacy: "public", brand: "OMEGA" }], "friends")],
    [],
  );
  assertEquals(publicBrandSet(null, "public").size, 0);
});

Deno.test("redactYear: a brand no public watch carries now is left out; one that is still carried stays", () => {
  // Every Rolex made private after the freeze: the brand and its share go, the rest stays.
  const out = redactYear(YEAR_FULL, new Set(["w1", "w2"]), true, new Set(["omega"]));
  assertEquals(out.pub.slides.some((s) => s.kind === "brands"), false);
  assertEquals(out.pub.slides.length, YEAR_FULL.pub.slides.length - 1);
  assertEquals(out.pub.numbers, YEAR_FULL.pub.numbers);
  const html = renderYearPage({ recap: out, typeShare: 12, ...YEAR_PAGE });
  assertEquals(html.includes("42%"), false);
  assertEquals(html.includes(SHARE_STRINGS.en.year.brandsTitle), false);
  assertStringIncludes(html, "Submariner", "the watches still public are still named");
  // Compared ignoring case and the spaces around it.
  const spaced = { ...YEAR_FULL, pub: { ...YEAR_FULL.pub, slides: [{ kind: "brands" as const, brand: " rolex", share: 42, basis: "wears" as const }] } };
  assertEquals(redactYear(spaced, new Set(), true, ROLEX).pub.slides.length, 1);
  // A failed lookup hands an empty set: the brand is not shown.
  assertEquals(redactYear(YEAR_FULL, new Set(["w1", "w2"]), true, new Set()).pub.slides.some((s) => s.kind === "brands"), false);
});

// A type held by almost nobody rounds to 0%: the line is left out, as in the app.
Deno.test("renderYearPage + generateYearSvg: a 0% type share is not shown", () => {
  assertEquals(renderYearPage({ recap: YEAR_FULL, typeShare: 0, ...YEAR_PAGE }).includes("of members"), false);
  assertEquals(generateYearSvg(YEAR_FULL, 0).includes("of members"), false);
  assertStringIncludes(generateYearSvg(YEAR_FULL, 12), "12% of members");
});

// ── The link preview as a picture (year-cards/<token>.jpg) ──────────────────
// The app uploads a 1200x630 JPEG of the same summary. The page points
// og:image at it only when it exists and today's redaction removed nothing;
// otherwise the SVG, exactly as before (the golden still holds).
import { redactionRemovedNothing, YEAR_CARD_SIZE, yearCardExists, yearCardPlan, yearCardUrl, yearPreviewImage } from "./year.ts";

const SVG_URL = YEAR_PAGE.imageUrl;
const CARD_URL = "https://api.wrotate.com/storage/v1/object/public/year-cards/tok.jpg";

Deno.test("yearCardUrl: the public storage URL on api.wrotate.com, token escaped", () => {
  assertEquals(yearCardUrl("tok"), CARD_URL);
  assertEquals(yearCardUrl("a/b c"), "https://api.wrotate.com/storage/v1/object/public/year-cards/a%2Fb%20c.jpg");
});

Deno.test("redactionRemovedNothing: true only when today's privacy left pub as it was frozen", () => {
  const still = redactYear(YEAR_FULL, new Set(["w1", "w2"]), true, ROLEX);
  assertEquals(redactionRemovedNothing(YEAR_FULL, still), true);
  assertEquals(redactionRemovedNothing(YEAR_PRIVATE, redactYear(YEAR_PRIVATE, new Set(), false, new Set())), true, "nothing was nameable to begin with");
  // A watch made private, a post no longer public, a brand no longer carried, a failed lookup.
  assertEquals(redactionRemovedNothing(YEAR_FULL, redactYear(YEAR_FULL, new Set(["w2"]), true, ROLEX)), false);
  assertEquals(redactionRemovedNothing(YEAR_FULL, redactYear(YEAR_FULL, new Set(["w1", "w2"]), false, ROLEX)), false);
  assertEquals(redactionRemovedNothing(YEAR_FULL, redactYear(YEAR_FULL, new Set(["w1", "w2"]), true, new Set())), false);
  assertEquals(redactionRemovedNothing(YEAR_FULL, redactYear(YEAR_FULL, new Set(), false, new Set())), false);
});

Deno.test("yearCardExists: a 2xx answer is a picture; a miss, an error or a throw is not", async () => {
  assertEquals(await yearCardExists(() => Promise.resolve({ ok: true })), true);
  assertEquals(await yearCardExists(() => Promise.resolve({ ok: false })), false);
  assertEquals(await yearCardExists(() => Promise.reject(new Error("timeout"))), false);
  assertEquals(await yearCardExists(() => { throw new Error("sync"); }), false);
});

Deno.test("yearPreviewImage: the JPEG only when it exists and nothing was redacted; else the SVG", () => {
  assertEquals(yearPreviewImage(SVG_URL, CARD_URL, true, true), { url: CARD_URL, size: YEAR_CARD_SIZE });
  assertEquals(yearPreviewImage(SVG_URL, CARD_URL, true, false), { url: SVG_URL }, "no picture uploaded");
  assertEquals(yearPreviewImage(SVG_URL, CARD_URL, false, true), { url: SVG_URL }, "redacted since the upload");
  assertEquals(yearPreviewImage(SVG_URL, CARD_URL, false, false), { url: SVG_URL });
  assertEquals(YEAR_CARD_SIZE, { width: 1200, height: 630, type: "image/jpeg" });
});

Deno.test("renderYearPage: with the JPEG, og:image and twitter:image point at it with its size and type; nothing else moves", () => {
  const html = renderYearPage({ recap: YEAR_FULL, typeShare: 12, ...YEAR_PAGE, imageUrl: CARD_URL, imageSize: YEAR_CARD_SIZE });
  const head = html.slice(0, html.indexOf("<style>"));
  assertStringIncludes(head, `<meta property="og:image" content="${CARD_URL}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:type" content="image/jpeg">
  <meta property="og:url"`);
  assertStringIncludes(head, `<meta name="twitter:card" content="summary_large_image">`);
  assertStringIncludes(head, `<meta name="twitter:image" content="${CARD_URL}">`);
  assertEquals(head.includes("img=1"), false);
  // The same page as the golden once the image lines are put back.
  const back = html
    .replace(/\n  <meta property="og:image:(width|height|type)" content="[^"]*">/g, "")
    .replaceAll(CARD_URL, SVG_URL.replaceAll("&", "&amp;"));
  assertEquals(back, golden("year"));
  // Without a size the SVG page is byte for byte as before.
  assertEquals(renderYearPage({ recap: YEAR_FULL, typeShare: 12, ...YEAR_PAGE, imageSize: undefined }), golden("year"));
});

// The stored payload is jsonb: Postgres hands its keys back shortest first
// (id, name, brand, image, private), not in BLANK's order. A watch that was
// already blanked at the freeze is not a removal.
Deno.test("redactionRemovedNothing: key order from the database does not count as a change", () => {
  const fromDb = JSON.parse(JSON.stringify(YEAR_FULL).replaceAll(
    `{"id":"","brand":"","name":"","image":null,"private":true}`,
    `{"id":"","name":"","brand":"","image":null,"private":true}`,
  )) as YearRecap;
  assert(JSON.stringify(fromDb).includes(`{"id":"","name":"","brand":""`), "fixture really has the database's order");
  const shown = redactYear(fromDb, new Set(["w1", "w2"]), true, ROLEX);
  assertEquals(redactionRemovedNothing(fromDb, shown), true);
  const page = yearPreviewImage(SVG_URL, CARD_URL, redactionRemovedNothing(fromDb, shown), true);
  assertEquals(page.url, CARD_URL, "the JPEG is used");
  const privFromDb = JSON.parse(JSON.stringify(YEAR_PRIVATE).replaceAll(`"brand":"","name":""`, `"name":"","brand":""`)) as YearRecap;
  assertEquals(redactionRemovedNothing(privFromDb, redactYear(privFromDb, new Set(), false, new Set())), true);
  // A real removal of each kind still counts, whatever the key order.
  assertEquals(redactionRemovedNothing(fromDb, redactYear(fromDb, new Set(["w2"]), true, ROLEX)), false, "a watch made private");
  assertEquals(redactionRemovedNothing(fromDb, redactYear(fromDb, new Set(["w1", "w2"]), false, ROLEX)), false, "a post no longer public");
  assertEquals(redactionRemovedNothing(fromDb, redactYear(fromDb, new Set(["w1", "w2"]), true, new Set(["omega"]))), false, "a brand hidden");
  assertEquals(redactionRemovedNothing(fromDb, redactYear(fromDb, new Set(), false, new Set())), false, "a failed lookup");
});

Deno.test("yearCardPlan: a year page looks for the picture while nothing was redacted, deletes it once something was; a month page neither", () => {
  assertEquals(yearCardPlan("2026", true, false), { check: true, remove: false });
  assertEquals(yearCardPlan("2026", false, false), { check: false, remove: true });
  for (const month of ["2026-07", "2026-12"]) {
    for (const [unchanged, failed] of [[true, false], [false, false], [false, true]]) {
      assertEquals(yearCardPlan(month, unchanged, failed), { check: false, remove: false });
    }
  }
  assertEquals(yearCardPlan("", false, false), { check: false, remove: false });
});

// The three cases a year page meets, end to end through the choice: what the
// privacy read said, then what the page shows and whether the picture goes.
// A failed read is unknown, not a removal: the page fails closed (everything
// blanked, the SVG) but the picture stays for the next view.
Deno.test("year card: failed read -> SVG, no delete; a real removal -> SVG and delete; nothing removed -> JPEG, no delete", () => {
  const serve = (shown: YearRecap, readFailed: boolean, exists = true) => {
    const unchanged = redactionRemovedNothing(YEAR_FULL, shown);
    const plan = yearCardPlan("2026", unchanged, readFailed);
    return { image: yearPreviewImage(SVG_URL, CARD_URL, unchanged, plan.check && exists).url, remove: plan.remove };
  };
  // The failed read: redactYear with nothing public, as index.ts does.
  assertEquals(serve(redactYear(YEAR_FULL, new Set(), false, new Set()), true), { image: SVG_URL, remove: false });
  assertEquals(serve(redactYear(YEAR_FULL, new Set(["w2"]), true, ROLEX), false), { image: SVG_URL, remove: true });
  assertEquals(serve(redactYear(YEAR_FULL, new Set(["w1", "w2"]), true, new Set()), false), { image: SVG_URL, remove: true });
  assertEquals(serve(redactYear(YEAR_FULL, new Set(["w1", "w2"]), true, ROLEX), false), { image: CARD_URL, remove: false });
  assertEquals(serve(redactYear(YEAR_FULL, new Set(["w1", "w2"]), true, ROLEX), false, false), { image: SVG_URL, remove: false }, "not uploaded");
  // A failed read never deletes, even when the year happened to have nothing nameable.
  assertEquals(yearCardPlan("2026", true, true), { check: false, remove: false });
});

// ── Weekly fixes 2026-12-06 ──────────────────────────────────────────────────
import { liveDisplayName, YEAR_STORE_LINKS } from "./year.ts";

// The shape build-year-recap stored before it wrote `public: false` for a
// withheld photo: a public post of a private watch, frozen with no log id, no
// photo, a blank watch and `public: true`. Nothing is left to re-read, so
// serving it must not count as a removal (which deletes the uploaded picture).
Deno.test("redactYear: a post withheld at the freeze is left as stored, whatever its `public` says", () => {
  const withheld = (pub: boolean): YearRecap => ({
    ...YEAR_FULL,
    pub: {
      ...YEAR_FULL.pub,
      slides: YEAR_FULL.pub.slides.map((s) => s.kind === "kudos" && s.post
        ? { ...s, post: { ...s.post, logId: "", watch: { id: "", brand: "", name: "", image: null, private: true }, photoUrl: null, public: pub } }
        : s),
    },
  });
  for (const pub of [true, false]) {
    const stored = withheld(pub);
    // The post lookup finds nothing (no id), so postIsPublic is false.
    const shown = redactYear(stored, new Set(["w1", "w2"]), false, ROLEX);
    assertEquals(redactionRemovedNothing(stored, shown), true, `public: ${pub}`);
    const post = shown.pub.slides.find((s) => s.kind === "kudos") as Extract<Slide, { kind: "kudos" }>;
    assertEquals(post.post?.photoUrl, null);
    assertEquals(post.post?.watch.name, "");
    assertNotMatch(renderYearPage({ recap: shown, typeShare: 12, ...YEAR_PAGE }), /class="yr-photo"/);
  }
});

Deno.test("liveDisplayName: today's profile name; the frozen one only when the profile could not be read", () => {
  assertEquals(liveDisplayName("Old", { display_name: "New" }), "New");
  assertEquals(liveDisplayName("Old", { display_name: "Old" }), "Old");
  assertEquals(liveDisplayName("Old", { display_name: null }), "");
  assertEquals(liveDisplayName("Old", {}), "");
  assertEquals(liveDisplayName("Old", null), "", "a profile that is gone has no name");
  assertEquals(liveDisplayName("Old", undefined), "Old", "a failed read keeps the stored name");
});

Deno.test("year page: both stores are one tap away and carry the year's source; the type line says what the share is of", () => {
  const html = renderYearPage({ recap: YEAR_FULL, typeShare: 12, ...YEAR_PAGE });
  for (const l of YEAR_STORE_LINKS) assertStringIncludes(html, `>${l.label}</a>`);
  assertStringIncludes(html, "id6760091102?ct=year_recap");
  assertStringIncludes(html, "referrer=utm_source%3Dyear_recap");
  assertStringIncludes(html, "12% of members got this type");
  assertNotMatch(html, /kudos/i);
  assertNotMatch(html, /s\/d</);
  // The link preview keeps the short line and says what the number is.
  const svg = generateYearSvg(YEAR_FULL, 12);
  assertStringIncludes(svg, ">12% of members<");
  assertStringIncludes(svg, "MOST ACCURATE");
  assertStringIncludes(svg, " s/day</tspan>");
  for (const lang of LANGS) {
    const Y = SHARE_STRINGS[lang].year;
    assert(Y.perDay.startsWith("s/"), lang);
    assert(Y.ofMembersType.includes("{n}") && Y.ofMembersType.length > Y.ofMembers.length, lang);
  }
});

Deno.test("month page: its links carry their own source", () => {
  const html = renderRecapPage(RECAP);
  assertStringIncludes(html, 'href="https://wrotate.com/open?utm_source=share_recap"');
  assertNotMatch(html, /href="https:\/\/wrotate\.com\/(open)?"/);
});

Deno.test("publicCollectionVisibility: only a public profile keeps its collection setting", async () => {
  const { publicCollectionVisibility, publicWatchIdSet } = await import("./year.ts");
  assertEquals(publicCollectionVisibility("public", "public"), "public");
  assertEquals(publicCollectionVisibility(null, "public"), "public");
  assertEquals(publicCollectionVisibility("public", null), null);
  for (const p of ["followers", "private", "friends_only", "anything"]) assertEquals(publicCollectionVisibility(p, "public"), "private");
  // A followers-only profile with the default public collection names no watch.
  const rows = [{ id: "a", watch_privacy: null }, { id: "b", watch_privacy: "public" }];
  assertEquals(publicWatchIdSet(rows, publicCollectionVisibility("followers", "public")).size, 0);
  assertEquals(publicWatchIdSet(rows, publicCollectionVisibility("public", "public")).size, 2);
});
