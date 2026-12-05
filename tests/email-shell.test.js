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
const SENDERS = ['send-email', 'run-campaign', 'send-wear-reminders', 'send-measure-reminders', 'send-broadcast', 'feedback-to-github', 'new-user-alert'];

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
  it('every link the shell and the senders write to the site goes to /open', () => {
    for (const f of ['_shared/email-shell.ts', '_shared/share-comments-lib.ts', ...SENDERS.map((s) => `${s}/lib.ts`)]) {
      const links = [...read(f).matchAll(/(?:href="|ctaRow\(["`])https:\/\/wrotate\.com([^"`?$]*)/g)].map((m) => m[1] || '/');
      for (const l of links) expect(`${f}: ${l === '/open' ? '' : l}`).toBe(`${f}: `);
      if (f.endsWith('email-shell.ts')) expect(links.length).toBe(1);
    }
  });
  it('the golden capture exists and covers every language', () => {
    const golden = JSON.parse(read('_shared/email-golden.json'));
    const names = Object.keys(golden.hashes);
    expect(names.length).toBeGreaterThanOrEqual(174);
    for (const lang of ['en', 'es', 'it', 'fr', 'tr', 'de', 'pt']) expect(names.filter((n) => n.endsWith('/' + lang)).length).toBeGreaterThanOrEqual(24);
  });
});
