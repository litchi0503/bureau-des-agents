// La mémoire de l'ordinateur (Linux, WSL) : la part utilisée, lue dans /proc/meminfo, et les processus les plus gourmands.
// Au-dessus du seuil réglé (85 % par défaut) : « Pause mémoire » (ni nouvel agent, ni commande), reprise sous 70 %.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** la reprise après une pause mémoire : sous ce seuil (en %) */
export const MEM_RESUME = 70;

/** La part de mémoire utilisée (0 à 100), d'après MemTotal et MemAvailable ; null si illisible. */
export function memUsed(file = '/proc/meminfo'): number | null {
  let raw = '';
  try { raw = readFileSync(file, 'utf8'); } catch { return null; }
  const kb = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(raw)?.[1] ?? NaN);
  const total = kb('MemTotal'), avail = kb('MemAvailable');
  if (!total || Number.isNaN(avail)) return null;
  return Math.round(((total - avail) / total) * 1000) / 10;
}

/** Les n processus les plus gourmands : nom court et mémoire (Mo). */
export function topProcs(n = 5, procDir = '/proc'): { name: string; mb: number }[] {
  const out: { name: string; mb: number }[] = [];
  let pids: string[] = [];
  try { pids = readdirSync(procDir).filter((x) => /^\d+$/.test(x)); } catch { return out; }
  for (const p of pids) {
    try {
      const st = readFileSync(path.join(procDir, p, 'status'), 'utf8');
      const name = /^Name:\s+(.+)$/m.exec(st)?.[1]?.trim() ?? '?';
      const kb = Number(/^VmRSS:\s+(\d+)/m.exec(st)?.[1] ?? 0);
      if (kb) out.push({ name: name.slice(0, 24), mb: Math.round(kb / 1024) });
    } catch { /* parti entre-temps */ }
  }
  return out.sort((a, b) => b.mb - a.mb).slice(0, n);
}

/** La transition à faire : entrer en pause, en sortir, ou rien. */
export function memStep(pct: number | null, paused: boolean, cap: number): 'pause' | 'resume' | null {
  if (pct === null) return null;
  if (!paused && pct >= cap) return 'pause';
  if (paused && pct < MEM_RESUME) return 'resume';
  return null;
}
