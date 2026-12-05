import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';

// The public model page (/w/?m=), a generated model snapshot (/w/<slug>/) and a generated
// brand page (/b/<slug>/) follow the language chosen in the app (wr_lang, same origin),
// like p/ and profile/ (docs/i18n.md). Labels come from the dictionary; the story, spec
// values, notes, calibre labels and fact teasers from the stored translations. English
// loads nothing extra and asks the database exactly as before. A database that does not
// know p_lang yet leaves the text English under translated labels.

const de = JSON.parse(readFileSync(new URL('../i18n/de.json', import.meta.url), 'utf8'));
const API = 'https://api.wrotate.com';
const MODEL = {
  id: 'm1', brand: 'Rolex', name: 'Submariner', slug: 'rolex-submariner', hero_image: null, hero_credit: null,
  description: 'A dive watch.', history: 'Born in 1953.',
  specs: { type: 'Dive watch', size: '40mm', water_resistance: '300m', movement: 'In-house automatic', materials: 'Oystersteel' },
  refs_by_era: [{ reference: '5513', years: '1962–1989', note: 'No date window.' }],
  calibers_by_era: [{ caliber: 'Automatic', years: '1953' }, { caliber: 'Cal. 3135', years: '1988' }],
};
const DE = { description: 'Eine Taucheruhr.', history: 'Geboren 1953.', extras: 2, specs: { type: 'Taucheruhr', movement: 'Manufaktur-Automatik' }, ref_notes: ['Ohne Datumsfenster.'], cals: { Automatic: 'Automatik' } };
const OWNERS = { total_owners: 3, visible: [{ user_id: 'u1', display_name: 'Steel', username: 'steel', avatar_url: null }] };
const BRAND = { id: 'b1', brand: 'Omega', slug: 'omega', description: 'A Swiss maker.', history: 'Founded in 1848.', founded: '1848', country: 'Switzerland',
  translations: { de: { description: 'Ein Schweizer Hersteller.', history: 'Gegründet 1848.', extras: 2 } } };

// No network: the database is mocked, the CDN copy of supabase-js is swapped for the vendored
// file, and every other outside address (analytics included) is refused.
async function mock(page, { knowsLang = true } = {}) {
  const asked = [], calls = [];
  page.on('request', (r) => { if (r.url().includes('/i18n/')) asked.push(new URL(r.url()).pathname); });
  await page.route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
  await page.route(`${API}/**`, (route) => {
    const fn = new URL(route.request().url()).pathname.split('/').pop();
    const body = JSON.parse(route.request().postData() || '{}');
    const json = (status, data) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (fn === 'model_page') {
      calls.push(body);
      if ('p_lang' in body && !knowsLang) return json(404, { code: 'PGRST202', message: 'Could not find the function public.model_page(p_lang, p_slug) in the schema cache' });
      const lang = body.p_lang;
      return json(200, { model: lang === 'de' ? { ...MODEL, translations: { de: DE } } : MODEL, owners: OWNERS,
        teasers: [lang === 'de' ? 'Die erste Uhr bis 100 Meter.' : 'The first watch rated to 100 metres.'] });
    }
    if (fn === 'model_stats') return json(200, { owners: 3, shots: [], related: [] });
    if (fn === 'brand_page') return json(200, { brand: BRAND, hero: null, owners: 5, accuracy: null, models: [{ id: 'm1', name: 'Speedmaster', slug: 'omega-speedmaster', hero_image: null, has_page: false, owners: 2, med: null, n_measured: 0 }], shots: [], shots_total: 0, shots_shared: 0 });
    return json(200, []);
  });
  await page.route(/localhost:3000\/(w|b)\/([a-z0-9-]+\/)?(\?|$)/, async (route) => {
    const res = await route.fetch();
    const body = (await res.text()).replace(/<script src="https:\/\/cdn\.jsdelivr\.net[^>]*><\/script>/, '<script src="/supabase-js-2.98.0.min.js"></script>');
    expect(body).toContain('src="/supabase-js-2.98.0.min.js"');
    route.fulfill({ response: res, body });
  });
  return { asked, calls };
}
const german = (page) => page.addInitScript(() => { try { localStorage.setItem('wr_lang', 'de'); } catch (e) {} });

test('/w/?m= in English: nothing extra is loaded and the database is asked as before', async ({ page }) => {
  const { asked, calls } = await mock(page);
  await page.goto('/w/?m=rolex-submariner');
  await expect(page.locator('.mp-desc')).toHaveText('A dive watch.');
  expect(asked).toEqual([]);
  expect(calls).toEqual([{ p_slug: 'rolex-submariner' }]);
  expect(await page.evaluate(() => [window.WR_I18N, typeof window.i18nWalk, document.documentElement.lang])).toEqual([undefined, 'undefined', 'en']);
  await expect(page.locator('#mp-story .mp-sec-h')).toHaveText('The story');
  await expect(page.locator('#mp-refs .mp-sec-h')).toHaveText('References by era');
  await expect(page.locator('.mp-cal b')).toHaveText(['Automatic', 'Cal. 3135']);
  await expect(page.locator('.mp-owner-name')).toHaveText('Steel');
  expect(await page.locator('.mp-owner-name').innerHTML()).toBe('Steel');   // no marker comments in English
  await expect(page.locator('.mp-stores .mp-sub')).toHaveText('Get the app');
});

test('/w/?m= in German: labels from the dictionary, text from the stored translations', async ({ page }) => {
  const { asked, calls } = await mock(page);
  await german(page);
  await page.goto('/w/?m=rolex-submariner');
  await expect(page.locator('.mp-desc')).toHaveText('Eine Taucheruhr.');
  expect(asked).toEqual(['/i18n/de.js', '/i18n/page.js']);
  expect(calls).toEqual([{ p_slug: 'rolex-submariner', p_lang: 'de' }]);
  expect(await page.evaluate(() => document.documentElement.lang)).toBe('de');
  // Labels
  await expect(page.locator('#mp-story .mp-sec-h')).toHaveText(de['The story']);
  await expect(page.locator('#mp-refs .mp-sec-h')).toHaveText(de['References by era']);
  await expect(page.locator('#mp-cals .mp-sec-h')).toHaveText(de['Calibres by era']);
  await expect(page.locator('#mp-spec .mp-sec-h')).toHaveText(de['Reference spec']);
  await expect(page.locator('#mp-spec .mp-spec .l')).toHaveText([de['Size'], de['Water resistance'], de['Movement'], de['Materials']]);
  await expect(page.locator('#mp-owners .mp-sec-h')).toHaveText(de['{n} members own one'].replace('{n}', '3'));
  await expect(page.locator('.mp-stores .mp-sub')).toHaveText(de['Get the app']);
  await expect(page.locator('[data-mp="app"]')).toHaveText(de['Track yours on WRotate']);
  await expect(page.locator('#site-footer a')).toHaveText(de['Browse all watch models']);
  // Text
  await expect(page.locator('#mp-history')).toHaveText('Geboren 1953.');
  await expect(page.locator('#mp-fact-body')).toContainText('Die erste Uhr bis 100 Meter.');
  await expect(page.locator('.mp-ref-note')).toHaveText('Ohne Datumsfenster.');
  await expect(page.locator('.mp-cal b')).toHaveText(['Automatik', 'Cal. 3135']);
  await expect(page.locator('#mp-spec .mp-spec .v')).toHaveText(['40mm', '300m', 'Manufaktur-Automatik', 'Oystersteel']);
  // Names stay as they are: the model, the brand, and a member called like one of our labels.
  await expect(page.locator('.mp-title')).toHaveText('Submariner');
  expect(de['Steel']).toBeTruthy();
  await expect(page.locator('.mp-owner-name')).toHaveText('Steel');
  // The tags crawlers and link previews read stay English.
  expect(await page.locator('#og-description').getAttribute('content')).toBe('See who wears this watch on WRotate.');
});

test('/w/?m= in German against a database that does not know p_lang yet: English text, German labels', async ({ page }) => {
  const { calls } = await mock(page, { knowsLang: false });
  await german(page);
  await page.goto('/w/?m=rolex-submariner');
  await expect(page.locator('.mp-desc')).toHaveText('A dive watch.');
  expect(calls).toEqual([{ p_slug: 'rolex-submariner', p_lang: 'de' }, { p_slug: 'rolex-submariner' }]);
  await expect(page.locator('#mp-story .mp-sec-h')).toHaveText(de['The story']);
  await expect(page.locator('#mp-history')).toHaveText('Born in 1953.');
  await expect(page.locator('.mp-ref-note')).toHaveText('No date window.');
  // A value that spells one of the app's own labels is still caught by the dictionary.
  await expect(page.locator('.mp-cal b')).toHaveText([de['Automatic'], 'Cal. 3135']);
});

test('a generated model snapshot in German: baked English is translated as it loads, the refresh brings the text', async ({ page }) => {
  const { asked, calls } = await mock(page);
  await german(page);
  await page.goto('/w/rolex-submariner/');
  await expect(page.locator('.mp-desc')).toHaveText('Eine Taucheruhr.');
  expect(asked).toEqual(['/i18n/de.js', '/i18n/page.js']);
  expect(calls).toEqual([{ p_slug: 'rolex-submariner', p_lang: 'de' }]);
  await expect(page.locator('#mp-story .mp-sec-h')).toHaveText(de['The story']);
  await expect(page.locator('.mp-cal b')).toHaveText(['Automatik', 'Cal. 3135']);
  await expect(page.locator('#site-footer a').first()).toHaveText(de['Browse all watch models']);
  // The tab title is ours and is translated; the name inside it is not.
  expect(await page.title()).toBe(de['{0} — accuracy & who wears it | WRotate'].replace('{0}', 'Rolex Submariner'));
  // Crawler-facing tags are the baked English.
  expect(await page.locator('meta[property="og:title"]').getAttribute('content')).toBe('Rolex Submariner — WRotate');
});

test('a generated model snapshot in English is untouched: no dictionary, the old call', async ({ page }) => {
  const { asked, calls } = await mock(page);
  await page.goto('/w/rolex-submariner/');
  await expect(page.locator('.mp-desc')).toHaveText('A dive watch.');
  expect(asked).toEqual([]);
  expect(calls).toEqual([{ p_slug: 'rolex-submariner' }]);
  expect(await page.title()).toBe('Rolex Submariner — accuracy & who wears it | WRotate');
  await expect(page.locator('#mp-story .mp-sec-h')).toHaveText('The story');
});

test('a generated brand page in German: labels and the brand\'s story', async ({ page }) => {
  const { asked } = await mock(page);
  await german(page);
  await page.goto('/b/omega/');
  await expect(page.locator('.mp-desc')).toHaveText('Ein Schweizer Hersteller.');
  expect(asked).toEqual(['/i18n/de.js', '/i18n/page.js']);
  await expect(page.locator('#bp-history')).toHaveText('Gegründet 1848.');
  await expect(page.locator('#bp-story .mp-sec-h')).toHaveText(de['The story']);
  await expect(page.locator('#bp-more .mp-sec-h')).toHaveText(de['Models']);
  await expect(page.locator('.mp-title')).toHaveText('Omega');
  await expect(page.locator('[data-bp="app"]')).toHaveText(de['Track yours on WRotate']);
  expect(await page.title()).toBe(de['{0} watches — history, models & real-world accuracy | WRotate'].replace('{0}', 'Omega'));
  expect(await page.evaluate(() => document.documentElement.lang)).toBe('de');
});

test('a generated brand page in English shows the English story', async ({ page }) => {
  const { asked } = await mock(page);
  await page.goto('/b/omega/');
  await expect(page.locator('#bp-history')).toHaveText('Founded in 1848.');
  expect(asked).toEqual([]);
  await expect(page.locator('#bp-story .mp-sec-h')).toHaveText('The story');
});
