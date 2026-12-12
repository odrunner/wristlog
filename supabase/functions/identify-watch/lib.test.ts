import { assertEquals, assertStringIncludes } from "jsr:@std/assert";
import {
  BRAND_CUES,
  buildBrandPrompt,
  buildClaudeFallbackPrompt,
  buildCollectionPrompt,
  buildEnhancePrompt,
  buildFactsPrompt,
  isFactDisclaimer,
  buildModelPrompt,
  COLD_PROMPT,
  detectMediaType,
  DETECT_PROMPT,
  extractJson,
  stripCitations,
  factModelKey,
  factMissFresh,
  factsFromAnswer,
  hasCollection,
  ownsFactModel,
  spareFactRows,
  normalizeDetectCount,
  normalizeMode,
  stripDataUriPrefix,
} from "./lib.ts";

// ── extractJson ──
Deno.test("extractJson — parses embedded object", () => {
  assertEquals(extractJson('here {"watches": []} done'), { watches: [] });
});

Deno.test("extractJson — null when no object", () => {
  assertEquals(extractJson("nothing"), null);
});

Deno.test("extractJson — greedy match spans nested braces and multiline", () => {
  assertEquals(extractJson('x\n{"a":{"b":1}}\ny'), { a: { b: 1 } });
});

// ── normalizeMode ──
Deno.test("normalizeMode — recognized modes pass through", () => {
  assertEquals(normalizeMode("detect"), "detect");
  assertEquals(normalizeMode("enhance"), "enhance");
  assertEquals(normalizeMode("identify"), "identify");
});

Deno.test("normalizeMode — unknown/missing defaults to identify", () => {
  assertEquals(normalizeMode(undefined), "identify");
  assertEquals(normalizeMode(null), "identify");
  assertEquals(normalizeMode("garbage"), "identify");
  assertEquals(normalizeMode(""), "identify");
});

// ── hasCollection ──
Deno.test("hasCollection — true for non-empty array", () => {
  assertEquals(hasCollection([{ brand: "Rolex" }]), true);
});

Deno.test("hasCollection — false for empty/non-array", () => {
  assertEquals(hasCollection([]), false);
  assertEquals(hasCollection(null), false);
  assertEquals(hasCollection(undefined), false);
  assertEquals(hasCollection("nope"), false);
});

// ── stripDataUriPrefix ──
Deno.test("stripDataUriPrefix — removes png/jpeg data uri prefix", () => {
  assertEquals(stripDataUriPrefix("data:image/png;base64,ABC123"), "ABC123");
  assertEquals(stripDataUriPrefix("data:image/jpeg;base64,XYZ"), "XYZ");
});

Deno.test("stripDataUriPrefix — leaves raw base64 untouched", () => {
  assertEquals(stripDataUriPrefix("ABC123"), "ABC123");
});

// ── detectMediaType ──
Deno.test("detectMediaType — png vs jpeg", () => {
  assertEquals(detectMediaType("data:image/png;base64,AAA"), "image/png");
  assertEquals(detectMediaType("data:image/jpeg;base64,AAA"), "image/jpeg");
  assertEquals(detectMediaType("data:image/webp;base64,AAA"), "image/jpeg"); // anything non-png → jpeg
  assertEquals(detectMediaType("rawbase64"), "image/jpeg");
});

// ── normalizeDetectCount ──
Deno.test("normalizeDetectCount — uses explicit count when present", () => {
  assertEquals(normalizeDetectCount({ count: 3, watches: [{}, {}] }), 3);
});

Deno.test("normalizeDetectCount — falls back to watches length", () => {
  assertEquals(normalizeDetectCount({ watches: [{}, {}] }), 2);
});

Deno.test("normalizeDetectCount — zero when neither present", () => {
  assertEquals(normalizeDetectCount({}), 0);
});

Deno.test("normalizeDetectCount — count of 0 is respected (nullish, not falsy)", () => {
  assertEquals(normalizeDetectCount({ count: 0, watches: [{}, {}] }), 0);
});

// ── buildEnhancePrompt ──
Deno.test("buildEnhancePrompt — includes brand and model, omits reference line when absent", () => {
  const p = buildEnhancePrompt({ brand: "Omega", model: "Speedmaster" });
  assertStringIncludes(p, "Brand: Omega");
  assertStringIncludes(p, "Model: Speedmaster");
  assertEquals(p.includes("Reference:"), false);
});

Deno.test("buildEnhancePrompt — includes reference line when present", () => {
  const p = buildEnhancePrompt({ brand: "Rolex", model: "Submariner", reference: "126610LN" });
  assertStringIncludes(p, "Reference: 126610LN");
});

Deno.test("buildEnhancePrompt — English, a missing language and an unknown one leave the prompt untouched", () => {
  const base = buildEnhancePrompt({ brand: "Omega", model: "Speedmaster" });
  assertEquals(buildEnhancePrompt({ brand: "Omega", model: "Speedmaster" }, "en"), base);
  assertEquals(buildEnhancePrompt({ brand: "Omega", model: "Speedmaster" }, "xx"), base);
  assertEquals(buildEnhancePrompt({ brand: "Omega", model: "Speedmaster" }, null), base);
});

Deno.test("buildEnhancePrompt — a supported language asks for the two prose fields in it, nothing else", () => {
  const base = buildEnhancePrompt({ brand: "Omega", model: "Speedmaster" });
  const p = buildEnhancePrompt({ brand: "Omega", model: "Speedmaster" }, "de");
  assertEquals(p.startsWith(base), true);
  assertStringIncludes(p, 'Write "description" and "background" in German.');
  assertStringIncludes(p, "Keep every other field");
});

// Every search is billed (2026-12-11): the prompt sets the limit, and asks for an
// empty field instead of one more search.
Deno.test("buildEnhancePrompt — limits its searches and prefers an empty field to a guess", () => {
  const p = buildEnhancePrompt({ brand: "Omega", model: "Speedmaster" });
  assertStringIncludes(p, "at most three searches in total");
  assertStringIncludes(p, "Do NOT guess");
  assertEquals(/search harder|Search thoroughly/.test(p), false);
});

// ── buildCollectionPrompt ──
Deno.test("buildCollectionPrompt — lists owned watches with refs", () => {
  const p = buildCollectionPrompt([
    { brand: "Rolex", name: "Submariner", ref: "126610LN" },
    { brand: "Omega", name: "Speedmaster" },
  ]);
  assertStringIncludes(p, "Rolex Submariner (ref: 126610LN), Omega Speedmaster");
});

Deno.test("buildCollectionPrompt — empty collection still produces valid prompt", () => {
  const p = buildCollectionPrompt([]);
  assertStringIncludes(p, "The user owns: ");
  assertStringIncludes(p, '{"watches": []}');
});

// ── normalizeMode: facts ──
Deno.test("normalizeMode — recognizes facts mode", () => {
  assertEquals(normalizeMode("facts"), "facts");
});

// ── buildFactsPrompt ──
Deno.test("buildFactsPrompt — includes brand/model, asks for five facts, limits its searches", () => {
  const p = buildFactsPrompt({ brand: "Omega", model: "Speedmaster" }, []);
  assertStringIncludes(p, "Omega");
  assertStringIncludes(p, "Speedmaster");
  assertStringIncludes(p, '"facts"');
  assertStringIncludes(p, "five");
  assertStringIncludes(p, "at most three searches in total");
});

Deno.test("factsFromAnswer — keeps real facts, drops disclaimers, blanks and repeats", () => {
  assertEquals(factsFromAnswer({ facts: [" A. ", "B.", "A.", "", 3, "No verifiable information could be found for it."] }), ["A.", "B."]);
  assertEquals(factsFromAnswer({ fact: "A." }), ["A."]);
});

Deno.test("factsFromAnswer — [] means nothing known, null means ask again", () => {
  assertEquals(factsFromAnswer({ facts: [] }), []);
  assertEquals(factsFromAnswer({ fact: null }), []);
  assertEquals(factsFromAnswer({ other: 1 }), null);
  assertEquals(factsFromAnswer(null), null);
});

Deno.test("spareFactRows — places facts after the pool and stops at ten", () => {
  assertEquals(spareFactRows("k", ["a", "b"], [0, 1, 4], 3), [
    { model_key: "k", position: 5, fact: "a" }, { model_key: "k", position: 6, fact: "b" },
  ]);
  assertEquals(spareFactRows("k", ["a", "b", "c", "d"], [0, 1, 2, 3, 4, 5, 6, 7], 8).map((r) => r.position), [8, 9]);
  assertEquals(spareFactRows("k", ["a"], [], 0).map((r) => r.position), [0]);
});

Deno.test("spareFactRows — keeps nothing when another request added facts meanwhile", () => {
  assertEquals(spareFactRows("k", ["a"], [0, 1], 1), []);
});

Deno.test("buildFactsPrompt — lists existing facts to avoid repeating", () => {
  const p = buildFactsPrompt({ brand: "Rolex", model: "Submariner" }, [
    "It debuted in 1953.",
  ]);
  assertStringIncludes(p, "It debuted in 1953.");
  assertStringIncludes(p, "already been used");
});

// ── static prompts ──
Deno.test("DETECT_PROMPT — mentions bounding box JSON shape", () => {
  assertStringIncludes(DETECT_PROMPT, '{"count": N, "watches": [{"boundingBox": [x, y, w, h]}]}');
});

// Every search is billed (2026-12-11): two at most, and only for the reference.
Deno.test("COLD_PROMPT — searches for the reference, twice at most", () => {
  assertStringIncludes(COLD_PROMPT, "Never run more than two searches");
  assertStringIncludes(COLD_PROMPT, "Do NOT guess");
  assertEquals(/caseDiameter|productUrl|retailPrice/.test(COLD_PROMPT), false);
});

// Cold identify runs on an image the client has ALREADY cropped to one watch,
// so "where is the watch" has no meaningful answer — and boundingBox was the
// only field in the schema with no "or empty string" escape. Gemini responded
// by emitting `"boundingBox":` with no value, which is invalid JSON and cost a
// Claude Opus re-run (recurring 2026-07-29..08-25). Nothing reads the cold
// response's box; the crop boxes come from the separate detect call.
Deno.test("COLD_PROMPT — does not ask for a bounding box", () => {
  assertEquals(COLD_PROMPT.includes("boundingBox"), false);
});

// Gemini 2.5 Pro answered a no-watch photo in prose ("I did not find any
// watches in the image", twice on 2026-10-15) instead of the instructed
// {"watches": []}, costing a Claude Opus re-run that returned the same empty
// answer. watch-value's prompt says "ONLY a JSON object" and has never seen a
// prose reply; COLD_PROMPT only said "Return a JSON object".
Deno.test("COLD_PROMPT — demands a JSON-only response", () => {
  assertStringIncludes(COLD_PROMPT, "ONLY a JSON object, no other text");
});

Deno.test("buildClaudeFallbackPrompt — embeds the BRAND_CUES block", () => {
  const p = buildClaudeFallbackPrompt();
  assertStringIncludes(p, BRAND_CUES);
  assertStringIncludes(p, "GRØNE");
});

// ── Fun-fact ownership gate (2026-07-25 audit S3) ────────────────────────────
Deno.test("factModelKey — matches the SQL pool key exactly", () => {
  // sql/2026-07-20-watch-fun-facts.sql: lower(trim(brand)) || '|' || lower(trim(name))
  assertEquals(factModelKey("Rolex", "Submariner"), "rolex|submariner");
  assertEquals(factModelKey("  Rolex ", " Submariner  "), "rolex|submariner");
  assertEquals(factModelKey("ROLEX", "SUBMARINER"), "rolex|submariner");
  assertEquals(factModelKey("", ""), "|");
});

Deno.test("ownsFactModel — only generates for a watch the caller owns", () => {
  const owned = [
    { brand: "Rolex", name: "Submariner" },
    { brand: "Seiko", name: "SKX007" },
  ];
  assertEquals(ownsFactModel(owned, "Rolex", "Submariner"), true);
  assertEquals(ownsFactModel(owned, "Seiko", "SKX007"), true);
  // Case and whitespace insensitive, same as the pool key.
  assertEquals(ownsFactModel(owned, " rolex ", "SUBMARINER"), true);
  // Not owned — this is the abuse case the gate exists for.
  assertEquals(ownsFactModel(owned, "Patek Philippe", "Nautilus"), false);
  assertEquals(ownsFactModel(owned, "Rolex", "Daytona"), false);
  // Empty collection can never match.
  assertEquals(ownsFactModel([], "Rolex", "Submariner"), false);
});

Deno.test("ownsFactModel — tolerates null/missing fields without matching", () => {
  assertEquals(ownsFactModel([{ brand: null, name: null }], "Rolex", "Submariner"), false);
  assertEquals(ownsFactModel([{}], "Rolex", "Submariner"), false);
  // A watch with empty brand/name must not match an empty request either way round.
  assertEquals(ownsFactModel([{ brand: "", name: "" }], "Rolex", "Submariner"), false);
});


// ── buildModelPrompt (watch-database model page) ──
Deno.test("buildModelPrompt — names the family and lists aliases, refs and grounding", () => {
  const p = buildModelPrompt({
    brand: "Rolex", name: "Submariner",
    aliases: ["rolex submariner no date"], refs: ["5513", "124060"],
    grounding: { calibers: ["1520", "3230"], years: ["1962-1989"], diameters: ["40mm"], water_resistance: ["300m"] },
  });
  assertStringIncludes(p, "Brand: Rolex");
  assertStringIncludes(p, "Model family: Submariner");
  assertStringIncludes(p, "Also written as: rolex submariner no date");
  assertStringIncludes(p, "References owned by our members: 5513, 124060");
  assertStringIncludes(p, "Calibers members recorded: 1520, 3230");
  assertStringIncludes(p, "Water resistance members recorded: 300m");
  assertStringIncludes(p, '"refs_by_era"');
  assertStringIncludes(p, '"calibers_by_era"');
});

Deno.test("buildModelPrompt — omits alias/ref/grounding blocks when empty", () => {
  const p = buildModelPrompt({ brand: "Seiko", name: "5", aliases: [], refs: [], grounding: {} });
  assertEquals(p.includes("Also written as"), false);
  assertEquals(p.includes("References owned by our members"), false);
  assertEquals(p.includes("What our members' examples say"), false);
  assertStringIncludes(p, "Model family: 5");
});

Deno.test("normalizeMode — accepts model", () => {
  assertEquals(normalizeMode("model"), "model");
});

Deno.test("buildModelPrompt — includes the Wikipedia lead as grounding when present", () => {
  const p = buildModelPrompt({ brand: "Rolex", name: "Submariner", wiki_extract: "The Rolex Submariner is a line of sports watches." });
  assertStringIncludes(p, "Wikipedia lead paragraph");
  assertStringIncludes(p, "line of sports watches");
  assertEquals(buildModelPrompt({ brand: "Rolex", name: "Submariner" }).includes("Wikipedia lead"), false);
});

Deno.test("stripCitations removes grounding markers from every string, keeps the rest", () => {
  const out = stripCitations({
    description: "Successor to the King Seiko. [3, 8] Twin Quartz came in 1979.[2]",
    history: "No markers here [not a citation].",
    refs_by_era: [{ reference: "BN0118-55E", note: "Ray Mears [6, 17]" }],
    specs: { size: "40mm", n: 3 },
    empty: null,
  });
  assertEquals(out.description, "Successor to the King Seiko. Twin Quartz came in 1979.");
  assertEquals(out.history, "No markers here [not a citation].");
  assertEquals(out.refs_by_era[0].note, "Ray Mears");
  assertEquals(out.refs_by_era[0].reference, "BN0118-55E");
  assertEquals(out.specs, { size: "40mm", n: 3 });
  assertEquals(out.empty, null);
});

Deno.test("buildModelPrompt names sibling lines to exclude, and says nothing when there are none", () => {
  const withSibs = buildModelPrompt({ brand: "Rolex", name: "Submariner", siblings: ["Submariner Date"] });
  assertStringIncludes(withSibs, "Separate lines with their own pages (NOT part of this family): Submariner Date");
  assertStringIncludes(withSibs, "leave out their references, calibres and history entirely");
  const none = buildModelPrompt({ brand: "Rolex", name: "Submariner" });
  assertEquals(none.includes("Separate lines with their own pages"), false);
});

// ── buildBrandPrompt (brand page) ──
Deno.test("normalizeMode — accepts brand", () => {
  assertEquals(normalizeMode("brand"), "brand");
});

Deno.test("buildBrandPrompt — names the brand, lists member lines, asks for the four fields", () => {
  const p = buildBrandPrompt({ brand: "Tudor", models: ["Black Bay", "Pelagos"] });
  assertStringIncludes(p, "Brand: Tudor");
  assertStringIncludes(p, "Model lines our members own: Black Bay; Pelagos\n");
  for (const k of ['"description"', '"history"', '"founded"', '"country"']) assertStringIncludes(p, k);
});

Deno.test("buildBrandPrompt — omits the model-lines line when there are none", () => {
  const p = buildBrandPrompt({ brand: "Baltic", models: [] });
  assertEquals(p.includes("Model lines our members own"), false);
  assertStringIncludes(p, "Brand: Baltic");
});

// ── isFactDisclaimer (weekly report 2026-12-06, item 14) ──
Deno.test("isFactDisclaimer — the stored disclaimers are caught", () => {
  for (const f of [
    "No verifiable information can be found for an Accurist watch model named 'h s x', suggesting it may be an uncatalogued reference.",
    "No official records, catalogs, or historical documentation have been found to verify the existence of an 'Accurist SM Tudor Pink' model.",
    "The Accurist Tandorio Mark XX is a theoretical model, as no such watch was ever produced.",
    "The 'Nate' model designation is not a known timepiece from the Citizen Watch Company.",
    "No verifiable records exist for a Citizen watch model named 'Nordso'.",
    "The Krull Perpetual Calendar Chronograph does not appear to exist as a verifiable watch model.",
    "The provided model name 'G' is not a recognized Mido watch model. Please provide a specific model name.",
    "The provided model 'D' is not a recognized Patek Philippe model designation.",
    "There is no verifiable record of Rolex ever producing a watch model named 'Electera.'",
    "The name 'Sawyer' is not a recognized model name or a widely documented nickname for any specific Seiko watch.",
    "No verifiable information could be found for the Todd Breakey Watch Designs BTB-1 model.",
  ]) assertEquals(isFactDisclaimer(f), true, f);
});
Deno.test("isFactDisclaimer — real facts pass, including ones with similar words", () => {
  for (const f of [
    "This watch was released to commemorate 'The Sea Hunters' by Clive Cussler, whose famous fictional hero Dirk Pitt wore the brand.",
    "In 2017, Glycine was sued by Giorgio Armani, which claimed the winged crown logo was confusingly similar to its own eagle emblem.",
    "While many multi-dialed Bambino models are mistaken for moonphase complications, the Version 8 uses a true 24-hour hand.",
    "The name Black Bay does not refer to a real location but was invented by the brand.",
    "The Submariner was the first wristwatch waterproof to 100 metres.",
    "",
  ]) assertEquals(isFactDisclaimer(f), false, f);
});
Deno.test("buildFactsPrompt — asks for an empty list when the model is unknown", () => {
  assertEquals(buildFactsPrompt({ brand: "Mido", model: "G", reference: "" } as any, []).includes('return {"facts": []}'), true);
});

Deno.test("factMissFresh — a miss stands for 30 days, then the model is asked about again", () => {
  const now = Date.parse("2026-12-12T00:00:00Z");
  assertEquals(factMissFresh("2026-12-01T00:00:00Z", now), true);
  assertEquals(factMissFresh("2026-11-12T00:00:01Z", now), true);
  assertEquals(factMissFresh("2026-11-12T00:00:00Z", now), false);
  assertEquals(factMissFresh(null, now), false);
  assertEquals(factMissFresh("not a date", now), false);
});
