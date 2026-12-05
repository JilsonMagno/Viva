import fs from "node:fs";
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
  return { method: "POST", headers: { authorization: "Bearer token", ...headers }, body };
}

const USER_ID = "11111111-1111-1111-1111-111111111111";
const calls = [];
const cacheStore = new Map();
let saveAuth = null;
let saveCalls = 0;
let touchAuth = null;
let authMode = "ok";
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const target = String(url);
  if (target.includes("/auth/v1/user")) {
    if (authMode === "invalid") return { ok: false, status: 401 };
    if (authMode === "no-id") return { ok: true, json: async () => ({}) };
    return { ok: true, json: async () => ({ id: USER_ID }) };
  }
  if (target.includes("/rest/v1/viva_foods?")) {
    const query = new URL(target).searchParams.get("query")?.replace(/^eq\./, "");
    const row = cacheStore.get(query);
    return { ok: true, json: async () => (row ? [row] : []) };
  }
  if (target.includes("/rest/v1/rpc/viva_save_food")) {
    saveCalls += 1;
    saveAuth = options.headers.Authorization;
    const body = JSON.parse(options.body);
    cacheStore.set(body.p_query, {
      query: body.p_query,
      food: body.p_food,
      found: body.p_found,
      source: body.p_source,
      source_url: body.p_source_url,
      updated_at: new Date().toISOString()
    });
    return { ok: true, json: async () => ({}) };
  }
  if (target.includes("/rest/v1/rpc/viva_touch_food")) {
    touchAuth = options.headers.Authorization;
    return { ok: true, json: async () => ({}) };
  }
  calls.push(target);
  const query = new URL(target).searchParams.get("search_terms");
  if (query === "esfihas") return { ok: true, json: async () => ({ products: [] }) };
  if (query.includes("sem")) return { ok: true, json: async () => ({ products: [] }) };
  if (query === "sardinha") {
    return {
      ok: true,
      json: async () => ({
        products: [{
          code: "pat",
          product_name: "Patê de sardinha",
          nutriments: {
            "energy-kcal_100g": 250,
            proteins_100g: 10,
            carbohydrates_100g: 5,
            fat_100g: 20
          }
        }]
      })
    };
  }
  if (query === "incompleto") {
    return {
      ok: true,
      json: async () => ({
        products: [{ code: "1", product_name: "Incompleto", nutriments: { "energy-kcal_100g": 100 } }]
      })
    };
  }
  return {
    ok: true,
    json: async () => ({
      products: [
        {
          code: "789",
          product_name: query.startsWith("esfiha") ? "Esfiha de carne" : query === "big mac" ? "Big Mac" : query === "chia" ? "Chia" : "Alimento de teste",
          brands: "Marca teste",
          quantity: "219 g",
          nutriments: {
            "energy-kcal_100g": 250,
            proteins_100g: 10,
            carbohydrates_100g: 30,
            fat_100g: 10
          }
        }
      ]
    })
  };
};

process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
const { default: handler } = await import("../api/food.mjs?food-test");

await check("GET informa a fonte", async () => {
  const res = response();
  await handler({ method: "GET", headers: {} }, res);
  assert(res.statusCode === 200, "status");
  assert(res.body.configured === true, "configured");
  assert(res.body.source === "Open Food Facts", "source");
});

await check("POST sem JWT é recusado", async () => {
  const res = response();
  await handler({ method: "POST", headers: {}, body: { name: "esfiha" } }, res);
  assert(res.statusCode === 401, `status ${res.statusCode}`);
  assert(res.body.error === "unauthorized", "erro");
});

await check("JWT inválido é recusado", async () => {
  authMode = "invalid";
  try {
    const res = response();
    await handler(request({ name: "esfiha" }), res);
    assert(res.statusCode === 401, `status ${res.statusCode}`);
    assert(res.body.error === "unauthorized", "erro");
  } finally {
    authMode = "ok";
  }
});

await check("resposta de usuário sem id é recusada", async () => {
  authMode = "no-id";
  try {
    const res = response();
    await handler(request({ name: "esfiha" }), res);
    assert(res.statusCode === 401, `status ${res.statusCode}`);
    assert(res.body.error === "unauthorized", "erro");
  } finally {
    authMode = "ok";
  }
});

await check("limite por usuário responde 429 com Retry-After", async () => {
  const { default: limitedHandler } = await import("../api/food.mjs?food-rate-test");
  let last = null;
  for (let index = 0; index < 21; index += 1) {
    last = response();
    await limitedHandler(request({ name: `rate test ${index}` }), last);
  }
  assert(last.statusCode === 429, `status ${last.statusCode}`);
  assert(last.body.error === "rate_limited", "erro");
  assert(last.headers["retry-after"] === "60", "Retry-After");
});

await check("nome vazio é recusado", async () => {
  const res = response();
  await handler(request({ name: " " }), res);
  assert(res.statusCode === 400, `status ${res.statusCode}`);
  assert(res.body.error === "missing_name", "erro");
});

await check("alimento encontrado usa valores por 100 g", async () => {
  calls.length = 0;
  const res = response();
  await handler(request({ name: "esfiha" }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(res.body.found === true, "found");
  assert(res.body.food.name === "Esfiha de carne", "nome");
  assert(res.body.food.kcal === 250, "kcal");
  assert(res.body.food.protein === 10, "proteína");
  assert(res.body.food.servingGrams === 219, "peso da porção");
  assert(res.body.food.source === "Open Food Facts", "fonte");
  assert(calls.length === 1, "uma busca");
  assert(calls[0].includes("search_terms=esfiha"), "termo pesquisado");
  assert(saveAuth === "Bearer service-role-test", "cache deve usar credencial de servidor");
});

await check("plural é padronizado para o singular", async () => {
  calls.length = 0;
  const res = response();
  await handler(request({ name: "esfihas de carne" }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(res.body.food.name === "Esfiha de carne", "nome");
  assert(calls.length === 1, "uma busca");
  assert(calls[0].includes("search_terms=esfiha%20de%20carne"), "termo singular");
});

await check("nome sujo é padronizado antes da busca", async () => {
  calls.length = 0;
  const res = response();
  await handler(request({ name: "  1 BIG-MAC, por favor " }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(res.body.food.name === "Big Mac", "nome");
  assert(calls.length === 1, "uma busca");
  assert(calls[0].includes("search_terms=big%20mac"), "espaço e nome limpos");
});

await check("quantidade e unidade saem do nome pesquisado", async () => {
  calls.length = 0;
  const res = response();
  await handler(request({ name: "1 colher de sopa de chia" }), res);
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(res.body.food.name === "Chia", "nome");
  assert(calls.length === 1, "uma busca");
  assert(calls[0].includes("search_terms=chia"), "só o alimento");
});

await check("segunda busca usa a tabela de cache", async () => {
  calls.length = 0;
  const first = response();
  await handler(request({ name: "esfiha de queijo" }), first);
  assert(first.statusCode === 200, `primeira busca ${first.statusCode}`);
  const afterFirst = calls.length;
  const { default: handlerB } = await import("../api/food.mjs?food-cache-test");
  const second = response();
  await handlerB(request({ name: "esfiha de queijo" }), second);
  assert(second.statusCode === 200, `segunda busca ${second.statusCode}`);
  assert(second.body.food.name === "Esfiha de carne", "nome veio do cache");
  assert(calls.length === afterFirst, "não deveria consultar o Open Food Facts de novo");
  assert(touchAuth === "Bearer service-role-test", "contagem do cache deve usar credencial de servidor");
});

await check("sem resultado devolve 404", async () => {
  const res = response();
  await handler(request({ name: "sem dados" }), res);
  assert(res.statusCode === 404, `status ${res.statusCode}`);
  assert(res.body.found === false, "found");
  assert(!cacheStore.has("sem dado"), "resultado ausente não deve ir para o cache");
});

await check("produto preparado não substitui o alimento simples", async () => {
  const res = response();
  await handler(request({ name: "sardinha" }), res);
  assert(res.statusCode === 404, `status ${res.statusCode}`);
  assert(res.body.found === false, "found");
});

await check("produto sem macros completos é ignorado", async () => {
  const res = response();
  await handler(request({ name: "incompleto" }), res);
  assert(res.statusCode === 404, `status ${res.statusCode}`);
  assert(res.body.found === false, "found");
});

await check("sem service role, a busca funciona mas não grava no cache", async () => {
  const previous = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  const { default: handlerNoService } = await import("../api/food.mjs?food-no-service");
  const before = saveCalls;
  const res = response();
  await handlerNoService(request({ name: "esfiha cache off" }), res);
  if (previous === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = previous;
  assert(res.statusCode === 200, `status ${res.statusCode}`);
  assert(res.body.found === true, "busca deve continuar funcionando");
  assert(saveCalls === before, "não deveria gravar no cache sem service role");
});

await check("nenhuma credencial de serviço aparece nos arquivos do navegador", async () => {
  const root = new URL("..", import.meta.url);
  for (const file of ["config.js", "index.html", "app.js", "sw.js"]) {
    const text = fs.readFileSync(new URL(file, root), "utf8");
    assert(!text.includes("SUPABASE_SERVICE_ROLE_KEY"), `${file} não deve expor SUPABASE_SERVICE_ROLE_KEY`);
    assert(!text.includes("SUPABASE_SERVICE_KEY"), `${file} não deve expor SUPABASE_SERVICE_KEY`);
  }
});

globalThis.fetch = originalFetch;
if (failed) {
  console.error(`\n${failed} falha(s).`);
  process.exit(1);
}
  console.log(`\n${passed} verificações ok, 0 falha(s).`);
