// Supabase Edge Function: send-measure-reminders — pure helpers.
// Copy for the re-measure / drift push, built from measurement_sessions (saved or not).

import { aiNote, fill, SHELL_STRINGS } from "../_shared/lang.ts";
import type { Lang } from "../_shared/lang.ts";
import { MEASURE_STRINGS } from "./strings.ts";

export type MeasureTarget = {
  brand: string | null; name: string | null;
  rate: number | string; measured_at: string;
  prior_rate: number | string | null; prior_at: string | null;
};

export function fmtRate(r: number, lang: Lang = "en"): string {
  // Sign derived AFTER rounding (audit F7): -0.04 used to render as "-0.0"
  const mag = Math.abs(r).toFixed(1);
  const s = mag === "0.0" ? "" : r > 0 ? "+" : "-";
  // The unit as the app writes it ("s/day" since 2026-11-29; "s/d" read as a typo on a lock screen).
  return `${s}${mag} ${MEASURE_STRINGS[lang].unit}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// First reminder on a watch: "re-measure to see if it's holding". With a prior reading at
// least 14 days earlier: the drift. A more positive rate means the watch runs FASTER
// (+6.2 vs +2.2 → "4.0 s/day faster"). Rates arrive as numeric strings from PostgREST.
export function buildMeasurePush(t: MeasureTarget, lang: Lang = "en"): { title: string; body: string } {
  const S = MEASURE_STRINGS[lang];
  const label = [t.brand, t.name].filter(Boolean).join(" ").trim() || S.watch;
  const rate = Number(t.rate);
  if (t.prior_rate == null || !t.prior_at) {
    const d = new Date(t.measured_at);
    // English keeps its hand-built "Nov 3"; every other language formats the date its own way.
    const date = lang === "en"
      ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`
      : new Intl.DateTimeFormat(lang, { day: "numeric", month: "short", timeZone: "UTC" }).format(d);
    return { title: "WRotate", body: capFirst(fill(S.first, { w: label, r: fmtRate(rate, lang), date })) };
  }
  const delta = rate - Number(t.prior_rate);
  const prior = new Date(t.prior_at);
  const mon = lang === "en"
    ? FULL[prior.getUTCMonth()]
    : new Intl.DateTimeFormat(lang, { month: "long", timeZone: "UTC" }).format(prior);
  const cmp = Math.abs(delta) < 0.1
    ? fill(S.same, { mon })
    : fill(delta > 0 ? S.faster : S.slower, { d: Math.abs(delta).toFixed(1), mon });
  return { title: "WRotate", body: capFirst(fill(S.drift, { w: label, r: fmtRate(rate, lang), cmp })) };
}

// Turkish sentences open with the watch name; the no-name label ("saatin") is
// lower-case, so the first letter is raised. A no-op wherever it is already a capital.
function capFirst(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

// ---------------------------------------------------------------------------
// Day-7 "did it hold?" nudge — experiment remeasure_d7 (2026-09-11). One message per user,
// ever, seven days after their FIRST kept reading, on that watch, quoting its rate.
// Channel comes from remeasure_d7_targets(): 'push' when the token is backed by a real
// grant, 'email' otherwise (provisional / denied / no token).
// ---------------------------------------------------------------------------

export type RemeasureD7Target = {
  user_id: string; email: string | null; channel: string; variant: string; watch_id: string;
  brand: string | null; name: string | null; rate: number | string; measured_at: string; local_today: string;
};

const d7Label = (t: { brand: string | null; name: string | null }, lang: Lang = "en") =>
  [t.brand, t.name].filter(Boolean).join(" ").trim() || MEASURE_STRINGS[lang].watch;

export function buildRemeasureD7Push(t: { brand: string | null; name: string | null; rate: number | string }, lang: Lang = "en"): { title: string; body: string } {
  return { title: "WRotate", body: capFirst(fill(MEASURE_STRINGS[lang].d7push, { w: d7Label(t, lang), r: fmtRate(Number(t.rate), lang) })) };
}

const escHtml = (x: string) => x.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] ?? c));

// Body is HTML (brand/name escaped here); subject is plain text.
export function buildRemeasureD7Email(t: { brand: string | null; name: string | null; rate: number | string }, lang: Lang = "en"): { subject: string; body: string } {
  const S = MEASURE_STRINGS[lang];
  const label = d7Label(t, lang);
  const rate = fmtRate(Number(t.rate), lang);
  return {
    subject: capFirst(fill(S.d7subject, { w: label })),
    body: fill(S.d7body, { w: escHtml(label), r: rate }),
  };
}

// Day-3 and day-14 steps of the same follow-up — experiment remeasure_steps (2026-11-26).
// Same audience rule as day 7 (first kept reading, nothing converged on that watch since
// day 1), one message per step, rows from remeasure_step_targets(). An unknown step
// builds nothing, so a new step in SQL can never send the wrong text.
export type RemeasureStepTarget = RemeasureD7Target & { step: number };
export const REMEASURE_STEPS = [3, 14] as const;
const isStep = (n: number): n is 3 | 14 => (REMEASURE_STEPS as readonly number[]).includes(n);

export function buildRemeasureStepPush(t: { step: number; brand: string | null; name: string | null; rate: number | string }, lang: Lang = "en"): { title: string; body: string } | null {
  if (!isStep(t.step)) return null;
  const S = MEASURE_STRINGS[lang];
  return { title: "WRotate", body: capFirst(fill(t.step === 3 ? S.s3push : S.s14push, { w: d7Label(t, lang), r: fmtRate(Number(t.rate), lang) })) };
}

export function buildRemeasureStepEmail(t: { step: number; brand: string | null; name: string | null; rate: number | string }, lang: Lang = "en"): { subject: string; body: string } | null {
  if (!isStep(t.step)) return null;
  const S = MEASURE_STRINGS[lang];
  const label = d7Label(t, lang);
  return {
    subject: capFirst(fill(t.step === 3 ? S.s3subject : S.s14subject, { w: label })),
    body: fill(t.step === 3 ? S.s3body : S.s14body, { w: escHtml(label), r: fmtRate(Number(t.rate), lang) }),
  };
}

// ---------------------------------------------------------------------------
// Email helpers — copied from supabase/functions/send-wear-reminders/lib.ts
// (self-contained; no cross-function imports per repo convention). The CTA links to
// /open, never the bare root: .well-known/apple-app-site-association EXCLUDES "/" and
// "/index.html", so a root link opens Safari instead of the installed iOS app.
// ---------------------------------------------------------------------------

export function buildHtmlEmail(subject: string, body: string, unsubUrl: string, campaign = "remeasure-d7", lang: Lang = "en"): string {
  const SH = SHELL_STRINGS[lang];
  const unsubLine = `${aiNote(lang)}<a href="${unsubUrl}" style="color:#87661a;text-decoration:underline;">${SH.unsub}</a> · <a href="https://wrotate.com/open" style="color:#999;text-decoration:underline;">${SH.manage}</a>`;
  // English keeps the bare <html> it always had; any other language is declared on it.
  return `<!DOCTYPE html>
<html${lang === "en" ? "" : ` lang="${lang}"`}>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f4f4f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:40px 20px;">
    <tr><td align="center">
      <table width="100%" style="max-width:480px;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.08);">
        <tr><td style="padding:28px 28px 20px;text-align:center;border-bottom:1px solid #eee;">
          <img src="https://wrotate.com/icon.svg" alt="WRotate" width="40" height="40" style="display:inline-block;border-radius:9px;margin-bottom:8px;">
          <div style="font-size:18px;font-weight:700;color:#87661a;letter-spacing:.03em;">WRotate</div>
        </td></tr>
        <tr><td style="padding:24px 28px;">
          <div style="font-size:14px;color:#555;line-height:1.6;">${body}</div>
        </td></tr>
        <tr><td style="padding:4px 28px 28px;">
          <a href="https://wrotate.com/open?utm_source=email&utm_medium=campaign&utm_campaign=${campaign}" style="display:inline-block;background:#87661a;color:#fff;font-size:13px;font-weight:600;padding:10px 24px;border-radius:8px;text-decoration:none;">${MEASURE_STRINGS[lang].d7button}</a>
        </td></tr>
        <tr><td style="padding:16px 28px;border-top:1px solid #eee;">
          <div style="font-size:11px;color:#999;line-height:1.5;">${unsubLine}</div>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

export function unsubUrl(supabaseUrl: string, uid: string, sig: string, cat = "updates"): string {
  return `${supabaseUrl}/functions/v1/email-unsubscribe?uid=${uid}&cat=${cat}&sig=${sig}`;
}

// HMAC-SHA-256 sign uid:cat with the given key; returns url-safe base64.
export async function hmacSign(uid: string, cat: string, key: string): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(`${uid}:${cat}`));
  return btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---------------------------------------------------------------------------
// APNs helpers — copied VERBATIM from supabase/functions/send-badge-push/lib.ts
// (self-contained; no cross-function imports per repo convention).
// ---------------------------------------------------------------------------

const BUNDLE_ID = "com.wrotate.Wrotate";

// `extra` is merged into the payload ROOT (APNs custom keys), e.g. { w: { route, id, uid } }.
export function buildAlertPayload(message: { title: string; body: string }, extra?: Record<string, unknown>) {
  return {
    aps: {
      alert: { title: message.title, body: message.body },
      sound: "default",
      badge: 1,
    },
    ...(extra ?? {}),
  };
}

// "2.10" >= "2.6", "2.6" >= "2.6", "2.5" < "2.6", "" < "2.6". Mirrors iosAtLeast in index.html.
export function versionAtLeast(v: string | null | undefined, min: string): boolean {
  if (!v) return false;
  const a = String(v).split(".").map((x) => parseInt(x, 10) || 0);
  const b = min.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

// Only builds >= 2.6 route unknown `w.route` values through JS (openPushRoute); older
// builds open the bell for anything but post/profile/club/badges. So a route object is
// attached per token, never blanket.
// Android tokens only ever come from push-capable builds (no pre-push Android build
// registered one), so the route always attaches there; its app_version is on the Play
// 1.x line and must never be compared against the iOS 2.6 gate.
export function routeFor(platform: string | null | undefined, appVersion: string | null | undefined, route: string, id: string | null, uid: string): Record<string, unknown> | undefined {
  if (platform === "android") return { w: { route, id, uid } };
  return versionAtLeast(appVersion, "2.6") ? { w: { route, id, uid } } : undefined;
}

export function apnsHost(useSandbox: boolean): string {
  return useSandbox
    ? "https://api.sandbox.push.apple.com"
    : "https://api.push.apple.com";
}

export function apnsDeviceUrl(host: string, token: string): string {
  return `${host}/3/device/${token}`;
}

export function base64UrlEncode(s: string): string {
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlEncodeBytes(bytes: Uint8Array): string {
  return base64UrlEncode(String.fromCharCode(...bytes));
}

export function stripPemArmor(pem: string): string {
  return pem
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s/g, "");
}

// Build an ES256 APNs JWT from the .p8 key material.
export async function createAPNsJWT(
  keyP8: string,
  keyId: string,
  teamId: string,
): Promise<string> {
  const header = { alg: "ES256", kid: keyId };
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: teamId, iat: now };
  const headerB64 = base64UrlEncode(JSON.stringify(header));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;

  const pemContents = stripPemArmor(keyP8);
  const keyData = Uint8Array.from(atob(pemContents), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    keyData,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(signingInput),
  );
  const sigB64 = base64UrlEncodeBytes(new Uint8Array(signature));
  return `${signingInput}.${sigB64}`;
}

// Send one push to a single device token.
export async function sendPush(
  token: string,
  message: { title: string; body: string },
  jwt: string,
  host: string,
  extra?: Record<string, unknown>,
): Promise<{ token: string; success: boolean; status: number }> {
  const url = apnsDeviceUrl(host, token);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `bearer ${jwt}`,
        "apns-topic": BUNDLE_ID,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "content-type": "application/json",
      },
      body: JSON.stringify(buildAlertPayload(message, extra)),
    });
    return { token, success: response.ok, status: response.status };
  } catch (_err) {
    return { token, success: false, status: 0 };
  }
}


export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
