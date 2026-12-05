# Viva — relatório final de hardening

Data: 2026-11-22  
Escopo: rodada final de segurança, privacidade e preparação para produção.  
Classificação: **APROVADO COM RESSALVAS** para revisão de merge. Isto **não** é autorização para produção.

## 1. Estado inicial e commits

Estado encontrado no início da rodada:

- Branch de integração: `review/combined`.
- Último commit informado e confirmado: `384348a`.
- PRs abertos: #1, #2, #3 e #4.
- Worktree limpo antes das alterações.
- PR #4 com base em `hardening/02-report-privacy`.
- Ordem planejada: #1 → #2 → #4 → #3.

Heads finais das branches de trabalho:

| Branch | Commit final |
|---|---|
| `hardening/01-food-cache-permissions` | `e547438` |
| `hardening/02-report-privacy` | `42ea49b` |
| `hardening/03-ai-consent` | `05ebd06` |
| `hardening/04-data-deletion` | `f74bbdc` |
| `review/combined` | commit final desta rodada |

Nenhum merge foi feito na `main`, nenhum deploy foi executado e nenhuma migração foi aplicada em produção.

## 2. Problemas encontrados

1. **Consentimento de IA só no cliente.** `/api/ai` validava o JWT, mas não consultava o `aiEnabled` da conta. Uma chamada direta com JWT válido podia chegar ao provedor com a IA desligada na interface.
2. **Fallback para `anon` em `/api/ai` e `/api/food`.** Se a resposta de `/auth/v1/user` não trouxesse `id`, a requisição caía em um bucket compartilhado `anon`, em vez de ser recusada.
3. **Limites de IA/Food sem `Retry-After`.** O 429 não orientava o cliente sobre quando tentar de novo.
4. **Limpeza incompleta do mapa de rate limit de alimentos.** O mapa podia crescer com muitos identificadores de usuário.
5. **Limites de IA/Food em memória por instância.** Continuam sem durabilidade e sem dimensão por IP/global. O risco foi documentado e não foi introduzido novo banco/RPC nesta rodada.
6. **Cobertura insuficiente de IP/HMAC.** Faltavam testes explícitos para IPv4, IPv6, formatos malformados, fallback do segredo, preview e execução fora da Vercel.
7. **Documentação desatualizada.** O README ainda dizia que o servidor não consultava `aiEnabled`; as contagens de testes e o tamanho do build também estavam defasados.
8. **Corrida entre salvar o consentimento e chamar a IA.** Ao ligar a IA e perguntar imediatamente, o `queueSave` podia ainda não ter persistido o perfil; o servidor poderia negar uma chamada legítima.
9. **Estado de consentimento permissivo demais.** A condição `aiEnabled === true && aiChoice !== "off"` aceitava `aiChoice` desconhecido ou nulo quando `aiEnabled` era `true`. Um perfil malformado podia ser tratado como autorização. Corrigido na revisão final.

O cache global `viva_foods` foi auditado e **não** foi alterado. Ele guarda apenas nome normalizado e dados nutricionais públicos, sem `user_id`, diário ou horário de consumo. A justificativa está no README.

## 3. Correções realizadas

### 3.1 Consentimento de IA no servidor

Em `api/ai.mjs`:

- O usuário é validado pelo JWT em `/auth/v1/user`.
- O `id` precisa ser um UUID; resposta sem id retorna 401.
- O servidor consulta `viva_data?select=data&user_id=eq.<id>` com o **JWT do usuário** e a chave anon, preservando a RLS.
- O corpo da requisição não é usado como prova de consentimento.
- A chamada é bloqueada com 403 `ai_consent_required` quando:
  - não existe linha;
  - `profile.aiEnabled` não é `true`;
  - `profile.aiChoice` é `"off"` ou um valor desconhecido/nulo;
  - o perfil está ausente ou malformado.
- São aceitos apenas `aiEnabled: true` com `aiChoice` `"on"`, `"auto"` legado ou ausente (perfil legado migrado). O corpo não altera esse resultado.
- Falha na consulta de consentimento retorna 503 `consent_unavailable`, sem chamar o provedor.
- A consulta acontece antes de ler o corpo, antes da pesquisa web e antes de qualquer chamada ao provedor.
- O 429 agora inclui `Retry-After: 60`.
- Nenhum conteúdo de pergunta, imagem ou contexto é logado.

Em `app.js`:

- Se houver estado sujo, o app faz `saveNow()` antes da chamada de IA, garantindo que o consentimento recém-alterado esteja persistido.
- Se o servidor responder 403 `ai_consent_required`, o app desliga a IA localmente, salva a revogação e mostra uma mensagem clara.

### 3.2 Food API

Em `api/food.mjs`:

- Resposta sem `id` válido retorna 401; não usa mais `anon`.
- O mapa de rate limit é limpo quando passa de 500 entradas.
- O 429 inclui `Retry-After: 60`.
- A escrita do cache continua exclusivamente via `service_role`.

### 3.3 IP e HMAC

O código de `api/report.mjs` já aceitava apenas `x-vercel-forwarded-for`, um único IPv4/IPv6, e falhava fechado em produção sem IP. Foram adicionados testes para:

- IPv4;
- IPv6;
- espaços ao redor do valor;
- porta, IPv4 inválido, IPv6 inválido e CIDR;
- fallback de HMAC para `SUPABASE_SERVICE_ROLE_KEY`;
- preview sem IP;
- execução fora da Vercel;
- ausência de IP puro no corpo da RPC.

## 4. Arquivos alterados

- `api/ai.mjs`
- `api/food.mjs`
- `app.js`
- `tests/ai-proxy.test.mjs`
- `tests/food-api.test.mjs`
- `tests/report.test.mjs`
- `index.html` (rebuild)
- `README.md`
- `FINAL_HARDENING_REPORT.md`

Nenhuma migration nova foi criada. Nenhuma função de relatórios, exclusão, retenção ou cache foi reescrita.

## 5. Justificativa técnica

### Fonte única de consentimento

O estado já existia em `viva_data.data.profile.aiEnabled`. Criar outra tabela criaria uma segunda fonte de verdade e risco de divergência. A consulta usa o JWT do usuário e a RLS existente, sem service role e sem aceitar `aiEnabled` do navegador.

### Falha fechada

Consentimento ausente, malformado ou indisponível bloqueia a chamada. É preferível negar temporariamente a IA a enviar dado de saúde ao provedor sem autorização demonstrável.

### Rate limit de IA/Food

Não foi reutilizada a RPC de relatórios: as cotas, janelas e a semântica all-or-nothing são específicas de `/api/report`. Uma cota durável para IA/Food exigiria tabela/RPC próprias e escrita no Postgres por chamada, com custo e latência adicionais. Para o estágio atual, foram mantidos limites conservadores (30/min por usuário na IA e 20/min por usuário no Food), validação de usuário e `Retry-After`, com o risco documentado e recomendação futura.

### Cache global

O cache não contém conta, diário ou horário de consumo. Individualizá-lo reduziria o reaproveitamento sem proteger um dado pessoal que a tabela não armazena. O risco residual de inferência por consulta rara está documentado; não foi introduzida mudança de arquitetura sem necessidade demonstrada.

## 6. Testes adicionados

### `/api/ai` — 25 verificações

- JWT inválido não consulta consentimento.
- Resposta de usuário sem id é recusada.
- Consentimento ativo é lido do perfil do usuário do JWT.
- `user_id` do corpo não é aceito.
- Consentimento desativado bloqueia chamada direta, mesmo com `aiEnabled: true` no corpo.
- Consentimento ausente bloqueia.
- Estados permitidos: `true/on`, `true/auto` legado e `true` sem `aiChoice`.
- Estados negados: `false/off`, `false/auto`, `true/off`, `false/on`, `aiEnabled` não booleano, `aiChoice` desconhecido/nulo, perfil ausente, perfil em array, `data` nulo e linha ausente.
- Falha da consulta de consentimento retorna 503.
- Revogação bloqueia chamadas seguintes.
- Foto e tarefa de refeição também exigem consentimento.
- Limite por usuário retorna 429 com `Retry-After`.

### `/api/food` — 16 verificações

- JWT inválido.
- Resposta sem id.
- Limite por usuário com 429 e `Retry-After`.
- Testes existentes de cache, normalização, busca e service role preservados.

### `/api/report` — 29 verificações

- IPv4, IPv6 e normalização de espaços.
- Formatos malformados.
- Fallback de HMAC.
- Preview sem IP.
- Fora da Vercel.
- Testes existentes de cota, sanitização, logs e falha fechada preservados.

### E2E

Os 70 cenários passam, incluindo revogação, bloqueio de foto sem consentimento e um novo cenário de persistência imediata: ligar a IA e enviar a pergunta sem esperar o `queueSave`, com o mock exigindo o perfil já salvo.

## 7. Testes executados e resultados

`npm test` no `review/combined`, após as alterações:

| Suíte | Resultado |
|---|---:|
| RLS | 22 verificações |
| Migrations | 6 migrations |
| Rate limit de relatórios | 21 verificações |
| Alimentos | 8 verificações |
| IA | 25 verificações |
| Pesquisa | 18 verificações |
| Food API | 16 verificações |
| Relatórios | 29 verificações |
| E2E | 70 cenários |

Todas as suítes terminaram com **0 falhas**.

Distinção de ambientes:

- **PGlite/WASM:** usado nas suítes de RLS, migrations e rate limit.
- **PostgreSQL real local:** a rodada anterior usou PostgreSQL 16.16; não houve alteração de schema nesta rodada, então não foi necessário reaplicar migrations.
- **Supabase gerenciado:** não executado nesta rodada.
- **Vercel real:** não executado nesta rodada.
- **Chromium/Puppeteer:** E2E com Supabase simulado.

## 8. Build

- `npm run build`: exit 0.
- `index.html`: 264.558 bytes.
- gzip local: 67.031 bytes.
- Brotli: não medido neste ambiente.
- O build inclui o tratamento de 403 e o flush de consentimento no cliente.

## 9. Estado das quatro PRs

| PR | Head | Base | Estado esperado |
|---|---|---|---|
| #1 | `e547438` | `main` | aberto, sem conflitos |
| #2 | `42ea49b` | `main` | aberto, sem conflitos |
| #3 | `05ebd06` | `main` | aberto, sem conflitos |
| #4 | `f74bbdc` | `hardening/02-report-privacy` | aberto, base atualizada |

A PR #4 deve ser integrada depois da #2. O merge final continua sendo uma ação humana; nenhum merge foi feito nesta rodada.

## 10. Riscos residuais

1. **Rate limit de IA/Food em memória.** Não é durável, zera no cold start, não é compartilhado entre instâncias e não tem dimensão de IP/global. Abuso distribuído pode multiplicar chamadas. A chave do servidor tem custo; monitore o provedor.
2. **Cache global `viva_foods`.** Não contém `user_id`, mas consultas raras e `updated_at`/`hits` podem permitir inferência por quem tiver acesso ao banco. A leitura é autenticada e a escrita é service-only.
3. **Consentimento é consultado por requisição.** Se `viva_data` estiver indisponível, a IA falha fechada (503). Isso é intencional, mas aumenta o acoplamento entre IA e PostgREST.
4. **Sessão e BYOK no `localStorage`.** Podem ser lidas por XSS ou acesso ao dispositivo. O CSP usa `'unsafe-inline'` porque o build injeta o app no HTML. Migrar para cookies `HttpOnly`/nonce é decisão arquitetural futura.
5. **Sem WAF/Bot Management.** O limite global de relatórios e os limites de IA/Food não são proteção completa contra abuso distribuído.
6. **Validação real de Vercel/Supabase pendente.** O header `x-vercel-forwarded-for`, a configuração de secrets, o PostgREST/Auth reais e o comportamento de múltiplas instâncias não foram exercitados.
7. **Revisão jurídica/LGPD pendente.** Não há declaração de conformidade legal; apenas controles técnicos.
8. **Exclusão da conta de login.** O app apaga dados, mas o usuário de autenticação continua no Supabase.

## 11. Itens que exigem Vercel ou Supabase reais

- Confirmar `SUPABASE_SERVICE_ROLE_KEY` em Production e ausência em variáveis públicas.
- Confirmar `REPORT_IP_HASH_SECRET` forte e exclusivo.
- Confirmar `SUPABASE_URL`/`SUPABASE_ANON_KEY` do mesmo projeto que emitiu o JWT.
- Confirmar que `x-vercel-forwarded-for` chega como um único IPv4/IPv6 em produção.
- Confirmar respostas 401/403/429/503 e `Retry-After` em requisições reais.
- Confirmar que `/api/ai` consulta `viva_data` via PostgREST/RLS com o JWT do usuário.
- Confirmar que `/api/food` lê o cache autenticado e grava apenas com service role.
- Confirmar que `viva_foods` existe antes de aplicar o hardening do cache.
- Medir gzip/Brotli e latência no ambiente real.

## 12. Configurações que precisam ser conferidas manualmente

| Item | Ação |
|---|---|
| `SUPABASE_SERVICE_ROLE_KEY` | Conferir em Vercel Production; nunca no cliente |
| `REPORT_IP_HASH_SECRET` | Conferir valor e rotação |
| `AI_API_KEY` | Conferir provedor, limite de gasto e alertas |
| `SUPABASE_URL` / `SUPABASE_ANON_KEY` | Conferir projeto e ambiente |
| `VERCEL` / `VERCEL_ENV` | Conferir ambiente real do deploy |
| `x-vercel-forwarded-for` | Validar em produção |
| Migrations | Conferir ordem e aplicação no Supabase |
| PR #4 | Integrar somente depois da PR #2 |

## 13. Ordem final de merge

1. PR #1 — cache de alimentos.
2. PR #2 — relatórios/privacidade/rate limit.
3. PR #4 — exclusão/retenção (base na PR #2).
4. PR #3 — consentimento de IA.

A branch `review/combined` contém a integração testada. O merge na `main` não foi executado.

## 14. Revisão final pré-merge

Revisão pontual da condição de autorização em `api/ai.mjs`:

- `aiEnabled: true` + `aiChoice: "on"`: autorizado.
- `aiEnabled: true` + `aiChoice: "auto"`: autorizado como perfil legado; `aiEnabled` é a manifestação explícita preservada.
- `aiEnabled: true` sem `aiChoice`: autorizado como perfil legado migrado.
- `aiEnabled: false` + `aiChoice: "off"`: negado.
- `aiEnabled: false` + `aiChoice: "auto"`: negado.
- `aiEnabled: false` + `aiChoice: "on"`: negado (estado inconsistente).
- `aiEnabled: true` + `aiChoice: "off"`: negado (estado inconsistente).
- `aiChoice` desconhecido, nulo, perfil ausente/malformado ou `data` nulo: negado.
- Consentimento ausente e falha de consulta: negados, sem chamada ao provedor.

O frontend faz `saveNow()` quando há estado sujo antes de chamar `/api/ai`; o novo cenário E2E liga a IA e envia a pergunta imediatamente, com o mock recusando a chamada se o perfil ainda estiver desligado. A integração das PRs #1, #2, #4 e #3 foi refeita em `review/combined` e a regressão completa passou.

Nenhuma migration foi alterada, nenhuma segunda fonte de consentimento foi criada e nenhuma operação de produção foi executada.

## 15. Recomendação objetiva

**APROVADO COM RESSALVAS** para revisão de merge.

O consentimento de IA é respeitado no servidor, estados inválidos são negados sem chamar o provedor, o IP/HMAC tem cobertura unitária e a regressão local passou. A liberação para produção continua condicionada a:

- validação em staging com Supabase/PostgREST/Auth/Vercel reais;
- conferência manual dos secrets e do header de IP;
- decisão sobre rate limit durável de IA/Food;
- revisão jurídica/LGPD;
- merge e aprovação humanos.

Nenhuma migração foi aplicada em produção, nenhum dado de usuário foi alterado e nenhum segredo foi solicitado, impresso ou exposto.
