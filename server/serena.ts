// Serena côté serveur : savoir si uv est installé, et garder le dossier .serena/ hors des commits du projet
// (dans .git/info/exclude, qui n'appartient pas au dépôt : le .gitignore n'est pas touché).
import { execFile } from 'node:child_process';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { git } from './projects.ts';

/** La commande uvx (BUREAU_UVX pour un autre chemin). */
export const uvxBin = () => process.env.BUREAU_UVX || 'uvx';

let cached: { at: number; bin: string; uvx: string | null } | null = null;

/** La commande uvx si uv est installé (vérifié au plus une fois par minute), sinon null. */
export function findUvx(): Promise<string | null> {
  const bin = uvxBin();
  if (cached && cached.bin === bin && Date.now() - cached.at < 60_000) return Promise.resolve(cached.uvx);
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 10_000 }, (e) => {
      cached = { at: Date.now(), bin, uvx: e ? null : bin };
      resolve(cached.uvx);
    });
  });
}

/** La ligne ajoutée à .git/info/exclude. */
export const SERENA_EXCLUDE = '.serena/';

/** Ajoute .serena/ à .git/info/exclude du projet (une seule fois). Renvoie faux si ce n'est pas un dépôt git. */
export async function excludeSerenaDir(projectDir: string): Promise<boolean> {
  const r = await git(projectDir, ['rev-parse', '--git-path', 'info/exclude']);
  if (!r.ok || !r.out) return false;
  const file = path.resolve(projectDir, r.out);
  const text = await readFile(file, 'utf8').catch(() => '');
  if (text.split(/\r?\n/).some((l) => l.trim() === SERENA_EXCLUDE || l.trim() === '.serena' || l.trim() === '/.serena/')) return true;
  await mkdir(path.dirname(file), { recursive: true });
  await appendFile(file, `${text && !text.endsWith('\n') ? '\n' : ''}# Serena (Bureau des agents)\n${SERENA_EXCLUDE}\n`);
  return true;
}
