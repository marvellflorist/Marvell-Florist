-- Five Skies: five fresh bouquets and their artificial versions at 80%.
--
-- Prices come from the shop. The stock numbers are a starting point only; the
-- admin owns both from here on, which is why nothing already saved is touched.
insert into public.products_commerce (sku, price_idr, stock_quantity, active, purchasable) values
  ('SB-01', 450000, 5, true, true),   -- Noon, fresh
  ('SB-02', 450000, 5, true, true),   -- Dawn, fresh
  ('SB-03', 500000, 5, true, true),   -- Morning, fresh
  ('SB-04', 600000, 5, true, true),   -- Dusk, fresh
  ('SB-05', 550000, 5, true, true),   -- Evening, fresh
  ('SB-11', 360000, 10, true, true),  -- Noon, artificial
  ('SB-12', 360000, 10, true, true),  -- Dawn, artificial
  ('SB-13', 400000, 10, true, true),  -- Morning, artificial
  ('SB-14', 480000, 10, true, true),  -- Dusk, artificial
  ('SB-15', 440000, 10, true, true)   -- Evening, artificial
on conflict (sku) do nothing;
