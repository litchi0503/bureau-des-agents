// Les services d'un projet (base, cache…) : répondent-ils ? Redis : PING → +PONG ; Postgres : SSLRequest → un octet
// « S » ou « N » ; tcp : la connexion. Délai de 3 s ; ECONNRESET ou délai dépassé = injoignable.
import { existsSync, readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { ServiceCheck } from '../shared/protocol.ts';

export const SERVICE_TIMEOUT_MS = 3000;

/** Le service répond-il ? true, ou false (injoignable). */
export function probe(s: ServiceCheck, timeoutMs = SERVICE_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const end = (ok: boolean) => { if (done) return; done = true; sock.destroy(); resolve(ok); };
    const sock = net.connect({ host: s.host, port: s.port });
    sock.setTimeout(timeoutMs, () => end(false));
    sock.on('error', () => end(false));
    let buf = Buffer.alloc(0);
    sock.on('connect', () => {
      if (s.type === 'tcp') return end(true);
      if (s.type === 'redis') sock.write('PING\r\n');
      else {
        // SSLRequest : longueur 8, code 80877103
        const b = Buffer.alloc(8);
        b.writeInt32BE(8, 0);
        b.writeInt32BE(80877103, 4);
        sock.write(b);
      }
    });
    sock.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (s.type === 'redis') { if (buf.includes('\r\n')) end(buf.toString('latin1').startsWith('+PONG')); }
      else if (s.type === 'postgres') end(buf[0] === 0x53 || buf[0] === 0x4e);
    });
    sock.on('end', () => end(false));
  });
}

/** Les lignes du bandeau pour les services injoignables : « Redis injoignable sur 127.0.0.1:6379 ». */
export async function downServices(list: ServiceCheck[], timeoutMs = SERVICE_TIMEOUT_MS): Promise<string[]> {
  const r = await Promise.all(list.map(async (s) => ((await probe(s, timeoutMs)) ? null : `${s.name} injoignable sur ${s.host}:${s.port}`)));
  return r.filter((x): x is string => !!x);
}

/**
 * Des services trouvés dans le docker-compose du projet (Postgres, Redis) et la commande de relance, pour préremplir la
 * fiche ; rien si le projet n'a pas de docker-compose.
 */
export function detectServices(dir: string): { services: ServiceCheck[]; restartCmd: string } | null {
  const file = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'].map((f) => path.join(dir, f)).find((f) => existsSync(f));
  if (!file) return null;
  let raw = '';
  try { raw = readFileSync(file, 'utf8'); } catch { return null; }
  const services: ServiceCheck[] = [];
  const port = (inner: number, fallback: number) => {
    const m = new RegExp(`["']?(?:[\\d.]+:)?(\\d+):${inner}["']?`).exec(raw);
    return m ? Number(m[1]) : fallback;
  };
  if (/image:\s*\S*(postgres|postgis)/i.test(raw)) services.push({ name: 'Postgres', host: '127.0.0.1', port: port(5432, 5432), type: 'postgres' });
  if (/image:\s*\S*(redis|valkey)/i.test(raw)) services.push({ name: 'Redis', host: '127.0.0.1', port: port(6379, 6379), type: 'redis' });
  const q = /^[\w./-]+$/.test(dir) ? dir : `'${dir.replace(/'/g, "'\\''")}'`;
  return { services, restartCmd: `cd ${q} && docker compose restart` };
}
