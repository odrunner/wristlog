#!/usr/bin/env node
// Smoke test for deployed Supabase edge functions.
// Hits each function with a real request and checks the response status.
// Usage: node scripts/smoke-test-functions.js

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SUPABASE_URL = 'https://api.wrotate.com';
const ANON_KEY = 'sb_publishable_pxXMl4LD0xTLEqNKCZyQ5Q_qQfhNYbz';
const TEST_EMAIL = 'test@wrotate.com';
// Password from ~/.config/wrotate/test-account.env (WROTATE_TEST_PASS=…) or the
// env var — never a literal (the old one was public; rotated 2026-09-25).
const TEST_PASS = process.env.WROTATE_TEST_PASS || (() => {
  try {
    const f = readFileSync(join(homedir(), '.config/wrotate/test-account.env'), 'utf8');
    const m = f.match(/^WROTATE_TEST_PASS=["']?([^"'\n]+)/m);
    return m ? m[1].trim() : '';
  } catch { return ''; }
})();

// 1x1 white PNG for identify-watch test
const TINY_IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    const result = await fn();
    if (result.ok) {
      console.log(`  ✓ ${name} — ${result.status} (${result.ms}ms)`);
      passed++;
    } else {
      console.error(`  ✗ ${name} — ${result.status} ${result.body?.slice(0, 120) || ''}`);
      failed++;
    }
  } catch (err) {
    console.error(`  ✗ ${name} — ${err.message}`);
    failed++;
  }
}

// expectStatus asserts a specific status instead of any 2xx — used for the paths
// whose CORRECT behaviour is a rejection (403 on a not-owned watch, 400 on a
// missing id). Without it a silently-removed guard would still read as "passing".
async function callFn(path, opts = {}, expectStatus = null) {
  const start = Date.now();
  const resp = await fetch(`${SUPABASE_URL}/functions/v1/${path}`, opts);
  const ms = Date.now() - start;
  const body = await resp.text();
  const ok = expectStatus === null ? resp.ok : resp.status === expectStatus;
  return { ok, status: resp.status, ms, body };
}

async function getAuthToken() {
  const resp = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
    body: JSON.stringify({ email: TEST_EMAIL, password: TEST_PASS }),
  });
  const data = await resp.json();
  if (!data.access_token) throw new Error('Auth failed: ' + JSON.stringify(data));
  return data.access_token;
}

async function run() {
  console.log('\nSmoke testing deployed edge functions...\n');

  // Get auth token for authenticated endpoints
  let token;
  try {
    token = await getAuthToken();
    console.log('  ✓ Auth — got test user token\n');
  } catch (err) {
    console.error('  ✗ Auth — ' + err.message);
    console.error('\nCannot continue without auth token.\n');
    process.exit(1);
  }

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    apikey: ANON_KEY,
  };

  // --- Public functions (no auth needed) ---

  // The clock page's time check: no sign-in, the server's clock, never cached.
  await check('server-time (clock within 5 s, no-store)', async () => {
    const start = Date.now();
    const resp = await fetch(`${SUPABASE_URL}/functions/v1/server-time`);
    const body = await resp.text();
    let t = NaN;
    try { t = JSON.parse(body).t; } catch { /* reported below */ }
    const ok = resp.status === 200 && Math.abs(t - Date.now()) < 5000 && resp.headers.get('cache-control') === 'no-store';
    return { ok, status: resp.status, ms: Date.now() - start, body };
  });

  await check('share-collection (public)', () =>
    callFn('share-collection?u=testuser2')
  );

  await check('share-post (no id → 400)', async () => {
    const r = await callFn('share-post?id=');
    // 400 is expected (no post id), proves function is running
    return { ...r, ok: r.status === 400 };
  });

  await check('share-recap (public)', () =>
    callFn('share-recap?u=testuser2&m=2026-07')
  );

  // The month comes from a URL anyone can edit, so a malformed one must be
  // refused rather than reaching the date filters.
  await check('share-recap (bad month → 400)', async () => {
    const r = await callFn('share-recap?u=testuser2&m=nope');
    return { ...r, ok: r.status === 400 };
  });

  // A share token is the capability that lets a followers-only or private
  // profile share its own month, so an unknown one must resolve to nothing.
  await check('share-recap (bad token → 400)', async () => {
    const r = await callFn('share-recap?t=definitely-not-a-real-token');
    return { ...r, ok: r.status === 400 };
  });

  // A year page is reachable only through a share token: the guessable
  // ?u=<username>&m= form takes months alone.
  await check('share-recap (year via ?u= → 400)', async () => {
    const r = await callFn('share-recap?u=testuser2&m=2026');
    return { ...r, ok: r.status === 400 && r.body.includes('Nothing to show here') };
  });

  // A link preview whose image 404s renders as a grey box, so image mode
  // answers with an SVG even for a request that has no recap behind it.
  await check('share-recap (og image is always an SVG)', async () => {
    const r = await callFn('share-recap?u=nosuchuser&m=2026-07&img=1');
    return { ...r, ok: r.status === 200 && r.body.trimStart().startsWith('<svg') };
  });

  // A wishlist link is the capability itself, so an unknown or revoked token
  // must resolve to nothing rather than to somebody's list.
  await check('share-wishlist (bad token → 404)', async () => {
    const r = await callFn('share-wishlist?t=definitely-not-a-real-token');
    return { ...r, ok: r.status === 404 };
  });

  await check('share-wishlist (no token → 400)', async () => {
    const r = await callFn('share-wishlist?t=');
    return { ...r, ok: r.status === 400 };
  });

  // A link preview whose image 404s renders as a grey box, so image mode
  // answers with an SVG even for a token with nothing behind it.
  await check('share-wishlist (og image is always an SVG)', async () => {
    const r = await callFn('share-wishlist?t=nope&img=1');
    return { ...r, ok: r.status === 200 && r.body.trimStart().startsWith('<svg') };
  });

  // share-watches is the collection twin of share-wishlist: same token model,
  // same failure contract.
  await check('share-watches (bad token → 404)', async () => {
    const r = await callFn('share-watches?t=definitely-not-a-real-token');
    return { ...r, ok: r.status === 404 };
  });

  await check('share-watches (no token → 400)', async () => {
    const r = await callFn('share-watches?t=');
    return { ...r, ok: r.status === 400 };
  });

  await check('share-watches (og image is always an SVG)', async () => {
    const r = await callFn('share-watches?t=nope&img=1');
    return { ...r, ok: r.status === 200 && r.body.trimStart().startsWith('<svg') };
  });

  // Comment POSTs on the share pages: an unknown token must resolve to nothing
  // (no comment box for a revoked/guessed link), on both pages.
  for (const fn of ['share-wishlist', 'share-watches']) {
    await check(`${fn} (comment POST bad token → 404)`, async () => {
      const r = await callFn(`${fn}?t=nope`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: 'nope', name: 'A', body: 'b' }) });
      return { ...r, ok: r.status === 404 };
    });
  }

  // --- Authenticated functions ---

  await check('identify-watch (auth + tiny image)', () =>
    callFn('identify-watch', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ image: TINY_IMAGE }),
    })
  );

  // Facts mode only generates for a watch the caller owns (2026-07-25 audit S3).
  // A brand/model the test user cannot own must be rejected BEFORE any Gemini call,
  // so this costs nothing to run.
  await check('identify-watch facts (not-owned watch → 403)', () =>
    callFn('identify-watch', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        mode: 'facts',
        watchInfo: { brand: 'ZZ-Not-A-Real-Brand', model: 'zz-not-owned-model' },
      }),
    }, 403)
  );

  // recommend-wishlist rejects before any paid call: no token → 401, and an
  // undersized wishlist → 400. Both checks cost nothing to run.
  await check('recommend-wishlist (no auth → 401)', () =>
    callFn('recommend-wishlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ collection: [], wishlist: [] }),
    }, 401)
  );
  await check('recommend-wishlist (wishlist < 2 → 400)', () =>
    callFn('recommend-wishlist', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ collection: [], wishlist: [{ id: 'x', brand: 'B', name: 'N' }] }),
    }, 400)
  );

  await check('search-watch-image (auth)', () =>
    callFn('search-watch-image', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ query: 'Rolex Submariner', brand: 'Rolex', model: 'Submariner' }),
    })
  );

  await check('extract-url-meta (auth, non-admin → 403)', async () => {
    const r = await callFn('extract-url-meta', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ url: 'https://wrotate.com' }),
    });
    // 403 is expected — test user is not admin. Proves function runs & auth works.
    return { ...r, ok: r.status === 403 };
  });

  // Email transport. `quota_only` is a read-only introspection call — it sends
  // nothing — and reports which provider _shared/mailer.ts is serving (always
  // `ses` since Resend was retired 2026-08-31; a stale pre-retirement bundle
  // could still answer `resend`). Needs the cron secret, so export it to get the
  // full assertion: CAMPAIGN_TRIGGER_SECRET=… npm run test:smoke
  const cronSecret = process.env.CAMPAIGN_TRIGGER_SECRET;
  if (cronSecret) {
    await check('send-broadcast (quota_only → provider is ses)', async () => {
      const r = await callFn('send-broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-campaign-secret': cronSecret },
        body: JSON.stringify({ drain: true, quota_only: true }),
      });
      if (!r.ok) return r;
      let provider = null;
      try { provider = JSON.parse(r.body).provider; } catch { /* fall through */ }
      return { ...r, ok: provider === 'ses', body: `provider=${provider}` };
    });
  } else {
    // Without the secret we can still prove the function is deployed and its auth
    // gate works — the drain falls through to the admin-JWT check, which answers
    // 403 with no token. That beats skipping silently.
    await check('send-broadcast (no secret → 403)', () =>
      callFn('send-broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drain: true, quota_only: true }),
      }, 403)
    );
    console.log('    ↳ set CAMPAIGN_TRIGGER_SECRET to also assert the live provider');
  }

  // send-measure-reminders: with the secret, a dry run lists candidates without sending;
  // without it, the auth gate must answer 401.
  if (cronSecret) {
    await check('send-measure-reminders (dry_run → candidates list)', async () => {
      const r = await callFn('send-measure-reminders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-campaign-secret': cronSecret },
        body: JSON.stringify({ dry_run: true }),
      });
      if (!r.ok) return r;
      let n = null;
      try { n = JSON.parse(r.body).candidates?.length; } catch { /* fall through */ }
      return { ...r, ok: Number.isInteger(n), body: `candidates=${n}` };
    });
  } else {
    await check('send-measure-reminders (no secret → 401)', () =>
      callFn('send-measure-reminders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dry_run: true }),
      }, 401)
    );
  }

  // build-year-recap: no secret must answer 401 before any read. With the data
  // jobs' secret (DATA_TRIGGER_SECRET=… npm run test:smoke) a one-member dry
  // run computes and counts but stores nothing.
  await check('build-year-recap (no secret → 401)', () =>
    callFn('build-year-recap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ year: 2026, cutoff: '2026-12-05', dry_run: true, limit: 1 }),
    }, 401)
  );
  const dataSecret = process.env.DATA_TRIGGER_SECRET;
  if (dataSecret) {
    await check('build-year-recap (dry_run → counts)', async () => {
      const r = await callFn('build-year-recap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-campaign-secret': dataSecret },
        body: JSON.stringify({ year: 2026, cutoff: '2026-12-05', dry_run: true, limit: 1 }),
      });
      if (!r.ok) return r;
      let n = null;
      try { n = JSON.parse(r.body).processed; } catch { /* fall through */ }
      return { ...r, ok: Number.isInteger(n), body: `processed=${n}` };
    });
  } else {
    console.log('    ↳ set DATA_TRIGGER_SECRET to also run the build-year-recap dry run');
  }

  // --- Summary ---
  console.log(`\n  ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
