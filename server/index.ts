// Le pont entre le bureau et Claude Code. Il sert le bureau (dossier dist/) et ouvre une connexion
// WebSocket sur /ws. Il n'écoute que sur ton ordinateur (127.0.0.1), et refuse toute page qui ne vient
// pas du bureau lui-même : un site web ne peut pas lancer ton équipe à ta place.
//
//   node server/index.ts            le bureau sur http://localhost:4848
//   node server/index.ts --open     … et l'ouvre dans le navigateur
//   node server/index.ts --dev      seulement le pont (le bureau est servi par Vite, port 5174)
import type { ImageIn } from './attachments.ts';
import { existsSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientMsg, ServerMsg } from '../shared/protocol.ts';
import { Bureau } from './bureau.ts';
import { findClaude } from './claude.ts';
import { openPath } from './opener.ts';
import { html, Telegram } from './telegram.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const args = new Set(process.argv.slice(2));
const DEV = args.has('--dev');
const PORT = Number(process.env.PORT ?? 4848);
const HOST = '127.0.0.1';
const DEV_PORT = 5174;
// Origines supplémentaires autorisées à ouvrir le WebSocket (liste séparée par des virgules).
const BUREAU_ORIGINS = (process.env.BUREAU_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean);

const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
  "font-src 'self' data:", "media-src 'self' blob: data:", "worker-src 'self' blob:",
  `connect-src 'self' ws://localhost:${PORT} ws://127.0.0.1:${PORT}${BUREAU_ORIGINS.filter((o) => o.startsWith('https://')).map((o) => ` wss://${o.slice(8)}`).join('')}`, "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
].join('; ');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg',
  '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

// L'aperçu des sites faits par l'équipe : servis à part, dans un bac à sable (origine opaque) :
// leurs scripts tournent, mais ils ne peuvent ni lire le bureau, ni se connecter au pont.
const PREVIEW_CSP = "sandbox allow-scripts allow-forms allow-popups allow-modals; frame-ancestors 'self'";

const claude = await findClaude();
// la version du bureau compilé : un onglet resté ouvert se recharge quand elle change
const BUILD = (() => { try { return String(Math.round(statSync(path.join(DIST, 'index.html')).mtimeMs)); } catch { return 'dev'; } })();
const clients = new Set<WebSocket>();

function broadcast(m: ServerMsg) {
  const s = JSON.stringify(m);
  for (const c of clients) if (c.readyState === c.OPEN) c.send(s);
}

const bureau = new Bureau(claude, broadcast, process.env.BUREAU_DIR);
bureau.hookUrl = `http://${HOST}:${PORT}/hook`;
await bureau.init();

// Telegram : les alertes cochées dans l'onglet Suivi, et tes réponses à Max
const telegram = new Telegram({
  onMessage: (text, r) => {
    // « oui », « oui demande », « non » : la réponse à une permission en attente (sinon, un message pour Max)
    if (r.kind === 'perm' && bureau.hasPermissionAsk()) return bureau.answerLatestPermission(r.choice);
    // « résumé » ou « reprendre » : la réponse à l'avertissement avant de reprendre une longue séance
    if (r.kind === 'resume' && bureau.hasPendingResume()) return bureau.resumeChoice(r.choice).then(html);
    // 1A 2B, OK, KO : la réponse va à la mission qui a posé la question, même terminée
    return bureau.replyFromTelegram(text, r.kind === 'ok' || r.kind === 'ko' || r.kind === 'answers');
  },
  onPhotos: (caption, images) => bureau.photosFromTelegram(caption, images).then((r) => (r ? html(r) : r)),
  onDemande: (project, text) => bureau.remoteDemande(project, text),
  onStatus: () => bureau.statusText(),
  onStop: () => { bureau.stop(); return 'J’arrête l’équipe. ⏹'; },
  onRefresh: async () => html(await bureau.refreshQuota()),
  onStatusChange: (status) => broadcast({ t: 'telegram', status }),
  log: (msg) => console.log(`  ·  ${msg}`),
});
bureau.onNotify = (kind, text) => {
  if (!bureau.settings.follow.alerts[kind] || !telegram.status().linked) return;
  const icon = { crash: '🔴', question: '🙋', pause: '☕', done: '✅', blocked: '🟠', model: '🔁' }[kind];
  void telegram.send(`${icon} ${html(text)}`);
};
telegram.start();

// ── Le serveur web (le bureau compilé) ──
const server = http.createServer(async (req, res) => {
  const url0 = new URL(req.url ?? '/', 'http://x');
  if (url0.pathname === '/hook') { await hook(req, res); return; }
  if (url0.pathname.startsWith('/apercu/')) { await preview(url0, res); return; }
  if (DEV) { res.writeHead(404).end(`Mode développement : le bureau est sur http://localhost:${DEV_PORT}`); return; }
  try {
    const url = url0;
    let file = path.normalize(path.join(DIST, decodeURIComponent(url.pathname)));
    if (file !== DIST && !file.startsWith(DIST + path.sep)) { res.writeHead(403).end(); return; }
    if (!existsSync(file) || file === DIST || file.endsWith(path.sep)) file = path.join(DIST, 'index.html');
    const body = await readFile(file);
    const ext = path.extname(file);
    res.writeHead(200, {
      'Content-Type': TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      // aucun script venu d'ailleurs : même un lien piégé dans un rapport ne peut rien exécuter
      ...(ext === '.html' ? { 'Content-Security-Policy': CSP } : {}),
    });
    res.end(body);
  } catch {
    res.writeHead(500).end('Le bureau n’est pas compilé : lance « npm start ».');
  }
});

/**
 * /hook : le garde-fou de l'équipe (server/hook.ts, lancé par Claude Code avant chaque appel surveillé).
 * Seulement en POST, depuis cette machine, avec le jeton secret de la séance ; jamais depuis un navigateur.
 */
async function hook(req: http.IncomingMessage, res: http.ServerResponse) {
  const token = String(req.headers['x-bureau-hook'] ?? '');
  if (req.method !== 'POST' || req.headers.origin || !bureau.hookAllowed(token)) { res.writeHead(403).end(); return; }
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 2_000_000) { res.writeHead(413).end(); return; } }
  let reply;
  try { reply = await bureau.onHook(JSON.parse(body)); } catch (e) { reply = { exit: 2, stderr: `Le bureau n’a pas pu vérifier cet appel : ${e instanceof Error ? e.message : e}` }; }
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
}

/** /apercu/<mission>/<chemin> : un fichier de la mission, dans le bac à sable. */
async function preview(url: URL, res: http.ServerResponse) {
  try {
    const parts = url.pathname.split('/').slice(2).map((p) => decodeURIComponent(p));
    const missionId = parts.shift() ?? '';
    let rel = parts.join('/');
    if (!rel || rel.endsWith('/')) rel += 'index.html';
    const file = bureau.previewPath(missionId, rel);
    if (!file) { res.writeHead(404, { 'Content-Security-Policy': PREVIEW_CSP }).end('Introuvable dans le dossier de la mission.'); return; }
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Security-Policy': PREVIEW_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(500, { 'Content-Security-Policy': PREVIEW_CSP }).end();
  }
}

// ── La connexion avec le bureau ──
// Seul le bureau lui-même peut se connecter (et, en développement, la page servie par Vite).
const allowedOrigins = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`, ...(DEV ? [`http://localhost:${DEV_PORT}`, `http://127.0.0.1:${DEV_PORT}`] : []), ...BUREAU_ORIGINS]);
// les images jointes (5 par message, réduites par le navigateur) passent par le WebSocket
const wss = new WebSocketServer({ noServer: true, maxPayload: 40_000_000 });

server.on('upgrade', (req, socket, head) => {
  const origin = req.headers.origin ?? '';
  if (new URL(req.url ?? '/', 'http://x').pathname !== '/ws' || !allowedOrigins.has(origin)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', (ws) => {
  clients.add(ws);
  ws.on('close', () => clients.delete(ws));
  const send = (m: ServerMsg) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
  send({ ...bureau.hello(), build: BUILD } as ServerMsg);
  send({ t: 'telegram', status: telegram.status() });
  ws.on('message', async (data) => {
    let m: ClientMsg;
    try { m = JSON.parse(String(data)); } catch { return; }
    try {
      await handle(m, send);
    } catch (e) {
      send({ t: 'toast', kind: 'error', text: e instanceof Error ? e.message : String(e) });
    }
  });
});

const str = (v: unknown, max = 20000) => (typeof v === 'string' ? v.slice(0, max) : '');
/** les images jointes envoyées par le navigateur (le bureau revérifie format, nombre et poids) */
const images = (v: unknown): ImageIn[] => (Array.isArray(v) ? v.slice(0, 20).filter((x) => x && typeof x === 'object').map((x) => ({ type: str(x.type, 40), data: str(x.data, 21_000_000), caption: str(x.caption, 300), name: str(x.name, 200) })) : []);

async function handle(m: ClientMsg, send: (m: ServerMsg) => void) {
  switch (m.t) {
    case 'start':
      await bureau.start(str(m.prompt), { bypass: m.bypass === true, projectId: m.projectId ? str(m.projectId, 80) : undefined, contextFrom: m.contextFrom ? str(m.contextFrom, 40) : undefined, images: images(m.images) });
      break;
    case 'internal_files': {
      const missionId = str(m.missionId, 40);
      send({ t: 'internal_files', missionId, files: await bureau.internalFiles(missionId) });
      break;
    }
    case 'conversation': {
      const missionId = str(m.missionId, 40);
      send({ t: 'conversation', missionId, ...(await bureau.conversation(missionId)) });
      break;
    }
    case 'services_restart':
      send({ t: 'toast', kind: 'info', text: await bureau.restartServices(str(m.projectId, 40)) });
      break;
    case 'resume':
      // le bouton « Reprendre » : une longue séance demande d'abord ton accord
      await bureau.resume(str(m.missionId, 40), { check: true });
      break;
    case 'resume_choice':
      send({ t: 'toast', kind: 'info', text: await bureau.resumeChoice(m.choice === 'force' ? 'force' : 'summary', str(m.missionId, 40), typeof m.text === 'string' ? m.text.slice(0, 100_000) : undefined) });
      break;
    case 'refresh_quota':
      send({ t: 'toast', kind: 'info', text: await bureau.refreshQuota() });
      break;
    case 'say': {
      const imgs = images(m.images);
      if (imgs.length) await bureau.sayWithImages(str(m.text), imgs);
      else bureau.say(str(m.text));
      break;
    }
    case 'stop':
      bureau.stop();
      break;
    case 'answer':
      bureau.answer(str(m.requestId, 100), m.allow === true, m.scope === 'request' ? 'request' : 'once');
      break;
    case 'new':
      bureau.close();
      break;
    case 'open':
      bureau.open(str(m.missionId, 40), m.file ? str(m.file, 1000) : undefined);
      break;
    case 'open_root':
      bureau.openRoot(m.rules === true);
      break;
    case 'read': {
      const file = str(m.file, 1000);
      const version = m.version ? str(m.version, 120) : undefined;
      const { text, truncated } = await bureau.readText(str(m.missionId, 40), file, version);
      send({ t: 'file_text', missionId: m.missionId, file, text, truncated, version });
      break;
    }
    case 'versions': {
      const file = str(m.file, 1000);
      send({ t: 'versions', missionId: m.missionId, file, list: await bureau.versions(str(m.missionId, 40), file) });
      break;
    }
    case 'team_history':
      send({ t: 'team_history', entries: await bureau.teamHistory() });
      break;
    case 'replay': {
      const { mission, log } = await bureau.replay(str(m.missionId, 40));
      send({ t: 'replay', mission, log });
      break;
    }
    case 'settings':
      bureau.setSettings(m.settings ?? {});
      break;
    case 'agent_log': {
      const missionId = str(m.missionId, 40), who = str(m.who, 100);
      const limit = Math.max(50, Math.min(20000, Number(m.limit) || 200));
      // toujours une réponse (même en erreur) : la fiche n'attend jamais « Chargement… » pour rien
      try {
        const { entry, lines, total } = await bureau.history.agentLog(missionId, who, limit);
        send({ t: 'agent_log', missionId, who, entry, lines, total });
      } catch (e) {
        send({ t: 'agent_log', missionId, who, entry: null, lines: [], error: e instanceof Error ? e.message : String(e) });
      }
      break;
    }
    case 'history_search': {
      const q = str(m.q, 200), page = Math.max(0, Math.min(10000, Number(m.page) || 0));
      send({ t: 'history_page', q, page, ...bureau.history.search(q, page) });
      break;
    }
    case 'projects':
      send({ t: 'projects', list: await bureau.projectList() });
      break;
    case 'project_add':
      await bureau.addProject(str(m.path, 1000));
      break;
    case 'project_update':
      await bureau.updateProject(str(m.id, 40), m.patch && typeof m.patch === 'object' ? m.patch : {});
      break;
    case 'project_remove':
      await bureau.removeProject(str(m.id, 40));
      break;
    case 'browse':
      send({ t: 'browse', ...(await bureau.browse(str(m.path, 1000))) });
      break;
    case 'carnet':
      send({ t: 'carnet', carnet: await bureau.carnet(str(m.projectId, 40)) });
      break;
    case 'carnet_add': {
      const p = bureau.project(str(m.projectId, 40));
      if (!p) throw new Error('Ce projet n’existe plus.');
      await bureau.start(str(m.text), { projectId: p.id });
      send({ t: 'carnet', carnet: await bureau.carnet(p.id) });
      break;
    }
    case 'carnet_launch':
      await bureau.carnetLaunch(str(m.projectId, 40), str(m.id, 20));
      break;
    case 'map_update':
      await bureau.start('Mets à jour la carte du projet (à partir du diff depuis son commit, ou fais-la si elle n’existe pas). Rien d’autre.', { projectId: str(m.projectId, 40) });
      break;
    case 'validate':
      bureau.say(m.ok ? 'Valider' : `Modifier : ${str(m.text, 4000)}`);
      break;
    case 'tg_token':
      await telegram.setToken(str(m.token, 200));
      break;
    case 'tg_test':
      await telegram.test();
      break;
    case 'tg_unlink':
      await telegram.unlink();
      break;
    case 'relaunch':
      bureau.relaunch(str(m.who, 100));
      break;
  }
}

function listen(port: number) {
  server.once('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`  Le port ${port} est déjà pris : le bureau tourne peut-être déjà (http://localhost:${port}).`);
      process.exit(1);
    }
    throw e;
  });
  server.listen(port, HOST, () => {
    const url = `http://localhost:${port}`;
    console.log('');
    console.log('  🏢  Le Bureau des agents');
    console.log(`  ➜  ${DEV ? `Pont prêt (le bureau : http://localhost:${DEV_PORT})` : url}`);
    console.log(`  📁  Les missions : ${bureau.missionsDir}`);
    console.log(claude ? `  ✓  Claude Code ${claude.version} (${claude.path})` : '  ✗  Claude Code introuvable : le bureau tournera en démo.');
    console.log('  ⏹  Pour arrêter : Ctrl + C');
    console.log('');
    if (args.has('--open') && !DEV) {
      openPath(url);
    }
  });
}

listen(PORT);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    telegram.stop();
    bureau.shutdown();
    setTimeout(() => process.exit(0), 300);
  });
}
