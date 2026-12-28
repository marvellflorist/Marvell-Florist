/**
 * The bilingual texts are compiled into the site's scripts, so an edit needs a
 * new release. The admin leaves a note; this starts the release a little
 * later, which also turns ten quick edits into one release.
 */
import { store } from "./settings.mjs";

// KV can take a minute to show a new value everywhere, and the release reads
// the texts from wherever Cloudflare happens to build.
const SETTLE_MS = 90_000;
const HOOK = /^https:\/\/api\.cloudflare\.com\/client\/v4\/pages\/webhooks\/deploy_hooks\/[a-z0-9-]+$/i;

export async function releaseTexts(now = Date.now()) {
  const hook = process.env.REBUILD_HOOK || "";
  if (!HOOK.test(hook)) return "off";
  const note = await store().get("release");
  if (!note || now - Date.parse(JSON.parse(note).at) < SETTLE_MS) return "waiting";
  const started = await fetch(hook, { method: "POST", signal: AbortSignal.timeout(10000) });
  if (!started.ok) throw new Error("release_not_started");
  // An edit made in the meantime keeps its own note.
  if (await store().get("release") === note) await store().delete("release");
  return "started";
}
