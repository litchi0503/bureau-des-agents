// Ce qui coûte cher sans qu'on le voie : reprendre une longue séance. Claude Code renvoie alors toute la conversation
// au modèle (et, si le cache a expiré, au plein tarif). Fonctions pures, testées dans test/economy.test.ts.
import { open, stat } from 'node:fs/promises';

/** au-delà, reprendre une séance demande toujours ton accord */
export const RESUME_MAX_TOKENS = 150_000;
/** au-delà, et si le cache a expiré, aussi */
export const RESUME_COLD_TOKENS = 50_000;
/** la durée de vie du cache de prompt (5 min) */
export const CACHE_MS = 5 * 60_000;

/** Reprendre cette séance renverrait-il trop de jetons ? */
export function resumeRisky(tokens: number, lastAt: number, now: number): boolean {
  return tokens > RESUME_MAX_TOKENS || (now - lastAt > CACHE_MS && tokens > RESUME_COLD_TOKENS);
}

/** La taille du contexte au dernier échange de l'agent principal, lue à la fin d'une séance de Claude Code (jsonl). */
export function lastContextTokens(tail: string): number {
  const lines = tail.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"usage"') || !l.includes('"assistant"')) continue;
    try {
      const m = JSON.parse(l) as { type?: string; isSidechain?: boolean; message?: { usage?: Record<string, number> } };
      const u = m.message?.usage;
      if (m.type !== 'assistant' || m.isSidechain || !u) continue;
      const n = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0);
      if (n > 0) return n;
    } catch { /* la première ligne du morceau lu est souvent coupée */ }
  }
  return 0;
}

/** La taille de la séance (d'après son fichier) et sa dernière activité (ms). */
export async function sessionUsage(file: string): Promise<{ tokens: number; lastAt: number } | null> {
  try {
    const st = await stat(file);
    const size = Math.min(st.size, 4 * 1024 * 1024);
    const fh = await open(file, 'r');
    try {
      const buf = Buffer.alloc(size);
      await fh.read(buf, 0, size, st.size - size);
      return { tokens: lastContextTokens(buf.toString('utf8')), lastAt: st.mtimeMs };
    } finally { await fh.close(); }
  } catch { return null; }
}

/** « 212 000 » : un nombre de jetons lisible, arrondi au millier. */
export const kTokens = (n: number) => (Math.round(n / 1000) * 1000).toLocaleString('fr-FR');
