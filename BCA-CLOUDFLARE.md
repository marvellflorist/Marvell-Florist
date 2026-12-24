# Marvell Florist rollout

## Payment operations

Online payment is disabled by default. This is a manual incoming bank transfer. There is no BCA API connection or automatic confirmation. Never collect a PIN, OTP, password or card number. Never accept screenshots as settlement.

- The website reserves live inventory when it issues an invoice. The default hold is 30 minutes. Check that the shop can review incoming transfers promptly. A late payment may require a stock check.
- Open **Pembayaran** to create a custom WhatsApp, Instagram or walk-in quote. Agree on the arrangement, price, delivery cost and availability first. A custom package has a 24-hour payment window and does not adjust catalogue stock. Keep sensitive details out of the package description. Verify any email address before entering it for a customer.
- Copy the link into the buyer's private chat. Anyone with the link can view that order summary for 30 days. Verify the original buyer before replacing a lost link. Replacement revokes all prior guest links for that order. Email recovery also depends on working transactional mail. No WhatsApp messages are read or sent automatically.
- Only an active owner with two-factor authentication can confirm payment. Open the company's bank ledger independently. Match payer, amount, order number and the bank's unique transaction reference. Enter the actual credit and bank reference. If a unique reference is unavailable, the amount differs, or the payment is ambiguous, stop and reconcile with the bank. Never invent a reference. Handle refunds through the bank separately.
- Refresh the private link to see the paid receipt and workroom status. Print or save the receipt from the browser. It is an order receipt, with no claim to be a tax invoice. Resolve late payments before preparing flowers.

## Release checklist

1. Use a full checkout with media and Node 22. Run the commands below. The two large legacy PNG files and backup images are excluded from static assets. Check images on mobile before switching DNS. The deployed directories contain only public files. The existing functions directory is still shared source code. Decap / Netlify Identity and iPaymu are excluded from Workers. Use reviewed Git edits for catalogue content during migration.
2. Back up the target database, confirm migrations through 0014, and test 0015 in an isolated copy. Apply supabase/migrations/0015_bca_orders.sql once, then run supabase/verify/0005_bca.sql. Run tests/bca-flow.sql only in a disposable test database. Confirm stock and prices match the catalogue. Confirm an active owner can sign in with MFA.
3. Prepare separate Cloudflare Workers using the two Wrangler configs. Keep workers.dev and preview URLs off. Choose staging hostnames under a controlled domain. Add custom domains in Cloudflare when ready. The configs do not change DNS. Keep staging on an isolated database and disable duplicate cron jobs during cutover. Preserve MX, SPF, DKIM, DMARC and verification records if moving DNS. Check free-plan request, asset, CPU and scheduled job usage before launch.
4. Set runtime secrets individually on the correct Worker. Keep them out of source control, browser code and build logs. Both need SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, SITE_ORIGIN (storefront HTTPS origin without trailing slash), and current transactional mail settings including BREVO_API_KEY. Admin also needs ADMIN_SITE_ORIGIN. Review existing sender and auth settings. Test staff access, recovery and receipt delivery. Leave marketing lists unchanged. Set MARVELL_COMMERCE_TEST and SHOP_PLACEHOLDER_MODE to false. Never copy production credentials to a preview.
5. For direct Google sign-in, configure Google Auth Platform branding, authorized JavaScript origins and the same web client ID in Supabase. Keep nonce checking enabled. Put GOOGLE_CLIENT_ID on the store Worker. Test a new and returning account. Unset it to retain existing PKCE sign-in. Google controls the displayed consent text.
6. Configure BCA_ACCOUNT_NUMBER, BCA_BENEFICIARY and DELIVERY_FEE_IDR on both Workers. The code expects ten digits, CV MARVELL FLORIST (optional period after CV) and an explicit nonnegative fee in whole rupiah. Check the name and number with the bank independently. Do not change accounts with outstanding invoices. Keep BCA_TRANSFERS_ENABLED unset until both environments and the receiving account are verified. Use only fictional details in isolated tests.
7. Check guest checkout, duplicate submissions, expiry, late payment, staff permissions, private links, mail and order updates on staging. Inspect CSP and logs. Test the payment-off WhatsApp fallback. Switch storefront and admin domains after staging passes. Redirect www to the storefront origin. Check TLS, scheduled cleanup, Google callbacks and email links. Stop old scheduled jobs. Enable BCA_TRANSFERS_ENABLED=true on both Workers only after the production checks. Keep the old deployment available through the rollback window before retiring Netlify.
8. To pause payment, set BCA_TRANSFERS_ENABLED=false on both Workers. Reconcile outstanding transfers and contact pending buyers since the bank details will be hidden on refresh. For a hosting rollback restore previous DNS and cron settings. Retain the additive database changes, tokens, payment history and order records. Keep a compatible order lookup available for invoices already issued.

```sh
npm ci --ignore-scripts
npm run check
npm test
node scripts/build-cloudflare.mjs
npx wrangler@4.177.0 deploy --dry-run --config wrangler.store.jsonc
npx wrangler@4.177.0 deploy --dry-run --config wrangler.admin.jsonc
```
