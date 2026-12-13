// feed_watch_display names a watch on a feed card. It runs as its owner (it must
// read watches the caller cannot), so nothing but its own text keeps it to
// signed-in callers and to posts the caller may read. From 2026-08-23 to
// 2026-12-13 a drop + re-create had left it open to logged-out callers, and it
// named any watch with a followers-only or friends-only post to anyone.
// The newest SQL file that defines it is what is live.
import { describe, test, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const sqlDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'sql');
const files = readdirSync(sqlDir)
  .filter((f) => /^\d{4}-\d{2}-\d{2}-.*\.sql$/.test(f))
  .filter((f) => /FUNCTION public\.feed_watch_display\(/.test(readFileSync(join(sqlDir, f), 'utf8')))
  .sort();
const newest = files[files.length - 1];
const sql = readFileSync(join(sqlDir, newest), 'utf8');
const body = sql.slice(sql.indexOf('AS $$'), sql.indexOf('$$;'));

describe('feed_watch_display stays closed', () => {
  test('the newest definition is the 2026-12-13 one or later', () => {
    expect(newest >= '2026-12-13-feed-watch-display-caller-visibility.sql').toBe(true);
  });
  test('logged-out callers are revoked by name and get nothing from the body', () => {
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.feed_watch_display\(text\[\]\) FROM PUBLIC, anon;/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.feed_watch_display\(text\[\]\) TO authenticated;/);
    expect(sql).not.toMatch(/GRANT EXECUTE ON FUNCTION public\.feed_watch_display\(text\[\]\) TO[^;]*anon/);
    expect(body).toContain('(SELECT auth.uid()) IS NOT NULL');
  });
  test('a post counts only when the caller may read it', () => {
    // Every arm of the logs policy "Others can read shared logs".
    expect(body).toContain('l.moderation_status IS NULL');
    expect(body).toContain("l.visibility = 'public'");
    expect(body).toMatch(/l\.visibility = 'followers' OR l\.visibility IS NULL\)\s+AND EXISTS \(SELECT 1 FROM follows f/);
    expect(body).toMatch(/l\.visibility = 'friends'\s+AND EXISTS \(SELECT 1 FROM friend_requests r/);
    expect(body).toMatch(/l\.club_id IS NOT NULL\s+AND l\.visibility IS DISTINCT FROM 'private'\s+AND EXISTS \(SELECT 1 FROM club_members m/);
    // The old rule: any post that is not private, whoever asks.
    expect(body).not.toMatch(/WHERE l\.watch_id = w\.id\s+AND l\.visibility IS DISTINCT FROM 'private'\s+\)/);
  });
  test('it returns display fields only', () => {
    for (const f of ['price', 'insured_value', 'receipts', 'purchase_date', 'market_price', 'notes', 'nickname', 'sold_price']) {
      expect(body).not.toMatch(new RegExp('w\\.' + f + '\\b'));
    }
  });
});
