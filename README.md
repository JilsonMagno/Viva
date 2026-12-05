# Viva: assistente pessoal de saúde (Fase 2)

Versão com entrada por visitante ou Google, dados privados por conta, IA incluída no app e opção de o usuário usar a própria chave.
Front-end estático (uma página, sem bundler; `build.cjs` injeta `app.js` no `index.template.html`) + Supabase (visitante e Google opcional, Postgres com RLS) + Vercel (hosting e proxy `/api/ai`).

## O que já está pronto e testado

- **Entrada sem email:** o botão **Entrar como visitante** cria uma sessão anônima no Supabase e abre o app direto. Não há cadastro, senha, confirmação de email nem recuperação de senha.
- Login com Google pelo Supabase (PKCE), opcional e desligado por padrão, para quem quiser uma conta identificável. A sessão é renovada automaticamente.
- O modo visitante depende de **Anonymous sign-ins** ligado no painel do Supabase. Os dados ficam vinculados àquela sessão anônima; exportar ou apagar tudo continua disponível em Perfil.
- Primeiro acesso sem dados de exemplo: você informa idade, altura, peso e objetivo, e a Viva calcula as metas iniciais.
- Cada conta lê e grava só a própria linha no banco (RLS).
- Registros pelo assistente (refeições, água, atividade e peso) são salvos na conta.
- **Edição de dias passados:** na aba Alimentação, a data pode ser trocada pelo seletor, pelas setas ou pelo botão **Hoje**. Ao abrir um dia anterior, dá para editar as gramas, trocar o tipo de refeição (café, almoço, lanche ou jantar), excluir um alimento ou adicionar outro pelo nome. Na Evolução, cada dia do histórico abre direto esse editor.
- **Refeição com IA primeiro:** quando a IA está ligada, o texto do usuário é interpretado pela IA antes de qualquer busca. Ela separa alimentos, quantidades, unidades e o horário da refeição, usando o histórico do chat para entender continuações e correções. Depois o app confere cada item na tabela local; o que não estiver lá vai para o Open Food Facts. Se a IA falhar, o parser local continua funcionando como reserva.
- Chat livre com IA: perguntas abertas, texto sem formato de comando e pedidos de pesquisa vão para a IA, não só para respostas programadas. Cada resposta tem o botão **Reportar**, que envia a pergunta, a resposta, o perfil sem nome/e-mail, as refeições do dia e a versão do app. A IA recebe o perfil, as metas, o dia atual, os últimos dias detalhados, o resumo de todo o histórico, o peso e as últimas mensagens. Com a pesquisa ligada, consulta Wikipedia e PubMed (ou Tavily, se configurado) e mostra as fontes. O usuário pode, opcionalmente, salvar a própria chave (OpenAI, Gemini, Groq ou OpenRouter) em Perfil; ela fica só no navegador e tem prioridade. Sem nenhuma chave, o assistente local responde sobre proteína, calorias, água, resumo e sugestão de jantar.
- Foto do prato: a IA com visão estima alimentos, porções e kcal; o usuário confere e adiciona ao diário. O modelo de visão tem um modelo de reserva quando o primeiro volta vazio.
- Dashboard completo em Evolução: perfil, metas, hoje, médias de 7 e 14 dias, peso, alimentos mais registrados e histórico recente, com impressão/PDF.
- Exportar os dados em JSON, importar um backup antigo e apagar tudo, com confirmação em dois toques.
- Instalável no celular (tela inicial), com casca em cache.
- Base de 83 alimentos com valores por 100 g, fonte e referência por item (TACO 4ª ed. e USDA FoodData Central), mais 3 preparações compostas estimadas.
- Quantidades por texto: colheres de sopa/chá, colheres comuns, copos, xícaras, fatias, gramas, ml, unidades e porções. `4 colheres de aveia` e `1 colher de aveia` geram porções e calorias diferentes.
- Nomes fora da tabela: o app consulta o Open Food Facts, usa os valores por 100 g e mostra a fonte. Se não houver dados completos, não anota e não inventa valores.

## Layout

Seis abas, iguais às do app original e do protótipo:

- **Início**: resumo de kcal e macros, atalhos, água, peso e hábitos da semana.
- **Assistente**: conversa livre com IA, pesquisa na web, fontes citadas e registro por texto.
- **Alimentação** (rótulo curto **Refeições** no celular): refeições agrupadas por café da manhã, almoço, lanche e jantar, com resumo do dia, sugestão e edição de quantidade, tipo, adição ou exclusão de cada alimento. O seletor de data permite editar dias passados.
- **Atividades**: minutos dos últimos 7 dias, atividades de hoje, registro de treino por músculos/intensidade/duração, simulador de gasto, sugestão de compras por orçamento e registro pelo assistente.
- **Evolução**: dashboard completo, últimos 14 dias, médias e histórico de peso. O dashboard pode ser impresso ou salvo em PDF.
- **Perfil**: metas, IA incluída, campo opcional de chave própria, exportação e exclusão.

Os IDs internos antigos (`hoje`, `viva`, `diario`) foram mantidos para não quebrar links diretos; os rótulos visíveis são os seis acima.

Testes:
- `node tests/rls.test.mjs`: 22 verificações da migração e das regras de acesso, em PostgreSQL via PGlite (WASM, uma conexão), incluindo usuário anônimo, cache global com escrita somente por RPC de servidor, isolamento de relatórios, exclusão atômica e retenção.
- `node tests/migrations.test.mjs`: verifica banco vazio, ordem, idempotência, dependências e tabela de relatórios preexistente em PGlite.
- `node tests/report-rate-limit.test.mjs`: 21 verificações da tabela e da RPC de cota em PostgreSQL via PGlite (WASM, concorrência serializada): isolamento da tabela, negação para anon/authenticated, 5/10 min e 20/dia por usuário, 10/min e 50/dia por IP, cota global atômica, virada das janelas de 10 min, minuto e dia, hash inválido, limpeza de linhas antigas, 1.000 chamadas bloqueadas por IP sem consumir a cota global, bloqueios que não incrementam nenhum contador, Retry-After por janela e concorrência serializada pelo PGlite.
- `node tests/foods.test.mjs`: 8 verificações da base de alimentos (83 itens, fonte/referência, plausibilidade, consistência com a referência oficial e aliases sem colisão).
- `node tests/ai-proxy.test.mjs`: 25 verificações do proxy `/api/ai`, incluindo consentimento lido do perfil no servidor, bloqueio de chamadas diretas com IA desligada, ausência de consentimento, consentimento malformado/revogado, falha fechada da consulta, JWT inválido, foto/refeição, limite 429 com `Retry-After`, chave do servidor, chave do usuário, visão OpenAI, Gemini nativo, modelos gratuitos de Groq/OpenRouter, contexto do usuário, pesquisa web e fallback de visão.
- `node tests/research.test.mjs`: 18 verificações da limpeza da consulta, do filtro de pesquisa e da relevância das fontes.
- `node tests/report.test.mjs`: 29 verificações do endpoint de relatórios, incluindo JWT, cota antes da gravação, 429 com `Retry-After`, falha fechada da cota, IPv4/IPv6 válidos, formatos malformados, comportamento em preview/fora da Vercel, limites de corpo/mensagem, validação de tipos, sanitização recursiva de objetos e arrays, remoção de e-mail/CPF/telefone/tokens/chaves, URL sem query e fallback sem registrar o corpo no log.
- `node tests/food-api.test.mjs`: 16 verificações da busca de alimentos fora da tabela no Open Food Facts, incluindo JWT inválido/sem id, limite 429 com `Retry-After`, padronização, plural, cache persistente com credencial de servidor, valores por 100 g, ausência de dados e recusa de produtos preparados que não correspondem ao alimento pedido.
- `tests/fixtures/meal-cases.json`: casos de regressão de refeições. Cada caso fixa a mensagem, os itens esperados, as gramas e as kcal totais; a suíte falha se qualquer um mudar.
- `node tests/e2e.test.mjs`: 70 cenários no Chromium, com o Supabase simulado. Cobrem login PKCE, tela de entrada sem formulário de email, login visitante, refresh, onboarding, persistência, IA ligada/desligada, falha da IA, IA do servidor sem chave do usuário, chave própria (BYOK), foto do prato, quantidades, edição de quantidade e exclusão de alimento, edição de refeição de dia passado com troca de tipo e adição de alimento, padronização dos nomes, nomes fora da tabela, nome de alimento sozinho, regressão de refeições compostas, preparação que não vira alimento simples, pergunta que não vira refeição, IA interpretando quantidade antes da tabela, correção de refeição pelo histórico, correção com texto solto da IA que usa o parser local, correção sem alimento reconhecível que pede para repetir, resposta vazia da IA que cai no parser local, botão Reportar, fatias de queijo, peso da porção, treino com músculos/intensidade na tela principal, compras com orçamento, texto livre e pesquisa na web, dashboard/impressão, respostas locais, exportação, exclusão, exclusão de A preservando dados locais de B, falha de rede na exclusão, logout, logout de A preservando dados locais de B, revogação do consentimento de IA, bloqueio da foto sem consentimento, isolamento entre contas, links diretos, as 6 abas, PWA, acessibilidade, falha de rede e layout em 390 px em todas as abas.
- `npm test`: roda as nove suítes, incluindo migrations, rate limit, RLS, APIs e E2E.

## Desempenho medido (build local, 2026-11-22)

- `index.html`: 264.558 bytes crus no build local após a rodada final; o gzip local é 67.031 bytes. Brotli não foi medido neste ambiente. É uma única requisição de HTML; não há CSS ou JavaScript externo, imagens de layout ou fontes web.
- O app carrega a configuração pública, a sessão do Supabase e, se houver, a configuração da IA. O dashboard renderiza no máximo 30 dias por vez.
- A foto do prato usa um modelo gratuito com visão e um modelo de reserva; é reduzida no navegador para no máximo 1280 px e JPEG com qualidade ~0,82 antes de sair do dispositivo.
- A interpretação de refeição usa um modelo gratuito de texto/visão (`google/gemma-4-31b-it:free` no OpenRouter) e cai para `google/gemma-4-26b-a4b-it:free` se o primeiro não devolver JSON válido. O parser local só entra quando a IA está desligada ou falha.
- O service worker guarda a casca do app; a versão atual é `viva-v2.24.3`.

## O que depende da sua conta (não consigo criar por você)

Criar contas e aceitar cobranças exige o seu login. Estes são os passos mínimos:

1. **Supabase**: crie um projeto (plano gratuito). Em *Project Settings > API*, copie a **URL** e a chave **publishable/anon**.
2. **Supabase, visitante**: em *Authentication > Providers > Anonymous*, ligue **Anonymous sign-ins**. É isso que permite o botão **Entrar como visitante** funcionar sem email e sem senha. O app não usa cadastro por email.
3. **Google (opcional)**: no Google Cloud, crie um *OAuth client* do tipo *Web application*. Em *Authorized redirect URIs*, use `https://SEU-PROJETO.supabase.co/auth/v1/callback`. Depois, em Supabase *Authentication > Providers > Google*, cole o Client ID e o Client Secret. Para exibir o botão, use `AUTH_GOOGLE: true` em `config.js`.
4. **Supabase, URLs de retorno**: em *Authentication > URL Configuration*, defina a URL de produção como *Site URL* e adicione a mesma URL e a URL local em *Redirect URLs*. Isso vale para o retorno do login Google.
5. **Backend**: aplique as migrações de `supabase/migrations/` no SQL Editor ou pela Supabase CLI para criar `viva_data`, `viva_foods`, `viva_reports` e o rate limit de relatórios com RLS. A Edge Function `assistente` é legada; a IA de produção usa `/api/ai` no Vercel. O proxy consulta o consentimento em `viva_data` com o JWT do usuário e a chave anon, sem usar a service role para isso. Defina `SUPABASE_SERVICE_ROLE_KEY` somente nas variáveis do servidor/Vercel; sem ela, `/api/report` responde 503 e não grava o relatório. Opcionalmente defina `REPORT_IP_HASH_SECRET` para separar o segredo do hash de IP; sem ela, o hash usa a credencial de servidor.
6. **Site**: preencha `config.js` com a URL e a chave do passo 1. O projeto Vercel já está conectado ao repositório; `npx vercel --prod` publica a pasta `public`. Se trocar de projeto Supabase, defina também `SUPABASE_URL` e `SUPABASE_ANON_KEY` nas variáveis do Vercel; `api/ai.mjs` valida o JWT com elas. Para gravar o cache global de alimentos, defina `SUPABASE_SERVICE_ROLE_KEY` **somente** nas variáveis do servidor/Vercel; nunca em `config.js`. Sem essa variável, a busca continua funcionando, mas o cache não é gravado.
7. **IA (opcional, uma vez, pelo dono)**: em *Vercel > Project > Settings > Environment Variables*, crie `AI_API_KEY` com uma chave de OpenAI, Groq, Gemini ou OpenRouter. Para começar sem custo, use uma chave gratuita de OpenRouter, Gemini ou Groq (veja a seção **IA gratuita**). Opcionalmente defina `AI_PROVIDER`, `AI_MODEL`, `AI_VISION_MODEL` e `AI_MEAL_MODEL`. Depois faça um novo deploy. O usuário pode usar essa IA só com login ou salvar a própria chave em Perfil. Sem `AI_API_KEY`, o cartão continua disponível para quem quiser usar a própria chave; sem nenhuma chave, o assistente local responde.

### Variáveis e configuração da Vercel

| Variável | Onde é usada | O que foi verificado no código | O que depende do ambiente |
|---|---|---|---|
| `SUPABASE_URL` | Servidor e cliente | `api/*.mjs` usam a URL para Auth/PostgREST; o padrão é o projeto de produção | Precisa bater com o projeto que emitiu o JWT |
| `SUPABASE_ANON_KEY` | Servidor e cliente | Usada para validar o JWT e ler `viva_data`/`viva_foods` com RLS | Precisa ser a chave pública do mesmo projeto |
| `SUPABASE_SERVICE_ROLE_KEY` | **Somente servidor** | `/api/report` falha 503 sem ela; `/api/food` deixa de gravar/contar cache sem ela; nunca aparece em `app.js`, `config.js`, `index.html` ou `sw.js` | Confirmar que está em Production e não em variáveis públicas |
| `REPORT_IP_HASH_SECRET` | Somente servidor | HMAC-SHA256 do IP; fallback para a service role | Confirmar valor forte e exclusivo; rotação reinicia buckets de IP |
| `AI_API_KEY` | Somente servidor | Chave padrão do proxy; nunca é devolvida ao navegador | Confirmar no provedor e acompanhar custo |
| `VERCEL` / `VERCEL_ENV` | Servidor | `VERCEL=1` liga a leitura de IP; `VERCEL_ENV=preview`/`development` dispensa IP | Confirmar o ambiente real do deploy |
| `x-vercel-forwarded-for` | Plataforma | Único header aceito; IPv4/IPv6, sem lista; hash HMAC | Não é verificável sem uma requisição real na Vercel |

Respostas esperadas: `/api/ai` sem JWT ou com consentimento desligado retorna **401/403** e não chama o provedor; `/api/report` sem service role ou sem IP válido em produção retorna **503**; cotas excedidas retornam **429** com `Retry-After`. O código não presume que as variáveis estão configuradas; a configuração real da Vercel/Supabase precisa ser conferida manualmente.

Depois disso, abra o link no celular e toque em *Adicionar à tela inicial*.

## Entrar sem email

A tela de entrada tem dois caminhos:

- **Entrar como visitante**: cria uma sessão anônima no Supabase e abre o app. Não pede email, senha nem confirmação. Os dados ficam ligados a essa sessão anônima no navegador; use **Exportar** ou **Apagar tudo** em Perfil quando quiser.
- **Entrar com Google**: opcional, para quem prefere uma conta identificável. Usa PKCE e renova a sessão automaticamente.

Não há formulário de email, cadastro por senha, recuperação de senha nem alteração de senha nesta versão. O modo visitante precisa de **Anonymous sign-ins** ligado no Supabase; se estiver desligado, o app mostra uma mensagem pedindo para ativar no painel.

Em `config.js`:

```js
AUTH_GOOGLE: false
```

## Importar dados antigos

A opção **Importar dados antigos** aparece na tela de entrada, no primeiro acesso e em **Perfil → Seus dados**. Ela recupera um diário de outra conta ou de um visitante anterior. A janela aceita JSON, o resultado em CSV/JSON do Supabase e várias linhas (usa a mais recente). Ela aceita:

- um arquivo JSON exportado pela Viva;
- o JSON do campo `data` de uma linha do Supabase;
- o resultado de uma consulta SQL, quando ela devolve uma única linha.

Para achar uma conta antiga pelo nome do perfil, rode no **SQL Editor** do Supabase:

```sql
select data
from public.viva_data
where data -> 'profile' ->> 'name' ilike '%Edson Santos%';
```

Copie o JSON retornado e cole na janela de importação. O app mostra um resumo (nome, dias, refeições e pesagens) antes de confirmar. Ao importar, ele baixa automaticamente um backup dos dados atuais, substitui o diário e salva no Supabase. Se a consulta devolver mais de uma linha, importe uma por vez.

## Quantidades e nomes fora da tabela

Com a IA ligada, a IA interpreta a frase primeiro e devolve os alimentos, as quantidades e as unidades; o app só então consulta a tabela. Exemplo: “2 fatias de queijo” vira `queijo` + `2` + `fatia`, e o app aplica 30 g por fatia. O parser local, usado quando a IA está desligada ou falha, entende a quantidade antes do alimento: `4 colheres de aveia` usa 60 g (4 × 15 g), enquanto `1 colher de aveia` usa 15 g. Também aceita colher de sopa (15 g), colher de chá (5 g), copo (250 g), xícara (200 g), fatia (30 g), gramas, ml, litros, unidades, porções, prato, concha, scoop, barra, lata, pacote e pote.

Quando o nome não está nos 83 alimentos da tabela nem nas 3 preparações, o app consulta o **Open Food Facts** pelo endpoint `/api/food`, valida o JWT do Supabase e usa os valores por 100 g do produto encontrado. A IA não inventa valores nutricionais: ela só identifica o alimento e a quantidade. Se o usuário informar uma unidade (ex.: `1 Big Mac`), o app usa o peso da porção cadastrada no produto (ex.: 219 g) em vez de assumir 100 g. O Big Mac, por exemplo, fica com 219 g e cerca de 563 kcal. A resposta mostra `Fonte: Open Food Facts`. Se a base não tiver kcal, proteína, carboidratos e gordura completos, o app **não anota e não inventa**: pede a porção e as kcal ou o uso de um alimento da tabela. A IA não é usada para estimar valores nutricionais de nomes desconhecidos.

## Padronização antes da busca

Antes de consultar qualquer base, o texto passa por `canonicalFoodName` no navegador e por `canonicalFoodQuery` no servidor. O método é o mesmo nos dois lados:

1. deixa tudo em minúsculas, sem acentos e sem pontuação;
2. remove verbos e contexto (`comi`, `quero`, `hoje`, `no almoço`) e cortesias (`por favor`);
3. separa a quantidade da unidade;
4. tira quantidade e unidade do nome do alimento;
5. remove preposições nas pontas (`de`, `do`, `da`);
6. singulariza plurais regulares e irregulares (`esfihas` → `esfiha`, `ovos` → `ovo`, `pães` → `pão`);
7. aplica aliases conhecidos (`bigmac` → `big mac`, `mc donalds` → `mcdonalds`);
8. codifica o espaço como `%20` na URL do Open Food Facts.

A tabela local só reconhece o **nome completo** do alimento. Por isso `esfiha de carne` não é confundida com `carne`, e `pizza de calabresa` não é confundida com `pizza`. Quando o nome completo não está na tabela, ele vai para a busca externa.

Exemplos:

- `1 BIG-MAC, por favor` → busca `big mac`
- `2 esfihas de carne` → busca `esfiha de carne`
- `1 colher de sopa de chia` → busca `chia`
- `1 Big Mac 219g` → busca `big mac`, com 219 g explícitos

## Cache persistente de alimentos

Todo resultado encontrado é gravado na tabela `public.viva_foods`, para que o mesmo alimento não seja pesquisado de novo:

- resultado encontrado: reaproveitado por **180 dias**;
- resultado não encontrado **não** é gravado, para não bloquear um alimento após uma falha passageira do Open Food Facts;
- cada leitura incrementa `hits` e atualiza `last_used_at`;
- se o cache estiver vencido e o Open Food Facts falhar, o app devolve o último valor válido em vez de perder o alimento.

A tabela guarda apenas nome, macros, porção, fonte e URL pública. Não guarda dados de saúde, conta ou diário. Usuários autenticados só podem **ler**; a gravação passa pela função `viva_save_food`, executada apenas com a credencial de servidor, que valida o formato e os valores. As funções usam `SECURITY INVOKER`, então a escrita depende dos privilégios do `service_role`, não de um owner poderoso. A função `viva_touch_food` conta o uso e também exige a credencial de servidor. Sem `SUPABASE_SERVICE_ROLE_KEY`, a API não grava nem conta o cache, mas continua buscando no Open Food Facts.

**Por que o cache é global:** a chave é o nome normalizado do alimento, não a conta. O conteúdo é dado nutricional público do Open Food Facts, sem `user_id`, sem diário e sem horário de consumo. Individualizar o cache por usuário reduziria o reaproveitamento e aumentaria o custo sem proteger um dado pessoal que a tabela não contém. O risco residual é inferência por consulta rara: alguém que consiga ler a tabela e correlacionar horários de `updated_at`/`hits` pode levantar hipóteses sobre hábitos. Como o cache não registra quem consultou, a inferência exige acesso ao banco ou combinação com outra fonte; por isso a decisão é mantê-lo global nesta fase e revisar se o produto passar a guardar termos personalizados.

### Dependência de implantação do cache

A PR #1 **não cria** `public.viva_foods`. A migration-base é `supabase/migrations/20261122150000_food_cache.sql`, que já está na `main`. A ordem obrigatória é:

1. `20261122090000_init.sql`;
2. `20261122150000_food_cache.sql`;
3. `20261122200000_harden_food_cache.sql`.

A auditoria constatou que `public.viva_foods` **não existe no banco de produção**. Portanto, não aplique apenas a migration de hardening: ela falha com mensagem explícita se a tabela não existir. Aplique a base primeiro e valide a existência da tabela antes do hardening. Sem a tabela, a API continua funcionando, mas ignora o cache.

## Treinos

Na aba **Atividades**, o cartão **Registrar treino** grava o grupo muscular, a intensidade e a duração. Exemplo: “Peito e tríceps” com intensidade “Médio” e 45 minutos.

O treino também pode ser anotado pelo assistente:

- `treinei peito e tríceps médio`
- `costa e bíceps intenso 50 min`
- `fiz perna e glúteo leve por 40 min`

Cada treino é salvo como uma atividade de musculação, com MET 3,5 (leve), 6 (médio) ou 7,5 (intenso). O cartão **Treino de hoje** na tela principal mostra o nome do treino e a intensidade. Os campos ficam no mesmo JSON do diário; não é necessária uma migração nova.

O Google não oferece uma API pública gratuita de nutrição estruturada; por isso a busca externa usa o Open Food Facts. A IA interpreta o texto, mas não é fonte de valores nutricionais. Se você tiver uma API de busca própria, ela pode ser adicionada em `api/food.mjs`.

## Contexto da IA

Com a IA ligada, cada pergunta envia ao provedor:

- perfil: nome, idade, altura, peso, objetivo e IMC;
- metas de calorias, proteína, carboidratos, gordura e água;
- dia atual completo: refeições, itens, quantidades, água, atividades, treino e peso do dia;
- últimos 7 dias detalhados;
- resumo de todos os dias com dados: kcal, macros, água, minutos de atividade, gasto e peso;
- histórico de peso;
- últimas 12 mensagens da conversa.

O contexto não inclui token de sessão, chave de IA, senha ou e-mail. O limite é de 20.000 caracteres; se o histórico for maior, os itens mais antigos são cortados e o contexto é marcado com `meta.truncated`. Com a IA desligada, nenhum dado do app é enviado.

## Chat com pesquisa

O campo do assistente aceita texto livre. Com a IA ligada, **qualquer mensagem que não seja um registro explícito** vai para a IA: perguntas, pedidos de ideia, desabafos e conversa sobre alimentação, treino, sono ou hábitos. Exemplos: “quero saber sobre arroz integral”, “estou ansioso com meu treino”, “me fale sobre jejum intermitente” e “pesquise se whey faz mal”.

O interruptor **Pesquisar na web** fica ligado por padrão. Quando ligado, o proxy:

1. consulta o **Tavily**, se `TAVILY_API_KEY` estiver configurada; senão usa **Wikipedia** e **PubMed**;
2. anexa até 5 fontes ao prompt, com título, link e trecho;
3. pede à IA para citar as fontes e não inventar dados.

Perguntas sobre os seus próprios dados (“quantas calorias comi hoje?”, “quanto falta de proteína?”) não disparam pesquisa: elas usam o contexto do app. A resposta mostra uma seção **Fontes consultadas** com os links. Se a pesquisa falhar, a IA ainda responde com o contexto e sinaliza a incerteza.

O registro é **IA-first** quando a IA está ligada: a mensagem de refeição é enviada com o histórico e as refeições de hoje; a IA devolve JSON com `intent`, `label`, `items`, `quantity`, `unit`, `grams` e `mealId` (para correções). O app resolve os itens na tabela local e no Open Food Facts, e só então grava. “Quero saber sobre arroz integral” continua sendo conversa; “2 ovos e um pão” é interpretado como refeição. Se a IA estiver desligada ou falhar, o parser local determinístico entra como reserva.

No celular, ao tocar no campo de mensagem, o chat ocupa a tela acima do teclado. Cabeçalho, sugestões, aviso e abas saem de cena; o histórico fica visível e rola para a última mensagem enquanto você digita. Ao sair do campo, a tela volta ao normal.

Novos usuários começam com a IA desligada, mesmo quando a IA incluída está disponível. Perfis antigos com `aiEnabled: true` continuam ligados quando `aiChoice` é `"on"`, `"auto"` ou está ausente; `aiChoice: "off"` ou desconhecido bloqueia. Perfis desligados, inclusive com `aiChoice: "auto"` legado, continuam desligados até o usuário ligar em Perfil. Quem desligar em Perfil fica desligado e recebe uma orientação clara no chat, em vez de “Ainda não entendi”. Se o servidor de IA ficar indisponível, a escolha é preservada; o app avisa e usa as respostas locais até o serviço voltar.

A pesquisa na web só entra em temas de saúde ou quando o usuário pede explicitamente. Mensagens curtas como “Testando”, “oi” e “obrigado” recebem resposta curta, sem fontes e sem discurso de redirecionamento.

Refeições com vários itens reconhecem plurais, alimentos compostos e quantidades por unidade, como “2 iogurtes grego 90 g cada”. A IA separa os itens e o app confere a base TACO/USDA antes do Open Food Facts. Um nome de alimento sozinho, como “sardinha”, também é interpretado e anotado na base local. Produtos preparados, como “patê de sardinha”, não substituem o alimento simples quando a busca é por “sardinha”. Correções como “na verdade era queijo minas” usam o id da refeição que está no contexto e aplicam a refeição corrigida, sem duplicar. O parser local troca o alimento correspondente e mantém os demais itens. Se a IA não devolver JSON estruturado de correção, o app tenta o parser local com a tabela TACO/USDA; se não reconhecer o alimento, pede a correção de novo em vez de aceitar texto solto.

## Editar refeição

Na aba **Alimentação**, use o seletor de data, as setas ou o botão **Hoje** para escolher o dia. Ao abrir um dia passado, o título muda para “Refeições de ontem” (ou a data) e o botão **+ Anotar** fica oculto, para não lançar uma refeição no dia errado. Cada refeição tem um botão de edição (lápis) que abre um painel com todos os alimentos. Nele, você pode:

- alterar a quantidade em gramas;
- trocar o tipo da refeição entre café da manhã, almoço, lanche e jantar;
- excluir apenas aquele alimento;
- adicionar outro alimento digitando o nome e a porção, por exemplo “1 fatia de queijo minas”;
- salvar as alterações ou cancelar.

As calorias e os macros da refeição são recalculados na hora. Se todos os alimentos forem excluídos, a refeição também sai do diário. A alteração fica no mesmo JSON do dia; não precisa de migração. Na aba **Evolução**, cada linha do histórico de 14 dias também abre o dia correspondente na Alimentação.

## Compras com orçamento

Na aba **Atividades**, o cartão **Compras com orçamento** monta uma cesta para 1, 7, 14 ou 30 dias. Exemplo: com R$ 150 para 7 dias, o app calcula uma combinação de arroz, feijão, ovos, frango, frutas, verduras e outros itens para chegar o mais perto possível das metas de proteína e calorias.

- Os preços são **médias estimadas por 100 g** (nov/2026) e variam por região e mercado. O app não consulta preços ao vivo.
- O cálculo é local: nenhum dado de orçamento ou compra é enviado à IA.
- A cesta mostra quantidade, custo estimado, proteína e calorias por item, além do total e da sobra.
- Também funciona pelo assistente: “tenho apenas R$ 150, o que poderia comprar para chegar o mais perto da meta?”.
- Não requer migração nova.

## Decisões

- **Banco e login: Supabase.** Uma linha `jsonb` por conta. É simples e suficiente para duas pessoas. Separar em tabelas por tipo de registro fica para a Fase 3.
- **IA: chave do dono no servidor por padrão; chave própria opcional; consentimento validado no servidor.** O Vercel guarda `AI_API_KEY`; o navegador nunca recebe essa chave. O app chama `/api/ai`, que valida o JWT, consulta o `aiEnabled` atual do próprio perfil em `viva_data` e só então aplica o limite de 30 perguntas/min por usuário e repassa a pergunta ao provedor. O corpo da requisição não é aceito como prova de consentimento. Quem preferir pode salvar a própria chave em Perfil; ela fica no `localStorage` daquele navegador e tem prioridade sobre a chave do servidor. Com a IA ligada, o provedor recebe a pergunta, o contexto de saúde descrito acima e, quando o usuário pede, a foto do prato. Com a pesquisa ligada, a pergunta também vai para Wikipedia/PubMed ou para o Tavily, se configurado. Sem a IA, os dados ficam só no Supabase. Nomes de alimentos fora da tabela são enviados ao Open Food Facts para consulta; os valores ficam no seu diário no Supabase.
- **Dados de saúde (LGPD):** cada conta vê só os próprios dados. O app tem exportação e exclusão do diário, dos relatórios e dos dados locais. O texto de consentimento deve passar por revisão jurídica antes de o app ser usado por mais pessoas.
- **Fora desta versão:** lembretes, compartilhamento entre contas e exclusão da conta de login (o app apaga os dados, mas o usuário de autenticação continua existindo no Supabase).

## IA: chave do dono ou chave própria

O cartão *Assistente com IA* fica em Perfil. Se o dono configurou `AI_API_KEY`, o usuário só liga a permissão e usa a IA incluída. Se quiser, pode salvar a própria chave; ela fica só no navegador, é enviada ao proxy `/api/ai` em cada pergunta e tem prioridade sobre a chave do servidor. O proxy valida o JWT do Supabase e nunca devolve a chave do servidor ao navegador.

Configuração da IA do servidor, uma vez:

1. Crie uma chave em OpenAI, Groq, Google Gemini ou OpenRouter.
2. No Vercel, em *Settings > Environment Variables*, adicione `AI_API_KEY` em *Production*. Opcional: `AI_PROVIDER` (`openai`, `groq`, `gemini`, `openrouter`), `AI_MODEL`, `AI_VISION_MODEL`, `AI_MEAL_MODEL` e `TAVILY_API_KEY` (pesquisa web com mais resultados; sem ela, o app usa Wikipedia e PubMed).
3. Faça um novo deploy (`npx vercel --prod`).
4. Abra Perfil: o cartão mostra “IA incluída no app”. Ligue a permissão uma vez.

Sem `AI_API_KEY`, o usuário ainda pode salvar a própria chave. Sem nenhuma chave, o assistente local responde:

- “quanto falta de proteína?”
- “quantas calorias faltam?”
- “quanta água falta?”
- “como estou hoje?”
- “o que posso jantar?”
- “estou com dor/cansaço” (orienta procurar um profissional)

Privacidade: com a IA ligada, a pergunta, o contexto de saúde (perfil, metas, refeições, água, atividades, peso e histórico) e, quando o usuário envia uma foto, a imagem do prato vão ao provedor. Com a pesquisa ligada, a pergunta também vai para Wikipedia/PubMed ou para o Tavily, se configurado. Tokens, chaves, senhas e e-mail não são enviados. Com a IA desligada, nada disso sai do app. O servidor consulta o consentimento atual em `viva_data` com o JWT do usuário antes de ler o corpo e antes de qualquer chamada ao provedor; consentimento ausente, malformado ou revogado retorna 403 e não envia imagem, pergunta ou contexto. Limite: 30 perguntas/min por usuário, em memória por instância (ver limitações). O dono paga o uso da chave do servidor; quem usa a própria chave paga o próprio provedor. Acompanhe o gasto no provedor.

Provedores e modelos padrão:

- **Padrão do app:** OpenRouter `openrouter/free` para texto e `google/gemma-4-31b-it:free` para foto e interpretação de refeições (grátis)
- **OpenAI:** `gpt-4o-mini` (API paga; aceita fotos)
- **Groq:** `openai/gpt-oss-120b` (plano gratuito; só texto, não aceita fotos)
- **Google Gemini:** `gemini-3.5-flash-lite` (camada gratuita; aceita fotos)
- **OpenRouter:** `openrouter/free` para conversa; `google/gemma-4-31b-it:free` para foto e interpretação de refeições (com reserva `nvidia/nemotron-3.5-super-vl:free` na visão)

O proxy aceita `apiKey` no corpo para a chave própria do usuário. A chave do servidor continua sendo o padrão quando o campo está vazio. O seletor de provedor já abre em **OpenRouter (grátis)**, usando `openrouter/free`; para usar um modelo pago, o usuário escolhe o provedor, cola a própria chave e informa o modelo. Ao remover a chave, o app volta ao padrão do servidor.

## IA gratuita (por enquanto)

Dá para usar um modelo gratuito sem mudar o código: o app já aceita os três caminhos abaixo e o seletor já vem em OpenRouter (grátis). O que não dá para fazer daqui é criar a conta/chave por você.

**Opção 1: OpenRouter (melhor para texto e foto)**

1. Crie uma conta em <https://openrouter.ai> e uma chave em <https://openrouter.ai/keys>.
2. No Vercel, adicione `AI_API_KEY` com a chave `sk-or-...`. O app detecta o provedor pelo prefixo.
3. Opcional: `AI_MODEL=openrouter/free` e `AI_VISION_MODEL=openrouter/free`. Esse roteador escolhe automaticamente um modelo gratuito disponível com suporte a imagem. Se quiser um modelo fixo, use `google/gemma-4-31b-it:free`.
4. Faça o deploy. Modelos `:free` têm limite diário/minuto e podem ficar indisponíveis em horário de pico.

**Opção 2: Google Gemini (foto e texto, camada gratuita)**

1. Crie uma chave em <https://aistudio.google.com/app/apikey>.
2. No Vercel, adicione `AI_API_KEY` com a chave `AIza...`.
3. Opcional: `AI_MODEL=gemini-3.5-flash-lite` e `AI_VISION_MODEL=gemini-3.5-flash-lite`.
4. A camada gratuita tem limites e, segundo o Google, usa o conteúdo para melhorar os produtos. Não envie dados sensíveis.

**Opção 3: Groq (só texto, plano gratuito)**

1. Crie uma chave em <https://console.groq.com/keys>.
2. No Vercel, adicione `AI_API_KEY` com a chave `gsk_...`.
3. Opcional: `AI_MODEL=openai/gpt-oss-120b`.
4. O Groq não analisa fotos; para foto use OpenRouter ou Gemini.

**Sem deploy:** o usuário pode colar a própria chave gratuita em *Perfil > Assistente com IA*. Ela fica só no navegador e já funciona no site publicado.

**Sem chave nenhuma:** o assistente local continua respondendo sobre metas, água, calorias e sugestões; não é um modelo generativo.

Os limites gratuitos mudam com frequência. Confira a página de preços/limites do provedor antes de compartilhar o app com muitas pessoas.

## Relatórios de problemas

O endpoint `/api/report` limita o corpo a 64 KB, a mensagem a 8.000 caracteres e o contexto a 24 KB. Apenas os campos previstos do relatório são gravados; campos desconhecidos, como chaves de API, são descartados. Objetos e arrays são sanitizados recursivamente, com limite de profundidade e de itens. E-mails, CPF, telefones, tokens, chaves e URLs com query são removidos ou reduzidos. Se a gravação falhar, o log registra somente evento, status, tipo e tamanho, sem pergunta, resposta ou contexto.

A interface mostra o relatório antes do envio. O payload padrão não inclui nome, e-mail, peso, altura, alimentos detalhados nem histórico da conversa: envia a pergunta, a resposta, a tela, a versão, totais do dia e rótulos/contagem de refeições.

O rate limit é aplicado no servidor antes de ler o corpo: **5 relatórios por 10 minutos (janela fixa de 10 minutos, alinhada ao relógio) e 20 por dia por usuário**, **10 por minuto e 50 por dia por IP** e **100 por minuto no total**. Os contadores são incrementados somente quando a requisição passa por **todos** os limites; chamadas bloqueadas não incrementam usuário, IP nem global. A verificação e os incrementos acontecem sob locks na ordem fixa usuário 10 min, usuário dia, IP minuto, IP dia e global, o que evita deadlocks entre as mesmas linhas. A cota global é atômica e para em 100/min. Os contadores ficam em `public.viva_report_rate_limits` e são consumidos atomicamente pela RPC `public.viva_consume_report_quota(p_user_id, p_ip_hash)`; uma requisição bloqueada não consome cota de nenhuma dimensão. A tabela e a RPC são restritas ao `service_role`; o endpoint valida o JWT, usa `SUPABASE_SERVICE_ROLE_KEY` somente no servidor e passa o `user.id` verificado. `anon` e `authenticated` não podem chamar a RPC diretamente nem inserir em `viva_reports`: a API grava com `service_role` depois de consumir a cota, então uma chamada direta ao PostgREST não contorna o limite.

**Por que contar somente requisições permitidas:** se uma chamada bloqueada pelo IP consumisse a cota do usuário, um IP compartilhado por NAT ou operadora móvel poderia esgotar a cota de usuários que não tiveram nenhuma chamada aceita. O mesmo vale para o global. Contar todas as tentativas não aumenta a duração da janela fixa, mas cria esse bloqueio colateral e deixa usuário, IP e global com regras diferentes. A decisão é *all-or-nothing*: a RPC verifica todas as cotas sob lock e só incrementa os cinco contadores depois que todas passam. O custo é que tentativas bloqueadas não aparecem nos contadores; telemetria de abuso deve vir de logs e métricas, não da cota.

O IP vem somente de `x-vercel-forwarded-for`, quando a função roda na Vercel (`VERCEL=1`). A Vercel documenta que sobrescreve `X-Forwarded-For` para evitar spoofing; por isso `x-forwarded-for` e `x-real-ip` são ignorados no código. O valor precisa ser um único IPv4 ou IPv6 válido; na Vercel de produção (ou quando `VERCEL_ENV` não é `preview`/`development`), sem IP válido o endpoint responde **503** e não grava. O IP é transformado em HMAC-SHA256 com `REPORT_IP_HASH_SECRET` (fallback: `SUPABASE_SERVICE_ROLE_KEY`); somente o hash hexadecimal é enviado e armazenado. O IP em texto puro não é gravado nem logado.

Ao exceder, a resposta é **429** com `Retry-After`. Se a RPC falhar, a credencial de servidor faltar ou o hash do IP falhar, o endpoint responde **503** e não grava o relatório: falha fechada, sem bypass por indisponibilidade. Não há contador em memória local como mecanismo principal.

Limitações conhecidas:

- NAT e operadoras móveis compartilham IP; o limite por IP pode afetar vários usuários legítimos. O limite é 10/min e 50/dia por IP.
- IPv6 pode ser rotacionado pelo cliente; o hash usa o endereço completo, sem normalização para /64.
- A janela de 10 minutos por usuário é fixa: pode haver uma rajada de até 5 chamadas antes da virada e 5 depois. O limite não é uma janela deslizante.
- Vários IPs e várias contas ainda podem consumir a cota global de 100/min. Isso limita o dano total, mas **não é proteção completa contra abuso distribuído** (DDoS/botnet). Não foi contratado WAF ou Bot Management pago.
- Com CDN/proxy na frente da Vercel, `x-vercel-forwarded-for` pode ser o IP do proxy; a configuração suportada é a Vercel como borda.
- Fora da Vercel, ou em preview/dev sem o header, o limite por IP fica desativado; permanecem os limites por usuário e global. O deploy de produção do projeto é Vercel e exige o header.
- O teste automatizado de concorrência usa PGlite, que serializa as consultas. A concorrência também foi exercitada em PostgreSQL 16.16 local (imagem oficial em Docker), com as seis migrações do combined: 120 chamadas concorrentes de usuários/IPs distintos produziram 100 aceitas e 0 falhas; 12 chamadas do mesmo usuário produziram 5 aceitas; 12 usuários no mesmo IP produziram 10 aceitas; `anon`/`authenticated` foram negados e `service_role` autorizado. Isso não substitui a validação em Supabase/PostgREST/Vercel de staging, que segue pendente.
- Os buckets de IP são apagados após 2 dias pela própria RPC; o hash é pseudônimo, mas não é anônimo. Rotacionar `REPORT_IP_HASH_SECRET` reinicia os contadores de IP.

Para ativar em produção, aplique as migrações `supabase/migrations/20261122180000_reports.sql`, `supabase/migrations/20261122210000_harden_reports.sql` e `supabase/migrations/20261122215000_report_rate_limit.sql`. A segunda cria a tabela se ela ainda não existir, aplica RLS, remove o insert direto de `authenticated`, concede `insert`/`select`/`delete` ao `service_role`, cria o índice de retenção e as funções de exclusão e retenção; a terceira cria o contador durável do rate limit. A PR #4 não tem migration própria.

## Exclusão e retenção

**Apagar todos os dados** (em Perfil) chama a função `viva_delete_my_data`, que apaga em uma transação o diário (`viva_data`) e os relatórios (`viva_reports`) da conta. No navegador, a mesma ação remove a chave de IA e o backup da última importação **somente da conta confirmada**; chaves de outras contas no mesmo navegador são preservadas. Chaves antigas sem dono só são removidas quando não existe outra conta com dados locais no navegador. A conta de login continua existindo; para remover o usuário de autenticação, use o painel do Supabase.

A exclusão no banco é atômica: se a RPC falhar ou a rede cair, o app não limpa os dados locais nem mostra sucesso. O usuário continua na tela e pode tentar de novo.

Os relatórios de problemas podem conter trechos de saúde. A retenção padrão é de **90 dias**. A função `viva_prune_reports(max_age interval)` só pode ser executada pelo `service_role` e recusa prazos menores que 1 dia. Para limpar manualmente no SQL Editor:

```sql
select public.viva_prune_reports();
```

A retenção **não está automatizada** neste repositório. Para automatizar, avalie `pg_cron`/Supabase Cron no ambiente autorizado e agende a chamada apenas depois de confirmar a extensão e as permissões. Veja `docs/retention-scheduling.md`.

A exclusão e a retenção são criadas pela migration `20261122210000_harden_reports.sql` (PR #2). A PR #4 não cria migration própria; ela depende da PR #2 e altera apenas o fluxo local do navegador.

## Base de alimentos e fontes

Os 83 alimentos ficam em `FOODS` (`app.js`) com valores por 100 g. As 3 preparações compostas ficam em `DISHES`. Cada item tem `src` e `ref`:

- **TACO** — *Tabela Brasileira de Composição de Alimentos*, 4ª edição (2011), NEPA/UNICAMP. 64 itens. `ref` é o número do alimento na tabela oficial. Fonte: <https://nepa.unicamp.br/tabela-taco/> (planilha oficial `Taco-4a-Edicao.xlsx`). Os 64 valores foram conferidos item a item contra essa planilha: 64/64 batem.
- **USDA** — *FoodData Central*, do Departamento de Agricultura dos Estados Unidos. 19 itens. `ref` é o `fdcId`. Foram usados o *SR Legacy* (2018-04) e o *FNDDS* (2024-10-31). Fonte: <https://fdc.nal.usda.gov/>. Os 19 valores também foram conferidos contra os CSVs oficiais: 19/19 batem.

O arquivo `tests/fixtures/foods-reference.json` guarda, para cada item, a descrição exata da fonte oficial (por exemplo, `Arroz, tipo 1, cozido` ou `Fish, tilapia, cooked, dry heat`), além dos valores usados. É a referência auditável da base.

Decisões da curadoria:

- A TACO não traz energia/macronutrientes para leite UHT integral e desnatado (campos marcados `*`); esses dois itens usam o USDA.
- Alimentos que não existem como item único na TACO (pizza, sanduíche, sopa, sushi, granola, pasta de amendoim, salgadinho, sorvete, purê, leite de aveia, whey, tilápia, pera, atum em água, iogurte grego) usam o USDA.
- Preparações compostas sem entrada oficial única foram removidas em vez de estimadas: vitamina de banana, café com leite e temaki. Brigadeiro foi substituído por doce de leite (TACO).
- Quando a TACO marca um macro como `NA` ou traço (por exemplo, gordura de batata cozida), o valor foi tratado como 0 g/100 g. O item e a referência continuam registrados no fixture.

Valores de rótulos de produtos industrializados podem variar. A base serve para estimativas e não substitui orientação de nutricionista ou médico.

## Limites conhecidos

- Se dois aparelhos salvarem ao mesmo tempo, vale o último envio.
- A base tem 83 alimentos, com valores por 100 g da TACO 4ª ed. (NEPA/UNICAMP) e do USDA FoodData Central. As 3 preparações compostas usam estimativas e aparecem como tal. Rótulos de produtos industrializados podem variar. Confira a embalagem quando ela existir.
- As metas são estimativas padrão (Mifflin-St Jeor com fator de atividade 1,5). Não substituem orientação de nutricionista ou médico.
- A IA do servidor tem limite de **30 perguntas/min por usuário**; a cota do provedor é do dono. A chave própria usa a cota do provedor do usuário. O limite é em memória, por instância: não é durável, zera no cold start e pode ser multiplicado por instâncias concorrentes da Vercel. Não há limite por IP nem global neste endpoint. Chamadas acima do limite retornam 429 com `Retry-After: 60`. O risco financeiro é maior quando a chave do servidor está configurada; monitore o gasto no provedor e os logs da função.
- A busca de alimentos tem limite de **20 consultas/min por usuário**, também em memória por instância e sem dimensão de IP/global. O risco principal é bloqueio temporário pelo Open Food Facts e pressão no cache, não custo direto por chamada. O endpoint exige `user.id` válido; antes, uma resposta sem id caía no bucket compartilhado `anon`.
- **Limite durável de IA/Food:** não foi introduzido nesta rodada. Reutilizar a RPC de relatórios seria incorreto porque as cotas, janelas e a semântica all-or-nothing são específicas de `/api/report`; uma solução durável exigiria tabela/RPC próprias e uma escrita no Postgres por chamada, o que aumenta custo e latência. Para o estágio atual, ficam limites conservadores, 429 com `Retry-After`, validação de usuário e monitoramento. A recomendação futura é uma cota dedicada por endpoint ou Vercel WAF/Bot Management, com decisão explícita de custo.
- O endpoint de relatórios tem cota durável de 5/10 min e 20/dia por usuário, 10/min e 50/dia por IP e 100/min global. O limite é aplicado no Postgres, não apenas na instância serverless; a RPC de cota é service_role-only.
- O cache `viva_foods` é global e legível por qualquer conta autenticada. Ele guarda apenas nome normalizado e dados nutricionais públicos, sem `user_id`; consultas raras podem permitir inferência por horário/`hits`, mas não identificam a conta. A justificativa para mantê-lo global está na seção do cache; a escrita continua service_role-only.
- O consentimento de IA é validado no servidor em `viva_data.data.profile.aiEnabled`, com o JWT do usuário e RLS. O corpo não é prova de consentimento. São aceitos apenas `aiEnabled: true` com `aiChoice` `"on"`, `"auto"` legado ou ausente; `aiEnabled` diferente de `true`, `aiChoice: "off"`, valor desconhecido, perfil ausente/malformado ou falha na consulta bloqueiam a chamada antes de qualquer envio ao provedor. A interface também desliga a IA localmente ao receber 403.
- A chave própria fica no `localStorage`; como qualquer credencial no navegador, ela pode ser lida por XSS ou por quem tiver acesso ao dispositivo. Use uma chave com limite de gasto e revogue se o dispositivo for compartilhado. A chave é removida no logout e ao apagar os dados.
- A foto é comprimida no navegador antes do envio, mas ainda sai do dispositivo. Não envie fotos com pessoas identificáveis sem necessidade.
- A sessão do Supabase e a chave BYOK ficam no `localStorage`; o CSP usa `'unsafe-inline'` para scripts porque o build injeta o app no HTML. Migrar para cookies `HttpOnly` ou nonce/hash de CSP exige mudança arquitetural e não foi feito nesta rodada.

## Rodar localmente

```bash
npm install
npm run build          # gera index.html a partir de index.template.html + app.js
npm run serve          # Supabase simulado em http://127.0.0.1:12000
```

O `npm run serve` usa o servidor de testes e serve o app com login simulado, sem precisar de chaves reais. Para usar o Supabase de verdade, preencha `config.js` e publique a pasta em um hosting estático com HTTPS.

Os testes e2e usam o Chromium em `/usr/bin/chromium` e o `puppeteer-core`.

## Estrutura

```
index.html                       app (HTML, CSS e JS em um arquivo)
app.js                           lógica do app (fonte)
index.template.html              markup e CSS (fonte)
build.cjs                        gera index.html a partir do template + app.js
config.js                        URL e chave pública do Supabase; endpoint /api/ai
api/ai.mjs                       proxy da IA; valida o JWT, usa chave do servidor ou do usuário, interpreta refeições em JSON, aceita fotos (visão) e anexa pesquisa web
api/research.mjs                 pesquisa Tavily (opcional), Wikipedia e PubMed, com cache e limite de resultados
api/food.mjs                     busca nomes fora da tabela no Open Food Facts, com valores por 100 g
manifest.webmanifest             instalação no celular
icon.svg, icon-192.png, icon-512.png
sw.js                            cache da casca do app (nunca cacheia /sb/)
supabase/config.toml             verify_jwt da função assistente legada
supabase/migrations/             tabelas viva_data, viva_foods e viva_reports com RLS
supabase/functions/assistente/   função legada de IA com chave do servidor
scripts/deploy-backend.sh        publica migração, segredos e função
tests/rls.test.mjs               RLS em PostgreSQL via PGlite (WASM)
tests/foods.test.mjs             base de alimentos e fontes
tests/ai-proxy.test.mjs          contrato do proxy de IA e visão
tests/food-api.test.mjs          contrato da busca de alimentos fora da tabela
tests/e2e.test.mjs               fluxos completos no Chromium
tests/fixtures/                  referência auditável dos alimentos
tests/support/server.cjs         Supabase simulado para os testes
```
