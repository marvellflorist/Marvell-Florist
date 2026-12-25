-- Only on a disposable database with all migrations applied. Uses simulated JWT claims.
begin;
set local plpgsql.check_asserts = on;
do $$
declare
  actor uuid := gen_random_uuid();
  request_id uuid := gen_random_uuid();
  invoice jsonb := jsonb_build_object('channel','whatsapp','customer_name','Example',
    'phone','08000000000','description','Custom bouquet','subtotal_idr',850000,
    'delivery_fee_idr',0,'delivery_method','pickup','delivery_date',current_date+1,
    'delivery_time_window','morning');
  proof jsonb := '{"reference":"TEST-12345","received_idr":850000}';
  customer jsonb := invoice || '{"email":"example@example.invalid"}'::jsonb;
  items jsonb := '[{"sku":"TEST-BCA","quantity":1}]';
  bespoke uuid; web uuid; original bytea := gen_random_bytes(32);
begin
  insert into auth.users(id,email) values(actor,actor::text||'@example.invalid');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'aal','aal2')::text,true);
  begin
    perform public.admin_bca_order('create',gen_random_uuid(),invoice,original);
    raise exception 'non-staff user accepted';
  exception when raise_exception then if sqlerrm <> 'STAFF_ACCESS_DENIED' then raise; end if; end;
  insert into public.staff_members(user_id,display_name,role) values(actor,'Test','store_admin');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'aal','aal1')::text,true);
  begin
    perform public.admin_bca_order('create',gen_random_uuid(),invoice,original);
    raise exception 'AAL1 accepted';
  exception when raise_exception then if sqlerrm <> 'STAFF_ACCESS_DENIED' then raise; end if; end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'aal','aal2')::text,true);
  bespoke := (public.admin_bca_order('create',gen_random_uuid(),invoice,original)->>'id')::uuid;
  perform public.admin_bca_order('replace_link',bespoke,'{}',gen_random_bytes(32));
  assert (select revoked_at is not null from public.guest_receipt_tokens where token_hash=original);
  begin
    perform public.admin_bca_order('verify',bespoke,proof);
    raise exception 'store_admin confirmed funds';
  exception when raise_exception then if sqlerrm <> 'PAYMENT_REVIEW_REQUIRED' then raise; end if; end;
  update public.staff_members set role='owner' where user_id=actor;
  begin
    perform public.admin_bca_order('verify',bespoke,proof||'{"received_idr":1}'::jsonb);
    raise exception 'underpayment accepted';
  exception when raise_exception then if sqlerrm <> 'PAYMENT_REVIEW_REQUIRED' then raise; end if; end;
  perform public.admin_bca_order('verify',bespoke,proof||'{"method":"qris"}');
  assert (select bca_method='qris' and bca_net_idr is null from public.orders where id=bespoke);
  begin
    perform public.admin_bca_order('settle_qris',bespoke,'{"reference":"WRONG123","gross_idr":850000,"net_idr":845000}');
    raise exception 'wrong settlement matched';
  exception when raise_exception then if sqlerrm <> 'SETTLEMENT_REVIEW_REQUIRED' then raise; end if; end;
  perform public.admin_bca_order('settle_qris',bespoke,'{"reference":"TEST12345","gross_idr":850000,"net_idr":845000}');
  assert (select bca_net_idr=845000 and bca_reconciled_at is not null from public.orders where id=bespoke);
  begin
    perform public.admin_bca_order('settle_qris',bespoke,'{"reference":"TEST12345","gross_idr":850000,"net_idr":845000}');
    raise exception 'double settlement';
  exception when raise_exception then if sqlerrm <> 'SETTLEMENT_REVIEW_REQUIRED' then raise; end if; end;
  assert (select status='paid' and email='' from public.orders where id=bespoke);
  assert not exists(select 1 from public.notification_outbox x join public.admin_notifications n
    on n.id=x.notification_id where n.order_id=bespoke and x.recipient_kind='customer');
  insert into public.products_commerce(sku,price_idr,stock_quantity) values('TEST-BCA',850000,4);
  web := (public.create_bca_checkout(customer,items,0,850000,30,request_id,gen_random_bytes(32))->>'order_id')::uuid;
  begin
    perform public.create_bca_checkout(customer,items,0,850000,30,request_id,gen_random_bytes(32));
    raise exception 'duplicate checkout';
  exception when unique_violation then null; end;
  assert (select reserved_quantity=1 from public.products_commerce where sku='TEST-BCA');
  begin
    perform public.admin_bca_order('verify',web,proof||'{"reference":"test 12345"}'::jsonb);
    raise exception 'duplicate credit';
  exception when unique_violation then null; end;
  assert (select status='pending_payment' and transfer_due_at>now() from public.orders where id=web);
  perform public.admin_bca_order('verify',web,proof||'{"reference":"TEST12346"}'::jsonb);
  assert (select status='paid' and payment_reference='TEST12346' from public.orders where id=web);
  assert (select stock_quantity=3 and reserved_quantity=0 from public.products_commerce where sku='TEST-BCA');
  web := (public.create_bca_checkout(customer,items,0,850000,30,gen_random_uuid(),gen_random_bytes(32))->>'order_id')::uuid;
  perform public.admin_bca_order('cancel',web,'{}');
  assert (select stock_quantity=3 and reserved_quantity=0 from public.products_commerce where sku='TEST-BCA');
  web := (public.create_bca_checkout(customer,items,0,850000,30,gen_random_uuid(),gen_random_bytes(32))->>'order_id')::uuid;
  update public.inventory_reservations set expires_at=now()-interval '1 minute' where order_id=web;
  update public.orders set transfer_due_at=now()-interval '1 minute' where id=web;
  perform public.admin_bca_order('verify',web,proof||'{"reference":"TEST12347"}'::jsonb);
  assert (select status='paid' and stock_exception and needs_attention from public.orders where id=web);
  assert (select stock_quantity=3 and reserved_quantity=0 from public.products_commerce where sku='TEST-BCA');
  begin
    perform public.admin_bca_order('verify',web,proof||'{"reference":"TEST12348"}'::jsonb);
    raise exception 'repeat payment accepted';
  exception when raise_exception then if sqlerrm <> 'PAYMENT_REVIEW_REQUIRED' then raise; end if; end;
  customer := customer || '{"delivery_method":"delivery","delivery_address":"Test street","delivery_low_idr":10000,"delivery_high_idr":20000}'::jsonb;
  web := (public.create_bca_checkout(customer,items,0,850000,30,gen_random_uuid(),gen_random_bytes(32))->>'order_id')::uuid;
  assert (select transfer_due_at is null and delivery_review_until>now() from public.orders where id=web);
  begin
    perform public.admin_bca_order('verify',web,proof||'{"reference":"TEST12349"}'::jsonb);
    raise exception 'unconfirmed fee accepted';
  exception when raise_exception then if sqlerrm <> 'DELIVERY_REVIEW_REQUIRED' then raise; end if; end;
  begin
    perform public.admin_bca_order('confirm_fee',web,'{"delivery_fee_idr":25000}');
    raise exception 'unapproved surcharge';
  exception when raise_exception then if sqlerrm <> 'DELIVERY_REVIEW_REQUIRED' then raise; end if; end;
  update public.staff_members set role='store_admin' where user_id=actor;
  begin
    perform public.admin_bca_order('confirm_fee',web,'{"delivery_fee_idr":15000,"courier_provider":"maxim","courier_quote_idr":25000,"half_price":true}');
    raise exception 'non-owner subsidy';
  exception when raise_exception then if sqlerrm <> 'INVALID_COURIER_QUOTE' then raise; end if; end;
  update public.staff_members set role='owner' where user_id=actor;
  perform public.admin_bca_order('confirm_fee',web,'{"delivery_fee_idr":15000,"courier_provider":"maxim","courier_quote_idr":25000,"half_price":true}');
  assert (select courier_quote_idr=25000 and delivery_fee_idr=15000 from public.orders where id=web);
  assert (select total_idr=865000 and transfer_due_at=now()+interval '30 minutes' from public.orders where id=web);
  assert (select expires_at=now()+interval '30 minutes' from public.inventory_reservations where order_id=web);
  begin
    perform public.admin_bca_order('confirm_fee',web,'{"delivery_fee_idr":10000}');
    raise exception 'changed a confirmed fee';
  exception when raise_exception then if sqlerrm <> 'DELIVERY_REVIEW_REQUIRED' then raise; end if; end;
  update public.staff_members set role='owner' where user_id=actor;
  perform public.admin_bca_order('verify',web,'{"received_idr":865000,"reference":"TEST12349"}');
  assert (select status='paid' from public.orders where id=web);
  web := (public.create_bca_checkout(customer,items,0,850000,30,gen_random_uuid(),gen_random_bytes(32))->>'order_id')::uuid;
  update public.orders set delivery_review_until=now()-interval '1 minute' where id=web;
  begin
    perform public.admin_bca_order('confirm_fee',web,'{"delivery_fee_idr":10000}');
    raise exception 'expired quote accepted';
  exception when raise_exception then if sqlerrm <> 'DELIVERY_REVIEW_REQUIRED' then raise; end if; end;
  -- The order subtotal is authoritative, including for WhatsApp.
  invoice := invoice || '{"delivery_method":"delivery","delivery_address":"Test street","courier_provider":"gosend","courier_quote_idr":16000,"gosend_offer":true,"subtotal_idr":500000}';
  begin
    perform public.admin_bca_order('create',gen_random_uuid(),invoice||'{"subtotal_idr":499999}',gen_random_bytes(32));
    raise exception 'below-threshold promo';
  exception when raise_exception then if sqlerrm <> 'INVALID_COURIER_QUOTE' then raise; end if; end;
  begin
    perform public.admin_bca_order('create',gen_random_uuid(),invoice||'{"half_price":true}',gen_random_bytes(32));
    raise exception 'stacked promo';
  exception when raise_exception then if sqlerrm <> 'INVALID_COURIER_QUOTE' then raise; end if; end;
  update public.staff_members set role='store_admin' where user_id=actor;
  begin
    perform public.admin_bca_order('create',gen_random_uuid(),invoice,gen_random_bytes(32));
    raise exception 'staff granted GoSend promo';
  exception when raise_exception then if sqlerrm <> 'INVALID_COURIER_QUOTE' then raise; end if; end;
  update public.staff_members set role='owner' where user_id=actor;
  bespoke := (public.admin_bca_order('create',gen_random_uuid(),invoice,gen_random_bytes(32))->>'id')::uuid;
  assert (select gosend_offer and total_idr=500000 and courier_quote_idr=16000 and delivery_fee_idr=0 from public.orders where id=bespoke);
  web := (public.create_bca_checkout(customer,items,0,850000,30,gen_random_uuid(),gen_random_bytes(32))->>'order_id')::uuid;
  perform public.admin_bca_order('confirm_fee',web,'{"delivery_fee_idr":15000,"courier_provider":"gosend","courier_quote_idr":35000,"gosend_offer":true}');
  assert (select gosend_offer and total_idr=865000 and delivery_fee_idr=15000 from public.orders where id=web);
end;
$$;
rollback;
