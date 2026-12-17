// Every email, byte for byte, against the capture in email-golden.json (see email-golden-cases.ts).
import { assertEquals } from "jsr:@std/assert";
import { goldenCases, goldenFile } from "./email-golden-cases.ts";
import { LANGS } from "./lang.ts";

const stored = JSON.parse(await Deno.readTextFile(new URL("./email-golden.json", import.meta.url))) as {
  hashes: Record<string, string>; full: Record<string, string>;
};
const now = await goldenFile();

Deno.test("golden: the same set of emails as captured", () => {
  assertEquals(Object.keys(now.hashes).sort(), Object.keys(stored.hashes).sort());
  // every member email in every language, plus the admin mail
  const member = Object.keys(now.hashes).filter((k) => k.endsWith("/en")).length;
  assertEquals(Object.keys(now.hashes).length, member * LANGS.length + 6);
});

for (const [name, html] of Object.entries(now.full)) {
  Deno.test(`golden: ${name} is byte-identical`, () => {
    assertEquals(html, stored.full[name]);
  });
}

for (const lang of LANGS) {
  Deno.test(`golden: every ${lang} email is byte-identical (hash + length)`, () => {
    const mine = Object.entries(now.hashes).filter(([k]) => k.endsWith(`/${lang}`));
    for (const [name, h] of mine) assertEquals(`${name} ${h}`, `${name} ${stored.hashes[name]}`);
  });
}

Deno.test("golden: every button and footer link opens the app (/open, or /p/go/ for one screen), never the bare root", () => {
  for (const [name, html] of Object.entries(goldenCases())) {
    for (const m of html.matchAll(/href="(https:\/\/wrotate\.com[^"]*)"/g)) {
      const ok = m[1].startsWith("https://wrotate.com/open") || m[1].startsWith("https://wrotate.com/p/go/?go=");
      assertEquals(`${name} ${ok}`, `${name} true`);
    }
  }
});

Deno.test("golden: email carries literal colours, never a CSS variable", () => {
  for (const [name, html] of Object.entries(goldenCases())) assertEquals(`${name} ${html.includes("var(--")}`, `${name} false`);
});
