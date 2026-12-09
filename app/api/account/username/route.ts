import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Update the authenticated user's username.
 * Runs through the service-role client after session verification so users
 * cannot write directly to public.users (where points/role live).
 */
export async function POST(request: Request) {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "請先登入。" }, { status: 401 });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch (err) {
      console.error("[account/username] invalid JSON body:", err);
      return NextResponse.json({ error: "請求格式錯誤。" }, { status: 400 });
    }

    const rawUsername =
      body && typeof body === "object" && "username" in body
        ? (body as { username?: unknown }).username
        : undefined;

    if (typeof rawUsername !== "string") {
      return NextResponse.json({ error: "使用者名稱不可為空。" }, { status: 400 });
    }

    const u = rawUsername.trim();
    if (!u) {
      return NextResponse.json({ error: "使用者名稱不可為空。" }, { status: 400 });
    }
    if (u.length < 2) {
      return NextResponse.json({ error: "使用者名稱至少需要 2 個字元。" }, { status: 400 });
    }
    if (u.length > 30) {
      return NextResponse.json({ error: "使用者名稱不可超過 30 個字元。" }, { status: 400 });
    }
    if (!/^[a-zA-Z0-9_\- ]+$/.test(u)) {
      return NextResponse.json(
        { error: "使用者名稱只能包含字母、數字、空格、連字號和底線。" },
        { status: 400 }
      );
    }

    const admin = createAdminClient();
    const { data: updated, error: updateError } = await admin
      .from("users")
      .update({ username: u })
      .eq("id", user.id)
      .select("username")
      .maybeSingle();

    if (updateError) {
      const msg = updateError.message.toLowerCase();
      if (updateError.code === "23505" || msg.includes("unique") || msg.includes("duplicate")) {
        return NextResponse.json({ error: "該使用者名稱已被使用。" }, { status: 409 });
      }
      console.error("[account/username] update failed:", updateError);
      return NextResponse.json({ error: "更新使用者名稱失敗，請稍後再試。" }, { status: 500 });
    }

    if (!updated) {
      return NextResponse.json({ error: "找不到使用者資料。" }, { status: 404 });
    }

    return NextResponse.json({ username: updated.username });
  } catch (err) {
    console.error("[account/username] unexpected error:", err);
    return NextResponse.json({ error: "更新使用者名稱失敗，請稍後再試。" }, { status: 500 });
  }
}
