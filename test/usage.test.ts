// La consommation par demande (usage du flux), l'alerte de contexte, le rappel des commandes longues,
// la liste « À lire avant chaque demande » et le seuil du résumé automatique.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { OfficeEvent } from '../shared/protocol.ts';
import { addUsage, CONTEXT_ALERT, emptyUsage, tokensOf, totalUsage, usageLine } from '../shared/usage.ts';
import { Normalizer } from '../server/claude.ts';
import { longOutputHint } from '../server/policy.ts';
import { detectReadFirst, wideReadFirst } from '../server/projects.ts';
import { COMPACT_STEPS, defaultSettings, mergeSettings } from '../shared/settings.ts';
import { chefPrompt } from '../server/team.ts';

const ev = (who: string, model: string, input: number, output: number, cacheWrite: number, cacheRead: number): Extract<OfficeEvent, { k: 'usage' }> =>
  ({ k: 'usage', who, model, input, output, cacheWrite, cacheRead });

test('Consommation : additionnée par modèle et par agent, ligne de fin de rapport', () => {
  const u = emptyUsage();
  assert.equal(addUsage(u, ev('chef', 'claude-opus-5-5', 10, 100, 1000, 8890), 'Max'), false);
  assert.equal(addUsage(u, ev('t1', 'claude-haiku-5-5', 0, 50, 0, 40_000), 'Léa'), false);
  assert.equal(addUsage(u, ev('t1', 'claude-haiku-5-5', 0, 50, 0, 49_900), 'Léa'), false);
  const t = totalUsage(u);
  assert.deepEqual(t, { input: 10, output: 200, cacheWrite: 1000, cacheRead: 98_790 });
  assert.equal(tokensOf(t), 100_000);
  assert.equal(u.byAgent.t1.tokens, 90_000);
  assert.equal(u.byAgent.t1.context, 49_900);
  assert.deepEqual(Object.keys(u.byModel).sort(), ['claude-haiku-5-5', 'claude-opus-5-5']);
  assert.match(usageLine(u), /^Consommation : 100\s000 jetons, dont 99 % de relecture de contexte ; agent le plus coûteux : Léa \(90 k\)\.$/);
  assert.equal(usageLine(undefined), '');
});

test('Alerte : une seule fois, quand une séance passe au-dessus de 150 000 jetons de contexte', () => {
  const u = emptyUsage();
  assert.equal(addUsage(u, ev('t1', 'm', 0, 1, 0, CONTEXT_ALERT), 'Léa'), false);
  assert.equal(addUsage(u, ev('t1', 'm', 0, 1, 0, CONTEXT_ALERT + 1), 'Léa'), true);
  assert.equal(addUsage(u, ev('t1', 'm', 0, 1, 0, CONTEXT_ALERT + 5000), 'Léa'), false);
  assert.equal(u.byAgent.t1.maxContext, CONTEXT_ALERT + 5000);
});

test('Le flux : un échange compté une fois (même message.id), attribué à son agent', () => {
  const out: OfficeEvent[] = [];
  const n = new Normalizer({ emit: (e) => out.push(e), onQuota: () => {}, onResult: () => {}, folder: '/tmp', names: new Set() });
  const usage = { input_tokens: 3, output_tokens: 7, cache_creation_input_tokens: 100, cache_read_input_tokens: 2000 };
  const a = { type: 'assistant', message: { id: 'msg_1', model: 'claude-opus-5-5', usage, content: [{ type: 'text', text: 'Bonjour' }] } };
  n.handle(a);
  n.handle({ ...a, message: { ...a.message, content: [] } });
  n.handle({ type: 'assistant', parent_tool_use_id: 'toolu_9', message: { id: 'msg_2', model: 'claude-haiku-5-5', usage, content: [] } });
  const us = out.filter((e): e is Extract<OfficeEvent, { k: 'usage' }> => e.k === 'usage');
  assert.equal(us.length, 2);
  assert.deepEqual(us[0], { k: 'usage', who: 'chef', model: 'claude-opus-5-5', input: 3, output: 7, cacheWrite: 100, cacheRead: 2000 });
  assert.equal(us[1].who, 'toolu_9');
});

test('Commandes longues sans redirection : un rappel (la commande passe quand même)', () => {
  for (const c of ['npm test', 'npm run build', 'cd app && npx vitest run', 'FOO=1 pnpm install', 'git merge bureau/x', 'pytest -q', 'node --test test/']) assert.ok(longOutputHint(c), c);
  for (const c of ['npm test > interne/tests.log 2>&1', 'npm run build 2>&1 | tail -n 30', 'npm run lint >/dev/null 2>&1', 'ls -la', 'git status', 'npm run dev']) assert.equal(longOutputHint(c), null, c);
  assert.match(longOutputHint('npm test') ?? '', /interne\/<nom>\.log 2>&1/);
});

test('À lire avant chaque demande : des fichiers, jamais un dossier entier', () => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'bureau-lire-'));
  try {
    mkdirSync(path.join(d, 'docs'));
    writeFileSync(path.join(d, 'README.md'), '# x');
    writeFileSync(path.join(d, 'docs', 'ARCHI.md'), '# x');
    assert.deepEqual(detectReadFirst(d), ['README.md']);
    assert.deepEqual(wideReadFirst(d, ['README.md', 'docs/ARCHI.md', 'docs', 'src/', 'absent.md', '**']), ['docs', 'src/', '**']);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('Résumer le contexte : 150 000 par défaut, seulement les seuils proposés', () => {
  const s = defaultSettings();
  assert.equal(s.compactAt, 150_000);
  assert.deepEqual(COMPACT_STEPS, [100_000, 150_000, 200_000, 400_000]);
  assert.equal(mergeSettings(s, { compactAt: 100_000 }).compactAt, 100_000);
  assert.equal(mergeSettings(s, { compactAt: 0.5 }).compactAt, 150_000, 'pas de pourcentage');
  assert.equal(mergeSettings(s, { compactAt: 50_000 }).compactAt, 150_000);
  // un vieux fichier de réglages (sans le champ) : la valeur par défaut
  const { compactAt: _, ...old } = s;
  assert.equal(mergeSettings(old as typeof s, {}).compactAt, 150_000);
});

test('Consignes : Max ne lit pas de code, rapports de 10 lignes, sorties dans un fichier, lecture ciblée', () => {
  const p = chefPrompt('', defaultSettings());
  assert.match(p, /Tu ne lis jamais toi-même un fichier de code/);
  assert.match(p, /résumé de 10 lignes au plus/);
  assert.match(p, /150 000 jetons de contexte/);
});
