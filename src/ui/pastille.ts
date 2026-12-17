// La pastille au-dessus de chaque robot : un point de couleur et un texte court (son état en un coup d'œil).
// Les couleurs se distinguent aussi par leur luminosité (vert clair, bleu, brun, orange, rouge, gris).
import type { AgentState } from '../../shared/protocol.ts';
import type { useOffice } from '../state/store.ts';

type S = ReturnType<typeof useOffice.getState>;

export const PASTILLE: Record<AgentState, { label: string; color: string }> = {
  working: { label: 'Travaille', color: '#7CF0B4' },
  waiting: { label: 'Attend ta réponse', color: '#4FB3FF' },
  queued: { label: 'Attend une place', color: '#4FB3FF' },
  pause: { label: 'Pause café', color: '#B98B5E' },
  blocked: { label: 'Bloqué', color: '#FF9F43' },
  crashed: { label: 'Planté', color: '#E0412F' },
  done: { label: 'Terminé', color: '#8A90A0' },
  interrupted: { label: '⏸ Interrompu', color: '#A7ABB5' },
};

const short = (t: string, n = 20) => {
  const x = t.replace(/\s«\s?(.+?)\s?»/, ' $1').replace(/^J’|^Je /, (m) => (m === 'J’' ? '' : '')).trim();
  const y = x.charAt(0).toUpperCase() + x.slice(1);
  return y.length > n ? y.slice(0, n - 1) + '…' : y;
};

/** Le texte court d'un blocage : sa raison, et depuis combien de minutes. */
export function blockedShort(t: { cause?: string; since?: number; lastAt: number; stateAt: number }, now: number): string {
  const min = Math.max(1, Math.round((now - (t.since || t.lastAt || t.stateAt)) / 60_000));
  switch (t.cause) {
    case 'permission': return 'Attend ta permission';
    case 'command': return `Commande · ${min} min`;
    case 'process': return 'Processus arrêté';
    case 'memory': return 'Pause mémoire';
    case 'services': return 'Services injoignables';
    default: return `Inactif · ${min} min`;
  }
}

/** La phrase entière d'un blocage (fiche, frise, alerte) : « Commande en cours depuis 12 min : npm test »… */
export function blockedLong(t: { cause?: string; since?: number; detail?: string; reason: string; lastAt: number; stateAt: number }, now: number): string {
  const min = Math.max(1, Math.round((now - (t.since || t.lastAt || t.stateAt)) / 60_000));
  const cmd = (t.detail ?? '').replace(/\s+/g, ' ').slice(0, 160);
  switch (t.cause) {
    case 'permission': return `Attend ta permission : ${cmd}`;
    case 'command': return `Commande en cours depuis ${min} min : ${cmd}`;
    case 'process': return 'Processus arrêté : Claude Code ne tourne plus.';
    case 'memory': return 'Pause mémoire : la mémoire de l’ordinateur est presque pleine.';
    case 'services': return t.reason || 'Services injoignables';
    case 'idle': return `Aucune action depuis ${min} min`;
    default: return t.reason || `Aucune action depuis ${min} min`;
  }
}

/** Les agents que Max attend vraiment (ni partis en erreur, ni mis en pause, ni repris par un autre), et ceux qui travaillent. */
export function expected(s: S): { expected: number; working: number } {
  const ids = s.order.filter((k) => s.agents[k] && s.agents[k].status !== 'failed');
  return { expected: ids.length, working: ids.filter((k) => s.agents[k].status === 'working' || s.agents[k].status === 'reporting').length };
}

/**
 * Ce que fait Max, en quelques mots : « J’attends l’équipe » seulement si un agent tourne ; sinon la vérification
 * avant merge en cours, « Je commite », « J’écris le rapport », son action du moment, ou « Je réfléchis ».
 */
export function chefDoing(s: S, now: number): string {
  const { expected: n, working } = expected(s);
  if (working > 0) return `J’attends l’équipe : ${n - working} rapport${n - working > 1 ? 's' : ''} sur ${n}`;
  if (s.check?.state === 'running') return `Vérification avant merge : ${s.check.name.toLowerCase()}`;
  const act = s.chef.act;
  if (act && now - act.at < 90_000) {
    const d = `${act.label} ${act.detail}`;
    if (/\bgit\b[^|;&]*\bcommit\b/.test(d)) return 'Je commite';
    if (/\bgit\b[^|;&]*\b(merge|push)\b/.test(d)) return 'Je fusionne';
    if (/rapport\.md|etat\.md/.test(d) && act.kind === 'edit') return /etat/.test(d) ? 'Je note où on en est' : 'J’écris le rapport';
    if (/\b(test|vitest|jest|playwright|lint|tsc|build)\b/.test(d) && act.kind === 'bash') return 'Je vérifie : tests';
    if (now - act.at < 8000) return short(act.label, 40);
  }
  return 'Je réfléchis';
}

/** L'état à afficher pour Max (« chef ») ou un agent, et son texte court ; null = pas de pastille. */
export function pastilleOf(who: string, s: S, now: number): { state: AgentState; text: string; color: string } | null {
  const t = s.track[who];
  const pick = (state: AgentState, text?: string) => ({ state, text: text ?? PASTILLE[state].label, color: PASTILLE[state].color });
  if (who === 'chef') {
    if (s.pause) return pick('pause');
    if (!s.mission) return null;
  } else if (!s.agents[who]) return null;
  if (Object.values(s.asks).some((a) => a.who === who)) return pick('waiting');
  const a = who === 'chef' ? null : s.agents[who];
  if (a?.status === 'done' || a?.status === 'reporting') return pick('done');
  if (a?.status === 'failed' && a.end === 'paused') return pick('pause');
  if (a?.status === 'failed' && a.end === 'interrupted') return pick('interrupted');
  if (a?.status === 'failed' || t?.state === 'crashed') return pick('crashed');
  if (t?.state === 'interrupted') return pick('interrupted');
  // Max n'est jamais « bloqué » tant qu'un de ses agents travaille : il attend son équipe
  if (who === 'chef' && t?.state === 'blocked' && s.order.some((k) => s.agents[k]?.status === 'working')) return pick('working', 'Attend l’équipe');
  if (t?.state === 'blocked') return pick('blocked', blockedShort(t, now));
  if (t?.state === 'queued') return pick('queued');
  if (t?.state === 'pause') return pick('pause');
  if (who === 'chef') {
    const busy = s.busySince !== null;
    if (!busy) {
      const last = s.chef.say || s.final?.text || '';
      if (/\?\s*$|À valider\s*:/m.test(last.trim())) return pick('waiting');
      return pick('done');
    }
    if (expected(s).working > 0) return pick('working', 'Attend l’équipe');
    return pick('working', short(chefDoing(s, now)));
  }
  if (a?.act) return pick('working', short(a.act.label));
  return pick('working', 'S’installe');
}
