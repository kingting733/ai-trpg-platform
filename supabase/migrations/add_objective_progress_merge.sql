-- Atomic merge for rooms.objective_progress.
--
-- RUN MANUALLY in the Supabase SQL editor. Migrations are never auto-applied.
--
-- BEFORE: app/api/gm/respond/route.ts wrote the WHOLE column from a snapshot
-- taken at the start of the request (line 91). The turn baton is handed to the
-- next player at line 1216, well before generateGMResponseStreaming and
-- checkObjectiveProgress finish, so a concurrent turn could overwrite — and
-- silently erase — an objective the previous turn had just completed.
--
-- AFTER:  only the keys in p_patch are applied, under a FOR UPDATE row lock,
-- and a completion already recorded (done = true) is never overwritten.
--
-- Execution is restricted to service_role (called via createAdminClient() in
-- the server route after turn ownership is verified) so browser clients cannot
-- invoke this SECURITY DEFINER function directly to forge objective progress.

CREATE OR REPLACE FUNCTION public.merge_objective_progress(
  p_room_id uuid,
  p_patch   jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  merged     jsonb;
  safe_patch jsonb;
  k          text;
  v          jsonb;
BEGIN
  SELECT CASE
           WHEN objective_progress IS NULL OR jsonb_typeof(objective_progress) <> 'object'
           THEN '{}'::jsonb
           ELSE objective_progress
         END
    INTO merged
    FROM public.rooms
   WHERE id = p_room_id
     FOR UPDATE;            -- serialises concurrent turns on this room

  IF NOT FOUND THEN
    RETURN NULL;            -- no such room; caller logs it
  END IF;

  safe_patch := CASE
    WHEN p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object'
    THEN '{}'::jsonb
    ELSE p_patch
  END;

  FOR k, v IN SELECT key, value FROM jsonb_each(safe_patch) LOOP
    -- A completion is permanent: never let a later (or staler) write undo it.
    IF (merged -> k ->> 'done') = 'true' THEN
      CONTINUE;
    END IF;
    merged := jsonb_set(merged, ARRAY[k], v, true);
  END LOOP;

  UPDATE public.rooms SET objective_progress = merged WHERE id = p_room_id;
  RETURN merged;
END $$;

REVOKE ALL ON FUNCTION public.merge_objective_progress(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_objective_progress(uuid, jsonb) TO service_role;
