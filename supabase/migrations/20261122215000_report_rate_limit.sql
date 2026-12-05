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
  wait_seconds integer := 1;
  blocked boolean := false;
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

  delete from public.viva_report_rate_limits
  where window_start < now_ts - interval '2 days';

  -- Cria/reseta as linhas na mesma ordem em todas as chamadas. O upsert sem
  -- incremento adquire o lock da linha; a decisão e os incrementos vêm depois.
  insert into public.viva_report_rate_limits as limits (bucket, window_start, hits)
  values ('user:' || p_user_id::text || ':10m', user_window_start, 0)
  on conflict (bucket) do update
    set hits = case when limits.window_start < excluded.window_start then 0 else limits.hits end,
        window_start = case when limits.window_start < excluded.window_start then excluded.window_start else limits.window_start end
  returning limits.hits into user_window;

  insert into public.viva_report_rate_limits as limits (bucket, window_start, hits)
  values ('user:' || p_user_id::text || ':day', day_start, 0)
  on conflict (bucket) do update
    set hits = case when limits.window_start < excluded.window_start then 0 else limits.hits end,
        window_start = case when limits.window_start < excluded.window_start then excluded.window_start else limits.window_start end
  returning limits.hits into user_day;

  if p_ip_hash is not null then
    insert into public.viva_report_rate_limits as limits (bucket, window_start, hits)
    values ('ip:' || p_ip_hash || ':minute', minute_start, 0)
    on conflict (bucket) do update
      set hits = case when limits.window_start < excluded.window_start then 0 else limits.hits end,
          window_start = case when limits.window_start < excluded.window_start then excluded.window_start else limits.window_start end
    returning limits.hits into ip_minute;

    insert into public.viva_report_rate_limits as limits (bucket, window_start, hits)
    values ('ip:' || p_ip_hash || ':day', day_start, 0)
    on conflict (bucket) do update
      set hits = case when limits.window_start < excluded.window_start then 0 else limits.hits end,
          window_start = case when limits.window_start < excluded.window_start then excluded.window_start else limits.window_start end
    returning limits.hits into ip_day;
  else
    ip_minute := 0;
    ip_day := 0;
  end if;

  insert into public.viva_report_rate_limits as limits (bucket, window_start, hits)
  values ('global:minute', minute_start, 0)
  on conflict (bucket) do update
    set hits = case when limits.window_start < excluded.window_start then 0 else limits.hits end,
        window_start = case when limits.window_start < excluded.window_start then excluded.window_start else limits.window_start end
  returning limits.hits into global_minute;

  -- Só conta a requisição se ela passa por todos os limites. Uma chamada
  -- bloqueada pelo IP, por exemplo, não consome a cota do usuário.
  if user_window + 1 > 5 then
    blocked := true;
    wait_seconds := greatest(
      wait_seconds,
      ceil(extract(epoch from (user_window_start + interval '10 minutes' - now_ts)))::integer
    );
  end if;
  if user_day + 1 > 20 then
    blocked := true;
    wait_seconds := greatest(
      wait_seconds,
      ceil(extract(epoch from (day_start + interval '1 day' - now_ts)))::integer
    );
  end if;
  if p_ip_hash is not null and ip_minute + 1 > 10 then
    blocked := true;
    wait_seconds := greatest(
      wait_seconds,
      ceil(extract(epoch from (minute_start + interval '1 minute' - now_ts)))::integer
    );
  end if;
  if p_ip_hash is not null and ip_day + 1 > 50 then
    blocked := true;
    wait_seconds := greatest(
      wait_seconds,
      ceil(extract(epoch from (day_start + interval '1 day' - now_ts)))::integer
    );
  end if;
  if global_minute + 1 > 100 then
    blocked := true;
    wait_seconds := greatest(
      wait_seconds,
      ceil(extract(epoch from (minute_start + interval '1 minute' - now_ts)))::integer
    );
  end if;

  if blocked then
    allowed := false;
    retry_after := least(greatest(wait_seconds, 1), 86400);
    return next;
    -- Em funções SETOF/TABLE, RETURN NEXT não encerra a execução; RETURN encerra.
    return;
  end if;

  update public.viva_report_rate_limits set hits = hits + 1
  where bucket = 'user:' || p_user_id::text || ':10m';

  update public.viva_report_rate_limits set hits = hits + 1
  where bucket = 'user:' || p_user_id::text || ':day';

  if p_ip_hash is not null then
    update public.viva_report_rate_limits set hits = hits + 1
    where bucket = 'ip:' || p_ip_hash || ':minute';

    update public.viva_report_rate_limits set hits = hits + 1
    where bucket = 'ip:' || p_ip_hash || ':day';
  end if;

  update public.viva_report_rate_limits set hits = hits + 1
  where bucket = 'global:minute';

  allowed := true;
  retry_after := 1;
  return next;
end;
$$;

alter function public.viva_consume_report_quota(uuid, text) owner to service_role;
revoke all on function public.viva_consume_report_quota(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.viva_consume_report_quota(uuid, text) to service_role;
