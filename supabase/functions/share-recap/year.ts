// share-recap, year mode: the public face of a member's "Year on the wrist".
// Pure, like lib.ts: index.ts loads the stored year and calls these.
//
// A stranger opens the link the member shared; the link preview is the same
// summary as the picture in the app. Both read ONLY recap.pub, the display
// name, the type and its share. The stored recap also carries the member's own
// in-app slides (private watches named, the biggest fan), which never leave
// here: pub is the privacy boundary build-year-recap drew, and this file stays
// inside it. A blanked watch is shown as "A private watch" and still counted.
// pub is frozen like the numbers, but privacy is not: before rendering,
// index.ts passes it through redactYear with the watches and post as they are
// now, so what the member has since made private stops being named.
// Every string a member wrote (display name, watch, brand, photo URL) is escaped.
import { FIXED_COLOURS, FIXED_TOKENS, LIGHT_COLOURS } from "../_shared/page-tokens.ts";
import { count, fill, LOCALES, num } from "../_shared/lang.ts";
import type { Lang, Plural } from "../_shared/lang.ts";
import { SHARE_STRINGS } from "../_shared/share-strings.ts";
import type { CardNumber, Slide, WatchRef, YearRecap } from "../_shared/year-recap-types.ts";
import { esc, htmlPage, initials, isYearPeriod, monthLabel } from "./lib.ts";

// Whether a stored year may be shown on its public link: the member's row is
// eligible and well-formed, and the year is live, or the member is an internal
// account (so the owner can check a real link from a test account before
// launch, as year_recap_get allows in the app). Everyone else waits for live.
export function yearViewable(
  row: { payload?: unknown; eligible?: unknown } | null | undefined,
  meta: { live?: unknown } | null | undefined,
  isInternal: boolean,
): boolean {
  if (!row || row.eligible !== true || !meta) return false;
  if (meta.live !== true && !isInternal) return false;
  const recap = row.payload as YearRecap | null | undefined;
  return !!recap && typeof recap === "object" && !!recap.pub && typeof recap.pub === "object" &&
    Array.isArray(recap.pub.numbers) && Array.isArray(recap.pub.slides) &&
    typeof recap.year === "number" && typeof recap.type === "string";
}

// ── Privacy as it stands now ────────────────────────────────────────────────
// The stored numbers are frozen; who and what may be named is not. A watch the
// member made private or deleted after the build, or a post they made
// non-public or deleted (or that was moderated), stops being named or pictured
// on the link they shared, and a top brand that no public watch carries any
// more stops being shown. index.ts reads the rows named here and hands the
// answer to redactYear; when it cannot tell, it hands empty sets, and every
// watch, the photo and the brand are left out.

const BLANK: WatchRef = { id: "", brand: "", name: "", image: null, private: true };

// The watch ids pub names (hero and every slide, once each, in order), the
// log id of the kudos post whose photo it shows (pub keeps that id only when
// it may show the photo) and the top brand it shows.
export function yearRefs(recap: YearRecap): { watchIds: string[]; postLogId: string | null; brand: string | null } {
  const ids = new Set<string>();
  const add = (w: WatchRef | null | undefined) => { if (w && w.id) ids.add(w.id); };
  let postLogId: string | null = null;
  let brand: string | null = null;
  add(recap.pub.hero);
  for (const s of recap.pub.slides) {
    switch (s.kind) {
      case "top": s.top.forEach((t) => add(t.watch)); break;
      case "day": add(s.watch); break;
      case "comeback": case "accurate": add(s.watch); break;
      case "arrivals": s.watches.forEach(add); break;
      case "kudos":
        if (s.post) { add(s.post.watch); if (s.post.logId) postLogId = s.post.logId; }
        break;
      case "brands": brand = s.brand; break;
    }
  }
  return { watchIds: [...ids], postLogId, brand };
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

// build-year-recap's rule (publiclyNameable), which is the app's own: the
// member's collection is public AND the watch is "public" or has no setting of
// its own. In a followers, close-friends or private collection no watch is public.
const shownPublicly = (privacy: string | null | undefined, collectionVisibility: string | null | undefined) =>
  collectionVisibility === "public" && (!privacy || privacy === "public");

// The watches that may be named now. A watch missing from the rows (deleted)
// is not in the set.
export function publicWatchIdSet(
  rows: { id: string; watch_privacy: string | null }[] | null | undefined,
  collectionVisibility: string | null | undefined,
): Set<string> {
  return new Set((rows || []).filter((w) => shownPublicly(w.watch_privacy, collectionVisibility)).map((w) => w.id));
}

// The brands the member's public watches carry now, as build-year-recap groups
// them: trimmed, case ignored. A watch with no brand carries none.
const brandKey = (b: string | null | undefined) => (b || "").trim().toLowerCase();
export function publicBrandSet(
  rows: { watch_privacy: string | null; brand: string | null }[] | null | undefined,
  collectionVisibility: string | null | undefined,
): Set<string> {
  return new Set(
    (rows || []).filter((w) => shownPublicly(w.watch_privacy, collectionVisibility)).map((w) => brandKey(w.brand)).filter(Boolean),
  );
}

// share-post's rule: public and never moderated. A deleted post is null.
export function postStillPublic(row: { visibility: string | null; moderation_status: string | null } | null | undefined): boolean {
  return !!row && row.visibility === "public" && row.moderation_status == null;
}

// pub with every watch that is not in publicWatchIds blanked (a hero that is
// no longer public is dropped), the post's photo removed unless the post is
// still public and its watch still nameable, and the brands slide left out
// unless its brand is in publicBrands. Numbers, counts and the order of the
// other slides are untouched; so is the stored recap.
export function redactYear(
  recap: YearRecap, publicWatchIds: Set<string>, postIsPublic: boolean, publicBrands: Set<string>,
): YearRecap {
  const ok = (w: WatchRef) => !!w.id && publicWatchIds.has(w.id);
  const ref = (w: WatchRef): WatchRef => (ok(w) ? w : { ...BLANK });
  const shown = recap.pub.slides.filter((s) => s.kind !== "brands" || publicBrands.has(brandKey(s.brand)));
  const slides = shown.map((s): Slide => {
    switch (s.kind) {
      case "top": return { ...s, top: s.top.map((t) => ({ ...t, watch: ref(t.watch) })) };
      case "day": return { ...s, watch: s.watch ? ref(s.watch) : null };
      case "comeback": case "accurate": return { ...s, watch: ref(s.watch) };
      case "arrivals": return { ...s, watches: s.watches.map(ref) };
      case "kudos": {
        if (!s.post) return s;
        // Withheld at the freeze already (no post to look up, so nothing to
        // re-read): only the watch and the photo are held blank. Its stored
        // `public` is left as it was, so this is not counted as a removal
        // (redactionRemovedNothing), which would delete the uploaded picture.
        if (!s.post.logId) return { ...s, post: { ...s.post, watch: ref(s.post.watch), photoUrl: null } };
        const photo = postIsPublic && ok(s.post.watch) && s.post.public;
        return {
          ...s,
          post: {
            ...s.post,
            logId: photo ? s.post.logId : "",
            watch: ref(s.post.watch),
            photoUrl: photo ? s.post.photoUrl : null,
            public: photo ? s.post.public : false,
          },
        };
      }
      default: return s;
    }
  });
  const hero = recap.pub.hero && ok(recap.pub.hero) ? recap.pub.hero : null;
  return { ...recap, pub: { ...recap.pub, hero, slides } };
}

// A post's photo_url is one URL or a JSON array of them (a multi-photo post),
// videos among them (parsePhotoUrl and isVideoUrl in index.html). The page
// shows one still: the first entry that is a URL and not a video. A video-only
// post, or a value that does not parse, shows no photo.
const VIDEO = /\.(mp4|webm|mov|m3u8)$/i;
export function stillPhoto(photoUrl: string | null | undefined): string | null {
  if (typeof photoUrl !== "string" || !photoUrl) return null;
  let urls: unknown[] = [photoUrl];
  if (photoUrl.startsWith("[")) {
    try {
      const parsed = JSON.parse(photoUrl);
      urls = Array.isArray(parsed) ? parsed : [];
    } catch {
      return null;
    }
  }
  const still = urls.find((u): u is string => typeof u === "string" && !!u && !VIDEO.test(u.split("?")[0]));
  return still ?? null;
}

// The one button on the page. utm_source is how page_visits counts sign-ups
// that came from a year page (trackVisit in index.html stores it as it is).
export function yearSignupUrl(year: number): string {
  return `https://wrotate.com/?utm_source=year_recap&utm_campaign=${year}`;
}

// The two stores, one tap from the page, each carrying the same source: the
// App Store's campaign token and Play's install referrer.
export const YEAR_STORE_LINKS = [
  { label: "App Store", url: "https://apps.apple.com/us/app/wrotate/id6760091102?ct=year_recap" },
  { label: "Google Play", url: "https://play.google.com/store/apps/details?id=com.wrotate.app&referrer=utm_source%3Dyear_recap" },
] as const;

type YS = typeof SHARE_STRINGS["en"]["year"];

// A rate as the app writes it (_fmtRateSigned in index.html): one decimal, a
// sign unless it rounds to zero, the locale's decimal mark. The unit is added
// by the caller.
function rateText(rate: number, lang: Lang): string {
  const mag = Math.abs(rate);
  const digits = lang === "en"
    ? mag.toFixed(1)
    : mag.toLocaleString(LOCALES[lang], { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (mag.toFixed(1) === "0.0" ? "" : rate > 0 ? "+" : "-") + digits;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// dow 0 = Sunday. In another language the locale writes it, with a capital as
// a heading (monthLabel does the same for months).
function weekdayName(dow: number, lang: Lang): string {
  if (!WEEKDAYS[dow]) return "";
  if (lang === "en") return WEEKDAYS[dow];
  // 2026-01-04 was a Sunday.
  const name = new Intl.DateTimeFormat(LOCALES[lang], { weekday: "long", timeZone: "UTC" })
    .format(new Date(Date.UTC(2026, 0, 4 + dow)));
  return name.charAt(0).toLocaleUpperCase(LOCALES[lang]) + name.slice(1);
}

// A blanked (or any private) watch is never named or pictured, whatever it carries.
const isHidden = (w: WatchRef | null | undefined) => !w || w.private || (!w.brand && !w.name);
const watchLabel = (w: WatchRef | null | undefined, Y: YS) =>
  isHidden(w) ? Y.privateWatch : `${w!.brand || ""} ${w!.name || ""}`.trim();

// A number on the summary, for the og:description: "214 wears", "most accurate -2.4 s/day".
function numberPhrase(n: CardNumber, lang: Lang): string {
  const S = SHARE_STRINGS[lang], Y = S.year;
  switch (n.key) {
    case "wears": return count(lang, n.value, S.wears);
    case "watches": return count(lang, n.value, S.watches);
    case "days": return count(lang, n.value, S.recap.daysLogged);
    case "arrivals": return count(lang, n.value, Y.arrivalsCount);
    case "readings": return count(lang, n.value, Y.readingsCount);
    case "kudos": return count(lang, n.value, Y.kudosCount);
    case "best_rate": return fill(Y.bestRate, { n: `${rateText(n.value, lang)} ${Y.perDay}` });
    default: return "";
  }
}

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
// A type share worth a line: one that rounded to 0% is left out, as in the app.
const isShare = (v: unknown): v is number => isNumber(v) && v > 0;

// The label that sits under a number, in the form that number takes (count()
// without a {n} in the label: "1" over "Watch", "12" over "Watches").
const statLabel = (lang: Lang, n: number, forms: Plural | undefined) => (forms ? count(lang, n, forms) : "");

function typeCopy(recap: YearRecap, lang: Lang): { name: string; why: string } {
  const T = SHARE_STRINGS[lang].year.types;
  return T[recap.type] || T.newcomer;
}

// ── The page ────────────────────────────────────────────────────────────────

// The year page's own rules, on top of the month page's (lib.ts htmlPage),
// whose classes it reuses. Tokens only (tests/share-page-tokens.test.js).
const YEAR_STYLE = `  <style>
    :root { ${FIXED_TOKENS} }
    .yr-stats { display: flex; gap: var(--space-2-5); margin-top: var(--space-5); }
    .yr-stats .rc-stat { flex: 1 1 0; min-width: 0; }
    .yr-unit { font-size: var(--fs-sm); font-weight: var(--fw-bold); }
    .yr-watch { margin-top: var(--space-4); }
    .yr-share { margin-top: var(--space-2); }
    .yr-stores { margin-top: var(--space-4); font-size: var(--fs-md); color: var(--muted); }
    .yr-stores a { color: var(--gold); font-weight: var(--fw-bold); }
    .yr-note { text-align: center; font-size: var(--fs-md); color: var(--muted); margin-bottom: var(--space-3); }
    .yr-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: var(--space-4); }
    .yr-photo { display: block; width: 100%; border-radius: var(--radius); margin-bottom: var(--space-3); }
    .yr-slide { margin-top: var(--space-8); }
    /* A watch with no photo: the app's initials disc (watch gold, black initials). */
    .yr-ini { background: var(--watch-default); color: var(--black); }
    /* A watch is its model (wrapping to a second line before it is cut), then
       its brand on one line, as in the app; the brand and any count sit at the
       item's foot, level with its neighbours'. */
    .rc-item { display: flex; flex-direction: column; }
    .rc-name { white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-height: var(--lh-tight); overflow-wrap: anywhere; }
    .yr-foot { margin-top: auto; }
    .yr-brand { font-size: var(--fs-sm); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  </style>
`;

export type YearPageData = {
  recap: YearRecap;
  typeShare: number | null; // year_recap_meta.type_shares[recap.type]; null leaves the line out
  canonicalUrl: string;
  imageUrl: string;
  imageSize?: typeof YEAR_CARD_SIZE; // given with the uploaded JPEG (yearPreviewImage); the SVG has none
  signupUrl: string;
};

export function renderYearPage(d: YearPageData, lang: Lang = "en"): string {
  const S = SHARE_STRINGS[lang], Y = S.year;
  const { recap, typeShare } = d;
  const pub = recap.pub;
  const name = recap.displayName || S.someone;
  const type = typeCopy(recap, lang);
  const shareLine = isShare(typeShare) ? fill(Y.ofMembersType, { n: num(lang, typeShare) }) : "";

  const title = fill(Y.title, { n: name, y: String(recap.year) });
  const description = [type.name, shareLine, ...pub.numbers.map((n) => numberPhrase(n, lang))]
    .filter(Boolean).join(" · ");

  const thumb = (w: WatchRef | null) => {
    if (isHidden(w)) return `<div class="rc-thumb"></div>`;
    if (w!.image) return `<div class="rc-thumb"><img src="${esc(w!.image)}" alt="" loading="lazy"></div>`;
    return `<div class="rc-thumb yr-ini">${esc(initials(w!.brand || "", w!.name || ""))}</div>`;
  };
  // The model is the name; the brand is a line of its own under it (a brand
  // with no model is the name). A hidden watch is one line, "A private watch".
  const item = (w: WatchRef | null, sub: string) => {
    const hidden = isHidden(w);
    const name = hidden ? Y.privateWatch : (w!.name || w!.brand || "");
    const brand = !hidden && w!.name && w!.brand ? `<div class="yr-brand">${esc(w!.brand)}</div>` : "";
    const foot = brand + (sub ? `<div class="rc-count">${sub}</div>` : "");
    return `<div class="rc-item">
        ${thumb(w)}
        <div class="rc-name">${esc(name)}</div>${foot ? `
        <div class="yr-foot">${foot}</div>` : ""}
      </div>`;
  };
  const oneWatch = (w: WatchRef | null, sub: string) => `<div class="rc-podium yr-watch">${item(w, sub)}</div>`;
  const panel = (val: string, lbl: string) => `<div class="rc-streak">
        <div class="rc-streak-val">${val}</div>
        <div class="rc-streak-lbl">${lbl}</div>
      </div>`;
  const stat = (val: string, lbl: string) =>
    `<div class="rc-stat"><div class="rc-stat-val">${val}</div><div class="rc-stat-lbl">${lbl}</div></div>`;
  // A count that came out 0 ("0 ticks heard") is not a stat: its cell is left out.
  const stats = (cells: string[]) => `<div class="yr-stats">${cells.filter(Boolean).join("")}</div>`;
  const countStat = (n: number, forms: Plural) => (n > 0 ? stat(num(lang, n), statLabel(lang, n, forms)) : "");
  const rateVal = (rate: number) => `${rateText(rate, lang)}<span class="yr-unit"> ${Y.perDay}</span>`;
  const section = (heading: string, inner: string) => `
    <section class="yr-slide">
      <div class="rc-sect">${heading}</div>
      ${inner}
    </section>`;

  const numberCell = (n: CardNumber) =>
    stat(n.key === "best_rate" ? rateVal(n.value) : num(lang, n.value), statLabel(lang, n.value, Y.stat[n.key]));

  // One short section per public slide, in the stored order. Anything this
  // page does not know (and "fan", which pub never carries) is left out.
  const slideHtml = (s: Slide): string => {
    switch (s.kind) {
      case "numbers":
        return section(Y.numbersTitle, stats([
          countStat(s.wears, Y.stat.wears), countStat(s.days, Y.stat.days), countStat(s.watches, Y.stat.watches),
        ]));
      case "top":
        return section(Y.topTitle, `<div class="rc-podium">${s.top.map((t) => item(t.watch, count(lang, t.days, Y.daysWorn))).join("")}</div>`);
      case "day": {
        const day = weekdayName(s.dow, lang);
        if (!day) return "";
        return section(Y.dayTitle, panel(esc(day), count(lang, s.wears, S.wears)) + (s.watch ? oneWatch(s.watch, "") : ""));
      }
      case "month": {
        if (!(s.month >= 1 && s.month <= 12)) return "";
        const m = monthLabel(`${recap.year}-${String(s.month).padStart(2, "0")}`, false, lang);
        return section(Y.monthTitle, panel(esc(m), count(lang, s.wears, S.wears)) +
          (s.streak ? panel(num(lang, s.streak.days), S.recap.streak) : ""));
      }
      case "comeback":
        return section(Y.comebackTitle, oneWatch(s.watch, count(lang, s.gapDays, Y.comebackSub)));
      case "arrivals":
        return section(Y.arrivalsTitle, `<div class="yr-note">${count(lang, s.count, Y.arrivalsCount)}</div>
      <div class="yr-grid">${s.watches.map((w) => item(w, "")).join("")}</div>`);
      case "brands":
        return section(Y.brandsTitle, panel(esc(s.brand), fill(s.basis === "wears" ? Y.brandWears : Y.brandCollection, { n: num(lang, s.share) })));
      case "bench":
        return section(Y.benchTitle, stats([
          countStat(s.readings, Y.stat.readings), countStat(s.watches, Y.benchWatches), countStat(s.ticks, Y.benchTicks),
        ]));
      case "accurate":
        return section(Y.accurateTitle, oneWatch(s.watch, `${rateText(s.rate, lang)} ${Y.perDay}`));
      case "kudos": {
        const post = s.post;
        // A photo only from a public post of a nameable watch; build-year-recap
        // already removed the rest, and a hidden watch is checked again here.
        const still = post && post.public && !isHidden(post.watch) ? stillPhoto(post.photoUrl) : null;
        const photo = still ? `<img class="yr-photo" src="${esc(still)}" alt="" loading="lazy">` : "";
        return section(Y.kudosTitle, stats([countStat(s.received, [Y.received, Y.received]), countStat(s.given, Y.given)]) +
          (post ? `
      <div class="yr-watch">${photo}<div class="rc-podium">${item(post.watch, count(lang, post.likes, Y.postKudos))}</div></div>` : ""));
      }
      default:
        return "";
    }
  };

  const hero = isHidden(pub.hero) ? null : pub.hero;
  const bodyHtml = `
    <div class="rc-eyebrow">${esc(fill(Y.headline, { y: String(recap.year) }))}</div>
    <div class="rc-month">${esc(name)}</div>
    ${hero ? oneWatch(hero, "") : ""}
    <div class="rc-streak">
      <div class="rc-streak-val">${type.name}</div>
      <div class="rc-streak-lbl">${fill(type.why, { n: esc(name) })}</div>${shareLine ? `
      <div class="rc-count yr-share">${shareLine}</div>` : ""}
    </div>
    ${stats(pub.numbers.map(numberCell))}
    ${pub.slides.map(slideHtml).join("")}
    <div class="cta-wrap"><a href="${esc(d.signupUrl)}" class="btn-cta">${Y.cta}</a>
      <div class="yr-stores">${YEAR_STORE_LINKS.map((l) => `<a href="${esc(l.url)}">${l.label}</a>`).join(" · ")}</div></div>`;

  return htmlPage(title, description, d.imageUrl, d.canonicalUrl, bodyHtml, lang, YEAR_STYLE, d.imageSize);
}

// ── The link preview as a picture ───────────────────────────────────────────
// Most apps (iMessage, WhatsApp, X, Facebook, Slack, Discord) show no SVG, so
// the app draws generateYearSvg's summary on a canvas, from pub alone, and
// uploads it as year-cards/<token>.jpg (sql/2026-12-08-year-cards-bucket.sql).
// The page points at it only when it is there AND today's privacy removed
// nothing from the frozen year: the picture was drawn from the stored pub, so
// once redactYear has blanked a watch, a photo or the brand, it may show what
// the page no longer does, and the SVG (drawn from the redacted year) is used.

export const YEAR_CARD_SIZE = { width: 1200, height: 630, type: "image/jpeg" } as const;

// The name the page shows: the profile's as it is today (build-year-recap's
// own rule, display_name or nothing), or the frozen one when the profile could
// not be read (`profile` undefined). A profile that is gone (null) has no name.
export function liveDisplayName(
  stored: string, profile: { display_name?: string | null } | null | undefined,
): string {
  if (profile === undefined) return stored;
  return (profile && typeof profile.display_name === "string" ? profile.display_name : "") || "";
}

// Where the uploaded picture is read, on the host every other public image uses.
export function yearCardUrl(token: string): string {
  return `https://api.wrotate.com/storage/v1/object/public/year-cards/${encodeURIComponent(token)}.jpg`;
}

// Whether redactYear left pub as it was stored. Key order does not count: the
// stored payload is jsonb, which hands keys back in Postgres's order (id, name,
// brand, ...), while redactYear writes a blank in BLANK's; a watch already
// blanked at the freeze is not a removal.
const sortedKeys = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sortedKeys)
    : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortedKeys((v as Record<string, unknown>)[k])]))
    : v;
export function redactionRemovedNothing(stored: YearRecap, shown: YearRecap): boolean {
  return JSON.stringify(sortedKeys(stored.pub)) === JSON.stringify(sortedKeys(shown.pub));
}

// One cheap check that the picture is there: `head` asks for it (index.ts, a
// HEAD with a short timeout). Any error, miss or throw counts as not there.
export async function yearCardExists(head: () => Promise<{ ok: boolean }>): Promise<boolean> {
  try {
    return (await head()).ok === true;
  } catch {
    return false;
  }
}

// What share-recap does about the uploaded picture when it serves the page of
// `period`. A year page looks for it while today's privacy removed nothing;
// once something was removed the picture may show what the page no longer
// does, so it is deleted (nothing else can: the member has no delete right).
// A privacy read that failed (`readFailed`) is unknown, not a removal: the page
// shows the SVG from the fully blanked year, and the picture is kept, since a
// device that sent it never sends it again. A month page has no picture.
export function yearCardPlan(period: string, unchanged: boolean, readFailed: boolean): { check: boolean; remove: boolean } {
  if (!isYearPeriod(period) || readFailed) return { check: false, remove: false };
  return { check: unchanged, remove: !unchanged };
}

// The page's og:image: the JPEG with its size and type, or the SVG as before.
export function yearPreviewImage(
  svgUrl: string, cardUrl: string, unchanged: boolean, cardExists: boolean,
): { url: string; size?: typeof YEAR_CARD_SIZE } {
  return unchanged && cardExists ? { url: cardUrl, size: YEAR_CARD_SIZE } : { url: svgUrl };
}

// ── The link preview ────────────────────────────────────────────────────────

// 1200x630 og:image: the summary the app's picture carries (year, hero watch,
// type and share, the numbers, the display name, WRotate), laid out wide.
// Like the month's, the palette is the light token copy: an image cannot read
// a CSS variable.
export function generateYearSvg(recap: YearRecap, typeShare: number | null, lang: Lang = "en"): string {
  const W = 1200, H = 630;
  const { "--bg": bg, "--surface": surface, "--gold": gold, "--text": text, "--muted": muted, "--border": border } = LIGHT_COLOURS;
  const { "--watch-default": disc, "--black": ink } = FIXED_COLOURS;
  const font = `font-family="Arial, Helvetica, sans-serif"`;
  const S = SHARE_STRINGS[lang], Y = S.year;
  const up = (s: string) => s.toLocaleUpperCase(LOCALES[lang]);
  const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
  const pub = recap.pub;
  const hero = isHidden(pub.hero) ? null : pub.hero!;
  const type = typeCopy(recap, lang);

  // SVG text has no flow: baselines are hand-set. With a hero the text column
  // starts right of it; without one it takes the card.
  const X0 = hero ? 460 : 110, X1 = 1110;
  let heroArt = "";
  if (hero) {
    const cx = 260, cy = 270, r = 130;
    heroArt = (hero.image
      ? `<clipPath id="yh"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>
  <image href="${esc(hero.image)}" x="${cx - r}" y="${cy - r}" width="${r * 2}" height="${r * 2}" preserveAspectRatio="xMidYMid slice" clip-path="url(#yh)"/>`
      : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${disc}"/>
  <text x="${cx}" y="${cy + 22}" text-anchor="middle" font-size="64" font-weight="700" fill="${ink}" ${font}>${esc(initials(hero.brand || "", hero.name || ""))}</text>`) +
      `
  <text x="${cx}" y="${cy + r + 50}" text-anchor="middle" font-size="24" font-weight="700" fill="${text}" ${font}>${esc(cut(watchLabel(hero, Y), 24))}</text>`;
  }

  const nums = pub.numbers;
  const colW = nums.length ? (X1 - X0) / nums.length : 0;
  const numbersSvg = nums.map((n, i) => {
    const x = Math.round(X0 + i * colW);
    // A label is never cut: a long one ("MONTRES AJOUTÉES") gets a smaller
    // size so it fits its column (about 0.7em a capital plus the 1px spacing);
    // one still too long at 10px ("RELÓGIOS ADICIONADOS") drops the spacing.
    const label = up(statLabel(lang, n.value, Y.stat[n.key]));
    const room = colW - 12;
    const spaced = Math.floor((room - label.length) / (label.length * 0.7));
    const spacing = spaced >= 10 ? 1 : 0;
    const labelSize = Math.max(10, Math.min(15, spacing ? spaced : Math.floor(room / (label.length * 0.7))));
    // The value too: a rate with its unit ("-12,4 s/day"; the unit is drawn
    // at 0.42 of the digits' size, 22px beside 52px, so each of its letters
    // and its space count as 0.42 of a digit) or a long count shrinks from
    // 52px (about 0.6em a digit) to fit.
    const isRate = n.key === "best_rate";
    const digits = isRate ? rateText(n.value, lang) : num(lang, n.value);
    const unitChars = isRate ? (Y.perDay.length + 1) * 0.42 : 0;
    const valueSize = Math.min(52, Math.floor(room / ((digits.length + unitChars) * 0.6)));
    const value = isRate
      ? `${esc(digits)}<tspan font-size="${Math.round(valueSize * 0.42)}" font-weight="700" fill="${muted}"> ${esc(Y.perDay)}</tspan>`
      : esc(digits);
    return `
  <text x="${x}" y="440" font-size="${valueSize}" font-weight="800" fill="${text}" ${font}>${value}</text>
  <text x="${x}" y="474" font-size="${labelSize}" font-weight="600" fill="${muted}" ${font} letter-spacing="${spacing}">${esc(label)}</text>`;
  }).join("");

  const shareSvg = isShare(typeShare)
    ? `
  <text x="${X0}" y="318" font-size="24" fill="${muted}" ${font}>${esc(fill(Y.ofMembers, { n: num(lang, typeShare) }))}</text>`
    : "";

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="${bg}"/>
  <rect x="40" y="40" width="${W - 80}" height="${H - 80}" rx="24" fill="${surface}" stroke="${border}" stroke-width="2"/>
  ${heroArt}
  <text x="${X0}" y="130" font-size="22" font-weight="700" fill="${gold}" ${font} letter-spacing="6">${esc(up(fill(Y.headline, { y: String(recap.year) })))}</text>
  <text x="${X0}" y="185" font-size="34" font-weight="700" fill="${text}" ${font}>${esc(cut(recap.displayName || S.someone, 28))}</text>
  <text x="${X0}" y="275" font-size="52" font-weight="800" fill="${gold}" ${font}>${esc(cut(type.name, 20))}</text>${shareSvg}${numbersSvg}
  <text x="${X0}" y="545" font-size="20" font-weight="600" fill="${muted}" ${font}>WRotate · wrotate.com</text>
</svg>`;
}
