import { assertEquals, assertStringIncludes } from "jsr:@std/assert";
import { buildMeasurePush, fmtRate } from "./lib.ts";
import { buildHtmlEmail, buildRemeasureD7Email, buildRemeasureD7Push, buildRemeasureStepEmail, buildRemeasureStepPush, hmacSign, unsubUrl } from "./lib.ts";
import { buildAlertPayload, routeFor, versionAtLeast } from "./lib.ts";

Deno.test("fmtRate — sign and one decimal", () => {
  assertEquals(fmtRate(6.24), "+6.2 s/day");
  assertEquals(fmtRate(-2), "-2.0 s/day");
  assertEquals(fmtRate(0), "0.0 s/day");
  // Audit F7: sign comes from the ROUNDED value — no "-0.0 s/day" in push text
  assertEquals(fmtRate(-0.04), "0.0 s/day");
  assertEquals(fmtRate(0.04), "0.0 s/day");
});

Deno.test("buildMeasurePush — first reminder: re-measure to see if it's holding", () => {
  const m = buildMeasurePush({ brand: "Omega", name: "Speedmaster", rate: 6.24, measured_at: "2026-07-20T10:00:00Z", prior_rate: null, prior_at: null });
  assertEquals(m.title, "WRotate");
  assertEquals(m.body, "You measured your Omega Speedmaster at +6.2 s/day on Jul 20. Re-measure to see if it's holding.");
});

Deno.test("buildMeasurePush — with a prior reading: drift vs month (higher rate = faster)", () => {
  const m = buildMeasurePush({ brand: "Omega", name: "Speedmaster", rate: 6.2, measured_at: "2026-07-20T10:00:00Z", prior_rate: 2.2, prior_at: "2026-06-05T10:00:00Z" });
  assertEquals(m.body, "Your Omega Speedmaster is running +6.2 s/day — 4.0 s/day faster than in June. Tap to re-measure.");
});

Deno.test("buildMeasurePush — slower / unchanged wording; numeric strings from PostgREST", () => {
  assertStringIncludes(buildMeasurePush({ brand: "A", name: "B", rate: "-1", measured_at: "2026-07-20T10:00:00Z", prior_rate: "3", prior_at: "2026-06-05T10:00:00Z" }).body, "4.0 s/day slower than in June");
  assertStringIncludes(buildMeasurePush({ brand: "A", name: "B", rate: 3.04, measured_at: "2026-07-20T10:00:00Z", prior_rate: 3, prior_at: "2026-06-05T10:00:00Z" }).body, "same as in June");
});

Deno.test("buildMeasurePush — missing brand/name degrade to 'watch'", () => {
  assertStringIncludes(buildMeasurePush({ brand: "", name: "", rate: 1, measured_at: "2026-07-20T10:00:00Z", prior_rate: null, prior_at: null }).body, "your watch at +1.0 s/day");
});

Deno.test("versionAtLeast / routeFor — routes only for 2.6+ tokens", () => {
  assertEquals(versionAtLeast("2.6", "2.6"), true);
  assertEquals(versionAtLeast("2.10", "2.6"), true);
  assertEquals(versionAtLeast("2.5", "2.6"), false);
  assertEquals(versionAtLeast("", "2.6"), false);
  assertEquals(versionAtLeast(null, "2.6"), false);
  assertEquals(routeFor("ios", "2.5", "track", "w1", "u1"), undefined);
  assertEquals(routeFor("ios", "2.6", "track", "w1", "u1"), { w: { route: "track", id: "w1", uid: "u1" } });
  // Android: every token that can exist belongs to a push-capable build — route always attaches,
  // whatever the (Play-line) version says.
  assertEquals(routeFor("android", "1.2", "track", "w1", "u1"), { w: { route: "track", id: "w1", uid: "u1" } });
  assertEquals(routeFor("android", null, "track", "w1", "u1"), { w: { route: "track", id: "w1", uid: "u1" } });
});

Deno.test("buildAlertPayload — extra merges into the root, aps untouched", () => {
  const p = buildAlertPayload({ title: "T", body: "B" }, { w: { route: "measure", id: "x", uid: "u" } }) as Record<string, unknown>;
  assertEquals((p.aps as Record<string, unknown>).badge, 1);
  assertEquals((p.w as Record<string, unknown>).route, "measure");
  assertEquals("w" in (buildAlertPayload({ title: "T", body: "B" }) as Record<string, unknown>), false);
});

// ── Day-7 "did it hold?" nudge (experiment remeasure_d7) ─────────────────────────
Deno.test("buildRemeasureD7Push — names the watch and quotes last week's rate", () => {
  const m = buildRemeasureD7Push({ brand: "Omega", name: "Speedmaster", rate: "4.24" });
  assertEquals(m.title, "WRotate");
  assertEquals(m.body, "Your Omega Speedmaster ran +4.2 s/day last week. Measure again to see if it holds.");
  assertEquals(buildRemeasureD7Push({ brand: null, name: null, rate: -1 }).body, "Your watch ran -1.0 s/day last week. Measure again to see if it holds.");
});

Deno.test("buildRemeasureD7Email — subject plain, body escapes brand/name", () => {
  const m = buildRemeasureD7Email({ brand: "A&B", name: "<Diver>", rate: 0.02 });
  assertEquals(m.subject, "Did your A&B <Diver> hold its rate?");
  assertStringIncludes(m.body, "<strong>A&amp;B &lt;Diver&gt;</strong> measured <strong>0.0 s/day</strong>");
  assertStringIncludes(m.body, "two readings make a trend");
});

Deno.test("buildHtmlEmail — CTA goes to /open (never the bare root), unsubscribe link present", () => {
  const html = buildHtmlEmail("Subj <x>", "<p>hi</p>", "https://u/unsub");
  assertStringIncludes(html, 'href="https://wrotate.com/open?utm_source=email&utm_medium=campaign&utm_campaign=remeasure-d7"');
  assertStringIncludes(html, 'href="https://u/unsub"');
  assertEquals(html.includes("<title>"), false);   // dropped 2026-12-05: no other email had one
  assertEquals(html.includes('href="https://wrotate.com/"'), false);
});

Deno.test("unsubUrl / hmacSign — reminders category, url-safe base64", async () => {
  assertEquals(unsubUrl("https://x.supabase.co", "u1", "s1", "reminders"), "https://x.supabase.co/functions/v1/email-unsubscribe?uid=u1&cat=reminders&sig=s1");
  const sig = await hmacSign("u1", "reminders", "k");
  assertEquals(/^[A-Za-z0-9_-]+$/.test(sig), true);
  assertEquals(sig, await hmacSign("u1", "reminders", "k"));
});

// ---- languages ----
import { LANGS } from "../_shared/lang.ts";
import { MEASURE_STRINGS } from "./strings.ts";

Deno.test("measure reminders — every language carries watch and rate, leaves no hole, and is translated", () => {
  const first = { brand: "Omega", name: "Speedmaster", rate: "4.2", measured_at: "2026-11-03T10:00:00Z", prior_rate: null, prior_at: null };
  const drift = { ...first, prior_rate: "2.2", prior_at: "2026-09-10T10:00:00Z" };
  const same = { ...first, prior_rate: "4.2", prior_at: "2026-09-10T10:00:00Z" };
  const slower = { ...first, prior_rate: "9.0", prior_at: "2026-09-10T10:00:00Z" };
  for (const lang of LANGS) {
    const texts = [buildMeasurePush(first, lang).body, buildMeasurePush(drift, lang).body, buildMeasurePush(same, lang).body,
      buildMeasurePush(slower, lang).body, buildRemeasureD7Push(first, lang).body,
      buildRemeasureD7Email(first, lang).subject, buildRemeasureD7Email(first, lang).body];
    for (const x of texts) {
      assertEquals(/[{}]/.test(x), false, `${lang}: leftover hole in "${x}"`);
      assertEquals(x.includes("Omega Speedmaster"), true, `${lang}: watch missing in "${x}"`);
    }
    // The unit is the app's own in each language ("s/day", "s/Tag", "s/giorno"…).
    assertEquals(buildMeasurePush(first, lang).body.includes("+4.2 " + MEASURE_STRINGS[lang].unit), true);
    assertEquals(buildMeasurePush(drift, lang).body.includes("2.0 " + MEASURE_STRINGS[lang].unit), true);
    assertEquals(/s\/d(?!\p{L})/u.test(buildMeasurePush(drift, lang).body), false, `${lang}: old "s/d" unit`);
    if (lang !== "en") assertEquals(buildMeasurePush(first, lang).body === buildMeasurePush(first).body, false);
  }
});

Deno.test("measure reminders — dates and the no-name watch read naturally per language", () => {
  const first = { brand: null, name: null, rate: "4.2", measured_at: "2026-11-03T10:00:00Z", prior_rate: null, prior_at: null };
  assertEquals(buildMeasurePush(first, "es").body, "Mediste tu reloj a +4.2 s/día el 3 nov. Vuelve a medirlo para ver si se mantiene.");
  assertEquals(buildRemeasureD7Push(first, "tr").body.startsWith("Saatin geçen hafta"), true);
  assertEquals(buildRemeasureD7Email(first, "tr").subject, "Saatin aynı kaldı mı?");
  const drift = { ...first, brand: "Omega", prior_rate: "2.2", prior_at: "2026-09-10T10:00:00Z" };
  assertEquals(buildMeasurePush(drift, "de").body, "Deine Omega läuft mit +4.2 s/Tag: 2.0 s/Tag schneller als im September. Tippe, um neu zu messen.");
  assertEquals(buildHtmlEmail("s", "b", "https://u", "remeasure-d7", "fr").includes(">Mesurer à nouveau</a>"), true);
  assertEquals(buildHtmlEmail("s", "b", "https://u"), buildHtmlEmail("s", "b", "https://u", "remeasure-d7", "en"));
});

// ── Day-3 / day-14 steps (experiment remeasure_steps) ────────────────────────────
Deno.test("remeasure steps — English text per step, unknown step builds nothing", () => {
  const t = { brand: "Omega", name: "Speedmaster", rate: "4.24" };
  assertEquals(buildRemeasureStepPush({ ...t, step: 3 })!.body, "Your Omega Speedmaster ran +4.2 s/day three days ago. Measure again to see if it holds.");
  assertEquals(buildRemeasureStepPush({ ...t, step: 14 })!.body, "Two weeks since your Omega Speedmaster ran +4.2 s/day. Measure again to start its accuracy history.");
  assertEquals(buildRemeasureStepEmail({ ...t, step: 3 })!.subject, "Three days on: is your Omega Speedmaster still on pace?");
  assertEquals(buildRemeasureStepEmail({ ...t, step: 14 })!.subject, "Two weeks on: how is your Omega Speedmaster running?");
  assertEquals(buildRemeasureStepPush({ ...t, step: 7 }), null);
  assertEquals(buildRemeasureStepEmail({ ...t, step: 5 }), null);
  const esc = buildRemeasureStepEmail({ brand: "A&B", name: "<Diver>", rate: 0.02, step: 14 })!;
  assertStringIncludes(esc.body, "A&amp;B &lt;Diver&gt;");
  assertEquals(esc.subject.includes("A&B <Diver>"), true);
});

Deno.test("remeasure steps — every language names the watch and rate with no hole", () => {
  const t = { brand: "Omega", name: "Speedmaster", rate: "4.2" };
  for (const lang of LANGS) {
    for (const step of [3, 14]) {
      const texts = [buildRemeasureStepPush({ ...t, step }, lang)!.body, buildRemeasureStepEmail({ ...t, step }, lang)!.subject, buildRemeasureStepEmail({ ...t, step }, lang)!.body];
      for (const x of texts) {
        assertEquals(/[{}]/.test(x), false, `${lang}: leftover hole in "${x}"`);
        assertEquals(x.includes("Omega Speedmaster"), true, `${lang}: watch missing in "${x}"`);
      }
      assertEquals(texts[0].includes("+4.2 " + MEASURE_STRINGS[lang].unit), true);
      assertEquals(texts[2].includes("+4.2 " + MEASURE_STRINGS[lang].unit), true);
      if (lang !== "en") assertEquals(texts[0] === buildRemeasureStepPush({ ...t, step })!.body, false);
    }
  }
  assertEquals(buildRemeasureStepPush({ brand: null, name: null, rate: 1, step: 3 }, "tr")!.body.startsWith("Saatin üç gün önce"), true);
});

Deno.test("buildHtmlEmail — the language is declared on <html>, English included", () => {
  assertEquals(buildHtmlEmail("s", "b", "https://u").startsWith('<!DOCTYPE html>\n<html lang="en">\n<head>'), true);
  assertEquals(buildHtmlEmail("s", "b", "https://u", "remeasure-d7", "tr").startsWith('<!DOCTYPE html>\n<html lang="tr">\n<head>'), true);
});
