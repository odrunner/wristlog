// Every email the edge functions build, for representative inputs in every language.
// email-golden.test.ts compares these byte for byte against email-golden.json, which was
// captured BEFORE the senders moved onto _shared/email-shell.ts (2026-12-05). A change to
// what a member receives shows up there; nothing else may move these bytes.
//
// Deliberate change to an email? Regenerate and read the diff before committing:
//   deno run --allow-read --allow-write supabase/functions/_shared/email-golden-write.ts
import { LANGS } from "./lang.ts";
import { buildCommentEmail } from "./share-comments-lib.ts";
import * as wear from "../send-wear-reminders/lib.ts";
import * as measure from "../send-measure-reminders/lib.ts";
import * as notify from "../send-email/lib.ts";
import * as campaign from "../run-campaign/lib.ts";
import * as broadcast from "../send-broadcast/lib.ts";
import { buildAdminEmail } from "../feedback-to-github/lib.ts";
import { buildEmailHtml } from "../new-user-alert/lib.ts";
import { buildHtmlBody } from "../report-notify/lib.ts";

const UNSUB = "https://api.wrotate.com/functions/v1/email-unsubscribe?uid=00000000-0000-4000-8000-000000000001&cat=reminders&sig=abc_DEF-123";
const BODY = `<p style="margin:0 0 12px;">Hi Ada,</p><p style="margin:0;">Your <strong>Omega Speedmaster</strong> &amp; more.</p>`;

export function goldenCases(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const lang of LANGS) {
    // send-wear-reminders
    for (const [k, w] of [["plain", undefined], ["watch", { brand: "Omega", name: "Speedmaster" }]] as const) {
      const m = wear.buildReminderEmail(w, lang);
      out[`wear/${k}/${lang}`] = wear.buildHtmlEmail(m.subject, m.body, UNSUB, lang);
    }

    // send-measure-reminders: day 7, day 3, day 14, and a watch with no name
    const t = { brand: "Seiko", name: `5 "Sports" <SRPD>`, rate: 4.3 };
    const d7 = measure.buildRemeasureD7Email(t, lang);
    out[`measure/d7/${lang}`] = measure.buildHtmlEmail(d7.subject, d7.body, UNSUB, "remeasure-d7", lang);
    const d7n = measure.buildRemeasureD7Email({ brand: null, name: null, rate: -12 }, lang);
    out[`measure/d7-unnamed/${lang}`] = measure.buildHtmlEmail(d7n.subject, d7n.body, UNSUB, undefined, lang);
    for (const step of [3, 14]) {
      const s = measure.buildRemeasureStepEmail({ ...t, step }, lang)!;
      out[`measure/d${step}/${lang}`] = measure.buildHtmlEmail(s.subject, s.body, UNSUB, `remeasure-d${step}`, lang);
    }

    // send-email: a plain notice, a quoted comment, the three mention shapes, no unsubscribe link
    const actor = notify.resolveActorName({ display_name: `Ada <L> & "Co"` }, lang);
    const kinds: [string, string, string | undefined, string | undefined][] = [
      ["follow", "follow", undefined, undefined],
      ["comment", "comment", `Nice <b>dial</b> & "hands"\nsecond line`, undefined],
      ["comment-long", "comment_also", "x".repeat(320), undefined],
      ["comment-gone", "comment", undefined, undefined],
      ["mention-post", "mention", "Look at this @od", "post"],
      ["mention-comment", "mention", "Look at this @od", "comment"],
      ["mention-bare", "mention", undefined, undefined],
      ["club", "club_invite", undefined, undefined],
    ];
    for (const [k, type, text, source] of kinds) {
      const c = notify.buildEmailContent(type, actor, text, source, lang)!;
      out[`notify/${k}/${lang}`] = notify.buildHtmlEmail(c.subject, c.body, UNSUB, lang);
    }
    const c = notify.buildEmailContent("friend_request", notify.resolveActorName(null, lang), undefined, undefined, lang)!;
    out[`notify/no-unsub/${lang}`] = notify.buildHtmlEmail(c.subject, c.body, undefined, lang);

    // run-campaign: a drip, a drip whose button opens a screen, the footer-less queue row
    out[`campaign/drip/${lang}`] = campaign.buildHtmlEmail("Day 3", BODY, UNSUB, "Day 3: Measure your watch", lang);
    out[`campaign/go/${lang}`] = campaign.buildHtmlEmail("Day 7", BODY, UNSUB, "Day 7 — did it hold?", lang, "open_measure");
    out[`campaign/default-name/${lang}`] = campaign.buildHtmlEmail("Hello", BODY, UNSUB, undefined, lang);
    out[`campaign/no-footer/${lang}`] = campaign.buildHtmlEmail("", BODY, "", "Streak broadcast", lang);

    // share-link comment email
    const comment = { name: `Bob <b> & "Al"`, body: `Love the <Speedy>!\n  & the "strap"` };
    out[`share-comment/wishlist-label/${lang}`] = buildCommentEmail("wishlist", comment, ` Grail <list> `, UNSUB + "&x=<y>", lang).html;
    out[`share-comment/collection-plain/${lang}`] = buildCommentEmail("collection", comment, null, UNSUB, lang).html;

    // send-broadcast: the footer alone, inside a document, and appended to a partial one
    out[`broadcast/footer/${lang}`] = broadcast.unsubFooter(UNSUB, lang);
    out[`broadcast/in-document/${lang}`] = broadcast.withUnsubFooter(`<html><body><div>${BODY}</div></body></html>`, UNSUB, lang);
    out[`broadcast/no-body-tag/${lang}`] = broadcast.withUnsubFooter(`<div>${BODY}</div>`, UNSUB, lang);
  }

  // Admin mail (English only)
  const now = "2026-12-05T10:00:00.000Z";
  const fb = { id: "1", type: "bug", title: `Crash on <save> & "retry"`, details: "Step 1\nStep 2 <b>bold</b> & more", app_version: "05.10.00", browser: "Safari 19", created_at: "2026-12-05T09:59:00Z", user_id: "u1" };
  out["feedback/bug"] = buildAdminEmail(fb, "od", now).html;
  out["feedback/idea-empty"] = buildAdminEmail({ type: "idea", title: null, details: null }, "someone", now).html;
  out["new-user/count"] = buildEmailHtml({ displayName: "Ada L", username: "ada", userEmail: `a<d>a&"x"@example.com`, provider: "Google", createdAt: "Dec 5, 2026, 10:00 AM", count: 1234 });
  out["new-user/no-count"] = buildEmailHtml({ displayName: "Ada L", username: "ada", userEmail: "ada@example.com", provider: "Apple", createdAt: "Dec 5, 2026, 10:00 AM", count: null });
  out["report/full"] = buildHtmlBody({ reason: "spam", content_type: "post", details: `<b>bad</b> & "worse"`, created_at: now }, "Reporter", "Reported");
  out["report/empty"] = buildHtmlBody({}, "Reporter", "Reported");
  return out;
}

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The stored form: every case by hash and length, and the English (and admin) ones in full so a
 *  failure can be read as a diff. Other languages differ from English only in their strings. */
export async function goldenFile(): Promise<{ hashes: Record<string, string>; full: Record<string, string> }> {
  const cases = goldenCases();
  const hashes: Record<string, string> = {};
  const full: Record<string, string> = {};
  for (const [name, html] of Object.entries(cases)) {
    hashes[name] = `${await sha256(html)}:${html.length}`;
    if (name.endsWith("/en") || !/\/[a-z]{2}$/.test(name)) full[name] = html;
  }
  return { hashes, full };
}
