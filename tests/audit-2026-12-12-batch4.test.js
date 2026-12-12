// Guards the fourth round of 2026-12-12 audit fixes
// (audit-results/2026-12-12-SUMMARY.md rows 6, 17, 20).
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(root, ...p), 'utf8');
const html = read('index.html');
const sqlFiles = readdirSync(join(root, 'sql')).filter(f => /^\d{4}-\d{2}-\d{2}-.*\.sql$/.test(f)).sort();   // dated files only: schema.sql is an old snapshot

describe('a push publishes only tested code (row 6)', () => {
  it('the deploy job waits for the test job', () => {
    const pages = read('.github', 'workflows', 'pages.yml');
    expect(pages).toMatch(/test:\n\s+uses: \.\/\.github\/workflows\/test\.yml/);
    expect(pages).toMatch(/deploy:\n\s+needs: test/);
    const tests = read('.github', 'workflows', 'test.yml');
    expect(tests).toContain('workflow_call:');
    expect(tests).not.toMatch(/on:\n\s+push:/);   // or every push would run them twice
  });
  it('the commit hook never stages the working copy of the page', () => {
    const hook = read('scripts', 'git-hooks', 'pre-commit');
    expect(hook).not.toMatch(/^\s*git add/m);
    expect(hook).toContain('git diff --cached --name-only');
    expect(hook).toContain('git update-index --cacheinfo');
  });
});

describe('owner-only watch columns stay owner-only (row 17)', () => {
  const PRIVATE = ['notes', 'nickname', 'next_service', 'insurance_cost', 'past_reason', 'past_date', 'sold_price'];
  const ADDED_IN = ['2026-12-11-watch-notes.sql', '2026-12-11-watch-nickname.sql',
    '2026-12-12-watch-service-insurance-cost.sql', '2026-12-12-past-watches.sql'];
  // A column on `watches` is readable by another member only through a column
  // grant, so the rule is: no SQL file grants one of these.
  it('no SQL file grants SELECT on them to anon or authenticated', () => {
    for (const f of sqlFiles) {
      const grants = read('sql', f).match(/GRANT\s+SELECT\s*\(([^)]*)\)\s+ON\s+(public\.)?watches\s+TO[^;]*;/gi) || [];
      for (const g of grants) {
        if (!/\b(anon|authenticated)\b/i.test(g.split(/\bTO\b/i)[1])) continue;
        const cols = g.match(/\(([^)]*)\)/)[1].split(',').map(c => c.trim().toLowerCase());
        for (const c of PRIVATE) expect(cols, `${f} grants ${c}`).not.toContain(c);
      }
    }
  });
  it('the files that added them grant nothing but is_past', () => {
    for (const f of ADDED_IN) {
      const grants = read('sql', f).match(/GRANT\s+SELECT\s*\([^)]*\)\s+ON\s+(public\.)?watches[^;]*;/gi) || [];
      for (const g of grants) expect(g.match(/\(([^)]*)\)/)[1].trim(), f).toBe('is_past');
    }
  });
  it('the live checks ask for each of them, and the feed check reads the path members use', () => {
    const friend = read('e2e', 'watch-privacy-uat.int.spec.js');
    for (const c of PRIVATE) expect(friend, c).toContain(`'${c}'`);
    const feed = read('e2e', 'feed-watch-display.int.spec.js');
    expect(feed).toContain("/rpc/feed_page");
    for (const c of PRIVATE) expect(feed, c).toContain(`'${c}'`);
  });
});

describe('Past watches are left out everywhere the server lists watches (row 17)', () => {
  const FUNCS = ['wear_reminder_targets', 'measure_reminder_targets', 'remeasure_d7_eligible',
    'remeasure_step_eligible', 'model_owners', 'brand_cards', 'brand_page', 'browse_watch_models',
    'model_brands', 'model_stats', 'value_digest_targets', 'fun_fact_vars'];
  // The newest file that defines a function is what is live, so a later rewrite
  // that drops the filter fails here.
  const latestBody = (fn) => {
    const re = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\(`, 'i');
    for (const f of [...sqlFiles].reverse()) {
      const s = read('sql', f);
      const m = re.exec(s);
      if (!m) continue;
      const rest = s.slice(m.index);
      const tag = (rest.match(/AS\s+(\$[a-z_]*\$)/i) || [])[1];
      const start = rest.indexOf(tag) + tag.length;
      return { file: f, body: rest.slice(start, rest.indexOf(tag, start)) };
    }
    return null;
  };
  for (const fn of FUNCS) {
    it(`${fn} filters is_past`, () => {
      const d = latestBody(fn);
      expect(d, fn).toBeTruthy();
      expect(d.body, `${fn} in ${d.file}`).toMatch(/not\s+(\w+\.)?is_past/i);
    });
  }
  it('the reminder selectors kept their other rules', () => {
    for (const fn of ['wear_reminder_targets', 'measure_reminder_targets']) {
      const { body } = latestBody(fn);
      expect(body, fn).toContain('valid_timezones');
      expect(body, fn).toContain('internal_accounts');
    }
    expect(latestBody('wear_reminder_targets').body).toContain('push_auth_status');
  });
});

describe('keyboard and labels (row 20)', () => {
  it('the feed card menu closes on Escape and says what it is', () => {
    const i = html.indexOf('function toggleFeedMenu(');
    const fn = html.slice(i, html.indexOf('\nfunction ', i + 10));
    expect(fn).toMatch(/e\.key !== 'Escape'/);
    expect(fn).toContain("setAttribute('aria-expanded', 'true')");
    expect(html).toContain('title="Post options" aria-label="Post options" aria-haspopup="menu"');
    expect(html).not.toMatch(/toggleFeedMenu\('\$\{item\.id\}'\)" title="Edit post"/);
  });
  it('the photo viewer is a dialog that takes and returns focus', () => {
    expect(html).toContain("_viewerOverlay.setAttribute('role', 'dialog')");
    expect(html).toMatch(/_viewerOpener = document\.activeElement;/);
    expect(html).toContain('onclick="viewerJump(${i})" tabindex="-1" aria-hidden="true"');
  });
  it('the badge wall and badge detail are dialogs in the close map', () => {
    expect(html).toMatch(/id="badge-wall-modal" class="overlay hidden" role="dialog"/);
    expect(html).toMatch(/id="badge-detail-modal" class="overlay hidden" role="dialog"/);
    expect(html).toMatch(/'badge-wall-modal':\s+closeBadgeWall/);
    expect(html).toMatch(/'badge-detail-modal':\s+closeBadgeDetail/);
  });
  it('the details chip goes through the dictionary', () => {
    expect(html).toContain("${tx('＋ details')}</button>");
    for (const l of ['de', 'es', 'fr', 'it', 'pt', 'tr']) {
      const d = JSON.parse(read('i18n', `${l}.json`));
      for (const k of ['＋ details', 'Post options', 'Badges']) expect(d[k], `${l}: ${k}`).toBeTruthy();
    }
  });
});

describe('housekeeping (row 20)', () => {
  it('identify-watch ends every Claude call before the gateway cuts it off', () => {
    const src = read('supabase', 'functions', 'identify-watch', 'index.ts');
    const calls = src.match(/fetch\("https:\/\/api\.anthropic\.com\/v1\/messages", \{[^}]*?method: "POST",\s*\n\s*signal: claudeSignal\(\),/g) || [];
    expect(calls.length).toBe((src.match(/api\.anthropic\.com\/v1\/messages/g) || []).length);
    expect(src).toContain('That took too long — please try again.');
  });
  it('the dev server does not log every request, and tests never serve the repo root', () => {
    expect(read('scripts', 'dev-site.mjs')).toMatch(/'--symlinks', '-L'/);
    const pw = read('playwright.config.js');
    expect(pw).toContain("command: 'node scripts/dev-site.mjs'");
    expect(pw).not.toContain('npx serve .');
  });
  it('cron run history is pruned', () => {
    expect(read('sql', '2026-12-12-cron-history-prune.sql')).toMatch(/cron\.schedule\(\s*'prune-cron-history'/);
  });
});

describe('a watch no longer owned (row 20, owner decisions 2026-12-12)', () => {
  it('Accuracy History lists a past watch only when it has readings', () => {
    expect(html).toContain('const _listed = watches.filter(w => !w.pastReason || _measured.has(w.id));');
    expect(html).toContain('buildAccuracyOverview(_listed, _msrHistAllRows');
  });
  it('its screen offers no Enhance and no market gain beside the sale result', () => {
    const story = html.slice(html.indexOf('function renderStorySection('), html.indexOf('function renderStorySection(') + 1200);
    expect(story).toMatch(/if \(!hasContent && _pastW\)/);
    const value = html.slice(html.indexOf('function renderValueSection('), html.indexOf('function renderValueSection(') + 900);
    expect(value).toMatch(/classList\.toggle\('hidden', !!\(w && w\.pastReason\)\)/);
  });
  it('the fun-fact email never features one', () => {
    const src = read('supabase', 'functions', 'run-campaign', 'index.ts');
    expect(src).toMatch(/select\("brand, name, ref, created_at"\)\.eq\("user_id", uid\)\s*\.eq\("is_past", false\)/);
  });
  // Decision: a badge is about what was ever owned, so the collection-size and
  // brand badges keep counting the full list. Only Full Audit (measure every
  // watch you own) is about today's collection.
  it('collection badges count every watch ever owned', () => {
    expect(html).toMatch(/wCount = watches\.length/);
  });
});

describe('row 20, the remaining small items (2026-12-12)', () => {
  const css = read('design-system.css');
  it('B10: a model Google knows nothing about is not searched again for 30 days', () => {
    const src = read('supabase', 'functions', 'identify-watch', 'index.ts');
    expect(src).toContain('factMissFresh(miss?.missed_at, Date.now())');
    expect(src).toMatch(/from\("watch_fact_misses"\)\s*\.upsert\(/);
    const sql = read('sql', '2026-12-12-watch-fact-misses.sql');
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY');
    expect(sql).toMatch(/GRANT SELECT, INSERT, UPDATE ON public\.watch_fact_misses TO service_role/);
    expect(sql).not.toMatch(/TO (anon|authenticated)/);
  });
  it('L6: a year link that fails to load says so', () => {
    const i = html.indexOf('function loadYearRecap(');
    expect(html.slice(i, i + 1900)).toContain(`toast("Couldn't load your year. Try again.", 'error')`);
  });
  it('N13: the year story has real Next and Previous controls and holds the count-up announcement', () => {
    expect(html).toContain('<button type="button" class="btn-plain sr-only" onclick="yearRecapGo(-1)">Previous slide</button>');
    expect(html).toContain('<button type="button" class="btn-plain sr-only" onclick="yearRecapNext()">Next slide</button>');
    expect(css).toMatch(/\.sr-only \{[^}]*clip-path: inset\(50%\)/);
    const i = html.indexOf('function yearRecapCountUp(');
    const fn = html.slice(i, i + 1100);
    expect(fn).toContain("root.setAttribute('aria-busy', 'true')");
    expect(fn).toContain("root.removeAttribute('aria-busy')");
  });
  it('N8: Stats cannot be pushed sideways by a long month name or a long label', () => {
    expect(html).toMatch(/\.yir-header \{[^}]*flex-wrap: wrap/);
    expect(html).toContain('.stats-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }');
  });
  it('N15: Sort says its current choice, Notes keeps its privacy line, a past date is a real one', () => {
    expect(html).toContain('role="menuitemradio" aria-checked="${k === collGridSort}"');
    expect(html).toContain('<div class="caption u-mt-1">Only you see this</div>');
    expect(html).toContain("document.getElementById('past-date').max = todayStr();");
    expect(html).toContain('toast("That date is in the future", \'error\')');
    expect(html).toContain('toast("That date is before you bought the watch", \'error\')');
  });
  it('the new lines are translated in every language', () => {
    for (const l of ['de', 'es', 'fr', 'it', 'pt', 'tr']) {
      const d = JSON.parse(read('i18n', `${l}.json`));
      for (const k of ['Only you see this', 'That date is in the future', 'That date is before you bought the watch',
        'Previous slide', 'Next slide', "Couldn't load your year. Try again."]) expect(d[k], `${l}: ${k}`).toBeTruthy();
    }
  });
  it('old email events keep only the four timestamps the admin stats read', () => {
    const sql = read('sql', '2026-12-12-email-events-raw-trim.sql');
    for (const k of ["'open'", "'delivery'", "'mail'", "'created_at'"]) expect(sql).toContain(k);
    expect(sql).toMatch(/event_type IN \('sent', 'delivered', 'opened'\)/);   // never bounce / complaint
    expect(sql).toContain("interval '90 days'");
  });
});
