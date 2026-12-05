// The shell's parameters, one at a time. What each sender's whole email looks like is
// pinned byte for byte in email-golden.test.ts.
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert";
import {
  bodyBlock, contentRow, ctaRow, EMAIL_GOLD, emailDocument, fieldRow, fieldTable, footerRow, headerRow,
  headingBlock, paragraph, quoteBlock, standaloneFooter, unsubLinks,
} from "./email-shell.ts";

Deno.test("emailDocument: English and no language leave <html> bare; another language is declared", () => {
  assertStringIncludes(emailDocument([]), "<!DOCTYPE html>\n<html>\n<head>");
  assertStringIncludes(emailDocument([], { lang: "en" }), "\n<html>\n");
  assertStringIncludes(emailDocument([], { lang: "tr" }), `\n<html lang="tr">\n`);
});

Deno.test("emailDocument: title only when given; leading newline only when asked", () => {
  assert(!emailDocument([]).includes("<title>"));
  assertStringIncludes(emailDocument([], { title: "A &amp; B" }), "<title>A &amp; B</title></head>");
  assert(emailDocument([]).startsWith("<!DOCTYPE html>"));
  assert(emailDocument([], { leadingNewline: true }).startsWith("\n<!DOCTYPE html>"));
});

Deno.test("emailDocument: rows sit one per line inside the 480px card", () => {
  const html = emailDocument(["ROW1", "ROW2"]);
  assertStringIncludes(html, `max-width:480px;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08);">\nROW1\nROW2\n      </table>`);
  assert(html.endsWith("</body>\n</html>"));
});

Deno.test("headerRow: the gold title defaults to WRotate", () => {
  assertStringIncludes(headerRow(), `color:${EMAIL_GOLD};letter-spacing:.03em;">WRotate</div>`);
  assertStringIncludes(headerRow("New Feedback"), `">New Feedback</div>`);
  assertEquals(EMAIL_GOLD, "#87661a");
});

Deno.test("contentRow: one block per line", () => {
  assertEquals(contentRow(["A", "B"]), `        <tr><td style="padding:24px 28px;">\n          A\n          B\n        </td></tr>`);
});

Deno.test("bodyBlock: line-height is the sender's (1.6 unless it says 1.55)", () => {
  assertEquals(bodyBlock("x"), `<div style="font-size:14px;color:#555;line-height:1.6;">x</div>`);
  assertEquals(bodyBlock("x", "1.55"), `<div style="font-size:14px;color:#555;line-height:1.55;">x</div>`);
});

Deno.test("headingBlock and paragraph", () => {
  assertEquals(headingBlock("Hi"), `<div style="font-size:15px;font-weight:600;color:#1a1a1a;margin-bottom:8px;">Hi</div>`);
  assertEquals(paragraph("a"), `<p style="margin:0 0 12px;">a</p>`);
  assertEquals(paragraph("a", true), `<p style="margin:0;">a</p>`);
});

Deno.test("quoteBlock: the two looks in use", () => {
  assertStringIncludes(quoteBlock("q", "notification"), "background:#f9f7f1;border-left:3px solid #87661a;border-radius:4px;");
  assert(quoteBlock("q", "notification").startsWith("<div "));
  assertStringIncludes(quoteBlock("q", "shareComment"), "background:#faf7ee;border-radius:6px;white-space:pre-wrap;");
  assert(quoteBlock("q", "shareComment").startsWith("<blockquote "));
});

Deno.test("ctaRow: the button, with the old source comment only where a sender asks for it", () => {
  const plain = ctaRow("https://wrotate.com/open", "Open WRotate");
  assertStringIncludes(plain, `<a href="https://wrotate.com/open" style="display:inline-block;background:#87661a;color:#fff;`);
  assert(!plain.includes("<!--"));
  assertStringIncludes(ctaRow("https://wrotate.com/open", "Open", "utm"), "The utm_* params are kept");
  assertStringIncludes(ctaRow("https://wrotate.com/open", "Open", "matched"), `"/open" is the matched path. -->`);
});

Deno.test("unsubLinks: unsubscribe in gold, manage preferences to /open", () => {
  assertEquals(
    unsubLinks("https://x/u?a=1", { unsub: "Unsubscribe", manage: "Manage preferences" }),
    `<a href="https://x/u?a=1" style="color:#87661a;text-decoration:underline;">Unsubscribe</a> · <a href="https://wrotate.com/open" style="color:#999;text-decoration:underline;">Manage preferences</a>`,
  );
});

Deno.test("footerRow sits in the card; standaloneFooter carries its own page", () => {
  assertStringIncludes(footerRow("f"), `border-top:1px solid #eee;">\n          <div style="font-size:11px;color:#999;line-height:1.5;">f</div>`);
  const s = standaloneFooter("f");
  assert(s.startsWith(`<table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;`));
  assertStringIncludes(s, `style="max-width:480px;"><tr><td align="center" style="font-size:11px;color:#999;line-height:1.5;">f</td></tr></table></td></tr></table>`);
});

Deno.test("admin table: label and value cells, extra style appended", () => {
  assertEquals(fieldRow("Name", "Ada"), `<tr><td style="padding:8px 0;font-weight:600;color:#888;">Name</td><td style="padding:8px 0;">Ada</td></tr>`);
  assertEquals(fieldRow("N", "1", "width:110px;", "color:#87661a;"), `<tr><td style="padding:8px 0;font-weight:600;color:#888;width:110px;">N</td><td style="padding:8px 0;color:#87661a;">1</td></tr>`);
  assertEquals(fieldTable(["R"]), [`<table style="width:100%;border-collapse:collapse;font-size:14px;color:#333;">`, "  R", "</table>"]);
});
