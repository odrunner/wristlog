// Supabase Edge Function: build-year-recap
//
// "Your 2026 on the wrist": reads one member at a time, turns their year into
// the stored recap (lib.ts computeYearRecap) and writes it to year_recaps
// (sql/2026-12-06-year-recap.sql). A stored row is frozen: an existing one is
// never changed, so the function is safe to call again.
//
// POST { year, cutoff: "YYYY-MM-DD", after?: uuid, limit?: 1..100 (40), only?: uuid[], dry_run?: boolean }
//   header x-campaign-secret = DATA_TRIGGER_SECRET
// →    { processed, skipped, eligible, next, types, slides }
//   processed  members whose year was computed
//   skipped    members with no watch (nothing of theirs can count), no detail reads
//   eligible   of the processed, those with at least two earned slides
//   next       pass as `after` for the next page; null when this was the last
//   types      eligible members per type; slides: eligible members per earned slide
// dry_run computes and counts but writes nothing. `only` takes just those members.
// A real run answers 400 unless year_recap_meta has a row for the year with
// the same cutoff (insert it first, Task 10 Step 2).
//
// Every read is one member's rows with an explicit column list. Never
// timegrapher_results.tick_data: bulk reads through PostgREST took production
// down on 2026-08-13 (CLAUDE.md, "Off-Supabase Backups").
// Deploy: npx supabase functions deploy build-year-recap --no-verify-jwt

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.117.2";
import { serviceKey } from "../_shared/keys.ts";
import { dataSecretOk } from "../_shared/trigger-auth.ts";
import { buildCutoffError, computeYearRecap, kudosLogIds, parseBuildRequest, publicCollectionVisibility, tallyKudos, YR } from "./lib.ts";
import type { YearInput, YearRecap } from "./lib.ts";

const ROWS = 1000;         // rows per read, PostgREST's own cap
const MAX_ROWS = 5000;     // per member per table
const ID_CHUNK = 100;      // log ids per likes read (they travel in the URL)
const AT_ONCE = 4;         // members read side by side

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// One member's rows of one table, a page at a time in a stable order.
// deno-lint-ignore no-explicit-any
async function readAll<T>(page: (from: number, to: number) => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < MAX_ROWS; from += ROWS) {
    const { data, error } = await page(from, from + ROWS - 1);
    if (error) throw error;
    out.push(...((data ?? []) as T[]));
    if ((data ?? []).length < ROWS) break;
  }
  return out;
}

// deno-lint-ignore no-explicit-any
async function buildMember(supabase: any, member: { id: string; display_name: string | null; profile_privacy?: string | null; collection_visibility: string | null }, year: number, cutoff: string): Promise<YearRecap | null> {
  const uid = member.id;
  // Timestamps are counted by their UTC date: January 1 up to the end of the cutoff day.
  const from = `${year}-01-01T00:00:00Z`;
  const until = new Date(Date.parse(cutoff + "T00:00:00Z") + 86_400_000).toISOString();

  const watches = await readAll<YearInput["watches"][number]>((a, b) =>
    supabase.from("watches").select("id, brand, name, image, watch_privacy, created_at, purchase_date")
      .eq("user_id", uid).order("id", { ascending: true }).range(a, b)
  );
  // Only a watch still in the collection can be counted, worn or measured.
  if (!watches.length) return null;

  const [logs, readings, given] = await Promise.all([
    readAll<YearInput["logs"][number]>((a, b) =>
      supabase.from("logs").select("id, watch_id, date, use_case, visibility, photo_url, moderation_status")
        .eq("user_id", uid).order("id", { ascending: true }).range(a, b)
    ),
    readAll<YearInput["readings"][number]>((a, b) =>
      supabase.from("timegrapher_results").select("watch_id, rate, created_at, tick_count")
        .eq("user_id", uid).gte("created_at", from).lt("created_at", until)
        .order("created_at", { ascending: true }).order("id", { ascending: true }).range(a, b)
    ),
    supabase.from("likes").select("log_id", { head: true, count: "exact" })
      .eq("user_id", uid).gte("created_at", from).lt("created_at", until),
  ]);
  if (given.error) throw given.error;

  const logIds = kudosLogIds(watches, logs, year, cutoff);
  const likes: { log_id: string; user_id: string }[] = [];
  for (let i = 0; i < logIds.length; i += ID_CHUNK) {
    const ids = logIds.slice(i, i + ID_CHUNK);
    likes.push(...await readAll<{ log_id: string; user_id: string }>((a, b) =>
      supabase.from("likes").select("log_id, user_id")
        .in("log_id", ids).neq("user_id", uid).gte("created_at", from).lt("created_at", until)
        .order("log_id", { ascending: true }).order("user_id", { ascending: true }).range(a, b)
    ));
  }
  const { likesByLog, top } = tallyKudos(likes, uid);

  let topFan: YearInput["topFan"] = null;
  if (top && top.kudos >= YR.MIN_FAN_KUDOS) {
    const { data, error } = await supabase.from("profiles").select("display_name, avatar_url").eq("id", top.userId).maybeSingle();
    if (error) throw error;
    if (data?.display_name) topFan = { name: data.display_name, avatar: data.avatar_url ?? null, kudos: top.kudos };
  }

  // Kudos given are to other members: a like on one's own post is taken off.
  let kudosGiven = given.count ?? 0;
  for (let i = 0; kudosGiven > 0 && i < logs.length; i += ID_CHUNK) {
    const own = await supabase.from("likes").select("log_id", { head: true, count: "exact" })
      .eq("user_id", uid).in("log_id", logs.slice(i, i + ID_CHUNK).map((l) => l.id))
      .gte("created_at", from).lt("created_at", until);
    if (own.error) throw own.error;
    kudosGiven = Math.max(0, kudosGiven - (own.count ?? 0));
  }

  return computeYearRecap({
    year, cutoff,
    displayName: member.display_name ?? "",
    collectionVisibility: publicCollectionVisibility(member.profile_privacy, member.collection_visibility),
    watches, logs,
    readings: readings.map((r) => ({ ...r, rate: r.rate === null ? null : Number(r.rate) })),
    likesByLog,
    kudosGiven,
    topFan,
  });
}

serve(async (req) => {
  if (!dataSecretOk(req.headers.get("x-campaign-secret"))) return json({ error: "Unauthorized" }, 401);
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const parsed = parseBuildRequest(await req.json().catch(() => null));
    if ("error" in parsed) return json({ error: parsed.error }, 400);
    const { year, cutoff, after, limit, only, dryRun } = parsed;
    const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", serviceKey());

    // A real run's rows are frozen: they must count up to the same day as
    // year_recap_finalize, which reads year_recap_meta.cutoff.
    if (!dryRun) {
      const { data: meta, error: metaErr } = await supabase.from("year_recap_meta").select("cutoff").eq("year", year).maybeSingle();
      if (metaErr) throw metaErr;
      const cutoffErr = buildCutoffError(meta, cutoff);
      if (cutoffErr) return json({ error: cutoffErr }, 400);
    }

    let q = supabase.from("profiles").select("id, display_name, profile_privacy, collection_visibility").order("id", { ascending: true });
    if (only) q = q.in("id", only);
    else {
      if (after) q = q.gt("id", after);
      q = q.limit(limit);
    }
    const { data: members, error } = await q;
    if (error) throw error;
    const page = (members ?? []) as { id: string; display_name: string | null; profile_privacy: string | null; collection_visibility: string | null }[];

    // Everything is computed before anything is written, so a failed read
    // stores nothing for this page.
    const built: { id: string; recap: YearRecap }[] = [];
    let skipped = 0;
    for (let i = 0; i < page.length; i += AT_ONCE) {
      const recaps = await Promise.all(page.slice(i, i + AT_ONCE).map((m) => buildMember(supabase, m, year, cutoff)));
      recaps.forEach((recap, k) => {
        if (recap) built.push({ id: page[i + k].id, recap });
        else skipped++;
      });
    }

    const types: Record<string, number> = {};
    const slides: Record<string, number> = {};
    let eligible = 0;
    for (const { recap } of built) {
      if (!recap.eligible) continue;
      eligible++;
      types[recap.type] = (types[recap.type] || 0) + 1;
      for (const s of recap.slides) slides[s.kind] = (slides[s.kind] || 0) + 1;
    }

    if (!dryRun && built.length) {
      // ignoreDuplicates = ON CONFLICT DO NOTHING: a member who already has a
      // row for the year keeps it exactly as it is.
      const { error: insErr } = await supabase.from("year_recaps").upsert(
        built.map(({ id, recap }) => ({ user_id: id, year, payload: recap, type: recap.type, eligible: recap.eligible })),
        { onConflict: "user_id,year", ignoreDuplicates: true },
      );
      if (insErr) throw insErr;
    }

    const next = !only && page.length === limit ? page[page.length - 1].id : null;
    return json({ processed: built.length, skipped, eligible, next, types, slides, dry_run: dryRun });
  } catch (err) {
    // Code and message only: a failed insert's `details` can carry the row,
    // which is a member's stored recap.
    // deno-lint-ignore no-explicit-any
    const e = err as any;
    console.error("[build-year-recap]", e?.code ?? "", e?.message ?? String(err));
    return json({ error: "Internal error" }, 500);
  }
});
