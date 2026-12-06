// delete-user — pure logic extracted for testability (no Deno/IO/network).
// index.ts imports these; lib.test.ts tests them. Behavior unchanged.
//
// NOTE: This function is almost entirely IO — it authenticates a user via the
// Supabase client and calls the admin delete API. The only request-shaping logic
// that is pure is the presence check on the Authorization header.

// True if the request carried an Authorization header value.
export function hasAuthHeader(authHeader: string | null | undefined): boolean {
  return !!authHeader;
}

// Shared accounts that must never be deleted through this endpoint. The demo
// account is signed into by anyone ("Explore Without an Account" → demo-login),
// so without this any visitor could delete it — and its showcase data — for
// everyone (audit SEC-23-18). There are no backups to restore it from.
export const UNDELETABLE_EMAILS = ["demo@wrotate.com"];

export function isUndeletable(email: string | null | undefined): boolean {
  return !!email && UNDELETABLE_EMAILS.includes(email.trim().toLowerCase());
}

// The member's stored files, as account_storage_paths() lists them, grouped by
// bucket and cut into batches the Storage API takes in one call. Rows that are
// not a { bucket_id, name } pair of non-empty strings are left out.
export const REMOVE_BATCH = 100;
export function removalBatches(
  rows: unknown,
  size = REMOVE_BATCH,
): { bucket: string; paths: string[] }[] {
  const byBucket = new Map<string, string[]>();
  for (const r of Array.isArray(rows) ? rows : []) {
    const b = r && (r as { bucket_id?: unknown }).bucket_id;
    const n = r && (r as { name?: unknown }).name;
    if (typeof b !== "string" || !b || typeof n !== "string" || !n) continue;
    if (!byBucket.has(b)) byBucket.set(b, []);
    byBucket.get(b)!.push(n);
  }
  const out: { bucket: string; paths: string[] }[] = [];
  const step = Math.max(1, Math.floor(size) || REMOVE_BATCH);
  for (const [bucket, paths] of byBucket) {
    for (let i = 0; i < paths.length; i += step) out.push({ bucket, paths: paths.slice(i, i + step) });
  }
  return out;
}
