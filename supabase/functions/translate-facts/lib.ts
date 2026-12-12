// translate-facts — pure helpers (no IO).
import { freshTranslation, OTHER_LANGS, srcHash } from "../_shared/translate-lib.ts";
import type { Fields, OtherLang } from "../_shared/translate-lib.ts";

export type FactRow = { id: string; fact: string; translations: Record<string, string> | null; translate_attempts: number };

/** Languages a fact still lacks. */
export function missingLangs(row: FactRow): OtherLang[] {
  const t = row.translations ?? {};
  return OTHER_LANGS.filter((l) => typeof t[l] !== "string" || !t[l].trim());
}

/** One request body per language: the facts that lack it, keyed f0, f1, …
 *  (position in `rows`), so an answer can be matched back to its row. */
export function batchFields(rows: FactRow[], lang: OtherLang): Fields {
  const out: Fields = {};
  rows.forEach((r, i) => { if (missingLangs(r).includes(lang)) out[`f${i}`] = r.fact; });
  return out;
}

/** Fold the per-language answers back into each row's translations. Returns
 *  only rows that gained something. */
export function mergeAnswers(
  rows: FactRow[],
  answers: Map<OtherLang, Fields>,
): { id: string; translations: Record<string, string> }[] {
  const out: { id: string; translations: Record<string, string> }[] = [];
  rows.forEach((r, i) => {
    const t: Record<string, string> = { ...(r.translations ?? {}) };
    let gained = false;
    for (const [lang, fields] of answers) {
      const v = fields[`f${i}`];
      if (typeof v === "string" && v.trim()) { t[lang] = v.trim(); gained = true; }
    }
    if (gained) out.push({ id: r.id, translations: t });
  });
  return out;
}

/** A batch cut in two, for asking again after a refused answer. One field (or none)
 *  cannot be cut: returns it alone. */
export function halves(fields: Fields): Fields[] {
  const keys = Object.keys(fields);
  if (keys.length < 2) return [fields];
  const mid = Math.ceil(keys.length / 2);
  const pick = (ks: string[]) => Object.fromEntries(ks.map((k) => [k, fields[k]]));
  return [pick(keys.slice(0, mid)), pick(keys.slice(mid))];
}

export function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// ── Model pages (watch_models.translations) ──────────────────────────────────
// Two parts per language, each stored whole or not at all:
//   the story  — description + history
//   the extras — the spec values that are words (specs), the note under each
//                reference (refs_by_era[].note) and the calibre labels that are
//                words rather than a calibre's name (calibers_by_era[].caliber:
//                "Quartz", "Automatic (self-wind)", never "ETA 2824" or "Alpha")
// They are tracked apart so a model whose story is already translated is asked
// only for its extras, never for the story again.
//
// Stored shape, per language:
//   { description, history,
//     specs: { materials: "…", movement: "…" },   only the keys that were translated
//     ref_notes: ["…", null, "…"],                same length and order as refs_by_era
//     cals: { "Swiss Quartz": "…" },              calibre labels, keyed by the English label
//     extras: 2 }                                 the extras were handled (EXTRAS_V)
// ref_notes go by position. That is safe because the stored translations can
// never outlive the English they were made from: the database strips the extras
// whenever specs or refs_by_era change (sql/2026-11-14-model-spec-translations.sql),
// the job checks the English again just before it stores (modelSource), and the
// page uses ref_notes only when its length matches refs_by_era.
export type ModelText = {
  description?: string; history?: string;
  specs?: Record<string, string>; ref_notes?: (string | null)[]; cals?: Record<string, string>; extras?: number;
};
export type ModelRow = {
  id: string; description: string | null; history: string | null;
  specs?: unknown; refs_by_era?: unknown; calibers_by_era?: unknown;
  translations: Record<string, ModelText> | null; translate_attempts: number;
};
/** Bump to have every model's extras made again. 2 (2026-12-05): calibre labels joined
 *  the extras. A page keeps showing the extras it has while they are made again. */
export const EXTRAS_V = 2;
const MODEL_FIELDS = ["description", "history"] as const;
// The spec values the model page prints (model-page.js: hero caption + reference rows).
export const SPEC_KEYS = ["type", "size", "water_resistance", "movement", "materials"] as const;
const has = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** True when a spec value has words in it. "40mm", "37.5mm–48mm" and
 *  "10 bar (100m)/145 psi (328ft)" are the same in every language and are never sent. */
export function hasWords(v: string): boolean {
  return /\p{L}{2,}/u.test(v.replace(/(?<!\p{L})(?:mm|cm|m|ft|bar|atm|psi|vph)(?!\p{L})/giu, ""));
}

const refsOf = (row: ModelRow): unknown[] => Array.isArray(row.refs_by_era) ? row.refs_by_era : [];
const calsOf = (row: ModelRow): unknown[] => Array.isArray(row.calibers_by_era) ? row.calibers_by_era : [];

/** True when a calibre label describes a movement in words ("Japanese Quartz",
 *  "Manual-wind movements", "Unknown") instead of naming one. A label with a digit
 *  ("ETA 2824-2", "NH35") or without one of these words ("Alpha", "LeCoultre",
 *  "N-Type") is a name and is never sent. */
export function calibreIsWords(v: string): boolean {
  return !/\d/.test(v) &&
    /quartz|automatic|mechanical|manual|hand-?w|self-?wind|movement|digital|solar|chronograph|various|unknown|not available|module|ebauche/i.test(v);
}

/** The English of a model's extras: s_<spec key>, r<position in refs_by_era> and
 *  c<position in calibers_by_era>. */
export function extraFields(row: ModelRow): Fields {
  const out: Fields = {};
  const sp = (row.specs && typeof row.specs === "object" && !Array.isArray(row.specs)) ? row.specs as Record<string, unknown> : {};
  for (const k of SPEC_KEYS) { const v = sp[k]; if (has(v) && hasWords(v)) out[`s_${k}`] = v; }
  refsOf(row).forEach((r, j) => {
    const note = (r && typeof r === "object") ? (r as Record<string, unknown>).note : null;
    if (has(note)) out[`r${j}`] = note;
  });
  calsOf(row).forEach((c, j) => {
    const label = (c && typeof c === "object") ? (c as Record<string, unknown>).caliber : null;
    if (has(label) && calibreIsWords(label)) out[`c${j}`] = label;
  });
  return out;
}

/** Fingerprint of everything a model's translations are made from. The job reads
 *  it before asking and again before storing; a model edited in between is skipped. */
export function modelSource(row: ModelRow): string {
  return srcHash({ description: row.description ?? "", history: row.history ?? "", n: String(refsOf(row).length), ...extraFields(row) });
}

/** Every number in the English must still be in the translation ("40mm" may
 *  become "40 mm" and "18,000" "18.000", but not "38"). English ordinals
 *  ("20th century") are left out: other languages write them as words or in
 *  Roman numerals. A decade ("1990s") may come back whole ("années 1990",
 *  "1990er") or as its last two digits, which is how Spanish, Italian and
 *  Portuguese write it ("años 90", "anni '90", "anos 90"): until 2026-12-05 the
 *  short form was refused, and every model with a decade in a reference note
 *  stayed English in those three languages. */
export function numbersKept(src: string, out: string): boolean {
  const left: string[] = out.match(/\d+/g) ?? [];
  const take = (n: string): boolean => {
    const i = left.indexOf(n);
    if (i === -1) return false;
    left.splice(i, 1);
    return true;
  };
  for (const m of src.replace(/\d+(?:st|nd|rd|th)\b/gi, " ").matchAll(/(\d+)(s\b)?/g)) {
    const n = m[1];
    if (take(n)) continue;
    if (m[2] && n.length === 4 && take(n.slice(2))) continue;
    return false;
  }
  return true;
}

/** What a model still lacks in one language. */
export function modelMissing(row: ModelRow, lang: OtherLang): { story: boolean; extras: boolean } {
  const t = (row.translations ?? {})[lang];
  return {
    story: MODEL_FIELDS.some((f) => has(row[f]) && !has(t?.[f])),
    extras: t?.extras !== EXTRAS_V,
  };
}

/** Languages a model still lacks. A language counts as done only when every
 *  field the English has is there, so a part is never half one language. */
export function modelMissingLangs(row: ModelRow): OtherLang[] {
  return OTHER_LANGS.filter((l) => { const m = modelMissing(row, l); return m.story || m.extras; });
}

/** The work-list filter for PostgREST's or=(…): a row waits while any language has
 *  no entry, lacks the current extras marker, or lacks a story field the English has.
 *  The last part was missing until 2026-12-05: a language whose story call failed
 *  while its (empty) extras were stored got an entry with a marker and no story,
 *  and was never selected again (six brand pages stayed English in Portuguese). */
export function modelWorkFilter(): string {
  return OTHER_LANGS.flatMap((l) => [
    `translations->>${l}.is.null`,
    `translations->${l}->>extras.is.null`,
    `translations->${l}->>extras.neq.${EXTRAS_V}`,
    ...MODEL_FIELDS.map((f) => `and(${f}.not.is.null,translations->${l}->>${f}.is.null)`),
  ]).join(",");
}

/** One request body per language, keyed m0_description, m0_history, m0_s_type,
 *  m0_r0, m1_… Only the parts that language lacks. */
export function modelBatchFields(rows: ModelRow[], lang: OtherLang): Fields {
  const out: Fields = {};
  rows.forEach((r, i) => {
    const m = modelMissing(r, lang);
    if (m.story) for (const f of MODEL_FIELDS) if (has(r[f])) out[`m${i}_${f}`] = r[f] as string;
    if (m.extras) for (const [k, v] of Object.entries(extraFields(r))) out[`m${i}_${k}`] = v;
  });
  return out;
}

/** Fold the answers back in. A part is stored for a model only when every field
 *  it asked for came back (and, for the extras, kept its numbers); a model with
 *  no extras to translate is marked done without a call. Returns only rows that
 *  gained something. */
export function mergeModelAnswers(
  rows: ModelRow[],
  answers: Map<OtherLang, Fields>,
): { id: string; translations: Record<string, ModelText> }[] {
  const out: { id: string; translations: Record<string, ModelText> }[] = [];
  rows.forEach((r, i) => {
    const t: Record<string, ModelText> = { ...(r.translations ?? {}) };
    let gained = false;
    for (const lang of OTHER_LANGS) {
      const fields = answers.get(lang) ?? {};
      const missing = modelMissing(r, lang);
      const entry: ModelText = { ...(t[lang] ?? {}) };
      let got = false;
      if (missing.story) {
        const wanted = MODEL_FIELDS.filter((f) => has(r[f]));
        if (wanted.length && wanted.every((f) => has(fields[`m${i}_${f}`]))) {
          for (const f of wanted) entry[f] = fields[`m${i}_${f}`].trim();
          got = true;
        }
      }
      if (missing.extras) {
        const wanted = extraFields(r);
        const keys = Object.keys(wanted);
        if (keys.every((k) => has(fields[`m${i}_${k}`]) && numbersKept(wanted[k], fields[`m${i}_${k}`]))) {
          const specs: Record<string, string> = {};
          const notes: (string | null)[] = refsOf(r).map(() => null);
          const cals: Record<string, string> = {};
          for (const k of keys) {
            const v = fields[`m${i}_${k}`].trim();
            if (k.startsWith("s_")) specs[k.slice(2)] = v;
            else if (k.startsWith("c")) cals[wanted[k].trim()] = v;
            else notes[Number(k.slice(1))] = v;
          }
          entry.specs = specs; entry.ref_notes = notes; entry.cals = cals; entry.extras = EXTRAS_V;
          got = true;
        }
      }
      if (got) { t[lang] = entry; gained = true; }
    }
    if (gained) out.push({ id: r.id, translations: t });
  });
  return out;
}

// ── Promo cards (promo_slots.translations) ───────────────────────────────────
// The admin-written feed cards. Stored like a drip, per language, whole or not
// at all: { src: <fingerprint of the English>, heading, body, … } with only the
// fields the English has. An entry counts only while its fingerprint matches.
export type PromoRow = {
  id: string; eyebrow: string | null; heading: string | null; body: string | null; cta_label: string | null;
  translations: Record<string, unknown> | null; translate_attempts: number;
};
export const PROMO_FIELDS = ["eyebrow", "heading", "body", "cta_label"] as const;

/** The English of a card: the fields that have text. */
export function promoFields(row: PromoRow): Fields {
  const out: Fields = {};
  for (const k of PROMO_FIELDS) { const v = row[k]; if (has(v)) out[k] = v; }
  return out;
}

/** Languages a card still lacks (or holds for other English). A card with no text lacks none. */
export function promoMissingLangs(row: PromoRow): OtherLang[] {
  const src = promoFields(row);
  if (!Object.keys(src).length) return [];
  return OTHER_LANGS.filter((l) => !freshTranslation(row.translations, l, src));
}

/** What to store after a round of answers: the entries that still match the
 *  English plus the new ones. Anything made from other English is dropped. */
export function mergePromoAnswers(row: PromoRow, answers: Map<OtherLang, Fields>): Record<string, Fields> {
  const src = promoFields(row);
  const hash = srcHash(src);
  const out: Record<string, Fields> = {};
  for (const l of OTHER_LANGS) {
    const got = answers.get(l);
    const made = got && Object.keys(src).every((k) => has(got[k]))
      ? Object.fromEntries(Object.keys(src).map((k) => [k, got[k].trim()]))
      : null;
    const kept = made ?? freshTranslation(row.translations, l, src);
    if (kept) out[l] = { src: hash, ...kept };
  }
  return out;
}

// Whether a run with no fact waiting should look for model pages, brand pages and
// promo cards. The job runs every 3 minutes; the look reads every model row, so an
// idle job does it on the first run of each half hour only. While it is finding
// work (the last find was under 10 minutes ago) every run looks, so a backlog
// still drains at full speed.
export function secondaryDue(now: Date, lastWorkMs: number): boolean {
  if (now.getUTCMinutes() % 30 < 3) return true;
  return lastWorkMs > 0 && now.getTime() - lastWorkMs < 10 * 60 * 1000;
}
