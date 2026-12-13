import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

// A private profile's follower list is for its approved followers (2026-12-13).
// The live rule is not in the repo, so this pins the file that set it.
describe('follows: a private profile\'s follower list', () => {
  const sql = fs.readFileSync('sql/2026-12-13-follows-private-lists.sql', 'utf8');
  const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  const policy = code.slice(code.indexOf('CREATE POLICY follows_select'));

  it('the read rule is for signed-in members and is no longer "every row"', () => {
    expect(policy).toMatch(/FOR SELECT TO authenticated/);
    expect(policy).not.toMatch(/USING \(\s*true\s*\)/i);
  });
  it('own rows, or a followed profile the caller may see', () => {
    expect(policy).toMatch(/follower_id = \(SELECT auth\.uid\(\)\)/);
    expect(policy).toMatch(/following_id = \(SELECT auth\.uid\(\)\)/);
    expect(policy).toMatch(/public\.follow_list_visible\(following_id\)/);
    expect(policy).not.toMatch(/follow_list_visible\(follower_id\)/);
  });
  it('"may see" is the profile screen\'s own test: public, or the caller follows it, or it is theirs', () => {
    const fn = code.slice(code.indexOf('FUNCTION public.follow_list_visible'), code.indexOf('FUNCTION public.follow_counts'));
    expect(fn).toMatch(/SECURITY DEFINER SET search_path = public/);
    expect(fn).toMatch(/NOT IN \('private', 'followers', 'friends_only'\)/);
    expect(fn).toMatch(/f\.follower_id = \(SELECT auth\.uid\(\)\) AND f\.following_id = p_owner/);
    expect(fn).toMatch(/p_owner = \(SELECT auth\.uid\(\)\)/);
  });
  it('the counts are refused to a caller who may not see the profile, and to logged-out callers', () => {
    const fn = code.slice(code.indexOf('FUNCTION public.follow_counts'), code.indexOf('DROP POLICY'));
    expect(fn).toMatch(/auth\.uid\(\)\) IS NOT NULL AND public\.follow_list_visible\(p_user\)/);
    expect(code).toMatch(/REVOKE ALL ON FUNCTION public\.follow_counts\(uuid\) FROM PUBLIC, anon;/);
    expect(code).toMatch(/REVOKE ALL ON FUNCTION public\.follow_list_visible\(uuid\) FROM PUBLIC, anon;/);
    expect(code).toMatch(/GRANT EXECUTE ON FUNCTION public\.follow_counts\(uuid\) TO authenticated;/);
    expect(code).toMatch(/GRANT EXECUTE ON FUNCTION public\.follow_list_visible\(uuid\) TO authenticated;/);
  });
});
