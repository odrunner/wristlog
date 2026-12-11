// Which Gemini model answers each feature that searches Google.
//
// Cost rule (2026-12-11): on Gemini 3 and newer EVERY Google search the model runs
// is billed ($14 per 1,000 after 5,000 free a month, shared by all features), and
// one request can run ten or more. The searches cost far more than the text. Google
// retired gemini-2.5-pro and gemini-2.5-flash on 2026-12-01 and answers them with
// the Gemini 3 models below, which took the bill from about $1 to about $10 a day.
// So: name the model that really answers, and have the prompt say how many searches
// it may use. Check a prompt change with the Interactions API, whose
// usage.grounding_tool_count is the billed number; generateContent does not report it.
export const GEMINI_PRO_LEVEL = "gemini-3.8-flash";
export const GEMINI_LITE = "gemini-3.5-flash-lite";

export const IDENTIFY_MODEL = GEMINI_PRO_LEVEL; // the lite model got 7 of 16 references right, this one 15
export const FACTS_MODEL = GEMINI_PRO_LEVEL;
export const CATALOG_MODEL = GEMINI_PRO_LEVEL; // model and brand pages, run by hand
export const ENHANCE_MODEL = GEMINI_LITE;
export const PRICE_MODEL = GEMINI_LITE;

export function geminiUrl(model: string): string {
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
}
