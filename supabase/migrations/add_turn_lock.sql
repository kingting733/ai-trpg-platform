-- Turn-execution lease lock for /api/gm/respond (Finding 2, Version 2B).
--
-- RUN MANUALLY in the Supabase SQL editor.
-- Deploy order: running this AFTER the code deploy is fine because the column
-- is nullable, and /api/gm/respond automatically falls back to Version 2A
-- behaviour (logging the fallback once) if `rooms.turn_lock_until` is missing.
-- Running this BEFORE the code deploy is also safe for the same reason.

ALTER TABLE public.rooms ADD COLUMN IF NOT EXISTS turn_lock_until timestamptz;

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
  new.turn_lock_until := null;
  return new;
end $$;
