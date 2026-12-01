-- Broker registration is a narrow authenticated operation. Direct CRM table
-- writes remain blocked by the existing broker boundary policies.

create or replace function private.broker_lead_phone_key(p_phone text)
returns text
language sql
immutable strict
set search_path = ''
as $function$
  select crm_private.bia_phone_key(
    replace(crm_integration_private.normalize_phone_e164(p_phone, '55'), '+', '')
  )
$function$;

revoke all on function private.broker_lead_phone_key(text) from public, anon, authenticated;

create or replace function private.create_broker_lead(
  p_organization_id uuid,
  p_project_id uuid,
  p_person_name text,
  p_phone text,
  p_request_id uuid,
  p_email text default null,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor uuid := auth.uid();
  person_name_value text := trim(regexp_replace(coalesce(p_person_name, ''), '[[:space:]]+', ' ', 'g'));
  phone_value text;
  phone_key text;
  email_value text := nullif(lower(trim(coalesce(p_email, ''))), '');
  notes_value text := nullif(trim(coalesce(p_notes, '')), '');
  lock_key text;
  existing public.crm_records;
  matching public.crm_records;
  duplicate_id uuid;
  pipeline_value uuid;
  stage_value public.crm_stages;
  conflict_message constant text := 'Não foi possível concluir este cadastro. Confira os dados ou solicite apoio da gestão comercial.';
begin
  if actor is null then
    raise exception 'Entre na sua conta de corretor para cadastrar um lead.' using errcode = '42501';
  end if;
  perform 1 from public.organization_members member
  where member.organization_id = p_organization_id and member.user_id = actor
    and member.active and member.role = 'corretor'
  for share;
  if not found then
    raise exception 'Cadastro disponível apenas ao corretor ativo da organização.' using errcode = '42501';
  end if;
  perform 1 from public.projects project
  where project.id = p_project_id and project.organization_id = p_organization_id and project.active
  for share;
  if not found then
    raise exception 'Selecione um empreendimento disponível na sua organização.' using errcode = '42501';
  end if;
  if p_request_id is null then raise exception 'Identificador de cadastro inválido.'; end if;
  if char_length(person_name_value) not between 2 and 180 then
    raise exception 'Informe um nome entre 2 e 180 caracteres.';
  end if;
  if p_phone is null or char_length(p_phone) > 50
     or p_phone !~ '^[+()0-9[:space:]./-]+$' then
    raise exception 'Informe um telefone válido com DDD ou código internacional.';
  end if;
  phone_value := crm_integration_private.normalize_phone_e164(p_phone, '55');
  if phone_value is null or phone_value !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'Informe um telefone válido com DDD ou código internacional.';
  end if;
  phone_key := private.broker_lead_phone_key(phone_value);
  if email_value is not null and (
    char_length(email_value) > 254
    or email_value !~ '^[^[:space:]@]{1,64}@[^[:space:]@.]+(\.[^[:space:]@.]+)+$'
  ) then
    raise exception 'Informe um e-mail válido ou deixe o campo vazio.';
  end if;
  if char_length(coalesce(notes_value, '')) > 4000 then
    raise exception 'As observações devem ter no máximo 4.000 caracteres.';
  end if;

  -- Equivalent phone formats and repeated clicks share a transaction lock.
  -- Ordering all identity locks also avoids deadlocks when phone/email overlap.
  for lock_key in
    select distinct value from unnest(array[
      'request:' || p_request_id::text,
      'phone:' || p_organization_id::text || ':' || phone_key,
      case when email_value is not null then 'email:' || p_organization_id::text || ':' || email_value end
    ]) value where value is not null order by value
  loop
    perform pg_advisory_xact_lock(hashtextextended('broker-create-lead:' || lock_key, 0));
  end loop;

  select * into existing from public.crm_records where id = p_request_id for update;
  if found then
    if existing.organization_id = p_organization_id and existing.project_id = p_project_id
       and existing.created_by = actor and existing.broker_user_id = actor and existing.owner_user_id = actor
       and existing.record_status = 'aberta' and existing.source_channel = 'broker_manual'
       and existing.person_name = person_name_value
       and private.broker_lead_phone_key(existing.phone) = phone_key
       and nullif(lower(trim(existing.email)), '') is not distinct from email_value
       and nullif(trim(existing.notes), '') is not distinct from notes_value then
      return jsonb_build_object('id', existing.id, 'created', false, 'idempotent', true, 'duplicate', false);
    end if;
    raise exception '%', conflict_message using errcode = 'P0001';
  end if;

  -- Search within this organization, including the canonical contact identity.
  -- A conflict never changes an existing owner, contact, history or attribution.
  for matching in
    select record.* from public.crm_records record
    where record.organization_id = p_organization_id and (
      private.broker_lead_phone_key(record.phone) = phone_key
      or (email_value is not null and lower(trim(record.email)) = email_value)
      or exists (
        select 1 from public.contacts contact
        where contact.organization_id = p_organization_id and contact.id = record.contact_id
          and (private.broker_lead_phone_key(contact.phone) = phone_key
            or (email_value is not null and lower(trim(contact.email)) = email_value))
      )
      or exists (
        select 1 from public.crm_contact_identities identity
        where identity.organization_id = p_organization_id and identity.contact_id = record.contact_id
          and identity.active and (
            (identity.identity_type in ('phone', 'whatsapp') and private.broker_lead_phone_key(identity.normalized_value) = phone_key)
            or (identity.identity_type = 'email' and email_value is not null and lower(trim(identity.normalized_value)) = email_value)
          )
      )
    )
    order by record.id for update of record
  loop
    if matching.project_id is distinct from p_project_id or matching.record_status is distinct from 'aberta'
       or not private.broker_can_read_record(p_organization_id, matching.id)
       or not coalesce((matching.broker_user_id = actor
         or (matching.broker_user_id is null and matching.owner_user_id = actor)), false)
       or exists (
         select 1 from public.crm_lead_assignments assignment
         where assignment.organization_id = p_organization_id and assignment.crm_record_id = matching.id
           and assignment.assignment_role = 'corretor'
           and assignment.status in ('atribuida', 'aceita', 'em_atendimento')
           and assignment.assigned_user_id <> actor
       )
       or duplicate_id is not null then
      raise exception '%', conflict_message using errcode = 'P0001';
    end if;
    duplicate_id := matching.id;
  end loop;
  if duplicate_id is not null then
    return jsonb_build_object('id', duplicate_id, 'created', false, 'duplicate', true, 'idempotent', false);
  end if;

  select stage.* into stage_value
  from public.crm_pipelines pipeline
  cross join lateral (
    select candidate.* from public.crm_stages candidate
    where candidate.organization_id = p_organization_id and candidate.pipeline_id = pipeline.id
      and candidate.active and not candidate.is_won and not candidate.is_lost
    order by (candidate.code = 'novo') desc, candidate.position, candidate.id limit 1
  ) stage
  where pipeline.organization_id = p_organization_id and pipeline.active and pipeline.pipeline_type = 'vendas'
  order by pipeline.is_default desc, pipeline.created_at, pipeline.id limit 1;
  pipeline_value := stage_value.pipeline_id;
  if pipeline_value is null or stage_value.id is null then
    raise exception 'Não há um funil comercial ativo para o cadastro. Solicite apoio da gestão comercial.';
  end if;

  insert into public.crm_records (
    id, organization_id, person_name, phone, email, project_id,
    pipeline_id, stage_id, stage, record_status, source, source_channel,
    owner_user_id, broker_user_id, created_by, notes, probability,
    lead_score, temperature, priority, sla_due_at, stagnation_at
  ) values (
    p_request_id, p_organization_id, person_name_value, phone_value, email_value, p_project_id,
    pipeline_value, stage_value.id, stage_value.code, 'aberta', 'Corretor', 'broker_manual',
    actor, actor, actor, notes_value, stage_value.probability,
    45 + case when email_value is not null then 10 else 0 end, 'morno', 'normal',
    now() + make_interval(hours => greatest(stage_value.sla_hours, 1)), now()
  );
  insert into public.audit_logs(organization_id, user_id, action, entity, entity_id, new_data)
  values(p_organization_id, actor, 'broker_lead_created', 'crm_records', p_request_id::text,
    jsonb_build_object('project_id', p_project_id, 'broker_user_id', actor, 'source', 'Corretor',
      'source_channel', 'broker_manual', 'attendance', 'human'));
  return jsonb_build_object('id', p_request_id, 'created', true, 'duplicate', false, 'idempotent', false);
end
$function$;

revoke all on function private.create_broker_lead(uuid, uuid, text, text, uuid, text, text) from public, anon;
grant execute on function private.create_broker_lead(uuid, uuid, text, text, uuid, text, text) to authenticated;

create or replace function public.create_broker_lead(
  p_organization_id uuid,
  p_project_id uuid,
  p_person_name text,
  p_phone text,
  p_request_id uuid,
  p_email text default null,
  p_notes text default null
)
returns jsonb
language sql
security invoker
set search_path = ''
as $function$
  select private.create_broker_lead(p_organization_id, p_project_id, p_person_name,
    p_phone, p_request_id, p_email, p_notes)
$function$;

revoke all on function public.create_broker_lead(uuid, uuid, text, text, uuid, text, text) from public, anon;
grant execute on function public.create_broker_lead(uuid, uuid, text, text, uuid, text, text) to authenticated;

-- Registration starts human attendance. The existing queue remains unchanged
-- for every other ingress, including Meta and inbound WhatsApp handling.
CREATE OR REPLACE FUNCTION crm_private.enqueue_vitoria_after_crm_record_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare runtime_ready boolean:=false; was_inserted boolean:=false; created_job_id uuid;
begin
  if new.source_channel='broker_manual' then return new; end if;
  if coalesce(new.source_channel,'') in ('meta_lead_ads','whatsapp_inbound') or coalesce(new.source,'') ilike 'Meta Lead Ads%' then return new; end if; if new.record_status<>'aberta' then return new; end if;
  select (s.enabled and s.mode='shadow' and s.openai_api_key_vault_id is not null) into runtime_ready from crm_private.ai_runtime_settings s where s.organization_id=new.organization_id; if not coalesce(runtime_ready,false) then return new; end if;
  begin select q.job_id,q.inserted into created_job_id,was_inserted from public.enqueue_crm_ai_job(new.organization_id,new.id,new.contact_id,'lead_created','lead-created:'||new.id::text,'shadow') q; exception when others then raise warning 'CRM AI enqueue fail-open; crm_record=%, sqlstate=%',new.id,sqlstate; return new; end;
  if was_inserted then begin perform crm_private.dispatch_crm_ai_worker(); exception when others then raise warning 'CRM AI immediate dispatch fail-open; job=%, sqlstate=%',created_job_id,sqlstate; end; end if; return new;
end $function$;

comment on function public.create_broker_lead(uuid, uuid, text, text, uuid, text, text) is
  'Creates a human-attended lead for the authenticated broker in an active organization/project. Never reassigns existing records or exposes another broker''s lead.';

notify pgrst, 'reload schema';
