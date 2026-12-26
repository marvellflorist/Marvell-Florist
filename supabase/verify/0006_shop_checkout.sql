-- Read-only. Raises if any role can reach more than it should.
do $$
declare bad text;
begin
  with expected(signature, auth_exec, service_exec) as (values
    ('public.create_bca_checkout(jsonb,jsonb,int,int,int,uuid,bytea)', false, true),
    ('public.notify_order(uuid,text,boolean)', false, false),
    ('public.order_placed_notice()', false, false),
    ('public.close_unpaid_notices()', false, false),
    ('public.report_payment(uuid)', false, true),
    ('public.enqueue_notification_escalations()', false, true),
    ('public.admin_save_product(text,jsonb)', true, false),
    ('public.settle_midtrans_payment(text,text,text,int)', false, true),
    ('public.claim_order_mail(uuid,integer)', false, true),
    ('public.claim_notification_outbox(uuid,integer)', false, true)
  )
  select string_agg(signature, E'\n') into bad from expected
  where has_function_privilege('anon', signature, 'execute')
     or has_function_privilege('authenticated', signature, 'execute') <> auth_exec
     or has_function_privilege('service_role', signature, 'execute') <> service_exec;
  if bad is not null then raise exception 'Unexpected access: %', bad; end if;

  if not (select relrowsecurity from pg_class where oid='public.midtrans_payments'::regclass)
    or has_table_privilege('anon','public.midtrans_payments','select')
    or has_table_privilege('authenticated','public.midtrans_payments','select')
    or has_table_privilege('service_role','public.midtrans_payments','delete')
  then raise exception 'Unexpected access to midtrans_payments'; end if;

  if pg_get_functiondef('public.claim_notification_outbox(uuid,integer)'::regprocedure) ~ 'update'
  then raise exception 'The old site can still take order emails'; end if;
end;
$$;
