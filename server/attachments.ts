// Les images jointes à un message (corrections 6, B14) : rangées dans pieces-jointes/<date>-<n>.<ext> du dossier de la
// demande, listées dans pieces-jointes.md. Max ne reçoit que la liste : il confie les images à ses agents (10 au plus).
// Le navigateur les a déjà réduites (1 568 px, métadonnées retirées) ; le bureau revérifie le format et le poids.
import { existsSync, readdirSync } from 'node:fs';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface ImageIn { name?: string; caption?: string; type: string; data: string }
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
/** au plus 10 images confiées à un même agent */
export const MAX_IMAGES_PER_AGENT = 10;
export const ATTACH_DIR = 'pieces-jointes';
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** Le vrai format, d'après les premiers octets (on ne croit pas l'extension ni le type annoncé). */
export function sniff(buf: Buffer): keyof typeof EXT | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/** Les images déjà jointes à la demande. */
export function countAttached(folder: string): number {
  try { return readdirSync(path.join(folder, ATTACH_DIR)).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).length; } catch { return 0; }
}

/** Vérifie les images avant de créer quoi que ce soit (nombre, format, poids) ; lève une erreur en français. */
export function checkImages(imgs: ImageIn[], perMessage: number, perRequest: number, already: number): { buf: Buffer; type: string; caption: string }[] {
  if (imgs.length > perMessage) throw new Error(`${perMessage} images au plus par message (tu en as joint ${imgs.length}).`);
  if (already + imgs.length > perRequest) throw new Error(`${perRequest} images au plus par demande : il en reste ${Math.max(0, perRequest - already)}.`);
  return imgs.map((im, i) => {
    const buf = Buffer.from(String(im.data ?? ''), 'base64');
    if (buf.length > MAX_IMAGE_BYTES) throw new Error(`L’image ${i + 1} dépasse 15 Mo.`);
    const type = sniff(buf);
    if (!type) throw new Error(`L’image ${i + 1} n’est pas dans un format pris en charge (JPEG, PNG ou WebP).`);
    return { buf, type, caption: String(im.caption ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) };
  });
}

/** Range les images et les ajoute à pieces-jointes.md ; renvoie leurs chemins (relatifs au dossier de la demande). */
export async function saveImages(folder: string, imgs: { buf: Buffer; type: string; caption: string }[], via: 'bureau' | 'telegram', now = new Date()): Promise<{ path: string; caption: string }[]> {
  if (!imgs.length) return [];
  const dir = path.join(folder, ATTACH_DIR);
  await mkdir(dir, { recursive: true });
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const out: { path: string; caption: string }[] = [];
  // un numéro par image et par jour, quel que soit son format
  const taken = new Set(readdirSync(dir).map((f) => f.replace(/\.[^.]+$/, '')));
  let n = 1;
  for (const im of imgs) {
    while (taken.has(`${day}-${n}`)) n++;
    taken.add(`${day}-${n}`);
    const name = `${day}-${n}.${EXT[im.type]}`;
    await writeFile(path.join(dir, name), im.buf);
    out.push({ path: `${ATTACH_DIR}/${name}`, caption: im.caption });
  }
  const when = now.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
  const md = path.join(folder, 'pieces-jointes.md');
  const head = existsSync(md) ? '' : '# Pièces jointes\n\nLes images envoyées par ton patron. Max les confie aux agents qui en ont besoin (10 au plus par agent).\n\n';
  await appendFile(md, head + out.map((x) => `- ${x.path}${x.caption ? ` : ${x.caption}` : ''} (${when}, ${via === 'telegram' ? 'Telegram' : 'bureau'})`).join('\n') + '\n');
  return out;
}

/** Ce que Max lit avec le message : la liste, jamais les images. */
export function imagesNote(saved: { path: string; caption: string }[]): string {
  if (!saved.length) return '';
  const list = saved.map((x) => `${x.path}${x.caption ? ` (« ${x.caption} »)` : ''}`).join(', ');
  return `\n\n[Pièces jointes] Ton patron a joint ${saved.length} image${saved.length > 1 ? 's' : ''}, dans le dossier de la demande : ${list}. Tu ne les ouvres pas toi-même : confie-les aux agents qui en ont besoin, avec leur chemin dans le brief (${MAX_IMAGES_PER_AGENT} au plus par agent). La liste complète est dans pieces-jointes.md.`;
}

/** Les images jointes citées dans un texte (le brief d'un agent). */
export function citedImages(text: string): string[] {
  return [...new Set(text.match(/pieces-jointes\/[\w.-]+\.(?:jpe?g|png|webp)/gi) ?? [])];
}
