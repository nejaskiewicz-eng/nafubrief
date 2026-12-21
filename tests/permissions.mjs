import { PGlite } from '@electric-sql/pglite'
import fs from 'node:fs'
import assert from 'node:assert/strict'
const db = new PGlite()
const run = async (q) => {
  try {
    return await db.exec(q)
  } catch (e) {
    console.error(e.message, e.detail, e.where, q.slice(0, 70))
    process.exit(1)
  }
}
await run(`create role anon;create role authenticated;create role service_role;
create schema auth;create table auth.users(id uuid primary key,email text);create function auth.uid() returns uuid language sql stable as $$select current_setting('test.uid',true)::uuid$$;
create schema extensions;create function extensions.gen_random_bytes(n int) returns bytea language sql as $$select substring(uuid_send(gen_random_uuid()),1,n)$$;
create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint);
create table storage.objects(bucket_id text,name text,owner_id text,metadata jsonb);alter table storage.objects enable row level security;
create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;`)
let dir = 'supabase/migrations/'
for (const f of fs
  .readdirSync(dir)
  .filter((x) => x.endsWith('.sql'))
  .sort()) {
  await run(fs.readFileSync(dir + f, 'utf8').replace('create extension if not exists pgcrypto;', ''))
}
console.log('migrations ok')
const [admin, owner, team, c, other, b, d, t, r, f] = Array.from({ length: 10 }, () => crypto.randomUUID())
await run(`insert into auth.users values ('${admin}','admin@test.invalid'),('${owner}','owner@test.invalid'),('${team}','team@test.invalid');
insert into app_admins values ('${admin}');
insert into clients(id,name,owner_id,user_id,slug) values ('${c}','test','${admin}','${owner}','test'),('${other}','second','${admin}',null,'second');
insert into briefs(id,client_id,owner_id,template_key,title,schema,status) values ('${b}','${c}','${admin}','custom','demo','{}','sent');
insert into client_documents(id,client_id,title,kind,content,visible) values('${d}','${c}','test','contract','secret',true);
insert into client_tasks(id,client_id,title) values('${t}','${c}','test');
insert into reviews(id,client_id,title,kind) values('${r}','${c}','review','page');
select bind_team_login('${c}','${team}','${admin}');
grant usage on schema auth,storage to authenticated; grant select,insert,update on all tables in schema storage,public to authenticated;
set role authenticated;`)
const as = async (u) => run("set test.uid='" + u + "'")
const scalar = async (sql) => Object.values((await run('select ' + sql))[0].rows[0])[0]
const grant = async (rights, user = team) => {
  await as(admin)
  await run(`select account_permissions('${c}','${user}',${rights === null ? 'null' : "'{" + rights.join(',') + "}'"})`)
  await as(user)
}
const denied = async (sql) => {
  await assert.rejects(db.exec(sql), /not_found|Brak|permission denied|row-level security/)
}
await as(owner)
assert.equal(await scalar(`can_access_client('${c}')`), true)
await as(team)
assert.equal((await scalar('my_client()')).scoped, true)
assert.equal(await scalar(`can_access_client('${c}')`), false)
assert.equal(await scalar('count(*)::int from client_documents'), 0)
await denied(`select account_permissions('${c}','${team}',null)`)
await grant(['brief:' + b])
assert.equal((await scalar('assigned_items()')).briefs.length, 1)
await denied(`select save_my_brief('${b}','{}',true)`)
await denied(`select assigned_action('comment','${r}','abc')`)
await grant(['fill:' + b, 'comment:' + r, 'done:' + t, 'doc:' + d, 'upload'])
await run(
  `select save_my_brief('${b}','{"ok":1}',true);select assigned_action('comment','${r}','abc');select assigned_action('done','${t}','yes');`,
)
const items = await scalar('assigned_items()')
assert.equal(items.docs[0].text, 'secret')
assert.equal(items.tasks[0].done, true)
assert.equal(items.reviews[0].comments[0], 'abc')
assert.equal(items.briefs[0].status, 'submitted')
await denied(`insert into storage.objects values('client-files','${other}/media/${team}/${f}','${team}','{}')`)
await run(
  `insert into storage.objects values('client-files','${c}/media/${team}/${f}','${team}','{}');select assigned_action('upload','${f}','abc.png')`,
)
assert.equal(await scalar('count(*)::int from storage.objects'), 0)
await as(admin)
const file = await scalar('id from client_files limit 1')
await grant(['file:' + file])
assert.equal(await scalar('count(*)::int from storage.objects'), 1)
await grant([])
assert.equal(await scalar('count(*)::int from storage.objects'), 0)
assert.equal((await scalar('assigned_items()')).docs, null)
await denied(`select assigned_chat('${c}','test')`)
await grant(['chat'], owner)
await denied(`select assigned_chat('${other}','test')`)
await run(`insert into storage.objects values('client-files','${c}/message/${owner}/${f}','${owner}','{}');
 select assigned_chat('${c}','test','${f}','plik.pdf');`)
assert.equal(await scalar('count(*)::int from storage.objects'),1)
assert.equal(await scalar("count(*)::int from client_files where kind='message'"),1)
await as(admin)
assert.equal(await scalar(`count(*)::int from messages where not from_admin and author_id='${owner}'`),1)
await run(`insert into messages(client_id,body,from_admin) values('${c}','reply',true)`)
await as(team)
assert.equal(await scalar('count(*)::int from messages'),0)
assert.equal(await scalar('count(*)::int from storage.objects'),0)
await as(owner)
await run(`select assigned_chat('${c}')`)
assert.equal(await scalar('count(*)::int from messages where read_at is not null'),1)
await grant([], owner)
assert.equal(await scalar('count(*)::int from messages'),0)
await denied(`select assigned_chat('${c}','test')`)
assert.equal(await scalar(`can_access_client('${c}')`), false)
await grant(null, owner)
assert.equal(await scalar(`can_access_client('${c}')`), true)
await run('reset role;update clients set user_id=null;')
await as(team)
assert.equal(await scalar('my_client()'), null)
await as(admin)
const pending = '00000000-0000-0000-0000-000000000000'
const preset = await scalar(`account_permissions('${c}','${pending}','{plan}')`)
assert.deepEqual(preset.members[0].rights, ['plan'])
await run(
  `update clients set user_id='${owner}' where id='${c}';update briefs set private_questions=true where id='${b}'`,
)
await as(owner)
assert.equal((await scalar('my_client()')).scoped, true)
assert.equal((await scalar('assigned_items()')).plan.length, 7)
assert.equal((await scalar("get_public_portal('test')")).briefs.length, 0)
assert.equal(await scalar("get_public_brief('test',(select 'demo'))"), null)

await grant(['fill:'+b,'chat'],owner)
await run(`reset role; update briefs set schema='{"onboarding":{"pending":[{}]},"sections":[{"questions":[{"id":"billing","required":true}]}]}', status='sent',answers='{}' where id='${b}';set role authenticated`)
await denied(`select save_my_brief('${b}','{}',true)`)
await assert.rejects(db.exec(`select save_my_brief('${b}','{"team":"x"}',false)`),/Odśwież/)
await run(`select save_my_brief('${b}','{"billing":"one"}',true)`)
await run(`reset role;update briefs set schema='{"onboarding":{"unlockedAt":"ok"},"sections":[{"questions":[{"id":"billing"}]}]}',status='in_progress' where id='${b}';set role authenticated`)
await assert.rejects(db.exec(`select save_my_brief('${b}','{"team":"x"}',false)`),/Decyzje/)
await run(`select save_my_brief('${b}','{"billing":"one","team":"x"}',true)`)
console.log('Scoped access checks passed')
await db.close()
process.exit(0)
