// Response headers for the HTML pages the edge functions serve (the share
// pages and the unsubscribe page). They are on api.wrotate.com, which
// Cloudflare does not proxy, so the headers the main site gets at the edge
// (nosniff, frame DENY, referrer policy) have to be sent here.
//
// The policy matches what these pages are: one self-contained document with
// inline style and script, images over https (member photos, the icon), and
// requests only back to the page's own address (comments, unsubscribe). No
// outside script, frame, font, plugin or form target is ever needed, so none
// is allowed. Weekly report 2026-12-06, item 31.
export const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src https: data:",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

export const PAGE_SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": PAGE_CSP,
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};
