-- Migration: 角色造型 (dress-up look)
--
-- Purely cosmetic: which face, hair, clothes, accessory and backdrop a player
-- picked for an investigator. Shape and allowed values: lib/game/look.ts.
-- NULL = never dressed up; the UI then shows the occupation picture as before.
--
--   character_cards.look  the player's own choice, written by
--                         PATCH /api/characters/[id]/look (service role)
--   characters.look       copied from the card when it enters a room, and kept
--                         in step when the player changes it later
--
-- No policy change: clients can already only SELECT these tables, and the look
-- is meant to be seen by everybody in the room.
--
-- RUN ONCE in the Supabase SQL editor. Safe to re-run.
ALTER TABLE public.character_cards ADD COLUMN IF NOT EXISTS look JSONB;
ALTER TABLE public.characters      ADD COLUMN IF NOT EXISTS look JSONB;
