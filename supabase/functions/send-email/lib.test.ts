import { assertEquals } from "jsr:@std/assert";
import {
  base64UrlEncode,
  buildEmailContent,
  buildHtmlEmail,
  buildUnsubUrl,
  buildWearTestEmail,
  commentQuote,
  DEFAULT_PREFS,
  effectivePrefs,
  esc,
  isValidRecord,
  pickMentionText,
  reminderNeedsEmail,
  resolveActorName,
  shouldFetchCommentBody,
  TYPE_TO_CATEGORY,
} from "./lib.ts";

Deno.test("effectivePrefs — null/undefined prefs fall back to all defaults", () => {
  assertEquals(effectivePrefs(null), DEFAULT_PREFS);
  assertEquals(effectivePrefs(undefined), DEFAULT_PREFS);
});

Deno.test("effectivePrefs — a prefs object missing a newer key uses that key's default", () => {
  // user predating the "mentions" key: it must default to true, not be skipped
  const stored = { comments: false, clubs: true, friends: true };
  assertEquals(effectivePrefs(stored).mentions, true);
  assertEquals(effectivePrefs(stored).comments, false); // explicit opt-out preserved
  assertEquals(effectivePrefs(stored).clubs, true);
});

Deno.test("effectivePrefs — explicit false on a known key is preserved", () => {
  assertEquals(effectivePrefs({ friends: false }).friends, false);
});

Deno.test("TYPE_TO_CATEGORY — maps known types and omits hearts", () => {
  assertEquals(TYPE_TO_CATEGORY["comment"], "comments");
  assertEquals(TYPE_TO_CATEGORY["mention"], "mentions");
  assertEquals(TYPE_TO_CATEGORY["follow"], "friends");
  assertEquals(TYPE_TO_CATEGORY["club_invite"], "clubs");
  // hearts are intentionally excluded
  assertEquals(TYPE_TO_CATEGORY["like"], undefined);
  assertEquals(TYPE_TO_CATEGORY["comment_like"], undefined);
});

Deno.test("DEFAULT_PREFS — matches DB defaults (clubs off)", () => {
  assertEquals(DEFAULT_PREFS, { comments: true, mentions: true, clubs: false, friends: true, reminders: true });
});

Deno.test("isValidRecord — requires user_id and type", () => {
  assertEquals(isValidRecord({ user_id: "u", type: "comment" }), true);
  assertEquals(isValidRecord({ user_id: "u" }), false);
  assertEquals(isValidRecord({ type: "comment" }), false);
  assertEquals(isValidRecord({}), false);
  assertEquals(isValidRecord(null), false);
  assertEquals(isValidRecord(undefined), false);
});

Deno.test("esc — escapes HTML-significant characters", () => {
  assertEquals(esc(`<a href="x">a & b</a>`), "&lt;a href=&quot;x&quot;&gt;a &amp; b&lt;/a&gt;");
});

Deno.test("esc — leaves plain text unchanged", () => {
  assertEquals(esc("hello world"), "hello world");
});

Deno.test("commentQuote — escapes content inside the blockquote", () => {
  const out = commentQuote("<script>");
  assertEquals(out.includes("&lt;script&gt;"), true);
  assertEquals(out.includes("<script>"), false);
});

Deno.test("commentQuote — short text is not truncated (no ellipsis)", () => {
  const out = commentQuote("nice watch");
  assertEquals(out.includes("nice watch"), true);
  assertEquals(out.includes("…"), false);
});

Deno.test("commentQuote — truncates over 300 chars with ellipsis", () => {
  const long = "a".repeat(301);
  const out = commentQuote(long);
  // 300 'a' chars followed by the ellipsis
  assertEquals(out.includes("a".repeat(300) + "…"), true);
  assertEquals(out.includes("a".repeat(301)), false);
});

Deno.test("commentQuote — exactly 300 chars is not truncated", () => {
  const exact = "b".repeat(300);
  const out = commentQuote(exact);
  assertEquals(out.includes("b".repeat(300)), true);
  assertEquals(out.includes("…"), false);
});

Deno.test("buildEmailContent — comment includes name, post phrase, and quote", () => {
  const out = buildEmailContent("comment", "Alice", "love it");
  assertEquals(out?.subject, "Alice commented on your post");
  assertEquals(out?.body.startsWith("Alice commented on your post:"), true);
  assertEquals(out!.body.includes("love it"), true);
});

Deno.test("buildEmailContent — comment without body ends in a period, not a dangling colon", () => {
  const out = buildEmailContent("comment", "Alice");
  assertEquals(out?.body, "Alice commented on your post.");
});

Deno.test("buildEmailContent — mention from a post caption says 'in a post' and quotes the caption", () => {
  const out = buildEmailContent("mention", "masont", "@crash it was a good idea", "post");
  assertEquals(out?.subject, "masont mentioned you");
  assertEquals(out?.body.startsWith("masont mentioned you in a post:"), true);
  assertEquals(out!.body.includes("@crash it was a good idea"), true);
});

Deno.test("buildEmailContent — mention from a comment says 'in a comment' and quotes it", () => {
  const out = buildEmailContent("mention", "masont", "hey @crash", "comment");
  assertEquals(out?.body.startsWith("masont mentioned you in a comment:"), true);
  assertEquals(out!.body.includes("hey @crash"), true);
});

Deno.test("buildEmailContent — mention with no text found has no dangling colon or surface claim", () => {
  const out = buildEmailContent("mention", "masont");
  assertEquals(out?.subject, "masont mentioned you");
  assertEquals(out?.body, "masont mentioned you.");
});

Deno.test("pickMentionText — comment only", () => {
  const out = pickMentionText("2026-07-28T15:51:48Z", { body: "hey @crash", created_at: "2026-07-28T15:51:48Z" }, null);
  assertEquals(out, { text: "hey @crash", source: "comment" });
});

Deno.test("pickMentionText — post caption only (the empty-email bug)", () => {
  const out = pickMentionText("2026-07-28T15:51:48Z", null, { notes: "@crash good idea", created_at: "2026-07-28T15:51:48Z" });
  assertEquals(out, { text: "@crash good idea", source: "post" });
});

Deno.test("pickMentionText — neither found returns no text", () => {
  assertEquals(pickMentionText("2026-07-28T15:51:48Z", null, null), {});
  // a log with an empty caption is not a candidate
  assertEquals(pickMentionText("2026-07-28T15:51:48Z", null, { notes: "", created_at: "2026-07-28T15:51:48Z" }), {});
});

Deno.test("pickMentionText — both exist: picks whichever the notification followed", () => {
  const notifAt = "2026-07-28T15:51:48Z";
  // actor commented on their own post hours earlier, then posted a caption mention
  const comment = { body: "old comment", created_at: "2026-07-28T09:00:00Z" };
  const log = { notes: "@crash good idea", created_at: "2026-07-28T15:51:48Z" };
  assertEquals(pickMentionText(notifAt, comment, log), { text: "@crash good idea", source: "post" });
  // reverse: caption posted long ago, mention came from a fresh comment
  const oldLog = { notes: "no mention here", created_at: "2026-07-20T10:00:00Z" };
  const freshComment = { body: "hey @crash", created_at: "2026-07-28T15:51:47Z" };
  assertEquals(pickMentionText(notifAt, freshComment, oldLog), { text: "hey @crash", source: "comment" });
});

Deno.test("pickMentionText — unparseable timestamps fall back to the comment", () => {
  const out = pickMentionText(null, { body: "c", created_at: null }, { notes: "n", created_at: null });
  assertEquals(out, { text: "c", source: "comment" });
});

Deno.test("buildEmailContent — covers each non-quote type", () => {
  assertEquals(buildEmailContent("follow", "Bob")?.subject, "Bob started following you");
  assertEquals(buildEmailContent("follow_request", "Bob")?.subject, "Bob wants to follow you");
  assertEquals(buildEmailContent("follow_accepted", "Bob")?.subject, "Bob accepted your follow request");
  assertEquals(buildEmailContent("friend_request", "Bob")?.subject, "Bob sent a close friend request");
  assertEquals(buildEmailContent("friend_accepted", "Bob")?.subject, "Bob accepted your friend request");
  assertEquals(buildEmailContent("club_invite", "Bob")?.subject, "Bob invited you to a club");
  assertEquals(buildEmailContent("club_join_request", "Bob")?.subject, "Bob wants to join your club");
  assertEquals(buildEmailContent("club_join_accepted", "Bob")?.subject, "Bob approved your club request");
  assertEquals(buildEmailContent("club_promoted", "Bob")?.subject, "You were promoted in a club");
  assertEquals(buildEmailContent("mention", "Bob")?.subject, "Bob mentioned you");
  assertEquals(buildEmailContent("comment_also", "Bob")?.subject, "Bob also commented");
});

Deno.test("buildEmailContent — unknown type returns null", () => {
  assertEquals(buildEmailContent("like", "Bob"), null);
  assertEquals(buildEmailContent("", "Bob"), null);
});

Deno.test("resolveActorName — prefers display_name, then username, then Someone", () => {
  assertEquals(resolveActorName({ display_name: "Dave", username: "d123" }), "Dave");
  assertEquals(resolveActorName({ display_name: null, username: "d123" }), "d123");
  assertEquals(resolveActorName({ display_name: "", username: "" }), "Someone");
  assertEquals(resolveActorName(null), "Someone");
  assertEquals(resolveActorName(undefined), "Someone");
});

Deno.test("resolveActorName — the fallback follows the recipient's language, a real name never changes", () => {
  assertEquals(resolveActorName(null, "en"), "Someone");
  assertEquals(resolveActorName(null, "it"), "Qualcuno");
  assertEquals(resolveActorName({ display_name: "", username: "" }, "pt"), "Alguém");
  assertEquals(resolveActorName(undefined, "fr"), "Quelqu'un");   // esc() leaves the apostrophe alone
  assertEquals(resolveActorName({ display_name: "Dave", username: "d123" }, "tr"), "Dave");
});

Deno.test("resolveActorName — escapes HTML in the name", () => {
  assertEquals(resolveActorName({ display_name: "<b>X</b>" }), "&lt;b&gt;X&lt;/b&gt;");
});

Deno.test("shouldFetchCommentBody — true only for comment-like types with refs", () => {
  assertEquals(shouldFetchCommentBody("comment", "ref1", "actor1"), true);
  assertEquals(shouldFetchCommentBody("comment_also", "ref1", "actor1"), true);
  assertEquals(shouldFetchCommentBody("mention", "ref1", "actor1"), true);
  // wrong type
  assertEquals(shouldFetchCommentBody("follow", "ref1", "actor1"), false);
  // missing refs
  assertEquals(shouldFetchCommentBody("comment", null, "actor1"), false);
  assertEquals(shouldFetchCommentBody("comment", "ref1", null), false);
  assertEquals(shouldFetchCommentBody("comment", undefined, undefined), false);
});

Deno.test("buildUnsubUrl — assembles the signed unsubscribe link", () => {
  assertEquals(
    buildUnsubUrl("https://x.supabase.co", "uid1", "friends", "sigABC"),
    "https://x.supabase.co/functions/v1/email-unsubscribe?uid=uid1&cat=friends&sig=sigABC",
  );
});

Deno.test("base64UrlEncode — produces URL-safe base64 without padding", () => {
  // 0xFB 0xFF -> standard base64 "+/8=" -> url-safe "-_8"
  assertEquals(base64UrlEncode(new Uint8Array([0xFB, 0xFF])), "-_8");
  assertEquals(base64UrlEncode(new Uint8Array([])), "");
});

Deno.test("buildHtmlEmail — embeds subject and body", () => {
  const html = buildHtmlEmail("My Subject", "My Body");
  assertEquals(html.includes("My Subject"), true);
  assertEquals(html.includes("My Body"), true);
});

Deno.test("buildHtmlEmail — with unsubUrl renders an Unsubscribe link", () => {
  const html = buildHtmlEmail("S", "B", "https://x/unsub");
  assertEquals(html.includes(`href="https://x/unsub"`), true);
  assertEquals(html.includes("Unsubscribe"), true);
});

Deno.test("buildHtmlEmail — without unsubUrl uses the fallback footer text", () => {
  const html = buildHtmlEmail("S", "B");
  assertEquals(html.includes("Profile &rarr; Notifications"), true);
  assertEquals(html.includes(">Unsubscribe<"), false);
});

Deno.test("TYPE_TO_CATEGORY — message_request is friends; message is push-only", () => {
  assertEquals(TYPE_TO_CATEGORY["message_request"], "friends");
  assertEquals(TYPE_TO_CATEGORY["message"], undefined);
});

Deno.test("buildEmailContent — message_request frames a request, message has no email", () => {
  const c = buildEmailContent("message_request", "Bob");
  assertEquals(c?.subject, "Bob wants to send you a message");
  assertEquals(c?.body, "Bob wants to send you a message on WRotate. Open the app to accept or decline.");
  assertEquals(buildEmailContent("message", "Bob"), null);
});

Deno.test("buildHtmlEmail — message_request email links /open and has no CSS variables", () => {
  const c = buildEmailContent("message_request", "Bob")!;
  const html = buildHtmlEmail(c.subject, c.body);
  assertEquals(html.includes('href="https://wrotate.com/open"'), true);
  assertEquals(html.includes("var(--"), false);
});

// ---- languages ----
import { EMAIL_STRINGS } from "./strings.ts";
import { LANGS, pickLang, fill } from "../_shared/lang.ts";

const ALL_TYPES = ["comment", "comment_also", "follow", "follow_request", "follow_accepted", "message_request",
  "friend_request", "friend_accepted", "club_invite", "club_join_request", "club_join_accepted", "club_promoted", "mention"];

Deno.test("pickLang — a supported code, otherwise English", () => {
  assertEquals(pickLang("es"), "es");
  assertEquals(pickLang("pl"), "en");
  assertEquals(pickLang(null), "en");
  assertEquals(pickLang(undefined), "en");
  assertEquals(pickLang(7), "en");
});

Deno.test("fill — a name with replacement-pattern characters comes out as typed", () => {
  assertEquals(fill("{a} and {a}", { a: "$& $1" }), "$& $1 and $& $1");
});

Deno.test("buildEmailContent — every type has text in every language, with the name and no leftover hole", () => {
  for (const lang of LANGS) {
    for (const type of ALL_TYPES) {
      const c = buildEmailContent(type, "Mason", "nice dial", "comment", lang);
      if (!c) throw new Error(`${lang}/${type}: no content`);
      assertEquals(/[{}]/.test(c.subject + c.body), false, `${lang}/${type}: leftover hole`);
      if (type !== "club_promoted") assertEquals(c.subject.includes("Mason"), true, `${lang}/${type}: subject lacks the name`);
      assertEquals(c.body.includes("Mason"), true, `${lang}/${type}: body lacks the name`);
    }
  }
});

Deno.test("buildEmailContent — a translated language is actually translated", () => {
  for (const lang of LANGS) {
    if (lang === "en") continue;
    for (const type of ALL_TYPES) {
      const en = buildEmailContent(type, "Mason", undefined, undefined, "en")!;
      const tr = buildEmailContent(type, "Mason", undefined, undefined, lang)!;
      assertEquals(tr.subject === en.subject, false, `${lang}/${type}: subject is still English`);
    }
  }
});

Deno.test("buildEmailContent — Spanish mention names the surface; French puts a space before the colon", () => {
  assertEquals(buildEmailContent("mention", "Mason", undefined, "post", "es")!.body, "Mason te mencionó en una publicación.");
  assertEquals(buildEmailContent("mention", "Mason", undefined, undefined, "es")!.body, "Mason te mencionó.");
  assertEquals(buildEmailContent("comment", "Mason", "hi", undefined, "fr")!.body.startsWith("Mason a commenté votre publication&nbsp;:<div"), true);
});

Deno.test("buildHtmlEmail — footer and button follow the language; English is unchanged", () => {
  const es = buildHtmlEmail("s", "b", "https://u", "es");
  assertEquals(es.includes(">Abrir WRotate</a>"), true);
  assertEquals(es.includes(">Cancelar suscripción</a>"), true);
  assertEquals(es.includes('<html lang="es">'), true);
  assertEquals(es.includes("Unsubscribe"), false);
  assertEquals(buildHtmlEmail("s", "b", "https://u"), buildHtmlEmail("s", "b", "https://u", "en"));
  assertEquals(buildHtmlEmail("s", "b").includes("To change your preferences, open WRotate"), true);
  assertEquals(buildHtmlEmail("s", "b", undefined, "de").includes("Um deine Einstellungen zu ändern"), true);
  for (const lang of LANGS) assertEquals(EMAIL_STRINGS[lang].open.length > 0, true);
});

Deno.test("wear test reminder: emailed only when no push reaches the lock screen", () => {
  const t = [{ token: "x" }];
  assertEquals(reminderNeedsEmail(t, [{ status: "authorized" }]), false);
  assertEquals(reminderNeedsEmail(t, []), false);                       // a token from an older build
  assertEquals(reminderNeedsEmail(t, [{ status: "provisional" }]), true);
  assertEquals(reminderNeedsEmail(t, [{ status: "denied" }]), true);
  assertEquals(reminderNeedsEmail([], [{ status: "authorized" }]), true);
  assertEquals(reminderNeedsEmail([], []), true);
  assertEquals(reminderNeedsEmail(null, []), true);                     // lookup failed
  assertEquals(reminderNeedsEmail(t, null), true);
  assertEquals(TYPE_TO_CATEGORY.wrist_test, "reminders");
  assertEquals(TYPE_TO_CATEGORY.wrist_test_expiring, "reminders");
});

Deno.test("wear test reminder: names the watch escaped, has its own button, every language", () => {
  for (const lang of ["en", "es", "it", "fr", "tr", "de", "pt"] as const) {
    for (const type of ["wrist_test", "wrist_test_expiring"]) {
      const named = buildWearTestEmail(type, "Seiko <5>", lang), plain = buildWearTestEmail(type, "", lang);
      assertEquals(named.body.includes("Seiko &lt;5&gt;"), true, lang);
      assertEquals(/[{}]/.test(named.body + plain.body + named.subject), false, lang);
      const html = buildHtmlEmail(named.subject, named.body, "https://x/unsub", lang, type);
      assertEquals(html.includes("https://wrotate.com/p/go/?go=open_wear_test"), true);
    }
  }
  assertEquals(buildWearTestEmail("wrist_test", "").subject, "Your wear test is ready to finish");
});
