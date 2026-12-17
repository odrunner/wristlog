// Every email the edge functions build, for representative inputs in every language.
// email-golden.test.ts compares these byte for byte against email-golden.json. First captured
// BEFORE the senders moved onto _shared/email-shell.ts (2026-12-05), then regenerated the same
// day for the one deliberate change since: the differences between senders were settled
// (line-height, quote, heading, <html lang>, the broadcast footer in the card, report-notify
// on the admin card, stray markup dropped). A change to what a member receives shows up
// there; nothing else may move these bytes.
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

// What the Admin composer queues for a broadcast (index.html buildBroadcastEmailHtml with no
// footer): the card, ending in the button row and the empty line where the preview's footer
// row goes. tests/email-shell.test.js holds the composer to this ending.
const COMPOSER_DOC = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:40px 20px;">
    <tr><td align="center">
      <table width="100%" style="max-width:480px;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08);">
        <tr><td style="padding:24px 28px 16px;">
          <div style="font-size:14px;color:#555;line-height:1.6;">${BODY}</div>
        </td></tr>
        <tr><td style="padding:16px 28px 28px;text-align:center;">
          <a href="https://wrotate.com/open?utm_source=email&utm_medium=broadcast&utm_campaign=news" style="display:inline-block;background:#87661a;color:#fff;font-size:13px;font-weight:600;padding:10px 24px;border-radius:8px;text-decoration:none;">Open WRotate</a>
        </td></tr>
        
      </table>
    </td></tr>
  </table>
</body>
</html>`;

// The streak broadcast's campaign row, and a stand-in for its stored translation (the real one is
// machine-made per language; what is pinned here is where each piece lands).
const STREAK = { subject: "A fun fact about {{watchPhrase}}", body_html: `<p style="margin:0 0 12px;">Hi {{name}},</p><p style="margin:0;">{{fact}} Log {{watch}} today.</p>` };
const STREAK_LOC = { subject: "[t] {{watchPhrase}}", body_html: `<p style="margin:0 0 12px;">[t] {{name}},</p><p style="margin:0;">{{fact}} [t] {{watch}}.</p>` };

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

    // send-email: the wear test's two reminders, with the watch's name and without
    for (const type of ["wrist_test", "wrist_test_expiring"]) {
      for (const [k, name] of [["named", `Seiko 5 "Sports" <SRPD>`], ["plain", ""]]) {
        const w = notify.buildWearTestEmail(type, name, lang);
        out[`notify/${type}-${k}/${lang}`] = notify.buildHtmlEmail(w.subject, w.body, UNSUB, lang, type);
      }
    }

    // run-campaign: a drip, a drip whose button opens a screen, the footer-less queue row
    out[`campaign/drip/${lang}`] = campaign.buildHtmlEmail("Day 3", BODY, UNSUB, "Day 3: Measure your watch", lang);
    out[`campaign/go/${lang}`] = campaign.buildHtmlEmail("Day 7", BODY, UNSUB, "Day 7 — did it hold?", lang, "open_measure");
    out[`campaign/default-name/${lang}`] = campaign.buildHtmlEmail("Hello", BODY, UNSUB, undefined, lang);
    out[`campaign/no-footer/${lang}`] = campaign.buildHtmlEmail("", BODY, "", "Streak broadcast", lang);
    // the streak broadcast's queued row: English for a member with no translation, otherwise the
    // campaign's stored translation, the watch phrase and the fact in the member's language
    const streak = campaign.buildStreakRow(STREAK, { display_name: "Ada", brand: "Seiko", name: "SKX007" },
      { fact: "An English fact & more.", translations: { [lang]: `A fact in ${lang} & more.` } }, lang, lang === "en" ? null : STREAK_LOC);
    out[`campaign/streak-row/${lang}`] = streak.html;
    out[`campaign/streak-row-fallback/${lang}`] = campaign.buildStreakRow(STREAK, { display_name: null, brand: null, name: null }, undefined, lang, lang === "en" ? null : STREAK_LOC).html;
    out[`campaign/streak-row-untranslated/${lang}`] = campaign.buildStreakRow(STREAK, { display_name: "Ada", brand: "Seiko", name: "SKX007" }, { fact: "An English fact & more." }, lang, null).html;

    // share-link comment email
    const comment = { name: `Bob <b> & "Al"`, body: `Love the <Speedy>!\n  & the "strap"` };
    out[`share-comment/wishlist-label/${lang}`] = buildCommentEmail("wishlist", comment, ` Grail <list> `, UNSUB + "&x=<y>", lang).html;
    out[`share-comment/collection-plain/${lang}`] = buildCommentEmail("collection", comment, null, UNSUB, lang).html;

    // send-broadcast: the fallback footer alone, in a document with no card, appended to a partial one
    out[`broadcast/footer/${lang}`] = broadcast.unsubFooter(UNSUB, lang);
    out[`broadcast/in-document/${lang}`] = broadcast.withUnsubFooter(`<html><body><div>${BODY}</div></body></html>`, UNSUB, lang);
    // … and into the card of the two documents that are actually queued: the composer's,
    // and run-campaign's footer-less card (the streak broadcast)
    out[`broadcast/composer-card/${lang}`] = broadcast.withUnsubFooter(COMPOSER_DOC, UNSUB, lang);
    out[`broadcast/campaign-card/${lang}`] = broadcast.withUnsubFooter(campaign.buildHtmlEmail("", BODY, "", "Streak broadcast"), UNSUB, lang);
    // … and the streak row as the drain sends it: the footer in the language the row was queued in
    out[`broadcast/streak-row/${lang}`] = broadcast.withUnsubFooter(streak.html, UNSUB, streak.lang ?? "en");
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
