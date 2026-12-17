// La détection des agents bloqués et plantés (fonctions pures, testées dans test/watchdog.test.ts).
//   Bloqué = aucun événement de l'agent depuis le délai réglé (sauf s'il attend ta réponse ou une place).
//   Planté = processus terminé en erreur, résultat d'erreur, erreur du flux, ou limite atteinte sans repli.

/** Depuis combien de minutes l'agent est bloqué, ou 0 s'il ne l'est pas. */
export function blockedFor(now: number, lastSeen: number, delayMin: number, waiting: boolean): number {
  if (waiting) return 0;
  const min = Math.floor((now - lastSeen) / 60_000);
  return min >= delayMin ? min : 0;
}

/**
 * Depuis quand Max est inactif : sa dernière action, ou celle de n'importe quel agent de la demande (un rapport rendu
 * compris). Tant que son équipe travaille, Max attend : ce n'est pas un blocage.
 */
export function chefLastActivity(lastSeen: ReadonlyMap<string, number>, busySince: number | null): number {
  return Math.max(busySince ?? 0, ...lastSeen.values());
}

export interface EndInfo {
  code: number | null;
  signal: string | null;
  stderr: string;
  /** l'arrêt a été demandé (bouton Arrêter, fin de journée) */
  stopping: boolean;
}

/** Pourquoi le processus de Claude Code a planté (phrase lisible), ou null s'il s'est arrêté normalement. */
export function crashReason(e: EndInfo): string | null {
  if (e.stopping) return null;
  if (e.code === 0 && e.signal === null) return null;
  const last = e.stderr.split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' ');
  if (/limit|quota|429/i.test(last)) return `Limite atteinte : ${last.slice(0, 200)}`;
  if (/ENOENT|not found|introuvable/i.test(last)) return 'Claude Code est introuvable.';
  if (/auth|login|401|403/i.test(last)) return 'Claude Code n’est plus connecté (relance « claude » pour te reconnecter).';
  if (last) return last.slice(0, 240);
  return e.signal ? `Claude Code s’est arrêté (${e.signal}).` : `Claude Code s’est arrêté en erreur (code ${e.code}).`;
}

/** Un résultat de tour en erreur : pourquoi (null si c'est une limite d'usage, gérée à part). */
export function resultError(subtype: string, text: string): { reason: string; limit: boolean } {
  const limit = /usage limit|rate limit|limit reached|hit your limit|quota/i.test(text);
  const reason = subtype === 'error_max_turns' ? 'Trop d’étapes d’affilée (limite de tours).'
    : subtype === 'error_during_execution' ? `Erreur pendant le travail${text ? ` : ${text.slice(0, 200)}` : ''}.`
      : text.slice(0, 240) || `Erreur (${subtype}).`;
  return { reason, limit };
}

export interface BlockInput {
  now: number;
  /** délai réglé avant de dire « bloqué » (minutes) */
  delayMin: number;
  /** une permission demandée et sans réponse : la commande et depuis quand */
  ask?: { detail: string; at: number } | null;
  /** la plus ancienne commande commencée et pas finie */
  act?: { detail: string; at: number } | null;
  /** le processus de Claude Code existe encore */
  running: boolean;
  /** pause mémoire en cours, services injoignables */
  memory?: boolean;
  services?: string | null;
  /** dernière action (ms) */
  lastSeen: number;
}

export interface BlockInfo { cause: import('../shared/protocol.ts').BlockCause; text: string; since: number; detail?: string }

const shortCmd = (t: string) => { const x = t.replace(/\s+/g, ' ').trim(); return x.length > 80 ? `${x.slice(0, 79)}…` : x; };

/**
 * Pourquoi un agent est bloqué, dans l'ordre : processus arrêté, pause mémoire, services injoignables, permission
 * attendue, commande longue, et en dernier recours aucune action depuis le délai réglé ; null s'il ne l'est pas.
 */
export function blockReason(i: BlockInput): BlockInfo | null {
  const min = (at: number) => Math.max(1, Math.floor((i.now - at) / 60_000));
  const late = (at: number) => i.now - at >= i.delayMin * 60_000;
  if (!i.running) return { cause: 'process', text: 'Processus arrêté', since: i.lastSeen };
  if (i.memory) return { cause: 'memory', text: 'Pause mémoire', since: i.now };
  if (i.services) return { cause: 'services', text: `Services injoignables : ${i.services}`, since: i.now, detail: i.services };
  if (i.ask && late(i.ask.at)) return { cause: 'permission', text: `Attend ta permission : ${shortCmd(i.ask.detail)}`, since: i.ask.at, detail: i.ask.detail };
  if (i.act && late(i.act.at)) return { cause: 'command', text: `Commande en cours depuis ${min(i.act.at)} min : ${shortCmd(i.act.detail)}`, since: i.act.at, detail: i.act.detail };
  if (!i.ask && !i.act && late(i.lastSeen)) return { cause: 'idle', text: `Aucune action depuis ${min(i.lastSeen)} min`, since: i.lastSeen };
  return null;
}
