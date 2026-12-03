// La consommation d'une demande : on additionne l'usage de chaque échange avec le modèle (Max et ses agents,
// toutes les séances), par modèle et par agent. Partagé par le serveur et le navigateur ; testé dans test/usage.test.ts.
import type { MissionUsage, OfficeEvent, TokenCount } from './protocol.ts';

/** Au-delà de ce contexte relu à chaque échange, une séance coûte cher : la fiche passe en orange et Max passe la main. */
export const CONTEXT_ALERT = 150_000;

type UsageEv = Extract<OfficeEvent, { k: 'usage' }>;

export const emptyUsage = (): MissionUsage => ({ byModel: {}, byAgent: {} });
export const tokensOf = (c: TokenCount) => c.input + c.output + c.cacheWrite + c.cacheRead;
/** le contexte relu à un échange : tout ce qui entre (nouveau, écrit en cache, relu du cache) */
export const contextOf = (c: TokenCount) => c.input + c.cacheWrite + c.cacheRead;

/** L'usage d'un message de Claude Code (message.usage), en jetons ; null s'il n'y a rien. */
export function countOf(u: Record<string, unknown> | undefined | null): TokenCount | null {
  if (!u) return null;
  const n = (k: string) => Number(u[k] ?? 0) || 0;
  const c = { input: n('input_tokens'), output: n('output_tokens'), cacheWrite: n('cache_creation_input_tokens'), cacheRead: n('cache_read_input_tokens') };
  return tokensOf(c) > 0 ? c : null;
}

/**
 * Ajoute un échange à la consommation de la demande. Renvoie vrai quand cet échange fait passer la séance
 * de l'agent au-dessus de CONTEXT_ALERT pour la première fois (l'alerte à donner).
 */
export function addUsage(u: MissionUsage, ev: UsageEv, name: string): boolean {
  const m = (u.byModel[ev.model || '?'] ??= { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
  m.input += ev.input; m.output += ev.output; m.cacheWrite += ev.cacheWrite; m.cacheRead += ev.cacheRead;
  const a = (u.byAgent[ev.who] ??= { name, tokens: 0, context: 0, maxContext: 0 });
  if (name) a.name = name;
  const ctx = contextOf(ev);
  a.tokens += tokensOf(ev);
  a.context = ctx;
  const crossed = a.maxContext <= CONTEXT_ALERT && ctx > CONTEXT_ALERT;
  a.maxContext = Math.max(a.maxContext, ctx);
  return crossed;
}

export function totalUsage(u: MissionUsage): TokenCount {
  const t = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  for (const c of Object.values(u.byModel)) { t.input += c.input; t.output += c.output; t.cacheWrite += c.cacheWrite; t.cacheRead += c.cacheRead; }
  return t;
}

/** « 1,2 M », « 85 k », « 900 » : un nombre de jetons court, pour une colonne ou une fiche. */
export function shortTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} M`;
  if (n >= 1000) return `${Math.round(n / 1000)} k`;
  return String(Math.round(n));
}

/** La ligne ajoutée à la fin du rapport : « Consommation : N jetons, dont X % de relecture de contexte ; agent le plus coûteux : … ». */
export function usageLine(u: MissionUsage | undefined): string {
  if (!u) return '';
  const t = totalUsage(u);
  const all = tokensOf(t);
  if (!all) return '';
  const pct = Math.round((t.cacheRead / all) * 100);
  const top = Object.values(u.byAgent).sort((a, b) => b.tokens - a.tokens)[0];
  return `Consommation : ${all.toLocaleString('fr-FR')} jetons, dont ${pct} % de relecture de contexte ; agent le plus coûteux : ${top ? `${top.name} (${shortTokens(top.tokens)})` : 'aucun'}.`;
}
