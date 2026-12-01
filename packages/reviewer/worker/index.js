import { handleWellKnown } from './appAssociation.js';

const LANDING_PREVIEW = `
    <meta property="og:type" content="website" />
    <meta property="og:title" content="CrowdSource" />
    <meta property="og:image" content="https://crowdsource.oxy.so/og-image-editorial.jpg?v=da9dd905dc" />
    <meta property="og:image:type" content="image/jpeg" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="A teal CrowdSource sculpture frames people reviewing a folder together." />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:image" content="https://crowdsource.oxy.so/og-image-editorial.jpg?v=da9dd905dc" />
    <meta name="twitter:image:alt" content="A teal CrowdSource sculpture frames people reviewing a folder together." />`;

/**
 * `/.well-known/*` is answered here (the App Links document, a JSON 404 for
 * anything else) and never reaches the assets binding, whose
 * single-page-application fallback would answer it with `index.html` and 200.
 * The bare product origin can be shared using a generic, noindex preview.
 * Deep links and URLs with query strings always receive the private app shell.
 */
export default {
  async fetch(request, env) {
    const association = handleWellKnown(request);
    if (association) return association;

    const response = await env.ASSETS.fetch(request);
    const url = new URL(request.url);
    if (
      request.method !== 'GET' ||
      url.pathname !== '/' ||
      url.search ||
      !response.ok ||
      !response.headers.get('content-type')?.startsWith('text/html')
    ) {
      return response;
    }

    return new HTMLRewriter()
      .on('head', {
        element(head) {
          head.append(LANDING_PREVIEW, { html: true });
        },
      })
      .transform(response);
  },
};
