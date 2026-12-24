import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  coerceModelChoice,
  coerceThinkingConfig,
  invalidateThinkingCache,
  isMissingTableError,
  getAiStatus,
  mergeAiSettings,
} from "@/lib/ai/settings";
import { testLuna } from "@/lib/ai/provider";

export const runtime = "nodejs";

async function requireAdmin() {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { data: me } = await supabase.from("users").select("role").eq("id", user.id).single();
  if (me?.role !== "admin") {
    return { error: NextResponse.json({ error: "Forbidden — admin only." }, { status: 403 }) };
  }
  return { supabase };
}

// Read the current thinking config and which AI this site uses.
export async function GET() {
  const { error } = await requireAdmin();
  if (error) return error;

  // Service-role: ai_settings has no client policies (server-only table).
  // getAiStatus() also reports whether the table exists at all, so the
  // UI can warn about a missing migration instead of silently showing all-off.
  const { config, model, available, reason } = await getAiStatus();
  return NextResponse.json({ thinking: config, model, missing: !available, reason });
}

// Save the thinking config, or this site's AI choice ({ model }). Only the part
// that was sent changes: both sites share this row.
export async function PATCH(request: Request) {
  const { error } = await requireAdmin();
  if (error) return error;

  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }

  const model = body?.model;
  if (model !== undefined && model !== "default" && model !== "luna") {
    return NextResponse.json({ error: "沒有這個 AI 選項。" }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: row, error: readErr } = await admin
    .from("ai_settings").select("thinking").eq("id", 1).maybeSingle();

  // A key that does not work would replace every turn's story with an error
  // notice, so Luna has to answer once before it can be chosen.
  if (model === "luna" && !readErr) {
    const problem = await testLuna();
    if (problem) return NextResponse.json({ error: problem }, { status: 422 });
  }

  const next = mergeAiSettings(
    row?.thinking,
    model !== undefined ? { model } : { thinking: coerceThinkingConfig(body?.thinking ?? body) }
  );
  const { error: upErr } = readErr
    ? { error: readErr }
    : await admin.from("ai_settings").upsert({ id: 1, thinking: next, updated_at: new Date().toISOString() });
  if (upErr) {
    // "Could not find the table 'public.ai_settings' in the schema cache" is
    // not an outage — it means the migration has not been run. Say that,
    // instead of leaking a raw PostgREST message the admin can't act on.
    if (isMissingTableError(upErr)) {
      return NextResponse.json(
        {
          error:
            "尚未建立 ai_settings 資料表，無法儲存。請先在 Supabase SQL Editor 執行 " +
            "supabase/migrations/add_ai_settings.sql，然後重新整理此頁。" +
            "（在此之前所有 AI 呼叫都會以「關閉推理」執行，功能不受影響。）",
          missing: true,
        },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: upErr.message }, { status: 500 });
  }

  // Clears THIS instance's cache only — other warm serverless instances keep
  // their copy until the TTL lapses, which is why the UI advertises a delay.
  invalidateThinkingCache();
  return NextResponse.json({ thinking: coerceThinkingConfig(next), model: coerceModelChoice(next) });
}
