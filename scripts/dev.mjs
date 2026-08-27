// Local dev: serve all five origins on five ports, with the same headers the
// Workers set in production. Five ports are five origins, which is enough to
// exercise the exposedTo / fromOrigins handshake locally.
//
//   node scripts/dev.mjs   →  http://localhost:8791 (workbench)
//
// Deployed behaviour is verified separately against the real subdomains; see
// spike/RESULTS.md.
import { createServer } from 'node:http';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { extname, join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const PORTS = { workbench: 8791, air: 8792, stay: 8793, cover: 8794, expense: 8795,
                rogue: 8796, example: 8797 };
const WORKBENCH = `http://localhost:${PORTS.workbench}`;

// Reports arrive concurrently. Chain the writes and give each its own temp file,
// or two truncate-then-write pairs interleave into a corrupt JSON document.
let writeChain = Promise.resolve();
let writeSeq = 0;
function saveE2E(body) {
  writeChain = writeChain.then(async () => {
    const dest = join(ROOT, 'e2e-results.json');
    const tmp = `${dest}.${process.pid}.${writeSeq += 1}.tmp`;
    await writeFile(tmp, body);
    await rename(tmp, dest);
  }).catch((err) => console.error('[e2e] write failed:', err.message));
  return writeChain;
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

for (const [name, port] of Object.entries(PORTS)) {
  createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;

    // Mirror of the Worker's /api/agent route, so the in-page agent is testable
    // locally. The key comes from the environment and is never sent to the browser.
    if (name === 'workbench' && req.method === 'POST' && path === '/api/agent') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const key = process.env.GEMINI_API_KEY;
      if (!key) {
        res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          error: 'no_key',
          message: 'GEMINI_API_KEY is not set in this shell. Export it to drive the ' +
                   'in-page agent locally; everything else works without it.',
        }));
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const upstream = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/' +
        `gemini-2.5-flash:generateContent?key=${key}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: body.contents,
            tools: body.functionDeclarations?.length
              ? [{ functionDeclarations: body.functionDeclarations }] : undefined,
            systemInstruction: body.systemInstruction,
            generationConfig: { temperature: 0.2 },
          }),
        });
      const text = await upstream.text();
      res.writeHead(upstream.ok ? 200 : 502, { 'Content-Type': 'application/json' })
         .end(upstream.ok ? text : JSON.stringify({ error: 'upstream', message: text.slice(0, 600) }));
      return;
    }

    // Sink for the headless e2e run: the workbench posts its running result set
    // after every check, so a hang still shows exactly how far it got.
    if (name === 'workbench' && req.method === 'POST' && path === '/__e2e') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks).toString('utf8');
      await saveE2E(body);
      res.writeHead(204).end();
      return;
    }

    let target = path === '/' ? 'index.html' : path.slice(1);
    if (!extname(target)) target += '.html';           // /gate → gate.html

    let body;
    try {
      body = await readFile(join(ROOT, 'origins', name, 'public', target));
    } catch {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': TYPES[extname(target)] ?? 'application/octet-stream',
      'Origin-Agent-Cluster': '?1',
      // federate.js is imported by other origins, so it needs CORS here as in prod.
      ...(target === 'federate.js' ? { 'Access-Control-Allow-Origin': '*' } : {}),
      'Content-Security-Policy': name === 'workbench'
        ? "frame-ancestors 'none'"
        : `frame-ancestors 'self' ${WORKBENCH}`,
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }).listen(port, () => console.log(`${name.padEnd(10)} http://localhost:${port}`));
}

console.log('\nOpen the workbench in Chrome 149+ with chrome://flags/#enable-webmcp-testing:');
console.log(`  ${WORKBENCH}\n`);
