// The shell's pieces, one at a time. What each sender's whole email looks like is
// pinned byte for byte in email-golden.test.ts.
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert";
import {
  bodyBlock, contentRow, ctaRow, declareLang, EMAIL_GOLD, emailDocument, fieldRow, fieldTable, footerRow, headerRow,
  headingBlock, paragraph, quoteBlock, standaloneFooter, unsubLinks, withCardFooter,
} from "./email-shell.ts";

Deno.test("emailDocument: the language is always declared; English when none is given", () => {
  assertStringIncludes(emailDocument([]), `<!DOCTYPE html>\n<html lang="en">\n<head>`);
  assertStringIncludes(emailDocument([], "en"), `\n<html lang="en">\n`);
  assertStringIncludes(emailDocument([], "tr"), `\n<html lang="tr">\n`);
});

Deno.test("emailDocument: no <title>, nothing before the doctype", () => {
  assert(!emailDocument([]).includes("<title>"));
  assert(emailDocument([]).startsWith("<!DOCTYPE html>"));
  assertStringIncludes(emailDocument([]), `<meta name="viewport" content="width=device-width,initial-scale=1"></head>`);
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

Deno.test("bodyBlock: 14px at line-height 1.6, the one value", () => {
  assertEquals(bodyBlock("x"), `<div style="font-size:14px;color:#555;line-height:1.6;">x</div>`);
});

Deno.test("headingBlock and paragraph", () => {
  assertEquals(headingBlock("Hi"), `<div style="font-size:17px;font-weight:700;color:#1a1a1a;margin-bottom:8px;">Hi</div>`);
  assertEquals(paragraph("a"), `<p style="margin:0 0 12px;">a</p>`);
  assertEquals(paragraph("a", true), `<p style="margin:0;">a</p>`);
});

Deno.test("quoteBlock: one look (cream, gold bar, 6px) in both placements", () => {
  const look = "padding:10px 14px;border-left:3px solid #87661a;background:#faf7ee;border-radius:6px;";
  assertEquals(quoteBlock("q", "inline"), `<div style="margin:12px 0 8px;${look}font-size:14px;color:#333;line-height:1.5;">q</div>`);
  assertEquals(quoteBlock("q", "block"), `<blockquote style="margin:0 0 16px;${look}white-space:pre-wrap;">q</blockquote>`);
});

Deno.test("ctaRow: the button and nothing else, no source comment in the email", () => {
  assertEquals(
    ctaRow("https://wrotate.com/open", "Open WRotate"),
    `        <tr><td style="padding:4px 28px 28px;">\n          <a href="https://wrotate.com/open" style="display:inline-block;background:#87661a;color:#fff;font-size:13px;font-weight:600;padding:10px 24px;border-radius:8px;text-decoration:none;">Open WRotate</a>\n        </td></tr>`,
  );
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

Deno.test("withCardFooter: a footer-less card gets the footer as its last row, as if built with one", () => {
  const rows = [headerRow(), contentRow([bodyBlock("b")]), ctaRow("https://wrotate.com/open", "Open")];
  assertEquals(withCardFooter(emailDocument(rows, "es"), "f"), emailDocument([...rows, footerRow("f")], "es"));
});

Deno.test("withCardFooter: whitespace between the closing tags does not matter", () => {
  const doc = emailDocument([headerRow()]);
  const loose = doc.replace("\n      </table>\n    </td></tr>\n  </table>\n</body>", "\n        \n      </table></td>\n</tr></table>\n\n</body>");
  assert(loose !== doc);
  const out = withCardFooter(loose, "f")!;
  assertStringIncludes(out, `</td></tr>\n${footerRow("f")}\n        \n      </table></td>`);
  assertEquals(out.split("border-top:1px solid #eee;").length, 2);
});

Deno.test("withCardFooter: null when the document does not end in the card", () => {
  assertEquals(withCardFooter("<html><body><div>x</div></body></html>", "f"), null);
  assertEquals(withCardFooter("<div>fragment</div>", "f"), null);
  // tables, but not the white 480px card
  assertEquals(withCardFooter("<html><body><table><tr><td><table><tr><td>x</td></tr></table></td></tr></table></body></html>", "f"), null);
  // the card, but something follows it
  assertEquals(withCardFooter(emailDocument([headerRow()]).replace("</body>", "<p>after</p></body>"), "f"), null);
});

Deno.test("declareLang: sets or replaces the language on <html>; a fragment is left alone", () => {
  assertEquals(declareLang("<!DOCTYPE html>\n<html>\n<head>", "es"), `<!DOCTYPE html>\n<html lang="es">\n<head>`);
  assertEquals(declareLang(`<html lang="en"><body>`, "tr"), `<html lang="tr"><body>`);
  assertEquals(declareLang(emailDocument([], "en"), "de"), emailDocument([], "de"));
  assertEquals(declareLang("<div>fragment</div>", "es"), "<div>fragment</div>");
});

Deno.test("admin table: label and value cells, extra style appended", () => {
  assertEquals(fieldRow("Name", "Ada"), `<tr><td style="padding:8px 0;font-weight:600;color:#888;">Name</td><td style="padding:8px 0;">Ada</td></tr>`);
  assertEquals(fieldRow("N", "1", "width:110px;", "color:#87661a;"), `<tr><td style="padding:8px 0;font-weight:600;color:#888;width:110px;">N</td><td style="padding:8px 0;color:#87661a;">1</td></tr>`);
  assertEquals(fieldTable(["R"]), [`<table style="width:100%;border-collapse:collapse;font-size:14px;color:#333;">`, "  R", "</table>"]);
});
