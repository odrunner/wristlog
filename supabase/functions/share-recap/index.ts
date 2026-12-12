// Supabase Edge Function: share-recap
// GET /share-recap?u=<username>&m=YYYY-MM       → HTML page with OG tags
// GET /share-recap?u=<username>&m=YYYY-MM&img=1 → SVG og:image
// GET /share-recap?t=<token>[&img=1]            → the month or the YEAR the token
//                                                  was minted for (year.ts); a
//                                                  year's og:image is the app's
//                                                  uploaded JPEG when it may be
//
// The public face of the in-app "month in review" card. A sharer taps Share on
// their own recap; this is what the recipient's messaging app renders, and what
// they land on if they tap it.
//
// Only serves profiles that are public with a non-private collection — the same
// gate share-collection uses. Watches marked private are counted but never
// named (see computeRecap).

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.117.2";
import {
  computeRecap,
  generateRecapSvg,
  isCrawlerUA,
  isRecapViewable,
  isValidPeriod,
  isYearPeriod,
  recapStatePage,
  renderRecapPage,
} from "./lib.ts";
import {
  generateYearSvg,
  liveDisplayName,
  postStillPublic,
  redactionRemovedNothing,
  publicBrandSet,
  publicWatchIdSet,
  redactYear,
  renderYearPage,
  yearCardExists,
  yearCardPlan,
  yearCardUrl,
  yearPreviewImage,
  yearRefs,
  yearSignupUrl,
  yearViewable,
  publicCollectionVisibility,
} from "./year.ts";
import type { YearRecap } from "../_shared/year-recap-types.ts";
import { serviceKey } from "../_shared/keys.ts";
import { pageLang, VARY_LANG } from "../_shared/lang.ts";
import { PAGE_SECURITY_HEADERS } from "../_shared/page-headers.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

// Resolves a share token to the (user, month) it was minted for. Possession of
// the token IS the authorisation — the owner generated it and sent it — so this
// path deliberately skips the profile-privacy gate that the ?u= path applies.
// Guessing a token is the only way in, and it is a UUID's worth of entropy.
// deno-lint-ignore no-explicit-any
async function resolveToken(db: any, token: string) {
  const { data, error } = await db
    .from("recap_shares")
    .select("user_id, period")
    .eq("token", token)
    .maybeSingle();
  if (error || !data || !(isValidPeriod(data.period) || isYearPeriod(data.period))) return null;
  return data as { user_id: string; period: string };
}

// `by` is either a username (public profiles only) or a resolved user id from a
// share token (any profile). Everything after the lookup is identical.
// deno-lint-ignore no-explicit-any
async function fetchRecapData(
  db: any,
  by: { username: string } | { userId: string },
  period: string,
) {
  const cols = "id, username, display_name, avatar_url, is_official, profile_privacy, collection_visibility";
  const q = db.from("profiles").select(cols);
  const { data: profile, error: profErr } = await ("userId" in by
    ? q.eq("id", by.userId)
    : q.eq("username", by.username)).maybeSingle();

  // The gate applies to the guessable ?u= URL only. A token-borne link is the
  // owner's own act of sharing, so a followers-only or private profile is
  // honoured rather than refused.
  if ("username" in by) {
    if (!isRecapViewable(profile, profErr)) return null;
  } else if (profErr || !profile) {
    return null;
  }

  // Watches and the month's logs both key on profile.id alone — run them in
  // parallel. The logs read is bounded to the month, so it stays a small read
  // however long the account has been going.
  const [{ data: watchRows }, { data: logs }] = await Promise.all([
    db.from("watches")
      .select("id, brand, name, image, watch_privacy")
      .eq("user_id", profile.id),
    db.from("logs")
      .select("watch_id, date, use_case")
      .eq("user_id", profile.id)
      .gte("date", `${period}-01`)
      .lte("date", `${period}-31`)
      .limit(2000),
  ]);

  const watches = watchRows || [];
  // Owned decides what counts; public decides what may be named. See computeRecap.
  const ownedIds = new Set<string>(watches.map((w: { id: string }) => w.id));
  const publicIds = new Set<string>(
    watches
      .filter((w: { watch_privacy?: string | null }) => !w.watch_privacy || w.watch_privacy === "public")
      .map((w: { id: string }) => w.id),
  );

  const recap = computeRecap(logs, ownedIds, publicIds, period);
  // deno-lint-ignore no-explicit-any
  const watchById: Record<string, any> = {};
  for (const w of watches) if (publicIds.has(w.id)) watchById[w.id] = w;

  return { profile, recap, watchById };
}

// A stored "Year on the wrist", when yearViewable allows it: an eligible row,
// and the year live or the member an internal account (pre-launch checks).
// Reads the frozen row as build-year-recap wrote it, then blanks what the
// member has since made private (asPublicNow); the page itself reads only its
// public part (year.ts). The type share is the one frozen for everyone at
// the cutoff; a missing share leaves the "% of members" line out. A failed
// internal-account lookup counts as not internal. `unchanged` says today's
// privacy removed nothing, so the picture the app uploaded may be shown;
// `readFailed` says today's privacy could not be read (see asPublicNow).
// The name on the page is the profile's as it is TODAY, not the frozen one: a
// member who has renamed themselves is not shown under the old name. A changed
// name also retires the uploaded picture (it was drawn with the old one), the
// same way a redaction does. A profile read that fails keeps the stored name.
// deno-lint-ignore no-explicit-any
async function fetchYearData(db: any, userId: string, year: number) {
  const [{ data: row, error: rowErr }, { data: meta, error: metaErr }, { data: internal, error: intErr }, { data: prof, error: profErr }, { data: tester, error: testerErr }] = await Promise.all([
    db.from("year_recaps").select("payload, eligible").eq("user_id", userId).eq("year", year).maybeSingle(),
    db.from("year_recap_meta").select("type_shares, live").eq("year", year).maybeSingle(),
    db.from("internal_accounts").select("user_id").eq("user_id", userId).maybeSingle(),
    db.from("profiles").select("display_name").eq("id", userId).maybeSingle(),
    // A member the owner let in before launch (year_recap_testers): their link
    // works early like an internal account's. A failed lookup counts as no.
    db.from("year_recap_testers").select("user_id").eq("user_id", userId).maybeSingle(),
  ]);
  const early = (!intErr && !!internal) || (!testerErr && !!tester);
  if (rowErr || metaErr || !yearViewable(row, meta, early)) return null;
  const stored = row.payload as YearRecap;
  const redacted = await asPublicNow(db, userId, stored);
  const readFailed = redacted.readFailed;
  const nameNow = liveDisplayName(stored.displayName, profErr ? undefined : prof);
  const recap = nameNow === stored.displayName ? redacted.recap : { ...redacted.recap, displayName: nameNow };
  const share = meta.type_shares ? meta.type_shares[recap.type] : null;
  return {
    recap,
    typeShare: typeof share === "number" && Number.isFinite(share) ? share : null,
    unchanged: nameNow === stored.displayName && redactionRemovedNothing(stored, recap),
    readFailed,
  };
}

// The frozen year with today's privacy applied (year.ts redactYear): the
// watches it names and the post it pictures, read as they are now, the
// member's own rows only. With a top brand on the page the watches read is the
// member's whole collection, so a public watch of that brand the page does not
// name still counts. A watch or post that is gone counts as not public; a
// failed read blanks every watch and the photo and leaves out the brand, and
// says so (readFailed), so the uploaded picture is not deleted over it.
// deno-lint-ignore no-explicit-any
async function asPublicNow(db: any, userId: string, recap: YearRecap): Promise<{ recap: YearRecap; readFailed: boolean }> {
  const { watchIds, postLogId, brand } = yearRefs(recap);
  try {
    const own = () => db.from("watches").select("id, watch_privacy, brand").eq("user_id", userId);
    const [watches, post, prof] = await Promise.all([
      brand !== null
        ? own()
        : watchIds.length
        ? own().in("id", watchIds)
        : Promise.resolve({ data: [], error: null }),
      postLogId
        ? db.from("logs").select("id, visibility, moderation_status").eq("user_id", userId).eq("id", postLogId).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      // What a watch with no privacy of its own follows (year.ts shownPublicly).
      db.from("profiles").select("profile_privacy, collection_visibility").eq("id", userId).maybeSingle(),
    ]);
    if (watches.error || post.error || prof.error) {
      console.error("[share-recap] year privacy read failed", watches.error?.code ?? "", post.error?.code ?? "", prof.error?.code ?? "");
      return { recap: redactYear(recap, new Set(), false, new Set()), readFailed: true };
    }
    const collVis = publicCollectionVisibility(prof.data?.profile_privacy, prof.data?.collection_visibility);
    return {
      recap: redactYear(
        recap,
        publicWatchIdSet(watches.data, collVis),
        postStillPublic(post.data),
        publicBrandSet(watches.data, collVis),
      ),
      readFailed: false,
    };
  } catch (e) {
    console.error("[share-recap] year privacy read failed", (e as Error)?.message ?? String(e));
    return { recap: redactYear(recap, new Set(), false, new Set()), readFailed: true };
  }
}

// Fire-and-forget: a view is worth recording, never worth delaying or
// failing the page for. See sql/2026-08-29-recap-share-views.sql.
function recordView(
  // deno-lint-ignore no-explicit-any
  db: any, req: Request, userId: string | null, period: string | null, via: string, imgMode: boolean,
) {
  db.from("recap_share_views").insert({
    user_id: userId,
    period: period,
    via,
    mode: imgMode ? "image" : "page",
    crawler: isCrawlerUA(req.headers.get("user-agent")),
    user_agent: (req.headers.get("user-agent") || "").slice(0, 300) || null,
    referer: (req.headers.get("referer") || "").slice(0, 300) || null,
  }).then(({ error }: { error: unknown }) => { if (error) console.error("recap_share_views", error); });
}

// Fire-and-forget, like recordView: deletes the year's uploaded picture once
// the page has redacted something it may show (year.ts yearCardPlan). Never
// delays or fails the page; a missing object is not an error to Storage.
// deno-lint-ignore no-explicit-any
function removeYearCard(db: any, token: string) {
  try {
    db.storage.from("year-cards").remove([`${token}.jpg`])
      .then(({ error }: { error: { message?: string } | null }) => {
        if (error) console.error("[share-recap] year card delete failed", error.message ?? "");
      })
      .catch((e: unknown) => console.error("[share-recap] year card delete failed", (e as Error)?.message ?? String(e)));
  } catch (e) {
    console.error("[share-recap] year card delete failed", (e as Error)?.message ?? String(e));
  }
}

// The image for a request with no recap behind it: a link preview that 404s
// the image renders as a bare grey box in the thread.
function placeholderSvg(period: string | null): string {
  return generateRecapSvg("A collector", {
    period: isValidPeriod(period) ? (period as string) : "2026-01",
    totalWears: 0, wearDays: 0, uniqueCount: 0, top: [], streak: null,
  }, {});
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });

  const url = new URL(req.url);
  const token = url.searchParams.get("t");
  const username = url.searchParams.get("u");
  const imgMode = url.searchParams.get("img") === "1";

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseKey = serviceKey();
  const db = createClient(supabaseUrl, supabaseKey);

  // A token carries its own month, so ?t= needs no ?m=. The ?u= form still
  // takes one, and still only works for a public profile.
  const share = token ? await resolveToken(db, token) : null;

  // --- A whole year ---
  // Only ever through a token: the ?u= form takes months alone (isValidPeriod),
  // so ?u=<username>&m=2026 gets the "bad" page below like any other bad month.
  if (share && isYearPeriod(share.period)) {
    const year = await fetchYearData(db, share.user_id, Number(share.period));
    recordView(db, req, year ? share.user_id : null, share.period, "token", imgMode);
    const lang = pageLang(url.searchParams.get("lang"), req.headers.get("accept-language"), req.headers.get("user-agent"));
    if (imgMode) {
      // In the reader's language like the page (a preview fetcher gets English
      // unless the link says ?lang=), so it varies on the same headers.
      return new Response(year ? generateYearSvg(year.recap, year.typeShare, lang) : placeholderSvg(null), {
        headers: { ...CORS_HEADERS, "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=300", "Vary": VARY_LANG },
      });
    }
    const HTML_HEADERS = { ...CORS_HEADERS, ...PAGE_SECURITY_HEADERS, "Content-Type": "text/html; charset=utf-8", "Vary": VARY_LANG };
    if (!year) {
      return new Response(recapStatePage("bad", supabaseUrl, lang), { status: 400, headers: HTML_HEADERS });
    }
    const q = `t=${encodeURIComponent(token as string)}`;
    // The picture the app uploaded (year.ts yearPreviewImage), when it is there
    // and nothing was redacted since; else the SVG. A slow check gives up.
    // Once something was redacted, the picture is deleted (yearCardPlan);
    // not over a privacy read that failed.
    const card = yearCardPlan(share.period, year.unchanged, year.readFailed);
    if (card.remove) removeYearCard(db, token as string);
    const cardUrl = yearCardUrl(token as string);
    const cardThere = card.check &&
      await yearCardExists(() => fetch(cardUrl, { method: "HEAD", signal: AbortSignal.timeout(1500) }));
    const image = yearPreviewImage(`${supabaseUrl}/functions/v1/share-recap?img=1&${q}`, cardUrl, year.unchanged, cardThere);
    const html = renderYearPage({
      recap: year.recap,
      typeShare: year.typeShare,
      canonicalUrl: `${supabaseUrl}/functions/v1/share-recap?${q}`,
      imageUrl: image.url,
      imageSize: image.size,
      signupUrl: yearSignupUrl(year.recap.year),
    }, lang);
    return new Response(html, { status: 200, headers: { ...HTML_HEADERS, "Cache-Control": "public, max-age=300" } });
  }

  let period = share ? share.period : url.searchParams.get("m");
  const ok = token ? !!share : (!!username && isValidPeriod(period));
  const data = !ok
    ? null
    : share
    ? await fetchRecapData(db, { userId: share.user_id }, share.period)
    : await fetchRecapData(db, { username: username as string }, period as string);
  if (!isValidPeriod(period)) period = null;

  recordView(db, req, data?.profile?.id ?? null, period, token ? "token" : username ? "username" : "none", imgMode);

  // --- Image mode ---
  // Always answers with an image, even on a bad or private request: a link
  // preview that 404s the image renders as a bare grey box in the thread.
  if (imgMode) {
    const displayName = data?.profile?.display_name || data?.profile?.username || "A collector";
    const svg = data
      ? generateRecapSvg(displayName, data.recap, data.watchById)
      : placeholderSvg(period);
    return new Response(svg, {
      headers: { ...CORS_HEADERS, "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=300" },
    });
  }

  // --- HTML page mode ---
  // The reader's language: ?lang=, else the browser's; a preview fetcher gets
  // English. Every HTML answer says so in Vary, since the 200 is cacheable.
  // (The SVG above is always English: only preview fetchers ask for it.)
  const lang = pageLang(url.searchParams.get("lang"), req.headers.get("accept-language"), req.headers.get("user-agent"));
  const HTML_HEADERS = { ...CORS_HEADERS, ...PAGE_SECURITY_HEADERS, "Content-Type": "text/html; charset=utf-8", "Vary": VARY_LANG };

  if (!ok) {
    return new Response(recapStatePage("bad", supabaseUrl, lang), { status: 400, headers: HTML_HEADERS });
  }
  if (!data) {
    return new Response(recapStatePage("private", supabaseUrl, lang), { status: 404, headers: HTML_HEADERS });
  }

  const html = renderRecapPage({ ...data, supabaseUrl, token, username }, lang);
  // A month with no wears is a page of its own and, as before, is not cached.
  if (!data.recap.totalWears) return new Response(html, { status: 200, headers: HTML_HEADERS });
  return new Response(html, {
    status: 200,
    headers: { ...HTML_HEADERS, "Cache-Control": "public, max-age=300" },
  });
});
