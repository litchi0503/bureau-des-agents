// Les commandes longues de l'équipe (tests, build, playwright, installation) et le ménage des processus d'une séance.
//   - plusieurs suites de tests en même temps (reliées par « & ») ou en arrière-plan : refusé (la mémoire sature) ;
//   - une seule commande longue à la fois par dépôt (le verrou est tenu par le bureau, voir bureau.ts) ;
//   - au rapport d'un agent : les processus orphelins de la séance (serveurs de dev, navigateurs, tests) sont arrêtés ;
//     à la fin de la demande : tous ceux de la séance. Jamais Docker, Serena, le serveur du bureau ni Claude Code.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { lex } from './policy.ts';

export type LongKind = 'tests' | 'build' | 'playwright' | 'install';

export const LONG_LABEL: Record<LongKind, string> = { tests: 'tests', build: 'build', playwright: 'Playwright', install: 'installation' };

/** La règle, mot pour mot, dans le règlement et les consignes de l'équipe. */
export const RUN_RULE = 'Un seul lancement de tests à la fois. Pour un test instable : ce fichier seulement, en séquence, 3 fois au plus. Arrête tout serveur, navigateur ou processus que tu as lancé avant de rendre ton rapport.';

const RUN_HINT = 'Lance un seul fichier, en séquence : vitest run <fichier> --no-file-parallelism';

/** Les mots utiles d'une commande simple : sans les variables (CI=1), ni nohup, time, npx, env… */
function core(words: string[]): string[] {
  let w = [...words];
  for (;;) {
    while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) w = w.slice(1);
    const n = path.basename(w[0] ?? '');
    if (['nohup', 'time', 'nice', 'env', 'command', 'npx', 'bunx'].includes(n)) { w = w.slice(1); while (w[0]?.startsWith('-')) w = w.slice(1); continue; }
    if ((n === 'pnpm' || n === 'yarn') && w[1] === 'exec') { w = w.slice(2); continue; }
    if (n === 'pnpm' && w[1] === 'dlx') { w = w.slice(2); continue; }
    return w.map((x, i) => (i === 0 ? path.basename(x) : x));
  }
}

/** Le genre d'une commande longue (tests, build, Playwright, installation), ou null. */
export function longKind(words: string[]): LongKind | null {
  const w = core(words);
  const [a, b, c] = w;
  if (!a) return null;
  if (a === 'playwright' || (a === 'npm' && /playwright/.test(w.join(' ')))) return 'playwright';
  if (a === 'vitest' || a === 'jest' || a === 'mocha' || a === 'pytest' || a === 'phpunit') return 'tests';
  if (a === 'node' && w.includes('--test')) return 'tests';
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(a)) {
    const script = b === 'run' || b === 'run-script' ? c : b;
    if (b === 'test' || b === 't' || (script && /^(test|e2e)(:|$)/.test(script))) return 'tests';
    if (script && /^(build|e2e:build)(:|$)/.test(script)) return 'build';
    if (b === 'install' || b === 'i' || b === 'ci' || b === 'add' || (a === 'yarn' && !b)) return 'install';
  }
  if (a === 'vite' && b === 'build') return 'build';
  if (a === 'composer' && (b === 'install' || b === 'update')) return 'install';
  if ((a === 'pip' || a === 'pip3') && b === 'install') return 'install';
  return null;
}

/** Les commandes simples d'une ligne, et si chacune part en arrière-plan (suivie d'un « & » seul). */
export function segments(cmd: string): { words: string[]; bg: boolean }[] {
  const out: { words: string[]; bg: boolean }[] = [];
  let cur: string[] = [];
  let redirect = false;
  for (const t of lex(cmd)) {
    if ('op' in t) {
      if (t.op === '>' || t.op === '<') { redirect = true; continue; }
      if (cur.length) out.push({ words: cur, bg: t.op === '&' });
      cur = [];
      continue;
    }
    if (redirect) { redirect = false; continue; }
    cur.push(t.w);
  }
  if (cur.length) out.push({ words: cur, bg: false });
  return out;
}

/** Les genres de commandes longues d'une ligne de shell (sans doublon). */
export function longKinds(cmd: string): LongKind[] {
  return [...new Set(segments(cmd).map((s) => longKind(s.words)).filter((k): k is LongKind => !!k))];
}

/**
 * Plusieurs suites de tests en même temps, ou une suite lancée en arrière-plan (« & », ou l'option run_in_background
 * de l'outil Bash) : la raison du refus, sinon null.
 */
export function parallelTests(cmd: string, background = false): string | null {
  const all = segments(cmd);
  const isTest = all.map((s) => { const k = longKind(s.words); return k === 'tests' || k === 'playwright'; });
  if (!isTest.some(Boolean)) return null;
  // une suite suivie de « & », ou lancée juste après une commande mise en arrière-plan
  const bgTest = all.some((s, i) => s.bg && (isTest[i] || isTest[i + 1]));
  if (background || bgTest) return `Refusé : plusieurs suites de tests en même temps, ou en arrière-plan, saturent la mémoire de l’ordinateur. ${RUN_HINT}`;
  return null;
}

// ── Le ménage des processus d'une séance ──

export interface Proc { pid: number; ppid: number; cmd: string }

/** Ce qu'on arrête : serveurs de dev, navigateurs, lanceurs de tests. */
const KILL = /\b(vite|next|nuxt|webpack|esbuild|parcel|astro|vitest|jest|mocha|playwright|chrom(e|ium)(-headless)?(_shell)?|headless_shell|firefox|msedge|http-server|live-server|serve|nodemon|tsx watch|php -S|python3? -m http\.server|node --test|npm (run )?(dev|start|test|serve|preview|e2e)|pnpm (run )?(dev|start|test)|yarn (dev|start|test))\b/;
/** Ce qu'on n'arrête jamais. */
const KEEP = /docker|containerd|serena|server\/index\.ts|\bclaude\b|code-server|\bssh\b|\bwsl/i;

export function killable(cmd: string): boolean {
  return KILL.test(cmd) && !KEEP.test(cmd);
}

/** Un nom court pour la note du bureau : « vite », « chromium », « vitest »… */
export function shortName(cmd: string): string {
  const m = KILL.exec(cmd);
  return (m?.[0] ?? path.basename(cmd.split(' ')[0] ?? 'processus')).slice(0, 30);
}

/** Les processus qui portent la marque de la séance (variable BUREAU_SEANCE), lus dans /proc (Linux, WSL). */
export function sessionProcs(token: string, procDir = '/proc'): Proc[] {
  const out: Proc[] = [];
  let pids: string[] = [];
  try { pids = readdirSync(procDir).filter((x) => /^\d+$/.test(x)); } catch { return out; }
  const mark = `BUREAU_SEANCE=${token}`;
  for (const p of pids) {
    try {
      const env = readFileSync(path.join(procDir, p, 'environ'), 'latin1');
      if (!env.split('\0').includes(mark)) continue;
      const cmd = readFileSync(path.join(procDir, p, 'cmdline'), 'utf8').split('\0').filter(Boolean).join(' ');
      const stat = readFileSync(path.join(procDir, p, 'stat'), 'utf8');
      const ppid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      out.push({ pid: Number(p), ppid, cmd });
    } catch { /* processus parti entre-temps, ou pas à nous */ }
  }
  return out;
}

/**
 * Ce qu'il faut arrêter parmi les processus de la séance : à la fin de la demande, tous ceux qu'on arrête ;
 * au rapport d'un agent, seulement les orphelins (qui ne descendent plus du processus de Claude Code).
 */
export function toStop(procs: Proc[], root: number | undefined, onlyOrphans: boolean): Proc[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const underRoot = (p: Proc) => {
    for (let x: Proc | undefined = p, n = 0; x && n < 64; x = byPid.get(x.ppid), n++) if (x.ppid === root || x.pid === root) return true;
    return false;
  };
  return procs.filter((p) => p.pid !== root && killable(p.cmd) && (!onlyOrphans || !root || !underRoot(p)));
}

// ── Les vérifications avant merge, lancées par le bureau ──

export interface CheckResult { ok: boolean; out: string; reason?: string }

/** Une vérification est-elle une suite de tests (durée maximale propre) ? */
export const isTestCheck = (name: string, cmd: string) => /test|e2e|playwright|vitest|jest/i.test(`${name} ${cmd}`);

/**
 * Lance une vérification (sh -c) : arrêtée (avec tout son groupe de processus) au-delà de maxMs, ou après silentMs sans
 * aucune sortie ; la raison dit pourquoi, avec la dernière ligne vue.
 */
export function runCheck(cmd: string, cwd: string, maxMs: number, silentMs: number, env?: NodeJS.ProcessEnv): Promise<CheckResult> {
  return new Promise((resolve) => {
    const child = spawn('sh', ['-c', cmd], { cwd, env: env ?? process.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let last = Date.now();
    let reason: string | undefined;
    const lastLine = () => out.split('\n').map((l) => l.trim()).filter(Boolean).pop()?.slice(0, 160) ?? '(aucune)';
    const stop = (why: string) => {
      if (reason) return;
      reason = why;
      try { process.kill(-child.pid!, 'SIGTERM'); } catch { /* déjà fini */ }
      setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* */ } }, 3000).unref();
    };
    const take = (b: Buffer) => { out = (out + b.toString('utf8')).slice(-20000); last = Date.now(); };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const t0 = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - t0 > maxMs) stop(`arrêtés : plus de ${Math.round(maxMs / 60_000)} min (durée maximale), dernière ligne : ${lastLine()}`);
      else if (Date.now() - last > silentMs) stop(`arrêtés : plus aucune sortie depuis ${Math.round(silentMs / 60_000)} min, dernière ligne : ${lastLine()}`);
    }, Math.min(1000, Math.max(50, silentMs / 4)));
    child.on('close', (code) => {
      clearInterval(timer);
      resolve({ ok: !reason && code === 0, out: out.slice(-600), ...(reason ? { reason } : {}) });
    });
    child.on('error', (e) => { clearInterval(timer); resolve({ ok: false, out: '', reason: e.message }); });
  });
}
