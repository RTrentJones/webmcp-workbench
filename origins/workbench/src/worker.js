// The workbench is the top-level document. Same origin-isolation requirement as
// the panes, but the opposite framing posture: it embeds others and is embedded
// by no one, so frame-ancestors is 'none'.

// Gemini's free tier, called server-side. The key is a Worker secret and never
// reaches the browser -- which is the only reason the in-page agent can exist at all
// without handing every visitor an API key.
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/models/' +
               'gemini-2.5-flash:generateContent';

async function callModel(request, env) {
  if (!env.GEMINI_API_KEY) {
    return Response.json({
      error: 'no_key',
      message: 'GEMINI_API_KEY is not set on this Worker. Set it with: ' +
               'wrangler secret put GEMINI_API_KEY --config origins/workbench/wrangler.jsonc',
    }, { status: 503 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'bad_request', message: 'body must be JSON' }, { status: 400 });
  }

  // Bound what a page can ask for. This endpoint is public.
  const contents = Array.isArray(body.contents) ? body.contents.slice(-40) : [];
  const declarations = Array.isArray(body.functionDeclarations)
    ? body.functionDeclarations.slice(0, 40) : [];
  if (JSON.stringify(contents).length > 200_000) {
    return Response.json({ error: 'too_large' }, { status: 413 });
  }

  const upstream = await fetch(`${GEMINI}?key=${env.GEMINI_API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents,
      tools: declarations.length ? [{ functionDeclarations: declarations }] : undefined,
      systemInstruction: body.systemInstruction,
      generationConfig: { temperature: 0.2 },
    }),
  });

  const text = await upstream.text();
  if (!upstream.ok) {
    // Pass the status through but never the key, and never the raw upstream body
    // beyond what is needed to debug a bad request.
    return Response.json({ error: 'upstream', status: upstream.status,
                           message: text.slice(0, 600) }, { status: 502 });
  }
  return new Response(text, {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/agent') {
      if (request.method !== 'POST') return new Response('POST only', { status: 405 });
      return callModel(request, env);
    }

    const response = await env.ASSETS.fetch(request);
    const headers = new Headers(response.headers);

    headers.set('Origin-Agent-Cluster', '?1');
    headers.set('Content-Security-Policy', "frame-ancestors 'none'");

    // federate.js is meant to be imported by other people's sites, so it needs CORS.
    // A cross-origin `import` fails without it. Nothing else here is cross-origin
    // readable -- this is one file, deliberately.
    if (pathname === '/federate.js') {
      headers.set('Access-Control-Allow-Origin', '*');
    }
    if (env.ORIGIN_TRIAL_TOKEN) headers.set('Origin-Trial', env.ORIGIN_TRIAL_TOKEN);

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  },
};
