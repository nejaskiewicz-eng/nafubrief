create or replace function nafu_private.options(c uuid) returns table(k text,label text) language sql stable set search_path='' as $$
 select 'chat','Wiadomości projektu z historią i załącznikami' union all select 'plan','Harmonogram projektu' union all select 'upload','Dodawanie plików do bazy mediów'
 union all select 'brief:'||id,title from public.briefs where client_id=c and status<>'draft'
 union all select 'fill:'||id,title from public.briefs where client_id=c and status<>'draft'
 union all select 'doc:'||id,title from public.client_documents where client_id=c and visible
 union all select 'file:'||id,concat_ws(' / ',folder,name) from public.client_files where client_id=c and kind='media' and case_id is null
 union all select 'review:'||id,title from public.reviews where client_id=c
 union all select 'comment:'||id,title from public.reviews where client_id=c
 union all select 'task:'||id,title from public.client_tasks where client_id=c and visible and case_id is null
 union all select 'done:'||id,title from public.client_tasks where assignee='client' and client_id=c and visible and case_id is null
$$;

create policy assigned_chat_read on public.messages for select to authenticated
 using (nafu_private.allowed(client_id,'chat'));

create policy assigned_chat_files on public.client_files for select to authenticated
 using (kind='message' and case_id is null and nafu_private.allowed(client_id,'chat')
 and exists(select from public.messages m where m.client_id=client_files.client_id and m.file_id=client_files.id));

create function nafu_private.chat_object(p_path text, writing boolean) returns boolean
 language sql stable security definer set search_path='' as $$
 select case when writing then exists(
 select from nafu_private.memberships m where m.user_id=auth.uid() and 'chat'=any(m.rights)
 and p_path ~ ('^'||m.client_id||'/message/'||auth.uid()||'/[a-f0-9-]{36}$'))
 else exists(select from public.client_files f join public.messages m on m.client_id=f.client_id and m.file_id=f.id
 where f.kind='message' and f.case_id is null and f.path=p_path and p_path like f.client_id||'/message/%'
 and nafu_private.allowed(f.client_id,'chat')) end
$$;
revoke all on function nafu_private.chat_object(text,boolean) from public,anon;
grant execute on function nafu_private.chat_object(text,boolean) to authenticated;
create policy assigned_chat_download on storage.objects for select to authenticated
 using(bucket_id='client-files' and nafu_private.chat_object(name,false));
create policy assigned_chat_upload on storage.objects for insert to authenticated
 with check(bucket_id='client-files' and nafu_private.chat_object(name,true));

create function public.assigned_chat(p_client uuid,p_body text default null,p_upload uuid default null,p_name text default null)
 returns void language plpgsql security definer set search_path='' as $$
declare key_path text; attachment uuid;
begin
 if not nafu_private.allowed(p_client,'chat') then raise exception 'Brak dostępu'; end if;
 if p_body is null and p_upload is null then
  update public.messages set read_at=now() where client_id=p_client and from_admin and read_at is null;
  return;
 end if;
 if coalesce(length(trim(p_body)),0) not between 1 and 20000 then raise exception 'Nieprawidłowa długość wiadomości'; end if;
 if p_upload is not null then
  key_path:=p_client||'/message/'||auth.uid()||'/'||p_upload;
  perform pg_advisory_xact_lock(hashtext(key_path));
  insert into public.client_files(client_id,path,name,mime,size,kind,uploaded_by)
   select p_client,key_path,p_name,metadata->>'mimetype',(metadata->>'size')::bigint,'message',auth.uid()
   from storage.objects where bucket_id='client-files' and name=key_path and owner_id=auth.uid()::text
    and length(trim(p_name)) between 1 and 255 and not exists(select from public.client_files where path=key_path)
    returning id into attachment;
  if attachment is null then raise exception 'Brak załącznika'; end if;
 end if;
 insert into public.messages(client_id,author_id,from_admin,body,file_id) values(p_client,auth.uid(),false,trim(p_body),attachment);
end $$;
revoke all on function public.assigned_chat(uuid,text,uuid,text) from public,anon;
grant execute on function public.assigned_chat(uuid,text,uuid,text) to authenticated;
