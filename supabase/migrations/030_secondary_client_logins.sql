-- Secondary logins share a workspace. Removing the primary login revokes the whole group.
create schema if not exists nafu_private;
revoke all on schema nafu_private from public, anon, authenticated;
create table nafu_private.client_logins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade
);
alter table nafu_private.client_logins enable row level security;

create function nafu_private.clear_logins() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from nafu_private.client_logins where client_id = old.id;
  return new;
end $$;
create trigger clear_secondary_logins after update of user_id on public.clients
for each row when (old.user_id is distinct from new.user_id)
execute function nafu_private.clear_logins();

create function nafu_private.workspace_id() returns uuid
language sql stable set search_path = '' as $$
  select coalesce(
    (select id from public.clients where user_id = auth.uid()),
    (select client_id from nafu_private.client_logins where user_id = auth.uid())
  )
$$;

-- Preserve existing checks, arguments and grants on security definer functions.
do $$
declare f record; body text; n int := 0;
begin
  for f in select proname,pg_get_functiondef(oid) as def from pg_proc
    where pronamespace='public'::regnamespace and prosecdef and proname in
    ('can_access_client','my_client','client_panel_touch','client_panel_visit',
     'open_my_brief','save_my_brief','touch_case')
  loop
    body := replace(f.def, 'where user_id = (select auth.uid())',
      'where id = (select nafu_private.workspace_id())');
    body := replace(body, 'c.user_id = (select auth.uid())',
      'c.id = (select nafu_private.workspace_id())');
    if body = f.def then raise exception 'Unexpected definition %', f.proname; end if;
    if f.proname = 'my_client' then
      body := replace(body, '''login_email'', c.login_email',
        '''login_email'', coalesce((select email from auth.users where id = auth.uid()), c.login_email)');
    end if;
    execute body;
    n := n + 1;
  end loop;
  if n <> 7 then raise exception 'Unexpected function count'; end if;
end $$;
