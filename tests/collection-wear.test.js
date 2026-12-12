import { describe, it, expect } from 'vitest';
import { todayWearFor, wearUndoAllowed, collWearMarkShown, wearDefaultVis } from '../wrotate_test.js';

const T = '2026-12-03';

describe('todayWearFor', () => {
  const logs = [
    { id: 'a', watchId: 'w1', date: '2026-12-02' },
    { id: 'b', watchId: 'w1', date: T },
    { id: 'c', watchId: 'w2', date: T },
    { id: 'n', watchId: null, date: T, useCase: 'no_watch' },
    { id: 'm', watchId: 'w4', date: T, useCase: 'measurement' },
    { id: 'd', watchId: 'w1', date: T },
  ];
  it('returns the last wear of that watch today', () => expect(todayWearFor(logs, 'w1', T).id).toBe('d'));
  it('ignores other watches, other days, no-watch notes and measurement shares', () => {
    expect(todayWearFor(logs, 'w3', T)).toBe(null);
    expect(todayWearFor(logs, null, T)).toBe(null);
    expect(todayWearFor(logs, 'w4', T)).toBe(null);
    expect(todayWearFor(logs, 'w1', '2026-12-01')).toBe(null);
  });
  it('is null-safe', () => {
    expect(todayWearFor(null, 'w1', T)).toBe(null);
    expect(todayWearFor([null], 'w1', T)).toBe(null);
  });
});

describe('wearUndoAllowed', () => {
  it('allows a bare quick log', () => {
    expect(wearUndoAllowed({ useCase: 'unspecified', notes: '' })).toBe(true);
    expect(wearUndoAllowed({ notes: '  ' })).toBe(true);
  });
  it('refuses anything the member put work into', () => {
    expect(wearUndoAllowed({ photoUrl: 'x' })).toBe(false);
    expect(wearUndoAllowed({ notes: 'dinner' })).toBe(false);
    expect(wearUndoAllowed({ useCase: 'work' })).toBe(false);
    expect(wearUndoAllowed({ clubId: 'club-1' })).toBe(false);
    expect(wearUndoAllowed({ strapId: 'strap-1' })).toBe(false);
    expect(wearUndoAllowed(null)).toBe(false);
  });
});

describe('collWearMarkShown', () => {
  const base = { selecting: false, sim: false, view: 'grid' };
  it('shows in the card and gallery views', () => ['grid', 'gallery'].forEach(view => expect(collWearMarkShown({ ...base, view })).toBe(true)));
  it('hides for each blocker', () => {
    expect(collWearMarkShown({ ...base, selecting: true })).toBe(false);
    expect(collWearMarkShown({ ...base, sim: true })).toBe(false);
    expect(collWearMarkShown({ ...base, view: 'compact' })).toBe(false);
    expect(collWearMarkShown({ ...base, view: 'rows' })).toBe(false);
    expect(collWearMarkShown({ ...base, view: 'folders' })).toBe(false);
    expect(collWearMarkShown(null)).toBe(false);
  });
});

// ── Wiring in index.html (the strip and quickLog's contract) ────────────────
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'index.html'), 'utf8');
const fnSrc = (name) => {
  const m = html.match(new RegExp('\\nfunction ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}'));
  return m ? m[0] : '';
};

describe('one-tap wear log wiring', () => {
  it('quickLog returns the new wear id, and null when nothing was logged', () => {
    const q = fnSrc('quickLog');
    expect(q).toMatch(/if \(demoGuard\(\)\) return null;/);
    expect(q).toMatch(/if \(alreadyWorn\) return null;/);
    expect(q).toMatch(/return qId;\n\}$/);
  });
  it('quickLog keeps its plain toast unless asked to stay quiet, and updates the streak', () => {
    const q = fnSrc('quickLog');
    expect(q).toContain("if (!quiet) toast('Wear logged!');");
    expect(q).toContain('updateStreakChip();');
  });
  it('a fun fact that arrives after Undo is not shown', () => {
    expect(fnSrc('quickLog')).toContain('if (factText && logs.some(l => l.id === qId)) toast(factText);');
  });
  it('the strip is a live region with Undo and Add details', () => {
    const m = html.match(/<div id="wear-strip"[^>]*>[\s\S]*?<\/div>/);
    expect(m).not.toBeNull();
    expect(m[0]).toMatch(/role="status"/);
    expect(m[0]).toMatch(/<button[^>]*id="wear-strip-undo"[^>]*onclick="undoWearLog\(\)"[^>]*>Undo<\/button>/);
    expect(m[0]).toMatch(/<button[^>]*onclick="wearStripDetails\(\)"[^>]*>Add details<\/button>/);
  });
  it('the strip stays 6 seconds and hides Undo on a wear someone put work into', () => {
    const s = fnSrc('showWearStrip');
    expect(s).toContain('6000');
    expect(s).toContain('wearUndoAllowed(log)');
  });
  it('Undo removes the wear locally and on the server, with no confirm step', () => {
    const u = fnSrc('undoWearLog');
    expect(u).toContain("queueDelete('logs', id)");
    expect(u).toContain('_dirty.logs.delete(id)');
    expect(u).toContain('wearUndoAllowed(');
    expect(u).not.toContain('Sure?');
  });
  it('a tap on a watch logs once, then only re-shows the strip', () => {
    const t = fnSrc('collWearTap');
    expect(t).toContain('todayWearFor(logs, watchId, todayStr())');
    expect(t).toContain('quickLog(watchId, true)');
  });
  it('Undo is only for a wear logged from a mark in this session', () => {
    expect(fnSrc('collWearTap')).toContain('_wearSessionIds.add(id)');
    expect(fnSrc('showWearStrip')).toContain('_wearSessionIds.has(logId)');
    expect(fnSrc('undoWearLog')).toContain('_wearSessionIds.has(id)');
  });
  it('saving the log editor redraws the marks, not just Track', () => {
    expect(fnSrc('saveEditLog')).toMatch(/clubId: clubId \|\| null \};[\s\S]*refreshWearSurfaces\(\);/);
  });
});

describe('wearDefaultVis', () => {
  it("uses the watch's own privacy when it is the narrower one", () => {
    expect(wearDefaultVis({ watchPrivacy: 'friends' }, 'followers')).toBe('friends');
    expect(wearDefaultVis({ watchPrivacy: 'private' }, 'public')).toBe('private');
    expect(wearDefaultVis({ watchPrivacy: 'followers' }, 'public')).toBe('followers');
    expect(wearDefaultVis({ watchPrivacy: 'public' }, 'public')).toBe('public');
  });
  it("never posts wider than the member's default", () => {
    expect(wearDefaultVis({ watchPrivacy: 'public' }, 'followers')).toBe('followers');
    expect(wearDefaultVis({ watchPrivacy: 'public' }, 'friends')).toBe('friends');
    expect(wearDefaultVis({ watchPrivacy: 'public' }, 'private')).toBe('private');
    expect(wearDefaultVis({ watchPrivacy: 'followers' }, 'private')).toBe('private');
    expect(wearDefaultVis({ watchPrivacy: 'friends_only' }, 'private')).toBe('private');
  });
  it('a watch with a privacy still decides when there is no usable default', () => {
    expect(wearDefaultVis({ watchPrivacy: 'followers' }, undefined)).toBe('followers');
  });
  it('reads the legacy friends_only value as friends', () => {
    expect(wearDefaultVis({ watchPrivacy: 'friends_only' }, 'followers')).toBe('friends');
  });
  it("falls back to the member's default when the watch has none or an unknown one", () => {
    expect(wearDefaultVis({ watchPrivacy: null }, 'followers')).toBe('followers');
    expect(wearDefaultVis({}, 'private')).toBe('private');
    expect(wearDefaultVis(null, 'followers')).toBe('followers');
    expect(wearDefaultVis(undefined, 'friends')).toBe('friends');
    expect(wearDefaultVis({ watchPrivacy: 'nonsense' }, 'followers')).toBe('followers');
  });
});
