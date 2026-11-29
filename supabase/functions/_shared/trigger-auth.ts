// Authenticating calls that come from our own DB triggers / pg_cron — pure,
// tested in trigger-auth.test.ts. They send x-campaign-secret, read from Vault
// (see sql/2026-09-24-campaign-secret-vault.sql). Audit SEC-23-19.

/** Constant-time string compare (no early exit on the first difference). */
export function timingSafeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

/** Fails closed: an unset secret authorises nobody. */
export function triggerSecretOk(provided: string | null | undefined, expected: string | null | undefined): boolean {
  return !!expected && !!provided && timingSafeEqual(provided, expected);
}

/** The data jobs' own secret (2026-11-29). Until then one secret opened every
 *  server-to-server call; now the email and push senders keep
 *  CAMPAIGN_TRIGGER_SECRET, and the jobs that only read or enrich data
 *  (identify-watch, auto-add-brand, translate-facts, feedback-to-github) take
 *  DATA_TRIGGER_SECRET, so a leak of one cannot be used against the other
 *  group. Same header (x-campaign-secret). DATA_TRIGGER_SECRET_PREVIOUS, when
 *  set, is also accepted: set it to the old value while callers are being
 *  moved to a new one, then unset it. Fails closed. */
export function dataSecretOk(
  provided: string | null | undefined,
  env: (k: string) => string | undefined = (k) => Deno.env.get(k),
): boolean {
  return triggerSecretOk(provided, env("DATA_TRIGGER_SECRET")) ||
    triggerSecretOk(provided, env("DATA_TRIGGER_SECRET_PREVIOUS"));
}

/** True when `createdAt` is within `maxAgeMs` of `nowMs` (not in the future by
 *  more than a minute of clock skew). Stops an old row being replayed. */
export function isFresh(createdAt: string | null | undefined, nowMs: number, maxAgeMs = 15 * 60 * 1000): boolean {
  const t = createdAt ? Date.parse(createdAt) : NaN;
  if (Number.isNaN(t)) return false;
  return nowMs - t <= maxAgeMs && t - nowMs <= 60 * 1000;
}
