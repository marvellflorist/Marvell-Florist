-- Apply after 0014. No bank credentials or beneficiary details are stored here.
begin;
set local lock_timeout = '3s';
-- pgcrypto lives in extensions on hosted projects and public on local installs.
alter function public.generate_order_number() set search_path = pg_catalog, extensions, public, pg_temp;
alter function public.set_updated_at() set search_path = pg_catalog, pg_temp;
alter table public.orders
  add column sales_channel text not null default 'website'
    check (sales_channel in ('website','whatsapp','instagram','store')),
  add column transfer_due_at timestamptz,
  add column checkout_request_id uuid unique;
create unique index bca_reference_once on public.orders(payment_reference)
  where payment_provider='bca_transfer' and payment_reference is not null;
create index bca_inbox on public.orders(status,created_at desc)
  where payment_provider='bca_transfer';

-- Reserve stock, save the quoted amount and issue access in one transaction.
create or replace function public.create_bca_checkout(p_customer jsonb,p_items jsonb,
  p_delivery_fee_idr int,p_expected_subtotal_idr int,p_reservation_minutes int,
  p_request uuid,p_hash bytea) returns jsonb language plpgsql security definer
  set search_path=pg_catalog,public,pg_temp as $$
declare result jsonb;
begin
  if p_request is null or octet_length(p_hash) is distinct from 32
    or coalesce(p_expected_subtotal_idr,0)<=0 then raise exception 'INVALID_CHECKOUT'; end if;
  result := public.create_order_with_reservations(p_customer,p_items,p_delivery_fee_idr,
    p_expected_subtotal_idr,p_reservation_minutes);
  update public.orders set payment_provider='bca_transfer',payment_status='pending',
    transfer_due_at=(result->>'expires_at')::timestamptz,checkout_request_id=p_request
    where id=(result->>'order_id')::uuid;
  insert into public.guest_receipt_tokens(order_id,token_hash,expires_at)
    values ((result->>'order_id')::uuid,p_hash,now()+interval '30 days');
  return result;
end;
$$;
revoke all on function public.create_bca_checkout(jsonb,jsonb,int,int,int,uuid,bytea)
  from public,anon,authenticated;
grant execute on function public.create_bca_checkout(jsonb,jsonb,int,int,int,uuid,bytea) to service_role;

-- A bespoke order is one quoted arrangement or package, with no catalogue stock.
-- The API checks the staff session and the RPC independently checks its signed JWT.
create or replace function public.admin_bca_order(p_action text,p_id uuid,p_data jsonb,p_hash bytea default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare
  actor uuid:=auth.uid(); staff_role text; ord public.orders%rowtype;
  amount int; fee int; bank_ref text; event_name text;
begin
  select role into staff_role from public.staff_members where user_id=actor and active for share;
  if staff_role is null or staff_role not in ('owner','store_admin')
    or (auth.jwt()->>'aal') is distinct from 'aal2' then raise exception 'STAFF_ACCESS_DENIED'; end if;
  if p_action='create' then
    amount:=(p_data->>'subtotal_idr')::int;
    fee:=(p_data->>'delivery_fee_idr')::int;
    if p_id is null or coalesce(amount,0)<=0 or coalesce(fee,-1)<0
      or coalesce(p_data->>'channel','') not in ('whatsapp','instagram','store')
      or coalesce(p_data->>'delivery_time_window','') not in ('morning','afternoon')
      or coalesce(length(trim(p_data->>'description')),0) not between 1 and 180
      or coalesce(length(trim(p_data->>'customer_name')),0) not between 1 and 120
      or coalesce(length(trim(p_data->>'phone')),0) not between 7 and 25
      or (p_data->>'delivery_date')::date is null
      or (p_data->>'delivery_method'='pickup' and fee<>0)
      then raise exception 'INVALID_INVOICE'; end if;
    insert into public.orders(public_order_number,customer_name,phone,email,delivery_method,
      delivery_date,delivery_time_window,delivery_address,recipient_name,recipient_phone,
      card_message,order_notes,subtotal_idr,delivery_fee_idr,total_idr,payment_provider,
      payment_status,sales_channel,transfer_due_at,checkout_request_id)
    values (public.generate_order_number(),p_data->>'customer_name',p_data->>'phone',
      coalesce(p_data->>'email',''),p_data->>'delivery_method',(p_data->>'delivery_date')::date,
      p_data->>'delivery_time_window',p_data->>'delivery_address',p_data->>'recipient_name',
      p_data->>'recipient_phone',p_data->>'card_message',p_data->>'order_notes',
      amount,fee,amount+fee,'bca_transfer','pending',p_data->>'channel',now()+interval '24 hours',p_id)
      returning * into ord;
    insert into public.order_items(order_id,sku,product_name_snapshot,quantity,unit_price_idr,line_total_idr)
      values(ord.id,'CUSTOM',p_data->>'description',1,amount,amount);
  else
    select * into ord from public.orders where id=p_id and payment_provider='bca_transfer' for update;
    if not found then raise exception 'ORDER_NOT_FOUND'; end if;
  end if;
  if p_action in ('create','replace_link') then
    if octet_length(p_hash) is distinct from 32 then raise exception 'INVALID_LINK'; end if;
    update public.guest_receipt_tokens set revoked_at=now()
      where order_id=ord.id and revoked_at is null;
    insert into public.guest_receipt_tokens(order_id,token_hash,expires_at)
      values(ord.id,p_hash,now()+interval '30 days');
  elsif p_action='verify' then
    bank_ref:=upper(regexp_replace(coalesce(p_data->>'reference',''),'[[:space:]-]','','g'));
    if staff_role<>'owner' or bank_ref !~ '^[A-Z0-9]{6,64}$'
      or (p_data->>'received_idr')::int is distinct from ord.total_idr
      or ord.status not in ('pending_payment','expired')
      then raise exception 'PAYMENT_REVIEW_REQUIRED'; end if;
    if ord.sales_channel='website' then
      perform public.commit_order_payment(ord.public_order_number,'settlement',bank_ref);
    else
      update public.orders set status='paid',payment_status='settlement',paid_at=now(),
        payment_reference=bank_ref,needs_attention=transfer_due_at<=now(),
        attention_reason=case when transfer_due_at<=now() then 'late_custom_transfer' end
        where id=ord.id;
    end if;
  elsif p_action='cancel' and ord.status='pending_payment' then
    perform public.release_order_reservations(ord.public_order_number,'cancelled','cancel');
  else raise exception 'INVALID_ACTION'; end if;
  event_name:='bca_'||p_action;
  insert into public.order_status_events(order_id,actor_user_id,event_type,from_state,to_state)
    select id,actor,event_name,ord.status::text,status::text from public.orders where id=ord.id;
  insert into public.audit_events(actor_user_id,action,object_type,object_id,after_state)
    values(actor,event_name,'order',ord.id,jsonb_build_object('total_idr',ord.total_idr,'channel',ord.sales_channel));
  return jsonb_build_object('order_number',ord.public_order_number,'id',ord.id);
end;
$$;
revoke all on function public.admin_bca_order(text,uuid,jsonb,bytea) from public,anon,authenticated,service_role;
grant execute on function public.admin_bca_order(text,uuid,jsonb,bytea) to authenticated;
-- Phone-only orders receive their receipt through the private link.
create or replace function public.skip_empty_customer_mail() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
  if new.recipient_kind='customer' and exists (
    select 1 from public.admin_notifications n join public.orders o on o.id=n.order_id
    where n.id=new.notification_id and o.email='' and o.payment_provider='bca_transfer'
  ) then return null; end if;
  return new;
end;
$$;
revoke all on function public.skip_empty_customer_mail() from public,anon,authenticated,service_role;
create trigger suppress_phone_only_email before insert on public.notification_outbox
  for each row execute function public.skip_empty_customer_mail();
commit;
