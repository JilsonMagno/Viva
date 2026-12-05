import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const migrationDir = fileURLToPath(new URL("../supabase/migrations", import.meta.url));
const migrations = fs.readdirSync(migrationDir)
  .filter((file) => file.endsWith(".sql"))
  .sort()
  .map((file) => fs.readFileSync(`${migrationDir}/${file}`, "utf8"));

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function equal(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message} (esperado ${expected}, recebido ${actual})`);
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

const db = new PGlite();

async function asPostgres() {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claims', '', false)");
}

async function asUser(id) {
  await db.exec("reset role");
  await db.exec("set role authenticated");
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: id })]);
}

async function asAnon() {
  await db.exec("reset role");
  await db.exec("set role anon");
  await db.query("select set_config('request.jwt.claims', '', false)");
}

async function asService() {
  await db.exec("reset role");
  await db.exec("set role service_role");
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ role: "service_role" })]);
}

async function asAnonymous(id) {
  await db.exec("reset role");
  await db.exec("set role authenticated");
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: id, is_anonymous: true, role: "authenticated" })]);
}

async function countRows(where, params = []) {
  const result = await db.query(`select count(*)::int as n from public.viva_data ${where}`, params);
  return result.rows[0].n;
}

console.log("\nRLS da Viva (PostgreSQL via PGlite (WASM))\n");

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as $$
    select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
  $$;
  create function auth.role() returns text language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '')
  $$;
  grant usage on schema public to anon, authenticated, service_role;
  grant usage on schema auth to authenticated, service_role;
`);

try {
  for (const migration of migrations) await db.exec(migration);
} catch (error) {
  console.error("A migração não aplicou:", error.message);
  process.exit(1);
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${A}', 'ana@example.com'),
    ('${B}', 'bruno@example.com');
  insert into public.viva_data (user_id, data) values
    ('${A}', '{"profile":{"name":"Ana"}}'::jsonb),
    ('${B}', '{"profile":{"name":"Bruno"}}'::jsonb);
`);

await check("1. migração cria public.viva_data com as colunas esperadas", async () => {
  const result = await db.query(`
    select column_name, data_type, is_nullable
    from information_schema.columns
    where table_schema = 'public' and table_name = 'viva_data'
    order by ordinal_position
  `);
  const names = result.rows.map((row) => row.column_name);
  for (const name of ["user_id", "data", "created_at", "updated_at"]) {
    assert(names.includes(name), `coluna ${name} ausente`);
  }
  const data = result.rows.find((row) => row.column_name === "data");
  equal(data.data_type, "jsonb", "data deve ser jsonb");
});

await check("2. RLS está habilitado e forçado na tabela", async () => {
  const result = await db.query(`
    select relrowsecurity, relforcerowsecurity
    from pg_class where oid = 'public.viva_data'::regclass
  `);
  equal(result.rows[0].relrowsecurity, true, "row level security deve estar ligado");
  equal(result.rows[0].relforcerowsecurity, true, "row level security deve ser forçado");
});

await check("3. existem quatro políticas para o papel authenticated", async () => {
  const result = await db.query(`
    select policyname, cmd, roles::text as roles
    from pg_policies
    where schemaname = 'public' and tablename = 'viva_data'
  `);
  equal(result.rows.length, 4, "devem existir 4 políticas");
  const commands = result.rows.map((row) => row.cmd).sort();
  equal(commands.join(","), "DELETE,INSERT,SELECT,UPDATE", "políticas de select, insert, update e delete");
  for (const row of result.rows) assert(row.roles.includes("authenticated"), `política ${row.policyname} deve valer para authenticated`);
});

await check("4. anon não tem acesso à tabela", async () => {
  await asAnon();
  let denied = false;
  try {
    await db.query("select * from public.viva_data");
  } catch (error) {
    denied = error.code === "42501";
  }
  assert(denied, "consulta como anon deveria ser negada com 42501");
});

await check("5. usuário A lê apenas a própria linha", async () => {
  await asUser(A);
  const result = await db.query("select user_id, data from public.viva_data");
  equal(result.rows.length, 1, "A deve ver 1 linha");
  equal(result.rows[0].user_id, A, "a linha deve ser de A");
  equal(result.rows[0].data.profile.name, "Ana", "conteúdo deve ser o de A");
});

await check("6. usuário A não insere uma linha para B", async () => {
  await asUser(A);
  let denied = false;
  try {
    await db.query(`insert into public.viva_data (user_id, data) values ($1, '{"profile":{}}'::jsonb)`, [B]);
  } catch (error) {
    denied = error.code === "42501";
  }
  assert(denied, "insert com user_id de B deveria violar a política");
});

await check("7. usuário A não atualiza a linha de B", async () => {
  await asUser(A);
  const result = await db.query(`update public.viva_data set data = '{"profile":{"name":"invadido"}}'::jsonb where user_id = $1`, [B]);
  equal(result.affectedRows, 0, "nenhuma linha de B deve ser atualizada");
  await asPostgres();
  const checkB = await db.query("select data from public.viva_data where user_id = $1", [B]);
  equal(checkB.rows[0].data.profile.name, "Bruno", "dados de B devem permanecer intactos");
});

await check("8. usuário A não apaga a linha de B", async () => {
  await asUser(A);
  const result = await db.query("delete from public.viva_data where user_id = $1", [B]);
  equal(result.affectedRows, 0, "nenhuma linha de B deve ser apagada");
  await asPostgres();
  equal(await countRows("where user_id = $1", [B]), 1, "linha de B deve continuar existindo");
});

await check("9. usuário A insere e atualiza a própria linha, e updated_at muda", async () => {
  await asPostgres();
  await db.query("insert into auth.users (id, email) values ($1, 'carla@example.com') on conflict do nothing", [C]);
  await asUser(C);
  const inserted = await db.query(`insert into public.viva_data (user_id, data) values ($1, '{"profile":{"name":"Carla"}}'::jsonb)`, [C]);
  equal(inserted.affectedRows, 1, "insert da própria linha deve funcionar");
  const first = await db.query("select updated_at from public.viva_data where user_id = $1", [C]);
  await db.query("select pg_sleep(0.03)");
  const updated = await db.query(`update public.viva_data set data = '{"profile":{"name":"Carla 2"}}'::jsonb where user_id = $1`, [C]);
  equal(updated.affectedRows, 1, "update da própria linha deve funcionar");
  const second = await db.query("select updated_at, data from public.viva_data where user_id = $1", [C]);
  assert(new Date(second.rows[0].updated_at) > new Date(first.rows[0].updated_at), "updated_at deve avançar no update");
  equal(second.rows[0].data.profile.name, "Carla 2", "dados devem ser atualizados");
});

await check("10. dados inválidos são rejeitados e apagar a conta remove a linha", async () => {
  await asPostgres();
  let rejected = false;
  try {
    await db.query(`insert into public.viva_data (user_id, data) values ($1, '[1,2,3]'::jsonb)`, [A]);
  } catch (error) {
    rejected = error.code === "23514";
  }
  assert(rejected, "jsonb que não é objeto deveria violar a constraint");
  await db.query("delete from auth.users where id = $1", [B]);
  equal(await countRows("where user_id = $1", [B]), 0, "a linha de B deve sumir em cascata");
  equal(await countRows("where user_id = $1", [A]), 1, "a linha de A deve continuar");
});

await check("11. usuário anônimo só acessa a própria linha", async () => {
  const D = "44444444-4444-4444-8444-444444444444";
  await asPostgres();
  await db.query("insert into auth.users (id, email) values ($1, null) on conflict do nothing", [D]);
  await asAnonymous(D);
  const inserted = await db.query(`insert into public.viva_data (user_id, data) values ($1, '{"profile":{"name":"Visitante"}}'::jsonb)`, [D]);
  equal(inserted.affectedRows, 1, "anônimo deve inserir a própria linha");
  const own = await db.query("select user_id from public.viva_data");
  equal(own.rows.length, 1, "anônimo deve ver só a própria linha");
  equal(own.rows[0].user_id, D, "a linha deve ser do anônimo");
  const other = await db.query("select count(*)::int as n from public.viva_data where user_id = $1", [A]);
  equal(other.rows[0].n, 0, "anônimo não deve ver a linha de A");
  let denied = false;
  try {
    await db.query(`insert into public.viva_data (user_id, data) values ($1, '{"profile":{}}'::jsonb)`, [A]);
  } catch (error) {
    denied = error.code === "42501";
  }
  assert(denied, "anônimo não deve inserir para A");
});

await check("12. a tabela de cache existe e tem RLS forçado", async () => {
  await asPostgres();
  const columns = await db.query(`
    select column_name from information_schema.columns
    where table_schema = 'public' and table_name = 'viva_foods'
    order by ordinal_position
  `);
  const names = columns.rows.map((row) => row.column_name);
  for (const name of ["query", "food", "found", "source", "source_url", "hits", "created_at", "updated_at", "last_used_at"]) {
    assert(names.includes(name), `coluna ${name} ausente`);
  }
  const rls = await db.query(`
    select relrowsecurity, relforcerowsecurity
    from pg_class where oid = 'public.viva_foods'::regclass
  `);
  equal(rls.rows[0].relrowsecurity, true, "RLS deve estar ligado");
  equal(rls.rows[0].relforcerowsecurity, true, "RLS deve ser forçado");
});

await check("13. anon não lê nem grava no cache", async () => {
  await asAnon();
  let readDenied = false;
  try {
    await db.query("select * from public.viva_foods");
  } catch (error) {
    readDenied = error.code === "42501";
  }
  assert(readDenied, "select como anon deveria ser negado");
  let writeDenied = false;
  try {
    await db.query("select public.viva_save_food('anon', null, false, 'Open Food Facts', null)");
  } catch (error) {
    writeDenied = error.code === "42501";
  }
  assert(writeDenied, "RPC como anon deveria ser negado");
});

await check("14. usuário autenticado lê o cache, mas não escreve direto na tabela", async () => {
  await asPostgres();
  await db.query(`
    insert into public.viva_foods (query, food, found, source, source_url)
    values ('big mac', '{"name":"Big Mac","kcal":257,"protein":11.8,"carbs":20.1,"fat":15,"servingGrams":219}'::jsonb, true, 'Open Food Facts', 'https://world.openfoodfacts.org/product/1')
    on conflict (query) do update set food = excluded.food
  `);
  await asUser(A);
  const rows = await db.query("select query, food from public.viva_foods where query = 'big mac'");
  equal(rows.rows.length, 1, "usuário deve ler o cache");
  equal(rows.rows[0].food.name, "Big Mac", "conteúdo do cache");

  let insertDenied = false;
  try {
    await db.query("insert into public.viva_foods (query, food, found) values ('pizza', '{}'::jsonb, true)");
  } catch (error) {
    insertDenied = error.code === "42501";
  }
  assert(insertDenied, "insert direto deveria ser negado");

  let updateDenied = false;
  try {
    await db.query("update public.viva_foods set hits = 99 where query = 'big mac'");
  } catch (error) {
    updateDenied = error.code === "42501";
  }
  assert(updateDenied, "update direto deveria ser negado");
});

await check("15. usuário autenticado não executa as RPCs de escrita do cache", async () => {
  await asUser(A);
  let saveDenied = false;
  try {
    await db.query("select public.viva_save_food('chia', '{\"name\":\"Chia\",\"kcal\":455,\"protein\":17.9,\"carbs\":9.8,\"fat\":31}'::jsonb, true, 'Open Food Facts', null)");
  } catch (error) {
    saveDenied = error.code === "42501";
  }
  assert(saveDenied, "viva_save_food deveria negar authenticated");

  let touchDenied = false;
  try {
    await db.query("select public.viva_touch_food('big mac')");
  } catch (error) {
    touchDenied = error.code === "42501";
  }
  assert(touchDenied, "viva_touch_food deveria negar authenticated");
});

await check("16. service_role grava, atualiza e conta o uso do cache", async () => {
  await asService();
  const chia = JSON.stringify({ name: "Chia", kcal: 455, protein: 17.9, carbs: 9.8, fat: 31, servingGrams: 250 });
  await db.query("select public.viva_save_food($1, $2::jsonb, true, $3, $4)", ["chia", chia, "Open Food Facts", "https://world.openfoodfacts.org/product/2"]);
  const saved = await db.query("select food, found, source_url from public.viva_foods where query = 'chia'");
  equal(saved.rows.length, 1, "RPC deve inserir");
  equal(saved.rows[0].food.kcal, 455, "kcal salva");
  equal(saved.rows[0].source_url, "https://world.openfoodfacts.org/product/2", "URL salva");

  const updated = JSON.stringify({ name: "Chia", kcal: 460, protein: 18, carbs: 10, fat: 31, servingGrams: 250 });
  await db.query("select public.viva_save_food($1, $2::jsonb, true, $3, null)", ["chia", updated, "Open Food Facts"]);
  const afterUpdate = await db.query("select food from public.viva_foods where query = 'chia'");
  equal(afterUpdate.rows[0].food.kcal, 460, "RPC deve atualizar");

  const beforeTouch = await db.query("select updated_at from public.viva_foods where query = 'big mac'");
  await db.query("select pg_sleep(0.03)");
  await db.query("select public.viva_touch_food('big mac')");
  const touched = await db.query("select hits, updated_at from public.viva_foods where query = 'big mac'");
  equal(touched.rows[0].hits, 1, "touch deve contar o uso");
  equal(new Date(touched.rows[0].updated_at).getTime(), new Date(beforeTouch.rows[0].updated_at).getTime(), "touch não deve renovar a validade");

  let invalidQuery = false;
  try {
    await db.query("select public.viva_save_food('x', null, false, 'Open Food Facts', null)");
  } catch (error) {
    invalidQuery = error.code === "22023";
  }
  assert(invalidQuery, "query curta deveria ser recusada");

  let invalidFood = false;
  try {
    await db.query("select public.viva_save_food('ab', '{\"name\":\"X\"}'::jsonb, true, 'Open Food Facts', null)");
  } catch (error) {
    invalidFood = error.code === "22023";
  }
  assert(invalidFood, "alimento sem macros deveria ser recusado");

  let invalidUrl = false;
  try {
    await db.query("select public.viva_save_food('ab', '{\"name\":\"X\",\"kcal\":100,\"protein\":1,\"carbs\":1,\"fat\":1,\"url\":\"javascript:alert(1)\"}'::jsonb, true, 'Open Food Facts', null)");
  } catch (error) {
    invalidUrl = error.code === "22023";
  }
  assert(invalidUrl, "URL fora de http(s) deveria ser recusada");
});

await check("17. RPCs de cache usam SECURITY INVOKER e não ampliam privilégios", async () => {
  await asPostgres();
  const result = await db.query(`
    select p.proname, p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner) as owner,
      has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
      has_function_privilege('service_role', p.oid, 'EXECUTE') as service_exec
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('viva_save_food', 'viva_touch_food')
    order by p.proname
  `);
  equal(result.rows.length, 2, "as duas RPCs devem existir");
  for (const row of result.rows) {
    equal(row.prosecdef, false, `${row.proname} não deve ser SECURITY DEFINER`);
    assert(row.owner !== "service_role", `${row.proname} não deve pertencer ao service_role`);
    assert((row.proconfig || []).some((item) => item.startsWith("search_path=public")), `${row.proname} deve fixar search_path`);
    equal(row.anon_exec, false, `${row.proname} não deve ser executável por anon`);
    equal(row.auth_exec, false, `${row.proname} não deve ser executável por authenticated`);
    equal(row.service_exec, true, `${row.proname} deve ser executável por service_role`);
  }

  const grants = await db.query(`
    select
      has_table_privilege('anon', 'public.viva_foods', 'SELECT') as anon_select,
      has_table_privilege('anon', 'public.viva_foods', 'INSERT') as anon_insert,
      has_table_privilege('authenticated', 'public.viva_foods', 'SELECT') as auth_select,
      has_table_privilege('authenticated', 'public.viva_foods', 'INSERT') as auth_insert,
      has_table_privilege('authenticated', 'public.viva_foods', 'UPDATE') as auth_update,
      has_table_privilege('authenticated', 'public.viva_foods', 'DELETE') as auth_delete,
      has_table_privilege('service_role', 'public.viva_foods', 'SELECT') as service_select,
      has_table_privilege('service_role', 'public.viva_foods', 'INSERT') as service_insert,
      has_table_privilege('service_role', 'public.viva_foods', 'UPDATE') as service_update,
      has_table_privilege('service_role', 'public.viva_foods', 'DELETE') as service_delete
  `);
  const g = grants.rows[0];
  equal(g.anon_select, false, "anon não deve ler o cache");
  equal(g.anon_insert, false, "anon não deve inserir no cache");
  equal(g.auth_select, true, "authenticated deve ler o cache");
  equal(g.auth_insert, false, "authenticated não deve inserir direto");
  equal(g.auth_update, false, "authenticated não deve atualizar direto");
  equal(g.auth_delete, false, "authenticated não deve apagar direto");
  equal(g.service_select, true, "service_role deve ler o cache");
  equal(g.service_insert, true, "service_role deve inserir pelo RPC");
  equal(g.service_update, true, "service_role deve atualizar pelo RPC");
  equal(g.service_delete, false, "service_role não precisa apagar o cache");

  let postgresDenied = false;
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ role: "service_role" })]);
  try {
    await db.query("select public.viva_touch_food('big mac')");
  } catch (error) {
    postgresDenied = error.code === "42501";
  }
  assert(postgresDenied, "claim de service_role não basta: current_user também precisa ser service_role");
});

await check("18. RPC apaga somente dados e relatórios do próprio usuário", async () => {
  await asPostgres();
  await db.query("insert into public.viva_reports (user_id, message) values ($1, 'relatório A'), ($2, 'relatório C')", [A, C]);
  await asUser(A);
  await db.query("select public.viva_delete_my_data()");
  await asPostgres();
  equal(await countRows("where user_id = $1", [A]), 0, "dados de A devem ser apagados");
  equal(await countRows("where user_id = $1", [C]), 1, "dados de C devem permanecer");
  const reports = await db.query("select user_id, message from public.viva_reports order by user_id");
  equal(reports.rows.length, 1, "só o relatório de C deve permanecer");
  equal(reports.rows[0].user_id, C, "relatório restante deve ser de C");

  await asAnon();
  let denied = false;
  try {
    await db.query("select public.viva_delete_my_data()");
  } catch (error) {
    denied = error.code === "42501";
  }
  assert(denied, "anon não deve executar a exclusão");
});

await check("19. retenção remove relatórios antigos e exige service_role", async () => {
  await asPostgres();
  await db.query(`
    insert into public.viva_reports (user_id, message, created_at) values
      ($1, 'antigo', now() - interval '120 days'),
      ($1, 'novo', now())
  `, [A]);
  const removed = await db.query("select public.viva_prune_reports(interval '90 days') as n");
  equal(removed.rows[0].n, 1, "um relatório antigo deve ser removido");
  const remaining = await db.query("select message from public.viva_reports where user_id = $1", [A]);
  equal(remaining.rows.length, 1, "o relatório recente deve permanecer");
  equal(remaining.rows[0].message, "novo", "relatório recente preservado");

  await asUser(A);
  let denied = false;
  try {
    await db.query("select public.viva_prune_reports()");
  } catch (error) {
    denied = error.code === "42501";
  }
  assert(denied, "authenticated não deve executar a retenção");

  await asPostgres();
  let invalid = false;
  try {
    await db.query("select public.viva_prune_reports(interval '1 hour')");
  } catch (error) {
    invalid = error.code === "22023";
  }
  assert(invalid, "prazo menor que 1 dia deve ser recusado");

  await db.exec("set role service_role");
  const pruned = await db.query("select public.viva_prune_reports(interval '1 day') as n");
  equal(pruned.rows[0].n, 0, "não deve remover relatório recente");
  await asPostgres();
});

await check("20. usuário não lê relatórios, nem os próprios", async () => {
  await asPostgres();
  await db.query("delete from public.viva_reports");
  await db.query("insert into public.viva_reports (user_id, message) values ($1, 'relatório privado')", [A]);
  await asUser(A);
  let denied = false;
  try {
    await db.query("select * from public.viva_reports");
  } catch (error) {
    denied = error.code === "42501";
  }
  assert(denied, "authenticated não deve ler viva_reports");

  await asAnon();
  denied = false;
  try {
    await db.query("select * from public.viva_reports");
  } catch (error) {
    denied = error.code === "42501";
  }
  assert(denied, "anon não deve ler viva_reports");

  await asService();
  const visible = await db.query("select count(*)::int as n from public.viva_reports");
  equal(visible.rows[0].n, 1, "service_role deve ler os relatórios");
});

await check("21. usuário não insere relatório direto; a API usa service_role", async () => {
  await asPostgres();
  await db.query("delete from public.viva_reports");
  await asUser(A);
  let denied = false;
  try {
    await db.query("insert into public.viva_reports (user_id, message) values ($1, 'meu relatório')", [A]);
  } catch (error) {
    denied = error.code === "42501";
  }
  assert(denied, "authenticated não deve inserir direto e contornar a cota");

  await asAnon();
  denied = false;
  try {
    await db.query("insert into public.viva_reports (user_id, message) values ($1, 'anon')", [A]);
  } catch (error) {
    denied = error.code === "42501";
  }
  assert(denied, "anon não deve inserir relatório");

  await asService();
  const inserted = await db.query("insert into public.viva_reports (user_id, message) values ($1, 'via API')", [A]);
  equal(inserted.affectedRows, 1, "service_role deve inserir em nome do usuário verificado pela API");

  await asPostgres();
  const remaining = await db.query("select count(*)::int as n from public.viva_reports");
  equal(remaining.rows[0].n, 1, "apenas o relatório inserido pela API deve existir");
});

await check("22. service_role lê, insere e apaga relatórios; sem update desnecessário", async () => {
  await asPostgres();
  const privileges = await db.query(`
    select
      has_table_privilege('service_role', 'public.viva_reports', 'SELECT') as can_select,
      has_table_privilege('service_role', 'public.viva_reports', 'INSERT') as can_insert,
      has_table_privilege('service_role', 'public.viva_reports', 'UPDATE') as can_update,
      has_table_privilege('service_role', 'public.viva_reports', 'DELETE') as can_delete
  `);
  const p = privileges.rows[0];
  equal(p.can_select, true, "service_role deve ler relatórios");
  equal(p.can_insert, true, "service_role deve inserir pela API");
  equal(p.can_update, false, "service_role não deve atualizar relatórios");
  equal(p.can_delete, true, "service_role deve apagar relatórios");
  await asService();
  const before = await db.query("select count(*)::int as n from public.viva_reports");
  equal(before.rows[0].n, 1, "service_role deve ler o relatório");
  await db.query("delete from public.viva_reports");
  const after = await db.query("select count(*)::int as n from public.viva_reports");
  equal(after.rows[0].n, 0, "service_role deve apagar relatórios");
  await asPostgres();
});

await asPostgres();
await db.close();

console.log(`\n${passed} verificações ok, ${failed} falha(s).\n`);
process.exit(failed ? 1 : 0);
