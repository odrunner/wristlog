import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

// Weekly report 2026-12-06, items 1 to 12: the wiring that the pure tests and
// the browser tests (e2e/year-recap.mock.spec.js) do not reach.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const idx = read('index.html');
const sql = read('sql/2026-12-09-account-files-and-year-share.sql');
const del = read('supabase/functions/delete-user/index.ts');

describe('account deletion removes the member\'s files', () => {
  it('delete-user lists and removes the files BEFORE it deletes the auth user', () => {
    const list = del.indexOf("rpc('account_storage_paths'");
    const remove = del.indexOf('.storage.from(batch.bucket).remove(batch.paths)');
    const user = del.indexOf('auth.admin.deleteUser(user.id)');
    expect(list).toBeGreaterThan(0);
    expect(remove).toBeGreaterThan(list);
    expect(user).toBeGreaterThan(remove);
  });

  it('the listing is by the member\'s own paths, in all three buckets, and closed to everyone but the service role', () => {
    for (const p of ["'watches/'", "'logs/'", "'wishlist/'", "'avatars/'"]) expect(sql, p).toContain(p);
    expect(sql).toContain("o.bucket_id = 'receipts' AND o.name LIKE p_uid::text || '/%'");
    expect(sql).toContain("o.bucket_id = 'year-cards'");
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.account_storage_paths(uuid) FROM PUBLIC, anon, authenticated;');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.account_storage_paths(uuid) TO service_role;');
    expect(sql).toMatch(/SECURITY DEFINER SET search_path = ''/);
    // Not by owner_id: a third of the older objects carry none.
    expect(sql.split('AS $$')[1].split('$$')[0]).not.toContain('owner_id');
  });

  it('every folder the page uploads a member file into is one the listing covers', () => {
    const folders = new Set([...idx.matchAll(/upload(?:Image|Video)\([^,]+, `([a-z-]+)\/\$\{currentUser\.id\}/g)].map((m) => m[1]));
    expect([...folders].sort()).toEqual(['avatars', 'logs', 'watches', 'wishlist']);
  });
});

describe('year share link', () => {
  it('a token is 32 hex characters, never from Math.random, and the table holds it to that', () => {
    const fn = /function newShareToken\(\) \{[\s\S]*?\n\}/.exec(idx)[0];
    expect(fn).toContain('crypto.getRandomValues(new Uint8Array(16))');
    expect(fn).not.toContain('Math.random');
    expect(idx).toContain('const token = newShareToken();');
    expect(sql).toContain("CHECK (token ~ '^[0-9a-f]{32}$')");
  });

  it('the member may delete their own picture (the same rule as the other three policies)', () => {
    const policy = /CREATE POLICY year_cards_owner_delete[\s\S]*?;/.exec(sql)[0];
    expect(policy).toContain('FOR DELETE TO authenticated');
    expect(policy).toContain("objects.name = s.token || '.jpg'");
    expect(policy).toContain('s.user_id = (SELECT auth.uid())');
  });

  it('Stop sharing removes the picture before the row', () => {
    const fn = /async function stopYearRecapShare\(\) \{[\s\S]*?\n\}/.exec(idx)[0];
    expect(fn.indexOf("storage.from('year-cards').remove(")).toBeGreaterThan(0);
    expect(fn.indexOf(".delete().eq('user_id', uid)")).toBeGreaterThan(fn.indexOf("storage.from('year-cards').remove("));
  });
});

describe('share pages carry their own source', () => {
  for (const [fn, tag] of [['share-recap', 'share_recap'], ['share-post', 'share_post'], ['share-collection', 'share_collection']]) {
    it(`${fn}: no untagged link to the site is left in the page body`, () => {
      const lib = read(`supabase/functions/${fn}/lib.ts`);
      expect(lib).not.toMatch(/href="https:\/\/wrotate\.com\/(open)?"/);
      expect(lib).toContain(`utm_source=${tag}`);
    });
  }
});

// Item 30: a trigger secret is never compared with === (the time it takes
// tells how many leading characters were right). Every function that reads
// the header goes through _shared/trigger-auth.ts.
describe('trigger secrets are compared in constant time', () => {
  it('no edge function compares the x-campaign-secret header with ===', async () => {
    const { readdirSync, existsSync } = await import('fs');
    const dir = join(root, 'supabase/functions');
    const offenders = [];
    for (const name of readdirSync(dir)) {
      const f = join(dir, name, 'index.ts');
      if (!existsSync(f)) continue;
      const src = readFileSync(f, 'utf8');
      if (!src.includes('x-campaign-secret')) continue;
      if (/get\("x-campaign-secret"\)[^;\n]*\s*[!=]==/.test(src) || /[!=]==\s*(cronSecret|triggerSecret|expectedSecret)\b/.test(src)) offenders.push(name);
      if (!/timingSafeEqual|triggerSecretOk|dataSecretOk/.test(src)) offenders.push(name + ' (no constant-time helper)');
    }
    expect(offenders).toEqual([]);
  });
});

// Item 31: the pages the edge functions serve carry their own security headers
// (api.wrotate.com is not behind Cloudflare's edge rules).
describe('edge-function pages send security headers', () => {
  it('every function that answers with text/html spreads PAGE_SECURITY_HEADERS into it', async () => {
    const { readdirSync, existsSync } = await import('fs');
    const dir = join(root, 'supabase/functions');
    const served = [], bare = [];
    for (const name of readdirSync(dir)) {
      const f = join(dir, name, 'index.ts');
      if (!existsSync(f)) continue;
      const src = readFileSync(f, 'utf8');
      const all = (src.match(/"Content-Type": "text\/html; charset=utf-8"/g) || []).length;
      if (!all) continue;
      served.push(name);
      const ok = (src.match(/\.\.\.PAGE_SECURITY_HEADERS, "Content-Type": "text\/html; charset=utf-8"/g) || []).length;
      if (ok !== all) bare.push(name);
    }
    expect(served.sort()).toEqual(['email-unsubscribe', 'share-collection', 'share-post', 'share-recap', 'share-watches', 'share-wishlist']);
    expect(bare).toEqual([]);
  });
  it('the policy allows nothing from outside but https images', () => {
    const h = read('supabase/functions/_shared/page-headers.ts');
    expect(h).toContain(`"default-src 'none'"`);
    expect(h).toContain(`"frame-ancestors 'none'"`);
    expect(h).not.toMatch(/script-src[^"]*https?:/);
  });
});
