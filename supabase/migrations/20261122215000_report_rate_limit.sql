-- Rate limit durável do endpoint /api/report.
-- Contadores ficam no Postgres, não na memória da função serverless.
-- A tabela e a RPC são restritas ao service_role: usuários não podem
-- consumir a cota global chamando a RPC diretamente.

create table if not exists public.viva_report_rate_limits (
  bucket text primary key,
  window_start timestamptz not null,
  hits integer not null default 0,
  constraint viva_report_rate_limits_bucket_size check (char_length(bucket) between 1 and 120),
  constraint viva_report_rate_limits_hits_nonnegative check (hits >= 0)
);

comment on table public.viva_report_rate_limits is 'Contadores do rate limit de relatórios. Sem conteúdo de saúde.';

create index if not exists viva_report_rate_limits_window_idx
  on public.viva_report_rate_limits (window_start);

alter table public.viva_report_rate_limits enable row level security;
alter table public.viva_report_rate_limits force row level security;

revoke all on table public.viva_report_rate_limits from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.viva_report_rate_limits to service_role;

drop policy if exists viva_report_rate_limits_service on public.viva_report_rate_limits;
create policy viva_report_rate_limits_service on public.viva_report_rate_limits
  for all to service_role
  using (true)
  with check (true);

-- Remove assinaturas antigas, caso uma versão anterior tenha sido aplicada.
drop function if exists public.viva_consume_report_quota();
drop function if exists public.viva_consume_report_quota(uuid);

create or replace function public.viva_consume_report_quota(p_user_id uuid, p_ip_hash text default null)
returns table (allowed boolean, retry_after integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  now_ts timestamptz;
  user_window_start timestamptz;
  minute_start timestamptz;
  day_start timestamptz;
  user_window integer;
  user_day integer;
  ip_minute integer;
  ip_day integer;
  global_minute integer;
  wait_seconds integer := 60;
begin
  if p_user_id is null then
    raise exception 'missing_user' using errcode = '22023';
  end if;
  if p_ip_hash is not null and p_ip_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_ip_hash' using errcode = '22023';
  end if;

  now_ts := clock_timestamp();
  -- Janela fixa de 10 minutos, alinhada ao relógio: 5 chamadas por janela.
  user_window_start := to_timestamp(floor(extract(epoch from now_ts) / 600) * 600);
  minute_start := date_trunc('minute', now_ts);
  day_start := date_trunc('day', now_ts);

  insert into public.viva_report_rate_limits as limits (bucket, window_start, hits)
  values ('user:' || p_user_id::text || ':10m', user_window_start, 1)
  on conflict (bucket) do update
    set hits = case when limits.window_start < excluded.window_start then 1 else limits.hits + 1 end,
        window_start = case when limits.window_start < excluded.window_start then excluded.window_start else limits.window_start end
  returning limits.hits into user_window;

  insert into public.viva_report_rate_limits as limits (bucket, window_start, hits)
  values ('user:' || p_user_id::text || ':day', day_start, 1)
  on conflict (bucket) do update
    set hits = case when limits.window_start < excluded.window_start then 1 else limits.hits + 1 end,
        window_start = case when limits.window_start < excluded.window_start then excluded.window_start else limits.window_start end
  returning limits.hits into user_day;

  if p_ip_hash is not null then
    insert into public.viva_report_rate_limits as limits (bucket, window_start, hits)
    values ('ip:' || p_ip_hash || ':minute', minute_start, 1)
    on conflict (bucket) do update
      set hits = case when limits.window_start < excluded.window_start then 1 else limits.hits + 1 end,
          window_start = case when limits.window_start < excluded.window_start then excluded.window_start else limits.window_start end
    returning limits.hits into ip_minute;

    insert into public.viva_report_rate_limits as limits (bucket, window_start, hits)
    values ('ip:' || p_ip_hash || ':day', day_start, 1)
    on conflict (bucket) do update
      set hits = case when limits.window_start < excluded.window_start then 1 else limits.hits + 1 end,
          window_start = case when limits.window_start < excluded.window_start then excluded.window_start else limits.window_start end
    returning limits.hits into ip_day;
  else
    ip_minute := 0;
    ip_day := 0;
  end if;

  -- Chamadas já bloqueadas por usuário/IP não podem consumir a cota global.
  if user_window > 5 or user_day > 20 or (p_ip_hash is not null and (ip_minute > 10 or ip_day > 50)) then
    if user_window > 5 then
      wait_seconds := greatest(
        wait_seconds,
        ceil(extract(epoch from (user_window_start + interval '10 minutes' - now_ts)))::integer
      );
    end if;
    if user_day > 20 then
      wait_seconds := greatest(
        wait_seconds,
        ceil(extract(epoch from (day_start + interval '1 day' - now_ts)))::integer
      );
    end if;
    if ip_minute > 10 then
      wait_seconds := greatest(
        wait_seconds,
        ceil(extract(epoch from (minute_start + interval '1 minute' - now_ts)))::integer
      );
    end if;
    if ip_day > 50 then
      wait_seconds := greatest(
        wait_seconds,
        ceil(extract(epoch from (day_start + interval '1 day' - now_ts)))::integer
      );
    end if;

    allowed := false;
    retry_after := least(greatest(wait_seconds, 1), 86400);

    delete from public.viva_report_rate_limits
    where window_start < now_ts - interval '2 days';

    return next;
    -- Em funções SETOF/TABLE, RETURN NEXT não encerra a execução; RETURN encerra.
    return;
  end if;

  -- O upsert condicional só incrementa se ainda houver cota global na janela.
  -- Se não houver linha retornada, a chamada foi bloqueada sem consumir a cota.
  insert into public.viva_report_rate_limits as limits (bucket, window_start, hits)
  values ('global:minute', minute_start, 1)
  on conflict (bucket) do update
    set hits = case when limits.window_start < excluded.window_start then 1 else limits.hits + 1 end,
        window_start = case when limits.window_start < excluded.window_start then excluded.window_start else limits.window_start end
    where limits.window_start < excluded.window_start or limits.hits < 100
  returning limits.hits into global_minute;

  if global_minute is null then
    select hits into global_minute
    from public.viva_report_rate_limits
    where bucket = 'global:minute';

    wait_seconds := greatest(
      wait_seconds,
      ceil(extract(epoch from (minute_start + interval '1 minute' - now_ts)))::integer
    );
    allowed := false;
  else
    allowed := true;
  end if;

  delete from public.viva_report_rate_limits
  where window_start < now_ts - interval '2 days';

  retry_after := least(greatest(wait_seconds, 1), 86400);
  return next;
end;
$$;

alter function public.viva_consume_report_quota(uuid, text) owner to service_role;
revoke all on function public.viva_consume_report_quota(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.viva_consume_report_quota(uuid, text) to service_role;
