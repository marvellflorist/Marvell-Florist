import { mfaClient } from "./admin-auth.mjs";

/**
 * Asks for the authenticator again, just before something that changes who can
 * get in or where money goes. Returns the fresh session, or null.
 */
export async function stepUp(session, code) {
  if (!/^\d{6}$/.test(String(code || ""))) return null;
  const auth = await mfaClient(session);
  const factors = await auth.auth.mfa.listFactors();
  if (factors.error || !factors.data?.totp?.length) return null;
  const verified = await auth.auth.mfa.challengeAndVerify({
    factorId: factors.data.totp[0].id, code: String(code)
  });
  if (verified.error || !verified.data?.access_token) return null;
  return verified.data;
}
