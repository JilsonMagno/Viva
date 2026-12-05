-- A escrita no cache global é uma operação de servidor. Usuários autenticados
-- não podem executar as RPCs diretamente, nem sobrescrever alimentos para todos.
-- As funções usam SECURITY INVOKER: o privilégio de escrita vem do service_role,
-- não de um owner poderoso, reduzindo o risco de escalada.

do $$
begin
  if to_regclass('public.viva_foods') is null then
    raise exception 'viva_foods missing: apply 20261122150000_food_cache.sql first'
      using errcode = '42P01';
  end if;
end;
$$;

create or replace function public.viva_save_food(
  p_query text,
  p_food jsonb,
  p_found boolean,
  p_source text default 'Open Food Facts',
  p_source_url text default null
)
returns void
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  q text := lower(trim(coalesce(p_query, '')));
  food_name text;
  kcal numeric;
  protein numeric;
  carbs numeric;
  fat numeric;
  serving numeric;
begin
  if current_user <> 'service_role' then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  p_found := coalesce(p_found, false);

  if char_length(q) < 2 or char_length(q) > 120 or q !~ '^[a-z0-9 ]+$' then
    raise exception 'invalid_query' using errcode = '22023';
  end if;

  if nullif(trim(p_source_url), '') is not null and p_source_url !~ '^https?://' then
    raise exception 'invalid_source_url' using errcode = '22023';
  end if;

  if p_found then
    if p_food is null or jsonb_typeof(p_food) <> 'object' then
      raise exception 'invalid_food' using errcode = '22023';
    end if;

    if p_food ? 'url' and (p_food ->> 'url') !~ '^https?://' then
      raise exception 'invalid_food_url' using errcode = '22023';
    end if;

    food_name := trim(coalesce(p_food ->> 'name', ''));
    if food_name = '' or char_length(food_name) > 120 then
      raise exception 'invalid_food_name' using errcode = '22023';
    end if;

    kcal := (p_food ->> 'kcal')::numeric;
    protein := (p_food ->> 'protein')::numeric;
    carbs := (p_food ->> 'carbs')::numeric;
    fat := (p_food ->> 'fat')::numeric;
    serving := nullif(p_food ->> 'servingGrams', '')::numeric;

    if kcal is null or kcal < 0 or kcal > 1000
      or protein is null or protein < 0 or protein > 100
      or carbs is null or carbs < 0 or carbs > 100
      or fat is null or fat < 0 or fat > 100
      or (serving is not null and (serving <= 0 or serving > 5000)) then
      raise exception 'invalid_food_values' using errcode = '22023';
    end if;
  else
    p_food := null;
  end if;

  insert into public.viva_foods (query, food, found, source, source_url)
  values (q, p_food, p_found, coalesce(nullif(trim(p_source), ''), 'Open Food Facts'), nullif(trim(p_source_url), ''))
  on conflict (query) do update set
    food = excluded.food,
    found = excluded.found,
    source = excluded.source,
    source_url = excluded.source_url,
    updated_at = now(),
    last_used_at = now();
end;
$$;

create or replace function public.viva_touch_food(p_query text)
returns void
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if current_user <> 'service_role' then
    raise exception 'not_authorized' using errcode = '42501';
  end if;

  update public.viva_foods
  set hits = hits + 1, last_used_at = now()
  where query = lower(trim(coalesce(p_query, '')));
end;
$$;

grant usage on schema public to service_role;

-- Privilégios mínimos: o cache é público para leitura autenticada e só o
-- backend escreve. Revogar antes de conceder remove grants padrão amplos.
revoke all on table public.viva_foods from anon, authenticated, service_role;
grant select on table public.viva_foods to authenticated;
grant select, insert, update on table public.viva_foods to service_role;

revoke all on function public.viva_save_food(text, jsonb, boolean, text, text) from public, anon, authenticated;
revoke all on function public.viva_touch_food(text) from public, anon, authenticated;
grant execute on function public.viva_save_food(text, jsonb, boolean, text, text) to service_role;
grant execute on function public.viva_touch_food(text) to service_role;
