// Les images jointes, préparées dans le navigateur avant l'envoi (corrections 6, B14) : réduites à 1 568 px au plus
// (le côté le plus long), réencodées en JPEG qualité 85, ou en PNG si c'est plus léger. Le réencodage par canvas
// retire les métadonnées (position GPS, appareil). Au-delà de 15 Mo, ou dans un format que le navigateur ne lit pas
// (HEIC…), l'image est refusée avec un message clair.
import type { ImageOut } from '../../shared/protocol.ts';

export const MAX_SIDE = 1568;
export const MAX_BYTES = 15 * 1024 * 1024;
const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
export const ACCEPT_ATTR = ACCEPTED.join(',');

export interface Attachment extends ImageOut { id: number; name: string; caption: string; url: string; bytes: number; w: number; h: number }

let nextId = 0;

const toBlob = (c: HTMLCanvasElement, type: string, q?: number) => new Promise<Blob | null>((res) => c.toBlob(res, type, q));
const toBase64 = (b: Blob) => new Promise<string>((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).replace(/^data:[^,]*,/, ''));
  r.onerror = () => rej(new Error('lecture impossible'));
  r.readAsDataURL(b);
});

/** Prépare une image : vérifie, réduit, réencode. Lève une erreur en français si elle est refusée. */
export async function prepareImage(file: File): Promise<Attachment> {
  const label = file.name || 'image collée';
  if (file.size > MAX_BYTES) throw new Error(`« ${label} » dépasse 15 Mo.`);
  if (!ACCEPTED.includes(file.type)) throw new Error(`« ${label} » : format non pris en charge (JPEG, PNG, WebP ou GIF).`);
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file); } catch { throw new Error(`« ${label} » : je n’arrive pas à lire cette image.`); }
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k));
  const h = Math.max(1, Math.round(bmp.height * k));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  // le PNG garde la transparence ; le JPEG est posé sur du blanc
  g.drawImage(bmp, 0, 0, w, h);
  const png = await toBlob(c, 'image/png');
  g.globalCompositeOperation = 'destination-over';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  const jpeg = await toBlob(c, 'image/jpeg', 0.85);
  bmp.close();
  const best = png && (!jpeg || png.size < jpeg.size) ? png : jpeg;
  if (!best) throw new Error(`« ${label} » : je n’arrive pas à préparer cette image.`);
  if (best.size > MAX_BYTES) throw new Error(`« ${label} » dépasse 15 Mo, même réduite.`);
  return {
    id: ++nextId, name: label, caption: '', type: best === png ? 'image/png' : 'image/jpeg', data: await toBase64(best),
    url: URL.createObjectURL(best), bytes: best.size, w, h,
  };
}

/** Les fichiers images d'un glisser-déposer ou d'un coller. */
export function imageFiles(list: FileList | DataTransferItemList | null | undefined): File[] {
  if (!list) return [];
  const out: File[] = [];
  for (const it of Array.from(list as ArrayLike<File | DataTransferItem>)) {
    const f = it instanceof File ? it : it.kind === 'file' ? it.getAsFile() : null;
    if (f && (f.type.startsWith('image/') || /\.(heic|heif|jpe?g|png|webp|gif)$/i.test(f.name))) out.push(f);
  }
  return out;
}
