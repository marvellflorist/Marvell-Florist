-- Never present a delivery estimate as the amount due. On confirmation, the
-- same order and guest token become an invoice with a fresh payment window.
begin;
set local lock_timeout = '3s';
alter table public.orders
  add column delivery_low_idr integer,
  add column delivery_high_idr integer,
  add column delivery_review_until timestamptz,
  add column delivery_confirmed_at timestamptz,
  add constraint valid_delivery_estimate check (
    (delivery_low_idr is null and delivery_high_idr is null
      and delivery_review_until is null and delivery_confirmed_at is null)
    or (delivery_low_idr is not null and delivery_high_idr is not null
      and delivery_low_idr >= 0 and delivery_high_idr between delivery_low_idr and 99999999
      and delivery_method='delivery' and sales_channel='website'
      and delivery_review_until is not null
      and ((delivery_confirmed_at is null and transfer_due_at is null and status <> 'paid')
        or (delivery_confirmed_at is not null and transfer_due_at is not null)))
  );

-- Reserve stock, save the quoted amount and issue access in one transaction.
create or replace function public.create_bca_checkout(p_customer jsonb,p_items jsonb,
  p_delivery_fee_idr int,p_expected_subtotal_idr int,p_reservation_minutes int,
  p_request uuid,p_hash bytea) returns jsonb language plpgsql security definer
  set search_path=pg_catalog,public,pg_temp as $$
declare
  result jsonb;
  delivery boolean := coalesce(p_customer->>'delivery_method','pickup')='delivery';
  low_fee int; high_fee int;
begin
  if p_request is null or octet_length(p_hash) is distinct from 32
    or coalesce(p_expected_subtotal_idr,0)<=0 then raise exception 'INVALID_CHECKOUT'; end if;
  if p_delivery_fee_idr is distinct from 0 then raise exception 'UNCONFIRMED_FEE'; end if;
  if delivery then
    low_fee := (p_customer->>'delivery_low_idr')::int;
    high_fee := (p_customer->>'delivery_high_idr')::int;
    if low_fee is null or high_fee is null or low_fee < 0 or high_fee not between low_fee and 99999999
      then raise exception 'INVALID_ESTIMATE'; end if;
  end if;
  result := public.create_order_with_reservations(p_customer,p_items,p_delivery_fee_idr,
    p_expected_subtotal_idr,p_reservation_minutes);
  update public.orders set payment_provider='bca_transfer',payment_status='pending',
    delivery_low_idr=low_fee,delivery_high_idr=high_fee,
    delivery_review_until=case when delivery then (result->>'expires_at')::timestamptz end,
    transfer_due_at=case when not delivery then (result->>'expires_at')::timestamptz end,
    checkout_request_id=p_request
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
  elsif p_action='confirm_fee' then
    fee:=(p_data->>'delivery_fee_idr')::int;
    if ord.status<>'pending_payment' or ord.delivery_review_until is null
      or ord.delivery_review_until <= clock_timestamp() or ord.delivery_confirmed_at is not null
      or fee is null or fee not between 0 and 99999999
      or (fee>ord.delivery_high_idr and (p_data->>'customer_agreed') is distinct from 'true')
      then raise exception 'DELIVERY_REVIEW_REQUIRED'; end if;
    if not exists(select 1 from public.inventory_reservations where order_id=ord.id and status='held')
      or exists(select 1 from public.inventory_reservations where order_id=ord.id
          and (status<>'held' or expires_at<=clock_timestamp()))
      then raise exception 'HOLD_EXPIRED'; end if;
    update public.orders set delivery_fee_idr=fee, total_idr=subtotal_idr+fee,
      delivery_confirmed_at=now(), transfer_due_at=now()+interval '30 minutes'
      where id=ord.id returning * into ord;
    update public.inventory_reservations set expires_at=ord.transfer_due_at
      where order_id=ord.id and status='held';
  elsif p_action='verify' then
    if ord.delivery_review_until is not null and ord.delivery_confirmed_at is null
      then raise exception 'DELIVERY_REVIEW_REQUIRED'; end if;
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
    values(actor,event_name,'order',ord.id,jsonb_build_object('total_idr',ord.total_idr,'channel',ord.sales_channel,
      'delivery_fee_idr',ord.delivery_fee_idr,'above_estimate_agreed',
      p_action='confirm_fee' and ord.delivery_fee_idr>ord.delivery_high_idr));
  return jsonb_build_object('order_number',ord.public_order_number,'id',ord.id);
end;
$$;
revoke all on function public.admin_bca_order(text,uuid,jsonb,bytea) from public,anon,authenticated,service_role;
grant execute on function public.admin_bca_order(text,uuid,jsonb,bytea) to authenticated;
commit;
