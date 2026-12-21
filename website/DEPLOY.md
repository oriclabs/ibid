# Deploying ibid.oriclabs.com

The site is static (Astro) and is served by **Cloudflare Pages**, project `ibid`, at
**https://ibid.oriclabs.com**. **ibid.tools** answers with a permanent redirect to the same path
there, so old links and the privacy-policy address in the browser stores keep working:
`https://ibid.tools/privacy` → `https://ibid.oriclabs.com/privacy`.

## Everyday use

```sh
cd website
npm ci
npm run dev        # http://localhost:4321
npm run build      # writes dist/; stops if a colour pair in src/styles/tokens.json fails contrast
npm run check      # rendered contrast (light/dark, desktop/phone), overflow, internal links
npm run examples   # re-render the homepage citations with the extension's engine
                   # (needs `npm run wasm:build` in the repository root first)
```

A push to `main` that touches `website/` runs `.github/workflows/deploy-website.yml`: build,
check, then `wrangler pages deploy` to **ibid.oriclabs.com**.

Everything that isn't `main` goes to one shared preview, **https://next.ibid.pages.dev**: pushes
to `next`, the workflow run by hand on any other branch, and a local working copy:

```sh
cd website
npm run preview:deploy   # build, check, publish dist/ to next.ibid.pages.dev
```

Only `main` reaches ibid.oriclabs.com; never deploy `--branch main` from a working copy.

## One-time setup

Do these in order. Nothing changes for visitors until step 5.

1. **Create the Pages project and publish once from your machine.**
   ```sh
   cd website
   npx wrangler login
   npx wrangler pages project create ibid --production-branch main
   npm run build && npx wrangler pages deploy dist --project-name ibid --branch main
   ```
   The site is now live at `https://ibid.pages.dev`. Check it there.

2. **Attach the domain.** Cloudflare dashboard → Workers & Pages → `ibid` → Custom domains →
   *Set up a domain* → `ibid.oriclabs.com`. If oriclabs.com's DNS is on Cloudflare, the record
   is created for you; otherwise add the CNAME `ibid` → `ibid.pages.dev` where oriclabs.com's
   DNS is hosted.

3. **Let GitHub deploy.** Repository → Settings → Secrets and variables → Actions:
   - `CLOUDFLARE_API_TOKEN`: a token with *Account → Cloudflare Pages → Edit*.
   - `CLOUDFLARE_ACCOUNT_ID`: shown on the Cloudflare dashboard's overview page.

4. **Put ibid.tools on Cloudflare**, if it isn't already: *Add a site* → `ibid.tools` → Free
   plan, then change the nameservers at the registrar. Before switching, check that Cloudflare
   imported every existing record. **Keep the MX and TXT records**: they deliver mail for
   `privacy@ibid.tools`, which the privacy policy uses. Support mail goes to
   `support@oriclabs.com` (Cloudflare Email Routing on oriclabs.com).

5. **Redirect ibid.tools.** Done with a small Worker, `website/redirect/` (`worker.js` and
   `wrangler.toml`), on the routes `ibid.tools/*` and `www.ibid.tools/*`. It answers every
   address with a 301 to the same path and query on ibid.oriclabs.com. The DNS records can stay
   as they are, as long as `ibid.tools` and `www` are **Proxied** (orange cloud): the Worker
   answers before a request reaches them. Mail is not affected.
   ```sh
   cd website/redirect
   npx wrangler@4 deploy      # needs `npx wrangler login`
   ```
   (A Redirect Rule in the dashboard does the same; the Worker was used because wrangler's
   login can deploy Workers but not edit rules.)

6. **Retire GitHub Pages.** Repository → Settings → Pages: remove the custom domain and set
   the source to *None*. The old site's `CNAME` file is no longer in the repository.

7. **Check it.**
   ```sh
   curl -sI https://ibid.tools/privacy       # 301, location: https://ibid.oriclabs.com/privacy
   curl -sI https://www.ibid.tools/          # 301, location: https://ibid.oriclabs.com/
   curl -sI https://ibid.oriclabs.com/privacy   # 200
   curl -sI https://ibid.oriclabs.com/privacy.html   # 308 to /privacy (Pages does this)
   ```

8. **Update the store listings** (Chrome Web Store, Edge Add-ons, Firefox Add-ons): website
   `https://ibid.oriclabs.com` and privacy policy `https://ibid.oriclabs.com/privacy`. The texts
   are in `browser/dist/*/storelisting.txt`. The redirect covers the old addresses until then.

## What must not change

- The Firefox add-on ID `ibid@ibid.tools` (in `browser/firefox/manifest.json` and
  `scripts/build-firefox-manifest.js`). It is an identifier, not a web address. Changing it
  makes Firefox treat Ibid as a different add-on, and users' saved libraries would not carry
  over.
- The `ibid.tools` domain registration, while mail and the redirect depend on it.
