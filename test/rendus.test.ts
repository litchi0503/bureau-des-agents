// Corrections 6 (B12) : les rendus rangés pour le panneau (épinglés, par type puis par lot), rapides avec 2 000 fichiers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FileInfo } from '../shared/protocol.ts';
import { groupFiles, kindOf, pinnedFiles } from '../shared/rendus.ts';

const f = (p: string, at = 0, size = 10): FileInfo => ({ path: p, name: p.split('/').pop()!, ext: p.split('.').pop()!, size, at, by: 'chef' });

test('les rendus : finaux épinglés, puis par type et par lot, avec recherche et tri', () => {
  const files = [f('rapport.md', 5), f('lot-a/index.html', 4), f('lot-b/page.html', 3), f('lot-a/style.css', 2), f('img/logo.png', 1), f('pieces-jointes/2026-12-17-1.jpg', 6), f('data.csv', 7)];
  assert.equal(kindOf(f('pieces-jointes/x.jpg')), 'joint');
  const pinned = pinnedFiles(files, 'Tout est dans lot-a/index.html.');
  assert.deepEqual([...pinned].sort(), ['lot-a/index.html', 'rapport.md']);
  const g = groupFiles(files, '', 'date', pinned);
  assert.deepEqual(g.finals.map((x) => x.path), ['rapport.md', 'lot-a/index.html']);
  assert.deepEqual(g.groups.map((x) => x.label), ['Pages web', 'Images', 'Données', 'Pièces jointes']);
  const web = g.groups[0];
  assert.deepEqual(web.lots.map((l) => l.lot), ['lot-a', 'lot-b']);
  assert.equal(groupFiles(files, 'logo', 'date', pinned).total, 1);
  assert.deepEqual(groupFiles([f('b.md', 0, 1), f('a.md', 0, 9)], '', 'name', new Set()).groups[0].lots[0].files.map((x) => x.path), ['a.md', 'b.md']);
});

test('2 000 fichiers sont rangés en moins de 50 ms', () => {
  const files = Array.from({ length: 2000 }, (_, i) => f(`lot-${i % 20}/fichier-${i}.${['md', 'html', 'png', 'csv', 'ts'][i % 5]}`, i));
  const t0 = performance.now();
  const g = groupFiles(files, '', 'date', pinnedFiles(files, 'voir lot-1/fichier-1.html'));
  const ms = performance.now() - t0;
  assert.equal(g.total, 2000);
  assert.ok(ms < 50, `${ms.toFixed(1)} ms`);
});
