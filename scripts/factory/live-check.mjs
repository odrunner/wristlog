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
// It checks https://wrotate.com and nothing else: `/` and `/sw.js` answer 200
// (no answer at all, a network or DNS failure, is the Mac's: it could not run);
// sw.js serves LIVE_SW or a later version (a later ship may already be out;
// only a lower one is "not served yet", and that sentence begins with "The
// live site still serves" so the runner keeps waiting); then, signed in as the
// test account in headless Chromium, the feed, the collection and the stats
// page each show their main element, with no uncaught page error from the
// site's own scripts (an error from another site's script, or one that cannot
// be placed, is not the change's: it is ignored). It reads only: it posts,
// saves and deletes nothing, and never opens the admin portal. The whole run
// has one deadline (150 s, launch and sign-in included): past it, once the app
// page was reached, the failures so far are printed with "The live check ran
// out of time." (before that it could not run), and the browser is closed on
// every path.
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
export const DEADLINE_MS = 150000;
export const OUT_OF_TIME = 'The live check ran out of time.';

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

// Is this uncaught error the site's own? The first script address in its
// stack frames (the "    at ..." lines; the message line is not read, it may
// quote any address) is on the site itself (SITE). No frames, or none with an
// address: it cannot be placed, so it is not counted (another site's script,
// a browser extension). One the console reported as "Uncaught ..." (a
// script that does not even parse has no stack) has the address of the
// script it came from instead (`url`).
const URL_IN_FRAME = /\b(?:https?|chrome-extension|blob|data):[^\s)]*/;
export function ours(error) {
  if (!error || typeof error !== 'object') return false;
  const stack = typeof error.stack === 'string' ? error.stack : '';
  for (const line of stack.split('\n')) {
    if (!/^\s+at\s/.test(line)) continue;
    const m = line.match(URL_IN_FRAME);
    if (m) return m[0].startsWith(`${SITE}/`);
  }
  return typeof error.url === 'string' && error.url.startsWith(`${SITE}/`);
}

// "Uncaught SyntaxError: ..." (or "Uncaught (in promise) TypeError: ...") from
// the console: the error's name, or "error".
export function consoleErrorName(text) {
  const m = typeof text === 'string' ? text.match(/^Uncaught (?:\(in promise\) )?([A-Za-z]{1,40})\b/) : null;
  return m ? m[1] : 'error';
}

// Why this observation says nothing about the change, so the check could not
// run (no line, a non-zero exit), or null. No HTTP answer at all for / or
// /sw.js (the network, DNS, a time-out: the Mac, not the site), or the
// deadline passed before the app page was reached.
export function cannotRun(observed) {
  const o = observed && typeof observed === 'object' ? observed : {};
  if (o.root === null || (o.sw && typeof o.sw === 'object' && o.sw.status === null)) {
    return 'the site gave no answer at all';
  }
  if (o.timedOut && !o.reached) return 'it ran out of time before the app page was reached';
  return null;
}

// The verdict on one observation of the site (pure; the self-test feeds it
// canned ones). `observed`: {root, sw: {status, text}, reached, signIn: "ok" |
// "failed" | "unreached" | null, pages: {feed, collection, stats: true |
// false}, errors: [{name, stack} | {name, url}], timedOut}. A run cut off by its deadline says so,
// with what it saw until then (a step it never reached says nothing).
export function judge(observed, expected, secrets = []) {
  const o = observed && typeof observed === 'object' ? observed : {};
  const sw = o.sw && typeof o.sw === 'object' ? o.sw : {};
  const said = [];
  const add = (sentence) => { if (sentence) said.push(sentence); };
  if (!o.timedOut || o.root !== undefined) add(answered(o.root, 'The home page'));
  if (!o.timedOut || o.sw !== undefined) add(answered(sw.status, 'The service worker file'));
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
    if (!ours(e)) continue;
    const name = typeof e.name === 'string' && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'error';
    if (!names.has(name)) {
      names.add(name);
      add(`The page hit an uncaught ${name}.`);
    }
  }
  if (o.timedOut) add(OUT_OF_TIME);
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

// Look at the live site, filling `observed` as it goes (so a run cut off by
// the deadline still has what it saw) and `run.browser` once one is open.
// Throws only when the browser itself cannot be started (the Mac, not the
// site): the caller then prints nothing.
async function observe(email, password, expected, observed, run) {
  // A query nobody else sends, so no cache between here and GitHub answers.
  const stamp = Date.now();
  observed.root = (await fetchStatus(`${SITE}/?live-check=${stamp}`, false)).status;
  observed.sw = await fetchStatus(`${SITE}/sw.js?live-check=${stamp}`, true);
  // Nothing more is worth looking at while the site itself fails or gave no
  // answer, or while the version the ship should serve is not out yet (the
  // browser would see the old one).
  if (cannotRun(observed) || judge(observed, expected).failures.length || run.over) return observed;

  // playwright comes from the tools folder this runs in, not from beside the script.
  const require = createRequire(join(process.cwd(), 'live-check.cjs'));
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true });
  run.browser = browser;
  if (run.over) {
    await browser.close().catch(() => {});
    return observed;
  }
  try {
    // A fresh profile, and no service worker: what the network serves now.
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    // Kept only to judge where it came from: the name may be printed, the stack never.
    page.on('pageerror', (e) => observed.errors.push({
      name: e && typeof e.name === 'string' ? e.name : 'error',
      stack: e && typeof e.stack === 'string' ? e.stack : '',
    }));
    page.on('console', (msg) => {
      try {
        if (msg.type() !== 'error' || !/^Uncaught\b/.test(msg.text())) return;
        const where = msg.location();
        observed.errors.push({ name: consoleErrorName(msg.text()), url: where && typeof where.url === 'string' ? where.url : '' });
      } catch {
        // A message that cannot be read cannot be placed: not counted.
      }
    });
    try {
      await page.goto(`${SITE}/`, { waitUntil: 'domcontentloaded', timeout: WAIT_MS });
      await page.waitForFunction(() => typeof db !== 'undefined' && !!db.auth, null, { timeout: WAIT_MS });
      observed.reached = true;                  // from here a run out of time is the site's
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
    observed = { signIn: null, pages: {}, errors: [] };
    const run = { browser: null, over: false };
    let timer;
    const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve('late'), DEADLINE_MS); });
    try {
      const looking = observe(email, password, expected, observed, run);
      looking.catch(() => {});                  // once past the deadline, its end is nobody's
      const outcome = await Promise.race([looking, deadline]);
      if (outcome === 'late') {
        run.over = true;
        // What it saw until now, before the browser closes: a page wait that
        // fails because of the close must not add a sentence.
        observed = { ...JSON.parse(JSON.stringify(observed)), timedOut: true };
      }
    } finally {
      clearTimeout(timer);
      if (run.browser) await run.browser.close().catch(() => {});
    }
    if (run.over) {
      // What is still pending (a fetch, a page wait) must not hold the process.
      const why = cannotRun(observed);
      if (why) {
        process.stderr.write(`live check could not run: ${why}\n`, () => process.exit(2));
        return;
      }
      write(`${JSON.stringify(judge(observed, expected, secrets))}\n`, () => process.exit(0));
      return;
    }
  }
  const why = cannotRun(observed);
  if (why) throw new Error(why);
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
