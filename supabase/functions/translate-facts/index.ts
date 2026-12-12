// Supabase Edge Function: translate-facts
//
// Fills watch_facts.translations (sql/2026-11-13-fact-translations.sql) and, once
// the facts are done, watch_models.translations: the model page's description
// and history (sql/2026-11-13-model-translations.sql), its spec values, the
// notes under its references (sql/2026-11-14-model-spec-translations.sql) and its
// calibre labels that are words (sql/2026-12-05-model-page-languages.sql). Run by
// pg_cron every five minutes with the campaign secret; each run takes the oldest
// facts still missing a language, asks the model once per language per batch,
// and stores only answers that pass _shared/translate-lib.ts. It works through
// the backlog and then keeps up with newly generated facts by itself.
//
// POST {}                 → translate up to MAX_FACTS facts; with spare room, MAX_MODELS model pages,
//                            with none of those waiting, MAX_MODELS brand pages (brand_pages),
//                            and with none of those either, MAX_PROMOS promo cards (promo_slots,
//                            sql/2026-12-04-promo-slot-translations.sql)
// POST {"dry_run": true}  → report how many of each are waiting, change nothing
// Deploy: npx supabase functions deploy translate-facts --no-verify-jwt

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.117.2";
import { serviceKey } from "../_shared/keys.ts";
import { dataSecretOk } from "../_shared/trigger-auth.ts";
import { OTHER_LANGS } from "../_shared/translate-lib.ts";
import type { Fields, OtherLang } from "../_shared/translate-lib.ts";
import { translateFields, translateMany } from "../_shared/translate.ts";
import { batchFields, chunk, halves, mergeAnswers, mergeModelAnswers, mergePromoAnswers, modelBatchFields, modelMissingLangs, modelSource, modelWorkFilter, promoFields, promoMissingLangs, secondaryDue } from "./lib.ts";
import type { FactRow, ModelRow, PromoRow } from "./lib.ts";

// When a run last found a model page, brand page or promo card to translate. Kept
// in memory only: a cold start forgets it and falls back to the twice-an-hour look.
let lastSecondaryWorkMs = 0;

const BATCH = 12;      // facts per model call
const MAX_FACTS = 36;  // facts per run: 3 batches x 6 languages = 18 calls
const MAX_MODELS = 6;  // model pages per run (~900 characters for the story, about as much again for specs + notes): one call per language
const MODEL_SRC = "id, description, history, specs, refs_by_era, calibers_by_era";

// Model pages are done only on a run with no fact waiting, so one run never does
// both workloads inside the cron's two-minute limit.
// deno-lint-ignore no-explicit-any
async function translateModels(supabase: any, missingAny: string) {
  const { data, error } = await supabase.from("watch_models")
    .select(`${MODEL_SRC}, translations, translate_attempts`)
    .or("description.not.is.null,history.not.is.null").or(missingAny).lt("translate_attempts", 3)
    .order("created_at", { ascending: true }).limit(MAX_MODELS);
  if (error) throw error;
  let rows = ((data ?? []) as ModelRow[]).filter((r) => modelMissingLangs(r).length);
  if (!rows.length) return { rows: 0, stored: 0, calls: 0, rejected: 0 };
  let stored = 0, calls = 0, rejected = 0;
  const answers = new Map<OtherLang, Fields>();
  await Promise.all(OTHER_LANGS.map(async (lang) => {
    const fields = modelBatchFields(rows, lang);
    if (!Object.keys(fields).length) return;
    calls++;
    const out = await translateFields(fields, lang, { timeoutMs: 45000, tag: "models" });
    if (out) answers.set(lang, out); else rejected++;
  }));
  // The calls take a while. A model whose English changed meanwhile (Enrich, an
  // approved edit) is dropped here and picked up fresh on a later run: reference
  // notes are stored by position, so they must never be laid over other English.
  const { data: nowRows, error: nowErr } = await supabase.from("watch_models").select(MODEL_SRC).in("id", rows.map((r) => r.id));
  if (nowErr) throw nowErr;
  const srcNow = new Map(((nowRows ?? []) as ModelRow[]).map((r) => [r.id, modelSource(r)]));
  // Dropped rows stay in `asked` so the answers still line up by position.
  const asked = rows;
  rows = rows.filter((r) => srcNow.get(r.id) === modelSource(r));
  const merged = mergeModelAnswers(asked, answers).filter((m) => rows.some((r) => r.id === m.id));
  for (const m of merged) {
    const { error: upErr } = await supabase.from("watch_models").update({ translations: m.translations }).eq("id", m.id);
    if (upErr) console.error("[translate-facts] model store failed:", upErr.message); else stored++;
  }
  for (const r of rows) {
    const now = { ...r, translations: merged.find((m) => m.id === r.id)?.translations ?? r.translations };
    if (modelMissingLangs(now).length) {
      await supabase.from("watch_models").update({ translate_attempts: r.translate_attempts + 1 }).eq("id", r.id);
    }
  }
  return { rows: rows.length, stored, calls, rejected };
}

// Brand pages (brand_pages.translations): description + history, done on a run
// with no fact and no model page waiting. A brand row is a model row with no
// specs or reference notes, so the model helpers handle it unchanged (its
// "extras" part is empty and is marked done along with the story).
// deno-lint-ignore no-explicit-any
async function translateBrands(supabase: any, missingAny: string) {
  const { data, error } = await supabase.from("brand_pages")
    .select("id, description, history, translations, translate_attempts")
    .not("history", "is", null).or(missingAny).lt("translate_attempts", 3)
    .order("created_at", { ascending: true }).limit(MAX_MODELS);
  if (error) throw error;
  const rows = ((data ?? []) as ModelRow[]).filter((r) => modelMissingLangs(r).length);
  if (!rows.length) return { rows: 0, stored: 0, calls: 0, rejected: 0 };
  let stored = 0, calls = 0, rejected = 0;
  const answers = new Map<OtherLang, Fields>();
  await Promise.all(OTHER_LANGS.map(async (lang) => {
    const fields = modelBatchFields(rows, lang);
    if (!Object.keys(fields).length) return;
    calls++;
    const out = await translateFields(fields, lang, { timeoutMs: 45000, tag: "brands" });
    if (out) answers.set(lang, out); else rejected++;
  }));
  // Same guard as the models: a brand whose English changed during the calls is left for a later run.
  const { data: nowRows, error: nowErr } = await supabase.from("brand_pages").select("id, description, history").in("id", rows.map((r) => r.id));
  if (nowErr) throw nowErr;
  const srcNow = new Map(((nowRows ?? []) as ModelRow[]).map((r) => [r.id, modelSource(r)]));
  const fresh = rows.filter((r) => srcNow.get(r.id) === modelSource(r));
  const merged = mergeModelAnswers(rows, answers).filter((m) => fresh.some((r) => r.id === m.id));
  for (const m of merged) {
    const { error: upErr } = await supabase.from("brand_pages").update({ translations: m.translations }).eq("id", m.id);
    if (upErr) console.error("[translate-facts] brand store failed:", upErr.message); else stored++;
  }
  for (const r of fresh) {
    const now = { ...r, translations: merged.find((m) => m.id === r.id)?.translations ?? r.translations };
    if (modelMissingLangs(now).length) {
      await supabase.from("brand_pages").update({ translate_attempts: r.translate_attempts + 1 }).eq("id", r.id);
    }
  }
  return { rows: fresh.length, stored, calls, rejected };
}

// Promo cards (promo_slots.translations): the admin-written feed cards, done on a
// run with nothing else waiting. Drafts are included so a card is already in every
// language when it goes live; the recap card's text is the app's own and is skipped.
// The table is a handful of rows, so the work list is read whole and decided here.
const MAX_PROMOS = 3;  // cards per run: one call per language each
const PROMO_SRC = "id, eyebrow, heading, body, cta_label";
// deno-lint-ignore no-explicit-any
async function promosWaiting(supabase: any): Promise<PromoRow[]> {
  const { data, error } = await supabase.from("promo_slots")
    .select(`${PROMO_SRC}, translations, translate_attempts`)
    .neq("status", "archived").neq("variant", "recap").lt("translate_attempts", 3)
    .order("created_at", { ascending: true }).limit(50);
  if (error) throw error;
  return ((data ?? []) as PromoRow[]).filter((r) => promoMissingLangs(r).length);
}
// deno-lint-ignore no-explicit-any
async function translatePromos(supabase: any) {
  const rows = (await promosWaiting(supabase)).slice(0, MAX_PROMOS);
  let stored = 0, calls = 0, rejected = 0;
  for (const r of rows) {
    const src = promoFields(r);
    const want = promoMissingLangs(r);
    calls += want.length;
    const answers = await translateMany(src, want, { timeoutMs: 45000, tag: "promos" });
    rejected += want.length - answers.size;
    // Same guard as the pages: a card edited during the calls is left for a later run.
    const { data: now, error: nowErr } = await supabase.from("promo_slots").select(PROMO_SRC).eq("id", r.id).maybeSingle();
    if (nowErr) throw nowErr;
    if (!now || JSON.stringify(promoFields(now as PromoRow)) !== JSON.stringify(src)) continue;
    const translations = mergePromoAnswers(r, answers);
    const patch = answers.size < want.length
      ? { translations, translate_attempts: r.translate_attempts + 1 }
      : { translations };
    const { error: upErr } = await supabase.from("promo_slots").update(patch).eq("id", r.id);
    if (upErr) console.error("[translate-facts] promo store failed:", upErr.message); else if (answers.size) stored++;
  }
  return { rows: rows.length, stored, calls, rejected };
}

// One answer covers a whole batch, and one fact the check refuses used to cost the other
// eleven their translation, run after run. A refused batch is asked again in halves, down
// to single facts, so only the fact at fault stays English.
async function translateSplit(fields: Fields, lang: OtherLang, onCall: () => void): Promise<Fields> {
  const out = await translateFields(fields, lang, { timeoutMs: 45000, tag: "facts" });
  if (out) return out;
  const parts = halves(fields);
  if (parts.length < 2) return {};
  const got: Fields = {};
  for (const part of parts) { onCall(); Object.assign(got, await translateSplit(part, lang, onCall)); }
  return got;
}

serve(async (req) => {
  if (!dataSecretOk(req.headers.get("x-campaign-secret"))) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", serviceKey());

    // PostgREST has no "has all keys" operator, so the work list comes from a
    // filter on each language key being absent, OR-ed together.
    const missingAny = OTHER_LANGS.map((l) => `translations->>${l}.is.null`).join(",");
    // A model or brand page also waits while any language lacks the marker the job
    // writes once its spec values and reference notes are done, or a story field.
    const modelMissingAny = modelWorkFilter();
    if (body?.dry_run) {
      const { count } = await supabase.from("watch_facts")
        .select("id", { count: "exact", head: true }).or(missingAny).lt("translate_attempts", 3);
      const { count: models } = await supabase.from("watch_models")
        .select("id", { count: "exact", head: true })
        .or("description.not.is.null,history.not.is.null").or(modelMissingAny).lt("translate_attempts", 3);
      const { count: brands } = await supabase.from("brand_pages")
        .select("id", { count: "exact", head: true })
        .not("history", "is", null).or(modelMissingAny).lt("translate_attempts", 3);
      const promos = (await promosWaiting(supabase)).length;
      return new Response(JSON.stringify({ dry_run: true, waiting: count ?? null, models_waiting: models ?? null, brands_waiting: brands ?? null, promos_waiting: promos }), { status: 200 });
    }
    const { data, error } = await supabase.from("watch_facts")
      .select("id, fact, translations, translate_attempts")
      .or(missingAny).lt("translate_attempts", 3)
      .order("created_at", { ascending: true }).limit(MAX_FACTS);
    if (error) throw error;
    const rows = (data ?? []) as FactRow[];
    if (!rows.length) {
      // No fact waits. Looking for model pages, brand pages and promo cards reads
      // every model row (about 150 s of database time a day when done every run),
      // so an idle job looks twice an hour, and every run while it is finding work.
      if (!body?.all && !secondaryDue(new Date(), lastSecondaryWorkMs)) {
        return new Response(JSON.stringify({ translated: 0, waiting: 0, skipped_pages: true }), { status: 200 });
      }
      const models = await translateModels(supabase, modelMissingAny);
      if (models.rows) console.log(`[translate-facts] models ${models.rows}, stored ${models.stored}, calls ${models.calls}, rejected ${models.rejected}`);
      const brands = models.rows ? null : await translateBrands(supabase, modelMissingAny);
      if (brands?.rows) console.log(`[translate-facts] brands ${brands.rows}, stored ${brands.stored}, calls ${brands.calls}, rejected ${brands.rejected}`);
      const promos = (models.rows || brands?.rows) ? null : await translatePromos(supabase);
      if (promos?.rows) console.log(`[translate-facts] promos ${promos.rows}, stored ${promos.stored}, calls ${promos.calls}, rejected ${promos.rejected}`);
      if (models.rows || brands?.rows || promos?.rows) lastSecondaryWorkMs = Date.now();
      return new Response(JSON.stringify({ translated: 0, waiting: 0, models, brands, promos }), { status: 200 });
    }

    let stored = 0, calls = 0, rejected = 0;
    for (const batch of chunk(rows, BATCH)) {
      const answers = new Map<OtherLang, Fields>();
      await Promise.all(OTHER_LANGS.map(async (lang) => {
        const fields = batchFields(batch, lang);
        if (!Object.keys(fields).length) return;
        calls++;
        const out = await translateSplit(fields, lang, () => { calls++; });
        if (Object.keys(out).length) answers.set(lang, out);
        if (Object.keys(out).length < Object.keys(fields).length) rejected++;
      }));
      const merged = mergeAnswers(batch, answers);
      const gained = new Set(merged.map((m) => m.id));
      for (const m of merged) {
        const { error: upErr } = await supabase.from("watch_facts").update({ translations: m.translations }).eq("id", m.id);
        if (upErr) console.error("[translate-facts] store failed:", upErr.message); else stored++;
      }
      // Count a try against every row in the batch that is still incomplete, so a
      // fact the model cannot handle stops being retried after three runs.
      for (const r of batch) {
        const done = gained.has(r.id) && OTHER_LANGS.every((l) => {
          const t = merged.find((m) => m.id === r.id)?.translations ?? {};
          return typeof t[l] === "string" && t[l];
        });
        if (!done) await supabase.from("watch_facts").update({ translate_attempts: r.translate_attempts + 1 }).eq("id", r.id);
      }
    }
    console.log(`[translate-facts] rows ${rows.length}, stored ${stored}, calls ${calls}, rejected ${rejected}`);
    return new Response(JSON.stringify({ rows: rows.length, stored, calls, rejected }), { status: 200 });
  } catch (err) {
    console.error("[translate-facts] Error:", err);
    return new Response(JSON.stringify({ error: String(err) }), { status: 500 });
  }
});
