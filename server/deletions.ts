// La suppression d'un fichier suivi par Git (git rm, rm ou unlink d'un fichier suivi, mv qui écrase un fichier suivi) :
// le bureau demande la permission, avec la liste des fichiers. Les fichiers non suivis (dossier de la demande, dossiers
// temporaires) restent libres.
import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { commands } from './policy.ts';

/** Les chemins qu'une ligne de shell supprimerait ou écraserait (relatifs à cwd, tels qu'écrits). */
export function deletionTargets(cmd: string, cwd: string): string[] {
  const out: string[] = [];
  for (const words of commands(cmd)) {
    let w = words;
    while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) w = w.slice(1);
    const name = path.basename(w[0] ?? '');
    const args = w.slice(1);
    const plain = (xs: string[]) => { const i = xs.indexOf('--'); return [...xs.slice(0, i < 0 ? undefined : i).filter((x) => !x.startsWith('-')), ...(i < 0 ? [] : xs.slice(i + 1))]; };
    if (name === 'rm' || name === 'unlink' || name === 'shred') out.push(...plain(args));
    else if (name === 'git' && args[0] === 'rm') out.push(...plain(args.slice(1)).filter((x) => x !== '--cached'));
    else if (name === 'git' && args[0] === 'mv') {
      const p = plain(args.slice(1));
      const dst = p[p.length - 1];
      if (p.length >= 2 && dst && !isDir(cwd, dst)) out.push(dst);
    } else if (name === 'mv') {
      const p = plain(args);
      const dst = p[p.length - 1];
      // mv a b : b est écrasé s'il existe et n'est pas un dossier
      if (p.length >= 2 && dst && !isDir(cwd, dst) && existsSync(path.resolve(cwd, dst))) out.push(dst);
    }
  }
  return [...new Set(out)].filter((x) => x && !/[$`]/.test(x));
}

function isDir(cwd: string, p: string) { try { return statSync(path.resolve(cwd, p)).isDirectory(); } catch { return false; } }

/** Parmi ces chemins, les fichiers suivis par Git dans ce dépôt (relatifs au dépôt) ; un dossier donne ses fichiers suivis. */
export function trackedAmong(repo: string, cwd: string, targets: string[]): Promise<string[]> {
  const inside = targets.map((t) => path.resolve(cwd, t)).filter((a) => a === repo || a.startsWith(repo + path.sep)).map((a) => path.relative(repo, a) || '.');
  if (!inside.length) return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile('git', ['ls-files', '-z', '--', ...inside.map((x) => `:(literal)${x}`)], { cwd: repo, maxBuffer: 8 * 1024 * 1024 }, (e, out) => {
      resolve(e ? [] : String(out).split('\0').filter(Boolean));
    });
  });
}

/** Le texte de la permission : « Supprimer des fichiers suivis par Git : a.ts, b.ts (et 3 autres) ». */
export function deletionLabel(files: string[]): string {
  const shown = files.slice(0, 5).join(', ');
  return `Supprimer ${files.length > 1 ? `${files.length} fichiers suivis` : 'un fichier suivi'} par Git : ${shown}${files.length > 5 ? ` (et ${files.length - 5} autres)` : ''}`;
}
