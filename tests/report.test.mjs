let failed = 0;
function check(name, fn) {
  return Promise.resolve().then(fn).then(() => console.log(`ok  ${name}`)).catch((error) => {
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
  return { method: "POST", headers: { authorization: "Bearer token", ...headers }, body };
}

let insertMode = "ok";
let inserted = null;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.includes("/auth/v1/user")) {
    const token = options.headers.Authorization;
    return token === "Bearer invalid"
      ? { ok: false, json: async () => ({}) }
      : { ok: true, json: async () => ({ id: "user-test" }) };
  }
  if (target.includes("/rest/v1/viva_reports")) {
    inserted = JSON.parse(options.body);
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

await check("contexto acima do limite é recusado", async () => {
  inserted = null;
  const res = response();
  await handler(request({ question: "teste", context: { screen: "x".repeat(24001) } }), res);
  assert(res.statusCode === 413, `status ${res.statusCode}`);
  assert(res.body.error === "context_too_large", "erro");
  assert(inserted === null, "não deveria gravar");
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
    version: "2.24.1",
    question: "teste",
    answer: "resposta",
    profile: { name: "Ana" },
    apiKey: "segredo"
  }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(inserted.context.answer === "resposta", "resposta permitida");
  assert(inserted.context.profile.name === "Ana", "perfil permitido");
  assert(inserted.context.apiKey === undefined, "chave não deve ser gravada");
});

globalThis.fetch = originalFetch;
if (failed) {
  console.error(`\n${failed} falha(s).`);
  process.exit(1);
}
console.log("\n12 verificações ok, 0 falha(s).");
