// Les services d'un projet : Redis (PING), Postgres (SSLRequest), tcp ; la détection dans un docker-compose.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { detectServices, downServices, probe } from '../server/services.ts';

const root = mkdtempSync(path.join(os.tmpdir(), 'bureau-svc-'));
const servers: net.Server[] = [];
after(() => { for (const s of servers) s.close(); rmSync(root, { recursive: true, force: true }); });

function serve(onData: (sock: net.Socket, d: Buffer) => void, onConn?: (sock: net.Socket) => void): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer((sock) => { onConn?.(sock); sock.on('data', (d) => onData(sock, Buffer.from(d))); sock.on('error', () => {}); });
    servers.push(s);
    s.listen(0, '127.0.0.1', () => resolve((s.address() as net.AddressInfo).port));
  });
}
async function freePort() { const p = await serve(() => {}); servers.pop()!.close(); return p; }

test('Redis : PING → +PONG ; Postgres : SSLRequest → S ou N ; tcp : la connexion ; reset ou délai = injoignable', async () => {
  const redis = await serve((sock, d) => { if (d.toString().startsWith('PING')) sock.write('+PONG\r\n'); });
  const pg = await serve((sock, d) => { if (d.length === 8 && d.readInt32BE(4) === 80877103) sock.write('N'); });
  const reset = await serve(() => {}, (sock) => sock.resetAndDestroy());
  const mute = await serve(() => {});
  const closed = await freePort();
  assert.equal(await probe({ name: 'Redis', host: '127.0.0.1', port: redis, type: 'redis' }), true);
  assert.equal(await probe({ name: 'Postgres', host: '127.0.0.1', port: pg, type: 'postgres' }), true);
  assert.equal(await probe({ name: 'X', host: '127.0.0.1', port: mute, type: 'tcp' }), true);
  assert.equal(await probe({ name: 'Redis', host: '127.0.0.1', port: reset, type: 'redis' }), false, 'ECONNRESET');
  assert.equal(await probe({ name: 'Redis', host: '127.0.0.1', port: mute, type: 'redis' }, 300), false, 'délai');
  assert.equal(await probe({ name: 'Postgres', host: '127.0.0.1', port: closed, type: 'postgres' }), false);
  assert.deepEqual(await downServices([{ name: 'Redis', host: '127.0.0.1', port: closed, type: 'redis' }, { name: 'Postgres', host: '127.0.0.1', port: pg, type: 'postgres' }]), [`Redis injoignable sur 127.0.0.1:${closed}`]);
});

test('docker-compose : Postgres et Redis préremplis, avec la commande de relance', () => {
  writeFileSync(path.join(root, 'docker-compose.yml'), 'services:\n  db:\n    image: postgres:16\n    ports:\n      - "5433:5432"\n  cache:\n    image: redis:7\n    ports: ["6379:6379"]\n');
  const d = detectServices(root)!;
  assert.deepEqual(d.services, [{ name: 'Postgres', host: '127.0.0.1', port: 5433, type: 'postgres' }, { name: 'Redis', host: '127.0.0.1', port: 6379, type: 'redis' }]);
  assert.equal(d.restartCmd, `cd ${root} && docker compose restart`);
  assert.equal(detectServices(path.join(root, 'nulle-part')), null);
});
