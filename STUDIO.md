# Marvell website editor

Cloudflare builds the store and staff application with `node scripts/build-cloudflare.mjs`. Only the marvell-bca-cloudflare Pages branch includes the public /studio/ draft playground. Anyone with the URL can see the collection and its images. The playground cannot publish. Drafts use browser storage on the exact preview origin and can be exported per section. Do not enter customer information there.

Five Skies uses the existing shop WhatsApp number. Its five URLs keep fixed fragments in launch order. Questions do not reserve stock, guarantee availability or collect a payment. Update the copy in Five Skies and the landing link under Home & gallery. Existing asset paths work without an upload. Add new photographs to the repository before referencing them.

The Website tab on the staff Worker requires an owner session with a second factor. By default it reads bundled content and keeps drafts in memory until sign-out or reload. Export before leaving. To enable staging commits on the staff Worker, provision STUDIO_STAGING_TOKEN as a server-only secret. Use an expiring fine-grained GitHub credential limited to this repository with Contents read/write, restrict the production branch separately and never put the credential on Pages. The handler only writes allowlisted JSON documents to marvell-bca-cloudflare, checks the original file SHA and refuses stale writes. Review the branch and deployment before any release. The legacy Decap editor still targets main.

Run `python scripts/studio-schema.py` with PyYAML after editing admin/config.yml. The EN / ID text catalog is generated from paired literals in the storefront scripts during the Cloudflare build. Overrides in content/site-copy.json use keys derived from both original strings. If an original pair changes, review its override. Inline HTML, some legal text and generated messages still need code edits. Product images use existing local asset paths. For current inventory use Produk & Stok.

## Five Skies media

Use the collection film field for a same-origin MP4 with its own audio track, for example `/assets/five-skies/film.mp4`. The optional film cover is an image. The Pages build accepts files up to 25 MiB each. Preserve the soundtrack when exporting a web copy. The player starts muted, offers sound and playback controls, and respects reduced motion. Leaving the film field empty removes the player.

Each bouquet has a portrait, a CGI film still and a close-up, in that order. The last two fields can stay empty until ready. Use image paths under `/assets/`. Enter each final price as whole rupiah without separators. An empty price leaves the enquiry open for a quote. These prices are for display and do not enable payments. Browser previews can use existing uploaded paths. The public editor does not upload files.
