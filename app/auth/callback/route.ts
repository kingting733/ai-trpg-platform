import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");

  if (code) {
    try {
      const supabase = createClient();
      const { data, error: exchangeErr } = await supabase.auth.exchangeCodeForSession(code);
      if (exchangeErr) {
        console.error("[auth/callback] exchangeCodeForSession failed:", exchangeErr.message);
      }

      // Ensure public.users profile exists after email confirmation.
      // The DB trigger creates it on auth.users INSERT, but this is a
      // belt-and-suspenders fallback for any accounts that predate the trigger.
      if (data.user) {
        const { data: profile } = await supabase
          .from("users")
          .select("id")
          .eq("id", data.user.id)
          .maybeSingle();

        if (!profile) {
          const fallbackUsername =
            (data.user.user_metadata?.username as string | undefined) ??
            (data.user.email?.split("@")[0] ?? "adventurer").slice(0, 24) +
              "_" + data.user.id.slice(0, 4);
          const { error: insertErr } = await supabase.from("users").insert({
            id: data.user.id,
            email: data.user.email ?? "",
            username: fallbackUsername,
          });
          if (insertErr) {
            console.error("[auth/callback] fallback profile insert failed:", insertErr.message);
          }
        }

        // Grant the free starter investigator so a brand-new account never lands
        // on an empty roster. Atomic + idempotent (claim_starter_card), so the
        // duplicate calls from the login page / roster page are harmless.
        const admin = createAdminClient();
        const { data: won, error: claimErr } = await admin.rpc("claim_starter_card", {
          p_user: data.user.id,
        });
        if (claimErr) {
          console.error("[auth/callback] claim_starter_card failed:", claimErr.message);
        } else if (won === true) {
          const { buildStarterCard } = await import("@/lib/cards/starter");
          const { error: cardErr } = await admin
            .from("character_cards")
            .insert({ user_id: data.user.id, ...buildStarterCard() });
          if (cardErr) {
            // Release the claim so it can be retried elsewhere.
            const { error: releaseErr } = await admin
              .from("users")
              .update({ starter_card_granted_at: null })
              .eq("id", data.user.id);
            if (releaseErr) {
              console.error("[auth/callback] release claim failed:", releaseErr.message);
            }
            console.error("[auth/callback] starter grant failed, claim released:", cardErr.message);
          }
        }
      }
    } catch (err) {
      console.error("[auth/callback] unexpected error:", err);
    }
  }

  return NextResponse.redirect(`${origin}/`);
}
