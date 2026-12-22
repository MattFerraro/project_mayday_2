import { readFile, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { type Plugin, defineConfig } from 'vite';
import { askClaude } from './cli/claudeAdmiral.ts';
import { admiralBriefing } from './src/command/briefing.ts';
import { type Recording, SEASON } from './src/command/campaign.ts';

const MODELS = new Set(['claude-opus-5-6', 'claude-sonnet-5-6']);
const body = async (request: IncomingMessage): Promise<unknown> => {
  let text = '';
  for await (const chunk of request) { text += chunk; if (text.length > 4e6) throw new Error('too large'); }
  return JSON.parse(text);
};

/**
 * Lets the page on this computer play against Claude models and save battles. Development only: nothing here exists in
 * a built copy. Requests must come from the page itself, so other websites cannot spend the membership.
 */
function admirals(): Plugin {
  let calls = 0;
  const handle = (route: string, work: (request: IncomingMessage) => Promise<unknown>) => async (request: IncomingMessage, response: ServerResponse) => {
    const origin = request.headers.origin, local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(request.headers.host ?? '');
    if (request.method !== 'POST' || !local || !origin || new URL(origin).host !== request.headers.host) { response.statusCode = 403; response.end('Not allowed'); return; }
    try { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(await work(request))); }
    catch (error) { console.error(route, error); response.statusCode = 500; response.end(String((error as Error).message)); }
  };
  return {
    name: 'mayday-admirals', apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api/admiral', handle('admiral', async (request) => {
        const { model, briefing, setup, question } = (await body(request)) as { model: string; briefing: { bearing: number; fleet: string }; setup: Recording['setup']; question: string };
        if (!MODELS.has(model)) throw new Error('Unknown model');
        if (++calls > 1500) throw new Error('1500 calls since the server started; restart it to allow more');
        return (await askClaude(model, admiralBriefing(briefing, setup), question)).answer;
      }));
      server.middlewares.use('/api/battles', handle('battles', async (request) => {
        const r = (await body(request)) as Recording;
        if (!r.result || !Array.isArray(r.decisions)) throw new Error('Not a finished battle');
        const names: Record<string, string> = { 'claude-opus-5-6': 'Opus 5.6', 'claude-sonnet-5-6': 'Sonnet 5.6', scripted: 'Scripted admiral' };
        const nice = (n: string) => names[n] ?? String(n).slice(0, 30), slug = (n: string) => nice(n).toLowerCase().replace(/ 5\.6| admiral/g, '').replace(/[^a-z0-9]+/g, '-');
        const list = JSON.parse(await readFile('public/battles/index.json', 'utf8')) as { id: string }[];
        const base = `${Number(r.setup.seed)}-${slug(r.admirals.blue)}-vs-${slug(r.admirals.red)}`;
        let id = base;
        for (let n = 2; list.some((b) => b.id === id); n++) id = `${base}-${n}`;
        await writeFile(`public/battles/${id}.json`, JSON.stringify(r));
        list.push({ id, blue: nice(r.admirals.blue), red: nice(r.admirals.red), seed: Number(r.setup.seed), minutes: Math.round(r.result.time / 60), season: SEASON } as { id: string });
        await writeFile('public/battles/index.json', JSON.stringify(list, null, 1));
        return { id };
      }));
    },
  };
}
export default defineConfig({ plugins: [admirals()], server: { watch: { ignored: ['**/public/battles/**', '**/replays/**'] } } });
