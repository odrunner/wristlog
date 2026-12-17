// Supabase Edge Function: send-broadcast
// Invoked by admin to send a marketing/broadcast email to all users.
// Accepts JSON body: { subject, html, test_email? }
// If test_email is provided, sends only to that address (for preview).
// Otherwise, sends to all users who have not disabled marketing emails.
//
// Required Supabase secrets:
//   SES_AWS_ACCESS_KEY_ID / SES_AWS_SECRET_ACCESS_KEY / SES_REGION / SES_CONFIG_SET — see _shared/ses.ts
//   SUPABASE_URL               — auto-provided
//   SUPABASE_SERVICE_ROLE_KEY  — auto-provided

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.117.2";
import { excludeBounced, fetchBouncedEmails } from "../_shared/bounced.ts";
import { triggerSecretOk } from "../_shared/trigger-auth.ts";
import {
  batchSegment,
  BROADCAST_MSG_KEY,
  BROADCAST_TEST_MSG_KEY,
  capRecipients,
  COHORTS,
  DAILY_EMAIL_LIMIT,
  dormantCutoffMs,
  drainBudget,
  effectiveLimit as computeEffectiveLimit,
  EMPTY_STREAK,
  excludeAlreadyEmailed,
  excludeIds,
  groupOutcomeRows,
  isCredentialFailure,
  isListedSegment,
  keepIds,
  filterNeverMeasured,
  filterOptedIn,
  isDormant,
  nextBatchSlice,
  parseBatchSuffix,
  resolveBatchOutcome,
  sanitizeHtml,
  segmentDateGte,
  segmentUserId,
  segmentLanguage,
  filterByLanguageTimezone,
  langsToTranslate,
  countByLang,
  factInLang,
  indexFactPool,
  corsOrigin,
  shouldTripBreaker,
  shuffled,
  splitFirstBatch,
  streakTripped,
  unsubUrl,
  updateFailureStreak,
  withUnsubFooter,
  utcDayStart,
  validateBroadcastInput,
  announceInputError,
  scheduledDraft,
  keepAnnouncementTranslations,
  parseSendAt,
} from "./lib.ts";
import type { FactPoolRow } from "./lib.ts";
// Same personalization the onboarding drip uses, so a broadcast carrying the
// same copy renders identically. {{watch}}/{{watchPhrase}}/{{fact}} are filled
// per recipient from their own collection + the shared fact pool.
import {
  FALLBACK_FACT,
  looksLikeRealWatchLabel,
  needsFactVars,
  personalizeBody,
  personalizeSubject,
  watchLabel,
  watchPhrase,
  watchPhraseIn,
} from "../_shared/email-personalize.ts";
import { pickLang } from "../_shared/lang.ts";
import type { Lang } from "../_shared/lang.ts";
import type { Fields, OtherLang } from "../_shared/translate-lib.ts";
import { OTHER_LANGS } from "../_shared/translate-lib.ts";
import { translateFields, translateMany } from "../_shared/translate.ts";
// Transport: ../_shared/mailer.ts (AWS SES).
import { currentProvider, sendBatch, sendEmail as sendProviderEmail } from "../_shared/mailer.ts";
import { fetchTrackedUids, TRACKED_CONFIG_SET } from "../_shared/tracked.ts";
import type { MailMessage } from "../_shared/mailer.ts";
import { serviceKey } from "../_shared/keys.ts";

const ADMIN_USER_ID = "d70b1a85-4f31-4431-b3b7-db76543daaf5";
const FROM_EMAIL = "WRotate <hello@wrotate.com>";

async function hmacSign(uid: string, cat: string, key: string): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(`${uid}:${cat}`));
  return btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// The admin composer runs on the live site and on the local dev server (the
// Mac Mini's :3000). The origin is set per request by corsOrigin(); every real
// action still needs the admin's JWT, so this only decides which pages a
// browser lets talk to the function at all. One admin, one request at a time:
// a module-level value is enough.
// Built per request (2026-11-29): the origin used to be written into one shared
// object, so two overlapping requests could answer with each other's origin.
const reqOrigin = new AsyncLocalStorage<string>();
function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": reqOrigin.getStore() ?? "https://wrotate.com",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function jsonResponse(body: object, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(), "Content-Type": "application/json" },
  });
}

// PostgREST caps an unbounded select at 1000 rows. Page through with explicit
// ranges so a cohort or exclusion list larger than 1000 isn't silently
// truncated — truncation would either skip recipients (cohort) or fail to
// exclude already-sent / internal / measured users, re-emailing them.
async function fetchAllRows<T>(
  makeQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<{ data: T[]; error: unknown }> {
  const PAGE = 1000;
  const all: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await makeQuery(from, from + PAGE - 1);
    if (error) return { data: all, error };
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < PAGE) break;
  }
  return { data: all, error: null };
}


// Per-recipient {{watch}}/{{watchPhrase}}/{{fact}} values. One RPC round trip
// for the whole send rather than two queries each. Recipients with no usable
// watch, no complete pool fact, or a free-text name that would embarrass in a
// subject line ("Omega Fake Omega - Likely ETA 2824-2") get the curated
// fallback — never a broken email, never a dropped recipient.
// `keys`, when given, is filled with each recipient's model key (only for those
// who got a real fact), so a translated send can look the fact up again.
async function factVarsFor(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  uids: string[],
  keys?: Map<string, string>,
): Promise<Map<string, Record<string, string>>> {
  const out = new Map<string, Record<string, string>>();
  if (!uids.length) return out;
  const { data, error } = await supabase.rpc("fun_fact_vars", { p_uids: uids });
  if (error) {
    console.error("[send-broadcast] fun_fact_vars failed, using fallback for all:", error.message);
    return out;
  }
  for (const r of (data ?? []) as Array<{ user_id: string; brand: string | null; name: string | null; model_key?: string | null; fact: string | null }>) {
    const label = r.brand && r.name ? watchLabel(r.brand.trim(), r.name.trim()) : "";
    if (r.fact && looksLikeRealWatchLabel(label)) {
      out.set(r.user_id, { watch: label, watchPhrase: watchPhrase(label), fact: r.fact });
      if (keys && r.model_key) keys.set(r.user_id, r.model_key);
    }
  }
  return out;
}

// The stored translations of the facts these models have, for the recipients
// whose email goes out in another language. Read only for a translated send; any
// failure leaves the map short and those recipients get the English fact.
async function factPoolFor(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  modelKeys: string[],
): Promise<Map<string, unknown>> {
  const keys = [...new Set(modelKeys)].filter(Boolean);
  const rows: FactPoolRow[] = [];
  try {
    for (let i = 0; i < keys.length; i += 50) {
      const { data, error } = await supabase
        .from("watch_facts").select("model_key, fact, translations").in("model_key", keys.slice(i, i + 50));
      if (error) { console.error("[send-broadcast] fact translations read failed, English facts:", error.message); break; }
      rows.push(...((data ?? []) as FactPoolRow[]));
    }
  } catch (e) {
    console.error("[send-broadcast] fact translations read failed, English facts:", (e as Error).message);
  }
  return indexFactPool(rows);
}


serve((req) => reqOrigin.run(corsOrigin(req.headers.get("origin")), () => handle(req)));

async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders() });
  }
  // deno-lint-ignore no-explicit-any
  let body: any;
  try { body = await req.json(); } catch (_) { return jsonResponse({ error: "Invalid JSON" }, 400); }
  // The scheduler's own call: queue the broadcasts whose time has come.
  if (body && body.run_scheduled) return await runScheduled(req);
  return await handleBody(req, body ?? {}, false);
}

// `trusted`: the call comes from runScheduled(), replaying a request the admin
// made (and was checked for) when they scheduled it.
// deno-lint-ignore no-explicit-any
async function handleBody(req: Request, body: any, trusted: boolean): Promise<Response> {
  try {
    const authHeader = req.headers.get("Authorization") ?? "";
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceKey = serviceKey();
    // Unsubscribe links use a dedicated secret when set, else the service-role
    // key. The verifier accepts both, so rotating the service-role key does not
    // invalidate links already delivered. See audit S4.
    const unsubKey = Deno.env.get("UNSUBSCRIBE_HMAC_SECRET") ?? "";

    const { subject, html, test_email, segment = "all", campaign_id, cohort, dry_run, limit, enqueue, drain, priority, first_batch, translate, test_lang } = body;
    // Drain order for a queued broadcast: lower goes first, id breaks ties.
    // Comes from the draft's position in the admin's Saved Drafts list, so the
    // order can be set before anything is sent. Defaults to 0 = old FIFO.
    const queuePriority = Number.isFinite(Number(priority)) ? Math.trunc(Number(priority)) : 0;
    // Set once the admin JWT is verified; used to personalize a test send.
    let adminUserId: string | null = null;

    // Drain can be invoked by the nightly pg_cron job via the campaign secret
    // (no user JWT); everything else requires the admin JWT below.
    const cronSecret = Deno.env.get("CAMPAIGN_TRIGGER_SECRET") ?? "";
    // Compared in constant time and failing closed, like every other sender
    // (a plain === returns sooner the earlier the first wrong character is).
    const isCronDrain = !!drain &&
      triggerSecretOk(req.headers.get("x-campaign-secret"), cronSecret);

    if (!isCronDrain && !trusted) {
      // Verify the caller is admin
      const token = authHeader.replace("Bearer ", "");
      const supabaseAuth = createClient(supabaseUrl, supabaseServiceKey);
      const { data: { user }, error: userError } = await supabaseAuth.auth.getUser(token);
      console.log("[send-broadcast] Auth check:", {
        hasToken: !!token,
        tokenLen: token?.length,
        userId: user?.id,
        error: userError?.message,
        adminMatch: user?.id === ADMIN_USER_ID
      });
      adminUserId = user?.id ?? null;
      if (userError || !user || user.id !== ADMIN_USER_ID) {
        return jsonResponse({ error: "Unauthorized", details: userError?.message }, 403);
      }
    }

    if (drain) {
      const supabase = createClient(supabaseUrl, supabaseServiceKey);
      return await drainQueue(supabase, supabaseUrl, supabaseServiceKey, !!body.quota_only);
    }

    // An announcement (push + bell row), now or at a set time. Admin only.
    if (body.announce) {
      if (trusted) return jsonResponse({ error: "Not available here" }, 400);
      return await createAnnouncement(createClient(supabaseUrl, supabaseServiceKey), body.announce);
    }

    const inputError = validateBroadcastInput({ subject, html, cohort, campaign_id, segment });
    if (inputError) {
      return jsonResponse({ error: inputError }, 400);
    }

    const safeHtml = sanitizeHtml(html);

    // Use service role client for admin operations
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Test mode: send to a single email
    if (test_email) {
      // Personalize against the caller's own collection — a test that shows
      // "{{fact}}" tells you nothing about what recipients will get.
      let tSubject = subject, tHtml = safeHtml;
      // "Test in <language>": the same translation step a queued send uses, so
      // the test shows what members in that language will actually receive.
      const tLang = pickLang(test_lang);
      let tTranslated = false;
      if (tLang !== "en") {
        const loc = await translateFields({ subject, html: safeHtml }, tLang, { tag: "broadcast test", timeoutMs: 90000 });
        if (!loc) return jsonResponse({ error: `The ${tLang} translation failed or was rejected; members in that language would get the English.` }, 502);
        tSubject = loc.subject; tHtml = loc.html; tTranslated = true;
      }
      if (needsFactVars({ subject, body_html: safeHtml }) && adminUserId) {
        const keys = new Map<string, string>();
        const vars = await factVarsFor(supabase, [adminUserId], keys);
        let v = vars.get(adminUserId) ?? { ...FALLBACK_FACT };
        // A translated test carries the watch phrase and the fact in that
        // language too, as the queued rows do. (It used to fill the tokens into
        // the English copy, which threw the translation away.)
        if (tTranslated) {
          const pool = await factPoolFor(supabase, [...keys.values()]);
          v = {
            ...v,
            watchPhrase: watchPhraseIn(tLang, v.watch, v.watchPhrase !== FALLBACK_FACT.watchPhrase),
            fact: factInLang(pool, keys.get(adminUserId), v.fact, tLang),
          };
        }
        tSubject = personalizeSubject(tSubject, null, v, tTranslated ? tLang : "en");
        tHtml = personalizeBody(tHtml, null, v, tTranslated ? tLang : "en");
      }
      // A test send must be byte-for-byte what a recipient gets, footer
      // included — this path skipped unsubFooter() and the List-Unsubscribe
      // headers that BOTH real paths add (the bulk send below and the drain),
      // so the one send used to check the email was the one send that didn't
      // show the unsubscribe link.
      //
      // Signed for the ADMIN's own uid: the test needs a working link, and
      // there is no recipient row to sign for when test_email is an arbitrary
      // address. Clicking it therefore unsubscribes the admin, not the
      // test_email address — the honest trade for a link that can be verified
      // rather than a decorative one that can't.
      let testHeaders: Record<string, string> | undefined;
      if (adminUserId) {
        const sig = await hmacSign(adminUserId, "updates", unsubKey);
        const url = unsubUrl(supabaseUrl, adminUserId, sig, "updates");
        tHtml = withUnsubFooter(tHtml, url, tTranslated ? tLang : "en");
        testHeaders = {
          "List-Unsubscribe": `<${url}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        };
      }
      const result = await sendEmail(test_email, tSubject, tHtml, testHeaders);
      return jsonResponse({ sent: 1, test: true, unsub_footer: !!testHeaders, result });
    }

    // Send later: keep the request as it is and stop. The job
    // `run-scheduled-broadcasts` replays it through this same function at its
    // time, so the audience is the one that exists then, not today's.
    if (body.send_at != null && body.send_at !== "" && !trusted) {
      const when = parseSendAt(body.send_at, Date.now());
      if (!when) return jsonResponse({ error: "The send time must be in the future, and within a year" }, 400);
      if (cohort || campaign_id || limit || dry_run) return jsonResponse({ error: "Only a plain send to a segment can be scheduled" }, 400);
      // `draft` is what the composer was holding (heading, body, pictures), kept
      // only so Admin can open a waiting email again; the send reads `html`.
      const payload = { subject, html: safeHtml, segment, translate: translate !== false, first_batch: first_batch ?? null, priority: queuePriority, draft: scheduledDraft(body.draft) };
      // Changing one that is still waiting: the status filter makes an edit
      // that lost the race with its own send time change nothing.
      if (body.scheduled_id != null) {
        const { data: upd, error: updErr } = await supabase.from("scheduled_broadcasts")
          .update({ label: subject, payload, send_at: when })
          .eq("id", String(body.scheduled_id)).eq("status", "scheduled").select("id, send_at");
        if (updErr) return jsonResponse({ error: "Could not save", details: updErr.message }, 500);
        if (!upd || !upd.length) return jsonResponse({ error: "That email is no longer waiting: it has gone out or was cancelled" }, 409);
        return jsonResponse({ scheduled: true, updated: true, id: upd[0].id, send_at: upd[0].send_at, segment });
      }
      const { data: row, error: schErr } = await supabase.from("scheduled_broadcasts").insert({
        label: subject,
        payload,
        send_at: when,
      }).select("id, send_at").single();
      if (schErr || !row) return jsonResponse({ error: "Could not schedule", details: schErr?.message }, 500);
      return jsonResponse({ scheduled: true, id: row.id, send_at: row.send_at, segment });
    }

    // Production mode: send to all users
    // Fetch all users who haven't opted out of marketing emails.
    // Date-windowed segment (e.g. "may_onward_1of2"): created_at >= gte, no upper bound.
    const segGte = segmentDateGte(segment);
    // Single-user segment ("uid:<uuid>"): narrow to exactly one profile.
    const segUid = segmentUserId(segment);
    const mkProfilesQuery = (from: number, to: number) => {
      let q = supabase
        .from("profiles")
        .select("id, email_prefs, created_at, timezone, language")
        .eq("is_suspended", false)
        .order("created_at", { ascending: true });
      if (cohort) {
        const window = COHORTS[cohort];
        if (window.gte) q = q.gte("created_at", window.gte);
        if (window.lt) q = q.lt("created_at", window.lt);
      }
      if (segGte) q = q.gte("created_at", segGte);
      if (segUid) q = q.eq("id", segUid);
      return q.range(from, to);
    };

    const { data: profiles, error: profilesError } = await fetchAllRows(mkProfilesQuery);

    if (profilesError) {
      return jsonResponse({ error: "Failed to fetch profiles", details: profilesError }, 500);
    }

    // Filter out users who have disabled "Updates & new features" emails
    let eligibleProfiles = filterOptedIn(profiles || []);

    // Cohort blast: exclude internal accounts
    if (cohort) {
      const { data: internalRows } = await supabase.from("internal_accounts").select("user_id");
      eligibleProfiles = excludeIds(eligibleProfiles, (internalRows || []).map(r => r.user_id));
    }

    // Cohort blast: exclude users already sent this campaign
    if (cohort && campaign_id) {
      const { data: sentRows } = await fetchAllRows<{ user_id: string }>((from, to) => supabase
        .from("email_campaign_sends")
        .select("user_id")
        .eq("campaign_id", campaign_id)
        .range(from, to));
      eligibleProfiles = excludeIds(eligibleProfiles, (sentRows || []).map(r => r.user_id));
    }

    // Segment filter: "never_measured" excludes users with any timegrapher_results row
    if (segment === "never_measured") {
      const { data: measuredRows, error: measuredErr } = await fetchAllRows<{ user_id: string }>((from, to) => supabase
        .from("timegrapher_results")
        .select("user_id")
        .range(from, to));
      if (measuredErr) {
        return jsonResponse({ error: "Failed to fetch measurement users", details: measuredErr }, 500);
      }
      eligibleProfiles = filterNeverMeasured(eligibleProfiles, (measuredRows || []).map(r => r.user_id));
    }

    // Segment filter: "one_done_winback" keeps one-and-done churned wear-loggers.
    // Aggregated server-side (sql/2026-07-26-winback-segment-rpc.sql) rather than
    // pulling the whole logs table and counting in JS. The RPC owns the wear rule
    // (watch_id IS NOT NULL AND use_case <> 'measurement', matching isWearEntry) and
    // excludes internal accounts, so there is exactly one definition to keep right.
    if (segment === "one_done_winback") {
      const { data: winbackRows, error: wbErr } = await supabase
        .rpc("one_and_done_winback_users", { p_churn_days: 14 });
      if (wbErr) {
        return jsonResponse({ error: "Failed to resolve win-back segment", details: wbErr }, 500);
      }
      eligibleProfiles = keepIds(eligibleProfiles, (winbackRows || []).map((r: { user_id: string }) => r.user_id));
    }

    // Segment filter: "never_logged" — members who have never logged a wear.
    // The one-off counterpart to the day-3 "Start your streak" drip; the RPC
    // excludes anyone that drip already emailed, so the two never overlap.
    if (segment === "never_logged") {
      const { data: nlRows, error: nlErr } = await supabase
        .rpc("never_logged_users", { p_min_age_days: 4 });
      if (nlErr) {
        return jsonResponse({ error: "Failed to resolve never-logged segment", details: nlErr }, 500);
      }
      eligibleProfiles = keepIds(eligibleProfiles, (nlRows || []).map((r: { user_id: string }) => r.user_id));
    }

    // Segment filter: "year_recap" — members who have a "Year on the wrist"
    // for the current year (an eligible year_recaps row). Everyone else has no
    // story to open, so the announcement must not reach them. Paged: PostgREST
    // returns at most 1000 rows a call. A failed read sends to nobody.
    if (segment === "year_recap") {
      // The year whose story is live, not the calendar year: in January the
      // story members are being sent to is still last year's.
      const { data: liveYear, error: lyErr } = await supabase.rpc("year_recap_live_year");
      if (lyErr || !liveYear) {
        return jsonResponse({ error: "Failed to resolve the live year story", details: lyErr }, 500);
      }
      const year = Number(liveYear);
      const ids: string[] = [];
      for (let from = 0; ; from += 1000) {
        const { data: rows, error: yrErr } = await supabase.from("year_recaps")
          .select("user_id").eq("year", year).eq("eligible", true)
          .order("user_id").range(from, from + 999);
        if (yrErr) {
          return jsonResponse({ error: "Failed to resolve year-recap segment", details: yrErr }, 500);
        }
        for (const r of rows || []) ids.push((r as { user_id: string }).user_id);
        if (!rows || rows.length < 1000) break;
      }
      eligibleProfiles = keepIds(eligibleProfiles, ids);
    }

    // Segment filter: "year_recap_unseen" — members with a story who have not
    // been past its cover (one definition, in SQL, shared with announcements).
    // A failed read sends to nobody.
    if (segment === "year_recap_unseen") {
      const ids: string[] = [];
      for (let from = 0; ; from += 1000) {
        const { data: rows, error: uErr } = await supabase.rpc("year_recap_unseen_ids").range(from, from + 999);
        if (uErr) {
          return jsonResponse({ error: "Failed to resolve year-recap-unseen segment", details: uErr }, 500);
        }
        for (const r of (rows || []) as unknown[]) ids.push(typeof r === "string" ? r : String((r as { year_recap_unseen_ids?: string }).year_recap_unseen_ids ?? ""));
        if (!rows || rows.length < 1000) break;
      }
      eligibleProfiles = keepIds(eligibleProfiles, ids.filter(Boolean));
    }

    // Segments listed by SQL (has_watch and the two halves of the wear test launch).
    // A failed read sends to nobody.
    if (isListedSegment(segment)) {
      const ids: string[] = [];
      for (let from = 0; ; from += 1000) {
        const { data: rows, error: sErr } = await supabase.rpc("broadcast_segment_ids", { p_segment: segment })
          .order("user_id").range(from, from + 999);
        if (sErr) {
          return jsonResponse({ error: `Failed to resolve the ${segment} segment`, details: sErr }, 500);
        }
        for (const r of (rows || []) as { user_id: string }[]) ids.push(r.user_id);
        if (!rows || rows.length < 1000) break;
      }
      eligibleProfiles = keepIds(eligibleProfiles, ids);
    }

    // Segment filter: "lang_<code>" — members whose timezone is in that
    // language's region (lib.LANG_TIMEZONES), minus internal accounts.
    const segLang = segmentLanguage(segment);
    if (segLang) {
      const { data: internalRows, error: intErr } = await supabase.from("internal_accounts").select("user_id");
      if (intErr) {
        return jsonResponse({ error: "Failed to resolve internal accounts", details: intErr }, 500);
      }
      eligibleProfiles = excludeIds(
        filterByLanguageTimezone(eligibleProfiles, segLang),
        (internalRows || []).map((r: { user_id: string }) => r.user_id),
      );
    }

    // Resolve emails via paginated listUsers (1-2 requests) instead of one
    // GoTrue admin call per profile.
    const usersById = new Map<string, { email?: string; last_sign_in_at?: string }>();
    for (let page = 1; ; page++) {
      const { data: pageData, error: listErr } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
      if (listErr) {
        return jsonResponse({ error: "Failed to list users", details: listErr.message }, 500);
      }
      const users = pageData?.users ?? [];
      for (const u of users) usersById.set(u.id, { email: u.email, last_sign_in_at: u.last_sign_in_at });
      if (users.length < 1000) break;
    }

    const DORMANT_CUTOFF_MS = dormantCutoffMs(Date.now());
    const recipients: { uid: string; email: string; lang: Lang }[] = [];
    for (const profile of eligibleProfiles) {
      const user = usersById.get(profile.id);
      if (!user?.email) continue;
      if (cohort && !isDormant(user.last_sign_in_at, DORMANT_CUTOFF_MS)) continue; // active user, skip
      recipients.push({ uid: profile.id, email: user.email, lang: pickLang((profile as { language?: string | null }).language) });
    }

    // Drop permanently-bounced addresses. Applied BEFORE the cap so a dead
    // address can't consume a slot in a limited test slice, and before the
    // dry-run return so the preview count matches what actually sends.
    const bounced = await fetchBouncedEmails(supabase);
    const liveRecipients = excludeBounced(recipients, bounced);
    const bouncedSkipped = recipients.length - liveRecipients.length;

    // Optional limit (e.g. test slice of 20 before sending to whole cohort)
    const effectiveLimit = computeEffectiveLimit(limit);
    const cappedRecipients = capRecipients(liveRecipients, effectiveLimit);

    // Dry run: just return the count without sending
    if (dry_run) {
      return jsonResponse({
        eligible: liveRecipients.length,
        will_send: cappedRecipients.length,
        skipped_bounced: bouncedSkipped,
        cohort,
        campaign_id,
        limit: effectiveLimit,
      });
    }

    // Batched "_NofM" segments: exclude everyone who already received this
    // campaign (matched by subject in email_events, last 14 days), then send the
    // next chunk of what remains. History-based exclusion can't double-send even
    // if a batch is re-clicked or the recipient list changed between batch runs.
    // Caveats: keep the subject identical across the campaign's batches, and
    // leave a few minutes between batches (SES → SNS → ses-webhook ingestion lag).
    let filteredRecipients: typeof cappedRecipients;
    const batchInfo = parseBatchSuffix(segment);
    if (batchInfo) {
      const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
      const { data: sentRows, error: sentErr } = await fetchAllRows<{ email_to: string }>((from, to) => supabase
        .from("email_events")
        .select("email_to")
        .eq("event_type", "sent")
        .eq("subject", subject)
        .gte("created_at", since)
        .range(from, to));
      if (sentErr) {
        return jsonResponse({ error: "Failed to fetch send history for batch segment", details: sentErr }, 500);
      }
      const remaining = excludeAlreadyEmailed(cappedRecipients, (sentRows || []).map(r => r.email_to));
      filteredRecipients = nextBatchSlice(remaining, batchInfo.num, batchInfo.count);
    } else {
      // Legacy batch_1/2/3 positional split, or pass-through for plain segments
      filteredRecipients = batchSegment(cappedRecipients, segment);
    }

    // Queue mode: insert rows for the nightly drain instead of sending now.
    // Skips recipients already pending with the same subject (re-click safe).
    if (enqueue) {
      // 'held' counts as already queued just as much as 'pending' does — a
      // staged send leaves most of the audience held, and a re-click that only
      // looked at 'pending' would queue every held recipient a second time.
      const { data: pendingRows } = await fetchAllRows<{ uid: string }>((from, to) => supabase
        .from("broadcast_queue")
        .select("uid")
        .in("status", ["pending", "held"])
        // By label, not subject: a translated row's subject is in another
        // language, and it must still count as already queued on a re-click.
        .eq("label", subject)
        .range(from, to));
      const alreadyQueued = new Set((pendingRows || []).map(r => r.uid));
      const toQueue = filteredRecipients.filter(r => !alreadyQueued.has(r.uid));
      // Rows are stored fully rendered, so the drain stays a dumb sender.
      const wantsFact = needsFactVars({ subject, body_html: safeHtml });
      const factKeys = new Map<string, string>();
      const vars = wantsFact ? await factVarsFor(supabase, toQueue.map(r => r.uid), factKeys) : new Map();
      // Written once in English, sent in each recipient's app language: one
      // translation per language the audience uses, made here so the queue
      // holds exactly what will be sent. `translate: false` opts a draft out
      // (one already written for a single language). Batched "_NofM" segments
      // stay English: their dedup matches on the subject in the send history.
      // A language whose translation fails or is rejected gets English.
      const wantLangs = (translate === false || batchInfo) ? [] : langsToTranslate(toQueue) as OtherLang[];
      const translations = wantLangs.length
        ? await translateMany({ subject, html: safeHtml }, wantLangs, { tag: "broadcast", timeoutMs: 90000 })
        : new Map<OtherLang, Fields>();
      // The fact itself in the recipient's language, for rows that are going out
      // translated: one read of the pool for those recipients' models only.
      const factPool = (wantsFact && translations.size)
        ? await factPoolFor(supabase, toQueue
          .filter(r => r.lang !== "en" && translations.has(r.lang as OtherLang))
          .map(r => factKeys.get(r.uid) ?? ""))
        : new Map<string, unknown>();
      const baseRows = toQueue.map(r => {
        const loc = r.lang !== "en" ? translations.get(r.lang as OtherLang) : undefined;
        const base = wantsFact ? (vars.get(r.uid) ?? { ...FALLBACK_FACT }) : {};
        const v = (loc && wantsFact)
          ? {
            ...base,
            watchPhrase: watchPhraseIn(r.lang, base.watch, base.watchPhrase !== FALLBACK_FACT.watchPhrase),
            fact: factInLang(factPool, factKeys.get(r.uid), base.fact, r.lang),
          }
          : base;
        return {
          uid: r.uid,
          email: r.email,
          subject: personalizeSubject(loc?.subject ?? subject, null, v, loc ? r.lang : "en"),
          html: personalizeBody(loc?.html ?? safeHtml, null, v, loc ? r.lang : "en"),
          label: subject,
          priority: queuePriority,
          lang: loc ? r.lang : null,
        };
      });
      // Staged send: the first `first_batch` rows go out on the next drain, the
      // rest wait as 'held' until the operator has read the batch-1 metrics.
      // Shuffled first, so the review batch is a random sample rather than the
      // N oldest accounts (the list arrives ordered by created_at). Harmless
      // when nothing is held — queue order doesn't affect an unstaged drain.
      const split = splitFirstBatch(shuffled(baseRows), first_batch);
      const rows = [
        ...split.pending.map(r => ({ ...r, status: "pending" })),
        ...split.held.map(r => ({ ...r, status: "held" })),
      ];
      let queued = 0;
      for (let i = 0; i < rows.length; i += 500) {
        const { error: insErr } = await supabase.from("broadcast_queue").insert(rows.slice(i, i + 500));
        if (insErr) {
          return jsonResponse({ error: "Queue insert failed", details: insErr.message, queued }, 500);
        }
        queued += Math.min(500, rows.length - i);
      }
      console.log(`[send-broadcast] Queued ${queued} (${split.held.length} held, skipped ${alreadyQueued.size} already queued) for nightly drain`);
      return jsonResponse({
        queued,
        // How many rows went into the queue in each language, and which
        // languages were wanted but could not be translated (sent in English).
        by_lang: countByLang(rows),
        translation_failed: wantLangs.filter((l) => !translations.has(l)),
        held: split.held.length,
        first_batch: split.pending.length,
        skipped_already_queued: filteredRecipients.length - toQueue.length,
        total_eligible: filteredRecipients.length,
      });
    }

    // Send via SES in chunks of 100 (tracking upserts stay ≤100 rows each)
    let sent = 0;
    let failed = 0;
    const errors: string[] = [];
    const batchSize = 100;

    const directWantsFact = needsFactVars({ subject, body_html: safeHtml });
    const directVars = directWantsFact
      ? await factVarsFor(supabase, filteredRecipients.map((r) => r.uid))
      : new Map<string, Record<string, string>>();

    for (let i = 0; i < filteredRecipients.length; i += batchSize) {
      const batch = filteredRecipients.slice(i, i + batchSize);
      const tracked = await fetchTrackedUids(supabase, batch.map((r) => r.uid));
      const messages: MailMessage[] = await Promise.all(batch.map(async (r) => {
        const sig = await hmacSign(r.uid, "updates", unsubKey);
        const url = unsubUrl(supabaseUrl, r.uid, sig, "updates");
        const v = directWantsFact ? (directVars.get(r.uid) ?? { ...FALLBACK_FACT }) : {};
        return {
          from: FROM_EMAIL,
          to: [r.email],
          subject: personalizeSubject(subject, null, v),
          html: withUnsubFooter(personalizeBody(safeHtml, null, v), url),
          msgKey: BROADCAST_MSG_KEY,
          headers: {
            "List-Unsubscribe": `<${url}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
          ...(tracked.has(r.uid) ? { configSet: TRACKED_CONFIG_SET } : {}),
        };
      }));

      const { results } = await sendBatch(messages);
      const okRecipients = batch.filter((_, idx) => results[idx].ok);
      sent += okRecipients.length;
      failed += batch.length - okRecipients.length;
      for (let idx = 0; idx < results.length; idx++) {
        const r = results[idx];
        if (!r.ok) errors.push(`${batch[idx].email}: ${r.error}`);
      }

      // Cohort blast: record successful sends so re-clicking won't double-send
      if (cohort && campaign_id && okRecipients.length) {
        const now = new Date().toISOString();
        const rows = okRecipients.map(r => ({ campaign_id, user_id: r.uid, sent_at: now }));
        const { error: trackErr } = await supabase
          .from("email_campaign_sends")
          .upsert(rows, { onConflict: "campaign_id,user_id", ignoreDuplicates: true });
        if (trackErr) {
          errors.push(`Tracking upsert error: ${trackErr.message}`);
        }
      }
    }

    console.log(`[send-broadcast] Sent ${sent}, failed ${failed}, total eligible ${filteredRecipients.length} (segment=${segment})`);
    return jsonResponse({ sent, failed, total: filteredRecipients.length, segment, errors: errors.slice(0, 5) });

  } catch (err) {
    console.error("[send-broadcast] Error:", err);
    return jsonResponse({ error: String(err) }, 500);
  }
}

// Nightly drain: send queued broadcast rows with whatever daily quota remains.
// used_today comes from email_events (ses-webhook logs every send from every
// function), so transactional + campaign email automatically takes priority.
// Queue every scheduled broadcast whose time has come (at most two a run: each
// may translate into six languages), then drain, so a scheduled email goes out
// at its time and not at the nightly drain. Called by pg_cron with the campaign
// secret. A row is claimed first ('running'), so two overlapping runs cannot
// queue it twice; if this run dies after queueing, the nightly drain sends it.
async function runScheduled(req: Request): Promise<Response> {
  if (!triggerSecretOk(req.headers.get("x-campaign-secret"), Deno.env.get("CAMPAIGN_TRIGGER_SECRET") ?? "")) {
    return jsonResponse({ error: "Unauthorized" }, 403);
  }
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const key = serviceKey();
  const supabase = createClient(supabaseUrl, key);
  const { data: due, error: dueErr } = await supabase.from("scheduled_broadcasts")
    .select("id").eq("status", "scheduled").lte("send_at", new Date().toISOString())
    .order("send_at").limit(2);
  if (dueErr) return jsonResponse({ error: "Could not read the schedule", details: dueErr.message }, 500);
  const ran: { id: string; status: string }[] = [];
  for (const d of due || []) {
    const { data: claimed } = await supabase.from("scheduled_broadcasts")
      .update({ status: "running", ran_at: new Date().toISOString() })
      .eq("id", d.id).eq("status", "scheduled").select("id, payload").maybeSingle();
    if (!claimed) continue;
    let status = "failed";
    let result: unknown = null;
    try {
      const res = await handleBody(req, { ...(claimed.payload as Record<string, unknown>), enqueue: true }, true);
      result = await res.json();
      if (res.ok) status = "queued";
    } catch (e) {
      result = { error: String(e) };
    }
    await supabase.from("scheduled_broadcasts").update({ status, result }).eq("id", d.id);
    ran.push({ id: d.id, status });
  }
  let drained: unknown = null;
  if (ran.some((r) => r.status === "queued")) {
    // deno-lint-ignore no-explicit-any
    try { drained = await (await drainQueue(supabase as any, supabaseUrl, key)).json(); }
    catch (e) { drained = { error: String(e) }; }
  }
  console.log(`[send-broadcast] Scheduled run: ${JSON.stringify(ran)}`);
  return jsonResponse({ ran, drained });
}

// One announcement: its English text, a translation per language, where a tap
// goes, who it is for and when. The database sends it (announcements_deliver,
// every 5 minutes); one that is due now is delivered at once.
async function createAnnouncement(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  input: { id?: unknown; body?: unknown; action?: unknown; segment?: unknown; send_at?: unknown; translate?: unknown },
): Promise<Response> {
  const bad = announceInputError(input, Date.now());
  if (bad) return jsonResponse({ error: bad }, 400);
  const text = String(input.body).trim();
  const sendAt = (input.send_at != null && input.send_at !== "") ? parseSendAt(input.send_at, Date.now())! : new Date().toISOString();
  // Changing one that is still waiting (id given). It stays scheduled, so it
  // needs its time; the same text keeps the translations it already has.
  // deno-lint-ignore no-explicit-any
  let old: any = null;
  if (input.id != null) {
    if (input.send_at == null || input.send_at === "") return jsonResponse({ error: "A scheduled announcement needs its send time" }, 400);
    const { data } = await supabase.from("announcements").select("id, body, translations, status").eq("id", String(input.id)).maybeSingle();
    if (!data || data.status !== "scheduled") return jsonResponse({ error: "That announcement is no longer waiting: it has gone out or was cancelled" }, 409);
    old = data;
  }
  const sameText = !!old && String(old.body ?? "").trim() === text;
  const found: Record<string, unknown> = sameText && old.translations && typeof old.translations === "object" ? { ...old.translations } : {};
  if (input.translate !== false && !sameText) {
    const done = await translateMany({ body: text }, OTHER_LANGS, { tag: "announcement", timeoutMs: 60000 });
    for (const [lang, f] of done) found[lang] = f.body;
  }
  const translations = keepAnnouncementTranslations(found);
  if (old) {
    const { data: upd, error: updErr } = await supabase.from("announcements").update({
      body: text,
      translations,
      action: input.action ? String(input.action) : null,
      segment: typeof input.segment === "string" && input.segment ? input.segment : "all",
      send_at: sendAt,
    }).eq("id", old.id).eq("status", "scheduled").select("id, send_at");
    if (updErr) return jsonResponse({ error: "Could not save the announcement", details: updErr.message }, 500);
    if (!upd || !upd.length) return jsonResponse({ error: "That announcement is no longer waiting: it has gone out or was cancelled" }, 409);
    return jsonResponse({
      announced: true, updated: true, id: upd[0].id, send_at: upd[0].send_at, kept_translations: sameText,
      translated: Object.keys(translations).sort(),
      untranslated: input.translate === false ? [] : OTHER_LANGS.filter((l) => !translations[l]),
    });
  }
  const { data: row, error } = await supabase.from("announcements").insert({
    body: text,
    translations,
    action: input.action ? String(input.action) : null,
    segment: typeof input.segment === "string" && input.segment ? input.segment : "all",
    send_at: sendAt,
  }).select("id, send_at").single();
  if (error || !row) return jsonResponse({ error: "Could not save the announcement", details: error?.message }, 500);
  let delivered: unknown = null;
  if (Date.parse(row.send_at) <= Date.now()) {
    const { data, error: dErr } = await supabase.rpc("announcements_deliver");
    delivered = dErr ? { error: dErr.message } : data;
  }
  return jsonResponse({
    announced: true, id: row.id, send_at: row.send_at,
    translated: Object.keys(translations).sort(),
    untranslated: input.translate === false ? [] : OTHER_LANGS.filter((l) => !translations[l]),
    delivered,
  });
}

async function drainQueue(supabase: ReturnType<typeof createClient>, supabaseUrl: string, serviceKey: string, quotaOnly = false) {
  // Unsubscribe links use a dedicated secret when set, else the service-role key.
  // The verifier accepts both, so rotating the service-role key does not invalidate
  // links already delivered. See audit S4.
  const drainUnsubKey = Deno.env.get("UNSUBSCRIBE_HMAC_SECRET") ?? "";
  // Reap claims from crashed drains: anything 'sending' for >15 min goes back
  // to pending. A healthy drain finishes a wave in well under a minute.
  await supabase.from("broadcast_queue")
    .update({ status: "pending", claimed_at: null })
    .eq("status", "sending")
    .lt("claimed_at", new Date(Date.now() - 15 * 60 * 1000).toISOString());

  const dayStart = utcDayStart(Date.now());
  const { count: usedToday, error: cntErr } = await supabase
    .from("email_events")
    .select("id", { count: "exact", head: true })
    .eq("event_type", "sent")
    .gte("created_at", dayStart);
  if (cntErr) {
    return jsonResponse({ error: "Quota count failed", details: cntErr.message }, 500);
  }
  const dailyLimit = DAILY_EMAIL_LIMIT;
  const budget = drainBudget(usedToday ?? 0, dailyLimit);

  // Read-only introspection: report the live quota and what tonight's drain would
  // send, without sending anything. Used to verify the quota wiring after deploy.
  if (quotaOnly) {
    const { count: pending } = await supabase
      .from("broadcast_queue")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending");
    return jsonResponse({
      quota_only: true,
      provider: currentProvider,
      daily_limit: dailyLimit,
      used_today: usedToday,
      budget,
      pending,
    });
  }
  if (budget <= 0) {
    console.log(`[send-broadcast] Drain: no quota left (used ${usedToday} of ${dailyLimit} today)`);
    return jsonResponse({ drained: 0, used_today: usedToday, daily_limit: dailyLimit, budget });
  }

  const { data: rows, error: qErr } = await supabase
    .from("broadcast_queue")
    .select("id, uid, email, subject, html, attempts, lang")
    .eq("status", "pending")
    // priority first (admin_move_broadcast reorders it), id as tie-breaker.
    // With every priority at its 0 default this is the original FIFO.
    .order("priority", { ascending: true })
    .order("id", { ascending: true })
    .limit(budget);
  if (qErr) {
    return jsonResponse({ error: "Queue read failed", details: qErr.message }, 500);
  }
  if (!rows || rows.length === 0) {
    return jsonResponse({ drained: 0, used_today: usedToday, budget, queue_empty: true });
  }

  // Rows queued before an address bounced (or before this filter existed) still
  // point at dead mailboxes. Retire them as 'failed' instead of just skipping:
  // a skipped row stays 'pending' and would be re-selected by every future
  // drain, blocking the same budget slot forever. 'failed' is the correct
  // terminal state here — the address is permanently undeliverable, so there is
  // nothing to retry.
  const drainBounced = await fetchBouncedEmails(supabase);
  const liveRows = excludeBounced(rows, drainBounced);
  const liveIds = new Set(liveRows.map((r: { id: number }) => r.id));
  const bouncedRows = rows.filter((r: { id: number }) => !liveIds.has(r.id));
  if (bouncedRows.length > 0) {
    await supabase.from("broadcast_queue")
      .update({ status: "failed", error: "suppressed: permanent bounce on record" })
      .in("id", bouncedRows.map((r) => r.id));
    console.log(`[send-broadcast] Drain: retired ${bouncedRows.length} row(s) to permanently-bounced addresses`);
  }
  if (liveRows.length === 0) {
    return jsonResponse({
      drained: 0,
      used_today: usedToday,
      budget,
      queue_empty: true,
      skipped_bounced: bouncedRows.length,
    });
  }

  // Claim: move the selected rows to 'sending' first, and work only on the
  // ones the claim actually won — protects against a concurrent drain
  // claiming the same rows between this read and the claim update.
  const ids = liveRows.map((r) => r.id);
  const { data: claimed, error: claimErr } = await supabase
    .from("broadcast_queue")
    .update({ status: "sending", claimed_at: new Date().toISOString() })
    .in("id", ids)
    .eq("status", "pending")
    .select("id, uid, email, subject, html, attempts, lang");
  if (claimErr) {
    return jsonResponse({ error: "Queue claim failed", details: claimErr.message }, 500);
  }
  if (!claimed || claimed.length === 0) {
    return jsonResponse({ drained: 0, used_today: usedToday, budget, queue_empty: true });
  }

  let sent = 0, failed = 0, deferred = 0;
  const errors: string[] = [];
  const batchSize = 100;
  // Runs across batches: N consecutive identical transport failures (e.g. a
  // dead credential, which classifies as a DEFERRAL and so never touches the
  // rawFailedRows breaker) end the run early instead of grinding every queued
  // row through a transport that fails the same way each time.
  let failureStreak = EMPTY_STREAK;
  for (let i = 0; i < claimed.length; i += batchSize) {
    const batch = claimed.slice(i, i + batchSize);
    const tracked = await fetchTrackedUids(supabase, batch.map((r) => r.uid));
    const messages: MailMessage[] = await Promise.all(batch.map(async (r) => {
      const sig = await hmacSign(r.uid, "updates", drainUnsubKey);
      const url = unsubUrl(supabaseUrl, r.uid, sig, "updates");
      return {
        from: FROM_EMAIL,
        to: [r.email],
        subject: r.subject,
        html: withUnsubFooter(r.html, url, pickLang(r.lang)),
        msgKey: BROADCAST_MSG_KEY,
        headers: {
          "List-Unsubscribe": `<${url}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
        ...(tracked.has(r.uid) ? { configSet: TRACKED_CONFIG_SET } : {}),
      };
    }));

    const { results } = await sendBatch(messages);
    failureStreak = updateFailureStreak(failureStreak, results);
    const okIds: number[] = [];
    const rawFailedRows: { id: number; error: string }[] = [];
    // Transient failures (throttling, 5xx, network) stay `pending` so a later
    // drain retries them. Marking them `failed` dropped those recipients for
    // good — the drain only ever re-selects `pending`.
    const rawDeferredRows: { id: number; error: string; attempts?: number }[] = [];
    for (let idx = 0; idx < results.length; idx++) {
      const r = results[idx];
      if (r.ok) okIds.push(batch[idx].id);
      else if (r.retryable || isCredentialFailure(r.status)) {
        rawDeferredRows.push({ id: batch[idx].id, error: r.error });
      } else {
        // attempts = this row's prior permanent verdicts + this one. Only
        // individually-permanent verdicts count; a transient failure or a row
        // folded by someone else's bad batch must never push it toward retirement.
        rawFailedRows.push({
          id: batch[idx].id,
          error: r.error,
          attempts: ((batch[idx] as { attempts?: number }).attempts ?? 0) + 1,
        });
      }
    }

    // Resolve BEFORE any DB write. A single non-retryable verdict is enough
    // to distrust every other verdict in this batch — including other rows
    // also called permanent — so resolveBatchOutcome() folds failedRows into
    // deferredRows wholesale the moment one appears. A tripped batch must
    // never write `failed`.
    const { failedRows, deferredRows } = resolveBatchOutcome(okIds, rawFailedRows, rawDeferredRows, batch.length);
    for (const fr of failedRows) errors.push(fr.error);
    for (const dr of deferredRows) errors.push(`[retryable] ${dr.error}`);

    sent += okIds.length;
    failed += failedRows.length;
    deferred += deferredRows.length;
    if (okIds.length) {
      await supabase.from("broadcast_queue")
        .update({ status: "sent", sent_at: new Date().toISOString(), claimed_at: null }).in("id", okIds);
    }
    // One UPDATE per distinct (error, attempts) payload — not per row. Rows
    // sharing a verdict (the common case: a whole batch failing identically)
    // collapse into a single write; rows with their own error still get it,
    // because a different error is a different group.
    for (const g of groupOutcomeRows(failedRows)) {
      await supabase.from("broadcast_queue")
        .update({
          status: "failed",
          error: g.error.slice(0, 500),
          claimed_at: null,
          attempts: g.attempts ?? 1,
        }).in("id", g.ids);
    }
    // Name each recipient in the log. A row reaching `failed` is someone who
    // will never receive this send, and that must not be silent.
    for (const fr of failedRows) {
      console.warn(`[send-broadcast] Retiring row ${fr.id} after ${fr.attempts ?? 1} permanent verdict(s): ${fr.error.slice(0, 200)}`);
    }
    // Rows are 'sending' now (claimed above), so a retryable failure MUST be
    // reset to pending — otherwise it strands in 'sending' until the reaper.
    for (const g of groupOutcomeRows(deferredRows)) {
      // Carry the incremented count back to `pending`. Without this the fold
      // discards it every drain and the row retries forever — the exact failure
      // the counter exists to stop. Rows deferred for a transient reason have no
      // attempts field, so their count is left untouched.
      const upd: Record<string, unknown> = {
        status: "pending",
        claimed_at: null,
        error: `retrying: ${g.error.slice(0, 480)}`,
      };
      if (typeof g.attempts === "number") upd.attempts = g.attempts;
      await supabase.from("broadcast_queue").update(upd).in("id", g.ids);
    }

    // Circuit breaker. shouldTripBreaker() uses the same predicate
    // resolveBatchOutcome() just used — rawFailedRows.length > 0 — so the two
    // can never disagree: this batch's own rows were already folded into
    // deferredRows above and written to `pending`, never `failed`, by the
    // loop just above this comment. A single non-retryable verdict anywhere
    // in the batch is enough to distrust the transport (bad key, wrong
    // region, provider paused, DNS/identity change), so also release the
    // rest of the claim — the unprocessed remainder from later batches in
    // this drain — back to `pending` and stop: those rows would be walking
    // into the same suspect transport, and leaving them in `sending` would
    // strand them until the reaper.
    // Second trigger, same abort: a run of identical transport failures. A
    // dead credential (401/403) is classified as a DEFERRAL on purpose — see
    // isCredentialFailure — so it never shows up in rawFailedRows and the
    // breaker above stays blind to it; before this check a bad key ground
    // through every queued row (up to 2,000 failed SES calls and ~3 min of
    // wave sleeps) just to defer them all. This batch's rows are already
    // written (deferred → pending), so ending the run costs nothing.
    const transportDead = streakTripped(failureStreak);
    if (shouldTripBreaker(rawFailedRows.length, batch.length) || transportDead) {
      const remaining = claimed.slice(i + batchSize).map((r) => r.id);
      if (remaining.length) {
        await supabase.from("broadcast_queue")
          .update({ status: "pending", claimed_at: null }).in("id", remaining);
      }
      console.error(
        `[send-broadcast] Drain: batch of ${batch.length} had ${rawFailedRows.length} non-retryable failure(s)` +
          (transportDead ? ` and ${failureStreak.count} consecutive identical transport failures` : "") +
          ` (${okIds.length} sent, ${deferredRows.length} deferred, ${failedRows.length} marked failed) — aborting, ` +
          `${remaining.length} additional rows released to pending`,
      );
      break;
    }
  }
  console.log(`[send-broadcast] Drain: sent ${sent}, failed ${failed}, deferred ${deferred}, used_today ${usedToday}, limit ${dailyLimit}, budget ${budget}`);
  return jsonResponse({ drained: sent, failed, deferred, used_today: usedToday, daily_limit: dailyLimit, budget, errors: errors.slice(0, 3) });
}

async function sendEmail(to: string, subject: string, html: string, headers?: Record<string, string>) {
  const result = await sendProviderEmail({ from: FROM_EMAIL, to: [to], subject, html, headers, msgKey: BROADCAST_TEST_MSG_KEY });
  if (!result.ok) {
    throw new Error(`Email send error (${currentProvider}): ${result.error}`);
  }
  return { id: result.id };
}
