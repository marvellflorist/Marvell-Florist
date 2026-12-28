do $$
declare
  checkout text := 'public.create_bca_checkout(jsonb,jsonb,int,int,int,uuid,bytea)';
  manage text := 'public.admin_bca_order(text,uuid,jsonb,bytea)';
  mail_filter text := 'public.skip_empty_customer_mail()';
begin
  if has_function_privilege('anon', checkout, 'execute')
    or has_function_privilege('authenticated', checkout, 'execute')
    or not has_function_privilege('service_role', checkout, 'execute')
    or has_function_privilege('anon', manage, 'execute')
    or has_function_privilege('service_role', manage, 'execute')
    or not has_function_privilege('authenticated', manage, 'execute')
    or has_function_privilege('anon', mail_filter, 'execute')
    or has_function_privilege('authenticated', mail_filter, 'execute')
    or has_function_privilege('service_role', mail_filter, 'execute')
  then raise exception 'Unexpected BCA RPC access'; end if;
end;
$$;
