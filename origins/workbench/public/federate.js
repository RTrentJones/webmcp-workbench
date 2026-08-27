// federate.js — make your own site joinable, in about five lines.
//
// Drop this on any page you control, call federate() with your tools, and your origin
// can be composed into a WebMCP workbench without either side knowing about the other
// in advance. Nothing here is specific to this project: it is a thin, honest wrapper
// over `document.modelContext.registerTool`.
//
//   <script type="module">
//     import { federate } from 'https://workbench.rtrentjones.dev/federate.js';
//
//     const session = federate({
//       tools: [{
//         name: 'get_order',
//         description: 'Look up one of this customer\'s orders by id.',
//         inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
//         annotations: { readOnlyHint: true },
//         execute: async ({ id }) => JSON.stringify(await lookup(id)),
//       }],
//     });
//
//     // later, when the user signs out:
//     session.revoke();
//   </script>
//
// Then open:  https://workbench.rtrentjones.dev/?add=https://your-site.example
//
// WHAT THIS DOES NOT DO, and cannot:
//
// It does not let anyone reach into your site. The workbench sees exactly the tools
// you pass here and nothing else, it can only call them while your page is open, and
// every call runs in your origin under your user's own session. There is no token, no
// callback URL, and nothing stored anywhere.
//
// It also does not federate you to anyone you did not name. `exposedTo` is a hard
// gate on the browser's side: a workbench you have not listed sees nothing, even if
// it embeds you with allow="tools". That is measured behaviour, not a promise --
// see spike/RESULTS.md, check T6.

const DEFAULT_WORKBENCH = 'https://workbench.rtrentjones.dev';

/**
 * @param {object}   options
 * @param {Array}    options.tools        Tool descriptors, as registerTool takes them.
 * @param {string[]} [options.exposedTo]  Origins allowed to see them. Defaults to the
 *                                        embedding workbench (from ?workbench=, else
 *                                        this project's). Pass your own to be explicit.
 * @param {boolean}  [options.announce]   postMessage a ready ping to the parent. Default true.
 * @returns {{ revoke: () => void, exposedTo: string[], registered: string[] }}
 */
export function federate({ tools = [], exposedTo, announce = true } = {}) {
  const mc = document.modelContext;
  if (!mc) {
    console.warn('[federate] WebMCP unavailable — needs Chrome 149+ (or the origin trial). ' +
                 'Nothing registered.');
    return { revoke: () => {}, exposedTo: [], registered: [] };
  }

  // Who is allowed to see these tools. The embedding page passes its origin down as
  // ?workbench=; falling back to a hardcoded default keeps the one-liner short, but
  // passing exposedTo explicitly is the right call in production.
  const params = new URLSearchParams(location.search);
  const audience = exposedTo ?? [params.get('workbench') ?? DEFAULT_WORKBENCH];

  const controller = new AbortController();
  const registered = [];

  for (const tool of tools) {
    if (!tool?.name || typeof tool.execute !== 'function') {
      console.warn('[federate] skipping a tool with no name or no execute()', tool);
      continue;
    }
    // Registration is async, but callers should not have to await a list. Failures
    // are surfaced per-tool rather than rejecting the whole set.
    Promise.resolve(
      mc.registerTool(tool, { exposedTo: audience, signal: controller.signal }),
    ).catch((err) => console.warn(`[federate] ${tool.name} failed to register:`, err));
    registered.push(tool.name);
  }

  if (announce && window.parent !== window) {
    for (const origin of audience) {
      try {
        parent.postMessage({ ready: true, origin: location.origin, via: 'federate' }, origin);
      } catch { /* a parent that is not listening is not an error */ }
    }
  }

  return {
    /** Withdraw every tool at once. This is what "sign out" should call. */
    revoke: () => controller.abort(),
    exposedTo: audience,
    registered,
  };
}

/**
 * Convenience for the common shape: tools that exist only while something is selected.
 * Returns a setter — call it with a new list on every selection change.
 *
 * Note the deferral. Below Chrome 153, unregistering a tool also cancels any of its
 * executions still in flight, so swapping the contextual set the instant a user clicks
 * can kill a call they are waiting on. This waits for quiet instead.
 */
export function contextualTools({ exposedTo, isBusy = () => false } = {}) {
  let session = null;
  let pending = null;
  let timer = null;

  const apply = (tools) => {
    session?.revoke();
    session = tools?.length ? federate({ tools, exposedTo, announce: false }) : null;
  };

  return function setTools(tools) {
    pending = tools;
    clearTimeout(timer);
    const attempt = () => {
      if (isBusy()) { timer = setTimeout(attempt, 120); return; }
      apply(pending);
    };
    attempt();
  };
}
