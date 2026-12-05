// report-notify — pure logic extracted for testability (no Deno/IO/network).
// index.ts imports these; lib.test.ts tests them. Behavior unchanged.
import { ADMIN_TEXT, contentRow, ctaRow, emailDocument, fieldRow, fieldTable, headerRow } from "../_shared/email-shell.ts";

// HTML-escape a string for safe interpolation into the notification email.
export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

type ReportProfile = { username?: string | null; display_name?: string | null } | null | undefined;

// Display label for a profile: display_name, then username, then "Unknown" (raw, unescaped).
export function profileName(profile: ReportProfile): string {
  return profile?.display_name || profile?.username || "Unknown";
}

type Record = {
  reason?: string | null;
  content_type?: string | null;
  details?: string | null;
  created_at?: string | null;
};

// Email subject line for a new content report (uses the raw reported name, matching index.ts).
export function buildSubject(record: Record, reportedRawName: string): string {
  return `[WRotate Report] ${record.reason} — ${record.content_type} by ${reportedRawName}`;
}

// Build the HTML body of the report-notification email: the admin card (the one
// new-user-alert and feedback-to-github use). Names are pre-escaped by the caller;
// record fields are escaped here (matching index.ts behavior).
export function buildHtmlBody(record: Record, reporterName: string, reportedName: string): string {
  const row = (label: string, value: string) => fieldRow(label, value, "width:110px;vertical-align:top;");
  const line = (html: string, gap: number) => `<div style="margin-top:${gap}px;font-size:14px;color:${ADMIN_TEXT};">${html}</div>`;
  return emailDocument([
    headerRow("New Content Report"),
    contentRow([
      ...fieldTable([
        row("Reporter", reporterName),
        row("Reported user", reportedName),
        row("Content type", esc(record.content_type || "")),
        row("Reason", esc(record.reason || "")),
        row("Details", esc(record.details || "None")),
        row("Time", esc(record.created_at || "")),
      ]),
      line("<strong>Action required within 24 hours.</strong>", 16),
      line("Log in to WRotate Admin to review.", 8),
    ]),
    // /open, never the bare root (see ctaRow).
    ctaRow("https://wrotate.com/open", "Open WRotate"),
  ]);
}

export type { Record, ReportProfile };
