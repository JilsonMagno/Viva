-- Limites de defesa em profundidade para relatórios. As constraints são
-- adicionadas como NOT VALID para não bloquear a migração por registros antigos;
-- novas linhas passam a ser validadas.

alter table public.viva_reports
  add constraint viva_reports_context_size
  check (pg_column_size(context) <= 32768) not valid;

alter table public.viva_reports
  add constraint viva_reports_kind_allowlist
  check (kind in ('chat', 'photo', 'meal', 'other')) not valid;
