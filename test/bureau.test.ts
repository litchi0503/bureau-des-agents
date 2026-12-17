// Le bureau de bout en bout, avec un faux « claude » (test/fake/claude.mjs) : rien n'est dépensé.
// Reprendre une mission, séance effacée, dossiers des demandes d'un projet, état Interrompu, enchaînement,
// réponses Telegram, permissions demandées par le hook.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { OfficeEvent, ServerMsg } from '../shared/protocol.ts';
import { SERENA_VERSION } from '../shared/serena.ts';

const root = mkdtempSync(path.join(os.tmpdir(), 'bureau-test-'));
process.env.BUREAU_MEM_FILE = '/nonexistent/meminfo'; // la mémoire réelle de la machine ne met pas les tests en pause
process.env.CLAUDE_CONFIG_DIR = path.join(root, 'claude');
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
  const alerts: string[] = [];
  b.onNotify = (_k, text) => alerts.push(text);
  await b.init();
  opened.push(b);
  const evs = () => msgs.filter((m): m is Extract<ServerMsg, { t: 'ev' }> => m.t === 'ev').map((m) => m.ev);
  return { b, msgs, alerts, evs };
}

function repo(name: string) {
  const dir = path.join(root, 'depots', name);
  mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'Test');
  g('config', 'user.email', 'test@example.invalid');
  writeFileSync(path.join(dir, 'README.md'), '# test\n');
  g('add', '.');
  g('commit', '-q', '-m', 'départ');
  return dir;
}

const done = (b: InstanceType<typeof Bureau>) => () => b.current?.mission.status === 'done';

test('Reprendre : la même séance revient, et Max se souvient de la demande', async () => {
  const { b, msgs } = await office('reprise');
  await b.start('Écris un poème sur les chats');
  await until(done(b));
  const m = b.current!.mission;
  assert.ok(m.sessionId);
  b.close();
  assert.equal(b.current?.mission.id, undefined);
  assert.equal(await b.resume(m.id), true);
  assert.equal(b.current?.mission.id, m.id);
  assert.ok(msgs.some((x) => x.t === 'hello' && x.current?.mission.id === m.id), 'le navigateur reçoit la mission reprise');
  b.say('Tu te souviens de ma demande ?');
  await until(() => b.current?.mission.status === 'done' && /souviens de ta première demande : « Écris un poème sur les chats »/.test(b.current.mission.final ?? '') && /Tu te souviens/.test(b.current.mission.final ?? ''));
  assert.equal(b.current?.mission.sessionId, m.sessionId, 'même séance');

  // la séance n'existe plus : le bureau le dit et propose une nouvelle demande avec le contexte
  b.close();
  unlinkSync(path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', 'fake', `${m.sessionId}.jsonl`));
  assert.equal(await b.resume(m.id), false);
  const failed = msgs.find((x) => x.t === 'resume_failed');
  assert.ok(failed && failed.t === 'resume_failed' && failed.missionId === m.id);
  await b.start('Continue le poème', { contextFrom: m.id });
  await until(done(b));
  assert.match(b.current!.mission.final ?? '', /prend la suite de « Écris un poème sur les chats »/);
  assert.equal(b.current!.mission.contextFrom, m.id);
});

test('Projet : les demandes sont rangées dans Projets/<projet>/demandes/, et la suivante lit la précédente', async () => {
  const { b } = await office('projet');
  const dir = repo('erp');
  await b.addProject(dir);
  const p = (await b.projectList())[0];
  await b.updateProject(p.id, { chain: false });
  await b.start('Analyse le module factures', { projectId: p.id });
  await until(done(b));
  const first = b.current!.mission;
  const home = path.join(b.dir, 'Projets', 'erp', 'demandes');
  assert.equal(path.dirname(first.folder), home);
  assert.match(path.basename(first.folder), /^D-001 · Analyse le module factures$/);
  assert.equal(first.requestId, 'D-001');
  writeFileSync(path.join(first.folder, 'rapport.md'), 'Fait : analyse.\nDécision demandée : aucune.\n');
  // un rendu interne n'est pas montré comme un rendu
  mkdirSync(path.join(first.folder, 'interne'), { recursive: true });
  writeFileSync(path.join(first.folder, 'interne', 'revue.md'), 'OK');
  await new Promise((r) => setTimeout(r, 700));
  assert.ok(first.files.some((f) => f.name === 'rapport.md'));
  assert.ok(!first.files.some((f) => f.path.startsWith('interne')));
  await b.start('Ajoute un export CSV', { projectId: p.id });
  const second = b.current!;
  assert.match(path.basename(second.mission.folder), /^D-002 /);
  assert.equal(second.brief?.lastRequest?.folder, 'D-001 · Analyse le module factures');
  assert.match(second.brief?.lastRequest?.report ?? '', /Fait : analyse/);
  await until(done(b));
  const carnet = await b.carnet(p.id);
  assert.equal(carnet.missions['D-001']?.missionId, first.id);
  // les missions sans projet gardent le dossier Missions/
  b.close();
  await b.start('Une liste de courses');
  assert.equal(path.dirname(b.current!.mission.folder), b.missionsDir);
  await until(done(b));
});

test('Enchaîner les demandes : la suivante du carnet démarre seule (et pas si c’est désactivé)', async () => {
  const { b, alerts } = await office('chaine');
  await b.addProject(repo('chaine'));
  const p = (await b.projectList())[0];
  assert.notEqual(p.chain, false, 'activé par défaut');
  await b.carnetAdd(b.project(p.id)!, 'Deuxième demande du carnet', 'la première');
  await b.start('Première demande', { projectId: p.id });
  await until(() => b.current?.mission.prompt === 'Deuxième demande du carnet', 10000);
  assert.ok(alerts.some((a) => /^Je passe à D-001 : Deuxième demande du carnet/.test(a)), alerts.join(' | '));
  assert.equal(b.current?.mission.requestId, 'D-001');
  await until(done(b));
  // une question en attente : on n'enchaîne pas ; désactivé : on attend « Lancer »
  await b.carnetAdd(b.project(p.id)!, 'Troisième', 'x');
  await b.start('Une demande avec QUESTION', { projectId: p.id });
  await until(done(b));
  await new Promise((r) => setTimeout(r, 2000));
  assert.match(b.current!.mission.prompt, /QUESTION/);
  await b.updateProject(p.id, { chain: false });
  await b.start('Encore une', { projectId: p.id });
  await until(done(b));
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(b.current!.mission.prompt, 'Encore une');
});

test('Telegram : la réponse va à la mission qui a posé la question, même terminée', async () => {
  const { b } = await office('telegram');
  await b.start('Prépare un menu QUESTION');
  await until(done(b));
  const asker = b.current!.mission;
  b.close();
  await b.start('Autre chose sans question');
  await until(done(b));
  const r = await b.replyFromTelegram('Mes réponses : 1) A. (réponse envoyée par Telegram)', true);
  assert.match(r, /Transmis à Max/);
  assert.equal(b.current?.mission.id, asker.id);
  await until(() => b.current?.mission.status === 'done' && /Mes réponses/.test(b.current.mission.final ?? ''));
  assert.match(b.current!.mission.final ?? '', /première demande : « Prépare un menu QUESTION »/);
});

test('Hook : lecture seule permise, permission demandée (une fois / pour la demande / non), refus expliqué', async () => {
  const { b, evs, alerts } = await office('hook');
  await b.addProject(repo('hook'));
  const p = (await b.projectList())[0];
  await b.updateProject(p.id, { chain: false });
  await b.start('SILENCE', { projectId: p.id });
  await until(() => !!b.current?.live?.norm.started);
  const hook = (command: string) => b.onHook({ tool_name: 'Bash', tool_input: { command } });
  const read = await hook('git status && git log --oneline | head -3');
  assert.equal(read.exit, 0);
  assert.match(read.stdout ?? '', /"permissionDecision":"allow"/);
  // une permission : la main levée, la commande exacte, et la question sur Telegram
  const pending = hook('docker compose up -d');
  await until(() => evs().some((e) => e.k === 'ask' && e.scoped === true));
  const ask = evs().find((e): e is Extract<OfficeEvent, { k: 'ask' }> => e.k === 'ask')!;
  assert.equal(ask.detail, 'docker compose up -d');
  assert.ok(alerts.some((a) => /demande la permission/.test(a) && /docker compose up -d/.test(a)));
  b.answer(ask.requestId, true, 'request');
  assert.equal((await pending).exit, 0);
  // « Oui pour cette demande » : plus de question pour docker
  assert.equal((await hook('docker compose logs')).exit, 0);
  // « Non » par Telegram
  const pending2 = hook('ssh prod uptime');
  await until(() => b.hasPermissionAsk());
  assert.match(b.answerLatestPermission('no'), /Refusé/);
  const no = await pending2;
  assert.equal(no.exit, 2);
  assert.match(no.stderr ?? '', /ne réessaie pas/);
  // toujours refusé, avec l'alternative
  const force = await hook('git push --force origin main');
  assert.equal(force.exit, 2);
  assert.match(force.stderr ?? '', /lecture seule/);
  b.stop();
});

test('Au redémarrage : les agents d’une demande coupée passent à « Interrompu »', async () => {
  const first = await office('coupure');
  await first.b.start('SILENCE pendant que le bureau est coupé');
  await until(() => !!first.b.current?.live?.norm.started);
  const id = first.b.current!.mission.id;
  await new Promise((r) => setTimeout(r, 300));
  first.b.shutdown();
  opened.splice(opened.indexOf(first.b), 1);
  const second = await office('coupure');
  const log = await second.b.history.agentLog(id, 'chef');
  assert.equal(log.entry?.status, 'interrupted');
  assert.equal(log.lines[0]?.detail, 'interrompu (bureau redémarré)');
  const rec = readFileSync(path.join(second.b.dir, '.bureau', 'missions', `${id}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rec.at(-1).ev, { k: 'state', who: 'chef', state: 'interrupted', reason: 'interrompu (bureau redémarré)' });
  // une seule fois : un deuxième redémarrage n'ajoute rien
  second.b.shutdown();
  opened.splice(opened.indexOf(second.b), 1);
  const third = await office('coupure');
  const again = await third.b.history.agentLog(id, 'chef');
  assert.equal(again.lines.filter((l) => /interrompu/.test(l.detail)).length, 1);
  assert.ok(existsSync(path.join(third.b.dir, '.bureau')));
  assert.ok(readdirSync(path.join(third.b.dir, '.bureau', 'historique')).length > 0);
});

test('Actualiser : pause gardée au plafond, levée sous le plafond (état périmé effacé), au plus un clic toutes les 30 s', async () => {
  const { b } = await office('actualiser');
  await b.start('SILENCE au travail');
  await until(() => !!b.current?.live?.norm.started);
  const m = b.current!.mission;
  // un quota simulé à 90 % (plafond : 80 %) : pause café
  (b as unknown as { setQuota: (q: object) => void }).setQuota({ fiveHour: 0.9, resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600 });
  await until(() => b.pauseInfo()?.missionId === m.id && b.current?.mission.status !== 'working', 10000);
  // la vraie mesure dit : toujours au plafond
  process.env.FAKE_QUOTA = '0.95';
  assert.match(await b.refreshQuota(), /^Toujours au plafond, reprise vers \d\d:\d\d$/);
  assert.ok(b.pauseInfo(), 'la pause reste');
  // anti double clic : au plus une mesure toutes les 30 s
  assert.match(await b.refreshQuota(), /réessaie dans \d+ s/);
  b.refreshGapMs = 0;
  // sous le plafond : la pause est levée et la demande reprend sa séance (deux clics en même temps : une seule mesure)
  process.env.FAKE_QUOTA = '0.2';
  const [r1, r2] = await Promise.all([b.refreshQuota(), b.refreshQuota()]);
  delete process.env.FAKE_QUOTA;
  assert.equal(r1, 'Reprise');
  assert.equal(r2, 'Mesure en cours…');
  assert.equal(b.pauseInfo(), null);
  assert.equal(b.quota?.fiveHour, 0.2);
  await until(() => b.current?.mission.status === 'done' && /agent qui reprend la tâche/.test(b.current.mission.final ?? ''));
  assert.match(b.current!.mission.final ?? '', /première demande : « SILENCE au travail »/, 'même séance (--resume)');
  // la pause enregistrée est effacée du disque
  await new Promise((r) => setTimeout(r, 1300));
  const saved = JSON.parse(readFileSync(path.join(b.dir, '.bureau', 'state.json'), 'utf8'));
  assert.equal(saved.pause, undefined);
  assert.equal(saved.quota.fiveHour, 0.2);
});

test('Longue séance : avertissement avant de la reprendre, « Reprendre quand même » ou « Nouvelle demande avec un résumé »', async () => {
  const { b, msgs } = await office('economie');
  process.env.FAKE_CONTEXT = '200000';
  await b.start('Une longue mission avec des captures QUESTION');
  await until(done(b));
  delete process.env.FAKE_CONTEXT;
  const m = b.current!.mission;
  // une ancienne demande, sans etat.md (au-delà de 80 000 jetons, le bureau a demandé etat.md : on l'efface)
  await until(() => existsSync(path.join(m.folder, 'etat.md')));
  await new Promise((r) => setTimeout(r, 100));
  rmSync(path.join(m.folder, 'etat.md'));
  assert.equal(m.contextTokens, 200010);
  // un message dans la mission terminée : gardé, rien n'est envoyé, le bureau demande
  assert.match(String(b.say('Et la suite ?')), /environ 200\s000 jetons/);
  const warn = msgs.find((x): x is Extract<ServerMsg, { t: 'resume_warn' }> => x.t === 'resume_warn');
  assert.equal(warn?.warn.text, 'Et la suite ?');
  assert.equal(b.current!.mission.status, 'done');
  assert.match(await b.resumeChoice('force', m.id), /Transmis à Max/);
  await until(() => b.current?.mission.status === 'done' && /Et la suite/.test(b.current.mission.final ?? ''));
  // le bouton « Reprendre » d'une mission rangée : même règle
  b.close();
  assert.equal(await b.resume(m.id, { check: true }), false);
  assert.equal(b.current, null);
  // Telegram : la question est posée sur Telegram, et « résumé » lance une nouvelle demande qui part d'un résumé
  const r = await b.replyFromTelegram('Mes réponses : 1) A. (réponse envoyée par Telegram)', true);
  assert.match(r, /environ 200\s000 jetons/);
  assert.match(r, /résumé/);
  assert.ok(b.hasPendingResume());
  assert.match(await b.resumeChoice('summary'), /résumé/);
  const next = b.current!.mission;
  assert.equal(next.contextFrom, m.id);
  assert.match(next.title, /^Suite de « Une longue mission/);
  assert.match(next.prompt, /écris resume\.md/);
  assert.match(next.prompt, /1\) A/);
  assert.match(readFileSync(path.join(next.folder, 'interne', 'ancienne-seance.md'), 'utf8'), /Une longue mission avec des captures/);
  await until(done(b));
});

test('Lecture seule : relue à chaque outil, et Max est prévenu quand l’accès change pendant la demande', async () => {
  const { b, evs } = await office('lecture');
  const dir = repo('lecture');
  await b.addProject(dir);
  const p = (await b.projectList())[0];
  await b.updateProject(p.id, { chain: false });
  assert.notEqual(b.project(p.id)!.access, 'read');
  await b.start('SILENCE analyse le code', { projectId: p.id });
  await until(() => !!b.current?.live?.norm.started);
  const folder = b.current!.mission.folder;
  const write = (file: string) => b.onHook({ tool_name: 'Write', tool_input: { file_path: file, content: 'x' } });
  const bash = (command: string) => b.onHook({ tool_name: 'Bash', tool_input: { command }, cwd: dir });
  assert.equal((await write(path.join(dir, 'a.txt'))).exit, 0);
  // pendant la demande, les autres réglages attendent sa fin
  await assert.rejects(b.updateProject(p.id, { name: 'autre' }), /attends/);
  // l'interface renvoie la fiche entière : seul l'accès change, ça passe pendant la demande
  await b.updateProject(p.id, { ...b.project(p.id)!, access: 'read' });
  assert.equal((await write(path.join(dir, 'a.txt'))).exit, 2);
  assert.equal((await bash('git add -A && git commit -m x')).exit, 2);
  assert.equal((await bash('echo x > notes.txt')).exit, 2);
  assert.equal((await write(path.join(folder, 'plan.md'))).exit, 0);
  assert.equal((await bash('git status')).exit, 0);
  assert.ok(evs().some((e) => e.k === 'note' && /Accès du projet changé : Lecture seule/.test(e.text)));
  b.stop();
});

test('Branche : le nom donné dans la demande, sinon automatique ; l’automatique sans commit est supprimée à la fin', async () => {
  const { b } = await office('branches');
  const dir = repo('branches');
  const branches = () => execFileSync('git', ['branch', '--format=%(refname:short)'], { cwd: dir }).toString();
  const current = () => execFileSync('git', ['branch', '--show-current'], { cwd: dir }).toString().trim();
  await b.addProject(dir);
  const p = (await b.projectList())[0];
  await b.updateProject(p.id, { chain: false });
  await b.start('Ajoute un export sur la branche bureau/export-csv', { projectId: p.id });
  await until(done(b));
  assert.equal(b.current!.mission.branch, 'bureau/export-csv');
  assert.ok(!b.current!.mission.branchAuto);
  await new Promise((r) => setTimeout(r, 300));
  assert.match(branches(), /bureau\/export-csv/, 'une branche nommée par toi est gardée');
  await b.start('Une petite analyse', { projectId: p.id });
  const m = b.current!.mission;
  assert.match(m.branch ?? '', /^bureau\/d-002-/);
  await until(() => m.status === 'done' && m.branchGone === true);
  assert.ok(!branches().includes(m.branch!));
  assert.equal(current(), 'main');
  // la demande reprend : la branche est recréée
  b.say('Encore un détail');
  assert.equal(current(), m.branch);
  await until(done(b));
});

test('Économie : seuil de résumé passé à Claude Code, consommation par demande, dossier refusé dans « À lire »', async () => {
  const { b } = await office('conso');
  const argsFile = path.join(root, 'args-conso.jsonl');
  process.env.FAKE_ARGS_FILE = argsFile;
  process.env.FAKE_CONTEXT = '160000';
  b.setSettings({ compactAt: 100_000 });
  const dir = repo('conso');
  mkdirSync(path.join(dir, 'docs'));
  await b.addProject(dir);
  const p = (await b.projectList())[0];
  await b.updateProject(p.id, { chain: false });
  await assert.rejects(b.updateProject(p.id, { readFirst: ['README.md', 'docs/'] }), /est un dossier/);
  await b.start('Compte les fichiers', { projectId: p.id });
  await until(done(b));
  delete process.env.FAKE_ARGS_FILE;
  delete process.env.FAKE_CONTEXT;
  const launches = readFileSync(argsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]).filter((a) => a.includes('stream-json'));
  const a = launches[0];
  assert.equal(a[a.indexOf('--autocompact') + 1], '100000');
  const m = b.current!.mission;
  // chaque échange (160 010 jetons) arrive en deux messages du faux claude : compté une seule fois
  const exchanges = b.current!.log.filter((l) => l.ev.k === 'say' && l.ev.who === 'chef').length;
  assert.ok(exchanges >= 1);
  assert.equal(b.current!.log.filter((l) => l.ev.k === 'usage').length, exchanges);
  assert.equal(m.usage?.byAgent.chef.tokens, 160_010 * exchanges);
  assert.equal(m.usage?.byModel['claude-haiku-5-5'].cacheRead, 160_000 * exchanges);
  assert.match(m.final ?? '', /\n\nConsommation : [\d\s\u202f]+ jetons, dont 100 % de relecture de contexte ; agent le plus coûteux : Max/);
  // au-delà de 150 000 : la note dans le journal, et la consigne envoyée à Max
  assert.ok(b.current!.log.some((l) => l.ev.k === 'note' && /Contexte au-delà de 150 000 jetons/.test(l.ev.text)));
  const carnet = await b.carnet(p.id);
  assert.equal(carnet.missions['D-001']?.tokens, tokensOfMission(m));
});

function tokensOfMission(m: { usage?: { byModel: Record<string, { input: number; output: number; cacheWrite: number; cacheRead: number }> } }) {
  return Object.values(m.usage?.byModel ?? {}).reduce((s, c) => s + c.input + c.output + c.cacheWrite + c.cacheRead, 0);
}

test('Serena : décoché par défaut, lancé seulement pour un projet qui l’active, désactivé sans uv', async () => {
  const { b } = await office('serena');
  const argsFile = path.join(root, 'args-serena.jsonl');
  process.env.FAKE_ARGS_FILE = argsFile;
  process.env.BUREAU_UVX = 'true'; // « true --version » réussit : uv est là
  const dir = repo('serena');
  await b.addProject(dir);
  let p = (await b.projectList())[0];
  assert.equal(p.serena, undefined);
  assert.equal(p.serenaUv, true);
  await b.updateProject(p.id, { chain: false });
  const launch = async (text: string) => {
    await b.start(text, { projectId: p.id });
    await until(done(b));
    const all = readFileSync(argsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]).filter((a) => a.includes('stream-json'));
    return all[all.length - 1];
  };
  const val = (a: string[], o: string) => a[a.indexOf(o) + 1];

  // sans Serena : aucun serveur MCP en plus
  let a = await launch('Compte les fichiers');
  assert.ok(!a.includes('--mcp-config'));
  assert.ok(!val(a, '--allowedTools').includes('mcp__serena__'));
  b.close();

  // avec Serena : la commande épinglée, seulement ce serveur, les outils de lecture permis, les autres refusés
  await b.updateProject(p.id, { serena: true });
  p = (await b.projectList())[0];
  assert.equal(p.serena, true);
  a = await launch('Trouve la fonction de connexion');
  const cfg = JSON.parse(val(a, '--mcp-config'));
  assert.equal(cfg.mcpServers.serena.command, 'true');
  assert.ok(cfg.mcpServers.serena.args.includes(`git+https://github.com/oraios/serena@${SERENA_VERSION}`));
  assert.equal(cfg.mcpServers.serena.args[cfg.mcpServers.serena.args.indexOf('--project') + 1], dir);
  assert.ok(a.includes('--strict-mcp-config'));
  assert.ok(val(a, '--allowedTools').split(',').includes('mcp__serena__find_symbol'));
  const denied = val(a, '--disallowedTools').split(',');
  assert.ok(denied.includes('AskUserQuestion') && denied.includes('mcp__serena__replace_symbol_body') && denied.includes('mcp__serena__execute_shell_command'));
  const agents = JSON.parse(val(a, '--agents')) as Record<string, { tools: string[] }>;
  assert.ok(agents.developpeur.tools.includes('mcp__serena__find_referencing_symbols'));
  assert.match(val(a, '--append-system-prompt'), /Serena \(expérimental\) est activé/);
  assert.match(readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8'), /^\.serena\/$/m);
  assert.equal(execFileSync('git', ['status', '--porcelain', '--', '.gitignore'], { cwd: dir }).toString(), '');
  // le hook : la lecture passe, l'écriture et le shell de Serena sont refusés
  assert.equal((await b.onHook({ tool_name: 'mcp__serena__find_symbol', tool_input: { name_path_pattern: 'x' } })).exit, 0);
  for (const t of ['replace_symbol_body', 'execute_shell_command', 'write_memory', 'un_outil_inconnu']) {
    assert.equal((await b.onHook({ tool_name: `mcp__serena__${t}`, tool_input: {} })).exit, 2, t);
  }
  b.close();

  // uv absent : la case est indisponible et la demande se fait sans Serena
  process.env.BUREAU_UVX = path.join(root, 'pas-de-uvx');
  p = (await b.projectList())[0];
  assert.equal(p.serenaUv, false);
  a = await launch('Relis le README');
  assert.ok(!a.includes('--mcp-config'));
  assert.ok(b.current!.log.some((l) => l.ev.k === 'note' && /uv n’est pas installé/.test(l.ev.text)));
  delete process.env.FAKE_ARGS_FILE;
  delete process.env.BUREAU_UVX;
});
