// server-time — the server's clock, for the clock page's time check.
// GET → { t: <epoch ms> }. No sign-in, no body, no database, nothing logged:
// the page asks a few times, keeps the answer with the shortest round trip and
// corrects for half of it (pickClockOffset in index.html). Open to any origin so
// the local dev server can ask too; the answer is the same for everyone.
import { serve } from "https://deno.land/std@0.177.0/http/server.ts";

const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Timing-Allow-Origin": "*",
  "Cache-Control": "no-store",
};

serve((req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: HEADERS });
  if (req.method !== "GET") return new Response("Method not allowed", { status: 405, headers: HEADERS });
  return new Response(JSON.stringify({ t: Date.now() }), {
    headers: { ...HEADERS, "Content-Type": "application/json" },
  });
});
