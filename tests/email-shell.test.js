import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

// Every email's card comes from supabase/functions/_shared/email-shell.ts (since 2026-12-05).
// What the emails look like, byte for byte, is pinned by the Deno golden test beside it; this
// file keeps the structure true: nobody types the card again, and the rules around it hold.

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const FN = join(root, 'supabase/functions');
const read = (f) => readFileSync(join(FN, f), 'utf8');
const dirs = readdirSync(FN, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
const sources = dirs.flatMap((d) => readdirSync(join(FN, d)).filter((f) => f.endsWith('.ts') && !f.includes('.test.') && !f.startsWith('email-golden')).map((f) => `${d}/${f}`));
const shell = read('_shared/email-shell.ts');
const SENDERS = ['send-email', 'run-campaign', 'send-wear-reminders', 'send-measure-reminders', 'send-broadcast', 'feedback-to-github', 'new-user-alert', 'report-notify'];

describe('one email shell', () => {
  it('the card, the gold button and the unsubscribe pair are written in the shell only', () => {
    expect(sources.length).toBeGreaterThan(60);
    for (const f of sources.filter((f) => f !== '_shared/email-shell.ts')) {
      const src = read(f).replace(/^\s*\/\/.*$/gm, '');   // comments may describe the card
      for (const typed of ['max-width:480px', 'padding:10px 24px;border-radius:8px', 'wrotate.com/icon.svg" alt="WRotate" width="40"', 'text-decoration:underline;">']) {
        expect(`${f}: ${src.includes(typed) ? typed : ''}`).toBe(`${f}: `);
      }
    }
  });
  it('each sender builds its email from the shell', () => {
    for (const fn of SENDERS) expect(read(`${fn}/lib.ts`), fn).toMatch(/from "\.\.\/_shared\/email-shell\.ts"/);
    expect(read('_shared/share-comments-lib.ts')).toMatch(/from "\.\/email-shell\.ts"/);
  });
  it('the shell is pure and carries literal colours: no CSS variable, no transport, the web gold', () => {
    expect(shell).not.toContain('var(--');
    expect(shell).not.toMatch(/^import /m);
    expect(shell).toContain('export const EMAIL_GOLD = "#87661a";');
    for (const f of sources) expect(`${f}: ${/#b8941f/i.test(read(f))}`).toBe(`${f}: false`);
  });
  it('no sender reaches past the mailer to the transport', () => {
    for (const d of dirs) {
      if (!existsSync(join(FN, d, 'index.ts'))) continue;
      expect(`${d}: ${/from\s+["'][^"']*_shared\/ses\.ts/.test(read(`${d}/index.ts`))}`).toBe(`${d}: false`);
    }
  });
  it('every link the shell and the senders write to the site goes to /open, or to one screen through /p/go/', () => {
    for (const f of ['_shared/email-shell.ts', '_shared/share-comments-lib.ts', ...SENDERS.map((s) => `${s}/lib.ts`)]) {
      const links = [...read(f).matchAll(/(?:href="|ctaRow\(["`])https:\/\/wrotate\.com([^"`?$]*)/g)].map((m) => m[1] || '/');
      for (const l of links) expect(`${f}: ${l === '/open' || l === '/p/go/' ? '' : l}`).toBe(`${f}: `);
      if (f.endsWith('email-shell.ts')) expect(links.length).toBe(1);
    }
  });
  it('the shell has one way to do each thing: no per-sender switches left', () => {
    expect(shell).toMatch(/export function emailDocument\(rows: string\[\], lang = "en"\): string/);
    expect(shell).toMatch(/export function bodyBlock\(html: string\): string/);
    expect(shell).toMatch(/export function ctaRow\(href: string, label: string\): string/);
    for (const gone of ['leadingNewline', '<title>', '<!--', '1.55', '#f9f7f1', 'border-radius:4px']) expect(`${gone}: ${shell.includes(gone)}`).toBe(`${gone}: false`);
    // the one distinction kept on purpose: admin mail is darker than member mail
    expect(shell).toContain('export const ADMIN_TEXT = "#333";');
    expect(shell).toContain('export const ADMIN_LABEL = "#888";');
  });
  it('every member email declares its language: each builder hands the shell the recipient\'s', () => {
    for (const f of ['send-email/lib.ts', 'run-campaign/lib.ts', 'send-wear-reminders/lib.ts', 'send-measure-reminders/lib.ts', '_shared/share-comments-lib.ts']) {
      expect(read(f), f).toMatch(/\n  \], lang\);/);
    }
    // a broadcast is composed elsewhere, so send-broadcast declares it on the finished document
    expect(read('send-broadcast/lib.ts')).toMatch(/declareLang\(html, lang\)/);
  });
  it('the broadcast composer ends its document with the card, where send-broadcast puts the footer', () => {
    const page = readFileSync(join(root, 'index.html'), 'utf8');
    const a = page.indexOf('\nfunction buildBroadcastEmailHtml(');
    const fn = page.slice(a, page.indexOf('\n}\n', a));
    // the card send-broadcast looks for (CARD_MARK in the shell) …
    const mark = shell.match(/const CARD_MARK = "([^"]+)";/)[1];
    expect(fn).toContain(`<table width="100%" style="${mark}`);
    // … and the footer row, in the preview, is the last thing in it; queued without it, the card still closes the document
    expect(fn).toMatch(/\$\{footerHtml \? `<tr><td style="padding:16px 28px;border-top:1px solid #eee;">\n\s*<div style="font-size:11px;color:#999;line-height:1\.5;">\$\{footerHtml\}<\/div>\n\s*<\/td><\/tr>` : ''\}\n\s*<\/table>\n\s*<\/td><\/tr>\n\s*<\/table>\n<\/body>\n<\/html>`;/);
    // the preview's two links are the shell's
    const links = shell.match(/return `(<a href="\$\{unsubUrl\}"[^`]+)`;/)[1]
      .replace('${unsubUrl}', 'https://wrotate.com/open').replace('${EMAIL_GOLD}', '#87661a').replace('${labels.unsub}', 'Unsubscribe').replace('${labels.manage}', 'Manage preferences');
    expect(page).toContain(`const BROADCAST_PREVIEW_FOOTER = '${links}';`);
  });
  it('the fun-fact card in a broadcast has the quote look: cream, gold bar, 6px corners', () => {
    const page = readFileSync(join(root, 'index.html'), 'utf8');
    expect(page).toContain(`const FUNFACT_CARD_HTML = '<div style="background:#faf7ee;border:1px solid #e8dcc0;border-left:3px solid #87661a;border-radius:6px;padding:14px 16px;`);
    expect(shell).toContain('border-left:3px solid ${EMAIL_GOLD};background:#faf7ee;border-radius:6px;');
  });
  it('the golden capture exists and covers every language', () => {
    const golden = JSON.parse(read('_shared/email-golden.json'));
    const names = Object.keys(golden.hashes);
    expect(names.length).toBeGreaterThanOrEqual(174);
    for (const lang of ['en', 'es', 'it', 'fr', 'tr', 'de', 'pt']) expect(names.filter((n) => n.endsWith('/' + lang)).length).toBeGreaterThanOrEqual(24);
  });
});
