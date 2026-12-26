-- Only on a disposable database with all migrations applied. Uses simulated JWT claims.
begin;
set local plpgsql.check_asserts = on;
do $$
declare
  boss uuid := gen_random_uuid(); clerk uuid := gen_random_uuid();
  customer jsonb := jsonb_build_object('customer_name','Example','phone','08000000000','email','example@example.invalid',
    'delivery_method','delivery','delivery_address','Batam','delivery_date',current_date+1,'delivery_time_window','morning');
  flat jsonb := customer||'{"delivery_fee_final":true}';
  pickup jsonb := customer||'{"delivery_method":"pickup"}';
  one jsonb := '[{"sku":"TEST-01","quantity":1}]';
  made jsonb; placed uuid; other uuid; due timestamptz;
begin
  insert into auth.users(id,email) values(boss,'boss@example.invalid'),(clerk,'clerk@example.invalid');
  insert into public.staff_members(user_id,display_name,role,notify_paid_orders) values(boss,'Boss','owner',true),(clerk,'Clerk','store_admin',false);
  insert into public.products_commerce(sku,price_idr,stock_quantity) values('TEST-01',450000,5);

  -- A set fee gives a final total and an open payment window at once.
  made := public.create_bca_checkout(flat,one,20000,450000,60,gen_random_uuid(),gen_random_bytes(32));
  placed := (made->>'order_id')::uuid;
  assert (select total_idr=470000 and delivery_fee_idr=20000 and transfer_due_at>now()+interval '59 minutes'
    and delivery_review_until is null and payment_provider='bca_transfer' from public.orders where id=placed);
  -- A fee nobody confirmed is refused for estimates and for pickup.
  begin perform public.create_bca_checkout(customer||'{"delivery_low_idr":10000,"delivery_high_idr":20000}',one,15000,450000,30,gen_random_uuid(),gen_random_bytes(32));
    raise exception 'accepted'; exception when raise_exception then assert sqlerrm='UNCONFIRMED_FEE', sqlerrm; end;
  begin perform public.create_bca_checkout(pickup||'{"delivery_fee_final":true}',one,15000,450000,30,gen_random_uuid(),gen_random_bytes(32));
    raise exception 'accepted'; exception when raise_exception then assert sqlerrm='UNCONFIRMED_FEE', sqlerrm; end;
  begin perform public.create_bca_checkout(customer,one,0,450000,30,gen_random_uuid(),gen_random_bytes(32));
    raise exception 'accepted'; exception when raise_exception then assert sqlerrm='INVALID_ESTIMATE', sqlerrm; end;

  -- The shop and the customer are both told, once each.
  assert (select count(*)=1 from public.admin_notifications where order_id=placed and event_type='order_placed' and acknowledged_at is null);
  assert (select array_agg(o.recipient_kind order by o.recipient_kind)=array['customer','staff'] from public.notification_outbox o
    join public.admin_notifications n on n.id=o.notification_id where n.order_id=placed);
  -- The old site asks for the same mail and gets nothing; this one gets it once.
  assert (select count(*)=0 from public.claim_notification_outbox(null,25));
  assert (select count(*)=2 from public.claim_order_mail(null,25));
  assert (select count(*)=0 from public.claim_order_mail(null,25));
  -- An unpaid order is never escalated.
  update public.admin_notifications set created_at=now()-interval '20 days' where order_id=placed;
  assert public.enqueue_notification_escalations()=0;

  -- "I have paid" keeps the bouquet for a day, alerts the shop, and pays nothing.
  due := (public.report_payment(placed)->>'transfer_due_at')::timestamptz;
  assert due between now()+interval '23 hours' and now()+interval '25 hours';
  assert (select status='pending_payment' and payment_reported_at is not null and transfer_due_at=due from public.orders where id=placed);
  assert (select bool_and(expires_at=due) from public.inventory_reservations where order_id=placed);
  assert public.report_payment(placed)->>'changed'='false';
  assert (select count(*)=1 from public.admin_notifications where order_id=placed and event_type='payment_reported');
  assert public.expire_stale_reservations()=0;

  -- Confirming the transfer takes the stock and clears the waiting alerts.
  perform set_config('request.jwt.claims',jsonb_build_object('sub',boss,'aal','aal2')::text,true);
  perform public.admin_bca_order('verify',placed,'{"reference":"BANK000001","received_idr":470000,"method":"transfer"}');
  assert (select status='paid' and not needs_attention from public.orders where id=placed);
  assert (select stock_quantity=4 and reserved_quantity=0 from public.products_commerce where sku='TEST-01');
  assert not exists(select 1 from public.admin_notifications where order_id=placed and event_type<>'paid_order' and acknowledged_at is null);
  assert exists(select 1 from public.admin_notifications where order_id=placed and event_type='paid_order' and acknowledged_at is null);
  begin perform public.report_payment(placed); raise exception 'accepted';
    exception when raise_exception then assert sqlerrm='PAYMENT_NOT_OPEN', sqlerrm; end;

  -- An expired order cannot be revived from the customer's side.
  placed := (public.create_bca_checkout(pickup,one,0,450000,30,gen_random_uuid(),gen_random_bytes(32))->>'order_id')::uuid;
  update public.inventory_reservations set expires_at=now()-interval '1 minute' where order_id=placed;
  assert public.expire_stale_reservations()=1;
  begin perform public.report_payment(placed); raise exception 'accepted';
    exception when raise_exception then assert sqlerrm='PAYMENT_NOT_OPEN', sqlerrm; end;
  assert not exists(select 1 from public.admin_notifications where order_id=placed and acknowledged_at is null);

  -- Midtrans: the amount has to match, and the same payment counts once.
  placed := (public.create_bca_checkout(flat,one,20000,450000,60,gen_random_uuid(),gen_random_bytes(32))->>'order_id')::uuid;
  insert into public.midtrans_payments(order_id,provider_order,gross_idr,deadline) values(placed,'MV-A',470000,now()+interval '1 hour');
  begin perform public.settle_midtrans_payment('MV-A','trx-00000001','qris',469000); raise exception 'accepted';
    exception when raise_exception then assert sqlerrm='PAYMENT_MISMATCH', sqlerrm; end;
  begin perform public.settle_midtrans_payment('MV-B','trx-00000001','qris',470000); raise exception 'accepted';
    exception when raise_exception then assert sqlerrm='PAYMENT_NOT_FOUND', sqlerrm; end;
  assert public.settle_midtrans_payment('MV-A','trx-00000001','qris',470000)->>'changed'='true';
  assert (select status='paid' and payment_provider='midtrans' and payment_reference='trx-00000001' and not needs_attention from public.orders where id=placed);
  assert (select stock_quantity=3 and reserved_quantity=0 from public.products_commerce where sku='TEST-01');
  assert public.settle_midtrans_payment('MV-A','trx-00000001','qris',470000)->>'changed'='false';
  begin perform public.settle_midtrans_payment('MV-A','trx-00000002','qris',470000); raise exception 'accepted';
    exception when raise_exception then assert sqlerrm='PAYMENT_CONFLICT', sqlerrm; end;

  -- Paid by transfer and by Midtrans: kept, and flagged for a person.
  other := (public.create_bca_checkout(pickup,one,0,450000,60,gen_random_uuid(),gen_random_bytes(32))->>'order_id')::uuid;
  insert into public.midtrans_payments(order_id,provider_order,gross_idr,deadline) values(other,'MV-C',450000,now()+interval '1 hour');
  perform public.admin_bca_order('verify',other,'{"reference":"BANK000002","received_idr":450000}');
  assert public.settle_midtrans_payment('MV-C','trx-00000003','gopay',450000)->>'twice'='true';
  assert (select needs_attention and attention_reason='paid_twice' and payment_provider='bca_transfer' from public.orders where id=other);

  -- Products: the clerk needs permission, and only the owner starts a new one.
  assert public.admin_save_product('TEST-01','{"price_idr":500000,"stock_quantity":9,"purchasable":false}')->>'created'='false';
  assert (select price_idr=500000 and stock_quantity=9 and active and not purchasable from public.products_commerce where sku='TEST-01');
  begin perform public.admin_save_product('TEST-01','{"price_idr":500500}'); raise exception 'accepted';
    exception when raise_exception then assert sqlerrm='INVALID_PRODUCT', sqlerrm; end;
  begin perform public.admin_save_product('TEST-02','{"price_idr":500000}'); raise exception 'accepted';
    exception when raise_exception then assert sqlerrm='SKU_UNAVAILABLE', sqlerrm; end;
  assert public.admin_save_product('TEST-02','{"create":true,"price_idr":300000,"stock_quantity":2,"active":true,"purchasable":true}')->>'created'='true';
  assert (select count(*)=1 from public.audit_events where action='product.created');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',clerk,'aal','aal2')::text,true);
  begin perform public.admin_save_product('TEST-01','{"price_idr":1000}'); raise exception 'accepted';
    exception when raise_exception then assert sqlerrm='STAFF_ACCESS_DENIED', sqlerrm; end;
  update public.staff_members set can_manage_stock=true where user_id=clerk;
  perform public.admin_save_product('TEST-01','{"stock_quantity":4}');
  begin perform public.admin_save_product('TEST-03','{"create":true,"price_idr":300000}'); raise exception 'accepted';
    exception when raise_exception then assert sqlerrm='SKU_UNAVAILABLE', sqlerrm; end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',boss,'aal','aal1')::text,true);
  begin perform public.admin_save_product('TEST-01','{"stock_quantity":4}'); raise exception 'accepted';
    exception when raise_exception then assert sqlerrm='STAFF_ACCESS_DENIED', sqlerrm; end;
end;
$$;
rollback;
