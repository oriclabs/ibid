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
check, then `wrangler pages deploy`.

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
   `support@ibid.tools` and `privacy@ibid.tools`, which the extension and the privacy policy
   use. Those addresses stay as they are.

5. **Redirect ibid.tools.** In the `ibid.tools` zone:
   - DNS: delete the records that point `ibid.tools` and `www` at GitHub Pages (`185.199.x.x`
     and `oriclabs.github.io`). Add `A ibid.tools 192.0.2.1` and `A www 192.0.2.1`, both
     **Proxied**. The address is a placeholder: the redirect answers before any request
     reaches it.
   - Rules → Redirect Rules → *Create rule*:
     - When incoming requests match: custom filter expression
       `(http.host eq "ibid.tools") or (http.host eq "www.ibid.tools")`
     - Then: URL redirect, **Dynamic**, expression
       `concat("https://ibid.oriclabs.com", http.request.uri.path)`, status **301**,
       **Preserve query string** on.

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
   `https://ibid.oriclabs.com` and privacy policy `https://ibid.oriclabs.com/privacy`. The text
   is in `browser/chrome/storelisting.txt`. The redirect covers the old addresses until then.

## What must not change

- The Firefox add-on ID `ibid@ibid.tools` (in `browser/firefox/manifest.json` and
  `scripts/build-firefox-manifest.js`). It is an identifier, not a web address. Changing it
  makes Firefox treat Ibid as a different add-on, and users' saved libraries would not carry
  over.
- The `ibid.tools` domain registration, while mail and the redirect depend on it.
