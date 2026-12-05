import fs from "node:fs";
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
await db.query("insert into auth.users (id, email) values ($1, $2), ($3, $4), ($5, $6)", [
  A, "ana@example.test", B, "bruno@example.test", C, "carla@example.test"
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

async function consume(id) {
  const result = await db.query("select * from public.viva_consume_report_quota($1)", [id]);
  return result.rows[0];
}

async function resetMinute(id) {
  await db.exec("reset role");
  await db.query(
    "update public.viva_report_rate_limits set window_start = now() - interval '2 minutes' where bucket = $1",
    [`user:${id}:minute`]
  );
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
  await asService();
  const row = await consume(B);
  assert(row.allowed === true, "B deve ter cota independente");
});

await check("6. cota diária: 20 permitidos e o 21º bloqueado", async () => {
  for (let i = 7; i <= 20; i += 1) {
    await resetMinute(A);
    await asService();
    const row = await consume(A);
    assert(row.allowed === true, `chamada diária ${i} deveria ser permitida`);
  }
  await resetMinute(A);
  await asService();
  const blocked = await consume(A);
  assert(blocked.allowed === false, "a 21ª chamada diária deveria ser bloqueada");
});

await check("7. cota global bloqueia novos usuários", async () => {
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

await db.close();

if (failed) {
  console.error(`\n${failed} falha(s).`);
  process.exit(1);
}
console.log(`\n${passed} verificações ok, 0 falha(s).\n`);
