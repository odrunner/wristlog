// wrist-cleanup — pure helpers, tested in lib.test.ts.

/** A running wear test older than this is over (the page's WRIST_EXPIRE_MS). */
export const EXPIRE_DAYS = 14;
/** Tests handled per run; the rest wait for the next day. */
export const BATCH = 200;

export type TestRow = { id: string; start_photo: string | null; end_photo: string | null };

/** The start time before which a running test has expired, as an ISO string. */
export function cutoffIso(nowMs: number): string {
  return new Date(nowMs - EXPIRE_DAYS * 86400000).toISOString();
}

/** Every photo the rows hold, once each. */
export function photoPaths(rows: TestRow[]): string[] {
  const out = new Set<string>();
  for (const r of rows) for (const p of [r.start_photo, r.end_photo]) if (p) out.add(p);
  return [...out];
}
