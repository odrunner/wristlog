// Guards the third 2026-11-29 batch: username form logging, the data jobs' own secret,
// and the Android bridge host split.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(root, ...p), 'utf8');
const html = read('index.html');

describe('username form logging', () => {
  it('logs shown, saved and cancelled, with what the member was trying to do', () => {
    const fn = html.slice(html.indexOf('function requireUsername(callback, source)'), html.indexOf('async function saveUsernamePrompt()'));
    expect(fn).toContain("_usernamePromptSource = source || null;");
    expect(fn).toContain("_logUsernamePrompt('username_prompt_shown');");
    const save = html.slice(html.indexOf('async function saveUsernamePrompt()'), html.indexOf('function openProfileModal()'));
    expect(save).toContain("_logUsernamePrompt('username_prompt_saved');");
    const close = html.slice(html.indexOf('function closeUsernamePrompt()'), html.indexOf('function requireUsername(callback, source)'));
    expect(close).toContain("_logUsernamePrompt('username_prompt_cancelled');");
    expect(close).toContain("if (m.classList.contains('hidden')) return;");
  });
  it('a member who already has a username is never shown or logged', () => {
    const fn = html.slice(html.indexOf('function requireUsername(callback, source)'));
    expect(fn.indexOf('if (myProfile && myProfile.username_set) { callback(); return; }')).toBeLessThan(fn.indexOf("_logUsernamePrompt('username_prompt_shown')"));
  });
  it('Cancel, the backdrop and Escape all go through the same close', () => {
    expect(html).toContain('<button class="btn btn-ghost btn-lg btn-block" onclick="closeUsernamePrompt()">Cancel</button>');
    expect(html).toContain("'username-prompt-modal': closeUsernamePrompt,");
  });
  it('every caller names its source', () => {
    const calls = [...html.matchAll(/requireUsername\(\(\) => [A-Za-z]+\(\), '([a-z_]+)'\)/g)].map(m => m[1]);
    expect(calls.sort()).toEqual(['add_from_photo', 'add_watch', 'wishlist_photo']);
    expect(html.match(/requireUsername\(\(\)/g).length).toBe(3);
  });
});

describe('the data jobs have their own secret', () => {
  const fn = (n) => read('supabase', 'functions', n, 'index.ts');
  it('the four data functions check DATA_TRIGGER_SECRET and never read the senders\' secret', () => {
    for (const n of ['identify-watch', 'auto-add-brand', 'translate-facts', 'feedback-to-github']) {
      expect(fn(n), n).toContain('dataSecretOk(req.headers.get("x-campaign-secret"))');
      expect(fn(n), n).not.toContain('CAMPAIGN_TRIGGER_SECRET');
    }
  });
  it('the senders never accept the data secret', () => {
    for (const n of ['run-campaign', 'send-broadcast', 'send-email', 'send-push', 'send-measure-reminders', 'send-wear-reminders', 'new-user-alert', 'report-notify']) {
      expect(fn(n), n).toContain('CAMPAIGN_TRIGGER_SECRET');
      expect(fn(n), n).not.toMatch(/DATA_TRIGGER_SECRET|dataSecretOk/);
    }
  });
  it('the helper fails closed and allows a previous value only for rotation', () => {
    const h = read('supabase', 'functions', '_shared', 'trigger-auth.ts');
    expect(h).toContain('triggerSecretOk(provided, env("DATA_TRIGGER_SECRET")) ||');
    expect(h).toContain('triggerSecretOk(provided, env("DATA_TRIGGER_SECRET_PREVIOUS"))');
  });
  it('the three database callers and the three scripts present the data secret; no value is in the repo', () => {
    const sql = read('sql', '2026-11-29-data-trigger-secret.sql');
    expect(sql.match(/WHERE name = 'data_trigger_secret'/g).length).toBe(3);
    expect(sql).not.toMatch(/[a-f0-9]{40,}/);
    expect(sql).toContain('EXECUTE FUNCTION public.webhook_with_data_secret(');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.webhook_with_data_secret() FROM PUBLIC, anon, authenticated;');
    for (const s of ['enrich-models.py', 'gen-facts.py', 'enrich-brands.py']) {
      const src = read('scripts', s);
      expect(src, s).toContain("DATA_TRIGGER_SECRET=");
      expect(src, s).not.toContain('CAMPAIGN_TRIGGER_SECRET');
    }
  });
});

describe('Android: the native bridge is for the app\'s own origin only', () => {
  const shell = read('android', 'app', 'src', 'main', 'kotlin', 'com', 'wrotate', 'app', 'ShellActivity.kt');
  const policy = read('android', 'app', 'src', 'main', 'kotlin', 'com', 'wrotate', 'app', 'HostPolicy.kt');
  it('api.wrotate.com may load in the WebView but never gets the bridge', () => {
    expect(policy).toContain('fun isAppHost(host: String?): Boolean = host == "wrotate.com" || host == "www.wrotate.com"');
    expect(policy).toContain('fun staysInWebView(host: String?): Boolean = isAppHost(host) || host == "api.wrotate.com"');
    expect(shell).not.toContain('isWrotateHost');
    expect(shell.match(/HostPolicy\.isAppHost\(currentHost\)/g).length).toBe(4);   // the three bridge gates + the theme capture
    expect(shell.match(/HostPolicy\.staysInWebView\(u\.host\)/g).length).toBe(1);
  });
});
