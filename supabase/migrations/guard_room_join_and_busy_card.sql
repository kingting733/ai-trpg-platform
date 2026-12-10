-- Finding 7 + Finding 8 DB hardening:
--   1. Restrict client room_players INSERT to rooms in status = 'waiting' and
--      below max_players (serialized on the parent rooms row via FOR UPDATE),
--      while keeping the service-role bypass and pinning character_id/turn_order.
--   2. Extend reject_busy_card() so a character_card active in another waiting
--      or in_progress room cannot enter a second room (in addition to the
--      existing interlude-mission check).
--   3. Add a partial unique index on card_growth(card_id, room_id) where
--      scenario_id IS NULL so legacy null-scenario rooms are also race-safe.
--
-- RUN MANUALLY in the Supabase SQL editor, ONLY AFTER the code deploy that
-- updates JoinRoomModal, /api/rooms/[id]/select-card, /api/rooms/[id]/create-character,
-- and /api/rooms/[id]/growth. Idempotent.

-- ── 1. Helper for locking + checking parent room joinability under RLS ───────
-- Because harden_rls_phase3.sql dropped all client UPDATE policies on public.rooms,
-- running `SELECT ... FROM public.rooms ... FOR UPDATE` inside a SECURITY INVOKER
-- trigger would evaluate UPDATE RLS and return 0 rows for authenticated callers.
-- Keeping guard_room_players_insert() SECURITY INVOKER preserves its exact
-- `current_user in ('postgres', 'supabase_admin')` bypass semantics, while this
-- internal SECURITY DEFINER helper performs the FOR UPDATE lock and exact count.
create or replace function public.assert_room_joinable(p_room_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
  v_max integer;
  v_count integer;
begin
  if pg_trigger_depth() = 0 then
    raise exception 'assert_room_joinable may only be called from a trigger';
  end if;

  select status, max_players
    into v_status, v_max
    from public.rooms
   where id = p_room_id
   for update;

  if not found then
    raise exception '找不到此房間。';
  end if;

  if v_status is distinct from 'waiting' then
    raise exception '此房間冒險已經開始，無法中途加入。';
  end if;

  select count(*)
    into v_count
    from public.room_players
   where room_id = p_room_id;

  if v_count >= coalesce(v_max, 8) then
    raise exception '此房間已滿。';
  end if;
end $$;

revoke all on function public.assert_room_joinable(uuid) from public, anon;
grant execute on function public.assert_room_joinable(uuid) to authenticated, service_role;

-- ── 2. room_players INSERT guard ─────────────────────────────────────────────
create or replace function public.guard_room_players_insert()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if public.is_service_role() or current_user in ('postgres', 'supabase_admin') then
    return new;
  end if;

  if new.user_id is distinct from auth.uid() then
    raise exception '只能以自己的身分加入房間。';
  end if;

  perform public.assert_room_joinable(new.room_id);

  new.character_id := null;
  new.turn_order := null;
  return new;
end $$;

drop trigger if exists trg_guard_room_players_insert on public.room_players;
create trigger trg_guard_room_players_insert
  before insert on public.room_players
  for each row execute function public.guard_room_players_insert();

-- ── 3. characters INSERT busy-card guard ─────────────────────────────────────
-- Preserves the existing interlude-mission check from add_interlude_missions.sql
-- and adds a check blocking cards already active in another live room.
create or replace function public.reject_busy_card()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.source_card_id is not null and exists (
    select 1 from public.card_missions m
    where m.card_id = new.source_card_id and m.claimed_at is null
  ) then
    raise exception '此調查員正在執行幕間任務，尚未歸來。';
  end if;

  if new.source_card_id is not null and exists (
    select 1
    from public.characters c
    join public.rooms r on r.id = c.room_id
    where c.source_card_id = new.source_card_id
      and c.room_id <> new.room_id
      and r.status in ('waiting', 'in_progress')
  ) then
    raise exception '此調查員正在另一場冒險中，無法同時進入多個房間。';
  end if;

  return new;
end;
$$;

drop trigger if exists trg_reject_busy_card on public.characters;
create trigger trg_reject_busy_card
  before insert on public.characters
  for each row execute function public.reject_busy_card();

-- ── 4. Legacy null-scenario growth uniqueness (Finding 8 companion) ──────────
create unique index if not exists card_growth_card_room_null_scen_uniq
  on public.card_growth(card_id, room_id)
  where scenario_id is null;
