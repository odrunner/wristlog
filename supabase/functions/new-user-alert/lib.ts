// new-user-alert — pure logic extracted for testability (no Deno/IO/network).
// index.ts imports these; lib.test.ts tests them. Behavior unchanged.
import { contentRow, ctaRow, EMAIL_GOLD, emailDocument, fieldRow, fieldTable, headerRow } from "../_shared/email-shell.ts";

export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Infer sign-in provider from the user's email address.
export function providerFromEmail(email: string): string {
  if (email.includes("privaterelay.appleid.com")) {
    return "Apple";
  } else if (email.includes("gmail.com") || email.includes("googlemail.com")) {
    return "Google (likely)";
  } else {
    return "Google or Email";
  }
}

// Subject line for the admin alert email.
export function buildSubject(displayName: string, username: string): string {
  return `New WRotate user: ${displayName} (@${username})`;
}

// HTML body for the admin alert email. All dynamic values are expected
// pre-escaped by the caller, mirroring index.ts (displayName/username/email
// are esc()'d before being passed in).
export function buildEmailHtml(opts: {
  displayName: string;
  username: string;
  userEmail: string;
  provider: string;
  createdAt: string;
  count: number | null | undefined;
}): string {
  const { displayName, username, userEmail, provider, createdAt, count } = opts;
  return emailDocument([
    headerRow("New User Signup"),
    contentRow(fieldTable([
      fieldRow("Name", displayName, "width:110px;"),
      fieldRow("Username", `@${username}`),
      fieldRow("Email", esc(userEmail)),
      fieldRow("Provider", provider),
      fieldRow("Signed up", createdAt),
      fieldRow("Total users", `${count ?? "?"}`, "", `font-weight:600;color:${EMAIL_GOLD};`),
    ])),
    // /open, never the bare root (see ctaRow).
    ctaRow("https://wrotate.com/open", "Open WRotate", "matched"),
  ], { leadingNewline: true });
}
