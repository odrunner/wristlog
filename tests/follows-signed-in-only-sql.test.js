import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

// Who follows whom is for signed-in members only (2026-12-13). The live rules
// are not in the repo, so this pins the file that set them.
describe('follows: signed-in members only', () => {
  const sql = fs.readFileSync('sql/2026-12-13-follows-signed-in-only.sql', 'utf8');
  const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  it('removes both read-everything rules that applied to logged-out callers', () => {
    expect(code).toMatch(/DROP POLICY IF EXISTS "Anyone can read follows" ON public\.follows;/);
    expect(code).toMatch(/DROP POLICY IF EXISTS follows_read ON public\.follows;/);
  });
  it('creates no new rule and leaves the table grant alone', () => {
    expect(code).not.toMatch(/CREATE POLICY|REVOKE|GRANT/i);
  });
  it('no later file brings an open read rule back', () => {
    const later = fs.readdirSync('sql').filter((f) => /^\d{4}-\d{2}-\d{2}-.*\.sql$/.test(f) && f > '2026-12-13-follows-signed-in-only.sql');
    for (const f of later) {
      const s = fs.readFileSync('sql/' + f, 'utf8');
      expect(/CREATE POLICY[^;]*ON public\.follows\s+FOR SELECT(?![^;]*TO authenticated)[^;]*USING \(true\)/i.test(s), f).toBe(false);
    }
  });
});
