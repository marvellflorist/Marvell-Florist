// Only the films reach this file. See scripts/build-cloudflare.mjs.
import { serveMedia } from "../../workers/media.mjs";
export const onRequest = ({ request, env }) => serveMedia(request, env.ASSETS);
