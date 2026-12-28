// The static preview has no back end. Its films still need byte ranges.
import { serveMedia } from "./media.mjs";
export default { fetch: (request, env) => serveMedia(request, env.ASSETS) };
