# Consolidação final do hardening — Viva

Data: 2026-11-22

## 1. Base e branch

- `main` inicial: `161fc52d3e7cf004a5ba15d074958d4aba874c88` (`fix: restringir escrita do cache de alimentos ao servidor (#1)`).
- Branch de consolidação: `hardening/final-consolidated`, criada diretamente de `origin/main`.
- A branch `review/combined` foi auditada, mas não foi reutilizada: ela partia de uma base anterior à PR #1 e continha commits de teste/documentação duplicados. A consolidação foi refeita a partir da `main` atual.
- Nenhum merge foi feito na `main`, nenhum deploy foi executado e nenhuma migration foi aplicada em produção.

## 2. PRs e histórico incorporado

| Frente | Branch | Head | Situação na consolidação |
|---|---|---|---|
| Cache de alimentos | `hardening/01-food-cache-permissions` | `e547438` | Já integrada na `main` como `161fc52`; não foi duplicada. |
| Relatórios e privacidade | `hardening/02-report-privacy` | `42ea49b` | Integrada com merge commit. |
| Exclusão e retenção | `hardening/04-data-deletion` | `f74bbdc` | Integrada depois da #2, com merge commit. |
| Consentimento de IA | `hardening/03-ai-consent` | `05ebd06` | Integrada por último, com merge commit. |

O histórico de cada frente foi preservado por merge commits; não foi feito squash nem force push.

## 3. Conflitos encontrados e resolução

### 3.1 PR #2 contra a `main` com a PR #1

- `README.md`: a `main` já documentava o cache de alimentos e a PR #2 documentava relatórios/rate limit. A resolução manteve as duas partes, somou a suíte de rate limit e unificou o passo de backend com `viva_foods`, `viva_reports` e `SUPABASE_SERVICE_ROLE_KEY`.
- `package.json`: a resolução manteve o script de teste da PR #2, que inclui `tests/report-rate-limit.test.mjs`, e preservou as demais suítes da `main`.
- `tests/migrations.test.mjs`: a `main` já tinha os testes do cache; a PR #2 trouxe os testes de relatórios. Os dois conjuntos foram mantidos. Na verificação de policies, foi escolhida a expectativa da PR #2 (`0` policies de insert direto para `authenticated`), porque a migration de hardening remove esse caminho e a API grava com `service_role`.
- `tests/rls.test.mjs`: os testes de cache da PR #1 e os testes de relatórios/exclusão/retenção da PR #2 foram combinados. Os testes de relatórios foram renumerados para `18`–`22`, sem remover cobertura.

### 3.2 PR #3 contra a consolidação

- `README.md`: a consolidação já tinha as contagens e a cobertura da #2/#4; a PR #3 trazia a cobertura de consentimento. A resolução manteve a lista consolidada e acrescentou revogação de consentimento e bloqueio de foto sem consentimento. Nenhum teste foi removido.
- `app.js` e `index.html`: o merge automático foi aceito e o build foi refeito com `npm run build` para garantir que o HTML final corresponda ao `app.js`.
- Não houve conflito de código em `api/ai.mjs`, `api/report.mjs`, migrations ou no fluxo de exclusão.

## 4. Auditoria das frentes

### 4.1 Relatórios e privacidade

- O endpoint `/api/report` exige `POST` e JWT; valida o usuário em `/auth/v1/user` e recusa JWT inválido, resposta sem `id` ou usuário inexistente.
- O `user.id` usado na gravação vem do JWT validado, não do corpo.
- A cota é consumida antes de ler o corpo e antes da gravação. A RPC de cota é chamada com `SUPABASE_SERVICE_ROLE_KEY`.
- A tabela `viva_reports` tem RLS forçado; `anon` e `authenticated` não têm acesso direto. A API grava com `service_role`.
- A migration remove a policy de insert direto de `authenticated`, impedindo contornar a cota pelo PostgREST.
- Payload tem limite de 64 KiB, mensagem de 8.000 caracteres, contexto de 24 KiB e profundidade/array limitados. O contexto é reduzido a uma allowlist.
- E-mail, CPF, telefone, JWT, Bearer, chaves e URLs com query/fragmento são sanitizados. O corpo não é registrado no log em caso de falha de gravação.
- A RPC de cota incrementa somente quando a requisição passa por todos os limites; chamadas bloqueadas não consomem cota de usuário, IP ou global.
- O IP só é lido de `x-vercel-forwarded-for`, exige IPv4/IPv6 único e é armazenado apenas como HMAC. Em produção na Vercel, IP ausente/inválido falha fechado.
- O limite durável do relatório é 5/10 min e 20/dia por usuário, 10/min e 50/dia por IP e 100/min global.

### 4.2 Exclusão e retenção

- `viva_delete_my_data()` apaga, na mesma transação, os relatórios e o diário do usuário autenticado. A função é `SECURITY DEFINER`, mas usa `auth.uid()` e é executável apenas por `authenticated`.
- O app só limpa o estado local depois que a RPC responde com sucesso. A limpeza local remove a chave de IA e o backup da conta confirmada; chaves antigas sem dono só são removidas se não houver outra conta com dados locais no navegador.
- A conta de autenticação do Supabase não é removida; isso continua documentado como etapa externa.
- `viva_prune_reports(interval)` remove relatórios com mais de 90 dias por padrão, recusa prazos menores que 1 dia e é executável apenas por `service_role`.
- A retenção não está agendada no repositório. `docs/retention-scheduling.md` descreve a opção `pg_cron` e a validação necessária no Supabase.

### 4.3 Consentimento e IA

- `/api/ai` valida o JWT e o UUID do usuário antes de qualquer leitura de corpo.
- O consentimento é lido de `viva_data.data.profile` com o JWT do usuário e RLS; o corpo da requisição não é prova de consentimento.
- São aceitos apenas `aiEnabled: true` com `aiChoice: "on"`, `"auto"` legado ou ausente. `off`, valor desconhecido/nulo, `aiEnabled` não booleano, perfil ausente/malformado e falha da consulta bloqueiam antes do provedor.
- A checagem acontece antes de ler a pergunta, antes da pesquisa web e antes de chamar o provedor.
- O frontend faz `saveNow()` quando há estado sujo antes de chamar `/api/ai`; o E2E cobre ligar a IA e perguntar imediatamente, com o mock exigindo o perfil já persistido.
- O 403 `ai_consent_required` desliga a IA localmente e salva a revogação.

### 4.4 Integração geral

- A PR #1 já estava na `main`; o cache de alimentos não foi reimplementado nem teve as proteções removidas.
- Existem seis migrations, sem duplicatas. A ordem lexicográfica é coerente com as dependências.
- `index.html` foi gerado novamente a partir de `index.template.html` + `app.js`.
- O contrato de `/api/report`, `/api/ai`, `/api/food`, o frontend e os testes usam os mesmos estados e erros.

## 5. Testes executados

Comando principal:

```bash
npm test
```

Resultado real: **0 falhas**.

| Suíte | Comando | Resultado |
|---|---|---:|
| RLS | `node tests/rls.test.mjs` | 22 verificações |
| Migrations | `node tests/migrations.test.mjs` | 6 migrations |
| Rate limit de relatórios | `node tests/report-rate-limit.test.mjs` | 21 verificações |
| Alimentos | `node tests/foods.test.mjs` | 8 verificações |
| Consentimento/proxy de IA | `node tests/ai-proxy.test.mjs` | 25 verificações |
| Pesquisa | `node tests/research.test.mjs` | 18 verificações |
| Food API | `node tests/food-api.test.mjs` | 16 verificações |
| Relatórios | `node tests/report.test.mjs` | 29 verificações |
| E2E | `node tests/e2e.test.mjs` | 70 verificações |

Todos os comandos individuais acima também foram executados e retornaram exit code `0`.

Build:

```bash
npm run build
```

Resultado: `index.html` reconstruído com 264.558 bytes crus, 66.865 bytes em gzip e 55.679 bytes em Brotli (medição local com Node).

## 6. Migrations necessárias, em ordem

Não aplicadas nesta rodada.

1. `supabase/migrations/20261122090000_init.sql`
2. `supabase/migrations/20261122150000_food_cache.sql`
3. `supabase/migrations/20261122180000_reports.sql`
4. `supabase/migrations/20261122200000_harden_food_cache.sql` — PR #1
5. `supabase/migrations/20261122210000_harden_reports.sql` — PR #2; cria/ajusta relatórios, exclusão e retenção
6. `supabase/migrations/20261122215000_report_rate_limit.sql` — PR #2; cria contadores e RPC de cota

A PR #4 não tem migration própria. A retenção de 90 dias depende da função da etapa 5 e de um agendamento externo ainda não configurado.

## 7. Configurações externas ainda pendentes

- Aplicar as seis migrations em staging e validar a ordem no Supabase real.
- Confirmar `SUPABASE_SERVICE_ROLE_KEY` apenas no servidor/Vercel; sem ela, `/api/report` falha fechado e o cache de alimentos não grava.
- Confirmar `REPORT_IP_HASH_SECRET` (opcional; fallback para a credencial de servidor).
- Confirmar `SUPABASE_URL` e `SUPABASE_ANON_KEY` do mesmo projeto que emitiu o JWT.
- Confirmar `x-vercel-forwarded-for` como IPv4/IPv6 único em produção.
- Confirmar `AI_API_KEY`, provedor, modelo e limites de gasto.
- Confirmar disponibilidade de `pg_cron`/Supabase Cron e criar o job de retenção somente após validação em staging.
- Executar a validação de staging com Supabase/PostgREST/Auth/Vercel reais; o ambiente local usa PGlite e servidor simulado.

## 8. Riscos residuais

1. **Rate limit de IA/Food em memória.** O limite de `/api/report` é durável, mas os limites de IA/Food continuam por instância e sem dimensão por IP/global.
2. **Retenção não agendada.** A função existe, mas nenhum job é criado no repositório; a operação depende de configuração externa.
3. **Cache global `viva_foods`.** Não contém `user_id`, mas consultas raras e `updated_at`/`hits` podem permitir inferência por quem tiver acesso ao banco.
4. **Conta de login.** A exclusão apaga dados, mas não remove o usuário de autenticação do Supabase.
5. **Sessão e BYOK no `localStorage`.** Podem ser lidas por XSS ou acesso ao dispositivo; o CSP usa `'unsafe-inline'` porque o build injeta o app no HTML.
6. **Validação real pendente.** PGlite e o servidor simulado não substituem Supabase/PostgREST/Auth/Vercel reais.
7. **Revisão jurídica/LGPD pendente.** Não há declaração de conformidade legal nesta entrega.

## 9. Conclusão

As três frentes restantes estão integradas na mesma branch, com histórico preservado, conflitos resolvidos e a suíte completa aprovada. A branch está pronta para revisão como PR draft; a liberação para produção continua condicionada às configurações e validações externas acima.

Nenhum merge na `main`, deploy ou migration de produção foi executado.
