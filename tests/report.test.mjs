import { createHmac } from "node:crypto";

let failed = 0;
let passed = 0;
function check(name, fn) {
  return Promise.resolve().then(fn).then(() => {
    passed += 1;
    console.log(`ok  ${name}`);
  }).catch((error) => {
    failed += 1;
    console.error(`FAIL ${name}\n     ${error.message}`);
  });
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function response() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) { this.statusCode = code; return this; },
    setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
    send(text) { this.body = JSON.parse(text); }
  };
}
function request(body, headers = {}) {
  return {
    method: "POST",
    headers: {
      authorization: "Bearer token",
      "x-vercel-forwarded-for": "203.0.113.10",
      ...headers
    },
    body
  };
}

const IP_HASH = createHmac("sha256", "ip-secret").update("203.0.113.10").digest("hex");
const IPV6 = "2001:db8::1";
const IPV6_HASH = createHmac("sha256", "ip-secret").update(IPV6).digest("hex");

let insertMode = "ok";
let inserted = null;
let insertAuth = "";
let insertApikey = "";
let quotaMode = "ok";
let quotaCalls = 0;
let quotaAuth = "";
let quotaApikey = "";
let quotaBody = "";
const originalFetch = globalThis.fetch;
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-test";
process.env.VERCEL = "1";
process.env.VERCEL_ENV = "production";
process.env.REPORT_IP_HASH_SECRET = "ip-secret";
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.includes("/auth/v1/user")) {
    const token = options.headers.Authorization;
    return token === "Bearer invalid"
      ? { ok: false, json: async () => ({}) }
      : { ok: true, json: async () => ({ id: "user-test" }) };
  }
  if (target.includes("/rest/v1/rpc/viva_consume_report_quota")) {
    quotaCalls += 1;
    quotaAuth = options.headers.Authorization;
    quotaApikey = options.headers.apikey;
    quotaBody = options.body;
    if (quotaMode === "fail") return { ok: false, status: 503 };
    if (quotaMode === "invalid") return { ok: true, json: async () => ({}) };
    if (quotaMode === "limited") return { ok: true, json: async () => [{ allowed: false, retry_after: 120 }] };
    return { ok: true, json: async () => [{ allowed: true, retry_after: 60 }] };
  }
  if (target.includes("/rest/v1/viva_reports")) {
    inserted = JSON.parse(options.body);
    insertAuth = options.headers.Authorization;
    insertApikey = options.headers.apikey;
    return insertMode === "ok" ? { ok: true } : { ok: false, status: 500 };
  }
  return { ok: false, status: 404 };
};

const { default: handler } = await import("../api/report.mjs?report-test");

await check("GET é recusado", async () => {
  const res = response();
  await handler({ method: "GET", headers: {} }, res);
  assert(res.statusCode === 405, `status ${res.statusCode}`);
});

await check("POST sem JWT é recusado", async () => {
  const res = response();
  await handler({ method: "POST", headers: {}, body: { question: "teste" } }, res);
  assert(res.statusCode === 401, `status ${res.statusCode}`);
});

await check("JWT inválido é recusado", async () => {
  const res = response();
  await handler(request({ question: "teste" }, { authorization: "Bearer invalid" }), res);
  assert(res.statusCode === 401, `status ${res.statusCode}`);
});

await check("cota usa credencial de servidor e o user.id verificado", async () => {
  inserted = null;
  quotaCalls = 0;
  quotaAuth = "";
  quotaApikey = "";
  quotaBody = "";
  const res = response();
  await handler(request({ question: "teste", user_id: "outro-usuario", context: {} }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(quotaCalls === 1, "a RPC de cota deve ser chamada uma vez");
  assert(quotaAuth === "Bearer service-test", "a cota deve usar a credencial de servidor");
  assert(quotaApikey === "service-test", "apikey deve ser a credencial de servidor");
  assert(quotaBody === JSON.stringify({ p_user_id: "user-test", p_ip_hash: IP_HASH }), "a cota deve receber o user.id e o hash do IP");
  assert(!quotaBody.includes("teste"), "a cota não deve receber a pergunta");
  assert(!quotaBody.includes("outro-usuario"), "a cota não deve aceitar user_id do corpo");
  assert(!quotaBody.includes("203.0.113.10"), "a cota não deve receber o IP em texto puro");
});

await check("x-forwarded-for do cliente é ignorado", async () => {
  quotaCalls = 0;
  quotaBody = "";
  const res = response();
  await handler(request({ question: "teste", context: {} }, {
    "x-forwarded-for": "198.51.100.77",
    "x-real-ip": "198.51.100.88"
  }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(quotaCalls === 1, "a RPC deve ser chamada uma vez");
  assert(quotaBody.includes(IP_HASH), "deve usar o IP da Vercel");
  assert(!quotaBody.includes("198.51.100.77"), "não deve confiar no x-forwarded-for");
  assert(!quotaBody.includes("198.51.100.88"), "não deve confiar no x-real-ip");
});

await check("IP ausente ou inválido na Vercel falha fechado", async () => {
  for (const header of ["", "not-an-ip", "203.0.113.10, 198.51.100.77"]) {
    quotaCalls = 0;
    inserted = null;
    const res = response();
    await handler(request({ question: "teste", context: {} }, { "x-vercel-forwarded-for": header }), res);
    assert(res.statusCode === 503, `status ${res.statusCode} para ${JSON.stringify(header)}`);
    assert(res.body.error === "rate_limit_unavailable", "erro");
    assert(quotaCalls === 0, "não deveria consultar a cota sem IP válido");
    assert(inserted === null, "não deveria gravar");
  }
});

await check("IPv4 e IPv6 válidos são normalizados e hasheados", async () => {
  for (const [ip, hash] of [["203.0.113.10", IP_HASH], [IPV6, IPV6_HASH], [" 203.0.113.10 ", IP_HASH]]) {
    quotaCalls = 0;
    quotaBody = "";
    const res = response();
    await handler(request({ question: "teste", context: {} }, { "x-vercel-forwarded-for": ip }), res);
    assert(res.statusCode === 200, `status ${res.statusCode} para ${ip}`);
    assert(quotaCalls === 1, "deve consultar a cota");
    assert(quotaBody.includes(hash), `hash esperado para ${ip}`);
    assert(!quotaBody.includes(ip.trim()), "IP puro não pode ir para a cota");
  }
});

await check("hash de IP usa a service role como fallback", async () => {
  delete process.env.REPORT_IP_HASH_SECRET;
  try {
    const { default: fallbackHandler } = await import("../api/report.mjs?report-ip-fallback");
    const expected = createHmac("sha256", "service-test").update("203.0.113.10").digest("hex");
    quotaCalls = 0;
    quotaBody = "";
    const res = response();
    await fallbackHandler(request({ question: "teste", context: {} }), res);
    assert(res.statusCode === 200, `status ${res.statusCode}`);
    assert(quotaBody.includes(expected), "deve usar a service role como segredo");
  } finally {
    process.env.REPORT_IP_HASH_SECRET = "ip-secret";
  }
});

await check("formatos malformados de IP são rejeitados", async () => {
  for (const header of ["203.0.113.10:443", "999.999.999.999", "::gg", "2001:db8::1/64"]) {
    quotaCalls = 0;
    inserted = null;
    const res = response();
    await handler(request({ question: "teste", context: {} }, { "x-vercel-forwarded-for": header }), res);
    assert(res.statusCode === 503, `status ${res.statusCode} para ${header}`);
    assert(quotaCalls === 0, "não deveria consultar a cota");
    assert(inserted === null, "não deveria gravar");
  }
});

await check("preview sem IP não usa limite por IP e mantém limite por usuário", async () => {
  process.env.VERCEL_ENV = "preview";
  try {
    const { default: previewHandler } = await import("../api/report.mjs?report-preview");
    quotaCalls = 0;
    quotaBody = "";
    const res = response();
    await previewHandler(request({ question: "teste", context: {} }, { "x-vercel-forwarded-for": "" }), res);
    assert(res.statusCode === 200, `status ${res.statusCode}`);
    assert(quotaCalls === 1, "deve consultar a cota");
    assert(quotaBody === JSON.stringify({ p_user_id: "user-test", p_ip_hash: null }), "preview sem IP deve usar p_ip_hash null");
  } finally {
    process.env.VERCEL_ENV = "production";
  }
});

await check("fora da Vercel o header de IP não é usado", async () => {
  process.env.VERCEL = "0";
  try {
    const { default: localHandler } = await import("../api/report.mjs?report-local");
    quotaCalls = 0;
    quotaBody = "";
    const res = response();
    await localHandler(request({ question: "teste", context: {} }, { "x-vercel-forwarded-for": "203.0.113.10" }), res);
    assert(res.statusCode === 200, `status ${res.statusCode}`);
    assert(quotaBody.includes('"p_ip_hash":null'), "fora da Vercel não deve usar IP");
  } finally {
    process.env.VERCEL = "1";
  }
});

await check("cota esgotada responde 429 com Retry-After", async () => {
  inserted = null;
  quotaMode = "limited";
  try {
    const res = response();
    await handler(request({ question: "teste", context: {} }), res);
    assert(res.statusCode === 429, `status ${res.statusCode}`);
    assert(res.body.error === "rate_limited", "erro");
    assert(res.headers["retry-after"] === "120", "Retry-After");
    assert(inserted === null, "não deveria gravar");
  } finally {
    quotaMode = "ok";
  }
});

await check("cota é consumida antes da validação do corpo", async () => {
  inserted = null;
  quotaMode = "limited";
  try {
    const res = response();
    await handler(request(null), res);
    assert(res.statusCode === 429, `status ${res.statusCode}`);
    assert(inserted === null, "não deveria gravar");
  } finally {
    quotaMode = "ok";
  }
});

await check("falha da RPC de cota responde 503 sem gravar", async () => {
  inserted = null;
  quotaMode = "fail";
  try {
    const res = response();
    await handler(request({ question: "teste", context: {} }), res);
    assert(res.statusCode === 503, `status ${res.statusCode}`);
    assert(res.body.error === "rate_limit_unavailable", "erro");
    assert(inserted === null, "não deveria gravar");
  } finally {
    quotaMode = "ok";
  }
});

await check("resposta inválida da cota responde 503 sem gravar", async () => {
  inserted = null;
  quotaMode = "invalid";
  try {
    const res = response();
    await handler(request({ question: "teste", context: {} }), res);
    assert(res.statusCode === 503, `status ${res.statusCode}`);
    assert(res.body.error === "rate_limit_unavailable", "erro");
    assert(inserted === null, "não deveria gravar");
  } finally {
    quotaMode = "ok";
  }
});

await check("relatório válido é gravado com o usuário do JWT", async () => {
  inserted = null;
  const res = response();
  await handler(request({
    version: "2.15.7",
    question: "2 fatias de queijo",
    answer: "Não consegui",
    context: { screen: "viva" }
  }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(res.body.stored === true, "stored");
  assert(insertAuth === "Bearer service-test", "a gravação deve usar a credencial de servidor");
  assert(insertApikey === "service-test", "apikey da gravação deve ser a credencial de servidor");
  assert(inserted.user_id === "user-test", "user_id");
  assert(inserted.app_version === "2.15.7", "versão");
  assert(inserted.message === "2 fatias de queijo", "mensagem");
  assert(inserted.kind === "chat", "tipo padrão");
  assert(inserted.context.screen === "viva", "contexto");
});

await check("falha da tabela responde 202 sem registrar o corpo no log", async () => {
  insertMode = "fail";
  inserted = null;
  const res = response();
  const logs = [];
  const originalError = console.error;
  console.error = (...args) => logs.push(args.join(" "));
  try {
    await handler(request({ question: "teste-sensivel", context: { screen: "viva" } }), res);
  } finally {
    console.error = originalError;
    insertMode = "ok";
  }
  assert(res.statusCode === 202, `status ${res.statusCode}`);
  assert(res.body.stored === false, "stored");
  assert(logs.length === 1, "um log de falha");
  assert(logs[0].includes("viva_report_not_stored"), "evento do log");
  assert(!logs[0].includes("teste-sensivel"), "pergunta não pode ir para o log");
  assert(!logs[0].includes("screen"), "contexto não pode ir para o log");
});

await check("tipo inválido é recusado", async () => {
  inserted = null;
  const res = response();
  await handler(request({ kind: "spam", question: "teste", context: {} }), res);
  assert(res.statusCode === 400, `status ${res.statusCode}`);
  assert(res.body.error === "invalid_kind", "erro");
  assert(inserted === null, "não deveria gravar");
});

await check("contexto em array é recusado", async () => {
  inserted = null;
  const res = response();
  await handler(request({ question: "teste", context: [] }), res);
  assert(res.statusCode === 400, `status ${res.statusCode}`);
  assert(res.body.error === "invalid_context", "erro");
  assert(inserted === null, "não deveria gravar");
});

await check("mensagem acima do limite é recusada", async () => {
  inserted = null;
  const res = response();
  await handler(request({ question: "x".repeat(8001), context: {} }), res);
  assert(res.statusCode === 413, `status ${res.statusCode}`);
  assert(res.body.error === "message_too_large", "erro");
  assert(inserted === null, "não deveria gravar");
});

await check("corpo acima do limite é recusado", async () => {
  inserted = null;
  const res = response();
  await handler(request({ question: "teste" }, { "content-length": "70000" }), res);
  assert(res.statusCode === 413, `status ${res.statusCode}`);
  assert(res.body.error === "payload_too_large", "erro");
  assert(inserted === null, "não deveria gravar");
});

await check("campos de texto acima do limite são truncados", async () => {
  inserted = null;
  const res = response();
  await handler(request({
    question: "teste",
    context: { screen: "x".repeat(24001), answer: "y".repeat(5000) }
  }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(inserted.context.screen.length === 40, "tela deve ser truncada");
  assert(inserted.context.answer.length === 4000, "resposta deve ser truncada");
});

await check("campos desconhecidos são removidos do contexto", async () => {
  inserted = null;
  const res = response();
  await handler(request({
    question: "teste",
    context: { screen: "viva", apiKey: "segredo", unknown: "x" }
  }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(inserted.context.screen === "viva", "contexto permitido");
  assert(inserted.context.apiKey === undefined, "chave não deve ser gravada");
  assert(inserted.context.unknown === undefined, "campo desconhecido não deve ser gravado");
});

await check("payload do app é limitado aos campos permitidos", async () => {
  inserted = null;
  const res = response();
  await handler(request({
    version: "2.24.3",
    question: "teste",
    answer: "resposta",
    profile: { name: "Ana", age: 32, goal: "lose", weightKg: 74.5 },
    targets: { kcal: 1800 },
    apiKey: "segredo"
  }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(inserted.context.answer === "resposta", "resposta permitida");
  assert(inserted.context.profile.age === 32, "idade permitida");
  assert(inserted.context.profile.goal === "lose", "objetivo permitido");
  assert(inserted.context.profile.name === undefined, "nome não deve ser gravado");
  assert(inserted.context.profile.weightKg === undefined, "peso não deve ser gravado");
  assert(inserted.context.targets === undefined, "metas detalhadas não devem ser gravadas");
  assert(inserted.context.apiKey === undefined, "chave não deve ser gravada");
});

await check("objetos aninhados e arrays são sanitizados recursivamente", async () => {
  inserted = null;
  const res = response();
  await handler(request({
    question: "teste",
    context: {
      profile: { age: 32, goal: "lose", name: "Ana", nested: { email: "ana@example.com" } },
      today: {
        totals: { kcal: 100, protein: 5, carbs: 10, fat: 2, burned: 50 },
        meals: Array.from({ length: 25 }, (_, index) => ({
          label: `Refeição ${index + 1}`,
          itemCount: index + 1,
          items: [{ name: "segredo" }]
        }))
      },
      unknown: { token: "abc" }
    }
  }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(inserted.context.profile.name === undefined, "nome aninhado não deve ser gravado");
  assert(inserted.context.profile.nested === undefined, "objeto aninhado desconhecido não deve ser gravado");
  assert(inserted.context.today.meals.length === 20, "array deve ser limitado a 20 itens");
  assert(inserted.context.today.meals[0].items === undefined, "itens detalhados não devem ser gravados");
  assert(inserted.context.today.totals.burned === undefined, "campo desconhecido de totais não deve ser gravado");
  assert(inserted.context.unknown === undefined, "chave desconhecida não deve ser gravada");
});

await check("e-mails, tokens, CPF e telefone são removidos de textos", async () => {
  inserted = null;
  const res = response();
  await handler(request({
    question: "meu email ana@example.com, CPF 123.456.789-00, telefone 11 99999-8888 e chave sk-abcdefgh12345678",
    context: { answer: "Bearer abcdefgh12345678 e eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop" }
  }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(inserted.message.includes("[email]"), "e-mail deve ser mascarado");
  assert(inserted.message.includes("[cpf]"), "CPF deve ser mascarado");
  assert(inserted.message.includes("[telefone]"), "telefone deve ser mascarado");
  assert(inserted.message.includes("[key]"), "chave deve ser mascarada");
  assert(!inserted.message.includes("ana@example.com"), "e-mail não deve permanecer");
  assert(inserted.context.answer.includes("[token]"), "token deve ser mascarado");
});

await check("URL do contexto perde query e fragmento", async () => {
  inserted = null;
  const res = response();
  await handler(request({
    question: "teste",
    context: { url: "https://viva.example/app?token=segredo#perfil" }
  }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(inserted.context.url === "https://viva.example/app", "URL deve manter apenas origem e caminho");
});

await check("tipos inválidos são recusados", async () => {
  for (const [body, error] of [
    [{ question: { text: "teste" } }, "invalid_message"],
    [{ version: 2.24 }, "invalid_version"],
    [{ kind: 1 }, "invalid_kind"]
  ]) {
    inserted = null;
    const res = response();
    await handler(request(body), res);
    assert(res.statusCode === 400, `status ${res.statusCode} para ${error}`);
    assert(res.body.error === error, `erro ${error}`);
    assert(inserted === null, "não deveria gravar");
  }
});

await check("sem credencial de servidor, a cota falha fechada", async () => {
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    const { default: handlerWithoutServiceKey } = await import("../api/report.mjs?report-no-service");
    inserted = null;
    const res = response();
    await handlerWithoutServiceKey(request({ question: "teste", context: {} }), res);
    assert(res.statusCode === 503, `status ${res.statusCode}`);
    assert(res.body.error === "rate_limit_unavailable", "erro");
    assert(inserted === null, "não deveria gravar");
  } finally {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-test";
  }
});

globalThis.fetch = originalFetch;
if (failed) {
  console.error(`\n${failed} falha(s).`);
  process.exit(1);
}
console.log(`\n${passed} verificações ok, 0 falha(s).`);
