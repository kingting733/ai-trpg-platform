import { createBrowserClient } from "@supabase/ssr";

export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  );
}

/** Who is signed in, read from this browser's own session, with no network trip
 *  unless the token has expired. Fine for deciding what to load or show: the
 *  database checks the token again on every query. Never use this on the server. */
export async function currentUser(supabase: ReturnType<typeof createClient>) {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.user ?? null;
}
