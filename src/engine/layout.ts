// Le plan du bureau : une grille de 22 × 16 cases de 16 pixels, vue de dessus (en 3/4, comme dans
// les jeux en pixel art). Chaque pôle a son îlot, avec autant de chaises que de places ; Max est au centre,
// devant le tableau du plan ; la porte est en bas, c'est par là qu'arrive l'équipe.
import type { Pole, Role } from '../../shared/protocol.ts';

export const T = 16;
export const COLS = 22;
export const ROWS = 16;
export const W = COLS * T;
export const H = ROWS * T;

export type FurnKind =
  | 'desk' | 'chefDesk' | 'chair' | 'chefChair' | 'plantBig' | 'plantTall' | 'plantSmall' | 'rack' | 'printer'
  | 'cooler' | 'coffee' | 'sofa' | 'tableLow' | 'shelf' | 'lamp' | 'easel' | 'bin' | 'jukebox';

export interface Furn {
  id: string;
  kind: FurnKind;
  /** case en haut à gauche de l'emprise au sol */
  tx: number;
  ty: number;
  /** emprise au sol, en cases (bloque le passage) */
  w: number;
  h: number;
  role?: Role;
  seed?: number;
}

export interface Seat {
  id: string;
  role: Role;
  /** la case où le robot s'arrête avant de s'asseoir */
  tile: [number, number];
  /** les pieds du robot une fois assis (en pixels) */
  x: number;
  y: number;
  deskId: string;
}

export interface Zone { role: Role; label: string; x: number; y: number; w: number; h: number }

/** Les îlots du bureau (le tapis au sol et l'étiquette), un par pôle. */
export const ZONES: Zone[] = [
  { role: 'redaction', label: 'Rédaction', x: 1, y: 3, w: 6, h: 3 },
  { role: 'communication', label: 'Communication', x: 1, y: 6, w: 6, h: 3 },
  { role: 'recherche', label: 'Recherche', x: 1, y: 10, w: 6, h: 3 },
  { role: 'code', label: 'Code', x: 15, y: 3, w: 6, h: 3 },
  { role: 'design', label: 'Design', x: 15, y: 6, w: 6, h: 3 },
  { role: 'relecture', label: 'Relecture', x: 15, y: 10, w: 6, h: 3 },
  { role: 'chef', label: 'Max, chef de projet', x: 9, y: 6, w: 4, h: 3 },
];

/** Les bureaux possibles de chaque îlot (3 au plus) : on en pose autant que de places. */
const DESKS: Record<Exclude<Pole, 'chef'>, [number, number][]> = {
  // près de la bibliothèque (les archives, en bas à gauche)
  recherche: [[1, 12], [3, 12], [5, 12]],
  // un bureau libre, en haut à gauche
  redaction: [[1, 5], [3, 5], [5, 5]],
  // entre Recherche et Rédaction, sur le mur de gauche
  communication: [[1, 8], [3, 8], [5, 8]],
  // près du serveur
  code: [[15, 5], [17, 5], [19, 5]],
  // près du chevalet et de son écran de maquettes
  design: [[15, 8], [17, 8], [19, 8]],
  // près de l'imprimante
  relecture: [[15, 12], [17, 12], [19, 12]],
};

/** Les meubles et les places : refaits quand le nombre de places change (voir setPlaces). */
export const FURNITURE: Furn[] = [];
export const SEATS: Seat[] = [];
/** change à chaque nouveau plan (le dessin, les clics et les chemins se recalculent) */
export let layoutVersion = 0;

function build(places: Partial<Record<Pole, number>>) {
  const furn: Furn[] = [];
  const seats: Seat[] = [];
  const desk = (role: Role, tx: number, ty: number) => {
    const id = `desk-${role}-${tx}-${ty}`;
    furn.push({ id, kind: 'desk', tx, ty, w: 2, h: 1, role, seed: tx * 31 + ty });
    furn.push({ id: `chair-${id}`, kind: 'chair', tx, ty: ty - 1, w: 0, h: 0, role });
    seats.push({ id: `seat-${id}`, role, tile: [tx, ty - 1], x: (tx + 1) * T, y: ty * T - 1, deskId: id });
  };
  for (const [role, list] of Object.entries(DESKS) as [Exclude<Pole, 'chef'>, [number, number][]][]) {
    const n = Math.max(1, Math.min(3, places[role] ?? 1));
    for (const [tx, ty] of list.slice(0, n)) desk(role, tx, ty);
  }
  // Le bureau du chef, face à toi, devant le tableau
  furn.push({ id: 'chefDesk', kind: 'chefDesk', tx: 9, ty: 7, w: 4, h: 1, role: 'chef' });
  furn.push({ id: 'chefChair', kind: 'chefChair', tx: 10, ty: 6, w: 0, h: 0, role: 'chef' });
  // Le matériel et la déco
  furn.push({ id: 'rack', kind: 'rack', tx: 14, ty: 3, w: 1, h: 1 });
  furn.push({ id: 'printer', kind: 'printer', tx: PRINTER[0], ty: PRINTER[1], w: 1, h: 1 });
  furn.push({ id: 'cooler', kind: 'cooler', tx: 9, ty: 4, w: 1, h: 1 });
  // le chevalet, entre Code et Design, côté couloir
  furn.push({ id: 'easel', kind: 'easel', tx: 14, ty: 6, w: 1, h: 1 });
  // la plante de gauche a laissé sa place au pôle Communication : elle est au bord du couloir
  furn.push({ id: 'plant-left', kind: 'plantBig', tx: 7, ty: 9, w: 1, h: 1, seed: 3 });
  furn.push({ id: 'plant-entry-l', kind: 'plantTall', tx: 8, ty: 14, w: 1, h: 1, seed: 5 });
  furn.push({ id: 'plant-entry-r', kind: 'plantBig', tx: 13, ty: 14, w: 1, h: 1, seed: 9 });
  furn.push({ id: 'plant-relecture', kind: 'plantTall', tx: 14, ty: 12, w: 1, h: 1, seed: 11 });
  furn.push({ id: 'sofa', kind: 'sofa', tx: 2, ty: 14, w: 3, h: 1 });
  furn.push({ id: 'tableLow', kind: 'tableLow', tx: 2, ty: 13, w: 2, h: 0 });
  furn.push({ id: 'lamp', kind: 'lamp', tx: 1, ty: 14, w: 1, h: 1 });
  furn.push({ id: 'shelf', kind: 'shelf', tx: 5, ty: 14, w: 2, h: 1 });
  furn.push({ id: 'coffee', kind: 'coffee', tx: 16, ty: 14, w: 3, h: 1 });
  furn.push({ id: 'jukebox', kind: 'jukebox', tx: 14, ty: 14, w: 2, h: 1 });
  furn.push({ id: 'plant-coffee', kind: 'plantBig', tx: 19, ty: 14, w: 1, h: 1, seed: 21 });
  furn.push({ id: 'lamp-r', kind: 'lamp', tx: 20, ty: 14, w: 1, h: 1 });
  furn.push({ id: 'bin', kind: 'bin', tx: 7, ty: 12, w: 0, h: 0 });
  FURNITURE.splice(0, FURNITURE.length, ...furn);
  SEATS.splice(0, SEATS.length, ...seats);
  layoutVersion++;
}

/** L'imprimante (le présentoir gris), entre Design et Relecture, côté couloir. */
export const PRINTER: [number, number] = [14, 9];

let placesKey = '';
/** Autant de chaises que de places, pôle par pôle. Renvoie vrai si le plan a changé. */
export function setPlaces(places: Partial<Record<Pole, number>>): boolean {
  const key = JSON.stringify(Object.entries(places).sort());
  if (key === placesKey) return false;
  placesKey = key;
  build(places);
  return true;
}

build({ recherche: 2 });

export const CHEF_SEAT: Seat = { id: 'seat-chef', role: 'chef', tile: [10, 6], x: 11 * T, y: 7 * T - 1, deskId: 'chefDesk' };

/** Les points de passage importants. Les pieds d'un robot debout sur une case : (x*16+8, y*16+13). */
export const SPOTS = {
  door: [10, 15] as [number, number],
  doorOut: { x: 11 * T, y: 16 * T + 6 },
  /** là où Max t'accueille, et où il te présente le rendu */
  reception: [10, 12] as [number, number],
  receptionPx: { x: 11 * T, y: 12 * T + 13 },
  /** devant le tableau du plan */
  board: [10, 3] as [number, number],
  boardPx: { x: 11 * T, y: 3 * T + 13 },
  /** devant le bureau du chef : on y rend son rapport */
  deliver: [[10, 8], [11, 8], [9, 8], [12, 8], [10, 9], [11, 9]] as [number, number][],
  /** pour ceux qui n'ont pas de bureau libre */
  overflow: [[7, 4], [8, 7], [13, 6], [7, 10], [14, 10], [8, 11], [13, 11], [7, 13]] as [number, number][],
};

/** Le tableau du plan, accroché au mur du fond (en pixels). */
export const BOARD = { x: 128, y: 7, w: 96, h: 35 };
export const WINDOWS = [{ x: 22, y: 8, w: 66, h: 32 }, { x: 264, y: 8, w: 66, h: 32 }];
export const NEON = { x: 97, y: 11 };
export const CLOCK = { x: 232, y: 13 };
export const POSTER = { x: 252, y: 12, w: 10, h: 14 };
export const DOOR = { x: 160, y: 228, w: 32, h: 28 };

/** La grille des cases où l'on peut marcher. */
export function walkGrid(): boolean[][] {
  const g: boolean[][] = [];
  for (let y = 0; y < ROWS; y++) {
    g.push([]);
    for (let x = 0; x < COLS; x++) g[y].push(x >= 1 && x <= 20 && y >= 3 && y <= 14);
  }
  // la porte
  g[15][10] = true;
  g[15][11] = true;
  for (const f of FURNITURE) {
    for (let y = f.ty; y < f.ty + f.h; y++) for (let x = f.tx; x < f.tx + f.w; x++) if (g[y]?.[x] !== undefined) g[y][x] = false;
  }
  return g;
}

export const tileFeet = (t: [number, number]) => ({ x: t[0] * T + 8, y: t[1] * T + 13 });
