// _shared/email-personalize — pure text/personalization helpers shared by the
// two senders that personalize per recipient: run-campaign (the onboarding
// drip) and send-broadcast (one-off sends). Kept in one place so the drip and a
// broadcast of the same copy can never render differently.
// No Deno/IO/network.
import { THERE } from "./lang.ts";
import type { Lang } from "./lang.ts";

// Replace the {{name}} placeholder with a display name, falling back to "there".
// True when a display name reads like a real name (not a handle, initials, or a
// random id) — so we only greet "Hi {name}," when it won't look broken.
// Rules: 2–20 chars, letters/space/apostrophe/hyphen only (no digits/symbols),
// and contains at least one vowel (rejects consonant-only initials like "CN").
export function looksLikeName(name: string | null | undefined): boolean {
  const t = (name ?? "").trim();
  if (t.length < 2 || t.length > 20) return false;
  if (!/^[\p{L} '’-]+$/u.test(t)) return false;
  if (!/[aeiouyàáâäãåèéêëìíîïòóôöõùúûüæø]/iu.test(t)) return false;
  return true;
}

// Resolve the greeting name: the trimmed display name when it looks real, else
// "there", or that language's stand-in when the email itself is translated
// (`lang` is the language the copy is in, not the member's setting).
export function personalizeName(displayName: string | null | undefined, lang: string = "en"): string {
  if (looksLikeName(displayName)) return (displayName as string).trim();
  return Object.prototype.hasOwnProperty.call(THERE, lang) ? THERE[lang as Lang] : THERE.en;
}

// Substitute {{name}} plus any extra tokens (e.g. {{watch}}, {{fact}}).
function fillTokens(
  text: string,
  displayName: string | null | undefined,
  vars: Record<string, string>,
  escape: boolean,
  lang: string,
): string {
  // A function, so a name is never read as a replacement pattern.
  const name = personalizeName(displayName, lang);
  let out = text.replace(/\{\{name\}\}/g, () => name);
  for (const [key, value] of Object.entries(vars)) {
    out = out.replace(new RegExp(`\\{\\{${key}\\}\\}`, "g"), escape ? escapeHtml(value) : value);
  }
  return out;
}

// Body: values are HTML-escaped — {{fact}} text comes from the shared,
// AI-written watch_facts pool and lands inside an HTML email.
export function personalizeBody(
  bodyHtml: string,
  displayName: string | null | undefined,
  vars: Record<string, string> = {},
  lang: string = "en",
): string {
  return fillTokens(bodyHtml, displayName, vars, true, lang);
}

// Subject: a plain-text header, so substitute raw — escaping here would put a
// literal "&amp;" in the inbox for brands like "A. Lange &amp; Söhne".
export function personalizeSubject(
  subject: string,
  displayName: string | null | undefined,
  vars: Record<string, string> = {},
  lang: string = "en",
): string {
  return fillTokens(subject, displayName, vars, false, lang);
}

// True when a campaign's copy asks for the fun-fact treatment. Campaigns
// without these tokens take the original zero-extra-query path.
export function needsFactVars(campaign: { subject?: string; body_html?: string }): boolean {
  return /\{\{(watch|watchPhrase|fact)\}\}/.test(`${campaign.subject ?? ""}${campaign.body_html ?? ""}`);
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}


// ── Fun-fact personalization (the "Start your streak" campaign hero) ──
// A campaign body/subject containing {{watch}}/{{fact}} gets a real fact about a
// watch in the recipient's own collection. The helpers below are the pure parts;
// index.ts does the DB reads and the Gemini call.

type FactWatch = { brand?: string | null; name?: string | null; created_at?: string | null };

// Shared-pool key, byte-identical to the SQL in pick_watch_fact:
//   lower(trim(brand)) || '|' || lower(trim(name))
export function modelKey(brand: string, name: string): string {
  return `${brand.trim().toLowerCase()}|${name.trim().toLowerCase()}`;
}

// Which watch to feature: the most recently added one that has both a brand and
// a name. Newest first because it's the one freshest in the recipient's mind —
// usually the watch they added after the day-1 "Add a watch" email.
export function pickFeaturedWatch<T extends FactWatch>(watches: T[]): T | null {
  const usable = (watches || []).filter((w) => (w.brand ?? "").trim() && (w.name ?? "").trim());
  if (!usable.length) return null;
  return usable
    .slice()
    .sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""))[0];
}

// Human label for the featured watch: "Seiko SKX007". Collapses a name that
// already repeats the brand ("Rolex" + "Rolex Submariner" → "Rolex Submariner").
export function watchLabel(brand: string, name: string): string {
  const b = brand.trim();
  const n = name.trim();
  if (n.toLowerCase().startsWith(b.toLowerCase())) return n;
  return `${b} ${n}`;
}

// The fact is the hero of this email, so only ship one that reads as finished.
// Some pool rows were truncated mid-sentence by an early generation bug; those
// must never be the first thing a recipient sees. Requires terminal punctuation
// and enough substance to be interesting.
export function looksCompleteFact(fact: string | null | undefined): boolean {
  const t = (fact ?? "").trim();
  if (t.length < 40 || t.length > 500) return false;
  // Terminal punctuation may be followed by a closing quote or bracket — a fact
  // ending `…the nickname "Thunderbird."` is complete, not truncated. A bare
  // /[.!?]$/ rejected four perfectly good pooled facts.
  return /[.!?]["'”’)\]]*$/.test(t);
}

// First usable fact in the pool, lowest position first (the generation prompt
// puts the most interesting fact at position 0). Returns null if the pool is
// empty or every row looks truncated.
export function pickPoolFact<T extends { position: number; fact: string }>(rows: T[]): T | null {
  return (rows || [])
    .filter((r) => looksCompleteFact(r.fact))
    .sort((a, b) => a.position - b.position)[0] ?? null;
}

// Watch names are free text, and this one goes in the SUBJECT LINE. Most odd
// names are legitimate and stay ("Omega Seamaster Diver 300M Co-Axial Master
// Chronometer 42mm", "Mr Jones Watches A Perfectly Useless Afternoon"), so this
// is deliberately narrow: only reject entries that would read as broken or
// insulting, e.g. "Omega Fake Omega - Likely ETA 2824-2" or "TestBrand Test".
// Rejected labels fall back to the curated pair rather than dropping the email.
const JUNK_LABEL = /\b(fake|replica|unknown|untitled|tbd|n\/a|no name|placeholder|test|xxx+)\b|\?/i;

export function looksLikeRealWatchLabel(label: string | null | undefined): boolean {
  const t = (label ?? "").trim();
  if (t.length < 3 || t.length > 60) return false;
  if (JUNK_LABEL.test(t)) return false;
  // Needs at least one letter — a bare reference number reads as a mistake.
  return /\p{L}/u.test(t);
}

// Possessive-safe phrase for the subject line and prose: "your Seiko SKX007"
// when we're talking about a watch they actually own. The fallback supplies its
// own phrase ("the Omega Speedmaster") — "your Omega Speedmaster" would claim
// they own one they never added.
export function watchPhrase(label: string): string {
  return `your ${label}`;
}

// The same two phrases in the other app languages, for a translated email.
// `own` = a watch the recipient added ("your …"); otherwise the curated
// fallback model, which they may not own ("the …").
const PHRASES: Record<string, [string, string]> = {
  es: ["tu {w}", "el {w}"],
  it: ["il tuo {w}", "l'{w}"],
  fr: ["votre {w}", "l'{w}"],
  tr: ["{w}", "{w}"],
  de: ["deine {w}", "die {w}"],
  pt: ["o teu {w}", "o {w}"],
};
export function watchPhraseIn(lang: string, label: string, own: boolean): string {
  const p = Object.prototype.hasOwnProperty.call(PHRASES, lang) ? PHRASES[lang] : null;
  if (!p) return own ? watchPhrase(label) : `the ${label}`;
  return p[own ? 0 : 1].split("{w}").join(label);
}

// Used when the recipient has no watch yet, or when the pool is empty and
// generation is unavailable. A real, well-known fact — the email still has to
// deliver on its subject line.
export const FALLBACK_FACT = {
  watch: "Omega Speedmaster",
  watchPhrase: "the Omega Speedmaster",
  fact:
    "It was never designed for space — Omega built it as a motorsport chronograph in 1957, and NASA found it years later by sending a staffer to buy chronographs off the shelf at a Houston jeweller, without saying who they were for.",
};

// The same fact in the other app languages, in the shape a pooled fact carries
// (watch_facts.translations), so a translated email never drops into English
// for a member with no usable watch.
export const FALLBACK_FACT_TRANSLATIONS: Record<string, string> = {
  es: "Nunca se diseñó para el espacio: Omega lo creó en 1957 como cronógrafo para el automovilismo, y la NASA dio con él años después al enviar a un empleado a comprar cronógrafos en una joyería de Houston, sin decir para quién eran.",
  it: "Non è mai stato progettato per lo spazio: Omega lo creò nel 1957 come cronografo per le corse automobilistiche, e la NASA lo scoprì anni dopo mandando un dipendente a comprare cronografi in una gioielleria di Houston, senza dire a chi fossero destinati.",
  fr: "Elle n'a jamais été conçue pour l'espace : Omega l'a créée en 1957 comme chronographe pour le sport automobile, et la NASA l'a découverte des années plus tard en envoyant un employé acheter des chronographes dans une bijouterie de Houston, sans dire à qui ils étaient destinés.",
  tr: "Aslında uzay için tasarlanmamıştı: Omega onu 1957'de motor sporları için bir kronograf olarak üretti; NASA ise yıllar sonra, bir çalışanını kimin için olduğunu söylemeden Houston'daki bir kuyumcudan kronograf almaya gönderince onu keşfetti.",
  de: "Sie wurde nie für den Weltraum entwickelt: Omega baute sie 1957 als Chronographen für den Motorsport, und die NASA stieß erst Jahre später auf sie, als ein Mitarbeiter bei einem Juwelier in Houston Chronographen von der Stange kaufte, ohne zu sagen, für wen sie waren.",
  pt: "Nunca foi concebido para o espaço: a Omega criou-o em 1957 como cronógrafo para o desporto automóvel, e a NASA descobriu-o anos mais tarde ao enviar um funcionário comprar cronógrafos numa joalharia de Houston, sem dizer para quem eram.",
};

export type { FactWatch };
