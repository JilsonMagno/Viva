import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL ${name}`);
    console.error(`       ${error.message}`);
  }
}

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const D = "44444444-4444-4444-8444-444444444444";
const E = "55555555-5555-4555-8555-555555555555";
const F = "66666666-6666-4666-8666-666666666666";
const G = "77777777-7777-4777-8777-777777777777";
const IP1 = "a".repeat(64);
const IP2 = "b".repeat(64);
const IP3 = "c".repeat(64);
const IP4 = "d".repeat(64);
const IP5 = "e".repeat(64);

const db = new PGlite();
const migrations = fs.readdirSync("supabase/migrations")
  .filter((file) => file.endsWith(".sql"))
  .sort();

console.log("\nRate limit de relatórios (Postgres real via PGlite)\n");

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$
    select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
  $$;
  grant usage on schema public to anon, authenticated, service_role;
  grant usage on schema auth to authenticated, service_role;
`);

for (const migration of migrations) await db.exec(fs.readFileSync(`supabase/migrations/${migration}`, "utf8"));
await db.query("insert into auth.users (id, email) values ($1, $2), ($3, $4), ($5, $6), ($7, $8), ($9, $10), ($11, $12)", [
  A, "ana@example.test", B, "bruno@example.test", C, "carla@example.test",
  D, "diego@example.test", E, "elisa@example.test", F, "felipe@example.test"
]);

async function asUser(id) {
  await db.exec("reset role");
  await db.exec("set role authenticated");
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: id, role: "authenticated" })]);
}

async function asService() {
  await db.exec("reset role");
  await db.exec("set role service_role");
}

async function consume(id, ipHash = null) {
  const result = await db.query("select * from public.viva_consume_report_quota($1, $2)", [id, ipHash]);
  return result.rows[0];
}

async function resetTenMinute(id) {
  await db.exec("reset role");
  await db.query(
    "update public.viva_report_rate_limits set window_start = now() - interval '1 day' where bucket = $1",
    [`user:${id}:10m`]
  );
}

async function resetUserWindows(id) {
  await db.exec("reset role");
  await db.query(
    "update public.viva_report_rate_limits set window_start = now() - interval '1 day' where bucket in ($1, $2)",
    [`user:${id}:10m`, `user:${id}:day`]
  );
}

async function resetIpMinute(hash) {
  await db.exec("reset role");
  await db.query(
    "update public.viva_report_rate_limits set window_start = now() - interval '2 minutes' where bucket = $1",
    [`ip:${hash}:minute`]
  );
}

async function resetGlobalMinute() {
  await db.exec("reset role");
  await db.query(
    "update public.viva_report_rate_limits set window_start = now() - interval '2 minutes' where bucket = 'global:minute'"
  );
}

async function globalHits() {
  await db.exec("reset role");
  const result = await db.query("select hits from public.viva_report_rate_limits where bucket = 'global:minute'");
  return result.rows[0]?.hits ?? 0;
}

async function pinWindow(bucket, hits) {
  await db.exec("reset role");
  await db.query(
    "insert into public.viva_report_rate_limits (bucket, window_start, hits) values ($1, now() + interval '1 day', $2) on conflict (bucket) do update set window_start = now() + interval '1 day', hits = excluded.hits",
    [bucket, hits]
  );
}

async function pinGlobalWindow(hits) {
  await pinWindow("global:minute", hits);
}

async function pinUserWindow(id, tenMinuteHits, dayHits) {
  await pinWindow(`user:${id}:10m`, tenMinuteHits);
  await pinWindow(`user:${id}:day`, dayHits);
}

async function pinIpWindow(hash, minuteHits, dayHits) {
  await pinWindow(`ip:${hash}:minute`, minuteHits);
  await pinWindow(`ip:${hash}:day`, dayHits);
}

await check("1. tabela existe, tem RLS forçado e não expõe conteúdo de relatório", async () => {
  const table = await db.query(`
    select relrowsecurity, relforcerowsecurity
    from pg_class where oid = 'public.viva_report_rate_limits'::regclass
  `);
  assert(table.rows[0].relrowsecurity === true, "RLS deve estar ligado");
  assert(table.rows[0].relforcerowsecurity === true, "RLS deve ser forçado");
  const columns = await db.query(`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'viva_report_rate_limits'
  `);
  const names = columns.rows.map((row) => row.column_name).sort();
  assert(names.join(",") === "bucket,hits,window_start", "a tabela deve guardar apenas contadores");
});

await check("2. authenticated não acessa a tabela nem executa a RPC", async () => {
  await asUser(A);
  let readDenied = false;
  try {
    await db.query("select * from public.viva_report_rate_limits");
  } catch (error) {
    readDenied = error.code === "42501";
  }
  assert(readDenied, "select direto deve ser negado");
  let writeDenied = false;
  try {
    await db.query("insert into public.viva_report_rate_limits (bucket, window_start, hits) values ('x', now(), 1)");
  } catch (error) {
    writeDenied = error.code === "42501";
  }
  assert(writeDenied, "insert direto deve ser negado");
  let executeDenied = false;
  try {
    await db.query("select * from public.viva_consume_report_quota($1)", [A]);
  } catch (error) {
    executeDenied = error.code === "42501";
  }
  assert(executeDenied, "authenticated não deve executar a RPC");
});

await check("3. anon não executa a RPC", async () => {
  await db.exec("reset role");
  await db.exec("set role anon");
  let denied = false;
  try {
    await db.query("select * from public.viva_consume_report_quota($1)", [A]);
  } catch (error) {
    denied = error.code === "42501";
  }
  assert(denied, "anon não deve executar a RPC");
});

await check("4. cota por usuário: 5 permitidos e o 6º bloqueado", async () => {
    await pinUserWindow(A, 0, 0);
  await asService();
  for (let i = 1; i <= 5; i += 1) {
    const row = await consume(A);
    assert(row.allowed === true, `chamada ${i} deveria ser permitida`);
  }
  const blocked = await consume(A);
  assert(blocked.allowed === false, "a 6ª chamada deveria ser bloqueada");
  assert(Number(blocked.retry_after) >= 1, "deve informar retry_after");
});

await check("5. cota de A não bloqueia B", async () => {
    await pinUserWindow(B, 0, 0);
  await asService();
  const row = await consume(B);
  assert(row.allowed === true, "B deve ter cota independente");
});

await check("6. cota diária: 20 permitidos e o 21º bloqueado", async () => {
    await pinUserWindow(A, 6, 6);
  for (let i = 7; i <= 20; i += 1) {
    await resetTenMinute(A);
    await asService();
    const row = await consume(A);
    assert(row.allowed === true, `chamada diária ${i} deveria ser permitida`);
  }
  await resetTenMinute(A);
  await asService();
  const blocked = await consume(A);
  assert(blocked.allowed === false, "a 21ª chamada diária deveria ser bloqueada");
});

await check("7. cota global bloqueia novos usuários", async () => {
    await pinGlobalWindow(100);
  await db.exec("reset role");
  await db.query(`
    insert into public.viva_report_rate_limits (bucket, window_start, hits)
    values ('global:minute', date_trunc('minute', now()), 100)
    on conflict (bucket) do update set window_start = excluded.window_start, hits = excluded.hits
  `);
  await asService();
  const blocked = await consume(C);
  assert(blocked.allowed === false, "a cota global deve bloquear");
});

await check("8. linhas antigas são removidas pela própria RPC", async () => {
  await db.exec("reset role");
  await db.query(`
    insert into public.viva_report_rate_limits (bucket, window_start, hits)
    values ('old:bucket', now() - interval '3 days', 1)
    on conflict (bucket) do update set window_start = excluded.window_start, hits = excluded.hits
  `);
  await asService();
  await consume(B);
  await db.exec("reset role");
  const result = await db.query("select count(*)::int as n from public.viva_report_rate_limits where bucket = 'old:bucket'");
  assert(result.rows[0].n === 0, "bucket antigo deve ser removido");
});

await resetGlobalMinute();

await check("9. cota por IP: 10 permitidos, 11º bloqueado e virada de minuto libera", async () => {
    await pinGlobalWindow(0);
    await pinIpWindow(IP1, 0, 0);
  for (let i = 1; i <= 10; i += 1) {
    await resetUserWindows(D);
    await asService();
    const row = await consume(D, IP1);
    assert(row.allowed === true, `chamada de IP ${i} deveria ser permitida`);
  }
  await resetUserWindows(D);
  await asService();
  const blocked = await consume(D, IP1);
  assert(blocked.allowed === false, "a 11ª chamada do mesmo IP deveria ser bloqueada");
  assert(await globalHits() === 10, "chamada bloqueada por IP não pode consumir a cota global");

  await resetUserWindows(D);
  await resetIpMinute(IP1);
  await asService();
  const afterRollover = await consume(D, IP1);
  assert(afterRollover.allowed === true, "a virada do minuto deve liberar o IP");
  assert(await globalHits() === 11, "chamada liberada deve consumir exatamente uma cota global");
});

await check("10. cota diária por IP: 50 permitidos e o 51º bloqueado", async () => {
    await pinGlobalWindow(0);
    await pinIpWindow(IP2, 0, 0);
  for (let i = 1; i <= 50; i += 1) {
    await resetUserWindows(E);
    await resetIpMinute(IP2);
    await asService();
    const row = await consume(E, IP2);
    assert(row.allowed === true, `chamada diária de IP ${i} deveria ser permitida`);
  }
  await resetUserWindows(E);
  await resetIpMinute(IP2);
  await asService();
  const blocked = await consume(E, IP2);
  assert(blocked.allowed === false, "a 51ª chamada diária do mesmo IP deveria ser bloqueada");
  assert(await globalHits() === 50, "chamadas bloqueadas por IP não podem consumir a cota global");
});

await check("11. cota de um IP não bloqueia outro IP", async () => {
  await resetUserWindows(E);
  await asService();
  const row = await consume(E, IP3);
  assert(row.allowed === true, "outro IP deve ter cota independente");
});

await check("12. hash de IP inválido é recusado", async () => {
  await asService();
  let code = "";
  try {
    await consume(D, "not-a-valid-hash");
  } catch (error) {
    code = error.code;
  }
  assert(code === "22023", `código ${code}`);
});

await check("13. concorrência: 12 chamadas simultâneas não passam de 5 por usuário", async () => {
    await pinGlobalWindow(0);
    await pinUserWindow(F, 0, 0);
    await pinIpWindow(IP4, 0, 0);
  await resetUserWindows(F);
  await asService();
  const rows = await Promise.all(Array.from({ length: 12 }, () => consume(F, IP4)));
  const allowed = rows.filter((row) => row.allowed === true).length;
  assert(allowed === 5, `permitidas ${allowed}`);
  assert(await globalHits() === 5, "apenas as 5 chamadas permitidas devem consumir a cota global");
});

await check("14. mil chamadas bloqueadas por IP não consomem a cota global", async () => {
    await pinGlobalWindow(0);
    await pinIpWindow(IP5, 0, 0);
  let allowed = 0;
  for (let i = 0; i < 1000; i += 1) {
    await resetUserWindows(D);
    await asService();
    const row = await consume(D, IP5);
    if (row.allowed === true) allowed += 1;
  }
  assert(allowed === 10, `permitidas ${allowed}`);
  assert(await globalHits() === 10, "somente as 10 primeiras chamadas podem consumir a cota global");
});

await check("15. cota global é atômica, para em 100 e reinicia na virada", async () => {
  await resetGlobalMinute();
  await asService();
  const users = Array.from({ length: 120 }, () => randomUUID());
  const ips = Array.from({ length: 120 }, (_, i) => i.toString(16).padStart(64, "0"));
  const rows = await Promise.all(users.map((id, i) => consume(id, ips[i])));
  const allowed = rows.filter((row) => row.allowed === true).length;
  assert(allowed === 100, `permitidas ${allowed}`);
  assert(await globalHits() === 100, "a cota global deve parar em 100");

  await asService();
  const extra = await consume(randomUUID(), "f".repeat(64));
  assert(extra.allowed === false, "a 101ª chamada deve ser bloqueada");
  assert(await globalHits() === 100, "a chamada bloqueada não pode incrementar a cota global");

  await resetGlobalMinute();
  await asService();
  const afterRollover = await consume(randomUUID(), "1".repeat(64));
  assert(afterRollover.allowed === true, "a virada do minuto deve liberar a cota global");
  assert(await globalHits() === 1, "a nova janela deve começar em 1");
});

await check("16. virada da janela de 10 minutos libera o usuário", async () => {
    await pinGlobalWindow(0);
    await pinUserWindow(G, 0, 0);
  for (let i = 0; i < 5; i += 1) {
    await asService();
    const row = await consume(G);
    assert(row.allowed === true, `chamada ${i + 1} deveria ser permitida`);
  }
  await asService();
  const blocked = await consume(G);
  assert(blocked.allowed === false, "a 6ª chamada deveria ser bloqueada");

  await resetTenMinute(G);
  await asService();
  const afterRollover = await consume(G);
  assert(afterRollover.allowed === true, "a virada dos 10 minutos deve liberar o usuário");
});

await db.close();

if (failed) {
  console.error(`\n${failed} falha(s).`);
  process.exit(1);
}
console.log(`\n${passed} verificações ok, 0 falha(s).\n`);
