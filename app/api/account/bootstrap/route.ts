import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Ensure a fallback public.users profile row exists for the authenticated user
 * (covers edge cases like accounts created before the DB auth trigger).
 * Ignores any request body; role, points, and username are never accepted from the client.
 */
export async function POST() {
  try {
    const supabase = createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const fallbackUsername =
      (user.email?.split("@")[0] || "adventurer").slice(0, 28) +
      "_" +
      user.id.slice(0, 4);

    const admin = createAdminClient();
    const { error } = await admin
      .from("users")
      .upsert(
        {
          id: user.id,
          email: user.email ?? "",
          username: fallbackUsername,
        },
        { onConflict: "id", ignoreDuplicates: true }
      );

    if (error) {
      console.error("[account/bootstrap] upsert failed:", error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[account/bootstrap] unexpected error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
