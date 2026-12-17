// Les commandes longues (tests en parallèle, verrou) et le ménage des processus d'une séance.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { killable, longKind, longKinds, parallelTests, sessionProcs, toStop } from '../server/runs.ts';

const root = mkdtempSync(path.join(os.tmpdir(), 'bureau-runs-'));
after(() => rmSync(root, { recursive: true, force: true }));

test('Tests en parallèle ou en arrière-plan : refusés, avec l’alternative', () => {
  for (const cmd of ['npx vitest run a.test.ts & npx vitest run b.test.ts', 'npm test &', 'node --test a.test.ts & node --test b.test.ts; wait', 'npx playwright test &', 'CI=1 npm run test:unit & jest']) {
    assert.match(parallelTests(cmd) ?? '', /vitest run <fichier> --no-file-parallelism/, cmd);
  }
  assert.match(parallelTests('npm test', true) ?? '', /arrière-plan/);
  for (const cmd of ['npm test', 'npx vitest run a.test.ts --no-file-parallelism', 'npm test && npm run build', 'npm run dev &', 'npm test > interne/tests.log 2>&1']) {
    assert.equal(parallelTests(cmd), null, cmd);
  }
});

test('Commandes longues : tests, build, Playwright, installation', () => {
  assert.equal(longKind(['npm', 'test']), 'tests');
  assert.equal(longKind(['npm', 'run', 'build']), 'build');
  assert.equal(longKind(['npx', 'playwright', 'test']), 'playwright');
  assert.equal(longKind(['pnpm', 'install']), 'install');
  assert.equal(longKind(['node', '--test', 'x.test.ts']), 'tests');
  assert.equal(longKind(['git', 'status']), null);
  assert.deepEqual(longKinds('npm ci && npm run build && npm test'), ['install', 'build', 'tests']);
});

test('Ménage : seulement les processus de la séance, jamais Docker, Serena, le bureau ni Claude Code', () => {
  const proc = path.join(root, 'proc');
  const add = (pid: number, ppid: number, cmd: string, token: string) => {
    mkdirSync(path.join(proc, String(pid)), { recursive: true });
    writeFileSync(path.join(proc, String(pid), 'environ'), `PATH=/bin\0BUREAU_SEANCE=${token}\0`);
    writeFileSync(path.join(proc, String(pid), 'cmdline'), cmd.split(' ').join('\0'));
    writeFileSync(path.join(proc, String(pid), 'stat'), `${pid} (x) S ${ppid} 0 0`);
  };
  add(100, 1, 'claude -p --output-format stream-json', 'S1');
  add(101, 100, 'node node_modules/.bin/vite --port 5173', 'S1');
  add(102, 1, 'node node_modules/.bin/vite --port 5174', 'S1');
  add(103, 1, '/opt/chromium/chrome --headless', 'S1');
  add(104, 1, 'docker compose up', 'S1');
  add(105, 1, 'uvx serena start-mcp-server', 'S1');
  add(106, 1, 'node server/index.ts', 'S1');
  add(200, 1, 'node node_modules/.bin/vite', 'AUTRE');
  const procs = sessionProcs('S1', proc);
  assert.deepEqual(procs.map((p) => p.pid).sort(), [100, 101, 102, 103, 104, 105, 106]);
  assert.deepEqual(toStop(procs, 100, true).map((p) => p.pid).sort(), [102, 103], 'au rapport : les orphelins seulement');
  assert.deepEqual(toStop(procs, 100, false).map((p) => p.pid).sort(), [101, 102, 103], 'à la fin : tous ceux de la séance');
  assert.equal(killable('docker compose up vite'), false);
});

test('Vérification muette : arrêtée après le délai sans sortie, avec la dernière ligne ; durée maximale ; verte sinon', async () => {
  const { runCheck } = await import('../server/runs.ts');
  const quiet = await runCheck('echo "Lancement des tests"; sleep 30', root, 60_000, 400);
  assert.equal(quiet.ok, false);
  assert.match(quiet.reason ?? '', /^arrêtés : plus aucune sortie depuis 0 min, dernière ligne : Lancement des tests$/);
  const long = await runCheck('while true; do echo tic; sleep 0.1; done', root, 600, 5000);
  assert.match(long.reason ?? '', /durée maximale/);
  const green = await runCheck('echo ok', root, 60_000, 5000);
  assert.deepEqual([green.ok, green.reason], [true, undefined]);
  const red = await runCheck('exit 3', root, 60_000, 5000);
  assert.deepEqual([red.ok, red.reason], [false, undefined]);
});
