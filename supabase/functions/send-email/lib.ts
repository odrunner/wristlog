// send-email — pure logic extracted for testability (no Deno/IO/network).
// index.ts imports these; lib.test.ts tests them. Behavior unchanged.
import { aiNote, fill, SOMEONE } from "../_shared/lang.ts";
import type { Lang } from "../_shared/lang.ts";
import { bodyBlock, contentRow, ctaRow, emailDocument, footerRow, headerRow, headingBlock, quoteBlock, unsubLinks } from "../_shared/email-shell.ts";
import { EMAIL_STRINGS } from "./strings.ts";

// Notification type → email category for preference lookup
// like / comment_like are intentionally excluded — no email for hearts
// NOTE: badge_earned is intentionally excluded — badges go to the bell + push only, never email.
export const TYPE_TO_CATEGORY: Record<string, string> = {
  follow: "friends",
  follow_accepted: "friends",
  comment: "comments",
  comment_also: "comments",
  mention: "mentions",
  club_invite: "clubs",
  club_join_request: "clubs",
  club_join_accepted: "clubs",
  club_promoted: "clubs",
  friend_request: "friends",
  friend_accepted: "friends",
  follow_request: "friends",
  // "message" is deliberately absent: DMs are push-only. Only a first-contact
  // request is worth an email.
  message_request: "friends",
  // The wear test's reminders. Only for a member whose phone will not show the push
  // (reminderNeedsEmail); everyone else has it on their lock screen already.
  wrist_test: "reminders",
  wrist_test_expiring: "reminders",
};

// Default preferences (matches DB default)
export const DEFAULT_PREFS: Record<string, boolean> = {
  comments: true,
  mentions: true,
  clubs: false,
  friends: true,
  reminders: true,
};

// Merge a user's stored prefs over the defaults. `email_prefs || DEFAULT_PREFS`
// only fell back when prefs was entirely null — a prefs object predating a newer
// key (e.g. "mentions") left that key undefined, so the notification was silently
// skipped instead of using the category default. Per-key merge fixes that.
export function effectivePrefs(
  emailPrefs: Record<string, boolean> | null | undefined,
): Record<string, boolean> {
  return { ...DEFAULT_PREFS, ...(emailPrefs || {}) };
}

export const isWearTestReminder = (type: string): boolean => type === "wrist_test" || type === "wrist_test_expiring";

// Does this reminder need an email? Yes unless a push reaches the member's lock screen: a
// token exists and no device of theirs reports quiet or refused notifications. A device
// with a token and no reported status counts as allowed (older builds only got a token after
// a real grant), the rule remeasure_d7_targets uses. Null = the lookup failed: email, since
// a second reminder costs less than none.
export function reminderNeedsEmail(
  tokens: unknown[] | null,
  statuses: { status: string | null }[] | null,
): boolean {
  if (!tokens || !statuses) return true;
  return !tokens.length || statuses.some((s) => s.status !== "authorized");
}

// The two reminders. `watch` is "Brand Name" as the member typed it, or empty.
export function buildWearTestEmail(type: string, watch: string, lang: Lang = "en"): { subject: string; body: string } {
  const t = EMAIL_STRINGS[lang][type === "wrist_test_expiring" ? "wrist_test_expiring" : "wrist_test"];
  return { subject: t[0], body: watch ? fill(t[1], { w: esc(watch) }) : t[2] };
}

// True if a webhook record carries the fields required to process it.
export function isValidRecord(
  record: { user_id?: unknown; type?: unknown } | null | undefined,
): boolean {
  return !!record && !!record.user_id && !!record.type;
}

// HTML-escape user content for safe embedding in email
export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Styled blockquote for comment text in emails
export function commentQuote(text: string): string {
  const escaped = esc(text.length > 300 ? text.slice(0, 300) + '…' : text);
  return quoteBlock(escaped, "inline");
}

// Notification type → human-readable email subject + body
// commentBody is provided for comment/mention types when available.
// mentionSource says which surface a mention came from ("comment" | "post") —
// see pickMentionText; undefined means we couldn't find the text at all.
export function buildEmailContent(
  type: string,
  actorName: string,
  commentBody?: string,
  mentionSource?: string,
  lang: Lang = "en",
): { subject: string; body: string } | null {
  const S = EMAIL_STRINGS[lang];
  const f = (tpl: string) => fill(tpl, { a: actorName });
  const quote = commentBody ? commentQuote(commentBody) : '';
  // "…:" + the blockquote when we have the text, a plain sentence when we don't —
  // otherwise a missing/deleted body left the email ending in a dangling colon.
  const withQuote = (lead: string) => quote ? `${lead}${S.colon}${quote}` : `${lead}.`;
  switch (type) {
    case "comment":
    case "comment_also":
      return { subject: f(S[type][0]), body: withQuote(f(S[type][1])) };
    case "follow":
    case "follow_request":
    case "follow_accepted":
    case "message_request":
    case "friend_request":
    case "friend_accepted":
    case "club_invite":
    case "club_join_request":
    case "club_join_accepted":
    case "club_promoted":
      return { subject: f(S[type][0]), body: f(S[type][1]) };
    case "mention": {
      // Only claim a surface when we know it — a caption mention used to be
      // announced as "in a comment:" with nothing after the colon.
      const lead = mentionSource === "post" ? S.mention[2]
        : (mentionSource === "comment" || commentBody) ? S.mention[3]
        : S.mention[1];
      return { subject: f(S.mention[0]), body: withQuote(f(lead)) };
    }
    default:
      return null;
  }
}

// A mention notification writes ref_id = the log id whether the @name was typed
// in a comment or in the post's own caption (index.html does both), so the row
// alone can't say which. Both candidates are looked up and we take whichever the
// notification actually followed — its created_at is within a second of the row
// that triggered it. Returns {} when neither carries text.
export function pickMentionText(
  notifCreatedAt: string | null | undefined,
  comment: { body?: string | null; created_at?: string | null } | null | undefined,
  log: { notes?: string | null; created_at?: string | null } | null | undefined,
): { text?: string; source?: string } {
  const fromComment = comment?.body ? { text: comment.body, source: "comment", at: comment.created_at } : null;
  const fromPost = log?.notes ? { text: log.notes, source: "post", at: log.created_at } : null;
  if (!fromComment) return fromPost ? { text: fromPost.text, source: fromPost.source } : {};
  if (!fromPost) return { text: fromComment.text, source: fromComment.source };
  const gap = (at: string | null | undefined) => {
    const t = at ? Date.parse(at) : NaN;
    const n = notifCreatedAt ? Date.parse(notifCreatedAt) : NaN;
    return (isNaN(t) || isNaN(n)) ? Infinity : Math.abs(n - t);
  };
  // ties (including two unparseable timestamps) go to the comment
  const winner = gap(fromPost.at) < gap(fromComment.at) ? fromPost : fromComment;
  return { text: winner.text, source: winner.source };
}

// Resolve a display name for the actor, falling back to "Someone" in the
// recipient's language. HTML-escaped for safe embedding in the email.
export function resolveActorName(
  actor: { display_name?: string | null; username?: string | null } | null | undefined,
  lang: Lang = "en",
): string {
  if (!actor) return SOMEONE[lang];
  return esc(actor.display_name || actor.username || SOMEONE[lang]);
}

// True if a notification type carries a quotable comment body that should be
// looked up (comment / comment_also / mention) and the needed refs are present.
export function shouldFetchCommentBody(
  type: string,
  refId: unknown,
  actorId: unknown,
): boolean {
  return (type === "comment" || type === "comment_also" || type === "mention") && !!refId && !!actorId;
}

// Build the signed unsubscribe URL for a recipient + category.
export function buildUnsubUrl(supabaseUrl: string, uid: string, cat: string, sig: string): string {
  return `${supabaseUrl}/functions/v1/email-unsubscribe?uid=${uid}&cat=${cat}&sig=${sig}`;
}

// Base64url-encode raw bytes (used for HMAC signatures).
export function base64UrlEncode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Build HTML email template — light theme with logo
export function buildHtmlEmail(subject: string, body: string, unsubUrl?: string, lang: Lang = "en", type = ""): string {
  const S = EMAIL_STRINGS[lang];
  const unsubLine = unsubUrl
    ? `${aiNote(lang)}${S.why}<br>${unsubLinks(unsubUrl, S)}`
    : `${aiNote(lang)}${S.why} ${S.whyNoLink}`;
  return emailDocument([
    headerRow(),
    contentRow([headingBlock(subject), bodyBlock(body)]),
    // /p/go/, not /open: app builds before iOS 2.12 and Android 1.9 drop the go key of an /open link.
    isWearTestReminder(type)
      ? ctaRow("https://wrotate.com/p/go/?go=open_wear_test", S.finish)
      : ctaRow("https://wrotate.com/open", S.open),
    footerRow(unsubLine),
  ], lang);
}
