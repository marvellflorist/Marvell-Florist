// Safari plays a video only when the server answers byte ranges, and
// Cloudflare's static assets always send the whole file.
export async function serveMedia(request, assets) {
  if (!["GET","HEAD"].includes(request.method)) return new Response("Method not allowed", {status:405,headers:{allow:"GET, HEAD"}});
  const asked = request.headers.get("range");
  const inner = new Headers(request.headers);
  inner.delete("range");
  if (asked) for (const name of ["if-none-match","if-modified-since"]) inner.delete(name);
  const full = await assets.fetch(new Request(request.url, {headers:inner}));
  const headers = new Headers(full.headers);
  if (full.status !== 200) return full;
  headers.set("accept-ranges","bytes");
  const head = request.method === "HEAD";
  if (!asked) return new Response(head ? null : full.body, {status:200,headers});

  let body = full.body, size = Number(full.headers.get("content-length"));
  if (!size) {
    const bytes = await full.arrayBuffer();
    size = bytes.byteLength;
    body = new Response(bytes).body;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(asked.trim());
  if (!match || (!match[1] && !match[2])) return new Response(head ? null : body, {status:200,headers});
  let start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  let end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    await body.cancel();
    return new Response(null, {status:416,headers:{"content-range":"bytes */"+size,"accept-ranges":"bytes"}});
  }
  headers.set("content-range", `bytes ${start}-${end}/${size}`);
  headers.set("content-length", String(end - start + 1));
  if (head) { await body.cancel(); return new Response(null, {status:206,headers}); }
  return new Response(slice(body, start, end), {status:206,headers});
}

// Copy only the asked bytes, chunk by chunk, so the film is never held in memory.
function slice(body, start, end) {
  const length = end - start + 1;
  const {readable, writable} = typeof FixedLengthStream === "function" ? new FixedLengthStream(length) : new TransformStream();
  (async () => {
    const reader = body.getReader(), writer = writable.getWriter();
    let at = 0;
    try {
      while (at <= end) {
        const {done, value} = await reader.read();
        if (done) break;
        const from = Math.max(start - at, 0), to = Math.min(end + 1 - at, value.byteLength);
        if (to > from) await writer.write(value.subarray(from, to));
        at += value.byteLength;
      }
      await writer.close();
    } catch (error) { await writer.abort(error).catch(()=>{}); }
    finally { await reader.cancel().catch(()=>{}); }
  })();
  return readable;
}
