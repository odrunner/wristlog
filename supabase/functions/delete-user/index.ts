// Supabase Edge Function: delete-user
// Called by the client after all user data has been deleted.
// Removes the member's stored files (photos, receipts, the year picture), then
// deletes the user from auth.users using the admin API.
//
// Requires a valid JWT — the user can only delete themselves.

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.117.2";
import { hasAuthHeader, isUndeletable, removalBatches } from "./lib.ts";
import { serviceKey, publishableKey } from "../_shared/keys.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "https://wrotate.com",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  try {
    const authHeader = req.headers.get('Authorization');
    if (!hasAuthHeader(authHeader)) {
      return new Response(JSON.stringify({ error: 'No authorization header' }), { status: 401, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseAnonKey = publishableKey();
    const supabaseServiceKey = serviceKey();

    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });

    const { data: { user }, error: userError } = await userClient.auth.getUser();
    if (userError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
    }

    if (isUndeletable(user.email)) {
      return new Response(JSON.stringify({ error: 'This account cannot be deleted' }), { status: 403, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
    }

    const adminClient = createClient(supabaseUrl, supabaseServiceKey);

    // The files first, while recap_shares still names the year picture (that
    // row goes with the auth user). Here and not in the page, so a closed tab
    // cannot skip it. A failure is logged and the account is still deleted:
    // what is left is found by the same listing (an owner path with no user).
    try {
      // The listing answers with at most one page of rows, so ask again until
      // it comes back empty or a pass removes nothing (never more than 20).
      let removed = 0;
      for (let pass = 0; pass < 20; pass++) {
        const { data: paths, error: listError } = await adminClient.rpc('account_storage_paths', { p_uid: user.id });
        if (listError) throw new Error(listError.message);
        const batches = removalBatches(paths);
        if (!batches.length) break;
        let passRemoved = 0;
        for (const batch of batches) {
          const { error: rmError } = await adminClient.storage.from(batch.bucket).remove(batch.paths);
          if (rmError) console.error(`[delete-user] file removal failed (${batch.bucket}, ${batch.paths.length}):`, rmError.message);
          else passRemoved += batch.paths.length;
        }
        removed += passRemoved;
        if (!passRemoved) break;
      }
      console.log(`[delete-user] removed ${removed} files for ${user.id}`);
    } catch (e) {
      console.error('[delete-user] file removal failed:', (e as Error)?.message ?? String(e));
    }

    const { error: deleteError } = await adminClient.auth.admin.deleteUser(user.id);

    if (deleteError) {
      console.error('[delete-user] Failed:', deleteError);
      return new Response(JSON.stringify({ error: 'Could not delete the account — please try again.' }), { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
    }

    console.log(`[delete-user] Deleted auth user: ${user.id}`);
    return new Response(JSON.stringify({ deleted: true }), { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });

  } catch (err) {
    console.error('[delete-user] Error:', err);
    return new Response(JSON.stringify({ error: 'Something went wrong — please try again.' }), { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
  }
});
