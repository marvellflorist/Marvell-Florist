/**
 * The website's words and pictures.
 *
 * GET  /api/admin/content?name=gallery   what is live now, and earlier versions
 * POST /api/admin/content?name=gallery   { sha, data }        publish
 *                                        { sha, restore: 0 }  go back to a version
 *
 * Publishing writes to the store the shop reads from, so it is live within a
 * minute. `sha` names the version being replaced: if somebody else published
 * in the meantime, nothing is overwritten.
 */
import { authorize } from "./_lib/admin-api.mjs";
import { withCookies } from "./_lib/admin-auth.mjs";
import { ok, fail, readJsonBody, methodNotAllowed } from "../../netlify/functions/_lib/http.mjs";
import { config as site, env } from "../../netlify/functions/_lib/env.mjs";
import { store } from "../../workers/settings.mjs";
import { current, earlier, known, publish, validContent } from "./_lib/site-content.mjs";

export { validContent };
// The bilingual texts are compiled into the site's scripts, so they need a new
// release. The shop's scheduler starts one when it sees this note.
async function askForRelease() {
  await store().put("release",JSON.stringify({at:new Date().toISOString()}));
  return env("REBUILD_READY")==="true";
}

export default async function content(request) {
  const write = request.method==="POST";
  if (!write && request.method!=="GET") return methodNotAllowed(["GET","POST"]);
  const gate = await authorize(request,{owner:true,mutation:write});
  if (gate.response) return gate.response;
  const reply = response=>withCookies(response,gate.session.cookies);
  const name = new URL(request.url).searchParams.get("name");
  if (!known(name)) return reply(fail("invalid","Bagian ini tidak dikenal.",400));
  try {
    const now = await current(name), versions = await earlier(name);
    const list = rows => rows.map(({at,by})=>({at,by}));
    if (!write) return reply(ok({...now,versions:list(versions),live:true,shop:site.siteOrigin}));

    const body = await readJsonBody(request,450000);
    if (body.sha!==now.sha) return reply(fail("stale","Bagian ini baru saja diubah di tempat lain. Muat ulang, lalu ulangi perubahan Anda.",409));
    const restoring = Number.isInteger(body.restore);
    const data = restoring ? versions[body.restore]?.data : body.data;
    if (!validContent(name,data)) return reply(fail("invalid","Ada isian wajib yang kosong, atau foto dan teks yang tidak bisa dipakai.",400));
    const done = await publish(name,data,gate.session.staff.display_name,now,versions);
    const releasing = name==="site-copy" ? await askForRelease() : null;
    return reply(ok({...done,versions:list(done.versions),live:true,...(releasing===null ? {} : {releasing})}));
  } catch (error) {
    if (error?.publicCode) return reply(fail("invalid","Perubahan ini terlalu besar atau tidak bisa dibaca.",400));
    console.error("[admin-content]",error?.message==="store_unavailable" ? error.message : error?.code || "error");
    return reply(fail("unavailable","Belum tersimpan. Perubahan Anda masih ada di halaman ini, jadi coba lagi.",503));
  }
}
export const config = {path:"/api/admin/content"};
