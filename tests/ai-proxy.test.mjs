const results = [];
let failed = 0;

function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      results.push(`ok  ${name}`);
      console.log(`ok  ${name}`);
    })
    .catch((error) => {
      failed += 1;
      results.push(`FAIL ${name}\n     ${error.message}`);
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

const USER_ID = "11111111-1111-1111-1111-111111111111";
const calls = [];
const consentRequests = [];
const emptyVisionModels = new Set();
let authMode = "ok";
let consentMode = "enabled";
const CONSENT_PROFILES = {
  enabled: { aiEnabled: true, aiChoice: "on" },
  "legacy-missing": { aiEnabled: true },
  "legacy-auto": { aiEnabled: true, aiChoice: "auto" },
  off: { aiEnabled: false, aiChoice: "off" },
  "auto-off": { aiEnabled: false, aiChoice: "auto" },
  inconsistent: { aiEnabled: true, aiChoice: "off" },
  "false-on": { aiEnabled: false, aiChoice: "on" },
  "string-enabled": { aiEnabled: "true", aiChoice: "on" },
  "unknown-choice": { aiEnabled: true, aiChoice: "talvez" },
  "null-choice": { aiEnabled: true, aiChoice: null }
};
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.includes("/auth/v1/user")) {
    if (authMode === "invalid") return { ok: false, status: 401, json: async () => ({}) };
    if (authMode === "no-id") return { ok: true, json: async () => ({}) };
    return { ok: true, json: async () => ({ id: USER_ID }) };
  }
  if (target.includes("/rest/v1/viva_data?")) {
    consentRequests.push({ url: target, options });
    if (consentMode === "error") return { ok: false, status: 503 };
    if (consentMode === "unauthorized") return { ok: false, status: 401 };
    if (consentMode === "missing") return { ok: true, json: async () => [] };
    if (consentMode === "malformed") return { ok: true, json: async () => [{ data: { profile: "x" } }] };
    if (consentMode === "missing-profile") return { ok: true, json: async () => [{ data: {} }] };
    if (consentMode === "array-profile") return { ok: true, json: async () => [{ data: { profile: [] } }] };
    if (consentMode === "null-data") return { ok: true, json: async () => [{ data: null }] };
    const profile = CONSENT_PROFILES[consentMode] || CONSENT_PROFILES.enabled;
    return { ok: true, json: async () => [{ data: { profile } }] };
  }
  calls.push({ url: target, options, body: options.body ? JSON.parse(options.body) : null });
  if (target.includes("pt.wikipedia.org/w/api.php")) {
    return { ok: true, json: async () => ({ query: { search: [{ title: "Creatina", snippet: "Creatina é um composto..." }] } }) };
  }
  if (target.includes("pt.wikipedia.org/api/rest_v1/page/summary/Creatina")) {
    return {
      ok: true,
      json: async () => ({
        title: "Creatina",
        extract: "Creatina é um composto usado como suplemento.",
        content_urls: { desktop: { page: "https://pt.wikipedia.org/wiki/Creatina" } }
      })
    };
  }
  if (target.includes("eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch")) {
    return { ok: true, json: async () => ({ esearchresult: { idlist: [] } }) };
  }
  if (target.includes("generativelanguage.googleapis.com")) {
    return {
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: '{"items":[],"confidence":"baixa","note":"teste"}' }] } }] })
    };
  }
  if (target.includes("api.openai.com") || target.includes("api.groq.com") || target.includes("openrouter.ai")) {
    const body = options.body ? JSON.parse(options.body) : {};
    const model = body.model || "";
    const meal = body.messages?.[0]?.content?.includes("SOMENTE com JSON") && body.messages?.[1]?.content?.includes("Pergunta:");
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: emptyVisionModels.has(model) ? "" : meal ? '{"intent":"meal","items":[{"name":"teste","query":"teste","quantity":1}]}' : "resposta de teste" } }]
      })
    };
  }
  throw new Error(`fetch inesperado: ${target}`);
};

process.env.AI_API_KEY = "";
process.env.OPENAI_API_KEY = "";
process.env.GROQ_API_KEY = "";
process.env.GEMINI_API_KEY = "";
process.env.OPENROUTER_API_KEY = "";
process.env.AI_PROVIDER = "";
process.env.AI_MODEL = "";
const { default: handler } = await import("../api/ai.mjs?no-server");

const image = "data:image/jpeg;base64,AAAA";

await check("GET sem chave do servidor informa IA não configurada", async () => {
  const res = response();
  await handler({ method: "GET", headers: {} }, res);
  assert(res.statusCode === 200, "status");
  assert(res.body.configured === false, "configured");
  assert(res.body.vision === false, "vision");
  assert(res.body.provider === "openrouter", "OpenRouter gratuito como padrão");
  assert(res.body.model === "openrouter/free", "modelo gratuito como padrão");
});

await check("POST sem JWT é recusado", async () => {
  const res = response();
  await handler({ method: "POST", headers: {}, body: { question: "oi" } }, res);
  assert(res.statusCode === 401, `status ${res.statusCode}`);
  assert(res.body.error === "unauthorized", "erro");
});

await check("JWT inválido é recusado antes de consultar consentimento", async () => {
  authMode = "invalid";
  consentRequests.length = 0;
  calls.length = 0;
  try {
    const res = response();
    await handler(request({ question: "oi" }), res);
    assert(res.statusCode === 401, `status ${res.statusCode}`);
    assert(res.body.error === "unauthorized", "erro");
    assert(consentRequests.length === 0, "não deveria consultar consentimento");
    assert(calls.length === 0, "não deveria chamar provedor");
  } finally {
    authMode = "ok";
  }
});

await check("resposta de usuário sem id é recusada", async () => {
  authMode = "no-id";
  try {
    const res = response();
    await handler(request({ question: "oi" }), res);
    assert(res.statusCode === 401, `status ${res.statusCode}`);
    assert(res.body.error === "unauthorized", "erro");
  } finally {
    authMode = "ok";
  }
});

await check("consentimento ativo é lido do próprio perfil e permite a chamada", async () => {
  consentRequests.length = 0;
  calls.length = 0;
  const res = response();
  await handler(request({ question: "oi", user_id: "outro-usuario", apiKey: "sk-user" }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}: ${JSON.stringify(res.body)}`);
  assert(consentRequests.length === 1, "deve consultar o consentimento uma vez");
  assert(consentRequests[0].url.includes(`user_id=eq.${USER_ID}`), "deve consultar o usuário do JWT");
  assert(!consentRequests[0].url.includes("outro-usuario"), "não deve aceitar user_id do corpo");
  assert(consentRequests[0].options.headers.Authorization === "Bearer token", "deve usar o JWT do usuário");
  assert(calls.length === 1, "deve chamar o provedor");
});

await check("perfis legados com consentimento explícito continuam autorizados", async () => {
  for (const mode of ["legacy-missing", "legacy-auto"]) {
    consentMode = mode;
    calls.length = 0;
    try {
      const res = response();
      await handler(request({ question: "oi", apiKey: "sk-user" }), res);
      assert(res.statusCode === 200, `status ${res.statusCode} para ${mode}`);
      assert(calls.length === 1, `deve chamar o provedor para ${mode}`);
    } finally {
      consentMode = "enabled";
    }
  }
});

await check("consentimento desativado bloqueia chamada direta sem enviar payload", async () => {
  consentMode = "off";
  calls.length = 0;
  try {
    const res = response();
    await handler(request({ question: "dado sensível", aiEnabled: true, apiKey: "sk-user", image }), res);
    assert(res.statusCode === 403, `status ${res.statusCode}`);
    assert(res.body.error === "ai_consent_required", "erro");
    assert(calls.length === 0, "não deveria chamar o provedor");
  } finally {
    consentMode = "enabled";
  }
});

await check("sem consentimento registrado a chamada é bloqueada", async () => {
  consentMode = "missing";
  calls.length = 0;
  try {
    const res = response();
    await handler(request({ question: "oi" }), res);
    assert(res.statusCode === 403, `status ${res.statusCode}`);
    assert(res.body.error === "ai_consent_required", "erro");
    assert(calls.length === 0, "não deveria chamar o provedor");
  } finally {
    consentMode = "enabled";
  }
});

await check("consentimento malformado ou inconsistente é tratado como desligado", async () => {
  for (const mode of [
    "malformed",
    "missing-profile",
    "array-profile",
    "null-data",
    "inconsistent",
    "false-on",
    "auto-off",
    "string-enabled",
    "unknown-choice",
    "null-choice"
  ]) {
    consentMode = mode;
    calls.length = 0;
    try {
      const res = response();
      await handler(request({ question: "oi" }), res);
      assert(res.statusCode === 403, `status ${res.statusCode} para ${mode}`);
      assert(res.body.error === "ai_consent_required", `erro para ${mode}`);
      assert(calls.length === 0, "não deveria chamar o provedor");
    } finally {
      consentMode = "enabled";
    }
  }
});

await check("falha ao consultar consentimento falha fechado", async () => {
  consentMode = "error";
  calls.length = 0;
  try {
    const res = response();
    await handler(request({ question: "oi" }), res);
    assert(res.statusCode === 503, `status ${res.statusCode}`);
    assert(res.body.error === "consent_unavailable", "erro");
    assert(calls.length === 0, "não deveria chamar o provedor");
  } finally {
    consentMode = "enabled";
  }
});

await check("consentimento revogado bloqueia as chamadas seguintes", async () => {
  consentMode = "enabled";
  calls.length = 0;
  const first = response();
  await handler(request({ question: "primeira", apiKey: "sk-user" }), first);
  assert(first.statusCode === 200, `primeira ${first.statusCode}: ${JSON.stringify(first.body)}`);
  assert(calls.length === 1, "primeira deve chamar o provedor");
  consentMode = "off";
  try {
    const second = response();
    await handler(request({ question: "segunda", apiKey: "sk-user" }), second);
    assert(second.statusCode === 403, `segunda ${second.statusCode}`);
    assert(calls.length === 1, "revogação não deve chamar o provedor");
  } finally {
    consentMode = "enabled";
  }
});

await check("foto e tarefa de refeição também exigem consentimento", async () => {
  consentMode = "off";
  calls.length = 0;
  try {
    for (const body of [
      { question: "analise", image, apiKey: "sk-user" },
      { question: "2 ovos", task: "meal", apiKey: "sk-user" }
    ]) {
      const res = response();
      await handler(request(body), res);
      assert(res.statusCode === 403, `status ${res.statusCode}`);
      assert(calls.length === 0, "não deveria chamar o provedor");
    }
  } finally {
    consentMode = "enabled";
  }
});

await check("foto com chave OpenAI usa visão e envia imagem", async () => {
  calls.length = 0;
  const res = response();
  await handler(request({ question: "analise", apiKey: "sk-user", provider: "openai", image }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(res.body.answer === "resposta de teste", "resposta");
  assert(calls.length === 1, "uma chamada ao provedor");
  assert(calls[0].url.includes("api.openai.com"), "provedor OpenAI");
  assert(calls[0].options.headers.Authorization === "Bearer sk-user", "chave do usuário");
  const content = calls[0].body.messages[1].content;
  assert(Array.isArray(content), "conteúdo multimodal");
  assert(content[1].image_url.url === image, "imagem enviada");
  assert(calls[0].body.model === "gpt-4o-mini", "modelo padrão");
});

await check("foto com Groq é recusada antes de chamar o provedor", async () => {
  calls.length = 0;
  const res = response();
  await handler(request({ question: "analise", apiKey: "gsk_user", provider: "groq", image }), res);
  assert(res.statusCode === 400, `status ${res.statusCode}`);
  assert(res.body.error === "vision_unsupported", "erro");
  assert(calls.length === 0, "não deveria chamar o provedor");
});

await check("foto com Gemini usa o endpoint nativo e inline_data", async () => {
  calls.length = 0;
  const res = response();
  await handler(request({ question: "analise", apiKey: "AIzaUser", provider: "gemini", image }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(calls.length === 1, "uma chamada");
  assert(calls[0].url.includes("models/gemini-3.5-flash-lite:generateContent"), "endpoint Gemini");
  assert(calls[0].body.contents[0].parts[1].inline_data.data === "AAAA", "imagem inline");
});

await check("Groq usa o modelo gratuito de texto", async () => {
  calls.length = 0;
  const res = response();
  await handler(request({ question: "oi", apiKey: "gsk_user", provider: "groq" }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(calls[0].url.includes("api.groq.com"), "provedor Groq");
  assert(calls[0].body.model === "openai/gpt-oss-120b", "modelo gratuito Groq");
});

await check("OpenRouter usa um modelo gratuito que aceita imagem", async () => {
  calls.length = 0;
  const res = response();
  await handler(request({ question: "analise", apiKey: "sk-or-user", provider: "openrouter", image }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(calls[0].url.includes("openrouter.ai"), "provedor OpenRouter");
  assert(calls[0].body.model === "google/gemma-4-31b-it:free", "modelo de visão OpenRouter");
});

await check("visão do OpenRouter tenta o segundo modelo quando o primeiro volta vazio", async () => {
  calls.length = 0;
  emptyVisionModels.add("google/gemma-4-31b-it:free");
  const res = response();
  await handler(request({ question: "analise", apiKey: "sk-or-user", provider: "openrouter", image }), res);
  emptyVisionModels.clear();
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(calls.length === 2, `esperava 2 tentativas, houve ${calls.length}`);
  assert(calls[1].body.model === "google/gemma-4-26b-a4b-it:free", "modelo de reserva");
  assert(res.body.answer === "resposta de teste", "resposta do reserva");
});

await check("pesquisa web anexa fontes e envia ao provedor", async () => {
  calls.length = 0;
  const res = response();
  await handler(request({
    question: "pesquise sobre creatina",
    apiKey: "sk-user",
    provider: "openai",
    search: true,
    context: { profile: { name: "Ana" } }
  }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(res.body.answer === "resposta de teste", "resposta");
  assert(res.body.sources.length === 1, "uma fonte");
  assert(res.body.sources[0].url === "https://pt.wikipedia.org/wiki/Creatina", "url da fonte");
  const providerCall = calls.find((call) => call.url.includes("api.openai.com"));
  assert(providerCall, "chamada ao provedor");
  const content = providerCall.body.messages[1].content;
  assert(content.includes("Fontes da web"), "bloco de fontes");
  assert(content.includes("Creatina é um composto usado como suplemento."), "resumo da fonte");
});

await check("pergunta pessoal não dispara pesquisa web", async () => {
  calls.length = 0;
  const res = response();
  await handler(request({
    question: "quantas calorias comi hoje?",
    apiKey: "sk-user",
    provider: "openai",
    search: true,
    context: { summary: { todayKcal: 1200 } }
  }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(res.body.sources.length === 0, "não deveria ter fontes");
  assert(!calls.some((call) => call.url.includes("wikipedia.org")), "não deveria consultar Wikipedia");
  const providerCall = calls.find((call) => call.url.includes("api.openai.com"));
  assert(!providerCall.body.messages[1].content.includes("Fontes da web"), "sem bloco de fontes");
});

await check("contexto do usuário é repassado ao provedor", async () => {
  calls.length = 0;
  const res = response();
  await handler(request({
    question: "resuma meu dia",
    apiKey: "sk-user",
    provider: "openai",
    context: { profile: { name: "Ana", goal: "lose" }, targets: { kcal: 1970, protein: 119 } }
  }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  const content = calls[0].body.messages[1].content;
  assert(typeof content === "string", "conteúdo textual");
  assert(content.includes("Contexto do usuário e do app"), "rótulo do contexto");
  assert(content.includes('"name":"Ana"'), "perfil no contexto");
  assert(content.includes('"kcal":1970'), "metas no contexto");
});

await check("tarefa de refeição usa o prompt de interpretação e não pesquisa na web", async () => {
  calls.length = 0;
  const res = response();
  await handler(request({
    question: "2 ovos e um pão",
    apiKey: "sk-user",
    provider: "openai",
    task: "meal",
    search: true
  }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(calls.length === 1, "uma chamada ao provedor");
  const system = calls[0].body.messages[0].content;
  assert(system.includes("SOMENTE com JSON"), "prompt de refeição");
  assert(system.includes("\"intent\":\"meal\""), "formato de refeição");
  assert(!calls.some((call) => call.url.includes("wikipedia.org")), "não deveria pesquisar");
});

await check("imagem em formato não permitido é recusada", async () => {
  const res = response();
  await handler(request({ question: "analise", apiKey: "sk-user", provider: "openai", image: "data:image/gif;base64,AAAA" }), res);
  assert(res.statusCode === 400, `status ${res.statusCode}`);
  assert(res.body.error === "invalid_image", "erro");
});

await check("chave do servidor é usada quando o usuário não envia chave", async () => {
  process.env.AI_API_KEY = "sk-server";
  process.env.AI_MODEL = "gpt-4o-mini";
  const { default: serverHandler } = await import("../api/ai.mjs?server");
  calls.length = 0;
  const get = response();
  await serverHandler({ method: "GET", headers: {} }, get);
  assert(get.body.configured === true, "configured");
  assert(get.body.vision === true, "vision");
  const res = response();
  await serverHandler(request({ question: "analise", image }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(calls.length === 1, "uma chamada");
  assert(calls[0].options.headers.Authorization === "Bearer sk-server", "chave do servidor");
});

await check("limite por usuário responde 429 com Retry-After", async () => {
  const { default: limitedHandler } = await import("../api/ai.mjs?ai-rate-test");
  let last = null;
  for (let index = 0; index < 31; index += 1) {
    last = response();
    await limitedHandler(request({ question: "oi", apiKey: "sk-user" }), last);
  }
  assert(last.statusCode === 429, `status ${last.statusCode}`);
  assert(last.body.error === "rate_limited", "erro");
  assert(last.headers["retry-after"] === "60", "Retry-After");
});

globalThis.fetch = originalFetch;
console.log(`\n${results.length} verificações, ${failed} falha(s).\n`);
process.exit(failed ? 1 : 0);
