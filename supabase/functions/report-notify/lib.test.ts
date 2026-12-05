import { assertEquals } from "jsr:@std/assert";
import { buildHtmlBody, buildSubject, esc, profileName } from "./lib.ts";

// ---- esc ----
Deno.test("esc — escapes &, <, >, and double-quote", () => {
  assertEquals(esc(`a & b < c > d "e"`), "a &amp; b &lt; c &gt; d &quot;e&quot;");
});

Deno.test("esc — ampersand escaped before entities (no double-escape order bug)", () => {
  assertEquals(esc("<script>"), "&lt;script&gt;");
});

Deno.test("esc — plain text unchanged", () => {
  assertEquals(esc("hello world"), "hello world");
});

// ---- profileName ----
Deno.test("profileName — prefers display_name", () => {
  assertEquals(profileName({ display_name: "Sam Smith", username: "sam" }), "Sam Smith");
});

Deno.test("profileName — falls back to username", () => {
  assertEquals(profileName({ username: "sam", display_name: null }), "sam");
});

Deno.test("profileName — Unknown when both missing or profile null", () => {
  assertEquals(profileName({}), "Unknown");
  assertEquals(profileName(null), "Unknown");
  assertEquals(profileName(undefined), "Unknown");
});

// ---- buildSubject ----
Deno.test("buildSubject — formats reason, content type, reported name", () => {
  assertEquals(
    buildSubject({ reason: "spam", content_type: "post" }, "Sam"),
    "[WRotate Report] spam — post by Sam",
  );
});

// ---- buildHtmlBody ----
Deno.test("buildHtmlBody — includes pre-escaped names and escaped record fields", () => {
  const out = buildHtmlBody(
    { content_type: "post", reason: "spam", details: "bad <b>", created_at: "2026-06-01" },
    "Reporter &amp; Co",
    "Reported",
  );
  assertEquals(out.includes("Reporter &amp; Co"), true);
  assertEquals(out.includes("Reported"), true);
  assertEquals(out.includes("bad &lt;b&gt;"), true); // details escaped
  assertEquals(out.includes("2026-06-01"), true);
  assertEquals(out.includes("Action required within 24 hours."), true);
});

Deno.test("buildHtmlBody — missing details renders 'None', missing fields render empty", () => {
  const out = buildHtmlBody({}, "R", "U");
  assertEquals(out.includes(`<td style="padding:8px 0;">None</td>`), true); // details fallback
  assertEquals(out.includes(`<td style="padding:8px 0;font-weight:600;color:#888;width:110px;vertical-align:top;">Reason</td><td style="padding:8px 0;"></td>`), true);
});

Deno.test("buildHtmlBody — the admin card: header, table in admin greys, the two lines, a button to /open", () => {
  const out = buildHtmlBody({ reason: "spam" }, "R", "U");
  assertEquals(out.startsWith(`<!DOCTYPE html>\n<html lang="en">`), true);
  assertEquals(out.includes(`letter-spacing:.03em;">New Content Report</div>`), true);
  assertEquals(out.includes(`<table style="width:100%;border-collapse:collapse;font-size:14px;color:#333;">`), true);
  assertEquals(out.includes(`<div style="margin-top:16px;font-size:14px;color:#333;"><strong>Action required within 24 hours.</strong></div>`), true);
  assertEquals(out.includes(`<div style="margin-top:8px;font-size:14px;color:#333;">Log in to WRotate Admin to review.</div>`), true);
  assertEquals(out.includes(`<a href="https://wrotate.com/open" style="display:inline-block;background:#87661a;`), true);
  assertEquals(out.includes("<h2>"), false);
});
