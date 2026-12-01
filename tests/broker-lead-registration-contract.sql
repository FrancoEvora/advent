-- Read-only deployment checks: catalog metadata and pure phone normalization.
-- Safe to run on the hosted project after applying the migration.
do $test$
declare
  public_rpc oid := 'public.create_broker_lead(uuid,uuid,text,text,uuid,text,text)'::regprocedure;
  private_rpc oid := 'private.create_broker_lead(uuid,uuid,text,text,uuid,text,text)'::regprocedure;
begin
  assert not (select prosecdef from pg_proc where oid=public_rpc),'Public broker lead RPC must be security invoker';
  assert (select prosecdef from pg_proc where oid=private_rpc),'Private broker lead implementation must be security definer';
  assert not has_function_privilege('anon',public_rpc,'execute') and not has_function_privilege('anon',private_rpc,'execute'),'Anonymous access to broker registration';
  assert has_function_privilege('authenticated',public_rpc,'execute') and has_function_privilege('authenticated',private_rpc,'execute'),'Authenticated broker RPC execution is unavailable';
  assert (select relrowsecurity from pg_class where oid='public.crm_records'::regclass),'CRM RLS must remain enabled';
  assert exists(select 1 from pg_policy where polrelid='public.crm_records'::regclass and polname='broker_scope_boundary' and not polpermissive),'Broker boundary policy is missing';
  assert private.broker_lead_phone_key('(62) 99999-0010')=private.broker_lead_phone_key('+55 62 9999-0010'),'Brazilian mobile variants differ';
  assert private.broker_lead_phone_key('062999990010')=private.broker_lead_phone_key('005562999990010'),'Trunk/international normalization differs';
  assert private.broker_lead_phone_key('invalid') is null,'Invalid phone unexpectedly produced an identity';
end $test$;
