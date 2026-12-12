// identify-watch — pure logic extracted for testability (no Deno/IO/network).
// index.ts imports these; lib.test.ts tests them. Behavior unchanged.
import { promptLanguage } from "../_shared/lang.ts";

// Single shared JSON extractor — index.ts previously defined this inline twice.
export function extractJson(text: string) {
  const m = text.match(/\{[\s\S]*\}/);
  return m ? JSON.parse(m[0]) : null;
}

// Google Search grounding sometimes leaves citation markers in the prose
// ("…the King Seiko. [3, 8]"). Strip "[n]" / "[n, m]" from every string in a
// parsed write-up (objects and arrays walked) before it is stored or shown.
export function stripCitations<T>(v: T): T {
  if (typeof v === "string") {
    return v.replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, "").trim() as unknown as T;
  }
  if (Array.isArray(v)) return v.map(stripCitations) as unknown as T;
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, stripCitations(x)])) as T;
  }
  return v;
}

// Normalize the request `mode` to one of the supported modes for logging.
export function normalizeMode(mode: unknown): "detect" | "enhance" | "identify" | "facts" | "model" | "brand" {
  return mode === "detect" ? "detect"
    : mode === "enhance" ? "enhance"
    : mode === "facts" ? "facts"
    : mode === "model" ? "model"
    : mode === "brand" ? "brand"
    : "identify";
}

// True when a non-empty collection array was supplied.
export function hasCollection(collection: unknown): boolean {
  return Array.isArray(collection) && collection.length > 0;
}

// Strip a data-URI prefix to get the raw base64 payload.
export function stripDataUriPrefix(image: string): string {
  return image.replace(/^data:image\/[a-z]+;base64,/, "");
}

// Determine the media type from a data URI (png vs jpeg).
export function detectMediaType(image: string): "image/png" | "image/jpeg" {
  return image.startsWith("data:image/png") ? "image/png" : "image/jpeg";
}

// Normalize a parsed detect-mode response's `count`.
export function normalizeDetectCount(
  parsed: { count?: number; watches?: unknown[] },
): number {
  return parsed.count ?? parsed.watches?.length ?? 0;
}

interface WatchInfo {
  brand?: string;
  model?: string;
  reference?: string;
}

// Build the enhance-mode prompt (specs/history enrichment).
// `lang` is the member's app language (index.html i18nLang()). The two prose fields
// are saved onto their own watch, so they are written in that language; every other
// field is matched against fixed English values by the client and stays as specified.
export function buildEnhancePrompt(info: WatchInfo, lang?: unknown): string {
  const { brand, model, reference } = info;
  const language = promptLanguage(lang);
  return `Search for detailed specifications of this watch:
Brand: ${brand}
Model: ${model}
${reference ? `Reference: ${reference}` : ""}

Use at most three searches in total: the manufacturer's page for this exact reference first, then one watch database or review if sizes or movement are still missing.

Return a JSON object. Fill every field you can find — only use empty string "" if the information truly does not exist anywhere:
{
  "movementType": "automatic/manual-wind/quartz/digital/solar/spring-drive or empty",
  "caliber": "movement caliber name/number or empty",
  "caseMaterial": "e.g. stainless steel, 18k yellow gold, titanium or empty",
  "caseDiameter": "e.g. 41mm or empty",
  "caseLength": "lug-to-lug e.g. 48mm or empty",
  "caseThickness": "e.g. 12.5mm or empty",
  "weight": "e.g. 155g or empty",
  "waterResistance": "e.g. 300m or empty",
  "crystalType": "sapphire/mineral/plexiglas/hardlex or empty",
  "yearRange": "production years e.g. 2018-present or empty",
  "gender": "men's/women's/unisex or empty",
  "origin": "country of manufacture e.g. Switzerland, Japan or empty",
  "functions": ["list", "of", "key", "features/complications"],
  "description": "Short 1-2 sentence physical description of the watch",
  "background": "2-4 sentences about the model's history, significance, or notable facts. Include any interesting stories (e.g. NASA certification, celebrity associations, design heritage).",
  "productUrl": "official manufacturer product page URL or empty",
  "retailPrice": "current retail price USD or empty"
}

Rules:
- For description: describe what makes this watch visually distinctive.
- For background: focus on what makes this model interesting or significant — history, heritage, notable wearers, records, etc.
- For functions: list complications and key features (e.g. "date", "chronograph", "GMT", "200m water resistance", "power reserve indicator")
- Leave a field empty when the searches do not show it. Do NOT guess.${language ? `\n- Write "description" and "background" in ${language}. Keep every other field, the JSON keys, and all brand, model and reference names exactly as specified above.` : ""}`;
}

// ── Model mode: one era-spanning write-up per watch FAMILY (Submariner across
// 1953–today), for the watch-database model page. Grounded on what members
// actually own so the references/calibers listed are the ones on the page.
export interface ModelInfo {
  brand?: string;
  name?: string;
  aliases?: string[];
  refs?: string[];
  grounding?: { calibers?: string[]; years?: string[]; diameters?: string[]; water_resistance?: string[] };
  wiki_extract?: string | null;
  // Sibling lines that have their own WRotate page (e.g. "Submariner Date" for
  // "Submariner") — their references and calibres must stay off this page.
  siblings?: string[];
}

export function buildModelPrompt(info: ModelInfo): string {
  const { brand, name } = info;
  const aliases = (info.aliases ?? []).filter(Boolean);
  const refs = (info.refs ?? []).filter(Boolean);
  const siblings = (info.siblings ?? []).filter(Boolean);
  const g = info.grounding ?? {};
  const gLines = [
    g.calibers?.length ? `- Calibers members recorded: ${g.calibers.join(", ")}` : "",
    g.years?.length ? `- Production years members recorded: ${g.years.join(", ")}` : "",
    g.diameters?.length ? `- Case diameters members recorded: ${g.diameters.join(", ")}` : "",
    g.water_resistance?.length ? `- Water resistance members recorded: ${g.water_resistance.join(", ")}` : "",
  ].filter(Boolean);
  return `Write the reference page for a watch MODEL FAMILY — every generation and reference of this line across its whole production history, not one specific reference.
Brand: ${brand}
Model family: ${name}
${aliases.length ? `Also written as: ${aliases.join("; ")}\n` : ""}${refs.length ? `References owned by our members: ${refs.join(", ")}\n` : ""}${gLines.length ? `What our members' examples say about it:\n${gLines.join("\n")}\n` : ""}${info.wiki_extract ? `Wikipedia lead paragraph (for grounding — do not copy it):\n${info.wiki_extract.slice(0, 1500)}\n` : ""}${siblings.length ? `Separate lines with their own pages (NOT part of this family): ${siblings.join("; ")}\n` : ""}
Search the official manufacturer website first, then watch databases and reputable histories (Hodinkee, Fratello, WatchTime, Monochrome, forum reference guides). Cover the family from its first reference to today.

Return a JSON object:
{
  "description": "1-2 sentences: what this family is and what defines it (type, purpose, signature design cues)",
  "history": "3-5 sentences on the family's story across eras — origin, key turning points, what changed between generations, why it matters. Plain language, no marketing tone.",
  "refs_by_era": [{"reference": "5513", "years": "1962–1989", "note": "no-date; matte dial from the late 1960s"}],
  "calibers_by_era": [{"caliber": "1520", "years": "1962–1989"}],
  "specs": {"type": "e.g. Dive watch", "size": "range across eras e.g. 40–41mm", "water_resistance": "e.g. 300m", "movement": "e.g. In-house automatic, various calibers", "materials": "e.g. Oystersteel, two-tone, gold"}
}

Rules:
- refs_by_era: 4-10 entries, oldest first, chronologically continuous; prefer references our members own where they fit, and include the current production reference. Use en dashes in year ranges.
- calibers_by_era: 2-8 entries, oldest first.
- If separate lines are listed above, leave out their references, calibres and history entirely, even where a source groups them with this family; a member reference that belongs to one of them is a filing mistake, not part of this family.
- Only state facts you can verify; if a year or caliber is uncertain, say "c." or omit the entry rather than guess.
- Do not repeat the brand name at the start of every sentence. Do not mention prices.`;
}

// ── Brand mode: the write-up for a brand page (/b/<slug>/). Grounded on the
// model families members own, so the history names lines the page lists.
export interface BrandInfo {
  brand?: string;
  models?: string[];
}

export function buildBrandPrompt(info: BrandInfo): string {
  const models = (info.models ?? []).filter(Boolean).slice(0, 30);
  return `Write the reference page for a watch BRAND: its whole story, from its founding to today.
Brand: ${info.brand}
${models.length ? `Model lines our members own: ${models.join("; ")}\n` : ""}
Search the brand's official website first, then reputable histories (Hodinkee, Fratello, WatchTime, Monochrome, the brand's Wikipedia article for dates).

Return a JSON object:
{
  "description": "1-2 sentences: who the brand is and what it is known for",
  "history": "6-9 sentences in 2 or 3 short paragraphs separated by a blank line: founding and founders, key turning points and innovations, the lines that defined it, where it stands today. Plain language, no marketing tone.",
  "founded": "the founding year only, e.g. 1905",
  "country": "the country it is based in today, in English, e.g. Switzerland"
}

Rules:
- Where they fit the story, mention the model lines listed above by name; do not invent lines.
- If this is a collaboration or sub-brand rather than a standalone company, say so plainly and tell the story of the collaboration.
- Only state facts you can verify; if a date is uncertain, say "c." or leave it out rather than guess.
- Do not repeat the brand name at the start of every sentence. Do not mention prices.`;
}

// Build the facts-mode prompt: up to five distinct, interesting, verifiable trivia
// facts. Five at once because the searches are the cost and they are shared: the
// first goes to the member who is waiting, the rest wait in the model's pool.
export function buildFactsPrompt(info: WatchInfo, existingFacts: string[]): string {
  const { brand, model, reference } = info;
  const usedBlock = existingFacts.length
    ? `\nThese facts have already been used — do NOT repeat, rephrase, or overlap with any of them:\n${existingFacts.map((f, i) => `${i + 1}. ${f}`).join("\n")}\n`
    : "";
  return `You are writing five "fun facts" for a watch enthusiast about this watch model:
Brand: ${brand}
Model: ${model}
${reference ? `Reference: ${reference}` : ""}
${usedBlock}
Use search (at most three searches in total) to find the five most interesting, genuinely surprising, and VERIFIABLE facts about this model that a knowledgeable collector would enjoy — history, design heritage, records, notable wearers, engineering quirks, or cultural moments.

Rules:
- Up to five facts, each ONE sentence, museum-placard tone, each about a different thing. Return fewer when fewer are well documented. No preamble, no "Did you know", no citations, no emoji.
- It must be about the watch MODEL (not a specific owner). Must be true — if unsure, pick a safer well-documented fact.
- It must be clearly distinct from any already-used fact listed above.
- Prefer the most interesting fact first; only reach for smaller details once the obvious ones are used.
- If you cannot find this model, or it does not seem to exist under this brand, do NOT say so in a sentence: return {"facts": []}.

Return JSON only:
{"facts": ["one-sentence fact", "another"]}`;
}

// A "fact" that is really the model saying it found nothing ("No verifiable
// information could be found for…", "…is not a recognized Mido model") must
// never be stored: it would be shown to members as a fun fact. 16 such rows
// were in watch_facts on 2026-12-06. Patterns are the phrasings those rows
// used; a real fact that merely contains "fictional" or "mistaken" passes.
const FACT_DISCLAIMER = [
  /\bno (verifiable|official|known|public|reliable|documented|credible) (information|records?|evidence|details|documentation)\b/i,
  /\b(is|was) not a (known|recogni[sz]ed|real|documented)\b/i,
  /\bdoes(n't| not) appear to (exist|be a)\b/i,
  /\b(could|can)(n't| ?not) be (found|verified|confirmed)\b/i,
  /\bno such (watch|model)\b/i,
  /\bis a theoretical model\b/i,
  /\bplease provide\b/i,
  /\b(i|we) (could not|couldn't|cannot|can't|was unable|am unable|were unable)\b/i,
  /\bunable to (find|verify|confirm)\b/i,
];
export function isFactDisclaimer(fact: string): boolean {
  const t = String(fact ?? "");
  return FACT_DISCLAIMER.some((re) => re.test(t));
}

// The facts in a facts-mode answer, without disclaimers and repeats.
// null = not a usable answer (ask again); [] = the model knows nothing to tell.
export function factsFromAnswer(parsed: unknown): string[] | null {
  const a = parsed as { facts?: unknown; fact?: unknown } | null;
  if (!a || typeof a !== "object") return null;
  const list = Array.isArray(a.facts) ? a.facts : "fact" in a ? [a.fact] : null;
  if (!list) return null;
  const out: string[] = [];
  for (const f of list) {
    const t = typeof f === "string" ? f.trim() : "";
    if (t && !isFactDisclaimer(t) && !out.includes(t)) out.push(t);
  }
  return out;
}

// Facts kept per model; the same cap commit_watch_fact_srv applies.
export const FACT_POOL_CAP = 10;

// Rows for the facts nobody has been shown yet, placed after the pool as it is now.
// `expected` is how many facts the pool should hold at this point. More than that
// means another request added facts this answer did not know about, so it may repeat
// them: keep none.
export function spareFactRows(
  modelKey: string, spare: string[], positions: number[], expected: number,
): { model_key: string; position: number; fact: string }[] {
  if (positions.length > expected) return [];
  const next = positions.length ? Math.max(...positions) + 1 : 0;
  return spare.slice(0, Math.max(0, FACT_POOL_CAP - next))
    .map((fact, i) => ({ model_key: modelKey, position: next + i, fact: fact.slice(0, 500) }));
}

// Detect-mode prompt (count watches + bounding boxes). Static.
export const DETECT_PROMPT = `Look at this image and find every wristwatch. For each watch, describe where it is in the image, then provide a bounding box.

The bounding box should be [x, y, width, height] as percentages (0-100) of the image. x is from the left edge, y is from the top edge. The box should be tightly centered on the watch DIAL (the circular/square face where the hands and brand name are). Include the full case and a small margin, but do NOT include other watches or large areas of background.

For a watch box with 4 watches stacked vertically, each watch is roughly 20-25% of the image height. The bounding boxes should NOT overlap.

After your analysis, return JSON:
{"count": N, "watches": [{"boundingBox": [x, y, w, h]}]}

Order watches from top to bottom, left to right.
If no watches visible: {"count": 0, "watches": []}`;

interface CollectionWatch {
  brand?: string;
  name?: string;
  ref?: string;
}

// Build the collection-matching prompt from the user's owned watches.
export function buildCollectionPrompt(collection: CollectionWatch[]): string {
  return `Identify the watch in this image. The user owns: ${collection.map((w) => `${w.brand} ${w.name}${w.ref ? ` (ref: ${w.ref})` : ""}`).join(", ")}

If you recognize it as one of these, use the exact names. Do NOT force a match — if it's not in the list, identify it independently.

Return JSON only, no explanation:
{"watches": [{"brand": "BrandName", "model": "ModelName", "reference": "ref or empty string", "dialText": "text on dial", "estimatedColor": "#hex", "confidence": "high/medium/low", "productUrl": "", "boundingBox": [x, y, width, height]}]}

boundingBox: [x, y, width, height] as percentages (0-100) of image, centered on dial.
estimatedColor: #c9a84c (gold), #94a3b8 (silver), #818cf8 (indigo), #fbbf24 (amber), #38bdf8 (blue), #a78bfa (purple), #f43f5e (rose), #4caf7d (teal)
If no watches: {"watches": []}`;
}

// Cold-identification prompt for Gemini grounded search. Static.
// Cold identify: what a photo shows when there is no collection to match it to
// (adding a watch, adding to the wishlist). At most two searches, and only for the
// reference: every search is billed, and the old prompt ran about 12 a photo. The
// specs it used to ask for come from Enhance, which follows most added watches.
// Tried 2026-12-11 on the 7 hardest of 16 known watches: 4 right, 2 left blank,
// 1 wrong, against 5 right for the old prompt on the same run.
export const COLD_PROMPT = `Look at this image carefully. Identify every watch visible.

For each watch: read all text on the dial, examine the logo, note the case shape, case metal, bezel style, bracelet/strap type, and any distinguishing features. Then run ONE Google search to pin down the exact reference number. Run a second search only if the first leaves two or more references possible. Never run more than two searches, and do not search for specifications, prices or product pages.

Brand identification guide:
- Rolex: Crown logo at 12 o'clock, Cyclops lens over date, Oyster/Jubilee/President bracelets
- Tudor: Shield logo, snowflake hands on Black Bay models
- Omega: Ω symbol, Speedmaster has tachymeter bezel, Seamaster has wave dial
- Patek Philippe: Calatrava cross logo, typically dress watches
- Audemars Piguet: Royal Oak octagonal bezel with 8 hex screws, Tapisserie dial
- Vacheron Constantin: Maltese cross logo
- Cartier: Roman numerals, blue sword hands, cursive "Cartier"
- IWC: "IWC SCHAFFHAUSEN" on dial
- Breitling: Winged B logo, slide rule bezel
- Panerai: Cushion case, crown-protecting bridge
- Grand Seiko: "GS" logo, zaratsu polishing

Respond with ONLY a JSON object, no other text:
{"watches": [{"brand": "BrandName", "model": "ModelName", "reference": "exact reference number or empty string", "dialText": "text you read on dial", "estimatedColor": "#hex", "confidence": "high/medium/low"}]}

Rules:
- Only provide reference if the search or clear visual evidence confirms it. Do NOT guess.
- estimatedColor: #c9a84c (gold), #94a3b8 (silver), #818cf8 (indigo), #fbbf24 (amber), #38bdf8 (blue), #a78bfa (purple), #f43f5e (rose), #4caf7d (teal)
- If no watches: {"watches": []}`;

// Brand-cue block reused by the Claude fallback prompt. Static.
export const BRAND_CUES = `Brand identification guide:
- Rolex: Crown logo at 12 o'clock, "ROLEX" on dial, Cyclops lens over date, Oyster/Jubilee/President bracelets, fluted or smooth bezel
- Tudor: Shield logo at 12 o'clock, "TUDOR" on dial, snowflake hands on Black Bay models, rose or shield emblem
- Omega: Ω symbol, "OMEGA" on dial, Speedmaster has tachymeter bezel, Seamaster has wave dial pattern
- Patek Philippe: Calatrava cross logo, "PATEK PHILIPPE GENEVE" on dial, typically dress watches with leather straps
- Audemars Piguet: "AP" initials, Royal Oak has octagonal bezel with 8 exposed hexagonal screws, "Tapisserie" waffle dial pattern
- Vacheron Constantin: Maltese cross logo, "VACHERON CONSTANTIN" on dial, Overseas has distinctive cross-shaped bezel
- Cartier: Roman numerals, blue sword hands, "Cartier" in cursive, Santos has exposed screws
- IWC: "IWC SCHAFFHAUSEN" on dial, Portugieser has railroad chapter ring
- Breitling: Winged B logo, "BREITLING" on dial, often with slide rule bezel
- Panerai: Cushion case, crown-protecting bridge/lever, large luminous numerals
- Grand Seiko: "GS" logo, "Grand Seiko" text, zaratsu polishing with sharp case edges
- GRØNE: "GRØNE" on dial, Danish microbrand, minimalist Scandinavian design
- Anoma: "Anoma" on dial, microbrand`;

// Claude Opus fallback prompt for cold identification.
export function buildClaudeFallbackPrompt(): string {
  return `Look at this image carefully. Identify every watch visible.

For each watch, describe what you see: read the text on the dial, look at the logo, note the case shape, bezel, bracelet/strap, and any distinguishing features. Then give your best identification.

${BRAND_CUES}

After your analysis, return a JSON object with your identifications:
{"watches": [{"brand": "BrandName", "model": "ModelName", "reference": "ref or empty string", "dialText": "text you read on dial", "estimatedColor": "#hex", "confidence": "high/medium/low", "yearRange": "e.g. 2018-2023 or empty string", "movementType": "automatic/manual-wind/quartz or empty string", "caliber": "movement caliber name or empty string", "caseMaterial": "e.g. stainless steel or empty string", "caseDiameter": "e.g. 41mm or empty string", "waterResistance": "e.g. 300m or empty string", "retailPrice": "estimated retail USD or empty string", "productUrl": "", "boundingBox": [x, y, width, height]}]}

For boundingBox: provide [x, y, width, height] as percentages (0-100) of the image dimensions, centered on the watch dial. Order watches from top to bottom.
For estimatedColor pick from: #c9a84c (gold), #94a3b8 (slate/silver), #818cf8 (indigo), #fbbf24 (amber), #38bdf8 (sky blue), #a78bfa (purple), #f43f5e (rose), #4caf7d (teal)
Only provide reference if you are confident. Do NOT guess reference numbers.
If no watches: {"watches": []}`;
}

// Model key for the shared fun-fact pool. MUST match the SQL in
// sql/2026-07-20-watch-fun-facts.sql — `lower(trim(brand)) || '|' || lower(trim(name))`
// — because that is what pick/commit_watch_fact key the pool on.
export function factModelKey(brand: string, name: string): string {
  return `${(brand ?? "").trim().toLowerCase()}|${(name ?? "").trim().toLowerCase()}`;
}

// True when the caller owns a watch matching this brand/model. Facts generation is
// gated on this: brand/model arrived straight from the client with no validation, so
// one user could mint a fact pool (and burn a grounded Gemini search) for any string
// they liked, for watches nobody owns. Compared on the same normalized key the pool
// itself uses, so "  rolex " and "Rolex" are the same watch.
export function ownsFactModel(
  watchRows: { brand?: string | null; name?: string | null }[],
  brand: string,
  model: string,
): boolean {
  const want = factModelKey(brand, model);
  return (watchRows || []).some((w) => factModelKey(w?.brand ?? "", w?.name ?? "") === want);
}

// How long a "Google knows nothing about this model" answer stands before the
// searches are paid for again.
export const FACT_MISS_DAYS = 30;
export function factMissFresh(missedAt: string | null | undefined, nowMs: number): boolean {
  if (!missedAt) return false;
  const t = new Date(missedAt).getTime();
  return Number.isFinite(t) && nowMs - t < FACT_MISS_DAYS * 86400000;
}
