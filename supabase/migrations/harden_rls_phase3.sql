-- SECURITY HARDENING — PHASE 3 (holes found by a live-DB audit, 2026-12-09)
-- docs/design/security-hardening-pass.md
--
-- RUN MANUALLY in the Supabase SQL editor, ONLY AFTER the code deploy that
-- adds /api/rooms/[id]/{start,init-turns,end}, /api/account/{username,bootstrap}
-- and switches the adjust_points / claim_starter_card rpc calls to the
-- service-role client. Running it first breaks: starting a game, turn order,
-- ending a game, renaming, praying, claiming missions, the starter card.
--
-- Why phase 1 missed the worst one: harden_rls.sql dropped a policy named
-- "users_update_own", but the live policy is named "Users can update own
-- profile" (base schema). DROP POLICY IF EXISTS silently did nothing, so any
-- logged-in player could still run
--   supabase.from("users").update({ role: "admin", points: 999999 })
-- This migration drops policies by command (loop), not by guessed name.

-- ── 1. users: no client UPDATE at all ────────────────────────────────────────
do $$
declare pol record;
begin
  for pol in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'users' and cmd in ('UPDATE', 'ALL')
  loop
    execute format('drop policy %I on public.users', pol.policyname);
    raise notice 'dropped users policy: %', pol.policyname;
  end loop;
end $$;
-- Duplicate of users_insert_own.
drop policy if exists "Users can insert own profile" on public.users;

-- Belt and braces: even if an INSERT/UPDATE policy reappears later, only the
-- service role may set role / points / starter_card_granted_at.
-- (Signup's handle_new_auth_user trigger inserts only id/email/username, so
-- forcing the defaults on non-service inserts changes nothing for it.)
create or replace function public.guard_users_privileged()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_service_role() or current_user in ('postgres', 'supabase_admin') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.role := 'player';
    new.points := 0;
    new.starter_card_granted_at := null;
  else
    if new.role is distinct from old.role
       or new.points is distinct from old.points
       or new.starter_card_granted_at is distinct from old.starter_card_granted_at
       or new.id is distinct from old.id then
      raise exception 'users.role/points/starter_card_granted_at are server-only';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_users_privileged on public.users;
create trigger trg_guard_users_privileged
  before insert or update on public.users
  for each row execute function public.guard_users_privileged();

-- Emails were readable by anyone holding the public anon key
-- ("Users can view all profiles" USING true). Keep the policy (usernames are
-- shown in lobbies) but take the email column away from client roles.
-- Column grants only work after revoking the table-wide SELECT.
revoke select on public.users from anon, authenticated;
grant select (id, username, role, created_at, points, starter_card_granted_at)
  on public.users to authenticated;
grant select (id, username) on public.users to anon;   -- signup username check
revoke update, delete on public.users from anon, authenticated;
revoke insert on public.users from anon;

-- ── 2. SECURITY DEFINER rpc: server-only ─────────────────────────────────────
-- adjust_points(p_user, p_delta) trusted its arguments: anyone (even signed
-- out) could POST /rest/v1/rpc/adjust_points to mint points for themselves or
-- drain someone else's. claim_starter_card(p_user) let anyone burn another
-- user's starter card.
revoke execute on function public.adjust_points(uuid, integer, integer) from public, anon, authenticated;
grant  execute on function public.adjust_points(uuid, integer, integer) to service_role;
revoke execute on function public.claim_starter_card(uuid) from public, anon, authenticated;
grant  execute on function public.claim_starter_card(uuid) to service_role;

-- ── 3. rooms: no client UPDATE; client INSERT can't seed game state ──────────
-- "Room participants can update room state" had no WITH CHECK: any player in
-- a room could set ending_type, objective_progress, inventory, npc_states,
-- location_state, current_turn_player_id, host_id… from devtools — the main
-- game's "server decides" law, bypassed.
do $$
declare pol record;
begin
  for pol in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'rooms' and cmd in ('UPDATE', 'ALL')
  loop
    execute format('drop policy %I on public.rooms', pol.policyname);
    raise notice 'dropped rooms policy: %', pol.policyname;
  end loop;
end $$;

create or replace function public.guard_rooms_insert()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_service_role() or current_user in ('postgres', 'supabase_admin') then
    return new;
  end if;
  new.status := 'waiting';
  new.current_round := 0;
  new.current_turn_player_id := null;
  new.current_choices := '[]'::jsonb;
  new.current_choices_for_player_id := null;
  new.ending_type := null;
  new.ending_title := null;
  new.ending_summary := null;
  new.objectives := '[]'::jsonb;
  new.objective_progress := '{}'::jsonb;
  new.story_summary := null;
  new.story_ledger := '[]'::jsonb;
  new.npc_states := '{}'::jsonb;
  new.first_aid_log := '{"round": 0, "healed": []}'::jsonb;
  new.revealed_locations := '{}'::text[];
  new.location_state := null;
  new.inventory := '[]'::jsonb;
  new.present_npcs := '[]'::jsonb;
  new.pending_objective_turns := '[]'::jsonb;
  return new;
end $$;
drop trigger if exists trg_guard_rooms_insert on public.rooms;
create trigger trg_guard_rooms_insert
  before insert on public.rooms
  for each row execute function public.guard_rooms_insert();

-- ── 4. room_players: no client UPDATE; join can't pre-set character/order ────
do $$
declare pol record;
begin
  for pol in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'room_players' and cmd in ('UPDATE', 'ALL')
  loop
    execute format('drop policy %I on public.room_players', pol.policyname);
    raise notice 'dropped room_players policy: %', pol.policyname;
  end loop;
end $$;

create or replace function public.guard_room_players_insert()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_service_role() or current_user in ('postgres', 'supabase_admin') then
    return new;
  end if;
  new.character_id := null;
  new.turn_order := null;
  return new;
end $$;
drop trigger if exists trg_guard_room_players_insert on public.room_players;
create trigger trg_guard_room_players_insert
  before insert on public.room_players
  for each row execute function public.guard_room_players_insert();

-- ── 5. story_logs: server-only writes ────────────────────────────────────────
-- "Room players can insert story logs" checked only auth.uid() IS NOT NULL:
-- any signed-in user could write fake GM narration into ANY room — and
-- story_logs are fed back into the GM prompt, so it was also a prompt-
-- injection path into other people's games.
do $$
declare pol record;
begin
  for pol in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'story_logs' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
  loop
    execute format('drop policy %I on public.story_logs', pol.policyname);
    raise notice 'dropped story_logs policy: %', pol.policyname;
  end loop;
end $$;

-- ── 6. Advisor fixes: pin search_path on remaining functions ────────────────
alter function public.update_updated_at() set search_path = public;
alter function public.reject_busy_card() set search_path = public;
alter function public.is_service_role() set search_path = public;

-- ── ROLLBACK (copy-paste if something legitimately needed a dropped policy) ──
-- create policy "Users can update own profile" on public.users for update using (auth.uid() = id);   -- DON'T: reopens role/points forge; route it instead
-- create policy "Room participants can update room state" on public.rooms for update
--   using ((auth.uid() = host_id) or exists (select 1 from room_players rp where rp.room_id = rooms.id and rp.user_id = auth.uid())));
-- create policy "Players can update their own room player record" on public.room_players for update
--   using (auth.uid() = user_id) with check (auth.uid() = user_id);
-- create policy "Room players can insert story logs" on public.story_logs for insert with check (auth.uid() is not null);
-- grant select on public.users to anon, authenticated;
-- grant execute on function public.adjust_points(uuid, integer, integer) to authenticated;
-- grant execute on function public.claim_starter_card(uuid) to authenticated;
-- drop trigger trg_guard_users_privileged on public.users;
-- drop trigger trg_guard_rooms_insert on public.rooms;
-- drop trigger trg_guard_room_players_insert on public.room_players;
