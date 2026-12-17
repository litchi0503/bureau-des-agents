// Corrections 4 : Max repart à neuf entre deux étapes (etat.md), au seuil de 80 000 jetons et après une validation.
// Avec le faux « claude » (test/fake/claude.mjs) : rien n'est dépensé.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { OfficeEvent, ServerMsg } from '../shared/protocol.ts';

const root = mkdtempSync(path.join(os.tmpdir(), 'bureau-fresh-'));
process.env.BUREAU_MEM_FILE = '/nonexistent/meminfo'; // la mémoire réelle de la machine ne met pas les tests en pause
process.env.CLAUDE_CONFIG_DIR = path.join(root, 'claude');
const argsFile = path.join(root, 'args.jsonl');
process.env.FAKE_ARGS_FILE = argsFile;
const { Bureau } = await import('../server/bureau.ts');
const fake = { path: path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake', 'claude.mjs'), version: '2.1.327' };
const opened: InstanceType<typeof Bureau>[] = [];
after(() => { for (const b of opened) b.shutdown(); rmSync(root, { recursive: true, force: true }); });

async function until(ok: () => boolean, ms = 8000) {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error('délai dépassé');
    await new Promise((r) => setTimeout(r, 40));
  }
}

async function office(name: string) {
  const msgs: ServerMsg[] = [];
  const b = new Bureau(fake, (m) => msgs.push(m), path.join(root, name));
  await b.init();
  opened.push(b);
  return { b, msgs };
}

/** Toujours repartir à neuf en fin d'étape ou après une validation (pour tester le mécanisme, pas le seuil). */
const forceFresh = (b: object) => { (b as { freshNeeded: () => boolean }).freshNeeded = () => true; };

/** Les séances du faux claude : leurs messages, dans l'ordre (le premier message de chacune). */
const sessionsText = () => sessions().flatMap((x) => x.texts).join('\n');
function sessions(): { id: string; texts: string[] }[] {
  const dir = path.join(root, 'claude', 'projects', 'fake');
  return readdirSync(dir).map((f) => ({ id: f.replace(/\.jsonl$/, ''), texts: readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).text as string) }));
}
const launches = () => (existsSync(argsFile) ? readFileSync(argsFile, 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]).filter((a) => a.includes('stream-json') && a.includes('--input-format'));

test('Fin d’étape : Max écrit etat.md, le bureau ouvre une séance neuve qui contient etat.md et pas l’historique', async () => {
  const { b, msgs } = await office('etape');
  forceFresh(b); // le mécanisme de la séance neuve, quel que soit le contexte (le seuil a son propre test)
  const before = launches().length;
  await b.start('Première étape ETAPE : fais le point SECRET-HISTOIRE');
  await until(() => b.current?.mission.status === 'done');
  const m = b.current!.mission;
  const l = launches().slice(before);
  assert.equal(l.length, 2, 'deux séances : la première, puis une neuve');
  assert.ok(!l[1].includes('--resume'), 'la séance neuve ne reprend pas l’ancienne');
  const fresh = sessions().find((x) => x.id === m.sessionId)!;
  assert.match(fresh.texts[0], /\[Nouvelle séance\]/);
  assert.match(fresh.texts[0], /ETAT-OK/, 'etat.md est dans la nouvelle séance');
  assert.match(fresh.texts[0], /Passe à l’étape suivante/);
  assert.equal(fresh.texts.length, 1, 'rien d’autre de l’ancienne séance');
  // pour ton patron : même demande, et la ligne « [Étape terminée] » n'apparaît pas
  const says = msgs.filter((x): x is Extract<ServerMsg, { t: 'ev' }> => x.t === 'ev' && x.ev.k === 'say').map((x) => (x.ev as { text: string }).text);
  assert.ok(says.length >= 2);
  assert.ok(says.every((t) => !t.includes('[Étape terminée]')));
  assert.ok(!(m.final ?? '').includes('[Étape terminée]'));
  assert.equal(b.current!.mission.id, m.id);

  // une validation (ou une réponse) : encore une séance neuve, avec etat.md et le dernier message complet de Max
  const sid = m.sessionId;
  b.say('Valider');
  await until(() => b.current?.mission.status === 'done' && b.current.mission.sessionId !== sid);
  const third = sessions().find((x) => x.id === b.current!.mission.sessionId)!;
  assert.match(third.texts[0], /ETAT-OK/);
  assert.match(third.texts[0], /Ton dernier message à ton patron/);
  assert.match(third.texts[0], /Message de ton patron : Valider/);
  assert.doesNotMatch(third.texts[0], /SECRET-HISTOIRE.*SECRET-HISTOIRE/s, 'pas l’historique de la séance');
});

test('Seuil : au-delà de 80 000 jetons, le bureau demande etat.md, puis Max repart à neuf', async () => {
  process.env.FAKE_CONTEXT = '90000';
  try {
    const { b } = await office('seuil');
    const before = launches().length;
    await b.start('Une longue demande');
    // le bureau demande etat.md ; le tour de Max peut finir avant de le lire : etat.md arrive au tour suivant
    await until(() => b.current?.mission.status === 'done' && existsSync(path.join(b.current.mission.folder, 'etat.md')), 10000);
    const first = sessions().find((x) => x.texts[0] === 'Une longue demande')!;
    assert.ok(first.texts.some((t) => /dépasse 80 000 jetons/.test(t)), 'le bureau a demandé etat.md');
    b.say('La suite');
    await until(() => b.current?.mission.status === 'done' && launches().length - before === 2, 10000);
    const fresh = sessions().find((x) => x.id === b.current!.mission.sessionId)!;
    assert.match(fresh.texts[0], /\[Nouvelle séance\]/);
    assert.match(fresh.texts[0], /ETAT-OK/);
  } finally { delete process.env.FAKE_CONTEXT; }
});

test('Reprise : le bouton Reprendre repart de etat.md, même si l’ancienne séance a été effacée', async () => {
  const { b } = await office('reprise-etat');
  await b.start('Démarre ETAPE');
  await until(() => b.current?.mission.status === 'done');
  const m = b.current!.mission;
  b.close();
  rmSync(path.join(root, 'claude', 'projects', 'fake', `${m.sessionId}.jsonl`));
  assert.equal(await b.resume(m.id, { check: true }), true, 'pas d’avertissement ni d’échec : etat.md suffit');
  const before = launches().length;
  b.say('On continue');
  await until(() => b.current?.mission.status === 'done' && launches().length > before);
  assert.ok(!launches().at(-1)!.includes('--resume'));
  const s = sessions().find((x) => x.id === b.current!.mission.sessionId)!;
  assert.match(s.texts[0], /ETAT-OK/);
  assert.match(s.texts[0], /Message de ton patron : On continue/);
});

test('Carnet : la liste des demandes du projet, avec leur consommation (la plus récente d’abord)', async () => {
  process.env.FAKE_CONTEXT = '5000';
  try {
    const { b } = await office('carnet-conso');
    const dir = path.join(root, 'depot-conso');
    const { execFileSync } = await import('node:child_process');
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(dir, { recursive: true });
    const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    g('init', '-q', '-b', 'main'); g('config', 'user.name', 'Test'); g('config', 'user.email', 't@example.invalid');
    writeFileSync(path.join(dir, 'README.md'), '# t\n'); g('add', '.'); g('commit', '-q', '-m', 'départ');
    await b.addProject(dir);
    const p = (await b.projectList())[0];
    await b.updateProject(p.id, { chain: false, backlogFile: 'BACKLOG-libre.md' });
    await b.start('Première demande', { projectId: p.id });
    await until(() => b.current?.mission.status === 'done');
    await b.start('Deuxième demande', { projectId: p.id });
    await until(() => b.current?.mission.status === 'done');
    const c = await b.carnet(p.id);
    assert.equal(c.rows, null, 'le carnet du dépôt n’a pas de tableau lisible');
    assert.equal(c.requests.length, 2, 'la liste ne dépend pas du format du carnet');
    assert.deepEqual(c.requests.map((r) => r.id), ['D-002', 'D-001']);
    assert.ok(c.requests[0].tokens > 0);
    assert.ok(c.requests[0].cacheReadPct > 90);
    assert.equal(c.requests[0].top?.name, 'Max');
  } finally { delete process.env.FAKE_CONTEXT; }
});

test('Demande arrêtée ou plantée : sa consommation est gardée, et refaite depuis l’enregistrement si elle manque', async () => {
  process.env.FAKE_CONTEXT = '7000';
  try {
    const { b } = await office('conso-arret');
    await b.start('Une demande puis une attente');
    await until(() => (b.current?.mission.usage ? Object.keys(b.current.mission.usage.byModel).length > 0 : false));
    const id = b.current!.mission.id;
    b.say('SILENCE');
    b.close();
    const m = b.missions().find((x) => x.id === id)!;
    assert.equal(m.status, 'stopped');
    assert.ok(m.usage && Object.values(m.usage.byAgent).some((a) => a.tokens > 0), 'gardée à l’arrêt');
    // le bureau coupé avant la sauvegarde : la conso manque dans l'état, elle est refaite au démarrage
    delete m.usage;
    b.shutdown();
    const again = new Bureau(fake, () => {}, path.join(root, 'conso-arret'));
    await again.init();
    opened.push(again);
    const m2 = again.missions().find((x) => x.id === m.id)!;
    assert.ok(m2.usage && m2.usage.byAgent.chef.tokens >= 7000);
  } finally { delete process.env.FAKE_CONTEXT; }
});

test('Étape du carnet : quand Max passe à l’étape suivante, le bureau lui demande etat.md avant la séance neuve', async () => {
  const { b, msgs } = await office('etape-carnet');
  forceFresh(b); // le mécanisme de la séance neuve, quel que soit le contexte (le seuil a son propre test)
  const dir = path.join(root, 'depot-etape');
  const { execFileSync } = await import('node:child_process');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 'Test'); g('config', 'user.email', 't@example.invalid');
  writeFileSync(path.join(dir, 'README.md'), '# t\n'); g('add', '.'); g('commit', '-q', '-m', 'départ');
  await b.addProject(dir);
  const p = (await b.projectList())[0];
  await b.updateProject(p.id, { chain: false });
  // Max travaille encore (SILENCE) quand il change l'étape : le bureau lui demande etat.md, puis le relance à neuf
  await b.start('Analyse CARNET:Recherche SILENCE', { projectId: p.id });
  const sid = () => b.current?.mission.sessionId;
  await until(() => msgs.some((x) => x.t === 'ev' && x.ev.k === 'note' && /Questions → Recherche/.test((x.ev as { text: string }).text)));
  const first = sid();
  await until(() => b.current?.mission.status === 'done' && sid() !== first);
  const old = sessions().find((x) => x.id === first)!;
  assert.ok(old.texts.some((t) => /Tu passes de l’étape « Questions » à « Recherche »/.test(t)));
  const fresh = sessions().find((x) => x.id === sid())!;
  assert.match(fresh.texts[0], /ETAT-OK/);
});

test('Corrections 5 : un agent arrêté pendant la pause café est « Pause café », sans relance ni alerte « planté », puis repris', async () => {
  const { b, msgs } = await office('pause-agent');
  const alerts: string[] = [];
  (b as unknown as { notify: (k: string, t: string) => void }).notify = (k, t) => { alerts.push(`${k}:${t}`); };
  await b.start('Fais le lot AGENT');
  const evs = () => msgs.filter((m): m is Extract<ServerMsg, { t: 'ev' }> => m.t === 'ev').map((m) => m.ev);
  await until(() => evs().some((e) => e.k === 'act' && e.tool === 'Bash'));
  const agentId = (evs().find((e) => e.k === 'hire') as Extract<OfficeEvent, { k: 'hire' }>).id;
  const m = b.current!.mission;
  (b as unknown as { setQuota: (q: object) => void }).setQuota({ fiveHour: 0.9, resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600 });
  await until(() => b.pauseInfo()?.missionId === m.id && b.current?.mission.status !== 'working', 10000);
  const leave = evs().find((e) => e.k === 'leave' && e.who === agentId) as Extract<OfficeEvent, { k: 'leave' }>;
  assert.equal(leave.end, 'paused', 'classé Pause café');
  assert.ok(!evs().some((e) => e.k === 'state' && e.state === 'crashed'), 'jamais « Planté »');
  assert.ok(!alerts.some((a) => a.startsWith('crash')), 'pas d’alerte « planté »');
  assert.ok(!sessionsText().includes('Relance-le une seule fois'), 'pas de relance automatique');
  await until(() => b.history.search('', 0).entries.some((h) => h.id === agentId && h.status === 'paused'));
  // au reset : la demande reprend, Max confie à nouveau le lot A à un autre agent (« repris par »), qui vérifie l'état réel
  b.refreshGapMs = 0;
  process.env.FAKE_QUOTA = '0.2';
  assert.equal(await b.refreshQuota(), 'Reprise');
  delete process.env.FAKE_QUOTA;
  await until(() => evs().some((e) => e.k === 'replaced' && e.who === agentId));
  const rep = evs().find((e) => e.k === 'replaced') as Extract<OfficeEvent, { k: 'replaced' }>;
  assert.notEqual(rep.by, agentId);
  assert.match(sessionsText(), /git status/);
  b.stop();
});

test('Corrections 5 : un vrai plantage hors pause reste « Planté », alerté', async () => {
  const { b, msgs } = await office('vrai-plantage');
  const alerts: string[] = [];
  (b as unknown as { notify: (k: string, t: string) => void }).notify = (k, t) => { alerts.push(`${k}:${t}`); };
  await b.start('Fais le lot PLANTE');
  const evs = () => msgs.filter((m): m is Extract<ServerMsg, { t: 'ev' }> => m.t === 'ev').map((m) => m.ev);
  await until(() => evs().some((e) => e.k === 'leave'));
  const leave = evs().find((e) => e.k === 'leave') as Extract<OfficeEvent, { k: 'leave' }>;
  assert.equal(leave.ok, false);
  assert.equal(leave.end, undefined);
  await until(() => alerts.some((a) => a.startsWith('crash')));
});

test('Corrections 6 A1 : « Commande en cours depuis X min : npm test », et le journal se charge par 200', async () => {
  const { b, msgs } = await office('bloque-commande');
  await b.start('Fais le lot AGENT');
  const evs = () => msgs.filter((m): m is Extract<ServerMsg, { t: 'ev' }> => m.t === 'ev').map((m) => m.ev);
  await until(() => evs().some((e) => e.k === 'act' && e.tool === 'Bash'));
  const cur = b.current as unknown as { openActs: Map<string, { at: number }> };
  for (const a of cur.openActs.values()) a.at -= 15 * 60_000;
  (b as unknown as { watchdog: () => void }).watchdog();
  const st = evs().find((e) => e.k === 'state' && e.state === 'blocked') as Extract<OfficeEvent, { k: 'state' }>;
  assert.equal(st.cause, 'command');
  assert.match(st.reason ?? '', /^Commande en cours depuis 15 min : npm test$/);
  // une seule alerte par raison
  (b as unknown as { watchdog: () => void }).watchdog();
  assert.equal(evs().filter((e) => e.k === 'state' && e.state === 'blocked').length, 1);
  // le journal : les 200 derniers, et le total
  const m = b.current!.mission;
  const lines = Array.from({ length: 450 }, (_, i) => JSON.stringify({ at: i, type: 'action', detail: `ligne ${i}` })).join('\n');
  const { writeFileSync, mkdirSync } = await import('node:fs');
  mkdirSync(path.join(b.dir, '.bureau', 'historique', m.id), { recursive: true });
  writeFileSync(path.join(b.dir, '.bureau', 'historique', m.id, 'essai.jsonl'), lines + '\n');
  const r = await b.history.agentLog(m.id, 'essai');
  assert.equal(r.total, 450);
  assert.equal(r.lines.length, 200);
  assert.equal(r.lines[0].detail, 'ligne 449');
  assert.equal((await b.history.agentLog(m.id, 'essai', 400)).lines.length, 400);
  b.stop();
});

test('Corrections 6 A2 : un agent interrompu par un redémarrage quitte son poste, et compte comme « Interrompu »', async () => {
  const { b, msgs } = await office('interrompu');
  await b.start('Fais le lot AGENT');
  const evs = () => msgs.filter((m): m is Extract<ServerMsg, { t: 'ev' }> => m.t === 'ev').map((m) => m.ev);
  await until(() => evs().some((e) => e.k === 'act' && e.tool === 'Bash'));
  const id = (evs().find((e) => e.k === 'hire') as Extract<OfficeEvent, { k: 'hire' }>).id;
  const m = b.current!.mission;
  await new Promise((r) => setTimeout(r, 300));
  // le bureau coupé net (sans arrêt propre) : l'historique croit l'agent encore au travail
  b.shutdown();
  const again = new Bureau(fake, () => {}, path.join(root, 'interrompu'));
  await again.init();
  opened.push(again);
  const rec = readFileSync(path.join(again.dir, '.bureau', 'missions', `${m.id}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).ev);
  const leave = rec.find((e: OfficeEvent) => e.k === 'leave' && e.who === id) as Extract<OfficeEvent, { k: 'leave' }>;
  assert.equal(leave?.end, 'interrupted');
  assert.equal(again.history.search('', 0).entries.find((h) => h.id === id)?.status, 'interrupted');
});

test('Corrections 6 A2 : le compteur ne compte que les agents attendus, et Max dit ce qu’il fait', async () => {
  const { expected, chefDoing } = await import('../shared/doing.ts');
  const a = (status: string) => ({ status });
  const s = { order: ['x', 'y', 'z'], agents: { x: a('done'), y: a('failed'), z: a('working') }, check: null, chef: { act: null } } as never;
  assert.deepEqual(expected(s), { expected: 2, working: 1 });
  assert.equal(chefDoing(s, Date.now()), 'J’attends l’équipe : 1 rapport sur 2');
  const now = Date.now();
  const idle = { order: ['y'], agents: { y: a('failed') }, check: null, chef: { act: { kind: 'bash', label: 'Je lance « git commit »', detail: 'git commit -m x', at: now - 1000 } } } as never;
  assert.equal(chefDoing(idle, now), 'Je commite');
  assert.equal(chefDoing({ ...(idle as object), check: { name: 'Tests', state: 'running' }, chef: { act: null } } as never, now), 'Vérification avant merge : tests');
  assert.equal(chefDoing({ ...(idle as object), chef: { act: null } } as never, now), 'Je réfléchis');
});

test('Corrections 6 A3 : le hook refuse les tests en parallèle, et une seule commande longue à la fois', async () => {
  const { b } = await office('verrou');
  await b.start('SILENCE au travail');
  await until(() => !!b.current?.live?.norm.started);
  const bash = (command: string, id: string, extra: object = {}) => b.onHook({ tool_name: 'Bash', tool_input: { command, ...extra }, tool_use_id: id });
  const par = await bash('npx vitest run a.test.ts & npx vitest run b.test.ts', 't0');
  assert.equal(par.exit, 2);
  assert.match(par.stderr ?? '', /--no-file-parallelism/);
  assert.equal((await bash('npm test', 't-bg', { run_in_background: true })).exit, 2);
  assert.notEqual((await bash('npm test > interne/t.log 2>&1', 't1')).exit, 2);
  const busy = await bash('npm run build', 't2');
  assert.equal(busy.exit, 2);
  assert.match(busy.stderr ?? '', /^Une suite tourne déjà \(Max, tests, depuis 1 min\) : attends sa fin\.$/);
  // la commande finie (act_done), le verrou est libre
  (b as unknown as { onEvent: (c: unknown, e: object) => void }).onEvent(b.current, { k: 'act_done', who: 'chef', id: 't1', ok: true });
  assert.notEqual((await bash('npm run build', 't3')).exit, 2);
  b.stop();
});

test('Corrections 6 A4 : pause mémoire au-dessus du seuil (le hook fait patienter), alerte, reprise sous 70 %', async () => {
  const { b, msgs } = await office('memoire');
  const { writeFileSync } = await import('node:fs');
  const mem = path.join(root, 'meminfo');
  const setMem = (pct: number) => writeFileSync(mem, `MemTotal:       16000000 kB\nMemFree:          100000 kB\nMemAvailable:   ${Math.round(16000000 * (1 - pct / 100))} kB\n`);
  const alerts: string[] = [];
  (b as unknown as { notify: (k: string, t: string) => void }).notify = (k, t) => { alerts.push(`${k}:${t}`); };
  b.memFile = mem;
  b.memWaitStepMs = 30;
  setMem(50); b.memTick();
  assert.equal(b.memInfo().pct, 50);
  await b.start('Fais le lot AGENT');
  const evs = () => msgs.filter((m): m is Extract<ServerMsg, { t: 'ev' }> => m.t === 'ev').map((m) => m.ev);
  await until(() => evs().some((e) => e.k === 'act' && e.tool === 'Bash'));
  setMem(90); b.memTick();
  assert.ok(b.memInfo().paused);
  assert.ok(msgs.some((m) => m.t === 'memory' && m.memory.paused));
  assert.match(alerts.find((a) => a.startsWith('pause:')) ?? '', /Pause mémoire : l’ordinateur utilise 90 %.*Les plus gourmands : .+ Mo/);
  // une commande pendant la pause attend la reprise
  let done = false;
  const hook = b.onHook({ tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'm1' }).then((r) => { done = true; return r; });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(done, false, 'la commande patiente');
  setMem(80); b.memTick();
  assert.ok(b.memInfo().paused, 'pas de reprise au-dessus de 70 %');
  setMem(65); b.memTick();
  assert.notEqual((await hook).exit, 2);
  assert.equal(b.memInfo().paused, false);
  // un agent qui s'arrête pendant une pause mémoire : « Pause mémoire », pas « Planté »
  setMem(92); b.memTick();
  b.close();
  await until(() => evs().some((e) => e.k === 'leave'));
  const leave = evs().find((e) => e.k === 'leave') as Extract<OfficeEvent, { k: 'leave' }>;
  assert.equal(leave.end, 'memory');
  setMem(40); b.memTick();
});

test('Corrections 6 A6 : services injoignables, la demande attend ; « Relancer les services » relance, revérifie et lance', async () => {
  const net = await import('node:net');
  const { b, msgs } = await office('services');
  const dir = path.join(root, 'depot-services');
  const { execFileSync } = await import('node:child_process');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 'Test'); g('config', 'user.email', 't@example.invalid');
  writeFileSync(path.join(dir, 'README.md'), '# t\n'); g('add', '.'); g('commit', '-q', '-m', 'départ');
  // un port libre, fermé pour l'instant
  const port = await new Promise<number>((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => r(p)); }); });
  await b.addProject(dir);
  const p = (await b.projectList())[0];
  await b.updateProject(p.id, { chain: false, services: [{ name: 'Redis', host: '127.0.0.1', port, type: 'redis' }], restartCmd: 'true' });
  await assert.rejects(b.start('Une demande', { projectId: p.id }), new RegExp(`Redis injoignable sur 127.0.0.1:${port}.*Relancer les services`));
  assert.ok(msgs.some((m) => m.t === 'services' && m.down.length === 1 && m.canRestart));
  assert.equal(b.current, null, 'ni agent ni test');
  // les services reviennent (la « relance ») : le bureau revérifie et lance la demande qui attendait
  const redis = net.createServer((sock) => sock.on('data', () => sock.write('+PONG\r\n'))).listen(port, '127.0.0.1');
  await new Promise((r) => redis.once('listening', r));
  try {
    assert.match(await b.restartServices(p.id), /tout répond, l’équipe reprend/);
    await until(() => b.current?.mission.status === 'done');
    assert.ok(msgs.some((m) => m.t === 'services' && m.down.length === 0));
  } finally { redis.close(); }
});

test('Corrections 6 A7 : supprimer ou écraser un fichier suivi par Git demande la permission ; un fichier non suivi reste libre', async () => {
  const { b, msgs } = await office('suppressions');
  const dir = path.join(root, 'depot-suppr');
  const { execFileSync } = await import('node:child_process');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 'Test'); g('config', 'user.email', 't@example.invalid');
  writeFileSync(path.join(dir, 'a.txt'), 'a'); writeFileSync(path.join(dir, 'src', 'x.ts'), 'x'); writeFileSync(path.join(dir, 'src', 'y.ts'), 'y');
  g('add', '.'); g('commit', '-q', '-m', 'départ');
  writeFileSync(path.join(dir, 'libre.txt'), 'pas suivi');
  await b.addProject(dir);
  const p = (await b.projectList())[0];
  await b.updateProject(p.id, { chain: false, access: 'branch' });
  await b.start('SILENCE au travail', { projectId: p.id });
  await until(() => !!b.current?.live?.norm.started);
  const evs = () => msgs.filter((m): m is Extract<ServerMsg, { t: 'ev' }> => m.t === 'ev').map((m) => m.ev);
  const asks = () => evs().filter((e): e is Extract<OfficeEvent, { k: 'ask' }> => e.k === 'ask');
  const bash = (command: string) => b.onHook({ tool_name: 'Bash', tool_input: { command }, cwd: dir });
  // un fichier non suivi : libre
  assert.notEqual((await bash('rm libre.txt')).exit, 2);
  assert.equal(asks().length, 0);
  // rm d'un fichier suivi : la permission, avec le fichier ; « non » refuse
  const r1 = bash('rm -f a.txt');
  await until(() => asks().length === 1);
  assert.match(asks()[0].label, /^Supprimer un fichier suivi par Git : a\.txt$/);
  b.answer(asks()[0].requestId, false);
  assert.equal((await r1).exit, 2);
  // un dossier : ses fichiers suivis ; « oui » laisse passer
  const r2 = bash('rm -rf src');
  await until(() => asks().length === 2);
  assert.match(asks()[1].label, /^Supprimer 2 fichiers suivis par Git : src\/x\.ts, src\/y\.ts$/);
  b.answer(asks()[1].requestId, true);
  assert.notEqual((await r2).exit, 2);
  // git rm et mv qui écrase
  const r3 = bash('git rm a.txt'); await until(() => asks().length === 3); b.answer(asks()[2].requestId, false); await r3;
  writeFileSync(path.join(dir, 'neuf.txt'), 'n');
  const r4 = bash('mv neuf.txt a.txt'); await until(() => asks().length === 4);
  assert.match(asks()[3].label, /a\.txt/);
  b.answer(asks()[3].requestId, false); await r4;
  b.stop();
});

test('Corrections 6 B9 : le pôle Communication (communicant), ses outils, ses compétences listées, et ses fiches en lecture seule', async () => {
  const { agentsJson, COMM_SKILLS_DIR, chefPrompt } = await import('../server/team.ts');
  const { defaultSettings } = await import('../shared/settings.ts');
  const s = defaultSettings();
  assert.deepEqual([s.team.communication.model, s.team.communication.effort, s.team.communication.places], ['sonnet', 'medium', 3]);
  const team = JSON.parse(agentsJson(s));
  const c = team.communicant;
  assert.deepEqual(c.tools, ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebSearch', 'WebFetch']);
  assert.match(c.description, /^Communication : posts Instagram, Facebook et LinkedIn/);
  assert.match(c.prompt, /ne publies jamais/);
  assert.match(c.prompt, /linkedin\.md/);
  assert.match(chefPrompt('', s), /communicant \(pôle Communication\)/);
  const { b } = await office('communication');
  await b.start('SILENCE trois posts');
  await until(() => !!b.current?.live?.norm.started);
  const r = await b.onHook({ tool_name: 'Write', tool_input: { file_path: path.join(COMM_SKILLS_DIR, 'linkedin.md'), content: 'x' } });
  assert.equal(r.exit, 2);
  b.stop();
});

test('Corrections 6 B11 : conversation.jsonl garde tout (toi, Max en entier, séances), et se reconstruit pour une ancienne demande', async () => {
  const { b, msgs } = await office('conv');
  forceFresh(b); // le mécanisme de la séance neuve, quel que soit le contexte (le seuil a son propre test)
  await b.start('Première étape ETAPE : fais le point CONV-DEBUT');
  await until(() => b.current?.mission.status === 'done');
  const m = b.current!.mission;
  b.say('Valider CONV-SUITE');
  await until(() => b.current?.mission.status === 'done' && msgs.filter((x) => x.t === 'ev' && x.ev.k === 'say').length >= 3);
  await new Promise((r) => setTimeout(r, 200));
  const c = await b.conversation(m.id);
  const mine = c.lines.filter((l) => l.who === 'toi').map((l) => l.text);
  assert.ok(mine.some((t) => t.includes('CONV-DEBUT')), 'ta demande, telle que tu l’as écrite');
  assert.ok(!mine.some((t) => t.startsWith('[Demande')), 'sans le contexte ajouté par le bureau');
  assert.ok(mine.some((t) => t === 'Valider CONV-SUITE'));
  assert.ok(c.lines.some((l) => l.kind === 'session'), 'le séparateur « Nouvelle séance »');
  // chaque message de Max est là, en entier
  const says = msgs.filter((x): x is Extract<ServerMsg, { t: 'ev' }> => x.t === 'ev' && x.ev.k === 'say' && (x.ev as { who: string }).who === 'chef').map((x) => (x.ev as { text: string }).text.trim()).filter(Boolean);
  const maxLines = c.lines.filter((l) => l.who === 'max').map((l) => l.text.trim());
  for (const t of says) assert.ok(maxLines.includes(t), `message de Max gardé en entier : ${t.slice(0, 40)}`);
  assert.ok(c.lines.every((l) => typeof l.at === 'number' && (l.via === 'bureau' || l.via === 'telegram')));
  // la conversation et etat.md ne sont pas des rendus
  const files = msgs.filter((x) => x.t === 'ev' && x.ev.k === 'file').map((x) => ((x as Extract<ServerMsg, { t: 'ev' }>).ev as unknown as { path: string }).path);
  assert.ok(!files.includes('conversation.jsonl') && !files.includes('etat.md'));
  // une ancienne demande (sans conversation.jsonl) : reconstruite depuis son enregistrement
  rmSync(path.join(m.folder, 'conversation.jsonl'));
  const old = await b.conversation(m.id);
  assert.equal(old.rebuilt, true);
  assert.ok(old.lines.some((l) => l.who === 'toi' && l.text.includes('CONV-DEBUT')));
  assert.ok(old.lines.some((l) => l.who === 'max'));
});

test('Corrections 6 B13 : le texte relu dans la fenêtre de reprise remplace celui gardé ; B12 : les notes internes sur demande', async () => {
  const { b } = await office('reprise');
  await b.start('Une demande courte');
  await until(() => b.current?.mission.status === 'done');
  const m = b.current!.mission;
  mkdirSync(path.join(m.folder, 'interne', 'logs'), { recursive: true });
  writeFileSync(path.join(m.folder, 'interne', 'logs', 'tests.log'), 'ok');
  const internal = await b.internalFiles(m.id);
  assert.deepEqual(internal.map((f) => f.path), ['interne/logs/tests.log']);
  await b.resumeChoice('summary', m.id, '  TEXTE-RELU-ET-MODIFIE  ');
  await until(() => !!b.current && b.current.mission.id !== m.id && b.current.mission.status === 'done', 15000);
  assert.match(sessionsText(), /répondre à ce message de ton patron : « TEXTE-RELU-ET-MODIFIE »/);
});

test('Corrections 6 B14 : images jointes à la demande, liste pour Max, Max ne les ouvre pas, 10 au plus par agent', async () => {
  const { b } = await office('images');
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(80)]).toString('base64');
  await b.start('Refais la vitrine IMAGES', { images: [{ type: 'image/jpeg', data: jpg, caption: 'la vitrine actuelle' }] });
  await until(() => b.current?.mission.status === 'done');
  const m = b.current!.mission;
  const files = readdirSync(path.join(m.folder, 'pieces-jointes'));
  assert.equal(files.length, 1);
  assert.match(readFileSync(path.join(m.folder, 'pieces-jointes.md'), 'utf8'), /la vitrine actuelle/);
  assert.match(sessionsText(), /\[Pièces jointes\] Ton patron a joint 1 image, dans le dossier de la demande : pieces-jointes\/[\d-]+\.jpg \(« la vitrine actuelle »\)/);
  const conv = await b.conversation(m.id);
  const first = conv.lines.find((l) => l.who === 'toi')!;
  assert.equal(first.text, 'Refais la vitrine IMAGES', 'ta demande sans la liste ajoutée pour Max');
  assert.deepEqual(first.images, [`pieces-jointes/${files[0]}`]);
  // un mauvais format : refusé avant de créer la demande
  await assert.rejects(b.start('Autre', { images: [{ type: 'image/jpeg', data: Buffer.from('texte').toString('base64') }] }), /format/);
  // le hook : Max n'ouvre pas les images ; un brief qui en cite 11 est refusé
  b.say('Encore une retouche AGENT');
  await until(() => !!b.current?.live && b.current.mission.status === 'working');
  const r1 = await b.onHook({ tool_name: 'Read', tool_input: { file_path: path.join(m.folder, 'pieces-jointes', files[0]) }, tool_use_id: 'r1' });
  assert.equal(r1.exit, 2);
  assert.match(r1.stderr ?? '', /pour tes agents/);
  const prompt = Array.from({ length: 11 }, (_, i) => `pieces-jointes/2026-12-17-${i + 1}.jpg`).join(' ');
  const r2 = await b.onHook({ tool_name: 'Agent', tool_input: { subagent_type: 'designer', description: 'Vitrine', prompt }, tool_use_id: 'a1' });
  assert.equal(r2.exit, 2);
  assert.match(r2.stderr ?? '', /10 images jointes au plus par agent/);
  b.close();
  await new Promise((r) => setTimeout(r, 500));
});

test('Repartir à neuf : en fin d’étape ou après une validation, Max garde sa séance sous 40 000 jetons (etat.md écrit) ; au-delà du seuil réglé, séance neuve', async () => {
  process.env.FAKE_CONTEXT = '30000';
  try {
    const { b, msgs } = await office('seuil-etape');
    const before = launches().length;
    await b.start('Première étape ETAPE : petit contexte SEUIL-UN');
    await until(() => b.current?.mission.status === 'done');
    const m = b.current!.mission;
    const sid = m.sessionId;
    assert.ok(existsSync(path.join(m.folder, 'etat.md')), 'etat.md est quand même écrit');
    assert.equal(launches().length - before, 1, 'une seule séance');
    const s1 = sessions().find((x) => x.id === sid)!;
    assert.ok(s1.texts.some((t) => /etat\.md est à jour\. Passe à l’étape suivante du déroulé, dans cette séance/.test(t)), 'Max continue dans sa séance');
    assert.ok(msgs.some((x) => x.t === 'ev' && x.ev.k === 'note' && /garde sa séance \(contexte de 30\s000 jetons/.test((x.ev as { text: string }).text)));
    // après une validation : toujours la même séance
    b.say('Valider SEUIL-DEUX');
    await until(() => b.current?.mission.status === 'done' && sessions().find((x) => x.id === sid)!.texts.some((t) => t.includes('SEUIL-DEUX')));
    assert.equal(b.current!.mission.sessionId, sid);
    assert.ok(launches().slice(before).every((a, i) => i === 0 || a.includes('--resume')), 'aucune séance neuve');

    // le seuil se règle : à 20 000 jetons, le même contexte (30 000) fait repartir à neuf
    b.setSettings({ freshAt: 20_000 });
    const before2 = launches().length;
    await b.start('Deuxième étape ETAPE : seuil abaissé SEUIL-TROIS');
    await until(() => b.current?.mission.status === 'done' && b.current.mission.id !== m.id);
    const l2 = launches().slice(before2);
    assert.equal(l2.length, 2, 'la séance de départ, puis une neuve');
    assert.ok(!l2[1].includes('--resume'));
    assert.match(sessions().find((x) => x.id === b.current!.mission.sessionId)!.texts[0], /\[Nouvelle séance\]/);
    // une valeur hors des choix proposés est ignorée
    b.setSettings({ freshAt: 12345 });
    assert.equal(b.settings.freshAt, 20_000);
  } finally { delete process.env.FAKE_CONTEXT; }
});
