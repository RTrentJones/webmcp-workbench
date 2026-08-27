// The workbench is the top-level document. Same origin-isolation requirement as
// the panes, but the opposite framing posture: it embeds others and is embedded
// by no one, so frame-ancestors is 'none'.

export default {
  async fetch(request, env) {
    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);

    headers.set('Origin-Agent-Cluster', '?1');
    headers.set('Content-Security-Policy', "frame-ancestors 'none'");
    if (env.ORIGIN_TRIAL_TOKEN) headers.set('Origin-Trial', env.ORIGIN_TRIAL_TOKEN);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};
