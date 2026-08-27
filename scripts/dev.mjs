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
const PORTS = { workbench: 8791, air: 8792, stay: 8793, cover: 8794, expense: 8795, rogue: 8796 };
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
