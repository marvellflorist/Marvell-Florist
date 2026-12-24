import { createHash, randomBytes } from "node:crypto";
import { verifierCookie, oauthNextCookie } from "./accounts.mjs";
import { env } from "./env.mjs";

export function googleClientId() {
  const value = env("GOOGLE_CLIENT_ID");
  return /^[0-9]+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(value) ? value : "";
}

// The raw nonce stays in a short-lived HttpOnly cookie. Supabase verifies its
// SHA-256 digest against the signed Google ID token on exchange.
export function googleButton(verifier, next) {
  const nonce = createHash("sha256").update(verifier).digest("hex");
  const scriptKey = randomBytes(20).toString("base64");
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store",
    "referrer-policy": "strict-origin", "x-robots-tag": "noindex, nofollow",
    "cross-origin-opener-policy": "same-origin-allow-popups",
    "content-security-policy": `default-src 'none'; script-src 'nonce-${scriptKey}' https://accounts.google.com/gsi/client; connect-src https://accounts.google.com/gsi/; frame-src https://accounts.google.com/gsi/; style-src 'nonce-${scriptKey}' https://accounts.google.com/gsi/style; img-src https://accounts.google.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
  });
  headers.append("set-cookie", verifierCookie(verifier));
  headers.append("set-cookie", oauthNextCookie(next));
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>My Marvell | Marvell Florist</title>
<style nonce="${scriptKey}">body{margin:0;min-height:90vh;display:grid;place-items:center;color:#231e18;background:#faf9f6;text-align:center}main{display:grid;justify-items:center;gap:24px;padding:20px}small{font:12px Arial;letter-spacing:.26em}h1{font:36px Georgia;margin:8px 0}a{font:14px Arial;color:inherit}</style>
</head><body><main><small>MARVELL FLORIST</small><h1>My Marvell</h1>
<form method="post" action="/api/account/google/callback"><input type="hidden" name="credential"></form>
<div id="g_id_onload" data-client_id="${googleClientId()}" data-nonce="${nonce}" data-callback="finish" data-auto_prompt="false"></div>
<div class="g_id_signin" data-size="large" data-text="continue_with"></div>
<a href="/account">Return to My Marvell</a></main>
<script nonce="${scriptKey}">function finish(result){const form=document.forms[0];form.elements.credential.value=result.credential;form.submit()}</script>
<script src="https://accounts.google.com/gsi/client" async defer></script></body></html>`, {headers});
}
