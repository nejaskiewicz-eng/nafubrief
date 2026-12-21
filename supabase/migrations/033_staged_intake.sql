-- Only questionnaires explicitly configured for a staged intake participate.
create function nafu_private.check_intake() returns trigger language plpgsql set search_path='' as $$
declare q jsonb;
begin
 if old.schema #> '{onboarding,pending}' is not null then
  for q in select item from jsonb_array_elements(old.schema->'sections'->0->'questions') item loop
   if new.status='submitted' and coalesce((q->>'required')::boolean,false)
    and nullif(trim(new.answers->>(q->>'id')),'') is null then raise exception 'Brak wymaganej odpowiedzi'; end if;
  end loop;
  if exists(select from jsonb_object_keys(new.answers) k where not exists(
   select from jsonb_array_elements(old.schema->'sections'->0->'questions') item where item->>'id'=k))
   then raise exception 'Odśwież ankietę przed wypełnieniem kolejnego etapu'; end if;
 elsif old.schema #>> '{onboarding,unlockedAt}' is not null then
  for q in select item from jsonb_array_elements(old.schema->'sections'->0->'questions') item loop
   if (old.answers->(q->>'id')) is distinct from (new.answers->(q->>'id')) then raise exception 'Decyzje etapu 1 są zamknięte'; end if;
  end loop;
 end if;
 return new;
end $$;
create trigger check_staged_intake before update of answers on public.briefs for each row
 when (old.schema->'onboarding' is not null) execute function nafu_private.check_intake();

create function nafu_private.check_chat_stage() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select from public.briefs b where b.client_id=new.client_id and b.status<>'draft'
  and b.schema #> '{onboarding,pending}' is not null and nafu_private.allowed(b.client_id,'fill:'||b.id))
 then raise exception 'Załączniki będą dostępne po uzgodnieniu powierzenia'; end if;
 return new;
end $$;
create trigger check_chat_stage before insert on public.messages for each row
 when (new.file_id is not null and not new.from_admin) execute function nafu_private.check_chat_stage();
