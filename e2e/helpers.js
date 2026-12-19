// ── E2E Test Helpers ─────────────────────────────────────────────────────
// Shared utilities for both mocked and integration Playwright tests.

/**
 * Mock all Supabase REST and Auth API calls via Playwright route interception.
 * Injects a fake authenticated session so the app boots without real credentials.
 *
 * @param {import('@playwright/test').Page} page
 * @param {object} opts
 * @param {object[]} opts.watches  - Watch rows to return from the API
 * @param {object[]} opts.logs     - Log rows to return
 * @param {object[]} opts.wishlist - Wishlist rows to return
 * @param {object}   opts.user     - Fake user object (id, email, etc.)
 * @param {object}   opts.profile  - Fake profile row (username, display_name, etc.)
 */
export async function mockSupabase(page, opts = {}) {
  const {
    watches = [],
    logs = [],
    wishlist = [],
    user = FAKE_USER,
    profile = FAKE_PROFILE,
    featuredId = null,
    badges = [],
  } = opts;

  const fakeSession = {
    access_token: 'fake-token-for-testing',
    refresh_token: 'fake-refresh',
    expires_in: 3600,
    token_type: 'bearer',
    user,
  };

  // ── Auth endpoints ──
  // Build a fake JWT so the Supabase client can parse it
  const b64 = (s) => Buffer.from(s).toString('base64url');
  const fakeJwt = [
    b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })),
    b64(JSON.stringify({
      sub: user.id, email: user.email, aud: 'authenticated',
      role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600,
      iat: Math.floor(Date.now() / 1000),
    })),
    'fakesig',
  ].join('.');
  fakeSession.access_token = fakeJwt;

  // ── Safety net: nothing under /rest/v1/ may escape to production ──
  // Playwright matches routes newest-first, so this is registered BEFORE every
  // specific route below and only answers what none of them claim. Without it,
  // unrouted calls (user_badges, brands, user_blocks, follow_requests,
  // touch_presence, peek_watch_fact, fact_impressions, the admin_* RPCs …) went
  // to the REAL API with the fake JWT — ~5,000 401s per full mocked run hit
  // production on 2026-08-22. GET/HEAD → [], POST → 201 [], others → 204.
  await page.route('**/rest/v1/**', route => {
    const m = route.request().method();
    if (m === 'GET' || m === 'HEAD') return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    if (m === 'POST') return route.fulfill({ status: 201, contentType: 'application/json', body: '[]' });
    return route.fulfill({ status: 204, body: '' });
  });
  await page.route('**/auth/v1/logout*', route => route.fulfill({ status: 204, body: '' }));
  // Edge functions too: retroactiveBadgeScan() fired send-badge-push 127× per
  // run against production. Specs that need a real shape (identify-watch) route
  // it themselves and take precedence.
  await page.route('**/functions/v1/**', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));

  await page.route('**/auth/v1/token*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fakeSession) })
  );

  await page.route('**/auth/v1/user', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(user) })
  );

  // Feed cards resolve their watch through the feed_watch_display RPC rather than
  // reading the watches table, so the row never carries price/insured_value/receipts
  // (see sql/2026-08-13-feed-watch-display.sql). Mirror that here by serving the same
  // fixtures trimmed to the display columns the RPC actually returns.
  await page.route('**/rest/v1/rpc/feed_watch_display*', route => {
    const DISPLAY_COLS = ['id', 'brand', 'name', 'color', 'image', 'ref', 'url',
                          'description', 'background', 'functions'];
    let ids = null;
    try { ids = JSON.parse(route.request().postData() || '{}').ids; } catch { /* return all */ }
    const rows = (Array.isArray(ids) ? watches.filter(w => ids.includes(w.id)) : watches)
      .map(w => Object.fromEntries(DISPLAY_COLS.filter(c => c in w).map(c => [c, w[c]])));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
  });

  // Own collection loads/saves through RPCs (private columns aren't table-readable).
  await page.route('**/rest/v1/rpc/my_watches*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(watches) }));
  await page.route('**/rest/v1/rpc/save_watches*', route => {
    let n = 0; try { n = (JSON.parse(route.request().postData() || '{}').p_rows || []).length; } catch { /* 0 */ }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(n) });
  });

  // ── REST API: watches, logs, wishlist ──
  await page.route('**/rest/v1/watches*', route => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(watches) });
    }
    // POST — return the posted body as a created object (with defaults)
    if (route.request().method() === 'POST') {
      try {
        const body = JSON.parse(route.request().postData() || '{}');
        const created = { id: 'watch-new-' + Date.now(), user_id: user.id, ...body };
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([created]) });
      } catch { /* fall through */ }
    }
    // PATCH/DELETE — accept and return empty
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.route('**/rest/v1/logs*', route => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(logs) });
    }
    if (route.request().method() === 'POST') {
      try {
        const body = JSON.parse(route.request().postData() || '{}');
        const created = { id: 'log-new-' + Date.now(), user_id: user.id, ...body };
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([created]) });
      } catch { /* fall through */ }
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.route('**/rest/v1/wishlist*', route => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(wishlist) });
    }
    if (route.request().method() === 'POST') {
      try {
        const body = JSON.parse(route.request().postData() || '{}');
        const created = { id: 'wish-new-' + Date.now(), user_id: user.id, ...body };
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([created]) });
      } catch { /* fall through */ }
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  // ── Profiles ──
  // Your OWN profile is read through the my_profile() RPC, not the table — the
  // private columns are revoked from `authenticated` on profiles (audit S1b).
  // Must be routed here or the call escapes the mock and hits production.
  await page.route('**/rest/v1/rpc/my_profile*', route => {
    const accept = route.request().headers()['accept'] || '';
    const body = accept.includes('vnd.pgrst.object') ? profile : [profile];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });

  await page.route('**/rest/v1/profiles*', route => {
    if (route.request().method() === 'GET') {
      // Return single object if Accept header requests it (.single() calls)
      const accept = route.request().headers()['accept'] || '';
      if (accept.includes('vnd.pgrst.object')) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(profile) });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([profile]) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(profile) });
  });

  // ── Timegrapher results & app feedback ──
  await page.route('**/rest/v1/timegrapher_results*', route => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    }
    if (route.request().method() === 'POST') {
      return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([{}]) });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });
  await page.route('**/rest/v1/app_feedback*', route =>
    route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([{}]) })
  );
  await page.route('**/rest/v1/timegrapher_tick_logs*', route =>
    route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([{}]) })
  );

  // ── Badges: STATEFUL user_badges ──
  // The mocked account is a new user, so retroactiveBadgeScan() awards the
  // starter badges on its first boot; those awards must stay on record for the
  // rest of the test (a reload must not re-award + re-push them). Seed with
  // `badges` to model an account that already has them (seen: true → no reveal).
  const _badgeRows = badges.map(b => ({ ...b }));
  await page.route('**/rest/v1/user_badges*', route => {
    const m = route.request().method();
    if (m === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(_badgeRows) });
    }
    if (m === 'POST') {
      let body = {};
      try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* ignore */ }
      const created = (Array.isArray(body) ? body : [body]).map((r, i) => ({ id: 'badge-' + (_badgeRows.length + i + 1), ...r }));
      _badgeRows.push(...created);
      return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(created) });
    }
    if (m === 'PATCH') {           // markBadgesSeen(): update({ seen: true })
      let body = {};
      try { body = JSON.parse(route.request().postData() || '{}'); } catch { /* ignore */ }
      if (body && body.seen === true) _badgeRows.forEach(r => { r.seen = true; });
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });

  // ── Bell poll: one RPC carries window + badge top-up + enrichment + DM count ──
  await page.route('**/rest/v1/rpc/notif_poll*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ notifications: [], badge_topup: [], dm_unread: 0 }) })
  );

  // ── Social: friends, follows, likes, comments, notifications, badges ──
  for (const table of ['friend_requests', 'follows', 'likes', 'comments', 'notifications', 'clubs', 'club_members', 'page_visits', 'feed_posts', 'review_prompt_events', 'internal_accounts', 'year_recap_testers', 'rate_limits', 'promo_config', 'promo_slots', 'promo_events']) {
    await page.route(`**/rest/v1/${table}*`, route =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
    );
  }

  // ── Wishlist shares — POST echoes the inserted row back, as PostgREST does ──
  await page.route('**/rest/v1/wishlist_shares*', route => {
    if (route.request().method() === 'POST') {
      try {
        const body = JSON.parse(route.request().postData() || '{}');
        const created = { views: 0, created_at: new Date().toISOString(), revoked_at: null, ...body };
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([created]) });
      } catch { /* fall through */ }
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  // ── Collection shares — same contract as wishlist_shares ──
  await page.route('**/rest/v1/collection_shares*', route => {
    if (route.request().method() === 'POST') {
      try {
        const body = JSON.parse(route.request().postData() || '{}');
        const created = { views: 0, created_at: new Date().toISOString(), revoked_at: null, ...body };
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([created]) });
      } catch { /* fall through */ }
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  // ── Share-link comments (owner reads; PATCH = soft delete) ──
  await page.route('**/rest/v1/share_comments*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
  );

  // ── Featured post RPC: return the configured active featured log id (or null) ──
  await page.route('**/rest/v1/rpc/featured_current*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(featuredId) })
  );

  // ── Supabase Realtime (websocket) — block to prevent connection errors ──
  await page.route('**/realtime/**', route => route.abort());
}

/**
 * Inject a fake Supabase auth session into localStorage so the app's
 * getSession() call succeeds without a real login.
 */
// opts.getSession = { delayMs, result }: make the patched getSession() settle
// after delayMs with `result` ({ data: { session }, error }) instead of the
// fixture session — the way to drive a slow, failed or missing refresh through
// the app's real boot code (the SDK's own refresh path is bypassed by the patch).
export async function injectSession(page, user = FAKE_USER, opts = {}) {
  const storageKey = 'sb-xnzweevzrojmouzhpwzv-auth-token';
  // Build a minimal valid JWT (header.payload.signature) so the Supabase
  // client's getSession() parses it without error.
  const b64 = (s) => Buffer.from(s).toString('base64url');
  const fakeJwt = [
    b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })),
    b64(JSON.stringify({
      sub: user.id, email: user.email, aud: 'authenticated',
      role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600,
      iat: Math.floor(Date.now() / 1000),
    })),
    'fakesig',
  ].join('.');

  const session = {
    access_token: fakeJwt,
    refresh_token: 'fake-refresh',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    expires_in: 3600,
    token_type: 'bearer',
    user,
  };
  await page.addInitScript((args) => {
    localStorage.setItem(args.key, JSON.stringify(args.session));

    // Suppress the anniversary popover. checkAnniversary() shows a blocking
    // overlay when a sample watch's purchase_date matches today's month/day
    // (e.g. the Speedmaster fixture's 2024-06-01 hits its anniversary every
    // June 1). It's pre-dismissed per watch per year via this localStorage key,
    // so set it for the known sample watch ids and the current year. Year is
    // read at runtime so this never rots. Without this the overlay intercepts
    // clicks on any date that lands on a fixture anniversary.
    const _annivYear = new Date().getFullYear();
    for (const _wid of ['watch-001', 'watch-002']) {
      localStorage.setItem(`wristlog_anniv_${_annivYear}_${_wid}`, '1');
    }

    // Suppress the "🎉 N badges unlocked" reveal modal. The mocked boot has no
    // earned badges on record (user_badges → []), so retroactiveBadgeScan()
    // awards the starter badges on EVERY run and maybeRevealBadges() pops a
    // blocking overlay a moment later. It only raced ahead of the nav clicks
    // once unrouted calls stopped leaving the process (a real 401 round trip to
    // production used to delay it). lastRevealedCount ≥ earnedCount → no reveal.
    localStorage.setItem('wr_badge_reveal_count', '999');

    // The Supabase JS client's getSession() rejects fake JWTs even when
    // stored in localStorage. Override createClient to patch getSession()
    // and onAuthStateChange() so the app boots with our fake session.
    const origDefineProperty = Object.defineProperty;
    let _patched = false;
    // Watch for the `supabase` global (set by the CDN UMD script) and
    // patch its createClient to inject our fake session.
    const _origCreateClient = null;
    Object.defineProperty(window, 'supabase', {
      configurable: true,
      set(val) {
        // The CDN sets window.supabase = { createClient, ... }
        if (val && val.createClient && !_patched) {
          _patched = true;
          const origCC = val.createClient;
          val.createClient = function() {
            const client = origCC.apply(this, arguments);
            const fakeSessionData = {
              data: {
                session: {
                  access_token: args.session.access_token,
                  refresh_token: args.session.refresh_token,
                  expires_at: args.session.expires_at,
                  expires_in: args.session.expires_in,
                  token_type: 'bearer',
                  user: args.session.user,
                },
              },
              error: null,
            };
            const gs = args.getSession;
            client.auth.getSession = () => gs
              ? new Promise(res => setTimeout(() => res(gs.result || fakeSessionData), gs.delayMs || 0))
              : Promise.resolve(fakeSessionData);
            client.auth.getUser = () => Promise.resolve({ data: { user: args.session.user }, error: null });
            const origOnAuth = client.auth.onAuthStateChange.bind(client.auth);
            client.auth.onAuthStateChange = (cb) => {
              // Fire INITIAL_SESSION immediately with our fake session
              setTimeout(() => cb('INITIAL_SESSION', fakeSessionData.data.session), 0);
              return origOnAuth(cb);
            };
            return client;
          };
        }
        origDefineProperty(window, 'supabase', { value: val, configurable: true, writable: true });
      },
      get() { return undefined; },
    });
  }, { key: storageKey, session, getSession: opts.getSession || null });
}

/**
 * Wait for the app to fully boot (auth screen hidden, nav visible).
 */
export async function waitForAppBoot(page) {
  await page.waitForSelector('#auth-screen', { state: 'hidden', timeout: 10_000 });
  await page.waitForSelector('nav', { state: 'visible', timeout: 5_000 });
}

/**
 * Load the page signed out and wait until the boot has shown #auth-screen.
 * For specs that stub app state over the signed-out page and hide the screen
 * themselves: getSession() can settle after page.goto() returns on a slower
 * machine (the CI runner), and would then put the screen back over the app
 * and swallow clicks (promo-recap, 2026-12-19).
 */
export async function openSignedOut(page) {
  await page.goto('/');
  await page.waitForFunction(() => document.getElementById('auth-screen').style.display === 'flex');
}

/**
 * Navigate to an in-app page by clicking its nav button. The wishlist left the
 * main nav 2026-11-06: it's reached through the Collection tab's segmented toggle.
 */
export async function navigateTo(page, pageName) {
  if (pageName === 'wishlist') {
    await page.click('nav button[data-page="collection"]');
    await page.click('#page-collection .coll-seg button[data-seg="wishlist"]');
  } else {
    await page.click(`nav button[data-page="${pageName}"]`);
  }
  await page.waitForSelector(`#page-${pageName}`, { state: 'visible', timeout: 5_000 });
}

// ── Fixtures ─────────────────────────────────────────────────────────────

export const FAKE_USER = {
  id: 'test-user-id-000',
  email: 'test@wrotate.com',
  aud: 'authenticated',
  role: 'authenticated',
  created_at: '2025-01-01T00:00:00Z',
  app_metadata: { provider: 'email' },
  user_metadata: { full_name: 'Test User' },
};

export const FAKE_PROFILE = {
  id: 'test-user-id-000',
  username: 'testuser',
  display_name: 'Test User',
  avatar_url: null,
  bio: 'Test account',
  profile_privacy: 'public',
  eula_accepted_at: '2025-01-01T00:00:00Z',
  theme_preference: 'light',
  username_set: true,
};

export const SAMPLE_WATCHES = [
  {
    id: 'watch-001',
    user_id: 'test-user-id-000',
    brand: 'Rolex',
    name: 'Submariner Date',
    ref: '126610LN',
    price: 9150,
    purchase_date: '2024-01-15',
    color: '#1a1a2e',
    image: null,
    url: null,
    tags: ['Dive'],
    straps: [{ id: 'strap-001', name: 'Oyster Bracelet', material: 'Steel', isOn: true }],
    owner: null,
    market_price: 13500,
    market_price_date: '2025-03-01',
    market_price_src: 'WatchCharts',
    watch_charts_url: null,
    price_history: [],
    warranty_expiry: '2029-01-15',
    has_box: true,
    has_papers: true,
    insurance: null,
    insured_value: null,
    insurance_notes: null,
    receipts: [],
    elo_rating: 1050,
    watch_privacy: null,
  },
  {
    id: 'watch-002',
    user_id: 'test-user-id-000',
    brand: 'Omega',
    name: 'Speedmaster Professional',
    ref: '310.30.42.50.01.001',
    price: 6550,
    purchase_date: '2024-06-01',
    color: '#1a1a2e',
    image: null,
    url: null,
    tags: ['Chronograph'],
    straps: [{ id: 'strap-002', name: 'Hesalite Bracelet', material: 'Steel', isOn: true }],
    owner: null,
    market_price: 5800,
    market_price_date: '2025-03-01',
    market_price_src: 'WatchCharts',
    watch_charts_url: null,
    price_history: [],
    warranty_expiry: '2029-06-01',
    has_box: true,
    has_papers: true,
    insurance: null,
    insured_value: null,
    insurance_notes: null,
    receipts: [],
    elo_rating: 980,
    watch_privacy: null,
  },
];

export const SAMPLE_LOGS = [
  {
    id: 'log-001',
    user_id: 'test-user-id-000',
    watch_id: 'watch-001',
    date: '2025-03-15',
    use_case: 'work',
    notes: 'Great lume on the Sub',
    strap_id: 'strap-001',
    photo_url: null,
    visibility: 'public',
    club_id: null,
    location: 'Travel',
  },
  {
    id: 'log-002',
    user_id: 'test-user-id-000',
    watch_id: 'watch-002',
    date: '2025-03-14',
    use_case: 'leisure',
    notes: null,
    strap_id: 'strap-002',
    photo_url: null,
    visibility: 'private',
    club_id: null,
  },
];
