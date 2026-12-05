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
const IP6 = "6".repeat(64);
const IP7 = "7".repeat(64);
const IP8 = "8".repeat(64);
const IP9 = "9".repeat(64);
const IP10 = "0".repeat(64);
const IP11 = "1".repeat(64);
const IP12 = "2".repeat(64);
const IP13 = "3".repeat(64);
const IP14 = "4".repeat(64);

const db = new PGlite();
const migrations = fs.readdirSync("supabase/migrations")
  .filter((file) => file.endsWith(".sql"))
  .sort();

console.log("\nRate limit de relatórios (PostgreSQL via PGlite (WASM))\n");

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

async function bucketHits(bucket) {
  await db.exec("reset role");
  const result = await db.query("select hits from public.viva_report_rate_limits where bucket = $1", [bucket]);
  return result.rows[0]?.hits ?? 0;
}

async function setWindow(bucket, ago, hits) {
  await db.exec("reset role");
  await db.query(
    "insert into public.viva_report_rate_limits (bucket, window_start, hits) values ($1, now() - $2::interval, $3) on conflict (bucket) do update set window_start = now() - $2::interval, hits = excluded.hits",
    [bucket, ago, hits]
  );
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
  assert(await bucketHits(`user:${A}:10m`) === 5, "a chamada bloqueada não pode incrementar o usuário em 10 min");
  assert(await bucketHits(`user:${A}:day`) === 5, "a chamada bloqueada não pode incrementar o usuário no dia");
  assert(await globalHits() === 5, "a chamada bloqueada não pode incrementar o global");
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
  assert(await bucketHits(`user:${D}:10m`) === 0, "bloqueio por IP não pode consumir a cota do usuário");
  assert(await bucketHits(`ip:${IP1}:minute`) === 10, "a chamada bloqueada não pode incrementar o IP");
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
  assert(await bucketHits(`user:${E}:10m`) === 0, "bloqueio diário por IP não pode consumir a cota do usuário");
  assert(await bucketHits(`ip:${IP2}:day`) === 50, "a chamada bloqueada não pode incrementar o IP no dia");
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
  assert(await bucketHits(`user:${F}:10m`) === 5, "o usuário deve contar apenas as 5 permitidas");
  assert(await bucketHits(`ip:${IP4}:minute`) === 5, "o IP deve contar apenas as 5 permitidas");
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

await check("17. bloqueio por usuário não incrementa nenhum contador", async () => {
  const user = randomUUID();
  await pinGlobalWindow(0);
  await pinUserWindow(user, 5, 5);
  await pinIpWindow(IP6, 0, 0);
  await asService();
  const blocked = await consume(user, IP6);
  assert(blocked.allowed === false, "a chamada deveria ser bloqueada");
  assert(await bucketHits(`user:${user}:10m`) === 5, "o usuário em 10 min não pode aumentar");
  assert(await bucketHits(`user:${user}:day`) === 5, "o usuário no dia não pode aumentar");
  assert(await bucketHits(`ip:${IP6}:minute`) === 0, "o IP não pode aumentar");
  assert(await bucketHits(`ip:${IP6}:day`) === 0, "o IP diário não pode aumentar");
  assert(await globalHits() === 0, "o global não pode aumentar");
});

await check("18. bloqueio por IP não consome cota do usuário nem global", async () => {
  const user = randomUUID();
  await pinGlobalWindow(0);
  await pinUserWindow(user, 0, 0);
  await pinIpWindow(IP7, 10, 50);
  await asService();
  const blocked = await consume(user, IP7);
  assert(blocked.allowed === false, "a chamada deveria ser bloqueada pelo IP");
  assert(await bucketHits(`user:${user}:10m`) === 0, "o usuário em 10 min não pode aumentar");
  assert(await bucketHits(`user:${user}:day`) === 0, "o usuário no dia não pode aumentar");
  assert(await bucketHits(`ip:${IP7}:minute`) === 10, "o IP em minuto não pode aumentar");
  assert(await bucketHits(`ip:${IP7}:day`) === 50, "o IP no dia não pode aumentar");
  assert(await globalHits() === 0, "o global não pode aumentar");
});

await check("19. bloqueio global não incrementa usuário, IP nem global", async () => {
  const user = randomUUID();
  await pinGlobalWindow(100);
  await pinUserWindow(user, 0, 0);
  await pinIpWindow(IP8, 0, 0);
  await asService();
  const blocked = await consume(user, IP8);
  assert(blocked.allowed === false, "a chamada deveria ser bloqueada pelo global");
  assert(await bucketHits(`user:${user}:10m`) === 0, "o usuário em 10 min não pode aumentar");
  assert(await bucketHits(`user:${user}:day`) === 0, "o usuário no dia não pode aumentar");
  assert(await bucketHits(`ip:${IP8}:minute`) === 0, "o IP em minuto não pode aumentar");
  assert(await bucketHits(`ip:${IP8}:day`) === 0, "o IP no dia não pode aumentar");
  assert(await globalHits() === 100, "o global não pode aumentar");
});

await check("20. Retry-After corresponde à janela que bloqueou", async () => {
  const user10m = randomUUID();
  await pinGlobalWindow(0);
  await pinIpWindow(IP9, 0, 0);
  await setWindow(`user:${user10m}:10m`, "0 seconds", 5);
  await setWindow(`user:${user10m}:day`, "0 seconds", 0);
  await asService();
  const r10m = await consume(user10m, IP9);
  assert(r10m.allowed === false, "usuário em 10 min deveria bloquear");
  assert(r10m.retry_after >= 1 && r10m.retry_after <= 600, `retry 10m ${r10m.retry_after}`);

  const userDay = randomUUID();
  await pinGlobalWindow(0);
  await pinIpWindow(IP10, 0, 0);
  await setWindow(`user:${userDay}:10m`, "0 seconds", 0);
  await setWindow(`user:${userDay}:day`, "0 seconds", 20);
  await asService();
  const rDay = await consume(userDay, IP10);
  assert(rDay.allowed === false, "usuário no dia deveria bloquear");
  assert(rDay.retry_after >= 1 && rDay.retry_after <= 86400, `retry dia ${rDay.retry_after}`);

  const userIpMinute = randomUUID();
  await pinGlobalWindow(0);
  await pinUserWindow(userIpMinute, 0, 0);
  await setWindow(`ip:${IP11}:minute`, "0 seconds", 10);
  await setWindow(`ip:${IP11}:day`, "0 seconds", 0);
  await asService();
  const rIpMinute = await consume(userIpMinute, IP11);
  assert(rIpMinute.allowed === false, "IP em minuto deveria bloquear");
  assert(rIpMinute.retry_after >= 1 && rIpMinute.retry_after <= 60, `retry IP minuto ${rIpMinute.retry_after}`);

  const userIpDay = randomUUID();
  await pinGlobalWindow(0);
  await pinUserWindow(userIpDay, 0, 0);
  await setWindow(`ip:${IP12}:minute`, "0 seconds", 0);
  await setWindow(`ip:${IP12}:day`, "0 seconds", 50);
  await asService();
  const rIpDay = await consume(userIpDay, IP12);
  assert(rIpDay.allowed === false, "IP no dia deveria bloquear");
  assert(rIpDay.retry_after >= 1 && rIpDay.retry_after <= 86400, `retry IP dia ${rIpDay.retry_after}`);

  const userGlobal = randomUUID();
  await pinUserWindow(userGlobal, 0, 0);
  await pinIpWindow(IP13, 0, 0);
  await setWindow("global:minute", "0 seconds", 100);
  await asService();
  const rGlobal = await consume(userGlobal, IP13);
  assert(rGlobal.allowed === false, "global deveria bloquear");
  assert(rGlobal.retry_after >= 1 && rGlobal.retry_after <= 60, `retry global ${rGlobal.retry_after}`);
  assert(await bucketHits(`user:${userGlobal}:10m`) === 0, "global bloqueado não pode consumir usuário");
  assert(await bucketHits(`ip:${IP13}:minute`) === 0, "global bloqueado não pode consumir IP");
});

await check("21. concorrência no mesmo IP: 12 chamadas, 10 permitidas", async () => {
  const users = Array.from({ length: 12 }, () => randomUUID());
  await pinGlobalWindow(0);
  await pinIpWindow(IP14, 0, 0);
  await asService();
  const rows = await Promise.all(users.map((id) => consume(id, IP14)));
  const allowed = rows.filter((row) => row.allowed === true).length;
  assert(allowed === 10, `permitidas ${allowed}`);
  assert(await bucketHits(`ip:${IP14}:minute`) === 10, "o IP deve contar somente as permitidas");
  assert(await globalHits() === 10, "o global deve contar somente as permitidas");
  let userHits = 0;
  for (const id of users) userHits += await bucketHits(`user:${id}:10m`);
  assert(userHits === 10, `soma de usuários ${userHits}`);
});

await db.close();

if (failed) {
  console.error(`\n${failed} falha(s).`);
  process.exit(1);
}
console.log(`\n${passed} verificações ok, 0 falha(s).\n`);
