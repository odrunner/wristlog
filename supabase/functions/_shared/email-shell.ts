// _shared/email-shell — the one place the email card is written.
//
// Every email WRotate sends is the same white card on a grey page: logo header, content,
// one gold button, small-print footer. Until 2026-12-05 that markup was typed out in each
// sender. The senders now assemble it from the pieces below. Pure functions, no IO: sending
// still goes through _shared/mailer.ts.
//
// Colours are literal on purpose: mail clients have no CSS variables. The gold is the web
// gold (#87661a).
//
// Where the old copies disagreed, the difference is a PARAMETER here, not a decision: each
// sender passes the value it always used, and _shared/email-golden.test.ts holds every email
// to the bytes it had before the move. The open differences (see the 2026-12-04 design audit,
// A4, for the list and a recommended single value each):
//   - body line-height 1.6, but 1.55 in notification email            (bodyBlock lineHeight)
//   - quoted text in two looks                                        (quoteBlock variant)
//   - admin mail text #333 / labels #888, member mail #555 / #999      (ADMIN_* below)
//   - <html lang> declared by some senders and not others             (emailDocument lang)
//   - <title> set by one sender only                                  (emailDocument title)
//   - a source comment about /open shipped inside four emails         (ctaRow note)
//   - a blank line before the footer in drip email, a leading newline in admin mail
//   - the broadcast footer sits outside the card                      (standaloneFooter)

export const EMAIL_GOLD = "#87661a";
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif";
const PAGE_BG = "#f4f4f4";
const SMALL_PRINT = "font-size:11px;color:#999;line-height:1.5;";

/** Admin mail is darker than member mail (#333 text, #888 labels). */
export const ADMIN_TEXT = "#333";
export const ADMIN_LABEL = "#888";

// ── The document ────────────────────────────────────────────────────────────

/** The page and the card around `rows` (each from headerRow / contentRow / ctaRow / footerRow).
 *  `lang`: written on <html> unless it is "en" or absent. `title`: already escaped.
 *  `leadingNewline`: the two admin emails have always started with one. */
export function emailDocument(
  rows: string[],
  opts: { lang?: string; title?: string; leadingNewline?: boolean } = {},
): string {
  const langAttr = opts.lang && opts.lang !== "en" ? ` lang="${opts.lang}"` : "";
  const title = opts.title === undefined ? "" : `<title>${opts.title}</title>`;
  return `${opts.leadingNewline ? "\n" : ""}<!DOCTYPE html>
<html${langAttr}>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${title}</head>
<body style="margin:0;padding:0;background:${PAGE_BG};font-family:${FONT};">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:${PAGE_BG};padding:40px 20px;">
    <tr><td align="center">
      <table width="100%" style="max-width:480px;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08);">
${rows.join("\n")}
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ── Rows of the card ────────────────────────────────────────────────────────

/** Logo and the gold title under it ("WRotate" for member mail). */
export function headerRow(title = "WRotate"): string {
  return `        <tr><td style="padding:28px 28px 20px;text-align:center;border-bottom:1px solid #eee;">
          <img src="https://wrotate.com/icon.svg" alt="WRotate" width="40" height="40" style="display:inline-block;border-radius:9px;margin-bottom:8px;">
          <div style="font-size:18px;font-weight:700;color:${EMAIL_GOLD};letter-spacing:.03em;">${title}</div>
        </td></tr>`;
}

/** The content cell around `blocks` (headingBlock, bodyBlock, fieldTable, …), one per line. */
export function contentRow(blocks: string[]): string {
  return `        <tr><td style="padding:24px 28px;">
${blocks.map((b) => `          ${b}`).join("\n")}
        </td></tr>`;
}

// The comment the old templates carried above the button. It is inside the string, so it is
// sent; kept per sender until someone decides to drop it.
const CTA_NOTES = {
  utm: `          <!-- /open, never the bare root: .well-known/apple-app-site-association
               EXCLUDES "/" and "/index.html", so a root link opens Safari instead
               of the installed iOS app. The utm_* params are kept — they do not
               affect Universal Link matching, which is path-based. -->
`,
  matched: `          <!-- /open, never the bare root: .well-known/apple-app-site-association
               EXCLUDES "/" and "/index.html", so a root link opens Safari instead
               of the installed iOS app. "/open" is the matched path. -->
`,
};

/** The gold button. `href` must be https://wrotate.com/open (plus a query), never the bare
 *  root: the app-site-association file excludes "/", so a root link opens Safari, not the app. */
export function ctaRow(href: string, label: string, note?: keyof typeof CTA_NOTES): string {
  return `        <tr><td style="padding:4px 28px 28px;">
${note ? CTA_NOTES[note] : ""}          <a href="${href}" style="display:inline-block;background:${EMAIL_GOLD};color:#fff;font-size:13px;font-weight:600;padding:10px 24px;border-radius:8px;text-decoration:none;">${label}</a>
        </td></tr>`;
}

/** The small print under the button, inside the card. */
export function footerRow(html: string): string {
  return `        <tr><td style="padding:16px 28px;border-top:1px solid #eee;">
          <div style="${SMALL_PRINT}">${html}</div>
        </td></tr>`;
}

// ── Content blocks ──────────────────────────────────────────────────────────

/** The line above the body in notification email. */
export function headingBlock(html: string): string {
  return `<div style="font-size:15px;font-weight:600;color:#1a1a1a;margin-bottom:8px;">${html}</div>`;
}

/** The body text. */
export function bodyBlock(html: string, lineHeight: "1.6" | "1.55" = "1.6"): string {
  return `<div style="font-size:14px;color:#555;line-height:${lineHeight};">${html}</div>`;
}

/** A paragraph inside the body; the last one has no space under it. */
export function paragraph(html: string, last = false): string {
  return `<p style="margin:${last ? "0" : "0 0 12px"};">${html}</p>`;
}

/** Someone else's words, with the gold bar. `html` is already escaped.
 *  "notification": the comment quoted in a notification email.
 *  "shareComment": the comment left on a shared link (keeps its line breaks). */
export function quoteBlock(html: string, variant: "notification" | "shareComment"): string {
  return variant === "notification"
    ? `<div style="margin:12px 0 8px;padding:10px 14px;background:#f9f7f1;border-left:3px solid ${EMAIL_GOLD};border-radius:4px;font-size:14px;color:#333;line-height:1.5;">${html}</div>`
    : `<blockquote style="margin:0 0 16px;padding:10px 14px;border-left:3px solid ${EMAIL_GOLD};background:#faf7ee;border-radius:6px;white-space:pre-wrap;">${html}</blockquote>`;
}

/** "Unsubscribe · Manage preferences": the standard pair in every member email. */
export function unsubLinks(unsubUrl: string, labels: { unsub: string; manage: string }): string {
  return `<a href="${unsubUrl}" style="color:${EMAIL_GOLD};text-decoration:underline;">${labels.unsub}</a> · <a href="https://wrotate.com/open" style="color:#999;text-decoration:underline;">${labels.manage}</a>`;
}

/** Small print that carries its own page background, gutter and width, for a document whose
 *  card it is not part of (a broadcast: the body is composed elsewhere, the footer is added
 *  per recipient at send time). */
export function standaloneFooter(html: string): string {
  return `<table width="100%" cellpadding="0" cellspacing="0" style="background:${PAGE_BG};font-family:${FONT};">` +
    `<tr><td align="center" style="padding:0 20px 40px;">` +
    `<table width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;">` +
    `<tr><td align="center" style="${SMALL_PRINT}">` +
    html +
    `</td></tr></table></td></tr></table>`;
}

// ── Admin mail: a label / value table ───────────────────────────────────────

/** One line of an admin table. The style arguments are appended to the cell's own. */
export function fieldRow(label: string, value: string, labelStyle = "", valueStyle = ""): string {
  return `<tr><td style="padding:8px 0;font-weight:600;color:${ADMIN_LABEL};${labelStyle}">${label}</td><td style="padding:8px 0;${valueStyle}">${value}</td></tr>`;
}

/** The table around fieldRow lines. Returns one block per line, for contentRow. */
export function fieldTable(rows: string[]): string[] {
  return [
    `<table style="width:100%;border-collapse:collapse;font-size:14px;color:${ADMIN_TEXT};">`,
    ...rows.map((r) => `  ${r}`),
    `</table>`,
  ];
}
