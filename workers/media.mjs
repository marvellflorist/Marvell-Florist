/**
 * Films, answered in byte ranges.
 *
 * Safari plays a video only when the server answers ranges, and Chrome needs
 * them to loop. Cloudflare's static files always send the whole thing, and
 * skipping through 24 MB in code costs far more processor time than the free
 * plan allows. So the build also cuts each film into pieces, and a request is
 * answered by handing over the pieces it covers. Only the first and last are
 * ever touched here; the rest pass straight through.
 */
export const PART = 2 * 1024 * 1024;

const failed = (status, headers = {}) => new Response(null, { status, headers });

/** Returns [start, end], null for the whole film, or false when out of bounds. */
export function readRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header || "").trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start >= size || start > end ? false : [start, end];
}

export async function serveMedia(request, assets) {
  if (!["GET", "HEAD"].includes(request.method)) return failed(405, { allow: "GET, HEAD" });
  const url = new URL(request.url), at = url.origin + url.pathname;
  const about = await assets.fetch(new Request(at + ".parts/info.json"));
  // A film that was never cut is served whole, as any other file.
  const info = about.status === 200 ? await about.json().catch(() => null) : null;
  if (!(info?.size > 0) || info.part !== PART) return assets.fetch(request);

  const headers = {
    "content-type": "video/mp4", "accept-ranges": "bytes", etag: `"${info.hash}"`,
    "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff"
  };
  if (request.headers.get("if-none-match")?.includes(headers.etag)) return failed(304, headers);
  // If-Range: a film replaced halfway through a download starts again.
  const same = [null, headers.etag].includes(request.headers.get("if-range"));
  const range = same ? readRange(request.headers.get("range"), info.size) : null;
  if (range === false) return failed(416, { "content-range": "bytes */" + info.size, "accept-ranges": "bytes" });
  const [start, end] = range || [0, info.size - 1];
  if (range) headers["content-range"] = `bytes ${start}-${end}/${info.size}`;
  headers["content-length"] = String(end - start + 1);
  const status = range ? 206 : 200;
  if (request.method === "HEAD") return new Response(null, { status, headers });

  const stream = typeof FixedLengthStream === "function" ? new FixedLengthStream(end - start + 1) : new TransformStream();
  void send(assets, at, info.size, start, end, stream.writable);
  return new Response(stream.readable, { status, headers });
}

async function send(assets, at, size, start, end, writable) {
  try {
    for (let i = Math.floor(start / PART); i <= Math.floor(end / PART); i++) {
      const piece = await assets.fetch(new Request(`${at}.parts/${i}`));
      if (piece.status !== 200) throw new Error("piece_missing");
      const base = i * PART, last = Math.min(PART, size - base) - 1;
      const from = Math.max(0, start - base), to = Math.min(last, end - base);
      if (from === 0 && to === last) await piece.body.pipeTo(writable, { preventClose: true });
      else {
        const bytes = new Uint8Array(await piece.arrayBuffer(), from, to - from + 1);
        const writer = writable.getWriter();
        await writer.write(bytes);
        writer.releaseLock();
      }
    }
    await writable.close();
  } catch (error) {
    // Usually the viewer moved on. Ending the stream is all there is to do.
    await writable.abort(error).catch(() => {});
  }
}
