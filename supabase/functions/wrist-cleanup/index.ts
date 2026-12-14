// Supabase Edge Function: wrist-cleanup
//
// A wear test that was never finished ends fourteen days after its start photo. The
// page removes such a test when its owner next opens Measure; this job removes the
// ones whose owner never comes back, so a member's photo is not kept past the test.
// Photos go first, through the Storage API (SQL may not delete from storage.objects);
// if that fails the rows stay and the next run tries again.
// Run by pg_cron once a day with the data secret (sql/2026-12-13-wrist-tests-expiry.sql).
//
// POST {}                 → remove up to BATCH expired tests and their photos
// POST {"dry_run": true}  → report how many are waiting, change nothing
// Deploy: npx supabase functions deploy wrist-cleanup --no-verify-jwt

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.117.2";
import { serviceKey } from "../_shared/keys.ts";
import { dataSecretOk } from "../_shared/trigger-auth.ts";
import { BATCH, cutoffIso, photoPaths } from "./lib.ts";
import type { TestRow } from "./lib.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

serve(async (req) => {
  if (!dataSecretOk(req.headers.get("x-campaign-secret"))) return json({ error: "Unauthorized" }, 401);
  try {
    const body = await req.json().catch(() => ({}));
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey());
    const { data, error } = await supabase.from("wrist_tests").select("id, start_photo, end_photo")
      .eq("state", "running").lt("start_true_at", cutoffIso(Date.now())).order("start_true_at").limit(BATCH);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as TestRow[];
    const paths = photoPaths(rows);
    if (body?.dry_run === true || !rows.length) return json({ expired: rows.length, photos: paths.length, removed: 0 });
    if (paths.length) {
      const { error: e1 } = await supabase.storage.from("wrist-photos").remove(paths);
      if (e1) throw new Error("photos: " + e1.message);
    }
    const { error: e2 } = await supabase.from("wrist_tests").delete().in("id", rows.map((r) => r.id)).eq("state", "running");
    if (e2) throw new Error(e2.message);
    return json({ expired: rows.length, photos: paths.length, removed: rows.length });
  } catch (e) {
    console.error("[wrist-cleanup]", (e as Error).message);
    return json({ error: (e as Error).message }, 500);
  }
});
