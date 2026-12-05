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
// One way to do each thing (since 2026-12-05, when the differences the old copies carried
// were settled): body text 14px / 1.6, heading 17px / 700, one quote look, <html lang> on
// every email, the footer inside the card. _shared/email-golden.test.ts holds every email to
// its bytes. The one distinction kept on purpose: admin mail is darker than member mail
// (#333 text, #888 labels, against #555 and #999).

export const EMAIL_GOLD = "#87661a";
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif";
const PAGE_BG = "#f4f4f4";
const SMALL_PRINT = "font-size:11px;color:#999;line-height:1.5;";

/** Admin mail is darker than member mail (#333 text, #888 labels). */
export const ADMIN_TEXT = "#333";
export const ADMIN_LABEL = "#888";

// ── The document ────────────────────────────────────────────────────────────

/** The page and the card around `rows` (each from headerRow / contentRow / ctaRow / footerRow).
 *  `lang` is the language the email is written in, declared on <html>: the recipient's for
 *  member mail, English for admin mail. */
export function emailDocument(rows: string[], lang = "en"): string {
  return `<!DOCTYPE html>
<html lang="${lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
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

/** The gold button. `href` must be https://wrotate.com/open (plus a query), never the bare
 *  root: the app-site-association file excludes "/", so a root link opens Safari, not the app. */
export function ctaRow(href: string, label: string): string {
  return `        <tr><td style="padding:4px 28px 28px;">
          <a href="${href}" style="display:inline-block;background:${EMAIL_GOLD};color:#fff;font-size:13px;font-weight:600;padding:10px 24px;border-radius:8px;text-decoration:none;">${label}</a>
        </td></tr>`;
}

/** The small print under the button, inside the card. */
export function footerRow(html: string): string {
  return `        <tr><td style="padding:16px 28px;border-top:1px solid #eee;">
          <div style="${SMALL_PRINT}">${html}</div>
        </td></tr>`;
}

// ── Content blocks ──────────────────────────────────────────────────────────

/** The line above the body. */
export function headingBlock(html: string): string {
  return `<div style="font-size:17px;font-weight:700;color:#1a1a1a;margin-bottom:8px;">${html}</div>`;
}

/** The body text. */
export function bodyBlock(html: string): string {
  return `<div style="font-size:14px;color:#555;line-height:1.6;">${html}</div>`;
}

/** A paragraph inside the body; the last one has no space under it. */
export function paragraph(html: string, last = false): string {
  return `<p style="margin:${last ? "0" : "0 0 12px"};">${html}</p>`;
}

// Someone else's words look the same wherever they are quoted: cream, a gold bar, 6px corners.
const QUOTE_LOOK = `padding:10px 14px;border-left:3px solid ${EMAIL_GOLD};background:#faf7ee;border-radius:6px;`;

/** Someone else's words. `html` is already escaped. The look is one; what differs is how the
 *  quote sits in its email: "inline" follows a sentence in a notification, "block" stands as
 *  its own paragraph and keeps the writer's line breaks (a comment left on a shared link). */
export function quoteBlock(html: string, placement: "inline" | "block"): string {
  return placement === "inline"
    ? `<div style="margin:12px 0 8px;${QUOTE_LOOK}font-size:14px;color:#333;line-height:1.5;">${html}</div>`
    : `<blockquote style="margin:0 0 16px;${QUOTE_LOOK}white-space:pre-wrap;">${html}</blockquote>`;
}

/** "Unsubscribe · Manage preferences": the standard pair in every member email. */
export function unsubLinks(unsubUrl: string, labels: { unsub: string; manage: string }): string {
  return `<a href="${unsubUrl}" style="color:${EMAIL_GOLD};text-decoration:underline;">${labels.unsub}</a> · <a href="https://wrotate.com/open" style="color:#999;text-decoration:underline;">${labels.manage}</a>`;
}

// ── A document composed elsewhere (a broadcast) ─────────────────────────────
// A broadcast's HTML is written in the Admin composer (or by run-campaign) and stored without
// a footer; the footer is added per recipient at send time, with that recipient's signed link.

// The end of a document whose last thing is the card: the card's table, the page's cell, row
// and table, then </body>. Only the white 480px card qualifies.
const CARD_END = /\s*<\/table>\s*<\/td>\s*<\/tr>\s*<\/table>\s*<\/body>/g;
const CARD_MARK = "max-width:480px;background:#ffffff;";

/** `html` with footerRow(footerHtml) added as the last row of its card, or null when the
 *  document does not end in the card (a hand-written or partial one). */
export function withCardFooter(html: string, footerHtml: string): string | null {
  if (!html.includes(CARD_MARK)) return null;
  const ends = [...html.matchAll(CARD_END)];
  if (!ends.length) return null;
  const at = ends[ends.length - 1].index!;
  return `${html.slice(0, at)}\n${footerRow(footerHtml)}${html.slice(at)}`;
}

/** The fallback for a document with no card to put the footer in: small print that carries
 *  its own page background, gutter and width, so it is right wherever it lands. */
export function standaloneFooter(html: string): string {
  return `<table width="100%" cellpadding="0" cellspacing="0" style="background:${PAGE_BG};font-family:${FONT};">` +
    `<tr><td align="center" style="padding:0 20px 40px;">` +
    `<table width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;">` +
    `<tr><td align="center" style="${SMALL_PRINT}">` +
    html +
    `</td></tr></table></td></tr></table>`;
}

/** `html` with its <html> tag declaring `lang`. A document with no <html> tag is returned as is. */
export function declareLang(html: string, lang: string): string {
  return html.replace(/<html(?:\s[^>]*)?>/i, `<html lang="${lang}">`);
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
