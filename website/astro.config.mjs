import { defineConfig } from 'astro/config';

// A static site, served by Cloudflare Pages at ibid.oriclabs.com. ibid.tools redirects
// here, path and all (see DEPLOY.md). `format: 'file'` writes privacy.html, which Pages
// serves at /privacy, so the address the browser stores already list keeps working.
export default defineConfig({
  site: 'https://ibid.oriclabs.com',
  output: 'static',
  build: { format: 'file' },
  trailingSlash: 'never',
  devToolbar: { enabled: false },
});
