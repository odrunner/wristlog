#!/usr/bin/env node
// AI factory: the live check (Phase 3a, D5). Trusted: a never-path, written by
// hand, never by an agent.
//
// Run by the runner (factory_tick.live_check) as `node live-check.mjs` in
// ~/.local/share/wrotate-factory/tools, the folder with its own node_modules
// and a pinned playwright (installed once by hand, never by a tick). The
// environment is exactly HOME, PATH, WROTATE_TEST_EMAIL, WROTATE_TEST_PASS
// and, when the runner knows the version a ship should serve, LIVE_SW
// (`wristlog-v<N>`).
//
// It checks https://wrotate.com and nothing else: `/` and `/sw.js` answer 200;
// sw.js serves LIVE_SW or a later version (a later ship may already be out;
// only a lower one is "not served yet", and that sentence begins with "The
// live site still serves" so the runner keeps waiting); then, signed in as the
// test account in headless Chromium, the feed, the collection and the stats
// page each show their main element, with no uncaught page error. It reads
// only: it posts, saves and deletes nothing, and never opens the admin portal.
//
// stdout gets exactly one JSON line, {"ok": bool, "failures": [at most five
// plain sentences]}, and nothing else; the exit code is 0 either way. Any
// other ending (no line, a non-zero exit) means it could not run. A failure
// sentence never holds a password, a token, an email address, a cookie, a
// header or a URL's query: they are scrubbed before printing, and the runner
// scrubs again before it stores anything.
//
// `--self-test` needs no network and no browser (playwright is not even
// loaded): it judges the canned observation given as JSON on stdin (an empty
// stdin is a canned page that passes) and prints the same one line, so the
// unit tests (scripts/test-factory.py) can run it with plain node.

import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SITE = 'https://wrotate.com';
export const NOT_SERVED_YET = 'The live site still serves';
export const MAX_FAILURES = 5;
const MAX_LENGTH = 300;
const WAIT_MS = 20000;
const FETCH_MS = 20000;

// The main element of each page, and what is said when it does not show.
export const PAGES = [
  ['feed', '#page-feed.active #feed-list > :not(.feed-skeleton-item)', 'The feed did not show.'],
  ['collection', '#page-collection.active #watches-grid > *', 'The collection did not show.'],
  ['stats', '#page-stats.active #stats-row > *', 'The stats page did not show.'],
];

const CACHE_LINE = /const CACHE = 'wristlog-v(\d+)';/;

// The cache version a sw.js text serves, as a number, or null.
export function swVersion(text) {
  const m = typeof text === 'string' ? text.match(CACHE_LINE) : null;
  return m ? Number(m[1]) : null;
}

// "wristlog-v<N>" as a number, or null.
export function expectedVersion(value) {
  const m = typeof value === 'string' ? value.match(/^wristlog-v(\d+)$/) : null;
  return m ? Number(m[1]) : null;
}

// A failure sentence as it may be printed: no known secret, no email address,
// no token-like run, no URL query, no control character, one line, capped.
export function scrub(text, secrets = []) {
  let s = String(text);
  for (const v of secrets) {
    if (v) s = s.split(v).join('[hidden]');
  }
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[hidden]');
  s = s.replace(/(https?:\/\/[^\s?#]*)[?#]\S*/g, '$1');
  s = s.replace(/\b(?:bearer|basic)\s+\S+/gi, '[hidden]');
  s = s.replace(/\b(?:set-cookie|cookie|authorization|apikey)\b\s*[:=]\s*\S*/gi, '[hidden]');
  s = s.replace(/[A-Za-z0-9+/_=.-]{32,}/g, '[hidden]');
  s = s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.slice(0, MAX_LENGTH);
}

function answered(status, what) {
  if (status === 200) return null;
  if (status === null || status === undefined) return `${what} could not be reached.`;
  return `${what} answered with status ${Number(status) || 'unknown'}.`;
}

// The verdict on one observation of the site (pure; the self-test feeds it
// canned ones). `observed`: {root, sw: {status, text}, signIn: "ok" | "failed"
// | null, pages: {feed, collection, stats: true | false}, errors: [names]}.
export function judge(observed, expected, secrets = []) {
  const o = observed && typeof observed === 'object' ? observed : {};
  const sw = o.sw && typeof o.sw === 'object' ? o.sw : {};
  const said = [];
  const add = (sentence) => { if (sentence) said.push(sentence); };
  add(answered(o.root, 'The home page'));
  add(answered(sw.status, 'The service worker file'));
  if (expected && sw.status === 200) {
    const want = expectedVersion(expected);
    const live = swVersion(sw.text);
    if (want === null) add('The cache version to look for could not be read.');
    else if (live === null) add('The live service worker file has no cache version line.');
    else if (live < want) add(`${NOT_SERVED_YET} wristlog-v${live}, not wristlog-v${want} yet.`);
  }
  if (o.signIn === 'failed') add('The test account could not sign in.');
  if (o.signIn === 'unreached') add('The app could not be opened.');
  const pages = o.pages && typeof o.pages === 'object' ? o.pages : {};
  for (const [name, , sentence] of PAGES) {
    if (pages[name] === false) add(sentence);
  }
  const names = new Set();
  for (const e of Array.isArray(o.errors) ? o.errors : []) {
    const name = typeof e === 'string' && /^[A-Za-z]{1,40}$/.test(e) ? e : 'error';
    if (!names.has(name)) {
      names.add(name);
      add(`The page hit an uncaught ${name}.`);
    }
  }
  const failures = said.map((f) => scrub(f, secrets)).filter(Boolean).slice(0, MAX_FAILURES);
  return { ok: failures.length === 0, failures };
}

async function fetchStatus(url, withText) {
  try {
    const res = await fetch(url, { cache: 'no-store', redirect: 'follow', signal: AbortSignal.timeout(FETCH_MS) });
    const text = withText && res.status === 200 ? await res.text() : '';
    return { status: res.status, text };
  } catch {
    return { status: null, text: '' };
  }
}

async function shows(page, selector) {
  try {
    await page.waitForSelector(selector, { state: 'visible', timeout: WAIT_MS });
    return true;
  } catch {
    return false;
  }
}

// Look at the live site. Throws only when the browser itself cannot be started
// (the Mac, not the site): the caller then prints nothing.
async function observe(email, password, expected) {
  // A query nobody else sends, so no cache between here and GitHub answers.
  const stamp = Date.now();
  const root = await fetchStatus(`${SITE}/?live-check=${stamp}`, false);
  const sw = await fetchStatus(`${SITE}/sw.js?live-check=${stamp}`, true);
  const observed = { root: root.status, sw, signIn: null, pages: {}, errors: [] };
  // Nothing more is worth looking at while the site itself fails, or while
  // the version the ship should serve is not out yet (the browser would see
  // the old one).
  if (judge(observed, expected).failures.length) return observed;

  // playwright comes from the tools folder this runs in, not from beside the script.
  const require = createRequire(join(process.cwd(), 'live-check.cjs'));
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    // A fresh profile, and no service worker: what the network serves now.
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    page.on('pageerror', (e) => observed.errors.push(e && typeof e.name === 'string' ? e.name : 'error'));
    try {
      await page.goto(`${SITE}/`, { waitUntil: 'domcontentloaded', timeout: WAIT_MS });
      await page.waitForFunction(() => typeof db !== 'undefined' && !!db.auth, null, { timeout: WAIT_MS });
    } catch {
      observed.signIn = 'unreached';
      return observed;
    }
    // The page's own client signs in; the password goes in as an argument,
    // never into page text, and no error text comes back.
    const signedIn = await page.evaluate(async ([e, p]) => {
      try {
        const { error } = await db.auth.signInWithPassword({ email: e, password: p });
        return !error;
      } catch {
        return false;
      }
    }, [email, password]).catch(() => false);
    if (!signedIn) {
      observed.signIn = 'failed';
      return observed;
    }
    await page.reload({ waitUntil: 'domcontentloaded', timeout: WAIT_MS }).catch(() => {});
    if (!(await shows(page, 'nav')) || !(await page.locator('#auth-screen').isHidden().catch(() => false))) {
      observed.signIn = 'failed';
      return observed;
    }
    observed.signIn = 'ok';
    for (const [name, selector] of PAGES) {
      if (name !== 'feed') {
        await page.evaluate((n) => {
          nav(document.querySelector(`nav button[data-page="${n}"]`));
        }, name).catch(() => {});
      }
      observed.pages[name] = await shows(page, selector);
    }
    return observed;
  } finally {
    await browser.close().catch(() => {});
  }
}

async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

const CANNED = {
  root: 200,
  sw: { status: 200, text: "const CACHE = 'wristlog-v100';\n" },
  signIn: 'ok',
  pages: { feed: true, collection: true, stats: true },
  errors: [],
};

async function main() {
  const env = process.env;
  const email = env.WROTATE_TEST_EMAIL || '';
  const password = env.WROTATE_TEST_PASS || '';
  const secrets = [password, email].filter(Boolean);
  const expected = env.LIVE_SW || null;
  // stdout carries the one line only: anything a library prints goes to stderr.
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (...args) => process.stderr.write(...args);
  let observed;
  if (process.argv.includes('--self-test')) {
    const text = (await readStdin()).trim();
    observed = text ? JSON.parse(text) : CANNED;
  } else {
    if (!email || !password) throw new Error('no test account in the environment');
    observed = await observe(email, password, expected);
  }
  write(`${JSON.stringify(judge(observed, expected, secrets))}\n`);
}

// Run as a script (imported, e.g. by a test of scrub, it does nothing).
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((e) => {
    const secrets = [process.env.WROTATE_TEST_PASS, process.env.WROTATE_TEST_EMAIL].filter(Boolean);
    process.stderr.write(`live check could not run: ${scrub(e && e.message ? e.message : e, secrets)}\n`);
    process.exitCode = 2;
  });
}
