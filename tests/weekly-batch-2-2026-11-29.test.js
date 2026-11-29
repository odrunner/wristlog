// Guards the second 2026-11-29 weekly batch: text readers of the page source, the
// lang_auto experiment, one name for the accuracy screen, store links on public pages
// only, fail-closed server functions, and the SQL that goes with them.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(root, ...p), 'utf8');
const html = read('index.html');
const mp = read('model-page.js');

describe('page source as a text reader sees it', () => {
  const visible = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
  it('the admin portal markup is inside a non-rendered template, put in place at once', () => {
    expect(html).toContain('<div id="page-admin" class="page"></div>');
    expect(html).toContain('<script type="text/html" id="tpl-page-admin">');
    expect(html).toContain("document.getElementById('page-admin').innerHTML = document.getElementById('tpl-page-admin').textContent;");
    const tpl = html.slice(html.indexOf('id="tpl-page-admin">'), html.indexOf('</script>', html.indexOf('id="tpl-page-admin">')));
    expect(tpl).toContain('admin-dev-experiments');
    expect(tpl.toLowerCase()).not.toContain('<script');
    expect(visible).not.toContain('admin-dev-experiments');
  });
  it('test account names are not in the markup; the dev buttons are built on dev hosts only', () => {
    expect(visible).not.toContain('testuser');
    expect(html).toContain('<div id="dev-login-wrap" class="u-mt-2 u-gap-1-5 u-justify-center" style="display:none;"></div>');
    expect(html).toContain("[['testuser', undefined], ['testuser2', true], ['official', 'official']]");
  });
});

describe('one name for the accuracy screen', () => {
  it('nothing the member reads says "Accuracy Overview"', () => {
    expect(html).not.toContain('Accuracy Overview');
    expect(html).toContain('<h1 class="page-title grow">Accuracy History</h1>');
    expect(read('sql', '2026-11-29-weekly-batch-2.sql')).toContain("replace(body_html, 'Accuracy Overview', 'Accuracy History')");
  });
});

describe('experiment lang_auto', () => {
  const fn = html.slice(html.indexOf('function maybeAutoLanguage()'), html.indexOf('function showLangBackBanner()'));
  it('acts once per device, only when the experiment is assigned and no language is stored', () => {
    expect(fn).toContain("safeLS.get('wr_lang_auto')) return;");
    expect(fn).toContain("langOffer(safeLS.get('wr_lang'), navigator.language)");
    expect(fn).toContain("hasOwnProperty.call(EXPERIMENTS, 'lang_auto')) return;");
    expect(fn).toContain("event: 'lang_offer_eligible', meta: { arm, lang: code }");
    expect(fn).toContain("if (arm !== 'treatment') return;");
  });
  it('every offered language has its "also in English" line', () => {
    const offer = html.slice(html.indexOf('const I18N_OFFER = {'), html.indexOf('};', html.indexOf('const I18N_OFFER = {')));
    const back = html.slice(html.indexOf('const I18N_BACK = {'), html.indexOf('};', html.indexOf('const I18N_BACK = {')));
    const keys = (b) => [...b.matchAll(/\n  ([a-z]{2}): \[/g)].map(m => m[1]).sort();
    expect(keys(back)).toEqual(keys(offer));
    expect(keys(back).length).toBe(6);
  });
  it('is registered as a draft on watch_added', () => {
    const sql = read('sql', '2026-11-29-weekly-batch-2.sql');
    expect(sql).toMatch(/\('lang_auto',[\s\S]*?'draft', 50, 'watch_added', 10, 50, 14, 'd7_retained', 5, 'sql'\)/);
    expect(sql).not.toMatch(/'running'/);
  });
});

describe('store links on the public watch and brand pages', () => {
  it('are rendered only in public mode and never inside an app shell', () => {
    expect(mp).toContain("const storeLinks = (attr) => inAppShell() ? '' :");
    expect(mp).toContain('window.webkit.messageHandlers.appAction');
    expect(mp).toContain("actions = storeLinks('data-mp') +");
    expect(mp).toContain("publicMode ? storeLinks('data-bp') +");
    expect(mp.match(/storeLinks\('data-/g).length).toBe(2);
    expect(mp).toContain('https://apps.apple.com/us/app/wrotate/id6760091102');
    expect(mp).toContain('https://play.google.com/store/apps/details?id=com.wrotate.app');
  });
  it('the baked brand and model pages carry them', () => {
    expect(read('b', 'rolex', 'index.html')).toContain('class="mp-stores"');
    expect(read('w', 'rolex-datejust', 'index.html')).toContain('class="mp-stores"');
  });
});

describe('welcome email', () => {
  it('opens with measuring and keeps the value check for last, for someone with no watch yet', () => {
    const sql = read('sql', '2026-11-29-weekly-batch-2.sql');
    const body = /body_html = \$b\$([\s\S]*?)\$b\$/.exec(sql)[1];
    const at = (s) => body.indexOf(s);
    expect(at('<b>1. Measure your watch')).toBeGreaterThan(0);
    expect(at('<b>1. Measure your watch')).toBeLessThan(at('<b>2. See what everyone else is wearing</b>'));
    expect(at('<b>2. See what everyone else is wearing</b>')).toBeLessThan(at('<b>3. See what your watches are worth</b>'));
    expect(body).toContain('Add a watch to your collection, then open it and tap <b>Check price</b>');
    expect(body).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe('server functions fail closed', () => {
  it('auto-add-brand, run-campaign and ses-webhook refuse when their secret is unset', () => {
    const aab = read('supabase', 'functions', 'auto-add-brand', 'index.ts');
    expect(aab).toContain('if (!triggerSecretOk(req.headers.get("x-campaign-secret"), TRIGGER_SECRET))');
    const rc = read('supabase', 'functions', 'run-campaign', 'index.ts');
    expect(rc).toContain('let authorized = !!triggerSecret && !!providedSecret && timingSafeEqual(providedSecret, triggerSecret);');
    expect(rc).not.toContain('WITHOUT caller auth');
    const ses = read('supabase', 'functions', 'ses-webhook', 'index.ts');
    expect(ses).toContain('if (!WEBHOOK_TOKEN || !TOPIC_ARN) {');
    expect(ses).toContain('if (msg.TopicArn !== TOPIC_ARN) {');
    expect(ses).not.toContain('WITHOUT token check');
  });
  it('send-broadcast builds its CORS headers per request', () => {
    const sb = read('supabase', 'functions', 'send-broadcast', 'index.ts');
    expect(sb).toContain('new AsyncLocalStorage<string>()');
    expect(sb).not.toMatch(/CORS_HEADERS\[/);
  });
});

describe('images stay on our own storage', () => {
  it('an image whose bytes cannot be read is no longer stored as an outside address', () => {
    const start = html.indexOf('async function fetchAndUploadImage(');
    const fn = html.slice(start, start + 900);
    expect(fn).not.toContain('return result.directUrl');
    expect(fn).toContain("throw new Error('image could not be copied')");
  });
  it('avatars are limited to our storage and Google\'s avatar host', () => {
    const sql = read('sql', '2026-11-29-own-host-images.sql');
    expect(sql).toContain('profiles_avatar_url_known_hosts');
    expect(sql).toContain('lh[0-9]\\.googleusercontent\\.com');
    expect(sql).toContain('watches_image_own_hosts');
    expect(sql).toContain('wishlist_image_own_hosts');
    expect(sql.match(/validate constraint/g).length).toBe(3);
  });
  it('the page never sends a picture address the database would refuse', () => {
    const m = /const OWN_IMAGE_RE = (\/.*\/);/.exec(html);
    const re = new RegExp(m[1].slice(1, -1));
    const ok = 'https://api.wrotate.com/storage/v1/object/public/media/watches/u1/w1.jpg?v=1764450000';
    expect(re.test(ok)).toBe(true);
    expect(re.test('https://xnzweevzrojmouzhpwzv.supabase.co/storage/v1/object/public/media/wishlist/u1/wl_1.jpg')).toBe(true);
    for (const bad of ['https://www.breguet.com/a.png', 'data:image/jpeg;base64,AAAA', 'http://api.wrotate.com/storage/v1/object/public/media/x.jpg', 'https://api.wrotate.com.evil.example/storage/v1/object/public/media/x.jpg', 'https://api.wrotate.com/storage/v1/object/public/media/x.jpg"onerror=1']) expect(re.test(bad)).toBe(false);
    expect(html).toContain('image: dbImage(w.image), url: w.url||null,');
    expect(html).toContain('url: w.url||null, image: dbImage(w.image),');
    // the same pattern as the SQL check
    const sql = read('sql', '2026-11-29-own-host-images.sql');
    expect(sql).toContain("'^https://(api\\.wrotate\\.com|xnzweevzrojmouzhpwzv\\.supabase\\.co)/storage/v1/object/public/media/[A-Za-z0-9._/?=&%-]+$'");
  });
});
