-- Offer is selected per invoice by an owner. No change to existing quotes.
begin;
set local lock_timeout='3s';
alter table public.orders
  add column gosend_offer boolean not null default false,
  drop constraint valid_courier_quote,
  add constraint valid_courier_quote check (
    (courier_provider is null and courier_quote_idr is null and not gosend_offer) or
    (courier_provider is not null and courier_provider in ('gosend','maxim','other')
     and delivery_method='delivery' and courier_quote_idr is not null
     and courier_quote_idr between greatest(1,delivery_fee_idr) and 99999999
     and ((not gosend_offer and courier_quote_idr-delivery_fee_idr <= least(10000,courier_quote_idr/2))
       or (gosend_offer and courier_provider='gosend' and subtotal_idr>=500000
         and delivery_fee_idr=greatest(0,courier_quote_idr-20000)))));

create or replace function public.admin_bca_order(p_action text,p_id uuid,p_data jsonb,p_hash bytea default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare
  actor uuid:=auth.uid(); staff_role text; ord public.orders%rowtype;
  method text; net int; quote int; courier text; subsidy int;
  offer boolean:=coalesce(p_data->>'gosend_offer'='true',false);
  amount int; fee int; bank_ref text; event_name text;
begin
  select role into staff_role from public.staff_members where user_id=actor and active for share;
  if staff_role is null or staff_role not in ('owner','store_admin')
    or (auth.jwt()->>'aal') is distinct from 'aal2' then raise exception 'STAFF_ACCESS_DENIED'; end if;
  if offer and (p_action not in ('create','confirm_fee') or staff_role<>'owner'
     or p_data->>'courier_provider' is distinct from 'gosend' or p_data->>'half_price'='true')
    then raise exception 'INVALID_COURIER_QUOTE'; end if;
  if p_action in ('create','confirm_fee') and p_data->>'courier_provider' is not null then
    courier := p_data->>'courier_provider';
    quote := (p_data->>'courier_quote_idr')::int;
    subsidy := case when offer then least(20000,quote) when p_data->>'half_price'='true' then least(10000,quote/2) else 0 end;
    if courier not in ('maxim','gosend','other') or quote is null or quote not between 1 and 99999999
      or (subsidy>0 and staff_role<>'owner')
      or (p_data->>'delivery_fee_idr')::int is distinct from quote-subsidy
      then raise exception 'INVALID_COURIER_QUOTE'; end if;
  end if;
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
  -- Check the actual merchandise subtotal, never a client-calculated threshold.
  if offer and (ord.subtotal_idr<500000 or ord.delivery_method<>'delivery')
    then raise exception 'INVALID_COURIER_QUOTE'; end if;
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
    method:=coalesce(p_data->>'method','transfer');
    if method not in ('transfer','qris') or (method='qris' and ord.total_idr>10000000)
      then raise exception 'PAYMENT_REVIEW_REQUIRED'; end if;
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
    update public.orders set bca_method=method,
      bca_net_idr=case when method='transfer' then total_idr end,
      bca_reconciled_at=case when method='transfer' then now() end
      where id=ord.id and status='paid';
    if not found then raise exception 'PAYMENT_REVIEW_REQUIRED'; end if;
  elsif p_action='settle_qris' then
    net:=(p_data->>'net_idr')::int;
    if staff_role<>'owner' or ord.status<>'paid' or ord.bca_method is distinct from 'qris'
      or ord.bca_net_idr is not null or net is null or net not between 1 and ord.total_idr
      or (p_data->>'gross_idr')::int is distinct from ord.total_idr
      or upper(regexp_replace(coalesce(p_data->>'reference',''),'[[:space:]-]','','g'))
        is distinct from ord.payment_reference
      then raise exception 'SETTLEMENT_REVIEW_REQUIRED'; end if;
    update public.orders set bca_net_idr=net,bca_reconciled_at=now() where id=ord.id;
  elsif p_action='cancel' and ord.status='pending_payment' then
    perform public.release_order_reservations(ord.public_order_number,'cancelled','cancel');
  else raise exception 'INVALID_ACTION'; end if;
  if courier is not null then
    update public.orders set courier_provider=courier,courier_quote_idr=quote,gosend_offer=offer where id=ord.id;
  end if;
  event_name:='bca_'||p_action;
  insert into public.order_status_events(order_id,actor_user_id,event_type,from_state,to_state)
    select id,actor,event_name,ord.status::text,status::text from public.orders where id=ord.id;
  insert into public.audit_events(actor_user_id,action,object_type,object_id,after_state)
    values(actor,event_name,'order',ord.id,jsonb_build_object('total_idr',ord.total_idr,'channel',ord.sales_channel,
      'delivery_fee_idr',ord.delivery_fee_idr,'method',method,'net_idr',net,
      'gosend_offer',offer,'courier',courier,'quote_idr',quote,'subsidy_idr',subsidy,'above_estimate_agreed',
      p_action='confirm_fee' and ord.delivery_fee_idr>ord.delivery_high_idr));
  return jsonb_build_object('order_number',ord.public_order_number,'id',ord.id);
end;
$$;
revoke all on function public.admin_bca_order(text,uuid,jsonb,bytea) from public,anon,authenticated,service_role;
grant execute on function public.admin_bca_order(text,uuid,jsonb,bytea) to authenticated;
commit;
