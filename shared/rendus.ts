// Les rendus d'une demande, rangés pour le panneau : les rendus finaux épinglés, puis par type et par lot.
// (partagé : le navigateur s'en sert, les tests aussi)
import type { FileInfo } from './protocol.ts';

export type Kind = 'web' | 'doc' | 'img' | 'data' | 'code' | 'joint' | 'other';
const KIND_LABEL: Record<Kind, string> = { web: 'Pages web', doc: 'Documents', img: 'Images', data: 'Données', code: 'Code', joint: 'Pièces jointes', other: 'Autres' };
const KIND_ORDER: Kind[] = ['web', 'doc', 'img', 'data', 'code', 'joint', 'other'];
const IMG = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg']);
export function kindOf(f: FileInfo): Kind {
  if (f.path.startsWith('pieces-jointes/') || f.path === 'pieces-jointes.md') return 'joint';
  const e = f.ext.toLowerCase();
  if (['html', 'htm', 'css'].includes(e)) return 'web';
  if (['md', 'txt', 'pdf', 'docx', 'odt', 'rtf'].includes(e)) return 'doc';
  if (IMG.has(e)) return 'img';
  if (['csv', 'json', 'xlsx', 'xls', 'yaml', 'yml', 'xml', 'tsv'].includes(e)) return 'data';
  if (['js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'sh', 'sql', 'go', 'rs', 'java', 'php', 'rb'].includes(e)) return 'code';
  return 'other';
}
const lotOf = (f: FileInfo) => (f.path.includes('/') ? f.path.split('/')[0] : '');
export type FileSort = 'date' | 'name' | 'size';

/** Les rendus finaux : les fichiers cités dans le rapport final de Max (ou rapport.md, index.html à la racine). */
export function pinnedFiles(files: FileInfo[], finalText: string): Set<string> {
  const out = new Set<string>();
  for (const f of files) {
    if (finalText && (finalText.includes(f.path) || (f.name.length > 4 && finalText.includes(f.name)))) out.add(f.path);
    else if (!f.path.includes('/') && /^(rapport|livrable|index)\.(md|html?|pdf)$/i.test(f.name)) out.add(f.path);
  }
  return out;
}

export function groupFiles(files: FileInfo[], q: string, sort: FileSort, pinned: Set<string>) {
  const k = q.trim().toLowerCase();
  const list = k ? files.filter((f) => f.path.toLowerCase().includes(k)) : files;
  const cmp = sort === 'name' ? (a: FileInfo, b: FileInfo) => a.path.localeCompare(b.path, 'fr', { numeric: true })
    : sort === 'size' ? (a: FileInfo, b: FileInfo) => b.size - a.size : (a: FileInfo, b: FileInfo) => b.at - a.at;
  const finals = list.filter((f) => pinned.has(f.path)).sort(cmp);
  const byKind = new Map<Kind, Map<string, FileInfo[]>>();
  for (const f of list) {
    if (pinned.has(f.path)) continue;
    const kd = kindOf(f);
    let lots = byKind.get(kd);
    if (!lots) byKind.set(kd, (lots = new Map()));
    const lot = kd === 'joint' ? '' : lotOf(f);
    const l = lots.get(lot);
    if (l) l.push(f); else lots.set(lot, [f]);
  }
  const groups = KIND_ORDER.filter((kd) => byKind.has(kd)).map((kd) => {
    const lots = [...byKind.get(kd)!.entries()].sort((a, b) => a[0].localeCompare(b[0], 'fr', { numeric: true })).map(([lot, l]) => ({ lot, files: l.sort(cmp) }));
    return { kind: kd, label: KIND_LABEL[kd], count: lots.reduce((n, x) => n + x.files.length, 0), lots };
  });
  return { finals, groups, total: list.length };
}

