# Ordem das migrations

Aplique em ordem lexicográfica. As dependências entre as PRs são explícitas:

1. `20261122090000_init.sql` — cria `viva_data`, `auth` helpers e a base das políticas.
2. `20261122150000_food_cache.sql` — cria `public.viva_foods` e as funções originais do cache.
3. `20261122180000_reports.sql` — cria `public.viva_reports`.
4. `20261122200000_harden_food_cache.sql` — PR #1; exige a etapa 2 e falha com mensagem clara se `viva_foods` não existir.
5. `20261122210000_harden_reports.sql` — PR #2; exige a etapa 1, cria a tabela de relatórios se necessário e é dona de `viva_delete_my_data` e `viva_prune_reports`.
6. `20261122215000_report_rate_limit.sql` — PR #2; cria `viva_report_rate_limits` e a RPC atômica `viva_consume_report_quota(p_user_id, p_ip_hash)`, restrita ao `service_role`. Buckets: usuário 5/10 min em janela fixa e 20/dia; hash de IP 10/min e 50/dia; global 100/min. Chamadas bloqueadas por qualquer limite não incrementam nenhum contador; a RPC verifica todas as cotas sob locks na ordem fixa e só incrementa depois que todas passam. A cota global é atômica e para em 100/min.
7. A PR #4 não tem migration própria. Ela depende da etapa 5 e altera somente o fluxo local do navegador.

A migration do cache não cria a tabela-base. Em produção, `public.viva_foods` não existia na auditoria; a etapa 2 precisa ser aplicada e validada antes da etapa 4.

A migration de relatórios é idempotente para o formato criado pela etapa 3. Ela não tenta reconstruir uma tabela com formato incompatível; nesse caso, a implantação deve ser interrompida e revisada.
