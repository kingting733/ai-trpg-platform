-- Persist unjudged turns when the objective judge AI call fails after retry,
-- so the next turn can judge them explicitly instead of losing one-shot
-- accomplishments permanently into the non-judgeable RECENT STORY context.
--
-- RUN MANUALLY in the Supabase SQL editor. Migrations are never auto-applied.

ALTER TABLE public.rooms
  ADD COLUMN IF NOT EXISTS pending_objective_turns jsonb NOT NULL DEFAULT '[]'::jsonb;
