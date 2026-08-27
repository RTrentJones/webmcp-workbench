// Two response headers decide whether WebMCP works here at all, and neither can
// be set from HTML -- which is why this Worker exists instead of plain static hosting.
//
//   Origin-Agent-Cluster: ?1   WebMCP is disabled in documents that are not
//                              origin-isolated. Without this, document.modelContext
//                              is undefined and nothing else in this repo matters.
//   frame-ancestors            The workbench embeds this origin in an iframe. The
//                              default would let any page frame us; this names one.
//
// The origin-trial token is served as a header rather than a <meta> tag so it
// covers every document this origin serves, including the Day-1 gate harness.

const WORKBENCH = 'https://workbench.rtrentjones.dev';

export default {
  async fetch(request, env) {
    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);

    headers.set('Origin-Agent-Cluster', '?1');
    headers.set('Content-Security-Policy', `frame-ancestors 'self' ${WORKBENCH}`);
    if (env.ORIGIN_TRIAL_TOKEN) headers.set('Origin-Trial', env.ORIGIN_TRIAL_TOKEN);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};
