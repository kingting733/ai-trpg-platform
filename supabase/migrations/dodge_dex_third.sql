-- 閃避 is now DEX ÷ 3 (was DEX ÷ 2). Cards store the FULL value (base + points),
-- so existing ones must be moved to the new base; trained points are kept.
-- Safe to run twice: the marker comment makes a second run do nothing.
do $$
begin
  if coalesce(obj_description('public.character_cards'::regclass, 'pg_class'), '') like '%[dodge:dex3]%' then
    raise notice 'dodge already converted';
    return;
  end if;

  update public.character_cards
     set skills = jsonb_set(skills, '{dodge}',
           to_jsonb(greatest(0, (skills->>'dodge')::int - floor(dex / 2.0)::int + floor(dex / 3.0)::int)))
   where jsonb_typeof(skills->'dodge') = 'number';

  -- In-room copies, so a game already running uses the same rule.
  update public.characters
     set skills = jsonb_set(skills, '{dodge}',
           to_jsonb(greatest(0, (skills->>'dodge')::int - floor(dex / 2.0)::int + floor(dex / 3.0)::int)))
   where jsonb_typeof(skills->'dodge') = 'number';

  execute format('comment on table public.character_cards is %L',
    trim(coalesce(obj_description('public.character_cards'::regclass, 'pg_class'), '') || ' [dodge:dex3]'));
end $$;
