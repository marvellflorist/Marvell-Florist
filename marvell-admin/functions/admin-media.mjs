/**
 * POST /api/admin/media   the picture itself, as the request body
 *
 * The admin shrinks a photo before it is sent, so this only has to check that
 * it really is one. A file is named after its own contents: the same picture
 * uploaded twice is one file, and an address never changes meaning.
 */
import { createHash } from "node:crypto";
import { ok, fail } from "../../netlify/functions/_lib/http.mjs";
import { methodNotAllowed } from "./_lib/admin-http.mjs";
import { authorize } from "./_lib/admin-api.mjs";
import { withCookies } from "./_lib/admin-auth.mjs";
import { store } from "../../workers/settings.mjs";

const LIMIT = 4 * 1024 * 1024;

export function pictureType(bytes) {
  const at = (offset, ...values) => values.every((value, i) => bytes[offset + i] === value);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (at(0, 0xff, 0xd8, 0xff)) return "jpg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  return "";
}

export default async (request) => {
  if (request.method !== "POST") return methodNotAllowed(["POST"]);
  try {
    const gate = await authorize(request, { mutation: true, owner: true });
    if (gate.response) return gate.response;
    const reply = (response) => withCookies(response, gate.session.cookies);
    if (Number(request.headers.get("content-length")) > LIMIT) return reply(fail("terlalu_besar", "Foto ini terlalu besar.", 413));
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (!bytes.length || bytes.length > LIMIT) return reply(fail("terlalu_besar", "Foto ini kosong atau terlalu besar.", 413));
    const type = pictureType(bytes);
    if (!type) return reply(fail("bukan_foto", "Gunakan foto JPG, PNG atau WebP.", 400));
    const name = `${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.${type}`;
    await store().put(`media:${name}`, bytes);
    return reply(ok({ path: `/media/${name}` }));
  } catch (error) {
    console.error("[admin-media]", error?.code || error?.message || "error");
    return fail("gangguan", "Foto belum tersimpan. Coba lagi.", 503);
  }
};

export const config = { path: "/api/admin/media" };
