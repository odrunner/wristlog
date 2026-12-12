// Guards the no-decision fixes from the 2026-12-12 audit round
// (audit-results/2026-12-12-SUMMARY.md rows 1, 2, 9, 12, 14, 15, 16).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(root, ...p), 'utf8');
const html = read('index.html');
const css = read('design-system.css');
const sql = read('sql', '2026-12-12-audit-fixes.sql');

// The real function text out of the page, so the test runs what members run.
const fnSrc = (name) => {
  const start = html.indexOf(`function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  let depth = 0, i = html.indexOf('{', start);
  for (; i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}' && --depth === 0) break;
  }
  return html.slice(start, i + 1);
};

describe('market price field (B1)', () => {
  const fmtPriceField = new Function(`${fnSrc('fmtPriceField')}; return fmtPriceField;`)();
  const fmtPriceInput = new Function(`${fnSrc('fmtPriceInput')}; return fmtPriceInput;`)();
  const read1 = (v) => parseFloat(String(v).replace(/,/g, ''));   // readPrice's parse

  it('is pre-filled with comma thousands whatever the language', () => {
    expect(fmtPriceField(13500)).toBe('$13,500');
    expect(fmtPriceField(1234567.5)).toBe('$1,234,567.5');
    expect(fmtPriceField(0)).toBe('');
    expect(fmtPriceField(null)).toBe('');
    expect(html).toContain('id="w-mp-display" aria-label="Market price" value="${savedPrice ? fmtPriceField(savedPrice) : \'\'}"');
    expect(html).not.toMatch(/id="w-mp-display"[^>]*fmtMoney\(/);
  });
  it('an edit of the pre-filled value reads back as the same number', () => {
    for (const n of [13500, 950, 1234567, 8250.5]) {
      const el = { value: fmtPriceField(n) };
      fmtPriceInput(el);                       // what one keystroke does
      expect(read1(el.value)).toBe(n);
    }
  });
  it('the old German pre-fill is the case that broke', () => {
    const el = { value: '$13.500' };
    fmtPriceInput(el);
    expect(read1(el.value)).toBe(13.5);        // why the field must never get a localised number
  });
  it('an applied lookup goes into the hidden field as a plain number', () => {
    expect(html).toContain("setPriceInput('w-manual-mp', mid);");
    expect(html).not.toContain("getElementById('w-manual-mp').value = fmtMoney(");
  });
});

describe('watch type pills (B2)', () => {
  it('carry the English tag and are found and read by it, never by their text', () => {
    expect(html).toContain('data-tag="${tag}" onclick="toggleWatchTag(\'${tag}\')">${tag}</button>');
    const toggle = fnSrc('toggleWatchTag'), sel = fnSrc('getSelectedTags');
    expect(toggle).toContain('b.dataset.tag === tag');
    expect(sel).toContain('b.dataset.tag');
    expect(toggle + sel).not.toContain('textContent');
  });
});

describe('saved links (S-2)', () => {
  const safeLinkUrl = new Function(`${fnSrc('safeLinkUrl')}; return safeLinkUrl;`)();
  it('lets only http(s) through', () => {
    expect(safeLinkUrl('https://www.omegawatches.com/x?a=1')).toBe('https://www.omegawatches.com/x?a=1');
    expect(safeLinkUrl('http://example.com')).toBe('http://example.com/');
    for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,<script>1</script>', 'vbscript:x', 'file:///etc/passwd', 'blob:https://x/y', '', null, undefined, 'not a link']) {
      expect(safeLinkUrl(bad), String(bad)).toBe('');
    }
  });
  it('a bare address gets https in front', () => {
    expect(safeLinkUrl('www.rolex.com/watches')).toBe('https://www.rolex.com/watches');
    expect(safeLinkUrl('tudorwatch.com')).toBe('https://tudorwatch.com/');
  });
  it('both places that link a watch or wishlist address use it', () => {
    expect(html).not.toContain('href="${escHtml(w.url)}"');
    expect(html).toContain('const wlHref = safeLinkUrl(w.url);');
    expect(html).toContain('const wpmHref = safeLinkUrl(w.url);');
  });
  it('the tables refuse a script address too', () => {
    expect(sql).toMatch(/ALTER TABLE public\.watches\s+ADD CONSTRAINT watches_url_no_script/);
    expect(sql).toMatch(/ALTER TABLE public\.wishlist ADD CONSTRAINT wishlist_url_no_script/);
  });
});

describe('late photo recognition (B4)', () => {
  const fn = html.slice(html.indexOf('async function npIdentifyWatch(file)'), html.indexOf('function showNpWatchSuggestion(w)'));
  it('a run that was overtaken drops its answer after every wait', () => {
    expect(fn).toContain('const seq = ++_npIdentifySeq;');
    expect(fn.match(/if \(stale\(\)\) return;/g).length).toBe(4);
  });
  it('a hand pick and a dismissal overtake the run in flight', () => {
    expect(fnSrc('selectNpWatch')).toContain('_npIdentifySeq++;');
    expect(fnSrc('dismissNpWatchSuggestion')).toContain('_npIdentifySeq++;');
  });
});

describe('dialog focus (N2, N5)', () => {
  it('lifts inert before giving focus back to the opener', () => {
    const i = html.indexOf('// Modal just closed');
    const block = html.slice(i, i + 400);
    expect(block.indexOf('_syncInert();')).toBeGreaterThan(-1);
    expect(block.indexOf('_syncInert();')).toBeLessThan(block.indexOf('releaseFocus();'));
  });
  it('focuses the first control that is on screen', () => {
    expect(html).toContain('const first = [...focusable].find(f => f.getClientRects().length);');
  });
});

describe('contrast and tap areas (N3, N6, N7)', () => {
  it('text on a gold wash is the deep gold', () => {
    expect(css).toContain('.chip.selected, .acc-chip.active { background: var(--gold-dim); border-color: var(--gold); color: var(--gold-deep); }');
    expect(html).toMatch(/\.coll-sort-chip\.active \{[^}]*color: var\(--gold-deep\)/);
  });
  it('the which-one prompt writes its hints in the text colour', () => {
    const fn = fnSrc('npWhichHtml');
    expect(fn).toContain('<div class="text-meta u-c-text">');
    expect(fn).toContain('<span class="text-caption u-c-text">${hint}</span>');
  });
  it('small text controls have a taller tap area', () => {
    expect(html).toContain(".coll-sort-chip::after, .np-details-toggle::after, .wm-past-link::after, .yr-stop::after { content: ''; position: absolute; inset: calc(-1 * var(--space-2-5)) 0; }");
  });
  it('the watch screen footer may wrap', () => {
    const i = html.indexOf('<button id="save-watch-btn"');
    expect(html.slice(i - 80, i)).toContain('<div class="modal-actions u-gap-1-5">');
  });
});

describe('database fixes (S-4, S-5, DB-N3, DB-N5)', () => {
  it('admin_active_days answers only an admin', () => {
    expect(sql).toMatch(/FUNCTION public\.admin_active_days[\s\S]*?SELECT CASE WHEN public\.is_admin\(\) THEN/);
  });
  it('the open club-members policy is dropped', () => {
    expect(sql).toContain('DROP POLICY IF EXISTS "Anyone can read club members" ON public.club_members;');
  });
  it('adds the two lookup indexes', () => {
    expect(sql).toContain('ON public.valuation_events (user_id, created_at);');
    expect(sql).toContain('ON public.email_events (email_to, event_type);');
  });
  it('the pre-warm stops 15 minutes after the last dashboard read', () => {
    expect(sql).toContain("last_read < now() - interval '15 minutes'");
    expect(sql).not.toContain("interval '60 minutes'");
  });
});
