// Supabase Edge Function: send-email
// Triggered by Database Webhook on INSERT into notifications table.
// Sends an email notification via SES to the target user.
//
// Required Supabase secrets (set via `supabase secrets set`):
//   SES_AWS_ACCESS_KEY_ID / SES_AWS_SECRET_ACCESS_KEY / SES_REGION / SES_CONFIG_SET — see _shared/ses.ts
//   SUPABASE_URL               — auto-provided
//   SUPABASE_SERVICE_ROLE_KEY  — auto-provided

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.117.2";
// Transport: ../_shared/mailer.ts (AWS SES).
import { sendEmail } from "../_shared/mailer.ts";
import { pickLang } from "../_shared/lang.ts";
import { trackedConfigSet } from "../_shared/tracked.ts";
import {
  base64UrlEncode,
  buildEmailContent,
  buildHtmlEmail,
  buildUnsubUrl,
  buildWearTestEmail,
  effectivePrefs,
  isValidRecord,
  isWearTestReminder,
  pickMentionText,
  reminderNeedsEmail,
  resolveActorName,
  shouldFetchCommentBody,
  TYPE_TO_CATEGORY,
} from "./lib.ts";
import { serviceKey } from "../_shared/keys.ts";
import { triggerSecretOk } from "../_shared/trigger-auth.ts";
import { claimSend } from "../_shared/send-claim.ts";
const FROM_EMAIL = "WRotate <notifications@wrotate.com>";

async function hmacSign(uid: string, cat: string, key: string): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(`${uid}:${cat}`));
  return base64UrlEncode(new Uint8Array(sig));
}

serve(async (req) => {
  // Called only by our DB trigger (webhook_with_secret), which sends the
  // Vault-held secret; a replayed or forged call is refused (audit L8).
  if (!triggerSecretOk(req.headers.get("x-campaign-secret"), Deno.env.get("CAMPAIGN_TRIGGER_SECRET"))) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
  }
  try {
    const payload = await req.json();

    // Webhook payload from Supabase: { type: "INSERT", record: {...} }
    const record = payload.record;
    if (!isValidRecord(record)) {
      return new Response(JSON.stringify({ error: "Invalid payload" }), { status: 400 });
    }

    // Webhook verification: re-read the row and use ITS fields, not the request
    // body. A forged POST with a known notification id could otherwise email an
    // arbitrary user about an arbitrary actor/type.
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseKey = serviceKey();
    // Unsubscribe links use a dedicated secret when set, else the service-role
    // key. The verifier accepts both, so rotating the service-role key does not
    // invalidate links already delivered. See audit S4.
    const unsubKey = Deno.env.get("UNSUBSCRIBE_HMAC_SECRET") ?? "";
    const supabase = createClient(supabaseUrl, supabaseKey);

    const { data: dbRecord, error: verifyError } = await supabase
      .from("notifications")
      .select("id, user_id, type, actor_id, ref_id, created_at")
      .eq("id", record.id)
      .maybeSingle();
    if (verifyError || !dbRecord) {
      console.warn(`[send-email] Record ${record.id} not found in notifications table — rejecting`);
      return new Response(JSON.stringify({ error: "Record not found" }), { status: 400 });
    }
    const { user_id, type, actor_id } = dbRecord;

    // Don't send email for self-notifications
    if (user_id === actor_id) {
      return new Response(JSON.stringify({ skipped: "self-notification" }), { status: 200 });
    }

    // Map type to category
    const category = TYPE_TO_CATEGORY[type];
    if (!category) {
      return new Response(JSON.stringify({ skipped: "unknown type" }), { status: 200 });
    }

    // Look up recipient's email preferences
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("email_prefs, display_name, username, language")
      .eq("id", user_id)
      .single();

    if (profileError || !profile) {
      return new Response(JSON.stringify({ skipped: "no profile", error: profileError }), { status: 200 });
    }

    // Check if this category is enabled (per-key merge so a prefs object missing
    // a newer key falls back to that category's default instead of opting out)
    const prefs = effectivePrefs(profile.email_prefs);
    if (!prefs[category]) {
      return new Response(JSON.stringify({ skipped: "category disabled", category }), { status: 200 });
    }

    if (isWearTestReminder(type)) {
      const [tok, st] = await Promise.all([
        supabase.from("device_tokens").select("token").eq("user_id", user_id),
        supabase.from("push_auth_status").select("status").eq("user_id", user_id),
      ]);
      if (tok.error || st.error) console.error("[send-email] push status lookup failed:", tok.error ?? st.error);
      if (!reminderNeedsEmail(tok.data, st.data)) {
        return new Response(JSON.stringify({ skipped: "push reaches this member" }), { status: 200 });
      }
    }

    // Get recipient's email from auth.users (requires service role)
    const { data: authUser, error: authError } = await supabase.auth.admin.getUserById(user_id);
    if (authError || !authUser?.user?.email) {
      return new Response(JSON.stringify({ skipped: "no email", error: authError }), { status: 200 });
    }

    const recipientEmail = authUser.user.email;

    // In the language the recipient chose in the app; English when none is recorded.
    const lang = pickLang(profile.language);

    // Look up actor's display name
    let actorName = resolveActorName(null, lang);
    if (actor_id) {
      const { data: actor } = await supabase
        .from("profiles")
        .select("display_name, username")
        .eq("id", actor_id)
        .single();
      if (actor) {
        actorName = resolveActorName(actor, lang);
      }
    }

    // For comment/mention types, look up the actual comment text
    let commentBody: string | undefined;
    let mentionSource: string | undefined;
    if (shouldFetchCommentBody(type, dbRecord.ref_id, actor_id)) {
      const { data: commentRow } = await supabase
        .from("comments")
        .select("body, created_at")
        .eq("log_id", dbRecord.ref_id)
        .eq("user_id", actor_id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      // A mention can also come from the post's own caption — same ref_id, no
      // comment row — so look the log up too and let pickMentionText decide.
      let logRow = null;
      if (type === "mention") {
        const { data } = await supabase
          .from("logs")
          .select("notes, created_at")
          .eq("id", dbRecord.ref_id)
          .eq("user_id", actor_id)
          .maybeSingle();
        logRow = data;
      }

      const picked = pickMentionText(dbRecord.created_at, commentRow, logRow);
      commentBody = picked.text;
      mentionSource = picked.source;
    }

    // Build email content
    let content: { subject: string; body: string } | null;
    if (isWearTestReminder(type)) {
      const { data: w } = await supabase.from("watches").select("brand, name").eq("id", dbRecord.ref_id).eq("user_id", user_id).maybeSingle();
      content = buildWearTestEmail(type, w ? `${w.brand ?? ""} ${w.name ?? ""}`.trim() : "", lang);
    } else {
      content = buildEmailContent(type, actorName, commentBody, mentionSource, lang);
    }
    if (!content) {
      return new Response(JSON.stringify({ skipped: "no template for type" }), { status: 200 });
    }

    // Replay guard (audit 11-06 F3): claim the row before sending, so a
    // replayed webhook for the same notification never double-emails.
    if (!(await claimSend(supabase, dbRecord.id, "emailed_at"))) {
      return new Response(JSON.stringify({ skipped: "already emailed" }), { status: 200 });
    }

    // Generate signed unsubscribe URL
    const sig = await hmacSign(user_id, category, unsubKey);
    const unsubUrl = buildUnsubUrl(supabaseUrl, user_id, category, sig);

    const html = buildHtmlEmail(content.subject, content.body, unsubUrl, lang, type);

    // Send via SES
    const result = await sendEmail({
      from: FROM_EMAIL,
      to: [recipientEmail],
      subject: content.subject,
      html,
      // What this email IS, for the admin stats — the subject may be translated.
      msgKey: type,
      headers: {
        "List-Unsubscribe": `<${unsubUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      // Click tracking only for an iOS 2.6+ install; see _shared/tracked.ts.
      ...(await trackedConfigSet(supabase, user_id)),
    });

    if (!result.ok) {
      console.error("[send-email] send error:", result.error);
      return new Response(JSON.stringify({ error: "email send failed", details: result.error }), { status: 500 });
    }

    console.log(`[send-email] Sent to ${recipientEmail} (${type}/${category})`);
    return new Response(JSON.stringify({ sent: true, id: result.id }), { status: 200 });

  } catch (err) {
    console.error("[send-email] Error:", err);
    return new Response(JSON.stringify({ error: String(err) }), { status: 500 });
  }
});
