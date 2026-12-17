// La détection des agents bloqués et plantés.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blockedFor, chefLastActivity, crashReason, resultError } from '../server/watchdog.ts';
import { linesOf } from '../server/history.ts';

const MIN = 60_000;

test('Bloqué après le délai réglé, sauf s’il attend', () => {
  const t0 = 1_000_000;
  assert.equal(blockedFor(t0 + 9 * MIN, t0, 10, false), 0);
  assert.equal(blockedFor(t0 + 10 * MIN, t0, 10, false), 10);
  assert.equal(blockedFor(t0 + 12 * MIN, t0, 10, false), 12);
  assert.equal(blockedFor(t0 + 40 * MIN, t0, 30, true), 0);
  assert.equal(blockedFor(t0 + 6 * MIN, t0, 5, false), 6);
});

test('Planté : processus en erreur, mais pas un arrêt demandé', () => {
  assert.equal(crashReason({ code: 0, signal: null, stderr: '', stopping: false }), null);
  assert.equal(crashReason({ code: 1, signal: null, stderr: 'boom', stopping: true }), null);
  assert.equal(crashReason({ code: 1, signal: null, stderr: 'x\nError: API exploded', stopping: false }), 'x Error: API exploded');
  assert.match(crashReason({ code: null, signal: 'SIGKILL', stderr: '', stopping: false }) ?? '', /SIGKILL/);
  assert.match(crashReason({ code: 1, signal: null, stderr: 'Claude AI usage limit reached', stopping: false }) ?? '', /^Limite atteinte/);
  assert.match(crashReason({ code: 1, signal: null, stderr: 'Invalid API key · Please run /login 401', stopping: false }) ?? '', /connecté/);
});

test('Résultat d’erreur et limite', () => {
  assert.equal(resultError('error_during_execution', 'You have hit your limit · resets 5pm').limit, true);
  assert.equal(resultError('error_max_turns', '').limit, false);
  assert.match(resultError('error_max_turns', '').reason, /tours/);
});

test('Historique : une ligne par fait, avec le modèle', () => {
  const lines = linesOf({ k: 'state', who: 'a1', state: 'blocked', reason: 'Bloqué · 12 min' }, 5, () => 'sonnet');
  assert.deepEqual(lines, [{ who: 'a1', line: { at: 5, type: 'état', detail: 'Bloqué : Bloqué · 12 min', model: 'sonnet' } }]);
  const sw = linesOf({ k: 'model', who: 'a1', model: 'opus', effort: 'xhigh', from: 'fable', reason: 'quota de Fable 5.2 plein' }, 6, () => 'opus');
  assert.equal(sw[0].line.type, 'modèle');
  assert.match(sw[0].line.detail, /Fable 5.2 → Opus 5.5/);
  assert.equal(linesOf({ k: 'hire', id: 'a2', role: 'code', type: 'developpeur', name: 'Ada', task: 'Ajoute la fonction', prompt: '…' }, 7, () => undefined).length, 2);
});

test('Max n’est pas « bloqué » tant que son équipe a de l’activité', () => {
  const t0 = 1_000_000;
  // Max s'est tu après avoir lancé un agent ; l'agent travaille (ou vient de rendre son rapport) depuis
  const seen = new Map([['chef', t0], ['a1', t0 + 25 * MIN]]);
  const last = chefLastActivity(seen, t0);
  assert.equal(last, t0 + 25 * MIN);
  assert.equal(blockedFor(t0 + 30 * MIN, last, 10, false), 0);
  // plus personne ne bouge depuis le délai : là, Max est bloqué
  assert.equal(blockedFor(t0 + 36 * MIN, last, 10, false), 11);
  assert.equal(chefLastActivity(new Map(), t0), t0);
});

test('Bloqué dit toujours pourquoi : processus, mémoire, services, permission, commande, puis inactivité', async () => {
  const { blockReason } = await import('../server/watchdog.ts');
  const now = 10 * 60 * 60_000;
  const base = { now, delayMin: 10, running: true, lastSeen: now - 30 * 60_000 };
  assert.equal(blockReason({ ...base, running: false })?.text, 'Processus arrêté');
  assert.equal(blockReason({ ...base, memory: true })?.cause, 'memory');
  assert.match(blockReason({ ...base, services: 'Redis injoignable sur 127.0.0.1:6379' })!.text, /Redis injoignable/);
  assert.equal(blockReason({ ...base, ask: { detail: 'git push', at: now - 11 * 60_000 } })?.text, 'Attend ta permission : git push');
  assert.equal(blockReason({ ...base, act: { detail: 'npm test', at: now - 12 * 60_000 } })?.text, 'Commande en cours depuis 12 min : npm test');
  assert.equal(blockReason({ ...base, act: { detail: 'npm test', at: now - 2 * 60_000 } }), null, 'une commande récente : pas bloqué');
  assert.equal(blockReason(base)?.text, 'Aucune action depuis 30 min');
  assert.equal(blockReason({ ...base, lastSeen: now - 60_000 }), null);
});
