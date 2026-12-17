import { assertEquals } from "jsr:@std/assert";
import { announceInputError, isAnnouncementSegment, keepAnnouncementTranslations, parseSendAt, scheduledDraft } from "./lib.ts";
import { FALLBACK_FACT, FALLBACK_FACT_TRANSLATIONS } from "../_shared/email-personalize.ts";
import {
  batchSegment,
  capRecipients,
  COHORTS,
  dormantCutoffMs,
  effectiveLimit,
  EMPTY_STREAK,
  excludeAlreadyEmailed,
  excludeIds,
  groupOutcomeRows,
  filterNeverMeasured,
  isCredentialFailure,
  keepIds,
  filterOptedIn,
  isDormant,
  isKnownSegment,
  nextBatchSlice,
  parseBatchSuffix,
  resolveBatchOutcome,
  sanitizeHtml,
  SEGMENT_DATE_GTE,
  segmentDateGte,
  segmentUserId,
  segmentLanguage,
  filterByLanguageTimezone,
  LANG_TIMEZONES,
  langsToTranslate,
  countByLang,
  factInLang,
  indexFactPool,
  corsOrigin,
  shouldTripBreaker,
  shuffled,
  splitFirstBatch,
  streakTripped,
  TRANSPORT_FAILURE_STREAK_LIMIT,
  unsubFooter,
  updateFailureStreak,
  withUnsubFooter,
  unsubUrl,
  validateBroadcastInput,
} from "./lib.ts";

const DAY = 24 * 60 * 60 * 1000;

// ---- isKnownSegment ----
Deno.test("isKnownSegment — accepts every recognized form", () => {
  for (const s of ["all", "", undefined, null, "never_measured", "batch_1", "batch_2", "batch_3", "may_onward", "may_onward_1of2", "may_onward_2of2", "uid:" + "a".repeat(8) + "-aaaa-aaaa-aaaa-" + "a".repeat(12)]) {
    assertEquals(isKnownSegment(s as string), true, `expected known: ${s}`);
  }
});

Deno.test("isKnownSegment — rejects typos / unknown segments", () => {
  for (const s of ["all_users", "never_measure", "everyone", "may", "june_onward", "batch_4", "uid:not-a-uuid", "may_onward_3of2"]) {
    assertEquals(isKnownSegment(s), false, `expected unknown: ${s}`);
  }
});

Deno.test("validateBroadcastInput — rejects an unknown segment", () => {
  assertEquals(
    validateBroadcastInput({ subject: "s", html: "h", segment: "everyone" }),
    "Unknown segment: everyone",
  );
  assertEquals(validateBroadcastInput({ subject: "s", html: "h", segment: "all" }), null);
  assertEquals(validateBroadcastInput({ subject: "s", html: "h" }), null);
});

// ---- sanitizeHtml ----
Deno.test("sanitizeHtml — strips <script> blocks", () => {
  assertEquals(sanitizeHtml('<p>hi</p><script>alert(1)</script>'), "<p>hi</p>");
});

Deno.test("sanitizeHtml — strips iframe/object/embed/form", () => {
  assertEquals(sanitizeHtml('<iframe src=x></iframe>a'), "a");
  assertEquals(sanitizeHtml('<object data=x></object>b'), "b");
  assertEquals(sanitizeHtml('<embed src=x>c'), "c");
  assertEquals(sanitizeHtml('<form action=x>d</form>'), "");
});

Deno.test("sanitizeHtml — removes inline event handlers (quoted + unquoted)", () => {
  assertEquals(sanitizeHtml('<a onclick="evil()">x</a>'), "<a>x</a>");
  assertEquals(sanitizeHtml('<a onmouseover=evil>x</a>'), "<a>x</a>");
});

Deno.test("sanitizeHtml — neutralizes javascript:/vbscript: URIs", () => {
  assertEquals(sanitizeHtml('<a href="javascript:evil">x</a>'), '<a href="blocked:evil">x</a>');
  assertEquals(sanitizeHtml('<a href="vbscript:evil">x</a>'), '<a href="blocked:evil">x</a>');
});

Deno.test("sanitizeHtml — leaves safe markup untouched", () => {
  const safe = '<h1>Hello</h1><p style="color:red">World</p><a href="https://wrotate.com">link</a>';
  assertEquals(sanitizeHtml(safe), safe);
});

// ---- validateBroadcastInput ----
Deno.test("validateBroadcastInput — valid minimal input passes", () => {
  assertEquals(validateBroadcastInput({ subject: "s", html: "<p>h</p>" }), null);
});

Deno.test("validateBroadcastInput — missing subject or html", () => {
  assertEquals(validateBroadcastInput({ html: "<p>h</p>" }), "subject and html are required");
  assertEquals(validateBroadcastInput({ subject: "s" }), "subject and html are required");
});

Deno.test("validateBroadcastInput — unknown cohort", () => {
  assertEquals(
    validateBroadcastInput({ subject: "s", html: "h", cohort: "nope", campaign_id: "c1" }),
    "Unknown cohort: nope",
  );
});

Deno.test("validateBroadcastInput — cohort requires campaign_id", () => {
  assertEquals(
    validateBroadcastInput({ subject: "s", html: "h", cohort: "april" }),
    "campaign_id is required when cohort is set",
  );
});

Deno.test("validateBroadcastInput — valid cohort + campaign_id passes", () => {
  assertEquals(
    validateBroadcastInput({ subject: "s", html: "h", cohort: "may", campaign_id: "c1" }),
    null,
  );
});

Deno.test("validateBroadcastInput — html over 500KB rejected", () => {
  const big = "x".repeat(512001);
  assertEquals(validateBroadcastInput({ subject: "s", html: big }), "Email body too large (max 500KB)");
});

Deno.test("validateBroadcastInput — html exactly 512000 passes", () => {
  const exact = "x".repeat(512000);
  assertEquals(validateBroadcastInput({ subject: "s", html: exact }), null);
});

// ---- COHORTS ----
Deno.test("COHORTS — has expected windows", () => {
  assertEquals(COHORTS.pre_april, { lt: "2026-04-01T00:00:00Z" });
  assertEquals(COHORTS.april, { gte: "2026-04-01T00:00:00Z", lt: "2026-05-01T00:00:00Z" });
  assertEquals(COHORTS.may, { gte: "2026-05-01T00:00:00Z", lt: "2026-06-01T00:00:00Z" });
});

// ---- filterOptedIn ----
Deno.test("filterOptedIn — default (no prefs) is opted in", () => {
  const out = filterOptedIn([{ id: "a" }, { id: "b", email_prefs: {} }]);
  assertEquals(out.map((p) => p.id), ["a", "b"]);
});

Deno.test("filterOptedIn — explicit updates:false is excluded", () => {
  const out = filterOptedIn([
    { id: "a", email_prefs: { updates: true } },
    { id: "b", email_prefs: { updates: false } },
  ]);
  assertEquals(out.map((p) => p.id), ["a"]);
});

Deno.test("filterOptedIn — null email_prefs treated as opted in", () => {
  const out = filterOptedIn([{ id: "a", email_prefs: null }]);
  assertEquals(out.map((p) => p.id), ["a"]);
});

// ---- excludeIds ----
Deno.test("excludeIds — removes matching ids from an array source", () => {
  const out = excludeIds([{ id: "a" }, { id: "b" }, { id: "c" }], ["b"]);
  assertEquals(out.map((p) => p.id), ["a", "c"]);
});

Deno.test("excludeIds — accepts a Set source", () => {
  const out = excludeIds([{ id: "a" }, { id: "b" }], new Set(["a"]));
  assertEquals(out.map((p) => p.id), ["b"]);
});

Deno.test("excludeIds — empty excluded set keeps all", () => {
  const out = excludeIds([{ id: "a" }], []);
  assertEquals(out.map((p) => p.id), ["a"]);
});

// ---- filterNeverMeasured ----
Deno.test("filterNeverMeasured — drops users who measured", () => {
  const out = filterNeverMeasured([{ id: "a" }, { id: "b" }], ["b"]);
  assertEquals(out.map((p) => p.id), ["a"]);
});

Deno.test("filterNeverMeasured — ignores null/undefined ids in measured set", () => {
  const out = filterNeverMeasured([{ id: "a" }, { id: "b" }], [null, undefined, "a"]);
  assertEquals(out.map((p) => p.id), ["b"]);
});

// ---- isDormant / dormantCutoffMs ----
Deno.test("dormantCutoffMs — 21 days before now", () => {
  const now = Date.parse("2026-06-01T00:00:00Z");
  assertEquals(dormantCutoffMs(now), now - 21 * DAY);
});

Deno.test("isDormant — never signed in (null) is dormant", () => {
  const cutoff = Date.parse("2026-05-11T00:00:00Z");
  assertEquals(isDormant(null, cutoff), true);
  assertEquals(isDormant(undefined, cutoff), true);
});

Deno.test("isDormant — signed in before cutoff is dormant", () => {
  const cutoff = Date.parse("2026-05-11T00:00:00Z");
  assertEquals(isDormant("2026-05-01T00:00:00Z", cutoff), true);
});

Deno.test("isDormant — signed in at/after cutoff is active (not dormant)", () => {
  const cutoff = Date.parse("2026-05-11T00:00:00Z");
  assertEquals(isDormant("2026-05-11T00:00:00Z", cutoff), false); // equal → active (strict <)
  assertEquals(isDormant("2026-05-20T00:00:00Z", cutoff), false);
});

// ---- effectiveLimit ----
Deno.test("effectiveLimit — positive number floored", () => {
  assertEquals(effectiveLimit(20), 20);
  assertEquals(effectiveLimit(20.9), 20);
});

Deno.test("effectiveLimit — zero/negative/non-number → null", () => {
  assertEquals(effectiveLimit(0), null);
  assertEquals(effectiveLimit(-5), null);
  assertEquals(effectiveLimit(undefined), null);
  assertEquals(effectiveLimit("10"), null);
});

// ---- capRecipients ----
Deno.test("capRecipients — caps when limit smaller than list", () => {
  assertEquals(capRecipients([1, 2, 3, 4], 2), [1, 2]);
});

Deno.test("capRecipients — null limit returns full list", () => {
  assertEquals(capRecipients([1, 2, 3], null), [1, 2, 3]);
});

Deno.test("capRecipients — limit >= length returns full list", () => {
  assertEquals(capRecipients([1, 2, 3], 3), [1, 2, 3]);
  assertEquals(capRecipients([1, 2, 3], 10), [1, 2, 3]);
});

// ---- batchSegment ----
Deno.test("batchSegment — splits 7 into 3 batches (3,3,1)", () => {
  const list = [1, 2, 3, 4, 5, 6, 7];
  assertEquals(batchSegment(list, "batch_1"), [1, 2, 3]);
  assertEquals(batchSegment(list, "batch_2"), [4, 5, 6]);
  assertEquals(batchSegment(list, "batch_3"), [7]);
});

Deno.test("batchSegment — non-batch segment returns input unchanged", () => {
  const list = [1, 2, 3];
  assertEquals(batchSegment(list, "all"), [1, 2, 3]);
  assertEquals(batchSegment(list, "never_measured"), [1, 2, 3]);
});

Deno.test("batchSegment — batches partition the list with no overlap", () => {
  const list = Array.from({ length: 10 }, (_, i) => i);
  const combined = [
    ...batchSegment(list, "batch_1"),
    ...batchSegment(list, "batch_2"),
    ...batchSegment(list, "batch_3"),
  ];
  assertEquals(combined, list);
});

// ---- batchSegment: "_NofM" no longer handled here (index.ts wires the
// history-based parseBatchSuffix + excludeAlreadyEmailed + nextBatchSlice) ----
Deno.test("batchSegment — _NofM segment passes through unchanged", () => {
  const list = [1, 2, 3];
  assertEquals(batchSegment(list, "may_onward_1of2"), [1, 2, 3]);
});

// ---- parseBatchSuffix ----
Deno.test("parseBatchSuffix — parses valid _NofM suffixes", () => {
  assertEquals(parseBatchSuffix("may_onward_1of2"), { num: 1, count: 2 });
  assertEquals(parseBatchSuffix("may_onward_2of2"), { num: 2, count: 2 });
  assertEquals(parseBatchSuffix("x_3of5"), { num: 3, count: 5 });
});

Deno.test("parseBatchSuffix — non-batched segments return null", () => {
  assertEquals(parseBatchSuffix("all"), null);
  assertEquals(parseBatchSuffix("may_onward"), null);
  assertEquals(parseBatchSuffix("batch_1"), null);
  assertEquals(parseBatchSuffix("never_measured"), null);
});

Deno.test("parseBatchSuffix — invalid suffix (num > count, zero) returns null", () => {
  assertEquals(parseBatchSuffix("may_onward_3of2"), null);
  assertEquals(parseBatchSuffix("may_onward_0of2"), null);
});

// ---- excludeAlreadyEmailed ----
Deno.test("excludeAlreadyEmailed — drops recipients already sent, case-insensitive", () => {
  const recipients = [
    { uid: "a", email: "A@x.com" },
    { uid: "b", email: "b@x.com" },
    { uid: "c", email: "c@x.com" },
  ];
  const out = excludeAlreadyEmailed(recipients, ["a@X.com", "C@x.com"]);
  assertEquals(out.map((r) => r.uid), ["b"]);
});

Deno.test("excludeAlreadyEmailed — ignores null/undefined in sent list, empty keeps all", () => {
  const recipients = [{ uid: "a", email: "a@x.com" }];
  assertEquals(excludeAlreadyEmailed(recipients, [null, undefined]).length, 1);
  assertEquals(excludeAlreadyEmailed(recipients, []).length, 1);
});

// ---- nextBatchSlice ----
Deno.test("nextBatchSlice — 1of2 takes half, 2of2 takes everything remaining", () => {
  const list = [1, 2, 3, 4, 5, 6, 7];
  assertEquals(nextBatchSlice(list, 1, 2), [1, 2, 3, 4]); // ceil(7/2)
  assertEquals(nextBatchSlice(list, 2, 2), [1, 2, 3, 4, 5, 6, 7]); // last batch: all remaining
});

Deno.test("nextBatchSlice — two rounds with exclusion partition the list (no overlap, no skip)", () => {
  // Simulates the real flow: batch 1 sends, its members land in email_events,
  // batch 2 excludes them and takes everything left.
  const all = Array.from({ length: 108 }, (_, i) => ({ uid: `u${i}`, email: `u${i}@x.com` }));
  const b1 = nextBatchSlice(all, 1, 2);
  const remaining = excludeAlreadyEmailed(all, b1.map((r) => r.email));
  const b2 = nextBatchSlice(remaining, 2, 2);
  assertEquals(b1.length, 54);
  assertEquals(b2.length, 54);
  assertEquals([...b1, ...b2].map((r) => r.uid), all.map((r) => r.uid));
});

Deno.test("nextBatchSlice — re-clicking batch 1 after it sent cannot double-send", () => {
  const all = Array.from({ length: 10 }, (_, i) => ({ uid: `u${i}`, email: `u${i}@x.com` }));
  const b1 = nextBatchSlice(all, 1, 2); // 5 sent
  const remaining = excludeAlreadyEmailed(all, b1.map((r) => r.email));
  const b1again = nextBatchSlice(remaining, 1, 2); // re-click: only not-yet-sent users
  assertEquals(b1again.every((r) => !b1.includes(r)), true);
});

Deno.test("nextBatchSlice — 3-way batches converge to full coverage", () => {
  const all = Array.from({ length: 10 }, (_, i) => ({ uid: `u${i}`, email: `u${i}@x.com` }));
  const sent: string[] = [];
  for (let n = 1; n <= 3; n++) {
    const remaining = excludeAlreadyEmailed(all, sent);
    const batch = nextBatchSlice(remaining, n, 3);
    sent.push(...batch.map((r) => r.email));
  }
  assertEquals(sent.length, 10); // everyone exactly once
  assertEquals(new Set(sent).size, 10);
});

// ---- segmentDateGte ----
Deno.test("segmentDateGte — may_onward (and its batches) map to May 1 gte", () => {
  assertEquals(segmentDateGte("may_onward"), "2026-05-01T00:00:00Z");
  assertEquals(segmentDateGte("may_onward_1of2"), "2026-05-01T00:00:00Z");
  assertEquals(segmentDateGte("may_onward_2of2"), "2026-05-01T00:00:00Z");
});

Deno.test("segmentDateGte — non-date segments return null", () => {
  assertEquals(segmentDateGte("all"), null);
  assertEquals(segmentDateGte("batch_1"), null);
  assertEquals(segmentDateGte("never_measured"), null);
});

Deno.test("SEGMENT_DATE_GTE — may_onward window has no upper bound", () => {
  assertEquals(SEGMENT_DATE_GTE.may_onward, "2026-05-01T00:00:00Z");
});

// ---- segmentUserId ----
Deno.test("segmentUserId — extracts the uuid from a uid: segment", () => {
  assertEquals(
    segmentUserId("uid:bbbc3d2b-4fbf-4a79-92e9-bf99dd2e934d"),
    "bbbc3d2b-4fbf-4a79-92e9-bf99dd2e934d",
  );
});

Deno.test("segmentUserId — non-uid segments return null", () => {
  assertEquals(segmentUserId("all"), null);
  assertEquals(segmentUserId("may_onward"), null);
  assertEquals(segmentUserId("uid:not-a-uuid"), null);
  assertEquals(segmentUserId("uid:"), null);
});

// ---- unsub helpers ----
Deno.test("unsubUrl — builds the unsubscribe URL", () => {
  assertEquals(
    unsubUrl("https://x.supabase.co", "uid-1", "sig-1"),
    "https://x.supabase.co/functions/v1/email-unsubscribe?uid=uid-1&cat=updates&sig=sig-1",
  );
});

Deno.test("unsubFooter — embeds the URL in the anchor", () => {
  const out = unsubFooter("https://u/x");
  assertEquals(out.includes('href="https://u/x"'), true);
  assertEquals(out.includes("Unsubscribe"), true);
});

Deno.test("unsubFooter — standard 'Unsubscribe · Manage preferences' footer", () => {
  const out = unsubFooter("https://u/x");
  assertEquals(out.includes('href="https://u/x"'), true);            // signed unsubscribe link
  assertEquals(out.includes("Unsubscribe"), true);
  assertEquals(out.includes("Manage preferences"), true);
  assertEquals(out.includes('href="https://wrotate.com/open"'), true); // manage prefs → open app
});

Deno.test("isKnownSegment — accepts one_done_winback", () => {
  assertEquals(isKnownSegment("one_done_winback"), true);
});

// Every segment the admin UI offers must pass validation. never_logged was
// implemented end to end — dropdown option, index.ts filter, never_logged_users
// RPC — but missing from this whitelist, so choosing it failed with
// "Unknown segment: never_logged" before the filter ever ran.
Deno.test("isKnownSegment — accepts every segment the admin dropdown offers", () => {
  for (const s of ["all", "one_done_winback", "never_logged", "year_recap", "year_recap_unseen", "has_watch", "wear_test_main", "wear_test_tried_mic"]) {
    assertEquals(isKnownSegment(s), true, `expected known: ${s}`);
  }
});

Deno.test("validateBroadcastInput — accepts never_logged", () => {
  assertEquals(
    validateBroadcastInput({ subject: "s", html: "<p>h</p>", segment: "never_logged" }),
    null,
  );
});

// Reads the real dropdown rather than a copied list: a new <option> added to the
// admin UI without a matching whitelist entry fails here instead of at send time.
Deno.test("isKnownSegment — every #broadcast-segment option in index.html validates", () => {
  const html = Deno.readTextFileSync(
    new URL("../../../index.html", import.meta.url),
  );
  const select = /<select id="broadcast-segment"[^>]*>([\s\S]*?)<\/select>/.exec(html);
  assertEquals(select !== null, true, "could not find the #broadcast-segment select");
  const values = [...select![1].matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assertEquals(values.length > 0, true, "no <option> values parsed");
  for (const v of values) {
    // "One member…" is a placeholder until a username resolves to "uid:<uuid>":
    // the composer refuses to send it, and the server must reject it too.
    if (v === "uid") { assertEquals(isKnownSegment(v), false, 'bare "uid" must never be a sendable segment'); continue; }
    assertEquals(isKnownSegment(v), true, `dropdown offers "${v}" but isKnownSegment rejects it`);
  }
  assertEquals(isKnownSegment("uid:11111111-2222-3333-4444-555555555555"), true);
});

Deno.test("keepIds — intersects the eligible set with a server-resolved segment", () => {
  const profiles = [{ id: "a" }, { id: "b" }, { id: "c" }];
  // one_and_done_winback_users() returns the segment; keepIds narrows to it.
  assertEquals(keepIds(profiles, ["a", "c"]).map((p) => p.id), ["a", "c"]);
  assertEquals(keepIds(profiles, new Set(["b"])).map((p) => p.id), ["b"]);
  // Ids not present among the profiles are simply ignored.
  assertEquals(keepIds(profiles, ["a", "zzz"]).map((p) => p.id), ["a"]);
});

Deno.test("keepIds — an empty segment sends to nobody, never to everybody", () => {
  // The dangerous failure for a broadcast filter: an empty result must NOT be
  // treated as "no filter" and blast the whole eligible list.
  const profiles = [{ id: "a" }, { id: "b" }];
  assertEquals(keepIds(profiles, []).length, 0);
  assertEquals(keepIds(profiles, new Set()).length, 0);
  assertEquals(keepIds([], ["a"]).length, 0);
});

Deno.test("isCredentialFailure flags auth rejections only", () => {
  assertEquals(isCredentialFailure(401), true);
  assertEquals(isCredentialFailure(403), true);
  // Not credentials: a rejected recipient, a throttle, a provider outage.
  assertEquals(isCredentialFailure(400), false);
  assertEquals(isCredentialFailure(422), false);
  assertEquals(isCredentialFailure(429), false);
  assertEquals(isCredentialFailure(500), false);
  assertEquals(isCredentialFailure(0), false);
});

Deno.test("shouldTripBreaker fires whenever the batch has any non-retryable failure", () => {
  // Even the proportional (majority-failed) rule left a window: SES sends in
  // waves of 10, so a mid-batch failure can produce e.g. 50 ok / 38
  // non-retryable out of 88 — 50*2 > 88, so a majority rule does not trip,
  // and 38 people are dropped forever. The owner accepted the trade of the
  // stricter rule explicitly: one real bad address gets a few retries before
  // anyone notices (a deferral costs a night's delay); an actual transport
  // break gets caught on the first non-retryable row instead of the 39th
  // (a `failed` costs a person their email permanently).
  assertEquals(shouldTripBreaker(1, 100), true);
  assertEquals(shouldTripBreaker(38, 88), true); // the wave-6 scenario above
  assertEquals(shouldTripBreaker(1, 1), true);
  // Only retryable failures (throttling, 5xx, network) present. Those
  // already defer through the normal per-row path — no permanent-looking
  // verdict occurred, so there's nothing to distrust the rest of the batch
  // over.
  assertEquals(shouldTripBreaker(0, 100), false);
  assertEquals(shouldTripBreaker(0, 1), false);
  // An empty batch is not evidence of anything.
  assertEquals(shouldTripBreaker(0, 0), false);
});

Deno.test("resolveBatchOutcome — a single non-retryable failure defers the whole batch, fails none", () => {
  // Same shape as the 2026-07-25 incident, but now catchable on the FIRST
  // permanent-looking row rather than needing every row to look permanent:
  // one 400-class rejection is enough to distrust the rest of the batch.
  const result = resolveBatchOutcome(
    [1, 2, 3],
    [{ id: 4, error: "400 MailFromDomainNotVerified" }],
    [{ id: 5, error: "429 throttled" }],
    5,
  );
  // A successful send is never undone — it's already been delivered.
  assertEquals(result.sentIds, [1, 2, 3]);
  assertEquals(result.failedRows, []);
  assertEquals(result.deferredRows.map((r) => r.id).sort(), [4, 5]);
});

Deno.test("resolveBatchOutcome — only retryable failures present does not trip", () => {
  // No non-retryable verdict occurred, so there's no signal the transport is
  // broken — the retryable rows already defer through the ordinary path,
  // and there are no failedRows for the breaker to fold.
  const result = resolveBatchOutcome(
    [1],
    [],
    [{ id: 2, error: "429 throttled" }, { id: 3, error: "500 server error" }],
    3,
  );
  assertEquals(result.sentIds, [1]);
  assertEquals(result.failedRows, []);
  assertEquals(result.deferredRows.map((r) => r.id), [2, 3]);
});

Deno.test("resolveBatchOutcome — an empty batch is untouched (not treated as a trip)", () => {
  const result = resolveBatchOutcome([], [], [], 0);
  assertEquals(result.sentIds, []);
  assertEquals(result.failedRows, []);
  assertEquals(result.deferredRows, []);
});

// ── Attempt counter (audit R4) ────────────────────────────────────────────────
// Folding a permanent verdict back to `pending` is right when the transport is
// suspect, but a genuinely dead address then retries forever, re-tripping its
// batch on every drain and holding a budget slot. The counter retires a row only
// after MAX_DELIVERY_ATTEMPTS *separate* drains each judged it permanently bad.

Deno.test("attempts — a first permanent verdict still folds, never retires", () => {
  const result = resolveBatchOutcome(
    [1],
    [{ id: 2, error: "550 mailbox unavailable", attempts: 1 }],
    [],
    2,
  );
  assertEquals(result.failedRows, []);
  assertEquals(result.deferredRows.map((r) => r.id), [2]);
});

Deno.test("attempts — the increment survives the fold, or the count never grows", () => {
  const result = resolveBatchOutcome(
    [],
    [{ id: 2, error: "550", attempts: 2 }],
    [],
    1,
  );
  // Written back to `pending` carrying 2, so the next drain sees 3 and retires it.
  assertEquals(result.deferredRows[0].attempts, 2);
});

Deno.test("attempts — at the threshold the row retires even though the batch tripped", () => {
  const result = resolveBatchOutcome(
    [1],
    [{ id: 2, error: "550 mailbox unavailable", attempts: 3 }],
    [{ id: 3, error: "429 throttled" }],
    3,
  );
  assertEquals(result.failedRows.map((r) => r.id), [2]);
  // The transient row is untouched by the threshold and still retries.
  assertEquals(result.deferredRows.map((r) => r.id), [3]);
});

Deno.test("attempts — a bad night does not retire healthy recipients alongside a dead one", () => {
  // The scenario the breaker exists for: wrong key or paused provider makes every
  // row look permanent. Only the row with a real history retires; the rest retry.
  const result = resolveBatchOutcome(
    [],
    [
      { id: 10, error: "550", attempts: 3 },  // dead address, third strike
      { id: 11, error: "550", attempts: 1 },  // healthy, first time
      { id: 12, error: "550", attempts: 1 },
    ],
    [],
    3,
  );
  assertEquals(result.failedRows.map((r) => r.id), [10]);
  assertEquals(result.deferredRows.map((r) => r.id).sort(), [11, 12]);
});

Deno.test("attempts — rows with no counter behave exactly as before", () => {
  // Backwards compatibility for rows queued before the column existed.
  const result = resolveBatchOutcome(
    [1],
    [{ id: 2, error: "400 MailFromDomainNotVerified" }],
    [{ id: 3, error: "429 throttled" }],
    5,
  );
  assertEquals(result.failedRows, []);
  assertEquals(result.deferredRows.map((r) => r.id).sort(), [2, 3]);
});

// ── shuffled ─────────────────────────────────────────────────────────────────
Deno.test("shuffled — a permutation: same members, original untouched", () => {
  const input = Array.from({ length: 50 }, (_, i) => i);
  const frozen = input.slice();
  const out = shuffled(input);
  assertEquals(input, frozen); // copy, not in place
  assertEquals(out.length, input.length);
  assertEquals(out.slice().sort((a, b) => a - b), frozen);
});

Deno.test("shuffled — follows the injected rand (deterministic order)", () => {
  // rand = 0 swaps every element to the front as Fisher–Yates walks down.
  assertEquals(shuffled([1, 2, 3, 4], () => 0), [2, 3, 4, 1]);
  // rand just under 1 leaves every element in place.
  assertEquals(shuffled([1, 2, 3, 4], () => 0.999999), [1, 2, 3, 4]);
});

Deno.test("shuffled — empty and single-element lists pass through", () => {
  assertEquals(shuffled([]), []);
  assertEquals(shuffled([7]), [7]);
});

// ── splitFirstBatch ──────────────────────────────────────────────────────────
const TEN = Array.from({ length: 10 }, (_, i) => i + 1);

Deno.test("splitFirstBatch — holds everything past the first N", () => {
  const { pending, held } = splitFirstBatch(TEN, 3);
  assertEquals(pending, [1, 2, 3]);
  assertEquals(held, [4, 5, 6, 7, 8, 9, 10]);
});

Deno.test("splitFirstBatch — no batch size means send it all, the old behaviour", () => {
  for (const v of [undefined, null, 0, "", false]) {
    const { pending, held } = splitFirstBatch(TEN, v);
    assertEquals(pending.length, 10, `${JSON.stringify(v)} should hold nothing`);
    assertEquals(held.length, 0);
  }
});

Deno.test("splitFirstBatch — junk is treated as no batch, never as a hold-everything", () => {
  // A NaN reaching the slice as 0 would hold the ENTIRE audience behind a
  // review gate the operator never asked for — silence is the wrong failure.
  for (const v of ["abc", {}, [], NaN, Infinity, -Infinity, -5]) {
    const { pending, held } = splitFirstBatch(TEN, v);
    assertEquals(pending.length, 10, `${JSON.stringify(v)} should hold nothing`);
    assertEquals(held.length, 0);
  }
});

Deno.test("splitFirstBatch — a batch at or above the audience holds nothing", () => {
  // Not a staged send at all. Holding zero rows while flagging the campaign
  // HELD would strand a "Send remaining 0" button in the admin list.
  for (const n of [10, 11, 500]) {
    const { pending, held } = splitFirstBatch(TEN, n);
    assertEquals(pending.length, 10);
    assertEquals(held.length, 0);
  }
});

Deno.test("splitFirstBatch — a fractional batch truncates rather than throwing", () => {
  const { pending, held } = splitFirstBatch(TEN, 2.9);
  assertEquals(pending, [1, 2]);
  assertEquals(held.length, 8);
});

Deno.test("splitFirstBatch — every row lands in exactly one side, order preserved", () => {
  const { pending, held } = splitFirstBatch(TEN, 4);
  assertEquals([...pending, ...held], TEN);
});

Deno.test("splitFirstBatch — an empty audience is not a staged send", () => {
  const { pending, held } = splitFirstBatch([], 50);
  assertEquals(pending, []);
  assertEquals(held, []);
});

// ── withUnsubFooter ──────────────────────────────────────────────────────────
// Regression: the footer used to be appended AFTER </html>. Mail clients hoist
// trailing content into the body with no surrounding layout, so it rendered
// full-bleed and flush-left below the card in every broadcast ever sent.
const DOC = `<!DOCTYPE html><html><head></head><body style="background:#f4f4f4;">` +
  `<table><tr><td>card</td></tr></table>` +
  `</body></html>`;

Deno.test("withUnsubFooter — no card: lands inside <body>, never after </html>", () => {
  const out = withUnsubFooter(DOC, "https://u/x");
  assertEquals(out.endsWith("</body></html>"), true);
  assertEquals(out.indexOf("Unsubscribe") < out.indexOf("</body>"), true);
  // Nothing at all may trail the document.
  assertEquals(out.slice(out.indexOf("</html>") + "</html>".length), "");
});

Deno.test("withUnsubFooter — no card: the footer follows the content, not precedes it", () => {
  const out = withUnsubFooter(DOC, "https://u/x");
  assertEquals(out.indexOf("card") < out.indexOf("Unsubscribe"), true);
});

Deno.test("unsubFooter — the fallback carries its own centred, card-width layout", () => {
  // Whatever template it lands in, it must bring the page background, the
  // gutter and the card's 480px so it lines up instead of going full-bleed.
  const out = unsubFooter("https://u/x");
  assertEquals(out.includes("max-width:480px"), true);
  assertEquals(out.includes("background:#f4f4f4"), true);
  assertEquals(out.includes('align="center"'), true);
  // The old bare div is what broke the layout; it must not come back.
  assertEquals(out.startsWith("<table"), true);
});

// Since 2026-12-05 the footer goes INSIDE the card when the document has one (everything the
// queue holds does); the standalone footer above is the fallback for a document without.
import { bodyBlock, contentRow, ctaRow, emailDocument, footerRow, headerRow, unsubLinks } from "../_shared/email-shell.ts";
const CARD_ROWS = [headerRow(), contentRow([bodyBlock("Hello")]), ctaRow("https://wrotate.com/open", "Open WRotate")];
const CARD_DOC = emailDocument(CARD_ROWS);
const EN_LINKS = unsubLinks("https://u/x", { unsub: "Unsubscribe", manage: "Manage preferences" });

Deno.test("withUnsubFooter — a card gets the footer as its last row, byte for byte a drip's", () => {
  assertEquals(withUnsubFooter(CARD_DOC, "https://u/x"), emailDocument([...CARD_ROWS, footerRow(EN_LINKS)]));
});

Deno.test("withUnsubFooter — in a card: exactly one footer, one unsubscribe link, nothing under the card", () => {
  const out = withUnsubFooter(CARD_DOC, "https://u/x");
  assertEquals(out.split('href="https://u/x"').length, 2);
  assertEquals(out.split("Manage preferences").length, 2);
  assertEquals(out.includes("padding:0 20px 40px"), false);          // not the standalone footer
  assertEquals(out.endsWith("      </table>\n    </td></tr>\n  </table>\n</body>\n</html>"), true);
  assertEquals(out.indexOf("Unsubscribe") > out.indexOf("Open WRotate"), true);
});

Deno.test("withUnsubFooter — the composer's document (bare <html>, an empty line where the footer goes) is handled the same", () => {
  // The shape of every row queued before this change, and of every row the composer queues now.
  const composer = CARD_DOC.replace(`<html lang="en">`, "<html>").replace("\n      </table>\n    </td></tr>", "\n        \n      </table>\n    </td></tr>");
  const out = withUnsubFooter(composer, "https://u/x", "es");
  assertEquals(out.includes(`<html lang="es">`), true);
  assertEquals(out.includes(`</td></tr>\n${footerRow(AI_NOTE.es + "<br>" + unsubLinks("https://u/x", SHELL_STRINGS.es))}\n        \n      </table>`), true);
  assertEquals(out.split('href="https://u/x"').length, 2);
});

Deno.test("withUnsubFooter — declares the row's language on <html>, English included", () => {
  assertEquals(withUnsubFooter("<html><body><p>x</p></body></html>", "https://u/x").startsWith(`<html lang="en"><body>`), true);
  assertEquals(withUnsubFooter(CARD_DOC, "https://u/x", "tr").includes(`\n<html lang="tr">\n`), true);
  assertEquals(withUnsubFooter(CARD_DOC, "https://u/x", "tr").includes(`lang="en"`), false);
});

Deno.test("withUnsubFooter — a template with no </body> still gets a link", () => {
  // An unsubscribe link is a legal requirement, so a partial template appends
  // rather than silently dropping it.
  const out = withUnsubFooter("<div>fragment</div>", "https://u/x");
  assertEquals(out.includes('href="https://u/x"'), true);
  assertEquals(out.startsWith("<div>fragment</div>"), true);
});

Deno.test("withUnsubFooter — targets the LAST </body>, not one inside the copy", () => {
  // Body copy quoting markup must not capture the footer into the middle.
  const html = `<html><body><p>write &lt;/body&gt; like this</p></body></html>`;
  const out = withUnsubFooter(html, "https://u/x");
  assertEquals(out.endsWith("</body></html>"), true);
  assertEquals(out.indexOf("Unsubscribe") > out.indexOf("write"), true);
});

// ── groupOutcomeRows ──────────────────────────────────────────────────────────

Deno.test("groupOutcomeRows — rows with the identical payload collapse into one group", () => {
  // The dead-credential case: a whole batch deferred with the same error must
  // become ONE update, not one per row.
  const rows = [
    { id: 1, error: "403 SignatureDoesNotMatch" },
    { id: 2, error: "403 SignatureDoesNotMatch" },
    { id: 3, error: "403 SignatureDoesNotMatch" },
  ];
  assertEquals(groupOutcomeRows(rows), [
    { ids: [1, 2, 3], error: "403 SignatureDoesNotMatch" },
  ]);
});

Deno.test("groupOutcomeRows — a different error is a different group (per-row fidelity kept)", () => {
  const rows = [
    { id: 1, error: "bad address" },
    { id: 2, error: "mailbox full" },
    { id: 3, error: "bad address" },
  ];
  assertEquals(groupOutcomeRows(rows), [
    { ids: [1, 3], error: "bad address" },
    { ids: [2], error: "mailbox full" },
  ]);
});

Deno.test("groupOutcomeRows — same error but different attempts do not merge", () => {
  // attempts is written to the row, so rows at different counts need their own
  // update or one of them would get the wrong counter.
  const rows = [
    { id: 1, error: "rejected", attempts: 1 },
    { id: 2, error: "rejected", attempts: 3 },
    { id: 3, error: "rejected", attempts: 1 },
  ];
  assertEquals(groupOutcomeRows(rows), [
    { ids: [1, 3], error: "rejected", attempts: 1 },
    { ids: [2], error: "rejected", attempts: 3 },
  ]);
});

Deno.test("groupOutcomeRows — absent attempts is its own group, distinct from any number", () => {
  // A transient deferral (no attempts field) leaves the row's counter untouched;
  // merging it with an attempts-carrying row would overwrite that counter.
  const rows = [
    { id: 1, error: "throttled" },
    { id: 2, error: "throttled", attempts: 1 },
  ];
  const groups = groupOutcomeRows(rows);
  assertEquals(groups.length, 2);
  assertEquals(groups[0], { ids: [1], error: "throttled" });
  assertEquals("attempts" in groups[0], false);
  assertEquals(groups[1], { ids: [2], error: "throttled", attempts: 1 });
});

Deno.test("groupOutcomeRows — empty input yields no groups (no empty UPDATE)", () => {
  assertEquals(groupOutcomeRows([]), []);
});

// ── transport-failure streak breaker ──────────────────────────────────────────

Deno.test("updateFailureStreak — identical failures accumulate in order", () => {
  const results = [
    { ok: false, status: 403, error: "sig" },
    { ok: false, status: 403, error: "sig" },
    { ok: false, status: 403, error: "sig" },
  ];
  assertEquals(updateFailureStreak(EMPTY_STREAK, results), { count: 3, key: "403|sig" });
});

Deno.test("updateFailureStreak — a success resets the streak to nothing", () => {
  const results = [
    { ok: false, status: 403, error: "sig" },
    { ok: false, status: 403, error: "sig" },
    { ok: true },
  ];
  assertEquals(updateFailureStreak(EMPTY_STREAK, results), { count: 0, key: null });
});

Deno.test("updateFailureStreak — a DIFFERENT failure restarts the count at 1, not 0", () => {
  const results = [
    { ok: false, status: 400, error: "bad address" },
    { ok: false, status: 403, error: "sig" },
  ];
  assertEquals(updateFailureStreak(EMPTY_STREAK, results), { count: 1, key: "403|sig" });
});

Deno.test("updateFailureStreak — same error text but different status is a different failure", () => {
  const results = [
    { ok: false, status: 429, error: "slow down" },
    { ok: false, status: 500, error: "slow down" },
  ];
  assertEquals(updateFailureStreak(EMPTY_STREAK, results), { count: 1, key: "500|slow down" });
});

Deno.test("updateFailureStreak — the streak carries across batches", () => {
  // A failure starting late in one batch and continuing into the next must
  // still be seen as one run — batch boundaries are an implementation detail.
  const first = updateFailureStreak(EMPTY_STREAK, [
    { ok: true },
    { ok: false, status: 403, error: "sig" },
    { ok: false, status: 403, error: "sig" },
  ]);
  const second = updateFailureStreak(first, [
    { ok: false, status: 403, error: "sig" },
  ]);
  assertEquals(second, { count: 3, key: "403|sig" });
});

Deno.test("updateFailureStreak — missing status/error still key consistently", () => {
  const a = updateFailureStreak(EMPTY_STREAK, [{ ok: false }]);
  const b = updateFailureStreak(a, [{ ok: false }]);
  assertEquals(b.count, 2);
});

Deno.test("updateFailureStreak — an empty batch leaves the streak untouched", () => {
  const streak = { count: 7, key: "403|sig" };
  assertEquals(updateFailureStreak(streak, []), { count: 7, key: "403|sig" });
});

Deno.test("updateFailureStreak — does not mutate its input", () => {
  const streak = { count: 1, key: "403|sig" };
  updateFailureStreak(streak, [{ ok: false, status: 403, error: "sig" }]);
  assertEquals(streak, { count: 1, key: "403|sig" });
});

Deno.test("streakTripped — trips exactly at the limit, never below it", () => {
  assertEquals(streakTripped({ count: TRANSPORT_FAILURE_STREAK_LIMIT - 1, key: "403|sig" }), false);
  assertEquals(streakTripped({ count: TRANSPORT_FAILURE_STREAK_LIMIT, key: "403|sig" }), true);
  assertEquals(streakTripped({ count: TRANSPORT_FAILURE_STREAK_LIMIT + 50, key: "403|sig" }), true);
  assertEquals(streakTripped(EMPTY_STREAK), false);
});

Deno.test("streakTripped — a dead credential trips within one 100-row batch", () => {
  // The scenario this breaker exists for: every send fails identically, all
  // deferred, rawFailedRows empty — the old breaker never fired.
  const results = Array.from({ length: 100 }, () => ({ ok: false, status: 403, error: "InvalidClientTokenId" }));
  const streak = updateFailureStreak(EMPTY_STREAK, results);
  assertEquals(streakTripped(streak), true);
});

Deno.test("streakTripped — scattered mixed failures never trip", () => {
  // 24 identical failures, then a success, then 24 more: retryable noise on a
  // live transport must not end the run.
  const run = (n: number) => Array.from({ length: n }, () => ({ ok: false, status: 429, error: "throttled" }));
  let streak = updateFailureStreak(EMPTY_STREAK, run(TRANSPORT_FAILURE_STREAK_LIMIT - 1));
  assertEquals(streakTripped(streak), false);
  streak = updateFailureStreak(streak, [{ ok: true }]);
  streak = updateFailureStreak(streak, run(TRANSPORT_FAILURE_STREAK_LIMIT - 1));
  assertEquals(streakTripped(streak), false);
});

// ---- language segments (lang_<code>) ----
Deno.test("segmentLanguage — supported codes only", () => {
  assertEquals(segmentLanguage("lang_es"), "es");
  assertEquals(segmentLanguage("lang_tr"), "tr");
  assertEquals(segmentLanguage("lang_pl"), null);   // no Polish list
  assertEquals(segmentLanguage("lang_es_1of2"), null);
  assertEquals(segmentLanguage("all"), null);
  assertEquals(segmentLanguage(undefined), null);
});

Deno.test("isKnownSegment — language segments are known, unsupported ones rejected", () => {
  for (const code of Object.keys(LANG_TIMEZONES)) assertEquals(isKnownSegment(`lang_${code}`), true);
  assertEquals(isKnownSegment("lang_xx"), false);
  assertEquals(isKnownSegment("lang_"), false);
});

Deno.test("filterByLanguageTimezone — exact zones, the Argentina prefix, never a missing timezone", () => {
  const profiles = [
    { id: "a", timezone: "Europe/Madrid" },
    { id: "b", timezone: "America/Argentina/Buenos_Aires" },
    { id: "c", timezone: "Europe/Rome" },
    { id: "d", timezone: null },
    { id: "e" },
    { id: "f", timezone: "America/New_York" },
    { id: "g", timezone: "Europe/Madrid_Fake" },
  ];
  assertEquals(filterByLanguageTimezone(profiles, "es").map((p) => p.id), ["a", "b"]);
  assertEquals(filterByLanguageTimezone(profiles, "it").map((p) => p.id), ["c"]);
  assertEquals(filterByLanguageTimezone(profiles, "xx"), []);
});

Deno.test("LANG_TIMEZONES — no timezone is claimed by two languages", () => {
  const seen = new Map<string, string>();
  for (const [lang, zones] of Object.entries(LANG_TIMEZONES)) {
    for (const z of zones) {
      assertEquals(seen.get(z), undefined, `${z} is in both ${seen.get(z)} and ${lang}`);
      seen.set(z, lang);
    }
  }
});

// ---- translate at queue time ----
Deno.test("langsToTranslate — every language the audience uses, never English", () => {
  assertEquals(langsToTranslate([{ lang: "es" }, { lang: "en" }, { lang: "tr" }, { lang: "es" }, { lang: null }, {}]), ["es", "tr"]);
  assertEquals(langsToTranslate([{ lang: "en" }, {}]), []);
  assertEquals(langsToTranslate([]), []);
});

Deno.test("countByLang — rows with no language are English", () => {
  assertEquals(countByLang([{ lang: "es" }, { lang: null }, {}, { lang: "es" }, { lang: "de" }]), { es: 2, en: 2, de: 1 });
  assertEquals(countByLang([]), {});
});

// ── the fun fact in a translated broadcast ──
const EN_FACT = "It was the first automatic chronograph to reach the wrist, in 1969.";
const factPool = indexFactPool([
  { model_key: "zenith|el primero", fact: EN_FACT, translations: { es: " Fue el primer cronógrafo automático en llegar a la muñeca, en 1969. ", it: "", de: 7 } },
  { model_key: "zenith|el primero", fact: "A second fact about the same watch, long enough.", translations: { es: "Otro dato." } },
  { model_key: "seiko|skx007", fact: "No translations yet for this one.", translations: {} },
]);

Deno.test("factInLang — the recipient's language when the job has made it, trimmed", () => {
  assertEquals(factInLang(factPool, "zenith|el primero", EN_FACT, "es"), "Fue el primer cronógrafo automático en llegar a la muñeca, en 1969.");
  // matched by the English text, so the model's other fact is never picked up
  assertEquals(factInLang(factPool, "zenith|el primero", "A second fact about the same watch, long enough.", "es"), "Otro dato.");
});

Deno.test("factInLang — English is returned untouched, byte for byte", () => {
  assertEquals(factInLang(factPool, "zenith|el primero", EN_FACT, "en"), EN_FACT);
  assertEquals(factInLang(factPool, "zenith|el primero", EN_FACT, null), EN_FACT);
  assertEquals(factInLang(factPool, "zenith|el primero", EN_FACT, undefined), EN_FACT);
});

Deno.test("factInLang — anything missing or malformed means the English fact", () => {
  assertEquals(factInLang(factPool, "zenith|el primero", EN_FACT, "it"), EN_FACT);        // blank
  assertEquals(factInLang(factPool, "zenith|el primero", EN_FACT, "de"), EN_FACT);        // not a string
  assertEquals(factInLang(factPool, "zenith|el primero", EN_FACT, "fr"), EN_FACT);        // not made yet
  assertEquals(factInLang(factPool, "zenith|el primero", EN_FACT, "toString"), EN_FACT);  // not a language
  assertEquals(factInLang(factPool, "seiko|skx007", "No translations yet for this one.", "es"), "No translations yet for this one.");
  assertEquals(factInLang(factPool, "omega|speedmaster", EN_FACT, "es"), EN_FACT);        // model not in the pool
  assertEquals(factInLang(factPool, undefined, EN_FACT, "es"), EN_FACT);                  // the curated fallback fact has no key
  assertEquals(factInLang(new Map(), "zenith|el primero", EN_FACT, "es"), EN_FACT);       // the pool read failed
  assertEquals(factInLang(indexFactPool(null), "zenith|el primero", EN_FACT, "es"), EN_FACT);
});

Deno.test("factInLang — the curated fallback fact carries its own translations", () => {
  assertEquals(factInLang(new Map(), undefined, FALLBACK_FACT.fact, "de"), FALLBACK_FACT_TRANSLATIONS.de);
  assertEquals(factInLang(factPool, undefined, FALLBACK_FACT.fact, "tr"), FALLBACK_FACT_TRANSLATIONS.tr);
  assertEquals(factInLang(new Map(), undefined, FALLBACK_FACT.fact, "en"), FALLBACK_FACT.fact);
  assertEquals(factInLang(new Map(), undefined, FALLBACK_FACT.fact, "toString"), FALLBACK_FACT.fact);
});

Deno.test("indexFactPool — skips rows it cannot key", () => {
  assertEquals(indexFactPool([{ model_key: "", fact: "x", translations: {} }, { model_key: "a|b", fact: "", translations: {} }]).size, 0);
  assertEquals(indexFactPool(undefined).size, 0);
});

Deno.test("withUnsubFooter — footer follows the row's language; English unchanged", () => {
  const html = "<html><body><p>x</p></body></html>";
  assertEquals(withUnsubFooter(html, "https://u", "es").includes(">Cancelar suscripción</a>"), true);
  assertEquals(withUnsubFooter(html, "https://u", "es").includes("Unsubscribe"), false);
  assertEquals(withUnsubFooter(html, "https://u"), withUnsubFooter(html, "https://u", "en"));
  assertEquals(withUnsubFooter(html, "https://u").includes(">Unsubscribe</a>"), true);
});

Deno.test("corsOrigin — the live site and the local dev server, nothing else", () => {
  assertEquals(corsOrigin("https://wrotate.com"), "https://wrotate.com");
  assertEquals(corsOrigin("http://ozgurs-mac-mini-4.local:3000"), "http://ozgurs-mac-mini-4.local:3000");
  assertEquals(corsOrigin("http://localhost:3000"), "http://localhost:3000");
  assertEquals(corsOrigin("http://192.168.1.246:3000"), "http://192.168.1.246:3000");
  for (const bad of ["https://evil.example", "http://evil.example:3000", "http://localhost:8080", "https://wrotate.com.evil.example",
    "http://x.local:3000.evil.example", "http://10.0.0.1:3000", "", null, undefined]) {
    assertEquals(corsOrigin(bad), "https://wrotate.com");
  }
});

// ---- the "translated by AI" line ----
import { AI_NOTE, LANGS, SHELL_STRINGS } from "../_shared/lang.ts";

Deno.test("AI-translation note — every non-English footer carries it, English never does", () => {
  const html = "<html><body><p>x</p></body></html>";
  for (const lang of LANGS) {
    const out = withUnsubFooter(html, "https://u", lang);
    if (lang === "en") { assertEquals(AI_NOTE.en, ""); assertEquals(/AI|IA|KI/.test(unsubFooter("https://u")), false); continue; }
    assertEquals(AI_NOTE[lang].length > 20, true);
    assertEquals(out.includes(AI_NOTE[lang] + "<br>"), true, `${lang}: note missing`);
    assertEquals(out.indexOf(AI_NOTE[lang]) < out.indexOf("https://u"), true, `${lang}: note should sit above the links`);
  }
});

// ---- the stats id on every broadcast email ----
import { BROADCAST_MSG_KEY, BROADCAST_TEST_MSG_KEY } from "./lib.ts";
import { msgTag } from "../_shared/ses-lib.ts";
Deno.test("broadcast message ids — fixed, distinct, and tags SES accepts", () => {
  assertEquals(BROADCAST_MSG_KEY, "broadcast");
  assertEquals(BROADCAST_TEST_MSG_KEY, "broadcast_test");
  assertEquals(msgTag(BROADCAST_MSG_KEY), [{ Name: "wr_msg", Value: "broadcast" }]);
  assertEquals(msgTag(BROADCAST_TEST_MSG_KEY), [{ Name: "wr_msg", Value: "broadcast_test" }]);
});

// ── Sending later, and announcements ──
const NOW = Date.parse("2026-12-13T12:00:00Z");
Deno.test("parseSendAt — a time ahead within a year, as ISO; anything else is null", () => {
  assertEquals(parseSendAt("2026-12-27T17:00:00Z", NOW), "2026-12-27T17:00:00.000Z");
  assertEquals(parseSendAt("2026-12-27T09:00:00-08:00", NOW), "2026-12-27T17:00:00.000Z");
  assertEquals(parseSendAt("2026-12-13T11:57:00Z", NOW), "2026-12-13T11:57:00.000Z");   // the click's own slack
  assertEquals(parseSendAt("2026-12-13T11:00:00Z", NOW), null);
  assertEquals(parseSendAt("2028-01-01T00:00:00Z", NOW), null);
  for (const bad of ["", "  ", "soon", null, undefined, 5, {}]) assertEquals(parseSendAt(bad, NOW), null);
});

Deno.test("isAnnouncementSegment — only the audiences the database function knows", () => {
  for (const s of ["all", "internal", "year_recap", "year_recap_unseen", "has_watch", "uid:0f8fad5b-d9cb-469f-a165-70867728950e"]) assertEquals(isAnnouncementSegment(s), true);
  for (const s of ["never_logged", "lang_de", "uid:nope", "", null, undefined, 3]) assertEquals(isAnnouncementSegment(s), false);
});

Deno.test("announceInputError — text, length, action, audience and time", () => {
  const ok = { body: "Your 2026 on the wrist is ready.", action: "open_year_recap", segment: "year_recap_unseen", send_at: "2026-12-27T17:00:00Z" };
  assertEquals(announceInputError(ok, NOW), null);
  assertEquals(announceInputError({ body: "Hello" }, NOW), null);                       // no action, everyone, now
  assertEquals(announceInputError({ body: "Hello", action: "", send_at: "" }, NOW), null);
  assertEquals(announceInputError({ ...ok, body: "   " }, NOW), "The announcement needs its text");
  assertEquals(announceInputError({ ...ok, body: 7 }, NOW), "The announcement needs its text");
  assertEquals(announceInputError({ ...ok, body: "x".repeat(179) }, NOW), "The announcement is too long (179 of 178 characters)");
  assertEquals(announceInputError({ ...ok, body: "x".repeat(178) }, NOW), null);
  assertEquals(announceInputError({ ...ok, action: "x');alert(1)" }, NOW), "Unknown button action");
  assertEquals(announceInputError({ ...ok, action: 4 }, NOW), "Unknown button action");
  assertEquals(announceInputError({ ...ok, segment: "lang_de" }, NOW), "Unknown audience: lang_de");
  assertEquals(announceInputError({ ...ok, send_at: "2026-01-01T00:00:00Z" }, NOW), "The send time must be in the future, and within a year");
});

Deno.test("keepAnnouncementTranslations — strings that fit, trimmed; the rest left out", () => {
  assertEquals(
    keepAnnouncementTranslations({ de: " Fertig ", fr: "", it: 5, es: "x".repeat(179), pt: "Pronto" }),
    { de: "Fertig", pt: "Pronto" },
  );
  assertEquals(keepAnnouncementTranslations({}), {});
  // deno-lint-ignore no-explicit-any
  assertEquals(keepAnnouncementTranslations(null as any), {});
});

Deno.test("scheduledDraft — keeps the composer's text and https pictures, drops anything else", () => {
  assertEquals(scheduledDraft(null), null);
  assertEquals(scheduledDraft("x"), null);
  assertEquals(
    scheduledDraft({ heading: "H", body: "B", extra: 1, imageUrls: [{ url: "https://a/b.jpg", caption: "c" }, { url: "javascript:1" }, "junk", { url: "data:image/png;base64,AA" }] }),
    { heading: "H", body: "B", imageUrls: [{ url: "https://a/b.jpg", caption: "c" }] },
  );
  assertEquals(scheduledDraft({ heading: 5, body: "x".repeat(30000) })!.body.length, 20000);
  assertEquals(scheduledDraft({ heading: 5 })!.heading, "");
});
