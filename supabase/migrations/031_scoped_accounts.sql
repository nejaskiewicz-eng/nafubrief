-- A missing restriction preserves pre-existing logins. Empty array suspends access.
alter table nafu_private.client_logins add column rights text[];
alter table public.clients add column primary_rights text[];
create function nafu_private.reset_primary_rights() returns trigger language plpgsql set search_path='' as $$
begin
 if old.user_id is not null and new.user_id is distinct from old.user_id then new.primary_rights:=null; end if;
 return new;
end $$;
create trigger reset_primary_rights before update of user_id on public.clients for each row execute function nafu_private.reset_primary_rights();

create view nafu_private.memberships as
 select id client_id,user_id,primary_rights rights,true main from public.clients where user_id is not null
 union all select client_id,user_id,rights,false from nafu_private.client_logins;
revoke all on nafu_private.memberships from public,anon,authenticated;

-- Only unrestricted users enter legacy code paths, including SECURITY DEFINER functions.
create or replace function nafu_private.workspace_id() returns uuid language sql stable set search_path='' as $$
 select client_id from nafu_private.memberships where user_id=auth.uid() and rights is null
$$;
create or replace function public.my_client() returns json language sql stable security definer set search_path='' as $$
 select json_build_object('id',c.id,'name',c.name,'company',c.company,'slug',c.slug,'login_email',u.email,'scoped',m.rights is not null)
 from nafu_private.memberships m join public.clients c on c.id=m.client_id join auth.users u on u.id=m.user_id
 where m.user_id=auth.uid()
$$;
create function nafu_private.allowed(c uuid, k text) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from nafu_private.memberships m where m.user_id=auth.uid() and m.client_id=c and k=any(m.rights))
$$;
create function nafu_private.options(c uuid) returns table(k text,label text) language sql stable set search_path='' as $$
 select 'plan','Harmonogram projektu' union all select 'upload','Dodawanie plików do bazy mediów'
 union all select 'brief:'||id,title from public.briefs where client_id=c and status<>'draft'
 union all select 'fill:'||id,title from public.briefs where client_id=c and status<>'draft'
 union all select 'doc:'||id,title from public.client_documents where client_id=c and visible
 union all select 'file:'||id,concat_ws(' / ',folder,name) from public.client_files where client_id=c and kind='media' and case_id is null
 union all select 'review:'||id,title from public.reviews where client_id=c
 union all select 'comment:'||id,title from public.reviews where client_id=c
 union all select 'task:'||id,title from public.client_tasks where client_id=c and visible and case_id is null
 union all select 'done:'||id,title from public.client_tasks where assignee='client' and client_id=c and visible and case_id is null
$$;
create function public.account_permissions(p_client uuid,p_user uuid default null,p_rights text[] default null)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if not exists(select from public.clients where id=p_client and owner_id=auth.uid() and public.is_admin()) then raise exception 'Brak dostępu'; end if;
 if p_user is not null then
  if exists(select from unnest(p_rights) k where k is null or k not in(select o.k from nafu_private.options(p_client) o)) then raise exception 'Odśwież listę zasobów'; end if;
  update public.clients set primary_rights=p_rights where id=p_client and (user_id=p_user or (user_id is null and p_user='00000000-0000-0000-0000-000000000000'));
  if not found then
   update nafu_private.client_logins set rights=p_rights where client_id=p_client and user_id=p_user;
   if not found then raise exception 'Nie znaleziono konta'; end if;
  end if;
 end if;
 return jsonb_build_object('members',coalesce((select jsonb_agg(jsonb_build_object('id',m.user_id,'email',u.email,'main',m.main,'rights',m.rights) order by m.main desc,u.email) from nafu_private.memberships m join auth.users u on u.id=m.user_id where m.client_id=p_client),(select jsonb_build_array(jsonb_build_object('id','00000000-0000-0000-0000-000000000000','main',true,'email','Planowane konto','rights',primary_rights)) from public.clients where id=p_client)),
 'options',(select jsonb_agg(to_jsonb(o) order by o.k) from nafu_private.options(p_client) o));
end $$;

-- Admin function calls this only for an Auth user just created for this client.
create function public.bind_team_login(p_client uuid,p_user uuid,p_owner uuid) returns void language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.clients where id=p_client and owner_id=p_owner and user_id is not null for update;
 if not found or exists(select from public.clients where user_id=p_user) or exists(select from public.app_admins where user_id=p_user) then raise exception 'Invalid membership'; end if;
 insert into nafu_private.client_logins(user_id,client_id,rights) values(p_user,p_client,'{}');
end $$;
revoke all on function public.bind_team_login(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.bind_team_login(uuid,uuid,uuid) to service_role;

-- Resource projections never include credentials, share tokens, hidden documents or messages.
create function public.assigned_items() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare c uuid; r text[];
begin
 select client_id,rights into strict c,r from nafu_private.memberships where user_id=auth.uid() and rights is not null;
 return jsonb_build_object('rights',r,
 'plan',(select jsonb_agg(jsonb_build_object('title',title,'status',status,'due',due_date) order by position) from public.project_steps where client_id=c and 'plan'=any(r)),
 'briefs',(select jsonb_agg(jsonb_build_object('id',id,'slug',slug,'title',title,'intro',intro,'description',description,'schema',schema,'answers',answers,'submitted_at',submitted_at,'status',status) order by position) from public.briefs where client_id=c and status<>'draft' and ('brief:'||id=any(r) or 'fill:'||id=any(r))),
 'docs',(select jsonb_agg(jsonb_build_object('id',id,'title',title,'text',content,'file',file_id)) from public.client_documents where client_id=c and visible and 'doc:'||id=any(r)),
 'tasks',(select jsonb_agg(jsonb_build_object('id',id,'title',title,'text',note,'done',done_at is not null,'due',due_date) order by position) from public.client_tasks where client_id=c and visible and case_id is null and ('task:'||id=any(r) or 'done:'||id=any(r))),
 'reviews',(select jsonb_agg(jsonb_build_object('id',v.id,'title',v.title,'text',v.note,'url',v.url,'file',v.file_id,'comments',(select jsonb_agg(body order by created_at) from public.review_comments where client_id=c and review_id=v.id))) from public.reviews v where v.client_id=c and ('review:'||v.id=any(r) or 'comment:'||v.id=any(r))),
 'files',(select jsonb_agg(jsonb_build_object('id',f.id,'title',f.name,'path',f.path,'url',f.url)) from public.client_files f where f.client_id=c and nafu_private.assigned_file(c,f.id)));
end $$;
create function nafu_private.assigned_file(c uuid,f uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from public.client_files where client_id=c and id=f and kind='media' and case_id is null and nafu_private.allowed(c,'file:'||id))
 or exists(select from public.client_documents where client_id=c and file_id=f and visible and nafu_private.allowed(c,'doc:'||id))
 or exists(select from public.reviews where client_id=c and file_id=f and (nafu_private.allowed(c,'review:'||id) or nafu_private.allowed(c,'comment:'||id)))
$$;
create function nafu_private.team_object(path text,writing boolean) returns boolean language sql stable security definer set search_path='' as $$
 select case when writing then exists(select from nafu_private.memberships m where user_id=auth.uid() and 'upload'=any(rights) and path ~ ('^'||client_id||'/media/'||user_id||'/[a-f0-9-]{36}$'))
 else exists(select from public.client_files f where f.path=$1 and split_part($1,'/',1)=f.client_id::text and nafu_private.assigned_file(f.client_id,f.id)) end
$$;
create policy team_read on storage.objects for select to authenticated using (bucket_id='client-files' and nafu_private.team_object(name,false));
create policy team_add on storage.objects for insert to authenticated with check (bucket_id='client-files' and nafu_private.team_object(name,true));

create function public.assigned_action(p_action text,p_id uuid,p_value text) returns void language plpgsql security definer set search_path='' as $$
declare c uuid; r text[]; path_key text;
begin
 select client_id,rights into strict c,r from nafu_private.memberships where user_id=auth.uid() and rights is not null;
 if p_action='comment' and 'comment:'||p_id=any(r) and length(trim(p_value)) between 1 and 5000 then
  insert into public.review_comments(client_id,review_id,author_id,body) select c,id,auth.uid(),trim(p_value) from public.reviews where client_id=c and id=p_id;
 elsif p_action='done' and 'done:'||p_id=any(r) then
  update public.client_tasks set done_at=case when p_value='yes' then now() else null end where id=p_id and client_id=c and assignee='client' and visible and case_id is null;
 elsif p_action='upload' and 'upload'=any(r) and length(p_value) between 1 and 255 then
  path_key:=c||'/media/'||auth.uid()||'/'||p_id;
  perform pg_advisory_xact_lock(hashtext(path_key));
  insert into public.client_files(client_id,path,name,mime,size,kind,uploaded_by)
   select c,path_key,p_value,metadata->>'mimetype',(metadata->>'size')::bigint,'media',auth.uid()
   from storage.objects where bucket_id='client-files' and name=path_key and owner_id=auth.uid()::text
    and not exists(select from public.client_files where path=path_key);
 else raise exception 'Brak uprawnień'; end if;
 if not found then raise exception 'Zasób niedostępny'; end if;
end $$;
-- Preserve the existing validation, locking and submission rules.
do $$
declare src text; revised text;
begin
 select pg_get_functiondef('public.save_my_brief(uuid,jsonb,boolean)'::regprocedure) into src;
 revised:=replace(src,'and c.id = (select nafu_private.workspace_id())','and (c.id = (select nafu_private.workspace_id()) or nafu_private.allowed(c.id,''fill:''||br.id))');
 if src=revised then raise exception 'Unexpected save_my_brief definition'; end if;
 execute revised;
end $$;
create policy team_brief on public.briefs for select to authenticated using(status<>'draft' and nafu_private.allowed(client_id,'fill:'||id));
revoke all on function public.account_permissions(uuid,uuid,text[]),public.assigned_items(),public.assigned_action(text,uuid,text) from public,anon;
grant execute on function public.account_permissions(uuid,uuid,text[]),public.assigned_items(),public.assigned_action(text,uuid,text) to authenticated;

-- Keep private questionnaires out of both anonymous preview routes.
alter table public.briefs add column private_questions boolean not null default false;
create or replace function public.get_public_portal(p_client text) returns json
language plpgsql stable security definer set search_path = '' as $$
declare c public.clients;
begin
  select * into c from public.clients where slug = lower(p_client);
  if not found then return null; end if;
  return json_build_object(
    'client_name', coalesce(c.company, c.name),
    'client_slug', c.slug,
    'briefs', coalesce((
      select json_agg(json_build_object(
        'title', b.title, 'description', b.description, 'slug', b.slug, 'template_key', b.template_key
      ) order by b.position, b.created_at)
      from public.briefs b where b.client_id = c.id and not b.private_questions and b.status <> 'draft'
    ), '[]'::json)
  );
end $$;

create or replace function public.get_public_brief(p_client text, p_brief text) returns json
language plpgsql stable security definer set search_path = '' as $$
declare b public.briefs; c public.clients;
begin
  select * into c from public.clients where slug = lower(p_client);
  if not found then return null; end if;
  select * into b from public.briefs where client_id = c.id and not private_questions and slug = lower(p_brief);
  if not found then return null; end if;
  if b.status = 'draft' then
    return json_build_object('status', 'draft', 'client_name', coalesce(c.company, c.name));
  end if;
  return json_build_object(
    'status', 'sent', 'title', b.title, 'description', b.description, 'intro', b.intro,
    'schema', b.schema, 'answers', '{}'::json, 'client_name', coalesce(c.company, c.name),
    'submitted_at', null
  );
end $$;

