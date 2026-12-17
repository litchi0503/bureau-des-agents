// Ce que fait Max, en quelques mots (bulle et pastille) : fonctions pures, sans le navigateur (testées côté serveur).

/** Ce qu'il faut savoir de l'état du bureau pour le dire. */
export interface DoingState {
  order: string[];
  agents: Record<string, { status: string }>;
  check: { name: string; state: string } | null;
  chef: { act: { kind: string; label: string; detail: string; at: number } | null };
}

const short = (t: string, n = 20) => {
  const x = t.replace(/\s«\s?(.+?)\s?»/, ' $1').replace(/^J’|^Je /, '').trim();
  const y = x.charAt(0).toUpperCase() + x.slice(1);
  return y.length > n ? y.slice(0, n - 1) + '…' : y;
};

/** Les agents que Max attend vraiment (ni partis en erreur, ni mis en pause, ni repris par un autre), et ceux qui travaillent. */
export function expected(s: DoingState): { expected: number; working: number } {
  const ids = s.order.filter((k) => s.agents[k] && s.agents[k].status !== 'failed');
  return { expected: ids.length, working: ids.filter((k) => s.agents[k].status === 'working' || s.agents[k].status === 'reporting').length };
}

/**
 * Ce que fait Max, en quelques mots : « J’attends l’équipe » seulement si un agent tourne ; sinon la vérification
 * avant merge en cours, « Je commite », « J’écris le rapport », son action du moment, ou « Je réfléchis ».
 */
export function chefDoing(s: DoingState, now: number): string {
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

