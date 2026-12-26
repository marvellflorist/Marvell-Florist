// Cloudflare Pages preview only. The live Worker uses the same helper.
import { serveMedia } from "../../workers/media.mjs";
export const onRequest = ({request, env}) => serveMedia(request, env.ASSETS);
