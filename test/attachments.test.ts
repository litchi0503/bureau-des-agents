// Corrections 6 (B14) : les images jointes (format vérifié aux octets, limites, rangement, liste pour Max).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkImages, citedImages, countAttached, imagesNote, saveImages, sniff } from '../server/attachments.ts';

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(50)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50)]);
const img = (b: Buffer, caption = '') => ({ type: 'image/jpeg', data: b.toString('base64'), caption });

test('le format vient des octets, pas du type annoncé ; limites par message, par demande, 15 Mo', () => {
  assert.equal(sniff(JPG), 'image/jpeg');
  assert.equal(sniff(PNG), 'image/png');
  assert.equal(sniff(Buffer.from('GIF89a……')), null);
  assert.throws(() => checkImages([img(Buffer.from('pas une image'))], 5, 30, 0), /format/);
  assert.throws(() => checkImages(Array.from({ length: 6 }, () => img(JPG)), 5, 30, 0), /5 images au plus par message/);
  assert.throws(() => checkImages([img(JPG), img(JPG)], 5, 30, 29), /30 images au plus par demande : il en reste 1/);
  assert.throws(() => checkImages([img(Buffer.concat([JPG, Buffer.alloc(15 * 1024 * 1024)]))], 5, 30, 0), /15 Mo/);
  const ok = checkImages([img(JPG, '  la   vitrine '), img(PNG)], 5, 30, 0);
  assert.deepEqual(ok.map((x) => [x.type, x.caption]), [['image/jpeg', 'la vitrine'], ['image/png', '']]);
});

test('rangées dans pieces-jointes/<date>-<n>, listées dans pieces-jointes.md ; Max ne reçoit que la liste', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bureau-pj-'));
  try {
    const now = new Date(2026, 11, 17, 9, 7);
    const a = await saveImages(dir, checkImages([img(JPG, 'la vitrine'), img(PNG)], 5, 30, 0), 'bureau', now);
    const b = await saveImages(dir, checkImages([img(JPG)], 5, 30, 2), 'telegram', now);
    assert.deepEqual([...a, ...b].map((x) => x.path), ['pieces-jointes/2026-12-17-1.jpg', 'pieces-jointes/2026-12-17-2.png', 'pieces-jointes/2026-12-17-3.jpg']);
    assert.deepEqual(readdirSync(path.join(dir, 'pieces-jointes')).sort(), ['2026-12-17-1.jpg', '2026-12-17-2.png', '2026-12-17-3.jpg']);
    assert.equal(countAttached(dir), 3);
    const md = readFileSync(path.join(dir, 'pieces-jointes.md'), 'utf8');
    assert.match(md, /pieces-jointes\/2026-12-17-1\.jpg : la vitrine \(17\/12\/2026 09:07, bureau\)/);
    assert.match(md, /2026-12-17-3\.jpg \(17\/12\/2026 09:07, Telegram\)/);
    const note = imagesNote(a);
    assert.match(note, /\[Pièces jointes\] Ton patron a joint 2 images/);
    assert.match(note, /pieces-jointes\/2026-12-17-1\.jpg \(« la vitrine »\)/);
    assert.match(note, /10 au plus par agent/);
    assert.deepEqual(citedImages('voir pieces-jointes/a.jpg et pieces-jointes/b.PNG, pieces-jointes/a.jpg'), ['pieces-jointes/a.jpg', 'pieces-jointes/b.PNG']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
