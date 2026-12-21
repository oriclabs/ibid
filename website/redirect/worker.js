// ibid.tools and www.ibid.tools: every address answers with a permanent redirect to the same
// path on ibid.oriclabs.com, so old links and the privacy-policy address in the browser stores
// keep working (https://ibid.tools/privacy → https://ibid.oriclabs.com/privacy).
// Mail for @ibid.tools is not affected: Workers only answer web requests.
export default {
  fetch(request) {
    const { pathname, search } = new URL(request.url);
    return Response.redirect(`https://ibid.oriclabs.com${pathname}${search}`, 301);
  },
};
