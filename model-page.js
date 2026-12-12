// WRotate — shared model (reference) page renderer. Used by the app
// (index.html, #page-model) and the public page (w/index.html). One
// renderer, one look; the host supplies data (ctx) and handlers (h).
//   WRModelPage.render(el, ctx, h)
//   ctx: { m, o, st, facts, loggedIn, publicMode, canMeasure }
//   h:   { back, share, openModel(id, slug), brandExplore(brand), requestEdit(kind),
//          openWatch(id), measure(id), addToCollection(b, n), addToWishlist(b, n),
//          openPost(id), openModelFeed(id, brand, name), openShots(), openProfile(uid, username),
//          follow(uid, btn), isFollowing(uid), openApp, track(event, props) }
// One scroll, no tabs (2026-09-26 cut-down): your watch vs members → story →
// wrist shots → owners → references / calibres / spec → more from the brand.
(function () {
  const escHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const escAttr = escHtml;

  // Labels. The host page has a dictionary when a language was chosen (the app, and the
  // public /w/ and /b/ pages through /i18n/page.js): plain labels in the templates below
  // are translated as they land (the live translator), and tx() does the ones built around
  // a name or a count. With no dictionary everything here is plain English.
  // App Store / Google Play links for the PUBLIC pages (/w/, /b/). Never inside the
  // apps: there the reader already has it. `window` is absent when gen-sitemap.mjs
  // bakes the static copies, so those carry the links and a page opened inside an
  // app shell drops them on its first render.
  const inAppShell = () => typeof window !== 'undefined' && !!(window._nativeAppVersion || window._iosAppVersion || window._nativePlatform
    || (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.appAction));
  const storeLinks = (attr) => inAppShell() ? '' : `<div class="mp-stores"><span class="mp-sub">Get the app</span>
      <a class="btn btn-ghost btn-sm mp-store" ${attr}="store" data-store="ios" href="https://apps.apple.com/us/app/wrotate/id6760091102" target="_blank" rel="noopener noreferrer">App Store</a>
      <a class="btn btn-ghost btn-sm mp-store" ${attr}="store" data-store="android" href="https://play.google.com/store/apps/details?id=com.wrotate.app" target="_blank" rel="noopener noreferrer">Google Play</a></div>`;
  const tx = (s, vars) => (typeof window.tx === 'function' ? window.tx(s, vars)
    : vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)) : s);
  const lookup = s => (typeof window.i18nLookup === 'function' && window.i18nLookup(s)) || s;
  // A member's own name is never translated, even when it spells one of our labels: with a
  // dictionary it is written between the markers the translator steps over. Plain escape in English.
  const escUser = s => {
    const h = escHtml(s);
    if (!h || !window.WR_I18N || typeof window.i18nMine !== 'function') return h;
    window.i18nMine(String(s));
    return '<!--u-->' + h + '<!--/u-->';
  };

  // The stored translations of a model (watch_models.translations[lang]) laid over its English:
  // description and history; then, once the entry carries the extras marker, the spec values that
  // are words, the note under each reference (by position, so only while the list is the length it
  // was translated at) and the calibre labels that are words (by their English label). Anything
  // missing stays English. Same rules as modelTr() in index.html (tests/model-page-shared.test.js).
  function translatedModel(m, lang) {
    const t = m && lang && lang !== 'en' && m.translations && m.translations[lang];
    if (!t || typeof t !== 'object') return m;
    const pick = k => (typeof t[k] === 'string' && t[k].trim()) || m[k];
    const out = Object.assign({}, m, { description: pick('description'), history: pick('history') });
    if (t.extras) {
      if (t.specs && typeof t.specs === 'object' && m.specs) {
        out.specs = Object.assign({}, m.specs);
        for (const k of Object.keys(t.specs)) if (typeof t.specs[k] === 'string' && t.specs[k].trim() && m.specs[k]) out.specs[k] = t.specs[k];
      }
      if (Array.isArray(t.ref_notes) && Array.isArray(m.refs_by_era) && t.ref_notes.length === m.refs_by_era.length)
        out.refs_by_era = m.refs_by_era.map((r, i) => (r && r.note && typeof t.ref_notes[i] === 'string' && t.ref_notes[i].trim()) ? Object.assign({}, r, { note: t.ref_notes[i] }) : r);
      if (t.cals && typeof t.cals === 'object' && Array.isArray(m.calibers_by_era))
        out.calibers_by_era = m.calibers_by_era.map(c => (c && typeof t.cals[c.caliber] === 'string' && t.cals[c.caliber].trim()) ? Object.assign({}, c, { caliber: t.cals[c.caliber] }) : c);
    }
    return out;
  }
  // A brand's story the same way (brand_pages.translations[lang]: description + history).
  function translatedBrand(b, lang) {
    const t = b && lang && lang !== 'en' && b.translations && b.translations[lang];
    if (!t || typeof t !== 'object') return b;
    const pick = k => (typeof t[k] === 'string' && t[k].trim()) || b[k];
    return Object.assign({}, b, { description: pick('description'), history: pick('history') });
  }

  // Stored images are 1500 px originals (~170-245 KB). Supabase Storage render
  // transforms downscale on the fly — /storage/v1/render/image/public/media/…?
  // width=…&height=…&resize=cover returns the box at 2x DPR (never upscaled).
  // data-full carries the original: on any transform error the capture
  // listener below swaps it back in — the same fallback pattern as
  // index.html's initThumbFallback (both listeners are idempotent, so the pair
  // coexists inside the app).
  const MEDIA_MARKER = '/storage/v1/object/public/media/';
  function imgSrcAttrs(url, w, h) {
    if ((url || '').indexOf(MEDIA_MARKER) < 0) return `src="${escAttr(url)}"`;
    const t = url.replace(MEDIA_MARKER, '/storage/v1/render/image/public/media/')
      + (url.indexOf('?') >= 0 ? '&' : '?') + `width=${w}&height=${h}&resize=cover`;
    return `src="${escAttr(t)}" data-full="${escAttr(url)}"`;
  }
  document.addEventListener('error', e => {
    const el = e.target;
    if (!el || el.tagName !== 'IMG') return;
    const full = el.getAttribute('data-full');
    if (!full || el.getAttribute('src') === full) return;
    el.removeAttribute('data-full');
    el.src = full;
    e.stopPropagation();
  }, true);

// ── helpers — VERBATIM mirrors of wrotate_test.js (tests/model-page-shared.test.js) ──
function fmtRate(r) {
  const x = Number(r);
  if (!Number.isFinite(x)) return '—';
  // Sign derived AFTER rounding (audit F7): -0.04 used to render as "-0.0 s/d"
  const mag = Math.abs(x).toFixed(1);
  return `${mag === '0.0' ? '' : x > 0 ? '+' : '-'}${mag} s/d`;
}

function featuredFactIndex(count, now = new Date()) {
  const n = Number(count) || 0;
  if (n <= 0) return -1;
  const start = new Date(now.getFullYear(), 0, 0);
  const day = Math.floor((now - start) / 86400000);
  return day % n;
}

function rateStrip(members, you, med) {
  const vals = (members || []).map(Number).filter(Number.isFinite);
  const y = (you == null || you === '') ? NaN : Number(you);
  const all = Number.isFinite(y) ? vals.concat(y) : vals;
  if (!all.length) return null;
  const lo0 = Math.max(-30, Math.min(-5, ...all)), hi0 = Math.min(30, Math.max(5, ...all));
  const step = hi0 - lo0 <= 25 ? 5 : 10;
  const lo = Math.floor(lo0 / step) * step, hi = Math.ceil(hi0 / step) * step;
  const pct = v => Math.round(((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * 1000) / 10;
  const ticks = [];
  for (let t = lo; t <= hi; t += step) ticks.push({ v: t, pct: pct(t) });
  const rows = [];
  const dots = vals.slice().sort((a, b) => a - b).map(v => {
    const p = pct(v);
    let r = 0;
    while (r < 3 && rows[r] != null && p - rows[r] < 3) r++;
    rows[r] = p;
    return { v, pct: p, row: r, clamped: v < lo || v > hi };
  });
  const m = (med == null || med === '') ? NaN : Number(med);
  return { lo, hi, step, ticks, dots, you: Number.isFinite(y) ? pct(y) : null, med: Number.isFinite(m) ? pct(m) : null };
}

// "Apple" + "Apple Watch" reads "Apple Apple Watch": a model whose name already
// opens with its brand is shown by the name alone.
function modelFullName(brand, name) {
  const b = String(brand || '').trim(), n = String(name || '').trim();
  if (!b) return n;
  const lb = b.toLowerCase(), ln = n.toLowerCase();
  if (ln === lb || ln.startsWith(lb + ' ')) return n;
  return n ? `${b} ${n}` : b;
}

function agoText(iso, now = new Date()) {
  const t = Date.parse(iso || '');
  if (!Number.isFinite(t)) return '';
  const d = Math.floor((now - t) / 86400000);
  if (d <= 0) return 'today';
  if (d === 1) return 'yesterday';
  if (d < 14) return `${d} days ago`;
  if (d < 60) return `${Math.round(d / 7)} weeks ago`;
  if (d < 730) return `${Math.round(d / 30)} months ago`;
  return `${Math.round(d / 365)} years ago`;
}


const minus = v => String(v).replace('-', '−');
const rateNum = r => minus(fmtRate(r).replace(' s/d', ''));
const plural = (n, one, many) => `${n} ${Number(n) === 1 ? one : (many || one + 's')}`;

// The members' strip: one dot per member (their typical reading), a dashed
// median line, and the viewer's own last reading as a gold marker.
function stripHtml(s) {
  const tick = (t, i) => `<span class="mp-tick${i === 0 ? ' first' : i === s.ticks.length - 1 ? ' last' : ''}" style="left:${t.pct}%;">${t.v > 0 ? '+' + t.v : minus(t.v)}</span>`;
  return `<div class="mp-strip" aria-hidden="true">
      <div class="mp-axis"></div>
      ${s.med != null ? `<div class="mp-med" style="left:${s.med}%;"></div>` : ''}
      ${s.dots.map(d => `<div class="mp-dot r${d.row}" style="left:${d.pct}%;"></div>`).join('')}
      ${s.you != null ? `<div class="mp-you" style="left:${s.you}%;"></div>` : ''}
    </div>
    <div class="mp-ticks">${s.ticks.map(tick).join('')}</div>`;
}

function renderModelPage(el, ctx, h) {
  const { m, o, st, facts } = ctx;
  const key = m.id || m.slug;
  if (el._mpHistoryOpenFor && el._mpHistoryOpenFor !== key) el._mpHistoryOpenFor = null;
  const loggedIn = !!ctx.loggedIn, publicMode = !!ctx.publicMode;
  const sp = m.specs || {};
  const owners = (st.owners ?? o.total_owners) || 0;
  const mine = st.mine || [];
  const isOwner = mine.length > 0;
  const refs = Array.isArray(m.refs_by_era) ? m.refs_by_era : [];
  const cals = Array.isArray(m.calibers_by_era) ? m.calibers_by_era : [];

  // ── Hero ──
  const heroImg = m.hero_image || (st.photos || [])[0] || '';
  const ref = (refs.length ? refs[refs.length - 1].reference : '') || st.top_ref || '';
  const agg = st.specs_agg || {};
  const captionBits = [sp.type ? sp.type.replace(/ watch$/i, '') : '', sp.size || (agg.case_diameter ? agg.case_diameter.v : ''),
    sp.water_resistance || (agg.water_resistance ? agg.water_resistance.v : ''),
    agg.movement_type ? agg.movement_type.v : '',
    (o.era_min && o.era_max && o.era_min !== o.era_max) ? `${o.era_min}–${o.era_max}` : ''].filter(Boolean);
  const hero = `<div class="u-h-45 u-bg-surface2" style="position:relative;overflow:hidden;">
    ${heroImg ? `<img ${imgSrcAttrs(heroImg, 960, 360)} alt="" fetchpriority="high" class="u-w-100pct u-h-100pct u-of-cover" style="position:absolute;inset:0;">` : ''}
    <div class="u-bg-linear-gradient-to-right-color-mix-in-srgb-black-90pct-transparent-0pct-color-mix-in-srgb-black-35pct-transparent-55pct-color-mix-in-srgb-black-10pct-transparent-100pct" style="position:absolute;inset:0;pointer-events:none;"></div>
    <div class="u-justify-space-between u-fs-sm u-c-mix-white-85 u-d-flex" style="position:absolute;top:var(--size-3-5);left:var(--size-4);right:var(--size-4);">
      <span class="u-d-flex u-gap-2">${publicMode ? '' : '<span role="button" tabindex="0" class="u-cur-pointer" data-mp="back">‹ Back</span>'}</span>
      <span role="button" tabindex="0" class="u-cur-pointer" data-mp="share">Share</span>
    </div>
    <div style="position:absolute;left:var(--size-4);bottom:var(--size-3-5);right:var(--size-4);pointer-events:none;">
      <div class="u-fs-2xs u-fw-semibold u-ls-wide u-tt-uppercase u-c-gold-lt">${escHtml(m.brand)}${ref ? ' · ' + tx('Ref. {ref}', { ref: escHtml(ref) }) : ''}</div>
      <h1 class="mp-title">${escHtml(m.name)}</h1>
      <div class="u-fs-xs u-c-mix-white-70">${escHtml(captionBits.join(' · '))}</div>
    </div>
  </div>${m.hero_image && m.hero_credit ? `<div class="u-fs-3xs u-c-muted u-ta-right u-pt-1 u-pr-2-5 u-pb-0 u-pl-2-5 u-bg-bg">${escHtml(m.hero_credit)}</div>` : ''}`;

  const desc = m.description && m.history ? `<p class="mp-desc">${escHtml(m.description)}</p>` : '';
  const solo = isOwner && owners <= 1 ? `<div class="mp-solo">You're the only member with one</div>` : '';

  // ── Your watch / how they run ──
  // Model-level readings when >= 3 members measured one; else the same
  // calibre across every model (model_stats decides, floors included).
  const acc = st.accuracy, cal = st.caliber;
  const pool = acc || cal;
  const calLabel = cal ? String(cal.key || '').toUpperCase() : '';
  const me = isOwner ? mine[0] : null;
  const myRate = me && me.last_rate != null ? Number(me.last_rate) : null;
  let yours = '';
  if (me || pool) {
    const s = pool ? rateStrip(pool.members, myRate, pool.med) : null;
    const within = pool ? (pool.members || []).filter(v => Math.abs(Number(v)) <= 5).length : 0;
    let head, big, sub;
    if (me) {
      const refBits = [me.ref, me.caliber ? tx('cal. {n}', { n: me.caliber }) : ''].filter(Boolean).join(' · ');
      head = `<div class="mp-yours-top u-cur-pointer" role="button" tabindex="0" data-mp="watch" data-id="${escAttr(me.id)}"><div class="mp-eyebrow">${tx('Your {name}', { name: escHtml(m.name) })} ›</div>${refBits ? `<div class="mp-yours-ref">${escHtml(refBits)}</div>` : ''}</div>`;
      if (myRate != null) {
        big = `<div class="mp-rate"><span class="mp-rate-v">${rateNum(myRate)}</span><span class="mp-rate-u">s/day</span></div>`;
        const when = agoText(me.last_at);
        sub = [when ? tx('Measured {when}', { when: lookup(when) }) : '', me.last_amp ? tx('{n}° amplitude', { n: me.last_amp }) : ''].filter(Boolean).join(' · ');
      } else {
        big = `<div class="mp-rate-none">Not measured yet</div>`;
        sub = pool ? 'Measure it to see where it sits among members’ watches.' : '';
      }
    } else {
      head = `<div class="mp-eyebrow">${acc ? 'How they run' : tx('How calibre {cal} runs', { cal: escHtml(calLabel) })}</div>`;
      big = `<div class="mp-rate"><span class="mp-rate-v">${rateNum(pool.med)}</span><span class="mp-rate-u">s/day median</span></div>`;
      const nm = Number(pool.n_members);
      sub = [nm === 1 ? (acc ? tx('1 member measured theirs') : tx('1 member measured one'))
        : (acc ? tx('{n} members measured theirs', { n: pool.n_members }) : tx('{n} members measured one', { n: pool.n_members })),
        tx('{k} of {n} within ±5 s/d', { k: within, n: pool.n_members })].join(' · ');
    }
    // Each tx() call names its string outright: the extractor reads literal first arguments only.
    const one = pool && Number(pool.n_members) === 1;
    const lv = pool ? { n: pool.n_members, name: escHtml(m.name), cal: escHtml(calLabel), med: rateNum(pool.med) } : null;
    const legend = pool ? `<div class="mp-legend">
        <div class="mp-legend-row"><span class="mp-key-dot"></span><span>${acc
          ? (one ? tx('1 member’ {name} · median <b>{med}</b> s/d', lv) : tx('{n} members’ {name} · median <b>{med}</b> s/d', lv))
          : (one ? tx('1 member’ calibre {cal} watches · median <b>{med}</b> s/d', lv) : tx('{n} members’ calibre {cal} watches · median <b>{med}</b> s/d', lv))}</span></div>
        ${myRate != null ? `<div class="mp-legend-row"><span class="mp-key-you"></span><span>Your watch</span></div>` : ''}
      </div>
      <div class="mp-note">${tx('Each dot is one member’s typical reading.')}${acc ? '' : ' ' + (Number(cal.n_models) === 1
          ? tx('Not enough members have measured a {name} yet, so this compares the movement inside — 1 model on WRotate.', { name: escHtml(m.name) })
          : tx('Not enough members have measured a {name} yet, so this compares the movement inside — {n} models on WRotate.', { name: escHtml(m.name), n: cal.n_models }))}</div>`
      : `<div class="mp-note">Once 3 members have measured one, you’ll see how yours compares.</div>`;
    yours = `<section class="mp-yours" id="mp-yours">${head}${big}${sub ? `<div class="mp-note">${escHtml(sub)}</div>` : ''}${s ? stripHtml(s) : ''}${legend}</section>`;
  }

  // ── Story: history + fact pull-quote ──
  if (el._mpFactFor !== key) { el._mpFactFor = key; el._mpFactIdx = featuredFactIndex(facts.length); }
  const fi = facts.length ? ((el._mpFactIdx || 0) % facts.length) : -1;
  const storyText = (m.history || m.description || '').trim();
  const histOpen = el._mpHistoryOpenFor === key;
  let story = '';
  if (storyText || fi >= 0) {
    story = `<section id="mp-story" class="mp-sec">
      ${storyText ? `<h2 class="mp-sec-h mp-sec-gap">The story</h2>
        <div id="mp-history" class="mp-history${histOpen ? ' open' : ''}">${escHtml(storyText)}</div>
        <button type="button" id="mp-history-toggle" data-mp="history" class="mp-link hidden">${histOpen ? 'Less' : 'Read the full history'}</button>` : ''}
      ${fi >= 0 ? `<div class="mp-quote mp-fact${storyText ? ' mp-fact-gap' : ''}">
        ${facts.length > 1 ? `<button type="button" data-mp="fact-prev" aria-label="Previous fact" class="mp-fact-nav">‹</button>` : ''}
        <div class="u-flex-1 u-minw-0">
          <div id="mp-fact-kicker" class="mp-eyebrow">Fun fact · ${fi + 1} of ${facts.length}</div>
          <div id="mp-fact-body" class="mp-fact-body">${escHtml(facts[fi])}${publicMode ? ' …' : ''}</div>
        </div>
        ${facts.length > 1 ? `<button type="button" data-mp="fact-next" aria-label="Next fact" class="mp-fact-nav">›</button>` : ''}
      </div>` : ''}
    </section>`;
  }

  // ── Wrist shots (public posts) ──
  const shots = (st.shots || []).slice(0, 6);
  const shotsHtml = shots.length ? `<section class="mp-sec" id="mp-shots">
      <div class="mp-sec-hrow"><h2 class="mp-sec-h">${publicMode ? 'On members’ wrists' : '<button type="button" class="mp-hbtn" data-mp="shots-feed">On members’ wrists</button>'}</h2><button type="button" class="mp-link" data-mp="shots-all">${plural(st.shots_total || shots.length, 'photo')}</button></div>
      <div class="mp-shots">${shots.map(p => `<button type="button" class="mp-shot" data-mp="post" data-id="${escAttr(p.id)}" aria-label="Open post"><img ${imgSrcAttrs(p.url, 240, 240)} alt="" loading="lazy"></button>`).join('')}</div>
      ${!publicMode && Number(st.shots_shared) > 0 ? '<div class="mp-note">Includes posts shared with you. Others see only what they’re allowed to.</div>' : ''}
    </section>` : '';

  // ── Owners you can follow (model_owners: names only where privacy allows) ──
  const vis = (o.visible || []).slice(0, 5);
  let ownersHtml = '';
  if (vis.length || owners > 1) {
    const row = v => {
      const name = v.display_name || v.username || 'Member';
      const init = escHtml(String(name).trim().charAt(0).toUpperCase() || '?');
      const followBtn = !publicMode && loggedIn && h && h.isFollowing
        ? (h.isFollowing(v.user_id) ? `<span class="mp-following">Following</span>`
          : `<button type="button" class="follow-btn follow" data-mp="follow" data-uid="${escAttr(v.user_id)}">Follow</button>`) : '';
      return `<div class="mp-owner" role="button" tabindex="0" data-mp="owner" data-uid="${escAttr(v.user_id)}" data-username="${escAttr(v.username || '')}">
        <span class="mp-owner-av">${v.avatar_url ? `<img src="${escAttr(v.avatar_url)}" alt="">` : init}</span>
        <span class="mp-owner-txt"><span class="mp-owner-name">${v.display_name || v.username ? escUser(name) : escHtml(name)}</span>${v.username ? `<span class="mp-owner-meta">@${escHtml(v.username)}</span>` : ''}</span>
        ${followBtn}
      </div>`;
    };
    ownersHtml = `<section class="mp-sec" id="mp-owners">
      <h2 class="mp-sec-h">${owners === 1 ? tx('1 member owns one') : tx('{n} members own one', { n: owners })}</h2>
      <div class="mp-sub mp-sec-gap">${vis.length ? (publicMode ? 'Public collections' : 'Owners whose collections you can see') : (publicMode ? 'No public collections yet.' : 'Their collections aren’t visible to you.')}</div>
      ${vis.length ? `<div class="mp-list">${vis.map(row).join('')}</div>` : ''}
    </section>`;
  }

  // ── References, calibres, spec ──
  const refsHtml = refs.length ? `<section class="mp-sec" id="mp-refs">
      <h2 class="mp-sec-h mp-sec-gap">References by era</h2>
      <div class="mp-list">${refs.map(r => {
        // Your own reference is a link to your watch (with two of a model, the one with this reference).
        const refKey = String(r.reference || '').trim().toUpperCase();
        const myW = refKey ? mine.find(w => String(w.ref || '').trim().toUpperCase() === refKey) : null;
        const yoursRef = !!myW;
        return `<div class="mp-ref${yoursRef ? ' mine u-cur-pointer' : ''}"${yoursRef ? ` role="button" tabindex="0" data-mp="watch" data-id="${escAttr(myW.id)}"` : ''}><div class="mp-ref-top"><b>${escHtml(r.reference || '')}</b><span class="mp-sub">${escHtml(r.years || '')}</span></div>
          ${yoursRef || r.note ? `<div class="mp-ref-note">${yoursRef ? '<span class="mp-ref-yours">Yours</span><span class="mp-ref-yours" aria-hidden="true"> ›</span> ' : ''}${escHtml(r.note || '')}</div>` : ''}</div>`;
      }).join('')}</div>
    </section>` : '';
  // Movements by era — its own heading, so the chips don't read as more reference numbers.
  const calsHtml = cals.length ? `<section class="mp-sec" id="mp-cals">
      <h2 class="mp-sec-h mp-sec-gap">Calibres by era</h2>
      <div class="mp-cals">${cals.map(c => `<span class="mp-cal"><b>${escHtml(c.caliber || '')}</b>${c.years ? `<span class="mp-sub">${escHtml(c.years)}</span>` : ''}</span>`).join('')}</div>
    </section>` : '';
  const refRows = [['Size', sp.size], ['Water resistance', sp.water_resistance], ['Movement', sp.movement], ['Materials', sp.materials]].filter(r => r[1]);
  const aggRows = [['caliber', 'Calibre'], ['case_diameter', 'Case'], ['water_resistance', 'Water resistance'], ['movement_type', 'Movement'], ['case_material', 'Material'], ['year_range', 'Produced']]
    .filter(([k]) => agg[k]).map(([k, l]) => [l, agg[k].v]);
  const specRows = refRows.length ? refRows : aggRows;
  const specHtml = specRows.length ? `<section class="mp-sec" id="mp-spec">
      <h2 class="mp-sec-h mp-sec-gap">${refRows.length ? 'Reference spec' : 'From members’ watches'}</h2>
      <div class="mp-specs">${specRows.map(([l, v]) => `<div class="mp-spec"><div class="l">${l}</div><div class="v">${escHtml(v)}</div></div>`).join('')}</div>
    </section>` : '';

  // ── More from brand ── (public: a real link to the brand page when it has one)
  const rel = (st.related || []).slice(0, 4);
  const brandLink = publicMode
    ? (ctx.brandSlug ? `<a class="mp-link" href="/b/${escAttr(ctx.brandSlug)}/">All ${escHtml(m.brand)} watches</a>` : '')
    : `<button type="button" class="mp-link" data-mp="brand" data-brand="${escAttr(m.brand)}">All ${st.brand_models || rel.length + 1} models</button>`;
  const more = rel.length ? `<section class="mp-sec" id="mp-more">
      <div class="mp-sec-hrow"><h2 class="mp-sec-h">More from ${escHtml(m.brand)}</h2>${brandLink}</div>
      <div class="mp-rel">${rel.map(r => `<button type="button" class="mp-rel-card" data-mp="model" data-id="${escAttr(r.id)}" data-slug="${escAttr(r.slug || '')}"><span class="mp-rel-name">${escHtml(r.name)}</span><span class="mp-sub">${plural(r.owners, 'member')}</span></button>`).join('')}</div>
    </section>` : '';

  // ── Request an edit + action bar ──
  const reqEdit = publicMode ? '' : `<div class="mp-edit"><button class="mp-pill" data-mp="edit" data-kind="page edit"><span class="u-fs-xs">✎</span><span>Request an edit</span></button></div>`;
  const wl = st.wishlisted_by_me;
  let actions = '';
  if (publicMode) {
    actions = storeLinks('data-mp') + `<div class="mp-actions"><button class="btn btn-primary btn-lg mp-act" data-mp="app">Track yours on WRotate</button></div>`;
  } else if (loggedIn && isOwner) {
    const n = mine.length > 1 ? ` (${mine.length})` : '';
    actions = `<div class="mp-actions">${ctx.canMeasure
      ? `<button class="btn btn-primary btn-lg mp-act" data-mp="measure" data-id="${escAttr(me.id)}">${myRate != null ? 'Measure again' : 'Measure it'}</button>
         <button class="btn btn-ghost btn-lg mp-act" data-mp="watch" data-id="${escAttr(me.id)}">${tx('Open your watch')}${n}</button>`
      : `<button class="btn btn-primary btn-lg mp-act" data-mp="watch" data-id="${escAttr(me.id)}">${tx('Open your {name}', { name: escHtml(m.name) })}${n}</button>`}</div>`;
  } else if (loggedIn) {
    actions = `<div class="mp-actions">
      <button class="btn btn-primary btn-lg mp-act" data-mp="collect">I own one</button>
      ${wl ? `<button class="btn btn-ghost btn-lg mp-act" disabled>♥ On your wishlist</button>`
           : `<button class="btn btn-ghost btn-lg mp-act" data-mp="wish">♡ Want one</button>`}</div>`;
  }

  el.innerHTML = hero + desc + solo + yours + story + shotsHtml + ownersHtml + refsHtml + calsHtml + specHtml + more + reqEdit + actions;
  if (!el._mpBound) {
    el._mpBound = true;
    const act = (e, t) => {
      const H = el._mpHandlers, d = t.dataset, c = el._mpCtx;
      const fs = c.facts, mm = c.m, pub = !!c.publicMode;
      switch (d.mp) {
        case 'store': if (H.track) H.track('store_link_click', { store: d.store, model: mm.slug }); break;   // the link itself navigates
        case 'back': H.back && H.back(); break;
        case 'share': H.share && H.share(); break;
        case 'fact-prev':
        case 'fact-next': {
          if (!fs.length) break;
          const step = d.mp === 'fact-prev' ? -1 : 1;
          el._mpFactIdx = (((el._mpFactIdx || 0) + step) % fs.length + fs.length) % fs.length;
          const k = el.querySelector('#mp-fact-kicker'), bd = el.querySelector('#mp-fact-body');
          if (k) k.textContent = `Fun fact · ${el._mpFactIdx + 1} of ${fs.length}`;
          if (bd) bd.textContent = fs[el._mpFactIdx] + (pub ? ' …' : '');
          if (H.track) H.track('model_fact_next', { model: mm.slug, index: el._mpFactIdx, dir: step });
          break;
        }
        case 'history': {
          const hist = el.querySelector('#mp-history');
          if (!hist) break;
          const k = mm.id || mm.slug;
          const open = el._mpHistoryOpenFor === k;
          el._mpHistoryOpenFor = open ? null : k;
          hist.classList.toggle('open', !open);
          t.textContent = open ? 'Read the full history' : 'Less';
          if (!open && H.track) H.track('model_history_expand', { model: mm.slug, overflowed: true });
          break;
        }
        case 'model': H.openModel && H.openModel(d.id, d.slug); break;
        case 'brand': H.brandExplore && H.brandExplore(d.brand); break;
        case 'edit': H.requestEdit && H.requestEdit(d.kind); break;
        case 'watch': H.openWatch && H.openWatch(d.id); break;
        case 'measure': H.measure && H.measure(d.id); break;
        case 'post': H.openPost && H.openPost(d.id); if (H.track) H.track('model_shot_open', { model: mm.slug }); break;
        // The section title filters the Feed to this model; the photo count opens
        // the image-only grid. The public page has neither: its count falls back
        // to the homepage / sign-in.
        case 'shots-feed':
          if (H.openModelFeed) H.openModelFeed(mm.id, mm.brand, mm.name);
          if (H.track) H.track('model_shots_feed', { model: mm.slug });
          break;
        case 'shots-all':
          if (H.openShots) H.openShots();
          else if (H.openApp) H.openApp();
          if (H.track) H.track('model_shots_grid', { model: mm.slug });
          break;
        case 'owner': H.openProfile && H.openProfile(d.uid, d.username); break;
        case 'follow': e.stopPropagation(); H.follow && H.follow(d.uid, t); if (H.track) H.track('model_owner_follow', { model: mm.slug }); break;
        case 'collect': H.addToCollection && H.addToCollection(mm.brand, mm.name); break;
        case 'wish': H.addToWishlist && H.addToWishlist(mm.brand, mm.name); break;
        case 'app': if (H.track) H.track('model_app_cta', { model: mm.slug }); H.openApp && H.openApp(); break;
      }
    };
    el.addEventListener('click', e => {
      const t = e.target.closest('[data-mp]');
      if (!t || !el.contains(t) || !el._mpHandlers) return;
      act(e, t);
    });
    el.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('button, a')) return;   // native controls already click
      const t = e.target.closest('[role="button"][data-mp]');
      if (!t || !el.contains(t) || !el._mpHandlers) return;
      e.preventDefault();
      act(e, t);
    });
  }
  el._mpHandlers = h || {};
  el._mpCtx = ctx;
  // Show the expand toggle only when the clamped paragraph actually overflows.
  requestAnimationFrame(() => {
    const hist = el.querySelector('#mp-history'), tg = el.querySelector('#mp-history-toggle');
    if (hist && tg) tg.classList.toggle('hidden', !(histOpen || hist.scrollHeight > hist.clientHeight + 1));
  });
}

// ── Brand page (2026-11-15) ── the app's #page-brand and the public /b/<slug>/.
//   WRModelPage.renderBrand(el, ctx, h)
//   ctx: { b (brand_page().brand, translated by the host), d (the rest of brand_page()), publicMode }
//   h:   { back, share, openModel(id, slug), openPost(id), openBrandFeed(brand), openShots(), openApp, track(event, props) }
// One scroll: hero → description → how members' watches run → story → models
// with a photo → the other models → wrist shots.
const BP_MORE = 8;   // models without a photo shown before the show-all link
function renderBrandPage(el, ctx, h) {
  const b = ctx.b || {}, d = ctx.d || {};
  const publicMode = !!ctx.publicMode;
  const key = b.id || b.slug;
  if (el._bpFor !== key) { el._bpFor = key; el._bpHistOpen = false; el._bpAll = false; }
  const models = d.models || [];
  const pics = models.filter(m => m.hero_image), plain = models.filter(m => !m.hero_image);
  const owners = Number(d.owners) || 0;
  const hero = d.hero || {};

  const caption = [models.length === 1 ? tx('1 model on WRotate') : tx('{n} models on WRotate', { n: models.length }),
    owners ? (owners === 1 ? tx('1 member owns one') : tx('{n} members own one', { n: owners })) : ''].filter(Boolean);
  const heroHtml = `<div class="u-h-45 u-bg-surface2" style="position:relative;overflow:hidden;">
    ${hero.image ? `<img ${imgSrcAttrs(hero.image, 960, 360)} alt="" fetchpriority="high" class="u-w-100pct u-h-100pct u-of-cover" style="position:absolute;inset:0;">` : ''}
    <div class="u-bg-linear-gradient-to-right-color-mix-in-srgb-black-90pct-transparent-0pct-color-mix-in-srgb-black-35pct-transparent-55pct-color-mix-in-srgb-black-10pct-transparent-100pct" style="position:absolute;inset:0;pointer-events:none;"></div>
    <div class="u-justify-space-between u-fs-sm u-c-mix-white-85 u-d-flex" style="position:absolute;top:var(--size-3-5);left:var(--size-4);right:var(--size-4);">
      <span class="u-d-flex u-gap-2">${publicMode ? '' : '<span role="button" tabindex="0" class="u-cur-pointer" data-bp="back">‹ Back</span>'}</span>
      <span role="button" tabindex="0" class="u-cur-pointer" data-bp="share">Share</span>
    </div>
    <div style="position:absolute;left:var(--size-4);bottom:var(--size-3-5);right:var(--size-4);pointer-events:none;">
      ${b.founded ? `<div class="u-fs-2xs u-fw-semibold u-ls-wide u-tt-uppercase u-c-gold-lt">${tx('Since {year}', { year: escHtml(b.founded) })}</div>` : ''}
      <h1 class="mp-title">${escHtml(b.brand)}</h1>
      <div class="u-fs-xs u-c-mix-white-70">${escHtml(caption.join(' · '))}</div>
    </div>
  </div>${hero.image && hero.credit ? `<div class="u-fs-3xs u-c-muted u-ta-right u-pt-1 u-pr-2-5 u-pb-0 u-pl-2-5 u-bg-bg">${escHtml(hero.credit)}</div>` : ''}`;

  const desc = b.description ? `<p class="mp-desc">${escHtml(b.description)}</p>` : '';

  // How members' watches of this brand run (brand_page: >= 3 measuring members)
  const acc = d.accuracy;
  let accHtml = '';
  if (acc) {
    const s = rateStrip(acc.members, null, acc.med);
    const within = (acc.members || []).filter(v => Math.abs(Number(v)) <= 5).length;
    const lv = { n: acc.n_members, name: escHtml(b.brand), med: rateNum(acc.med) };
    accHtml = `<section class="mp-yours" id="bp-acc">
      <div class="mp-eyebrow">${tx('How members’ {brand} watches run', { brand: escHtml(b.brand) })}</div>
      <div class="mp-rate"><span class="mp-rate-v">${rateNum(acc.med)}</span><span class="mp-rate-u">s/day median</span></div>
      <div class="mp-note">${escHtml([tx('{n} members measured theirs', { n: acc.n_members }), tx('{k} of {n} within ±5 s/d', { k: within, n: acc.n_members })].join(' · '))}</div>
      ${s ? stripHtml(s) : ''}
      <div class="mp-legend"><div class="mp-legend-row"><span class="mp-key-dot"></span><span>${tx('{n} members’ {name} · median <b>{med}</b> s/d', lv)}</span></div></div>
      <div class="mp-note">${tx('Each dot is one member’s typical reading.')}</div>
    </section>`;
  }

  const storyText = String(b.history || '').trim();
  const story = storyText ? `<section class="mp-sec" id="bp-story">
      <h2 class="mp-sec-h mp-sec-gap">The story</h2>
      <div id="bp-history" class="mp-history bp-history${el._bpHistOpen ? ' open' : ''}">${escHtml(storyText)}</div>
      <button type="button" id="bp-history-toggle" data-bp="history" class="mp-link hidden">${el._bpHistOpen ? 'Less' : 'Read the full history'}</button>
    </section>` : '';

  // Public: real links (crawlable), to the static snapshot when the model has one.
  const modelTag = (m, cls, inner) => publicMode
    ? `<a class="${cls}" href="${m.has_page ? `/w/${encodeURIComponent(m.slug)}/` : `/w/?m=${encodeURIComponent(m.slug)}`}">${inner}</a>`
    : `<button type="button" class="${cls}" data-bp="model" data-id="${escAttr(m.id)}" data-slug="${escAttr(m.slug || '')}">${inner}</button>`;
  const modelSub = m => [m.owners ? plural(m.owners, 'member') : '', m.med != null ? fmtRate(m.med) : ''].filter(Boolean).join(' · ');
  const picsHtml = pics.length ? `<section class="mp-sec" id="bp-models">
      <h2 class="mp-sec-h mp-sec-gap">Models</h2>
      <div class="bp-grid">${pics.map(m => modelTag(m, 'bp-card',
        `<span class="bp-card-img"><img ${imgSrcAttrs(m.hero_image, 360, 270)} alt="" loading="lazy"></span>
         <span class="bp-card-txt"><span class="mp-rel-name">${escHtml(m.name)}</span>${modelSub(m) ? `<span class="mp-sub">${escHtml(modelSub(m))}</span>` : ''}</span>`)).join('')}</div>
    </section>` : '';
  const shown = el._bpAll ? plain : plain.slice(0, BP_MORE);
  const plainHtml = plain.length ? `<section class="mp-sec" id="bp-more">
      <h2 class="mp-sec-h mp-sec-gap">${pics.length ? 'More models' : 'Models'}</h2>
      <div class="mp-rel">${shown.map(m => modelTag(m, 'mp-rel-card',
        `<span class="mp-rel-name">${escHtml(m.name)}</span>${modelSub(m) ? `<span class="mp-sub">${escHtml(modelSub(m))}</span>` : ''}`)).join('')}</div>
      ${plain.length > shown.length ? `<button type="button" class="mp-link bp-all" data-bp="all">${tx('Show all {n}', { n: plain.length })}</button>` : ''}
    </section>` : '';

  const shots = (d.shots || []).slice(0, 9);
  const shotsHtml = shots.length ? `<section class="mp-sec" id="bp-shots">
      <div class="mp-sec-hrow"><h2 class="mp-sec-h">${publicMode ? 'On members’ wrists' : '<button type="button" class="mp-hbtn" data-bp="shots-feed">On members’ wrists</button>'}</h2>${publicMode
        ? `<span class="mp-sub">${plural(d.shots_total || shots.length, 'photo')}</span>`
        : `<button type="button" class="mp-link" data-bp="shots-all">${plural(d.shots_total || shots.length, 'photo')}</button>`}</div>
      <div class="mp-shots">${shots.map(p => `<button type="button" class="mp-shot" data-bp="post" data-id="${escAttr(p.id)}" aria-label="Open post"><img ${imgSrcAttrs(p.url, 240, 240)} alt="" loading="lazy"></button>`).join('')}</div>
      ${!publicMode && Number(d.shots_shared) > 0 ? '<div class="mp-note">Includes posts shared with you. Others see only what they’re allowed to.</div>' : ''}
    </section>` : '';

  const actions = publicMode ? storeLinks('data-bp') + `<div class="mp-actions"><button class="btn btn-primary btn-lg mp-act" data-bp="app">Track yours on WRotate</button></div>` : '<div class="bp-end"></div>';

  el.innerHTML = heroHtml + desc + accHtml + story + picsHtml + plainHtml + shotsHtml + actions;
  if (!el._bpBound) {
    el._bpBound = true;
    const act = (e, t) => {
      const H = el._bpHandlers, dd = t.dataset, c = el._bpCtx, slug = (c.b || {}).slug;
      switch (dd.bp) {
        case 'store': if (H.track) H.track('store_link_click', { store: dd.store, brand: slug }); break;   // the link itself navigates
        case 'back': H.back && H.back(); break;
        case 'share': H.share && H.share(); break;
        case 'history': {
          const hist = el.querySelector('#bp-history');
          if (!hist) break;
          el._bpHistOpen = !el._bpHistOpen;
          hist.classList.toggle('open', el._bpHistOpen);
          t.textContent = el._bpHistOpen ? 'Less' : 'Read the full history';
          if (el._bpHistOpen && H.track) H.track('brand_history_expand', { brand: slug });
          break;
        }
        case 'all': el._bpAll = true; renderBrandPage(el, c, H); break;
        case 'shots-feed': if (H.track) H.track('brand_shots_feed', { brand: slug }); H.openBrandFeed && H.openBrandFeed((c.b || {}).brand); break;
        case 'shots-all': if (H.track) H.track('brand_shots_grid', { brand: slug }); H.openShots && H.openShots(); break;
        case 'model': if (H.track) H.track('brand_model_open', { brand: slug, model: dd.slug }); H.openModel && H.openModel(dd.id, dd.slug); break;
        case 'post': if (H.track) H.track('brand_shot_open', { brand: slug }); H.openPost && H.openPost(dd.id); break;
        case 'app': if (H.track) H.track('brand_app_cta', { brand: slug }); H.openApp && H.openApp(); break;
      }
    };
    el.addEventListener('click', e => {
      const t = e.target.closest('[data-bp]');
      if (!t || !el.contains(t) || !el._bpHandlers) return;
      act(e, t);
    });
    el.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.target.closest('button, a')) return;
      const t = e.target.closest('[role="button"][data-bp]');
      if (!t || !el.contains(t) || !el._bpHandlers) return;
      e.preventDefault();
      act(e, t);
    });
  }
  el._bpHandlers = h || {};
  el._bpCtx = ctx;
  requestAnimationFrame(() => {
    const hist = el.querySelector('#bp-history'), tg = el.querySelector('#bp-history-toggle');
    if (hist && tg) tg.classList.toggle('hidden', !(el._bpHistOpen || hist.scrollHeight > hist.clientHeight + 1));
  });
}


  const CSS = `
    /* Reference (model) page — one scroll, 390px column (cut-down 2026-09-26) */
    #page-model { max-width: var(--size-120); margin: 0 auto; padding: 0 0 var(--space-2); }
    .mp-title { font-size: var(--fs-3xl); font-weight: var(--fw-semibold); letter-spacing: var(--ls-display); line-height: var(--lh-tight); color: var(--white); margin: var(--space-1) 0 var(--space-1-5); }
    .mp-desc { margin: 0; padding: var(--space-3-5) var(--space-4) 0; line-height: var(--lh-snug); }
    .mp-solo { display: inline-block; margin: var(--space-3) var(--space-4) 0; padding: var(--space-1-5) var(--space-3); border-radius: var(--radius-pill); background: var(--gold-dim); color: var(--gold-text); font-size: var(--fs-base); font-weight: var(--fw-semibold); }
    .mp-sec { padding: var(--space-6) var(--space-4) 0; }
    .mp-sec-h { margin: 0; }
    .mp-sec-gap { margin-bottom: var(--space-2-5); }
    .mp-sec-hrow { margin-bottom: var(--space-2-5); }    .mp-link { background: none; border: 0; padding: var(--space-1) 0; font-family: inherit; font-size: var(--fs-sm); font-weight: var(--fw-semibold); color: var(--gold-text); cursor: pointer; }
    /* your watch / how they run */
    .mp-yours { margin: var(--space-4) var(--space-4) 0; padding: var(--space-4); }
    .mp-yours-ref { text-align: right; }
    .mp-rate { display: flex; align-items: baseline; gap: var(--space-1-5); margin-top: var(--space-1-5); }
    .mp-rate-v { font-size: var(--fs-4xl); font-weight: var(--fw-bold); line-height: var(--lh-tight); letter-spacing: var(--ls-display); color: var(--text); }
    .mp-rate-u { font-size: var(--fs-body); color: var(--muted); }
    .mp-rate-none { margin-top: var(--space-1-5); font-size: var(--fs-xl); font-weight: var(--fw-semibold); color: var(--text); }
    .mp-note { margin-top: var(--space-1); line-height: var(--lh-snug); }
    .mp-strip { position: relative; height: var(--size-14); margin-top: var(--space-4); }
    .mp-axis { position: absolute; left: 0; right: 0; bottom: var(--size-2); height: var(--size-px); background: var(--border); }
    .mp-med { position: absolute; top: 0; bottom: var(--size-2); border-left: var(--bw-1) dashed var(--muted); }
    .mp-dot { position: absolute; width: var(--size-2); height: var(--size-2); margin-left: calc(-1 * var(--size-1)); border-radius: var(--radius-round); background: var(--muted); }
    .mp-dot.r0 { bottom: var(--size-3); } .mp-dot.r1 { bottom: var(--size-5); } .mp-dot.r2 { bottom: var(--size-7); } .mp-dot.r3 { bottom: var(--size-9); }
    .mp-you { position: absolute; bottom: 0; box-sizing: border-box; width: var(--size-4); height: var(--size-4); margin-left: calc(-1 * var(--size-2)); border-radius: var(--radius-round); border: var(--bw-2) solid var(--surface); background: var(--gold); box-shadow: var(--shadow-1); }
    .mp-ticks { position: relative; height: var(--size-4); margin-top: var(--space-1); }
    .mp-tick { position: absolute; top: 0; transform: translateX(-50%); white-space: nowrap; }
    .mp-tick.first { transform: none; } .mp-tick.last { transform: translateX(-100%); }
    .mp-legend { display: flex; flex-direction: column; gap: var(--space-1-5); margin-top: var(--space-3); }
    .mp-key-dot { flex: none; width: var(--size-2); height: var(--size-2); margin: var(--space-1-5) var(--space-0-5) 0; border-radius: var(--radius-round); background: var(--muted); }
    .mp-key-you { flex: none; width: var(--size-3); height: var(--size-3); margin-top: var(--space-1); border-radius: var(--radius-round); background: var(--gold); }
    /* story */
    .mp-history { font-size: var(--fs-md); line-height: var(--lh-body); color: var(--text); text-wrap: pretty; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; overflow: hidden; }
    .mp-history.open { -webkit-line-clamp: unset; }
    .mp-fact { display: flex; align-items: flex-start; gap: var(--space-1); padding: var(--space-3) var(--space-1); border-radius: var(--radius); background: var(--gold-dim); }
    .mp-fact-gap { margin-top: var(--space-3-5); }
    .mp-fact > .u-flex-1 { padding: var(--space-1) var(--space-1); }
    .mp-fact-body { margin-top: var(--space-1); font-size: var(--fs-md); line-height: var(--lh-snug); color: var(--text); text-wrap: pretty; }
    .mp-fact-nav { flex: none; width: var(--size-9); min-height: var(--size-11); display: flex; align-items: center; justify-content: center; background: none; border: 0; color: var(--gold-text); font-size: var(--fs-xl); cursor: pointer; font-family: inherit; border-radius: var(--radius-sm); }
    .mp-fact-nav:hover { background: var(--gold-dim); }
    /* wrist shots */
    .mp-shots { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-1); }
    .mp-shot { display: block; aspect-ratio: 1; padding: 0; border: 0; border-radius: var(--radius-sm); overflow: hidden; background: var(--surface2); cursor: pointer; }
    /* owners */
    .mp-list { overflow: hidden; }
    .mp-owner { padding-left: var(--space-3); padding-right: var(--space-3); border-bottom: var(--bw-1) solid var(--border); cursor: pointer; }
    .mp-owner:last-child { border-bottom: 0; }
    .mp-owner:hover { background: var(--surface2); }
    .mp-owner-av { flex: none; overflow: hidden; background: var(--surface2); color: var(--muted); font-weight: var(--fw-bold); }
    .mp-owner-txt { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .mp-owner-name { font-size: var(--fs-body); font-weight: var(--fw-semibold); color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mp-owner-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* references, calibres, spec */
    .mp-ref { padding: var(--space-2-5) var(--space-3-5); border-bottom: var(--bw-1) solid var(--border); font-size: var(--fs-md); }
    .mp-ref:last-child { border-bottom: 0; }
    .mp-ref.mine { background: var(--gold-dim); }
    .mp-ref-yours { font-weight: var(--fw-semibold); color: var(--gold-text); }
    .mp-cals { display: flex; flex-wrap: wrap; gap: var(--space-1-5); }
    .mp-cal { display: inline-flex; flex-direction: column; align-items: center; padding: var(--space-1-5) var(--space-3); border-radius: var(--radius-sm); background: var(--surface2); font-size: var(--fs-base); }
    .mp-specs { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2); }
    .mp-spec .v { color: var(--text); }
    /* more from brand */
    .mp-rel { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2); }
    .mp-rel-card { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-0-5); font-family: inherit; text-align: left; cursor: pointer; }
    .mp-rel-card:hover { border-color: var(--gold); }
    .mp-rel-name { color: var(--text); }
    .mp-edit { display: flex; justify-content: center; padding: var(--space-5) 0; }
    .mp-pill { display:inline-flex; align-items:center; gap:var(--space-1-5); }
    .mp-pill:hover { color:var(--gold-text); border-color:var(--gold); }
    /* action bar */
    .mp-actions { position:sticky; bottom:0; display:flex; gap:var(--space-2); padding:var(--space-3) var(--space-4) var(--space-5); border-top:var(--bw-1) solid var(--border); background:var(--bg); }
    /* the bar's buttons are library buttons (.btn + .btn-primary / .btn-ghost); the bar keeps them equal-width, a full 44px thumb target, label centred */
    .mp-act { flex:1; min-height: var(--size-11); justify-content:center; text-align:center; }
    .mp-act.btn-ghost:disabled { color:var(--muted); border-color:var(--border); cursor:default; }
    .mp-stores { flex-wrap: wrap; justify-content: center; padding: var(--space-4) var(--space-4) var(--space-3); }
    .mp-store { text-decoration:none; min-height:var(--size-11); }   /* a link drawn as .btn .btn-ghost .btn-sm, at a full 44px thumb target */
    .mp-hbtn { background: none; border: 0; padding: 0; font: inherit; color: inherit; text-align: left; cursor: pointer; }
    .mp-hbtn::after { content: '›'; margin-left: var(--space-1-5); color: var(--gold-text); }
    /* brand page */
    #page-brand { max-width: var(--size-120); margin: 0 auto; padding: 0 0 var(--space-2); }
    .bp-history { white-space: pre-line; -webkit-line-clamp: 6; }
    .bp-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2); }
    .bp-card { display: flex; flex-direction: column; padding: 0; overflow: hidden; font-family: inherit; text-align: left; text-decoration: none; color: inherit; cursor: pointer; }
    .bp-card:hover { border-color: var(--gold); }
    .bp-card-img { display: block; aspect-ratio: 4 / 3; background: var(--surface2); }
    .bp-card-txt { display: flex; flex-direction: column; gap: var(--space-0-5); padding: var(--space-2-5) var(--space-3); }
    a.mp-rel-card { text-decoration: none; color: inherit; }
    .bp-all { margin-top: var(--space-2); }
    .bp-end { height: var(--space-8); }
  `;
  function injectStyles() {
    if (document.getElementById('wr-model-page-css')) return;
    const st = document.createElement('style'); st.id = 'wr-model-page-css'; st.textContent = CSS;
    document.head.appendChild(st);
  }
  window.WRModelPage = {
    render(el, ctx, h) { injectStyles(); return renderModelPage(el, ctx, h); },
    renderBrand(el, ctx, h) { injectStyles(); return renderBrandPage(el, ctx, h); },
    fmtRate, featuredFactIndex, rateStrip, agoText, imgSrcAttrs, modelFullName,
    translatedModel, translatedBrand,
    css: CSS,   // scripts/gen-sitemap.mjs inlines it into the static /w/<slug>/ snapshots
  };
})();
