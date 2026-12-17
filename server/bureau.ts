// Le bureau, côté serveur. Il vit dans un vrai dossier, ~/Documents/Bureau des agents/ :
//   - « Règlement du bureau.md » : ce que l'équipe doit savoir sur toi (Max le lit avant chaque mission) ;
//   - « Missions/ » : un dossier par mission, où l'équipe range tout ce qu'elle produit ;
//   - « .bureau/ » (caché) : l'état du bureau et l'enregistrement de chaque mission (pour la rejouer).
// Une mission = une séance Claude Code lancée dans le dossier de la mission. On peut lui reparler
// une fois finie (retouches) : la même séance reprend.
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { existsSync, readdirSync, readFileSync, renameSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { appendFile, copyFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { countStats, emptyStats, normRole, roleOfType, ROLES } from '../shared/activity.ts';
import type { AgentState, ClaudeInfo, ConvLine, MemInfo, FileInfo, Logged, MissionInfo, OfficeEvent, Pole, Quota, RefreshInfo, Role, ServerMsg, Settings, TeamEntry, VersionInfo } from '../shared/protocol.ts';
import { ClaudeProcess, Normalizer, quotaFromEvent, type ClaudeBinary, type TurnResult } from './claude.ts';
import { checkImages, citedImages, countAttached, imagesNote, MAX_IMAGES_PER_AGENT, saveImages, type ImageIn } from './attachments.ts';
import { agentsJson, ALWAYS_ALLOWED, COMM_SKILLS_DIR, chefPrompt, poleModel, SESSION_TOOLS } from './team.ts';
import { DEFAULT_FRESH, defaultSettings, lightRequest, mergeSettings, migrateTeam, modelFamily, modelLabel, modelRank, type ModelId } from '../shared/settings.ts';
import { checkReviewBash, checkReviewWrite } from './policy.ts';
import { guardDecision } from './guard.ts';
import { History } from './history.ts';
import { openPath } from './opener.ts';
import { branchFromRequest, dirtyTree, dropEmptyBranch, enrich, ensureCommitHook, git, listDirs, mapContext, newProject, prepareBranch, projectHome, ProjectLocks, signaturesBeforePush, slug, wideReadFirst } from './projects.ts';
import { addRow, EMPTY_BACKLOG, nextId, parseBacklog, questionCount, setRow } from './backlog.ts';
import { classifyBash, checkReadOnlyBash, checkReadOnlyWrite, gitVerdict, isMergeToBase, longOutputHint, withHint, type Ask, type GitContext } from './policy.ts';
import type { ProjectBrief } from './team.ts';
import { excludeSerenaDir, findUvx, uvxBin } from './serena.ts';
import { isSerenaTool, SERENA_ALLOWED, SERENA_DENIED, SERENA_VERSION, serenaMcpConfig, serenaToolAllowed } from '../shared/serena.ts';
import type { BacklogRow, CarnetInfo, ProjectInfo } from '../shared/protocol.ts';
import { memStep, memUsed, topProcs } from './memory.ts';
import { detectServices, downServices } from './services.ts';
import { deletionLabel, deletionTargets, trackedAmong } from './deletions.ts';
import { isTestCheck, killable, LONG_LABEL, runCheck, longKinds, parallelTests, RUN_RULE, sessionProcs, shortName, toStop } from './runs.ts';
import { blockReason, chefLastActivity, crashReason, resultError } from './watchdog.ts';
import { kTokens, resumeRisky, sessionUsage } from './economy.ts';
import { addUsage, CONTEXT_ALERT, emptyUsage, tokensOf, totalUsage, usageLine } from '../shared/usage.ts';

const RULES_FILE = 'Règlement du bureau.md';
const HOOK_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'hook.ts');
/** au-delà, un appel Agent qui attend une place est refusé (Max pourra le relancer plus tard) */
const SLOT_WAIT_MS = 20 * 60 * 1000;

type Json = Record<string, any>;
/** La réponse au hook PreToolUse (voir server/hook.ts). */
export interface HookReply { exit: 0 | 2; stdout?: string; stderr?: string }
const pass: HookReply = { exit: 0 };
/** permis sans passer par les permissions de Claude Code (lecture seule, ou accord de ton patron) */
const allow: HookReply = { exit: 0, stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } }) };
const deny = (stderr: string): HookReply => ({ exit: 2, stderr });

const RULES_TEMPLATE = `# Le règlement du bureau

Max, le chef de projet, lit ce fichier avant chaque mission. Écris-y ce que l'équipe doit savoir
sur toi, avec tes mots, comme si tu briefais de nouveaux collègues.

## Qui je suis
<!-- Par exemple : « Je m'appelle Alex, je suis coach sportif à Lyon. Je vends des programmes en ligne à des femmes de 30 à 45 ans. » -->

## Comment travailler pour moi
- Réponds-moi en français, simplement.
- Va droit au but : je veux des livrables prêts à servir.
- Range tout dans le dossier de la mission, avec des noms de fichiers clairs.
- Un seul lancement de tests à la fois. Pour un test instable : ce fichier seulement, en séquence, 3 fois au plus.
- Arrête tout serveur, navigateur ou processus que tu as lancé avant de rendre ton rapport.
- Les images que je joins (dossier pieces-jointes/) : Max ne les ouvre pas, il les confie aux agents qui en ont besoin, 10 au plus par agent.
`;

const README = `# Le Bureau des agents

Ici travaille ton équipe d'agents IA (des agents Claude Code).

- « Règlement du bureau.md » : ce que l'équipe doit savoir sur toi. Max, le chef, le lit avant chaque mission.
- « Missions » : un dossier par mission. Tout ce que l'équipe produit (rapports, pages web, textes) y est rangé.

Le dossier caché « .bureau » garde l'état du bureau et l'enregistrement de chaque mission, pour la rejouer.
Tu peux le supprimer pour tout recommencer.
`;

/**
 * Les réglages par défaut. Le garde-fou se règle dans le bureau ; les anciennes variables d'environnement
 * (BUREAU_MAX_ENERGY, BUREAU_MAX_MISSION) servent de repli tant que rien n'est enregistré.
 */
function initialSettings(): Settings {
  const s = defaultSettings();
  const env = percentFromEnv('BUREAU_MAX_ENERGY', -1);
  if (env >= 0) { const v = env === 0 ? 100 : Math.max(10, Math.round(env / 5) * 5); s.guard.max5h = v; s.guard.maxWeek = v; }
  const mission = percentFromEnv('BUREAU_MAX_MISSION', -1);
  if (mission > 0) s.guard.budget = [5, 10, 15, 25].find((x) => x >= mission) ?? 25;
  return s;
}
const IDLE_STOP_MS = 15 * 60 * 1000;
/** au-delà, Max écrit etat.md et repart dans une séance neuve (dès la fin de l'action en cours) */
export const CHEF_FRESH_TOKENS = 80_000;
/** la ligne qui finit un tour de Max quand une étape est terminée : le bureau le relance dans une séance neuve */
const STEP_DONE = /(^|\n)[ \t]*\[Étape terminée\][ \t]*\.?[ \t]*$/;
const STEP_MARK = /\n?[ \t]*\[Étape terminée\][ \t]*\.?[ \t]*$/;
/** la mémoire de Max entre deux séances, dans le dossier de la demande */
const etatFile = (m: MissionInfo) => path.join(m.folder, 'etat.md');
const hasEtat = (m: MissionInfo) => FRESH && existsSync(etatFile(m));
/** BUREAU_FRESH=off (pour mesurer) : mêmes étapes, mais Max garde sa séance (l'ancien comportement) */
const FRESH = process.env.BUREAU_FRESH !== 'off';
const MAX_LOG = 8000;
const MAX_MISSIONS = 300;

/** Pourcentage (0-100) lu dans une variable d'environnement ; 0 ou invalide = pas de limite. */
function percentFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 100) : 0;
}
/** « aujourd'hui à 23:30 », « demain à 08:00 » ou « mardi 27 octobre à 08:00 ». */
function whenFr(ms: number): string {
  const d = new Date(ms);
  const hm = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const day = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const now = new Date();
  if (day(d) === day(now)) return `aujourd’hui à ${hm}`;
  if (day(d) === day(new Date(now.getTime() + 86400000))) return `demain à ${hm}`;
  return `${d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} à ${hm}`;
}

/** Garde-fous pour ne pas vider l'abonnement : plafond de l'énergie 5 h, et part maximale d'une mission. */
const PAUSE_RESUME_TEXT = 'La pause café est finie : l’énergie est rechargée. Reprends exactement là où l’équipe s’était arrêtée, sans refaire ce qui est déjà fait, et mène la mission à son terme. Une commande a pu être coupée en cours d’exécution (« stopped while running… may have run in part ») : avant de refaire quoi que ce soit, fais vérifier l’état réel (git status, git diff, fichiers déjà écrits), et rappelle-le dans le brief de l’agent qui reprend la tâche.';
/** ajouté au brief d'un agent qui reprend la tâche d'un agent arrêté (pause café, plantage, interruption) */
const TAKEOVER_TEXT = '\n\n[Message du bureau] Tu reprends la tâche d’un agent arrêté en cours de route : une de ses commandes a pu s’exécuter en partie. Avant de refaire quoi que ce soit, vérifie l’état réel (git status, git diff, les fichiers déjà écrits), puis continue à partir de là.';
/** après le début d'une pause café, un agent qui s'arrête est « mis en pause », jamais « planté » (pendant ce délai) */
const PAUSE_GRACE_MS = 3 * 60_000;
/** deux tâches se ressemblent (même lot, mêmes mots) : la seconde reprend la première */
export function sameTask(a: string, b: string): boolean {
  const norm = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 1);
  const x = norm(a), y = norm(b);
  if (!x.length || !y.length) return false;
  if (x.join(' ') === y.join(' ')) return true;
  const lot = (w: string[]) => w.join(' ').match(/\blot ([a-z0-9]+)/)?.[1];
  if (lot(x) && lot(x) === lot(y)) return true;
  const inter = x.filter((w) => y.includes(w)).length;
  return inter / new Set([...x, ...y]).size >= 0.5;
}
/** au-delà, un fichier n'est pas gardé en version (vidéos, gros exports) */
const MAX_VERSION_SIZE = 5_000_000;
const MAX_VERSIONS = 30;

/** Un nom de dossier sûr pour ranger les versions d'un fichier. */
const versionDirName = (rel: string) => rel.replace(/[\\/]+/g, '__').replace(/[^\w.\-À-ÿ ]+/g, '_').slice(0, 160);

/** La pause café en cours : quelle mission reprendre, et quand (ms). Sauvegardée pour survivre à un redémarrage. */
interface Pause { missionId: string; resumeAt: number; text: string }
/** Une réponse (Telegram) pour une mission, gardée tant que l'équipe finit une autre demande. */
interface Reply { missionId: string; text: string }
interface State {
  missions: MissionInfo[]; settings: Settings; pause?: Pause; quota?: Quota; projects?: ProjectInfo[];
  /** la dernière mission qui a posé une question (les réponses par Telegram vont chez elle) */
  askedBy?: string;
  replies?: Reply[];
}
/** Une permission demandée par le bureau (hook) : on attend la réponse de ton patron. */
interface HookAsk { cur: Current; who: string; asks: Ask[]; resolve: (r: 'once' | 'request' | 'no') => void; timer: NodeJS.Timeout; at?: number; detail?: string }
/** au-delà, une permission sans réponse est refusée (le hook attend au plus 30 min) */
const ASK_WAIT_MS = 28 * 60 * 1000;

interface Live {
  proc: ClaudeProcess;
  norm: Normalizer;
  stopping: boolean;
  /** le dernier message envoyé (pour le renvoyer si la reprise de séance échoue) */
  lastText: string;
  resumed: boolean;
  /** le dernier message vient de ton patron (et non d'une reprise automatique) */
  byUser: boolean;
  /** une séance neuve (repartie de etat.md) : l'alerte des 80 000 jetons ne compte qu'après son premier tour */
  fresh?: boolean;
}

interface Current {
  mission: MissionInfo;
  log: Logged[];
  live: Live | null;
  /** les prénoms déjà donnés dans cette mission */
  names: Set<string>;
  /** la part de la semaine déjà utilisée (0-1) quand la demande a commencé : sert à son budget */
  quotaBase?: number;
  /** le budget de la demande est atteint : Max a demandé s'il continue */
  budgetAsked?: boolean;
  budgetUsed?: number;
  watcher: FSWatcher | null;
  fileTimers: Map<string, NodeJS.Timeout>;
  idleTimer: NodeJS.Timeout | null;
  /** depuis quand l'équipe travaille (null = au repos) */
  busySince: number | null;
  stopAsked: boolean;
  lastChefText: string;
  /** les places occupées, pôle par pôle (identifiants des appels Agent) */
  slots: Map<Pole, Set<string>>;
  /** les appels Agent qui attendent une place */
  waiters: { pole: Pole; id: string; resolve: (ok: boolean) => void; timer: NodeJS.Timeout }[];
  /** le modèle de chaque agent (pour la fiche et les bascules) */
  models: Map<string, string>;
  /** le dernier état noté de chaque agent */
  states: Map<string, AgentState>;
  /** les agents déjà relancés une fois après un plantage */
  relaunched: Set<string>;
  /** la demande travaille dans un projet : ses consignes (git, carte, carnet) */
  brief?: ProjectBrief;
  /** un merge vers la base a été vérifié et autorisé : la base peut être poussée */
  baseOpen?: boolean;
  /** les permissions accordées « pour cette demande » (leurs clés) */
  permKeys: Set<string>;
  /** des messages du bureau pour Max (accès du projet changé…), ajoutés en tête de ton prochain message */
  notices: string[];
  /** « Reprendre quand même » : le prochain message reprend la séance sans nouvel avertissement */
  resumeOk?: boolean;
  /** le bureau a déjà demandé à Max d'écrire etat.md (contexte au-delà de 80 000 jetons) dans cette séance */
  renewAsked?: boolean;
  /** combien de fois Max est reparti à neuf dans cette demande */
  renewals?: number;
  /** les outils en cours (vus commencer, pas encore finir) : qui, quoi, depuis quand */
  openActs: Map<string, { who: string; tool: string; detail: string; at: number }>;
  /** l'étape de la demande lue dans le carnet (pour voir Max passer à la suivante) */
  step?: string;
  /** le début de la dernière pause café de cette demande (ms) */
  pausedAt?: number;
  /** les services du projet trouvés injoignables à la dernière vérification (texte du bandeau), ou null */
  servicesDown?: string | null;
  /** la marque des processus de la séance (variable BUREAU_SEANCE), pour le ménage */
  seance: string;
  /** pourquoi chaque agent est noté « bloqué » (pour ne le dire qu'une fois par raison) */
  blocks: Map<string, { cause: string; text: string; detail?: string }>;
  /** les agents partis sans finir (planté, pause, interruption), pas encore repris par un autre */
  unfinished: Map<string, { role: Role; task: string; name: string }>;
}

/** Un message gardé le temps que tu choisisses : reprendre une longue séance, ou repartir d'un résumé. */
interface PendingResume { missionId: string; text: string; via: 'ui' | 'telegram' }

function newCurrent(mission: MissionInfo, extra: Partial<Current> = {}): Current {
  return {
    mission, log: [], live: null, names: new Set(), watcher: null, fileTimers: new Map(), idleTimer: null,
    busySince: null, stopAsked: false, lastChefText: '', slots: new Map(), waiters: [], models: new Map(),
    states: new Map(), relaunched: new Set(), permKeys: new Set(), notices: [], openActs: new Map(), unfinished: new Map(), blocks: new Map(), seance: `${mission.id}-${randomBytes(4).toString('hex')}`, ...extra,
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Un titre court, tiré de la demande : « Analyse mes 5 concurrents et fais-moi… » → « Analyse mes 5 concurrents et fais-moi » */
function titleOf(prompt: string) {
  const first = prompt.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0] ?? '';
  let t = first.replace(/[.!?:;,]+$/, '');
  if (t.length > 46) t = t.slice(0, 46).replace(/\s+\S*$/, '') + '…';
  return t ? t[0].toUpperCase() + t.slice(1) : 'Mission';
}

/** Le contexte d'une demande précédente (sa séance n'est plus reprenable), en tête de la nouvelle. */
function contextOf(m: MissionInfo, folder: string): string {
  const rel = path.relative(folder, m.folder) || '.';
  return `Contexte : cette demande prend la suite de « ${m.title} », dont la séance n’est plus reprenable. Son dossier : ${rel} (lis d’abord son rapport.md s’il existe). Ce qui avait été demandé : « ${m.prompt.replace(/\s+/g, ' ').slice(0, 1200)} ».${m.final ? ` Le dernier message de Max : « ${m.final.replace(/\s+/g, ' ').slice(0, 1200)} ».` : ''} Ne redemande pas ce qui y est déjà décidé.`;
}

/** Max attend une réponse de ton patron (questions, validation) dans ce message ? */
// (la ligne « Consommation : … » ajoutée par le bureau à la fin du rapport ne compte pas)
const waitsForAnswer = (t: string) => questionCount(t) > 0 || /À valider\s*:/i.test(t) || /\?\s*$/.test(t.replace(/\n+Consommation : [^\n]*\s*$/, '').trim());

const cleanName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');

/** Le contenu du règlement, sans les commentaires d'exemple. */
function readRules(dir: string) {
  try {
    return readFileSync(path.join(dir, RULES_FILE), 'utf8').replace(/<!--[\s\S]*?-->/g, '').slice(0, 20000);
  } catch { return ''; }
}

export class Bureau {
  readonly dir: string;
  readonly missionsDir: string;
  private stateFile: string;
  private recDir: string;
  private verDir: string;
  private state: State = { missions: [], settings: initialSettings() };
  private saveTimer: NodeJS.Timeout | null = null;
  current: Current | null = null;
  quota: Quota | null = null;
  private pauseTimer: NodeJS.Timeout | null = null;
  /** le jeton secret du hook (propre à ce lancement du bureau) et son adresse (posée par index.ts) */
  readonly hookToken = randomBytes(24).toString('hex');
  hookUrl = '';
  /** les permissions demandées par le bureau, en attente de ta réponse */
  private hookAsks = new Map<string, HookAsk>();
  /** une seule commande longue à la fois par dépôt (tests, build, Playwright, installation) : qui la tient */
  private runLocks = new Map<string, { id: string; who: string; name: string; kind: string; since: number; mission: string }>();
  /** BUREAU_PROC_DIR : un faux /proc pour les tests du ménage */
  procDir = process.env.BUREAU_PROC_DIR ?? '/proc';
  /** la pause mémoire en cours (au-dessus du seuil réglé), ou null */
  memPause: { since: number; pct: number } | null = null;
  /** la dernière mesure de la mémoire (%) ; BUREAU_MEM_FILE : un faux /proc/meminfo pour les tests */
  memPct: number | null = null;
  memFile = process.env.BUREAU_MEM_FILE ?? '/proc/meminfo';
  /** les services injoignables du projet de la demande (« Redis injoignable sur 127.0.0.1:6379 »…), ou null */
  private servicesDown(cur: Current): string | null { return cur.servicesDown ?? null; }
  /** les modèles dont le quota est plein, jusqu'à quand (ms) */
  private limits = new Map<ModelId, number>();
  /** l'historique des agents, sur le disque */
  readonly history: History;
  private histChain: Promise<void> = Promise.resolve();
  /** une seule demande à la fois par projet */
  readonly locks = new ProjectLocks();

  private claude: ClaudeBinary | null;
  private broadcast: (m: ServerMsg) => void;

  constructor(claude: ClaudeBinary | null, broadcast: (m: ServerMsg) => void, dir?: string) {
    this.claude = claude;
    this.broadcast = broadcast;
    this.dir = dir ?? path.join(os.homedir(), 'Documents', 'Bureau des agents');
    this.missionsDir = path.join(this.dir, 'Missions');
    this.stateFile = path.join(this.dir, '.bureau', 'state.json');
    this.recDir = path.join(this.dir, '.bureau', 'missions');
    this.verDir = path.join(this.dir, '.bureau', 'versions');
    this.history = new History(this.dir);
  }

  async init() {
    const fresh = !existsSync(this.dir);
    await mkdir(this.recDir, { recursive: true });
    await mkdir(this.missionsDir, { recursive: true });
    if (fresh) await writeFile(path.join(this.dir, 'LISEZ-MOI.md'), README);
    if (!existsSync(path.join(this.dir, RULES_FILE))) await writeFile(path.join(this.dir, RULES_FILE), RULES_TEMPLATE);
    if (existsSync(this.stateFile)) {
      try {
        const s = JSON.parse(await readFile(this.stateFile, 'utf8')) as Partial<State>;
        this.state = { ...s, missions: Array.isArray(s.missions) ? s.missions : [], settings: mergeSettings(initialSettings(), s.settings), pause: s.pause, quota: s.quota };
        // l'ancien préréglage Équilibré (Max en Fable) passe au nouveau (Max en Opus)
        this.state.settings.team = migrateTeam(this.state.settings.team);
        // la dernière mesure d'énergie : le bureau l'affiche dès l'ouverture (elle se périme toute seule à la recharge)
        this.quota = s.quota ?? null;
      } catch { /* état illisible : on repart proprement */ }
    }
    // une mission restée « au travail » (le bureau a été coupé pendant qu'elle tournait) est arrêtée
    for (const m of this.state.missions) if (m.status === 'working') m.status = 'stopped';
    await this.history.init(this.settings.follow.keepMonths, this.state.missions, this.recDir).catch((e) => console.error('  ⚠  Historique des agents :', e instanceof Error ? e.message : e));
    await this.markInterrupted().catch(() => {});
    await this.recountUsage().catch(() => {});
    await this.restore();
    this.startProbing();
    setInterval(() => this.watchdog(), 30_000).unref();
    this.memTick();
    setInterval(() => this.memTick(), 15_000).unref();
    // au démarrage du bureau : les services de chaque projet
    for (const p of this.projects) if (p.services?.length) void this.checkServices(p).catch(() => {});
  }

  /**
   * Les agents d'une demande coupée (bureau arrêté pendant qu'ils travaillaient) passent à « Interrompu » :
   * une ligne de plus dans l'historique et dans l'enregistrement de la mission, sans réécrire l'ancien.
   */
  private async markInterrupted() {
    const stale = await this.history.interruptStale();
    const at = Date.now();
    for (const { missionId, id } of stale) {
      const ev: OfficeEvent = { k: 'state', who: id, state: 'interrupted', reason: 'interrompu (bureau redémarré)' };
      // un agent interrompu quitte son poste (sinon, à la réouverture, il reste assis comme s'il travaillait)
      const leave: OfficeEvent = { k: 'leave', who: id, ok: false, tokens: 0, tools: 0, ms: 0, end: 'interrupted' };
      const lines = [JSON.stringify({ at, ev }), ...(id === 'chef' ? [] : [JSON.stringify({ at, ev: leave })])].join('\n');
      await appendFile(path.join(this.recDir, `${missionId}.jsonl`), lines + '\n').catch(() => {});
    }
  }

  /**
   * La consommation d'une demande arrêtée ou plantée (bureau coupé avant la sauvegarde) : refaite à partir de son
   * enregistrement, échange par échange. Une seule fois par demande (ensuite, elle est gardée au fil de l'eau).
   */
  private async recountUsage() {
    let changed = false;
    for (const m of this.state.missions) {
      if (m.status === 'working' || (m.usage && Object.keys(m.usage.byModel).length)) continue;
      const raw = await readFile(path.join(this.recDir, `${m.id}.jsonl`), 'utf8').catch(() => '');
      const u = emptyUsage();
      const names = new Map<string, string>([['chef', 'Max']]);
      for (const line of raw.split('\n')) {
        if (!line.includes('"usage"') && !line.includes('"hire"')) continue;
        try {
          const ev = (JSON.parse(line) as Logged).ev;
          if (ev.k === 'hire') names.set(ev.id, ev.name);
          else if (ev.k === 'usage') addUsage(u, ev, names.get(ev.who) ?? 'Un agent');
        } catch { /* ligne abîmée */ }
      }
      m.usage = u;
      changed = true;
    }
    if (changed) this.save();
  }

  claudeInfo(): ClaudeInfo {
    return this.claude ? { found: true, version: this.claude.version, path: this.claude.path } : { found: false };
  }

  get settings() { return this.state.settings; }

  setSettings(p: Partial<Settings>) {
    this.state.settings = mergeSettings(this.state.settings, p);
    this.save();
    this.broadcast({ t: 'settings', settings: this.state.settings });
  }

  missions(): MissionInfo[] {
    return [...this.state.missions].sort((a, b) => b.createdAt - a.createdAt).slice(0, 60);
  }

  hello(): ServerMsg {
    const c = this.current;
    return {
      t: 'hello', claude: this.claudeInfo(), dir: this.dir, settings: this.settings, quota: this.quota,
      missions: this.missions(), current: c ? { mission: c.mission, log: c.log } : null, pause: this.pauseInfo(), projects: this.projects,
      refresh: this.refreshInfo(), memory: this.memInfo(), services: this.servicesInfo(),
    };
  }

  memInfo(): MemInfo {
    return { pct: this.memPct, cap: this.settings.guard.memory ?? 85, paused: !!this.memPause, ...(this.memPause ? { since: this.memPause.since } : {}) };
  }

  /**
   * Toutes les 15 s : la mémoire de l'ordinateur. Au-dessus du seuil : « Pause mémoire » (le hook fait patienter les
   * commandes et les nouveaux agents ; rien n'est coupé), alerte avec les 5 processus les plus gourmands ; reprise sous 70 %.
   */
  memTick() {
    const pct = memUsed(this.memFile);
    const before = this.memPct;
    this.memPct = pct;
    const step = memStep(pct, !!this.memPause, this.settings.guard.memory ?? 85);
    const cur = this.current;
    if (step === 'pause') {
      this.memPause = { since: Date.now(), pct: pct! };
      const top = topProcs(5, this.procDir).map((p) => `${p.name} (${p.mb.toLocaleString('fr-FR')} Mo)`).join(', ');
      const msg = `Pause mémoire : l’ordinateur utilise ${Math.round(pct!)} % de sa mémoire (seuil ${this.settings.guard.memory ?? 85} %). L’équipe attend que ça redescende sous 70 % : aucune commande ni nouvel agent d’ici là.${top ? ` Les plus gourmands : ${top}.` : ''}`;
      this.notify('pause', `🧠 ${msg}`);
      if (cur && cur.mission.status === 'working') {
        this.record(cur, { k: 'note', who: 'chef', text: msg, level: 'warn' });
        this.record(cur, { k: 'state', who: 'chef', state: 'pause', reason: 'Pause mémoire' });
      }
    } else if (step === 'resume') {
      this.memPause = null;
      this.notify('pause', `Fin de la pause mémoire (${Math.round(pct!)} %) : l’équipe reprend.`);
      if (cur && cur.mission.status === 'working') {
        this.record(cur, { k: 'note', who: 'chef', text: `Fin de la pause mémoire (${Math.round(pct!)} %) : l’équipe reprend.`, level: 'info' });
        this.record(cur, { k: 'state', who: 'chef', state: 'working', reason: 'Fin de la pause mémoire' });
      }
    }
    if (step || before === null || pct === null || Math.abs((before ?? 0) - pct) >= 1) this.broadcast({ t: 'memory', memory: this.memInfo() });
  }

  /** Pendant une pause mémoire, une commande ou un nouvel agent attend (au plus 25 min) que la mémoire redescende. */
  private async memWait(cur: Current, who: string, what: string) {
    if (!this.memPause) return;
    const name = who === 'chef' ? 'Max' : this.hireOf(cur, who)?.name ?? 'Un agent';
    this.record(cur, { k: 'note', who, text: `${name} patiente (pause mémoire) avant ${what}.`, level: 'info' });
    const t0 = Date.now();
    while (this.memPause && Date.now() - t0 < 25 * 60_000 && this.current === cur && cur.mission.status === 'working') {
      await new Promise((r) => setTimeout(r, this.memWaitStepMs));
    }
  }
  memWaitStepMs = 5000;
  /** les services injoignables, par projet ; ce qu'il faut relancer quand ils répondent à nouveau */
  private svcDown = new Map<string, string[]>();
  private afterServices: { projectId: string; run: () => Promise<unknown> } | null = null;
  serviceTimeoutMs = 3000;

  /** Vérifie les services d'un projet, prévient le navigateur (bandeau), et note l'état dans la demande en cours. */
  async checkServices(proj: ProjectInfo): Promise<string[]> {
    const down = proj.services?.length ? await downServices(proj.services, this.serviceTimeoutMs) : [];
    const before = this.svcDown.get(proj.id) ?? [];
    if (down.length) this.svcDown.set(proj.id, down); else this.svcDown.delete(proj.id);
    if (down.length || before.length) this.broadcast({ t: 'services', projectId: proj.id, name: proj.name, down, canRestart: !!proj.restartCmd });
    const cur = this.current;
    if (cur && cur.mission.projectId === proj.id) cur.servicesDown = down.length ? down.join(' · ') : null;
    return down;
  }

  servicesInfo(): { projectId: string; name: string; down: string[]; canRestart: boolean }[] {
    return [...this.svcDown.entries()].map(([id, down]) => { const p = this.project(id); return { projectId: id, name: p?.name ?? '', down, canRestart: !!p?.restartCmd }; });
  }

  /**
   * « Relancer les services » : la commande de relance du projet (le clic vaut permission), une nouvelle vérification,
   * puis ce qui attendait les services repart (demande lancée ou reprise, ou Max prévenu).
   */
  async restartServices(projectId: string): Promise<string> {
    const proj = this.project(projectId);
    if (!proj) throw new Error('Ce projet n’existe plus.');
    if (!proj.restartCmd) throw new Error('Aucune commande de relance dans la fiche du projet.');
    this.broadcast({ t: 'services', projectId, name: proj.name, down: this.svcDown.get(projectId) ?? [], canRestart: true, restarting: true });
    const r = await runCheck(proj.restartCmd, proj.path, 5 * 60_000, 3 * 60_000);
    const down = await this.checkServices(proj);
    const cur = this.current;
    if (down.length) {
      this.broadcast({ t: 'services', projectId, name: proj.name, down, canRestart: true });
      return `Toujours injoignable après la relance${r.ok ? '' : ` (la commande a échoué${r.reason ? ` : ${r.reason}` : ''})`} : ${down.join(', ')}.`;
    }
    if (cur && cur.mission.projectId === projectId) {
      this.record(cur, { k: 'note', who: 'chef', text: 'Services relancés : tout répond.', level: 'info' });
      if (cur.mission.status === 'working' && cur.live?.proc.alive) cur.live.proc.send('[Message du bureau] Les services du projet (base, cache) répondent à nouveau : tu peux reprendre les tests et les agents.');
    }
    const next = this.afterServices?.projectId === projectId ? this.afterServices : null;
    this.afterServices = null;
    if (next) await next.run().catch((e) => this.broadcast({ t: 'toast', kind: 'error', text: e instanceof Error ? e.message : String(e) }));
    return next ? 'Services relancés : tout répond, l’équipe reprend.' : 'Services relancés : tout répond.';
  }
  /** une vérification avant merge sans aucune sortie pendant ce délai est arrêtée */
  checkSilentMs = 5 * 60_000;

  /** La part de la semaine utilisée (0-1) : 0 si elle s'est déjà rechargée, undefined si inconnue. */
  private weekUsed(): number | undefined {
    const q = this.quota;
    if (!q || q.sevenDay === undefined) return undefined;
    return q.sevenDayResetsAt && Date.now() >= q.sevenDayResetsAt * 1000 ? 0 : q.sevenDay;
  }

  /** Pourquoi on doit faire une pause café, et quand reprendre (ms), ou null si tout va bien (voir server/guard.ts). */
  private limitReason(cur?: Current | null): { message: string; resumeAt: number } | null {
    const r = guardDecision({ now: Date.now(), quota: this.quota, guard: this.settings.guard, bypass: cur?.mission.bypass });
    if (r.kind !== 'pause') return null;
    const where = r.window === '5h' ? 'la fenêtre de 5 h' : 'la semaine';
    return {
      resumeAt: r.resumeAt,
      message: `☕ Pause café : ton abonnement est utilisé à ${Math.round(r.used * 100)} % sur ${where} (plafond ${r.cap} %). L’équipe reprend toute seule ${whenFr(r.resumeAt)}.`,
    };
  }

  /** Appelé à chaque mesure d'énergie : plafond atteint = pause café ; budget de la demande atteint = Max demande. */
  private guard() {
    const cur = this.current;
    if (!cur || cur.mission.status !== 'working' || cur.stopAsked) return;
    if (cur.quotaBase === undefined) cur.quotaBase = this.weekUsed();
    const r = guardDecision({ now: Date.now(), quota: this.quota, guard: this.settings.guard, base: cur.quotaBase, bypass: cur.mission.bypass });
    if (r.kind === 'pause') {
      const why = this.limitReason(cur);
      if (why) this.startPause(cur, why.resumeAt, why.message);
    } else if (r.kind === 'budget' && !cur.budgetAsked) {
      cur.budgetAsked = true;
      cur.budgetUsed = r.used;
      this.stop();
    }
  }

  /** La pause café : on note où reprendre, on arrête l'équipe, et la reprise se fera toute seule (même après un redémarrage). */
  private startPause(cur: Current, resumeAt: number, message: string) {
    if (this.state.pause?.missionId === cur.mission.id && cur.mission.status !== 'working') return;
    cur.pausedAt = Date.now();
    this.record(cur, { k: 'error', message });
    this.record(cur, { k: 'state', who: 'chef', state: 'pause', reason: message });
    this.state.pause = { missionId: cur.mission.id, resumeAt, text: PAUSE_RESUME_TEXT };
    this.save();
    this.armPause();
    this.notify('pause', message);
    this.stop();
    // l'interruption polie ne suffit pas quand plusieurs agents travaillent en parallèle : au bout de 5 s, on coupe net
    const proc = cur.live?.proc;
    if (proc) setTimeout(() => { if (proc.alive) proc.kill(); }, 5000).unref();
  }

  /** Une nouvelle mesure d'énergie : on la montre, on la garde, et on vérifie les limites. */
  private setQuota(q: Partial<Quota>) {
    this.quota = { fiveHour: 0, resetsAt: null, ...this.quota, ...q, ...(q.models ? { models: { ...this.quota?.models, ...q.models } } : {}) };
    this.broadcast({ t: 'quota', quota: this.quota });
    this.state.quota = this.quota;
    this.save();
    this.guard();
  }

  /**
   * Claude Code n'envoie pas toujours la mesure d'énergie pendant une mission : on la demande donc avec une toute petite
   * requête (une ligne, Haiku, puissance faible, sans outil ni séance gardée), au démarrage puis toutes les 2 minutes tant
   * qu'une mission travaille. Renvoie la mesure lue (ou null). Deux demandes en même temps partagent la même requête.
   */
  private probing: Promise<Partial<Quota> | null> | null = null;
  probeQuota(): Promise<Partial<Quota> | null> {
    if (!this.claude) return Promise.resolve(null);
    this.probing ??= this.measure().finally(() => { this.probing = null; });
    return this.probing;
  }

  private async measure(): Promise<Partial<Quota> | null> {
    const env = { ...process.env };
    if (process.env.BUREAU_USE_API_KEY !== '1') { delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN; }
    const args = ['-p', '--model', 'haiku', '--effort', 'low', '--restricted', '--tools', '', '--no-session-persistence', '--output-format', 'stream-json', '--verbose'];
    const out = await new Promise<string>((resolve) => {
      const p = execFile(this.claude!.path, args, { cwd: os.tmpdir(), env, timeout: 90000, maxBuffer: 16 * 1024 * 1024 }, (_err, stdout) => resolve(String(stdout ?? '')));
      p.stdin?.end('Réponds juste : ok\n');
    });
    let got: Partial<Quota> | null = null;
    for (const line of out.split('\n')) {
      if (!line.includes('rate_limit_event')) continue;
      try {
        const m = JSON.parse(line);
        if (m.type !== 'rate_limit_event') continue;
        const part = quotaFromEvent(m);
        if (Object.keys(part).length) { got = { ...(got ?? {}), ...part }; this.setQuota(part); }
      } catch { /* ligne abîmée */ }
    }
    return got;
  }

  private startProbing() {
    setTimeout(() => { void this.probeQuota(); }, 3000).unref();
    setInterval(() => { if (this.current?.mission.status === 'working') void this.probeQuota(); }, 2 * 60 * 1000).unref();
  }

  // ── « Actualiser » : mesurer tout de suite (après un reset de l'abonnement, par exemple) ──
  /** au plus une mesure demandée toutes les 30 s */
  refreshGapMs = 30_000;
  private refreshAt = 0;
  private refreshing = false;
  refreshInfo(): RefreshInfo { return { busy: this.refreshing, until: this.refreshAt + this.refreshGapMs }; }

  /**
   * Mesure la consommation réelle, met les jauges à jour, puis : sous le plafond, la pause café est levée (et effacée)
   * et la demande en pause reprend sa séance ; toujours au plafond, la pause reste, avec la nouvelle heure de reprise.
   * Renvoie la phrase à afficher (et à envoyer sur Telegram).
   */
  async refreshQuota(): Promise<string> {
    const now = Date.now();
    if (this.refreshing) return 'Mesure en cours…';
    if (now - this.refreshAt < this.refreshGapMs) return `Mesure déjà faite il y a un instant : réessaie dans ${Math.ceil((this.refreshAt + this.refreshGapMs - now) / 1000)} s.`;
    if (!this.claude) throw new Error('Claude Code n’est pas installé sur cet ordinateur.');
    this.refreshing = true;
    this.refreshAt = now;
    this.broadcast({ t: 'refresh', refresh: this.refreshInfo() });
    try {
      // l'état périmé : les limites propres à un modèle déjà rechargées, et la bascule « quota plein » notée avant
      this.limits.clear();
      if (this.quota?.models) for (const [k, v] of Object.entries(this.quota.models)) if (!v.resetsAt || v.resetsAt * 1000 <= now) delete this.quota.models[k];
      const part = await this.probeQuota().catch(() => null);
      if (!part) return 'Mesure impossible : Claude Code n’a pas donné la consommation. Réessaie dans un moment.';
      const q = this.quota;
      const measured = q ? `5 h ${Math.round(q.fiveHour * 100)} %${q.sevenDay !== undefined ? `, semaine ${Math.round(q.sevenDay * 100)} %` : ''}` : '';
      const p = this.state.pause;
      if (!p) return `Consommation mesurée : ${measured}.`;
      const why = this.limitReason();
      if (why) {
        p.resumeAt = why.resumeAt;
        this.save();
        this.armPause();
        const hm = new Date(why.resumeAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
        return `Toujours au plafond, reprise vers ${why.resumeAt - now < 20 * 3_600_000 ? hm : whenFr(why.resumeAt)}`;
      }
      if (this.current?.mission.status === 'working' && this.current.mission.id !== p.missionId) return 'Sous le plafond, mais une autre demande travaille : la reprise suivra.';
      return (await this.liftPause(p, 'Reprise (consommation actualisée)')) ? 'Reprise' : 'Sous le plafond, mais la reprise a échoué (voir le journal).';
    } finally {
      this.refreshing = false;
      this.broadcast({ t: 'refresh', refresh: this.refreshInfo() });
    }
  }

  pauseInfo() { const p = this.state.pause; return p ? { missionId: p.missionId, resumeAt: p.resumeAt } : null; }

  /** Programme la reprise automatique (elle survit à un redémarrage du bureau : voir init). */
  private armPause() {
    this.broadcast({ t: 'pause', pause: this.pauseInfo() });
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.pauseTimer = null;
    const p = this.state.pause;
    if (!p) return;
    const delay = Math.min(Math.max(p.resumeAt - Date.now(), 0) + 15000, 2 ** 31 - 1);
    this.pauseTimer = setTimeout(() => { void this.endPause(); }, delay);
  }

  private async endPause() {
    const p = this.state.pause;
    this.pauseTimer = null;
    if (!p) return;
    // une mesure fraîche (la dernière date peut-être d'avant le reset), puis : une autre fenêtre est peut-être encore pleine
    await this.probeQuota().catch(() => {});
    const why = this.limitReason();
    if (why) { p.resumeAt = why.resumeAt; this.save(); this.armPause(); return; }
    // une autre mission est en cours : on ne la dérange pas
    if (this.current?.mission.status === 'working') { this.pauseTimer = setTimeout(() => { void this.endPause(); }, 5 * 60 * 1000); return; }
    await this.liftPause(p, 'Reprise après la pause café');
  }

  /** Fin de la pause café : on l'efface, et la demande reprend sa séance (--resume) là où elle s'était arrêtée. */
  private async liftPause(p: Pause, reason: string): Promise<boolean> {
    if (this.pauseTimer) { clearTimeout(this.pauseTimer); this.pauseTimer = null; }
    try {
      if (this.current?.mission.id !== p.missionId) await this.reopen(p.missionId);
      this.state.pause = undefined;
      this.save();
      this.broadcast({ t: 'pause', pause: null });
      const cur = this.current;
      if (cur) this.record(cur, { k: 'state', who: 'chef', state: 'working', reason });
      this.notify('pause', `Fin de la pause café : l’équipe reprend « ${cur?.mission.title ?? ''} ».`);
      this.say(p.text, { auto: true });
      return true;
    } catch (e) {
      const cur = this.current;
      if (cur) this.record(cur, { k: 'error', message: `La pause café est finie, mais je n’ai pas pu reprendre : ${e instanceof Error ? e.message : String(e)}` });
      this.state.pause = undefined;
      this.save();
      this.broadcast({ t: 'pause', pause: null });
      return false;
    }
  }

  /** Remet une mission passée sur le bureau (historique compris) : Max reprend sa séance dès qu'on lui parle. */
  async reopen(missionId: string): Promise<void> {
    const m = this.mission(missionId);
    if (!m) throw new Error('Mission introuvable.');
    if (this.current?.mission.status === 'working') throw new Error('L’équipe est déjà sur une mission.');
    if (this.current) this.close();
    const raw = await readFile(path.join(this.recDir, `${m.id}.jsonl`), 'utf8').catch(() => '');
    const log: Logged[] = [];
    const names = new Set<string>();
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const l = JSON.parse(line) as Logged;
        log.push(l);
        if (l.ev.k === 'hire') names.add(l.ev.name);
      } catch { /* ligne abîmée : on la saute */ }
    }
    const proj = m.projectId ? this.project(m.projectId) : null;
    const firstText = (log.find((x) => x.ev.k === 'start')?.ev as { text?: string } | undefined)?.text ?? '';
    const requestId = m.requestId ?? /^\[Demande (D-\d+)\]/.exec(firstText)?.[1] ?? '';
    const brief = proj ? await this.projectBrief(proj, m, m.branch ?? '', requestId, null).catch(() => undefined) : undefined;
    // la taille réelle de la séance (une ancienne mission ne l'a pas notée)
    const file = this.sessionFile(m.sessionId);
    const usage = file ? await sessionUsage(file) : null;
    if (usage && usage.tokens > (m.contextTokens ?? 0)) m.contextTokens = usage.tokens;
    const step = proj && brief ? parseBacklog(await readFile(this.carnetFile(proj).abs, 'utf8').catch(() => ''))?.find((r) => r.id === requestId)?.step : undefined;
    const cur = newCurrent(m, { log, names, lastChefText: m.final ?? '', quotaBase: this.weekUsed(), brief, ...(step ? { step } : {}) });
    // les agents partis sans finir (pause café, plantage, interruption) : un nouvel agent sur la même tâche les « reprend »
    for (const { ev } of log) {
      if (ev.k === 'leave' && !ev.ok) { const h = this.hireOf(cur, ev.who); if (h) cur.unfinished.set(ev.who, { role: normRole(h.role), task: h.task, name: h.name }); }
      if (ev.k === 'replaced') cur.unfinished.delete(ev.who);
    }
    this.current = cur;
    this.watch(cur);
    this.broadcast({ t: 'mission', mission: m });
  }

  /** Le fichier de la séance Claude Code (Claude Code range ses séances dans ~/.claude/projects/<dossier>/<séance>.jsonl), ou null. */
  private sessionFile(sessionId?: string): string | null {
    if (!sessionId || !/^[\w-]+$/.test(sessionId)) return null;
    const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
    try {
      const d = readdirSync(root).find((x) => existsSync(path.join(root, x, `${sessionId}.jsonl`)));
      return d ? path.join(root, d, `${sessionId}.jsonl`) : null;
    } catch { return null; }
  }

  /** La séance Claude Code existe-t-elle encore ? */
  sessionResumable(sessionId?: string): boolean { return !!this.sessionFile(sessionId); }

  /**
   * Reprendre cette séance renverrait combien de jetons ? 0 si c'est raisonnable. La taille vient du dernier échange de Max
   * (fichier de la séance, sinon ce que le bureau a noté), l'âge du cache de la dernière activité.
   */
  async resumeCost(m: MissionInfo): Promise<number> {
    // Max repartira de etat.md, dans une séance neuve : la reprise ne coûte rien de plus
    if (hasEtat(m) && ((m.contextTokens ?? 0) > (this.settings.freshAt ?? DEFAULT_FRESH) || !this.sessionResumable(m.sessionId))) return 0;
    const file = this.sessionFile(m.sessionId);
    const u = file ? await sessionUsage(file) : null;
    const tokens = Math.max(u?.tokens ?? 0, m.contextTokens ?? 0);
    const lastAt = Math.max(u?.lastAt ?? 0, m.lastActiveAt ?? 0, m.endedAt ?? 0);
    return resumeRisky(tokens, lastAt, Date.now()) ? tokens : 0;
  }

  /** Le message gardé pendant l'avertissement « Reprendre cette séance va renvoyer environ N jetons ». */
  private pendingResume: PendingResume | null = null;
  hasPendingResume() { return !!this.pendingResume; }

  /** L'avertissement : une fenêtre dans le bureau, et la phrase pour Telegram. */
  private warnResume(m: MissionInfo, tokens: number, text: string, via: 'ui' | 'telegram'): string {
    this.pendingResume = { missionId: m.id, text, via };
    this.broadcast({ t: 'resume_warn', warn: { missionId: m.id, title: m.title, tokens, ...(text ? { text } : {}) } });
    return `⚠️ Reprendre « ${m.title} » va renvoyer environ ${kTokens(tokens)} jetons (la séance est longue). Réponds « résumé » (conseillé : une nouvelle demande part d’un résumé de 30 lignes) ou « reprendre » (reprendre quand même).`;
  }

  /**
   * « Reprendre » : la mission revient sur le bureau avec sa séance, et ton prochain message la continue.
   * Si sa séance n'existe plus, le bureau le dit et propose une nouvelle demande avec son contexte (renvoie false).
   */
  async resume(missionId: string, opts: { check?: boolean; force?: boolean } = {}): Promise<boolean> {
    const m = this.mission(missionId);
    if (!m) throw new Error('Mission introuvable.');
    if (this.current?.mission.id === missionId) {
      if (opts.force) this.current.resumeOk = true;
      this.broadcast(this.hello());
      return true;
    }
    if (this.current?.mission.status === 'working') throw new Error('L’équipe est déjà sur une demande : attends qu’elle la rende, ou arrête-la.');
    if (!this.sessionResumable(m.sessionId) && !hasEtat(m)) {
      this.broadcast({ t: 'resume_failed', missionId: m.id, title: m.title, reason: m.sessionId ? 'Claude Code a effacé cette séance (trop ancienne ou introuvable).' : 'Cette mission n’a pas de séance enregistrée.' });
      return false;
    }
    // le bouton « Reprendre » : une longue séance demande d'abord ton accord
    if (opts.check && !opts.force) {
      const tokens = await this.resumeCost(m);
      if (tokens) { this.warnResume(m, tokens, '', 'ui'); return false; }
    }
    const rp = m.projectId ? this.project(m.projectId) : null;
    if (rp?.services?.length) {
      const down = await this.checkServices(rp);
      if (down.length) {
        this.afterServices = { projectId: rp.id, run: () => this.resume(missionId, opts) };
        throw new Error(`${down.join(', ')} : la reprise attend. ${rp.restartCmd ? 'Clique « Relancer les services » dans le bandeau rouge.' : 'Relance-les, puis réessaie.'}`);
      }
    }
    await this.reopen(missionId);
    if (opts.force && this.current) this.current.resumeOk = true;
    this.broadcast(this.hello());
    return true;
  }

  /**
   * Ta réponse à l'avertissement : « Reprendre quand même » (la séance reprend, avec le message gardé), ou
   * « Nouvelle demande avec un résumé » (par défaut) : Max écrit un résumé de 30 lignes et la nouvelle demande part de là.
   */
  async resumeChoice(choice: 'summary' | 'force', missionId?: string, edited?: string): Promise<string> {
    const p = this.pendingResume?.missionId === missionId || !missionId ? this.pendingResume : null;
    this.pendingResume = null;
    const m = this.mission(p?.missionId ?? missionId ?? '');
    if (!m) return 'Il n’y a plus rien à reprendre.';
    // le texte relu (et peut-être modifié) dans la fenêtre passe avant celui gardé
    const text = edited !== undefined ? edited.trim() : p?.text ?? '';
    if (choice === 'force') {
      if (!(await this.resume(m.id, { force: true }))) return `Je ne peux plus reprendre « ${m.title} » (séance effacée).`;
      if (text) this.say(text, { force: true });
      return text ? `Transmis à Max ✅ (« ${m.title} » reprend)` : `« ${m.title} » est rouverte : écris à Max.`;
    }
    await this.startFromSummary(m, text);
    return `Nouvelle demande lancée : Max écrit d’abord un résumé de « ${m.title} », puis repart de là.`;
  }

  /** Une nouvelle demande qui part d'un résumé de l'ancienne (au lieu de renvoyer toute sa séance au modèle). */
  private async startFromSummary(m: MissionInfo, text: string) {
    if (this.current?.mission.status === 'working') throw new Error('L’équipe est déjà sur une demande : attends qu’elle la rende, ou arrête-la.');
    const digest = await this.digest(m);
    const next = text ? `répondre à ce message de ton patron : « ${text} »` : 'reprendre là où l’équipe s’était arrêtée';
    const prompt = `Cette demande prend la suite de « ${m.title} », dont la séance était trop longue pour être reprise. Étape 1 : lis interne/ancienne-seance.md (dans le dossier de cette demande) et le rapport de la demande précédente, puis écris resume.md dans le dossier de cette demande : 30 lignes au plus (le but, ce qui est fait, ce qui reste, les décisions prises, les fichiers clés). Ne relis aucune capture d’écran pour ça. Étape 2 : en partant de ce résumé, ${next}.`;
    await this.start(prompt, { projectId: m.projectId, contextFrom: m.id, digest, title: `Suite de « ${m.title.replace(/…$/, '')} »` });
  }

  /** Ce que le bureau a enregistré d'une demande, en court : de quoi écrire un résumé sans relire la séance. */
  private async digest(m: MissionInfo): Promise<string> {
    const raw = await readFile(path.join(this.recDir, `${m.id}.jsonl`), 'utf8').catch(() => '');
    const out: string[] = [`# Ancienne séance : ${m.title}`, '', `Demande d’origine : ${m.prompt.replace(/\s+/g, ' ').slice(0, 1500)}`, ''];
    const flat = (t: string, n: number) => t.replace(/\s+/g, ' ').trim().slice(0, n);
    // les échanges viennent de conversation.jsonl (en entier, avec le canal), l'équipe de l'enregistrement
    const conv = await this.conversation(m.id).catch(() => ({ lines: [] as ConvLine[] }));
    if (conv.lines.length) {
      out.push('## Les échanges', '');
      for (const l of conv.lines) {
        if (l.kind === 'session') { out.push(`--- Nouvelle séance de Max (${new Date(l.at).toLocaleString('fr-FR')}) ---`); continue; }
        const who = l.who === 'toi' ? 'Ton patron' : l.who === 'max' ? 'Max' : 'Le bureau';
        out.push(`- ${who}${l.via === 'telegram' ? ' (par Telegram)' : ''} : ${l.text.trim()}`);
      }
      out.push('', '## L’équipe', '');
    }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let l: Logged;
      try { l = JSON.parse(line) as Logged; } catch { continue; }
      const ev = l.ev;
      if (!conv.lines.length && ev.k === 'start') out.push(`- Ton patron : ${flat(ev.text, 600)}`);
      else if (!conv.lines.length && ev.k === 'say' && ev.who === 'chef') out.push(`- Max : ${flat(ev.text, 500)}`);
      else if (ev.k === 'hire') out.push(`- Agent ${ev.name} (${ev.type}) : ${flat(ev.task, 80)}`);
      else if (ev.k === 'report') out.push(`  Rapport : ${flat(ev.text, 400)}`);
      else if (ev.k === 'end') out.push(`- Fin (${ev.ok ? 'terminée' : 'arrêtée'}).`);
    }
    if (m.files.length) out.push('', `Fichiers rendus : ${m.files.map((f) => f.path).slice(0, 60).join(', ')}`);
    if (m.branch) out.push(`Branche : ${m.branch}`);
    if (m.final) out.push('', `Dernier message de Max : ${flat(m.final, 2000)}`);
    // les débuts et la fin comptent le plus : on coupe au milieu si c'est trop long
    const all = out.join('\n');
    return all.length > 24000 ? `${all.slice(0, 8000)}\n\n[…]\n\n${all.slice(-16000)}` : all;
  }

  /**
   * Une réponse envoyée par Telegram : elle va à la mission qui a posé la question, même terminée (elle est reprise),
   * jamais à une nouvelle demande. Si l'équipe finit une autre demande, la réponse attend la fin de celle-ci.
   */
  async replyFromTelegram(text: string, isAnswer: boolean): Promise<string> {
    const cur = this.current;
    const target = (isAnswer && this.state.askedBy && this.mission(this.state.askedBy)) || cur?.mission || (this.state.askedBy ? this.mission(this.state.askedBy) : null);
    if (!target) return 'Aucune demande à qui répondre : écris /demande &lt;projet&gt; &lt;texte&gt;.';
    if (cur?.mission.id === target.id) {
      const r = this.say(text, { via: 'telegram' });
      return typeof r === 'string' ? r : 'Transmis à Max ✅';
    }
    if (cur?.mission.status === 'working') {
      (this.state.replies ??= []).push({ missionId: target.id, text });
      this.save();
      return `L’équipe finit « ${cur.mission.title} » : ta réponse ira à « ${target.title} » juste après.`;
    }
    // une longue séance : on demande sur Telegram avant de la reprendre
    const tokens = await this.resumeCost(target);
    if (tokens && this.sessionResumable(target.sessionId)) return this.warnResume(target, tokens, text, 'telegram');
    if (!(await this.resume(target.id))) return `Je ne peux plus reprendre « ${target.title} » (séance effacée). Ouvre le bureau pour lancer une nouvelle demande avec son contexte.`;
    if (this.current) this.current.resumeOk = true;
    this.say(text);
    return `Transmis à Max ✅ (« ${target.title} » reprend)`;
  }

  /** Après une demande : d'abord les réponses gardées (Telegram), sinon la suivante du carnet (si le projet enchaîne). */
  private async afterFinish(cur: Current) {
    if (this.current !== cur || cur.mission.status === 'working') return;
    const r = this.state.replies?.shift();
    if (r) {
      this.save();
      try {
        const target = this.mission(r.missionId);
        const tokens = target ? await this.resumeCost(target) : 0;
        if (target && tokens && this.sessionResumable(target.sessionId)) { this.notify('question', this.warnResume(target, tokens, r.text, 'telegram')); return; }
        if (await this.resume(r.missionId)) { if (this.current) this.current.resumeOk = true; this.say(r.text); return; }
      } catch (e) { console.error('  ⚠  Réponse gardée :', e instanceof Error ? e.message : e); }
    }
    await this.chainNext(cur).catch((e) => console.error('  ⚠  Enchaînement :', e instanceof Error ? e.message : e));
  }

  /**
   * « Enchaîner les demandes » : la demande s'est bien terminée, sans question ni validation en attente, et le garde-fou
   * le permet → Max lance la suivante du carnet qui est prête (« À faire »).
   */
  private async chainNext(cur: Current) {
    const m = cur.mission;
    const proj = m.projectId ? this.project(m.projectId) : null;
    if (!proj || proj.chain === false || m.status !== 'done' || cur.budgetAsked) return;
    if (waitsForAnswer(m.final ?? '')) return;
    if (this.limitReason() || this.state.pause) return;
    if (guardDecision({ now: Date.now(), quota: this.quota, guard: this.settings.guard, base: cur.quotaBase, bypass: m.bypass }).kind !== 'ok') return;
    const own = this.carnetFile({ ...proj, backlogFile: '' });
    const rows = parseBacklog(await readFile(own.abs, 'utf8').catch(() => '')) ?? [];
    if (rows.some((r) => /attend ta r[ée]ponse/i.test(r.state))) return;
    const next = rows.find((r) => r.state === 'À faire' && !/bloqu/i.test(r.wait));
    if (!next) return;
    this.notify('done', `Je passe à ${next.id} : ${next.title.split(' :: ')[0]}`);
    await this.carnetLaunch(proj.id, next.id);
  }

  /** Au démarrage : on remet sur le bureau la mission en pause, ou la dernière, pour reprendre où on en était. */
  private async restore() {
    const p = this.state.pause;
    const last = [...this.state.missions].sort((a, b) => b.createdAt - a.createdAt)[0];
    const id = p?.missionId ?? last?.id;
    if (id) await this.reopen(id).catch(() => {});
    this.armPause();
  }

  private mission(id: string) { return this.state.missions.find((m) => m.id === id) ?? null; }

  // ── Une nouvelle mission ──
  async start(prompt: string, opts: { bypass?: boolean; projectId?: string; contextFrom?: string; requestId?: string; digest?: string; title?: string; images?: ImageIn[]; via?: 'bureau' | 'telegram' } = {}) {
    const text = prompt.trim();
    const bypass = opts.bypass === true && this.settings.guard.allowBypass;
    if (!text) throw new Error('Dis à Max ce que tu veux.');
    // les images jointes : vérifiées avant de créer la demande
    const att = this.settings.attachments ?? { perMessage: 5, perRequest: 30 };
    const imgs = opts.images?.length ? checkImages(opts.images, att.perMessage, att.perRequest, 0) : [];
    if (!this.claude) throw new Error('Claude Code n’est pas installé sur cet ordinateur.');
    // « Nouvelle demande avec le contexte » : même projet que la demande d'origine
    const from = opts.contextFrom ? this.mission(opts.contextFrom) : null;
    if (from?.projectId && !opts.projectId) opts = { ...opts, projectId: from.projectId };
    const proj = opts.projectId ? this.project(opts.projectId) : null;
    if (opts.projectId && !proj) throw new Error('Ce projet n’existe plus.');
    // le verrou : une demande est déjà en cours sur ce projet → la nouvelle attend dans le carnet
    if (proj && this.locks.holder(proj.id) && this.current?.mission.status === 'working') {
      const row = await this.carnetAdd(proj, text, `${this.current.mission.title}`);
      this.broadcast({ t: 'toast', kind: 'info', text: `Une demande est déjà en cours sur ${proj.name} : « ${row.title} » attend dans le carnet (${row.id}).` });
      return;
    }
    if (this.current?.mission.status === 'working') throw new Error('L’équipe est déjà sur une mission. Attends qu’elle la rende, ou arrête-la.');
    const blocked = bypass ? null : this.limitReason();
    if (blocked) throw new Error(blocked.message);
    // les services du projet (base, cache) : s'ils ne répondent pas, ni agent ni test
    if (proj?.services?.length) {
      const down = await this.checkServices(proj);
      if (down.length) {
        this.afterServices = { projectId: proj.id, run: () => this.start(prompt, opts) };
        throw new Error(`${down.join(', ')} : la demande attend. ${proj.restartCmd ? 'Clique « Relancer les services » dans le bandeau rouge.' : 'Relance-les, puis réessaie.'}`);
      }
    }
    if (this.current) this.close();

    const now = new Date();
    const title = opts.title ? titleOf(opts.title) : titleOf(text);
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}h${pad(now.getMinutes())}`;
    // dans un projet : le dossier de la demande est rangé avec la mémoire du projet (Projets/<projet>/demandes/<n°-titre>/)
    if (proj && !existsSync(proj.path)) throw new Error(`Le dossier du projet ${proj.name} est introuvable.`);
    const requestId = proj ? (opts.requestId && /^D-\d+$/.test(opts.requestId) ? opts.requestId : await this.nextRequestId(proj)) : '';
    const parent = proj ? path.join(projectHome(this.dir, proj), 'demandes') : this.missionsDir;
    const base = proj ? `${requestId} · ${title.replace(/…$/, '')}` : `${stamp} · ${title.replace(/…$/, '')}`;
    let folder = path.join(parent, cleanName(base).slice(0, 90));
    for (let n = 2; existsSync(folder); n++) folder = path.join(parent, cleanName(`${base} ${n}`).slice(0, 90));
    await mkdir(folder, { recursive: true });
    // « Nouvelle demande avec un résumé » : ce que le bureau a gardé de l'ancienne séance, pour écrire le résumé
    if (opts.digest) {
      await mkdir(path.join(folder, 'interne'), { recursive: true });
      await writeFile(path.join(folder, 'interne', 'ancienne-seance.md'), opts.digest);
    }

    const mission: MissionInfo = {
      id: 'm' + Date.now().toString(36), title, prompt: text, folder, createdAt: Date.now(), workMs: 0,
      status: 'working', stats: emptyStats(), files: [], ...(bypass ? { bypass: true } : {}),
      ...(proj ? { projectId: proj.id, requestId } : {}), ...(from ? { contextFrom: from.id } : {}),
    };
    const brief = proj ? await this.prepareProject(proj, mission, requestId) : undefined;
    this.state.missions.push(mission);
    if (this.state.missions.length > MAX_MISSIONS) this.state.missions.splice(0, this.state.missions.length - MAX_MISSIONS);
    this.save();
    const cur = newCurrent(mission, { busySince: Date.now(), quotaBase: this.weekUsed(), brief, ...(brief ? { step: 'Questions' } : {}) });
    this.current = cur;
    if (proj) this.locks.acquire(proj.id, mission.id);
    this.watch(cur);
    this.broadcast({ t: 'mission', mission });
    if (brief) {
      for (const n of brief.notes) this.record(cur, { k: 'note', who: 'chef', text: n, level: 'info' });
      void this.sendProjects();
    }
    const mapHint = brief?.diffSince ? ' (Étape 0 : la carte du projet date d’un ancien commit, mets-la à jour à partir du diff de tes consignes.)' : brief && !brief.map ? ' (Étape 0 : il n’y a pas encore de carte du projet.)' : '';
    const context = from ? `${contextOf(from, folder)}\n\n` : '';
    const saved = await saveImages(folder, imgs, opts.via ?? 'bureau');
    const note = imagesNote(saved);
    this.say(brief ? `[Demande ${brief.requestId}]${mapHint} ${context}${text}${note}` : `${context}${text}${note}`, { convText: text, images: saved.map((x) => x.path), ...(opts.via === 'telegram' ? { via: 'telegram' as const } : {}) });
  }

  /** Des photos envoyées par Telegram : jointes à la demande en cours (ou à la dernière qui a posé une question). */
  async photosFromTelegram(caption: string, images: ImageIn[]): Promise<string> {
    if (!this.current) return 'Aucune demande en cours : écris d’abord /demande <projet> <texte>, puis renvoie la photo.';
    const n = images.length;
    const r = await this.sayWithImages(caption ? `${caption} (message envoyé par Telegram)` : '', images, 'telegram');
    return typeof r === 'string' ? r : `${n > 1 ? `${n} images reçues` : 'Image reçue'}, transmise${n > 1 ? 's' : ''} à Max ✅`;
  }

  /** Un message avec des images jointes : elles sont rangées dans la demande, et Max reçoit leur liste. */
  async sayWithImages(text: string, images: ImageIn[], via: 'ui' | 'telegram' = 'ui'): Promise<string | void> {
    const cur = this.current;
    if (!cur) throw new Error('Lance d’abord une mission.');
    const att = this.settings.attachments ?? { perMessage: 5, perRequest: 30 };
    const imgs = checkImages(images, att.perMessage, att.perRequest, countAttached(cur.mission.folder));
    const saved = await saveImages(cur.mission.folder, imgs, via === 'telegram' ? 'telegram' : 'bureau');
    const clean = text.trim() || (saved.length > 1 ? 'Voici des images.' : 'Voici une image.');
    return this.say(clean + imagesNote(saved), { via, convText: clean, images: saved.map((x) => x.path) });
  }

  /**
   * Parler à Max : la mission, puis les retouches. S'il s'était endormi, il reprend sa séance.
   * Une longue séance à reprendre (mission finie) : le message est gardé et le bureau demande d'abord ; on renvoie alors
   * la phrase de l'avertissement (pour Telegram).
   */
  say(text: string, opts: { auto?: boolean; force?: boolean; via?: 'ui' | 'telegram'; convText?: string; from?: 'bureau'; images?: string[] } = {}): string | void {
    const cur = this.current;
    if (!cur) throw new Error('Lance d’abord une mission.');
    const clean = text.trim();
    if (!clean) return;
    if (!this.claude) throw new Error('Claude Code n’est pas installé sur cet ordinateur.');
    const blocked = this.limitReason(cur);
    if (blocked) {
      // pendant la pause café, le message du patron est gardé et envoyé à la reprise
      const prev = this.state.pause?.missionId === cur.mission.id ? this.state.pause.text : PAUSE_RESUME_TEXT;
      this.state.pause = { missionId: cur.mission.id, resumeAt: blocked.resumeAt, text: `${prev}\n\nMessage de ton patron reçu pendant la pause : ${clean}` };
      this.save();
      this.armPause();
      this.record(cur, { k: 'error', message: `${blocked.message} Je garde ton message et je le lui transmettrai à la reprise.` });
      return;
    }
    // Max repart de etat.md (une séance neuve, toujours petite) : rien à demander. Sinon, reprendre une longue séance
    // (ou une séance dont le cache a expiré) : on demande d'abord
    // une séance neuve seulement si le contexte de Max dépasse le seuil réglé (ou si l'ancienne séance n'existe plus)
    const renewing = cur.mission.status !== 'working' && hasEtat(cur.mission) && (this.freshNeeded(cur) || !this.sessionResumable(cur.mission.sessionId));
    if (!renewing && !opts.auto && !opts.force && !cur.resumeOk && cur.mission.status !== 'working' && cur.mission.sessionId) {
      const m = cur.mission;
      // la taille vient du dernier échange (notée à chaque tour, et relue dans la séance à la réouverture)
      const f = this.sessionFile(m.sessionId);
      let fileAt = 0;
      try { if (f) fileAt = statSync(f).mtimeMs; } catch { /* séance introuvable : la reprise le dira */ }
      const tokens = m.contextTokens ?? 0;
      if (resumeRisky(tokens, Math.max(fileAt, m.lastActiveAt ?? 0, m.endedAt ?? 0), Date.now())) return this.warnResume(m, tokens, clean, opts.via ?? 'ui');
    }
    cur.resumeOk = false;
    if (cur.mission.projectId && !this.locks.acquire(cur.mission.projectId, cur.mission.id)) throw new Error('Une autre demande travaille déjà sur ce projet.');
    // la branche automatique avait été supprimée (aucun commit) : la demande reprend, on la recrée depuis la base
    if (cur.mission.branchGone && cur.brief && cur.mission.branch) {
      const proj = this.project(cur.mission.projectId ?? '');
      try {
        if (proj) execFileSync('git', ['switch', '--no-track', '-c', cur.mission.branch, proj.base], { cwd: proj.path, stdio: 'pipe', timeout: 20000 });
        cur.mission.branchGone = false;
        this.record(cur, { k: 'note', who: 'chef', text: `Branche ${cur.mission.branch} recréée depuis ${proj?.base ?? 'la base'}.`, level: 'info' });
      } catch { this.record(cur, { k: 'note', who: 'chef', text: `Je n’ai pas pu recréer la branche ${cur.mission.branch} : Max la recréera.`, level: 'warn' }); }
    }
    if (cur.idleTimer) { clearTimeout(cur.idleTimer); cur.idleTimer = null; }
    cur.stopAsked = false;
    // le budget de la demande était atteint et Max a demandé : ta réponse lui rouvre un budget
    if (cur.budgetAsked) { cur.budgetAsked = false; cur.quotaBase = this.weekUsed(); }
    if (cur.mission.status !== 'working') {
      cur.mission.status = 'working';
      cur.mission.endedAt = undefined;
      cur.busySince = Date.now();
      this.broadcast({ t: 'mission', mission: cur.mission });
    }
    this.record(cur, { k: 'start', text: clean });
    this.conv(cur, { at: Date.now(), who: opts.auto || opts.from === 'bureau' ? 'bureau' : 'toi', via: opts.via === 'telegram' ? 'telegram' : 'bureau', text: opts.convText ?? clean, ...(opts.images?.length ? { images: opts.images } : {}) });
    // les messages du bureau gardés pour Max (l'accès du projet a changé…)
    const notes = cur.notices.splice(0);
    const body = notes.length ? `${notes.map((n) => `[Message du bureau] ${n}`).join('\n')}\n\n${clean}` : clean;
    // la réponse de ton patron, une validation, une reprise (bouton, Telegram, pause café) : Max repart de etat.md
    if (renewing) { this.renew(cur, opts.auto ? 'reprise' : 'nouveau message de ton patron', body, !opts.auto); return; }
    let l = cur.live;
    if (!l || !l.proc.alive) l = this.spawn(cur);
    l.lastText = clean;
    l.byUser = !opts.auto;
    l.proc.send(body);
  }

  /**
   * Max repart à neuf : sa séance est fermée, une séance neuve s'ouvre, qui ne reçoit que ses consignes (le règlement,
   * la carte), etat.md et ce qui suit. Pour ton patron, rien ne change : même demande, même fil, même robot.
   */
  private renew(cur: Current, why: string, text?: string, byUser = false) {
    const old = cur.live;
    if (old) { old.stopping = true; cur.live = null; old.proc.stop(); }
    cur.renewAsked = false;
    cur.renewals = (cur.renewals ?? 0) + 1;
    const l = this.spawn(cur, { fresh: true });
    l.fresh = true;
    const msg = this.freshMessage(cur, why, text);
    l.lastText = msg;
    l.byUser = byUser;
    this.record(cur, { k: 'note', who: 'chef', text: `Max repart à neuf (${why}) : nouvelle séance, à partir de etat.md.`, level: 'info' });
    this.conv(cur, { at: Date.now(), who: 'bureau', via: 'bureau', text: `Nouvelle séance (${why})`, kind: 'session' });
    l.proc.send(msg);
  }

  /**
   * Max a changé l'étape de la demande dans le carnet : fin d'étape. Le bureau lui demande etat.md et un tour fini,
   * puis le relance dans une séance neuve (même règle que le seuil des 80 000 jetons, une fois par séance).
   */
  /** La taille du contexte de Max au dernier échange (séance en cours, sinon celle notée sur la demande). */
  private chefContext(cur: Current): number {
    return (cur.live?.proc.alive ? cur.live.norm.contextTokens : 0) || cur.mission.contextTokens || 0;
  }

  /** En fin d'étape ou après une validation : une séance neuve seulement si le contexte de Max dépasse le seuil réglé. */
  private freshNeeded(cur: Current): boolean {
    return this.chefContext(cur) > (this.settings.freshAt ?? DEFAULT_FRESH);
  }

  private async stepCheck(cur: Current) {
    const proj = cur.mission.projectId ? this.project(cur.mission.projectId) : null;
    if (!proj || !cur.brief) return;
    const raw = await readFile(this.carnetFile(proj).abs, 'utf8').catch(() => '');
    const step = parseBacklog(raw)?.find((r) => r.id === cur.brief!.requestId)?.step ?? '';
    const before = cur.step;
    cur.step = step;
    const l = cur.live;
    if (!FRESH || !before || !step || step === before || cur.renewAsked || !l?.proc.alive || cur.mission.status !== 'working') return;
    // contexte encore petit : Max écrit etat.md et garde sa séance (moins cher que de tout réécrire dans le cache)
    if (!this.freshNeeded(cur)) {
      this.record(cur, { k: 'note', who: 'chef', text: `Étape suivante (${before} → ${step}) : Max met etat.md à jour et garde sa séance (contexte de ${kTokens(this.chefContext(cur))} jetons).`, level: 'info' });
      l.proc.send(`[Message du bureau] Tu passes de l’étape « ${before} » à « ${step} ». Mets etat.md à jour, puis continue dans cette séance.`);
      return;
    }
    cur.renewAsked = true;
    this.record(cur, { k: 'note', who: 'chef', text: `Étape suivante (${before} → ${step}) : Max écrit etat.md, puis repart dans une séance neuve.`, level: 'info' });
    l.proc.send(`[Message du bureau] Tu passes de l’étape « ${before} » à « ${step} ». Finis l’action en cours (attends les rapports des agents déjà lancés), écris etat.md, puis termine ton tour par la ligne seule [Étape terminée] : tu repartiras dans une séance neuve.`);
  }

  /** Une ligne de conversation.jsonl (dans l'ordre : une file d'écriture). */
  private convChain: Promise<void> = Promise.resolve();
  private conv(cur: Current, line: ConvLine) {
    const file = path.join(cur.mission.folder, 'conversation.jsonl');
    this.convChain = this.convChain.then(() => appendFile(file, JSON.stringify(line) + '\n')).catch(() => {});
  }

  /**
   * La conversation d'une demande : conversation.jsonl ; pour une demande plus ancienne, reconstruite à partir de son
   * enregistrement (tes messages et ceux de Max) ; sinon, « Historique disponible à partir du … ».
   */
  async conversation(missionId: string): Promise<{ lines: ConvLine[]; since?: number; rebuilt?: boolean }> {
    const m = this.mission(missionId);
    if (!m) throw new Error('Mission introuvable.');
    await this.convChain;
    const parse = (raw: string) => raw.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as ConvLine]; } catch { return []; } });
    const own = parse(await readFile(path.join(m.folder, 'conversation.jsonl'), 'utf8').catch(() => ''));
    const first = own[0]?.at;
    // conversation.jsonl couvre la demande depuis son début : inutile de relire l'enregistrement (gros fichier)
    const covered = first !== undefined && m.createdAt !== undefined && first - m.createdAt < 60_000;
    const rec = covered ? '' : await readFile(path.join(this.recDir, `${m.id}.jsonl`), 'utf8').catch(() => '');
    // ce qui précède conversation.jsonl, retrouvé dans l'enregistrement de la demande (les textes de Max y sont entiers)
    const before: ConvLine[] = [];
    for (const line of rec.split('\n')) {
      if (!line.includes('"start"') && !line.includes('"say"')) continue;
      try {
        const { at, ev } = JSON.parse(line) as Logged;
        if (first && at >= first - 500) break;
        if (ev.k === 'start') {
          const auto = /^(La pause café est finie|\[Message du bureau\]|.+ a planté sur « )/.test(ev.text);
          before.push({ at, who: auto ? 'bureau' : 'toi', via: /\(réponse envoyée par Telegram\)/.test(ev.text) ? 'telegram' : 'bureau', text: ev.text.replace(/^\[Demande D-\d+\][^\n]*?\s(?=\S)/, '') });
        } else if (ev.k === 'say' && ev.who === 'chef' && ev.text.trim()) before.push({ at, who: 'max', via: 'bureau', text: ev.text });
      } catch { /* ligne abîmée */ }
    }
    const lines = [...before, ...own];
    if (!lines.length) return { lines, since: m.createdAt ?? Date.now() };
    const since = !before.length && first && m.createdAt && first - m.createdAt > 60_000 ? first : undefined;
    return { lines, ...(since ? { since } : {}), ...(before.length ? { rebuilt: true } : {}) };
  }

  /** Le premier message d'une séance neuve : la demande, etat.md, le dernier message de Max, puis la suite. */
  private freshMessage(cur: Current, why: string, text?: string): string {
    const m = cur.mission;
    const etat = (() => { try { return readFileSync(etatFile(m), 'utf8').trim().slice(0, 6000); } catch { return ''; } })();
    const last = cur.lastChefText.replace(STEP_MARK, '').trim();
    const head = cur.brief ? `[Demande ${cur.brief.requestId}] ` : '';
    return [
      `${head}[Nouvelle séance] Le bureau t’a fait repartir à neuf (${why}) : tu ne te souviens que de ce qui suit.`,
      `- La demande d’origine : « ${m.prompt.slice(0, 4000)} »`,
      `- Ta mémoire, etat.md (dans le dossier de la demande) :\n<<<\n${etat || '(vide)'}\n>>>`,
      ...(text && last ? [`- Ton dernier message à ton patron (texte complet) :\n<<<\n${last.slice(0, 8000)}\n>>>`] : []),
      '- L’historique complet de tes échanges avec ton patron est dans conversation.jsonl (dossier de la demande) : cherches-y avec grep, ou lis-le avec offset et limit, seulement pour retrouver une question ou une réponse passée.',
      '',
      text ? `Message de ton patron : ${text}` : 'Passe à l’étape suivante du déroulé.',
    ].join('\n');
  }

  private spawn(cur: Current, opts: { fresh?: boolean } = {}): Live {
    if (!this.claude) throw new Error('Claude Code n’est pas installé sur cet ordinateur.');
    const s = this.settings;
    const resume = opts.fresh ? undefined : cur.mission.sessionId;
    const limited = this.limited();
    let chefModel = poleModel(s, 'chef', limited) ?? s.team.chef.model;
    // une demande de rangement, de docs ou de git : Max passe sur Sonnet (sauf réglage contraire)
    const light = s.lightSonnet && lightRequest(cur.mission.prompt) && modelRank(chefModel) > modelRank('sonnet');
    if (light) chefModel = 'sonnet';
    const from = cur.mission.contextFrom ? this.mission(cur.mission.contextFrom) : null;
    // Serena (expérimental) : lancé sur le dossier du projet, seulement si la fiche du projet l'active
    const serenaDir = cur.brief?.serena ? this.project(cur.mission.projectId ?? '')?.path ?? null : null;
    // les fiches de compétences du pôle Communication : lisibles par l'équipe (le hook refuse toute écriture dedans)
    const addDirs = [...(cur.brief ? [cur.mission.folder, path.dirname(cur.brief.mapPath)] : []), ...(from && !cur.brief ? [from.folder] : []), ...(existsSync(COMM_SKILLS_DIR) ? [COMM_SKILLS_DIR] : [])];
    // le Normalizer renvoie vers la mission courante ; « proc » est connu dès que la ligne suivante a tourné
    const norm: Normalizer = new Normalizer({
      emit: (ev) => { if (cur.live?.proc === proc) this.onEvent(cur, ev); },
      onQuota: (q) => this.setQuota(q),
      onLimit: (info) => this.onLimit(info),
      onResult: (r) => { if (cur.live?.proc === proc) this.onResult(cur, r); },
      folder: cur.mission.folder,
      names: cur.names,
    });
    const proc: ClaudeProcess = new ClaudeProcess(
      {
        bin: this.claude.path, cwd: cur.brief ? this.project(cur.mission.projectId ?? '')?.path ?? cur.mission.folder : cur.mission.folder,
        addDirs: addDirs.length ? addDirs : undefined, permissionMode: s.permission === 'ask' ? 'acceptEdits' : 'auto',
        model: chefModel, effort: s.team.chef.effort, autocompact: s.compactAt, resume, tools: SESSION_TOOLS, allowedTools: serenaDir ? [...ALWAYS_ALLOWED, ...SERENA_ALLOWED] : ALWAYS_ALLOWED,
        ...(serenaDir ? { mcpConfig: serenaMcpConfig(serenaDir, uvxBin()), disallowed: SERENA_DENIED } : {}),
        agents: agentsJson(s, limited, !!serenaDir), appendSystemPrompt: chefPrompt(readRules(this.dir), s, limited, cur.brief), useApiKey: process.env.BUREAU_USE_API_KEY === '1',
        settings: this.hookSettings(), env: { BUREAU_HOOK_URL: this.hookUrl, BUREAU_HOOK_TOKEN: this.hookToken, BUREAU_SEANCE: cur.seance },
      },
      (m) => {
        if (cur.live?.proc !== proc) return; // un ancien processus qui parle encore
        const refuse = norm.handle(m);
        if (refuse) proc.refuseControl(refuse);
      },
      (code, signal, stderr) => this.onExit(cur, proc, code, signal, stderr),
    );
    const l: Live = { proc, norm, stopping: false, lastText: '', resumed: !!resume, byUser: false };
    cur.live = l;
    proc.start();
    const before = cur.models.get('chef');
    if (before !== chefModel) {
      cur.models.set('chef', chefModel);
      this.record(cur, { k: 'model', who: 'chef', model: chefModel, effort: s.team.chef.effort, ...(chefModel !== s.team.chef.model ? { from: s.team.chef.model, reason: light ? 'demande de rangement, docs ou git' : `quota de ${modelLabel(s.team.chef.model)} plein` } : {}) });
    }
    return l;
  }

  private onEvent(cur: Current, ev: OfficeEvent) {
    const m = cur.mission;
    if (ev.k === 'say' && ev.who === 'chef' && STEP_MARK.test(ev.text)) {
      const text = ev.text.replace(STEP_MARK, '').trimEnd();
      if (!text) return;
      ev = { ...ev, text };
    }
    if (ev.k === 'init') {
      const sid = cur.live?.norm.sessionId;
      if (sid) m.sessionId = sid;
      m.model = ev.model;
    }
    if (ev.k === 'say' && ev.who === 'chef') {
      cur.lastChefText = ev.text;
      // le message entier de Max, jamais tronqué (le résumé et etat.md en partent)
      if (ev.text.trim()) this.conv(cur, { at: Date.now(), who: 'max', via: 'bureau', text: ev.text });
    }
    // un agent qui s'arrête pendant une pause café (ou juste après) : mis en pause, pas planté
    if (ev.k === 'leave' && !ev.ok && !ev.end && this.pausing(cur)) ev = { ...ev, end: this.memPause ? 'memory' : 'paused' };
    countStats(m.stats, ev);
    if (ev.k === 'act') cur.openActs.set(ev.id, { who: ev.who, tool: ev.tool, detail: ev.detail, at: Date.now() });
    if (ev.k === 'act_done') {
      const a = cur.openActs.get(ev.id);
      cur.openActs.delete(ev.id);
      this.releaseRun((l) => l.id === ev.id);
      // Max vient d'écrire le carnet : a-t-il changé d'étape ?
      if (a && a.who === 'chef' && (a.tool === 'Write' || a.tool === 'Edit' || a.tool === 'MultiEdit') && cur.brief && path.basename(a.detail) === path.basename(cur.brief.backlog)) void this.stepCheck(cur);
    }
    this.record(cur, ev);
    // un agent rend son rapport ou s'en va : son verrou est libéré, et les processus orphelins de la séance sont arrêtés
    if (ev.k === 'leave' || ev.k === 'report') {
      this.releaseRun((l) => l.who === ev.who && l.mission === m.id);
      this.sweep(cur, true);
    }
    // Max confie à nouveau la tâche d'un agent arrêté : l'ancien est « repris par » le nouveau
    if (ev.k === 'hire') {
      const role = normRole(ev.role);
      const old = [...cur.unfinished.entries()].reverse().find(([, u]) => u.role === role && sameTask(u.task, ev.task));
      if (old) { cur.unfinished.delete(old[0]); this.record(cur, { k: 'replaced', who: old[0], by: ev.id, byName: ev.name }); }
    }
    if (ev.k === 'usage') this.onUsage(cur, ev);
    if (ev.k === 'leave') {
      this.releaseSlot(cur, ev.who);
      // pendant une pause café (ou juste après un refus pour plafond) : « Pause café », jamais « Planté »
      if (!ev.ok && (ev.end === 'paused' || ev.end === 'memory')) { cur.states.set(ev.who, 'pause'); return; }
      if (!ev.ok && ev.end === 'interrupted') { cur.states.set(ev.who, 'interrupted'); return; }
      cur.states.set(ev.who, ev.ok ? 'done' : 'crashed');
      if (!ev.ok) {
        // la raison : ce que l'agent (ou Claude Code) a rendu en dernier, s'il y a quelque chose
        const last = [...cur.log].reverse().find((l) => l.ev.k === 'report' && l.ev.who === ev.who)?.ev as { text?: string } | undefined;
        this.onAgentCrash(cur, ev.who, last?.text ? last.text.replace(/\s+/g, ' ').slice(0, 200) : 'L’agent s’est arrêté sur une erreur.');
      }
    }
    // la consommation est gardée au fil de l'eau : une demande arrêtée ou plantée la garde (sauvegarde groupée, 1 s)
    if (ev.k === 'hire' || ev.k === 'init' || ev.k === 'usage') this.save();
  }

  /** Additionne un échange à la consommation de la demande ; une séance trop grosse : Max passe la main. */
  private onUsage(cur: Current, ev: Extract<OfficeEvent, { k: 'usage' }>) {
    const name = ev.who === 'chef' ? 'Max' : (cur.log.find((x) => x.ev.k === 'hire' && x.ev.id === ev.who)?.ev as { name?: string } | undefined)?.name ?? 'Un agent';
    const crossed = addUsage((cur.mission.usage ??= emptyUsage()), ev, name);
    // Max au-delà de 80 000 jetons : il finit l'action en cours, écrit etat.md, et le bureau le relance dans une séance neuve
    const l = cur.live;
    if (ev.who === 'chef' && l && !l.fresh && !cur.renewAsked && ev.input + ev.cacheWrite + ev.cacheRead > CHEF_FRESH_TOKENS && cur.mission.status === 'working' && l.proc.alive) {
      cur.renewAsked = true;
      this.record(cur, { k: 'note', who: 'chef', text: `Contexte de Max au-delà de ${Math.round(CHEF_FRESH_TOKENS / 1000)} 000 jetons : il écrit etat.md, puis repart dans une séance neuve.`, level: 'info' });
      l.proc.send(`[Message du bureau] Ton contexte dépasse ${Math.round(CHEF_FRESH_TOKENS / 1000)} 000 jetons. Finis l’action en cours (attends les rapports des agents déjà lancés), écris etat.md, puis termine ton tour par la ligne seule [Étape terminée] : tu repartiras dans une séance neuve.`);
    }
    if (!crossed) return;
    const k = Math.round(CONTEXT_ALERT / 1000);
    this.record(cur, { k: 'note', who: ev.who, text: `Contexte au-delà de ${k} 000 jetons : chaque action relit tout. Max va passer la suite à un agent neuf.`, level: 'warn' });
    const text = ev.who === 'chef'
      ? `Ton contexte dépasse ${k} 000 jetons. Termine l’étape en cours, puis confie la suite à un nouvel agent avec un résumé de 10 lignes ; ne relis plus rien toi-même.`
      : `L’agent ${name} a dépassé ${k} 000 jetons de contexte. Quand il a rendu son travail, ne le relance pas : confie la suite à un nouvel agent, avec un résumé de 10 lignes de ce qui est fait et de ce qui reste.`;
    if (cur.mission.status === 'working' && cur.live?.proc.alive) cur.live.proc.send(`[Message du bureau] ${text}`);
    else cur.notices.push(text);
  }

  private onResult(cur: Current, r: TurnResult) {
    const l = cur.live;
    // la taille de la séance et sa dernière activité : pour prévenir avant une reprise coûteuse
    if (l?.norm.contextTokens) cur.mission.contextTokens = l.norm.contextTokens;
    cur.mission.lastActiveAt = Date.now();
    // des membres de l'équipe travaillent encore : Max reprendra la main quand ils auront rendu leur travail
    if (l && l.norm.present.size > 0 && r.ok && !cur.stopAsked) return;
    if (l) l.fresh = false;
    // une étape est finie (« [Étape terminée] ») : le bureau relance Max dans une séance neuve, qui part de etat.md
    if (r.ok && !cur.stopAsked && cur.mission.status === 'working' && STEP_DONE.test((r.text.trim() || cur.lastChefText).trim())) {
      // etat.md est écrit ; la séance neuve seulement si le contexte de Max dépasse le seuil réglé
      if (FRESH && (this.freshNeeded(cur) || cur.renewAsked || !l?.proc.alive)) this.renew(cur, 'étape terminée');
      else if (l) {
        this.record(cur, { k: 'note', who: 'chef', text: `Étape terminée : Max garde sa séance (contexte de ${kTokens(this.chefContext(cur))} jetons, etat.md à jour).`, level: 'info' });
        l.proc.send('[Message du bureau] etat.md est à jour. Passe à l’étape suivante du déroulé, dans cette séance.');
      }
      return;
    }
    if (!r.ok && !cur.stopAsked && cur.mission.status === 'working') {
      const e = resultError(r.subtype, r.text);
      if (e.limit ? this.chefLimited(cur, r.text) : this.chefCrashed(cur, e.reason)) return;
    }
    this.finish(cur, r.ok, r.text.trim() || cur.lastChefText, r.ms, cur.stopAsked);
  }

  /**
   * Le modèle de Max n'a plus de quota : on note la limite, puis on relance sa séance avec son repli
   * (ou c'est la pause café s'il n'en a pas). Renvoie vrai si c'est pris en charge.
   */
  private chefLimited(cur: Current, text: string): boolean {
    const fam = modelFamily(cur.models.get('chef') ?? '') ?? this.settings.team.chef.model;
    const q = this.quota;
    const until = Math.max(q?.resetsAt ? q.resetsAt * 1000 : 0, Date.now() + 15 * 60 * 1000);
    this.setLimited(fam, until, text.slice(0, 120) || 'limite atteinte');
    if (poleModel(this.settings, 'chef', this.limited())) { this.restartChef(cur, `Le quota de ${modelLabel(fam)} est plein : tu continues avec ton modèle de repli.`); return true; }
    this.startPause(cur, until, `☕ Pause café : le quota de ${modelLabel(fam)} est plein et Max n’a pas de repli. L’équipe reprend toute seule ${whenFr(until)}.`);
    return true;
  }

  /** Une pause café est en cours pour cette demande, ou vient de commencer : un arrêt n'est pas un plantage. */
  private pausing(cur: Current): boolean {
    return !!this.memPause || this.state.pause?.missionId === cur.mission.id || (!!cur.pausedAt && Date.now() - cur.pausedAt < PAUSE_GRACE_MS);
  }

  private hireOf(cur: Current, id: string) {
    const ev = cur.log.find((l) => l.ev.k === 'hire' && l.ev.id === id)?.ev;
    return ev && ev.k === 'hire' ? ev : null;
  }

  /** Max a planté : selon le réglage, on relance sa séance une fois (elle reprend où elle en était). */
  private chefCrashed(cur: Current, reason: string): boolean {
    if (this.pausing(cur)) return false;
    this.record(cur, { k: 'state', who: 'chef', state: 'crashed', reason });
    this.notify('crash', `Max a planté : ${reason}`);
    const policy = this.settings.follow.onCrash;
    if (policy === 'retry' && !cur.relaunched.has('chef')) {
      cur.relaunched.add('chef');
      this.record(cur, { k: 'note', who: 'chef', text: 'Relance automatique (une fois).', level: 'info' });
      this.restartChef(cur, `Ta séance s’est arrêtée sur une erreur (${reason}).`);
      return true;
    }
    return false;
  }

  /** Relance la séance de Max (même conversation) et lui dit de reprendre là où il en était. */
  private restartChef(cur: Current, why: string) {
    const old = cur.live;
    if (old) {
      old.stopping = true;
      for (const id of old.norm.present) { this.record(cur, { k: 'leave', who: id, ok: false, tokens: 0, tools: 0, ms: 0, end: this.pausing(cur) ? (this.memPause ? 'memory' : 'paused') : 'interrupted' }); this.releaseSlot(cur, id); }
      old.norm.present.clear();
      cur.live = null;
      old.proc.kill();
    }
    const l = this.spawn(cur);
    const text = `${why} Reprends exactement là où l’équipe s’était arrêtée, sans refaire ce qui est déjà fait, et mène la demande à son terme.`;
    l.lastText = text;
    this.record(cur, { k: 'state', who: 'chef', state: 'working', reason: 'Séance relancée' });
    l.proc.send(text);
  }

  private finish(cur: Current, ok: boolean, text: string, ms: number, stopped: boolean) {
    const m = cur.mission;
    if (m.status !== 'working') return;
    // fin ou arrêt de la demande : plus de verrou, et tous les serveurs, navigateurs et tests de la séance sont arrêtés
    this.releaseRun((l) => l.mission === m.id);
    this.sweep(cur, false);
    // ceux qui travaillaient encore (mission arrêtée, erreur) quittent leur poste
    const present = cur.live?.norm.present;
    if (present?.size) {
      for (const id of present) this.record(cur, { k: 'leave', who: id, ok: false, tokens: 0, tools: 0, ms: 0, ...(this.pausing(cur) ? { end: this.memPause ? 'memory' as const : 'paused' as const } : stopped ? { end: 'interrupted' as const } : {}) });
      present.clear();
    }
    for (const id of [...cur.slots.values()].flatMap((x) => [...x])) this.releaseSlot(cur, id);
    if (m.projectId) { this.locks.release(m.projectId, m.id); setTimeout(() => void this.sendProjects(), 50); }
    for (const w of cur.waiters.splice(0)) { clearTimeout(w.timer); w.resolve(false); }
    const now = Date.now();
    m.status = ok ? 'done' : stopped ? 'stopped' : 'error';
    m.endedAt = now;
    if (cur.busySince) m.workMs += now - cur.busySince;
    cur.busySince = null;
    if (text) m.final = text.replace(STEP_MARK, '').trimEnd().slice(0, 20000);
    // la consommation de la demande, en dernière ligne du rapport
    const conso = usageLine(m.usage);
    if (conso && m.final !== undefined && !m.final.includes('\nConsommation : ')) m.final = `${m.final.trimEnd()}\n\n${conso}`;
    // les demandes encore ouvertes n'ont plus d'objet
    const l = cur.live;
    if (l) for (const id of l.norm.pendingRequests()) { l.norm.forgetRequest(id); this.record(cur, { k: 'ask_done', requestId: id, allow: false, cancelled: true }); }
    for (const [id, h] of this.hookAsks) if (h.cur === cur) this.settleAsk(id, 'no', true);
    this.record(cur, { k: 'end', ok, text: m.final ?? '', ms, stopped });
    if (cur.budgetAsked) {
      const q = `J’ai consommé ${Math.round((cur.budgetUsed ?? 0) * 100)} % de la semaine sur cette demande (budget : ${this.settings.guard.budget} %). Je continue ?`;
      this.record(cur, { k: 'say', who: 'chef', text: q });
      this.conv(cur, { at: Date.now(), who: 'max', via: 'bureau', text: q });
      cur.lastChefText = q;
      this.state.askedBy = m.id;
      this.notify('question', `Max : ${q}`);
    } else if (!stopped && ok && waitsForAnswer(m.final ?? '')) {
      this.state.askedBy = m.id;
      this.notify('question', `Max (${m.title}) :\n${(m.final ?? '').slice(0, 3000)}`);
    } else if (!stopped) this.notify(ok ? 'done' : 'crash', ok ? `Demande terminée : ${m.title}` : `La demande « ${m.title} » s’est mal terminée.`);
    // la branche créée par le bureau et restée sans commit : supprimée en local (sauf si Max attend une réponse, ou en pause café)
    const waiting = cur.budgetAsked || (ok && waitsForAnswer(m.final ?? ''));
    if (m.branchAuto && m.branch && !m.branchGone && !waiting && this.state.pause?.missionId !== m.id) void this.dropBranch(cur);
    this.broadcast({ t: 'mission', mission: m });
    this.save();
    // l'équipe est libre : une réponse gardée, ou la demande suivante du carnet
    setTimeout(() => void this.afterFinish(cur), 1500).unref();
    // Max reste disponible un moment pour les retouches, puis s'endort (il reprendra sa séance si on lui reparle)
    if (cur.idleTimer) clearTimeout(cur.idleTimer);
    cur.idleTimer = setTimeout(() => {
      if (this.current === cur && cur.mission.status !== 'working' && cur.live) { cur.live.stopping = true; cur.live.proc.stop(); }
    }, IDLE_STOP_MS);
    cur.idleTimer.unref();
  }

  /** Supprime la branche automatique de la demande si elle n'a aucun commit (elle sera recréée si la demande reprend). */
  private async dropBranch(cur: Current) {
    const m = cur.mission;
    const proj = m.projectId ? this.project(m.projectId) : null;
    if (!proj || !m.branch || proj.access === 'read') return;
    const r = await dropEmptyBranch(proj.path, proj.base, m.branch).catch(() => 'error' as const);
    if (r !== 'deleted') return;
    m.branchGone = true;
    this.record(cur, { k: 'note', who: 'chef', text: `Branche ${m.branch} supprimée en local : elle n’avait aucun commit.`, level: 'info' });
    this.save();
  }

  private onExit(cur: Current, proc: ClaudeProcess, code: number | null, signal: string | null, stderr: string) {
    const l = cur.live;
    if (!l || l.proc !== proc) return;
    cur.live = null;
    // une mission rangée (puis peut-être reprise : c'est le même objet) : son ancien processus ne la touche plus
    if (this.current !== cur) return;
    const failed = !l.stopping && (code !== 0 || signal !== null);
    // La séance à reprendre n'existe plus (Claude Code efface les vieilles séances). Ton message : le bureau le dit
    // et propose une nouvelle demande avec le contexte. Une reprise automatique (pause café, relance) : on repart de zéro.
    if (failed && l.resumed && !l.norm.started && l.lastText && this.current === cur && l.byUser) {
      cur.mission.sessionId = undefined;
      this.record(cur, { k: 'error', message: 'Je ne retrouve plus notre ancienne conversation : elle n’est plus reprenable.' });
      this.finish(cur, false, cur.lastChefText, 0, true);
      this.broadcast({ t: 'resume_failed', missionId: cur.mission.id, title: cur.mission.title, reason: 'Claude Code ne retrouve plus cette séance.' });
      return;
    }
    if (failed && l.resumed && !l.norm.started && l.lastText && this.current === cur) {
      this.record(cur, { k: 'error', message: 'Je ne retrouve plus notre ancienne conversation : je reprends de zéro, avec ton dernier message.' });
      cur.mission.sessionId = undefined;
      const fresh = this.spawn(cur, { fresh: true });
      fresh.lastText = l.lastText;
      fresh.proc.send(l.lastText);
      return;
    }
    if (cur.mission.status === 'working') {
      const reason = crashReason({ code, signal, stderr, stopping: l.stopping });
      if (reason && !cur.stopAsked && this.current === cur) {
        cur.live = l;
        const handled = /^Limite atteinte/.test(reason) ? this.chefLimited(cur, reason) : this.chefCrashed(cur, reason);
        if (handled) return;
        cur.live = null;
      }
      const message = reason ?? 'Claude Code s’est arrêté.';
      if (!cur.stopAsked) this.record(cur, { k: 'error', message });
      // les membres de l'équipe encore présents s'en vont
      for (const id of l.norm.present) this.record(cur, { k: 'leave', who: id, ok: false, tokens: 0, tools: 0, ms: 0, ...(this.pausing(cur) ? { end: this.memPause ? 'memory' as const : 'paused' as const } : cur.stopAsked ? { end: 'interrupted' as const } : {}) });
      l.norm.present.clear();
      cur.live = l; // le temps de ranger les demandes ouvertes
      this.finish(cur, false, cur.lastChefText, 0, cur.stopAsked);
      cur.live = null;
    }
  }

  private record(cur: Current, ev: OfficeEvent) {
    const at = Date.now();
    this.broadcast({ t: 'ev', missionId: cur.mission.id, at, ev });
    if (ev.k === 'typing') return; // trop bavard pour l'enregistrement
    // un agent parti sans finir (planté, pause café, interruption) : un nouvel agent sur la même tâche le « reprend »
    if (ev.k === 'leave' && !ev.ok) { const h = this.hireOf(cur, ev.who); if (h) cur.unfinished.set(ev.who, { role: normRole(h.role), task: h.task, name: h.name }); }
    cur.log.push({ at, ev });
    if (cur.log.length > MAX_LOG) cur.log.splice(0, cur.log.length - MAX_LOG);
    void appendFile(path.join(this.recDir, `${cur.mission.id}.jsonl`), JSON.stringify({ at, ev }) + '\n').catch(() => {});
    // l'historique des agents (dans l'ordre : une file d'écriture)
    const m = cur.mission;
    this.histChain = this.histChain.then(() => this.history.add(m, ev, at, (w) => cur.models.get(w))).catch(() => {});
    // un agent noté « bloqué » qui se remet à bouger
    const who = 'who' in ev && typeof ev.who === 'string' ? ev.who : ev.k === 'hire' ? ev.id : '';
    if (who && ev.k !== 'state' && ev.k !== 'note' && ev.k !== 'model' && ev.k !== 'usage' && cur.states.get(who) === 'blocked') {
      cur.blocks.delete(who);
      cur.states.set(who, 'working');
      this.record(cur, { k: 'state', who, state: 'working', reason: 'Reprend le travail' });
    }
  }

  // ── Les fichiers produits par l'équipe ──
  private watch(cur: Current) {
    const folder = cur.mission.folder;
    try {
      cur.watcher = watch(folder, { recursive: true }, (_type, name) => {
        if (!name) return;
        const rel = String(name);
        // les notes internes des pôles (interne/) restent dans le dossier, sans être montrées comme des rendus
        if (rel.split(path.sep).some((p) => p.startsWith('.') || p === 'node_modules') || rel.split(path.sep)[0] === 'interne') return;
        // la conversation et la mémoire de Max ne sont pas des rendus
        if (rel === 'conversation.jsonl' || rel === 'etat.md') return;
        const prev = cur.fileTimers.get(rel);
        if (prev) clearTimeout(prev);
        cur.fileTimers.set(rel, setTimeout(() => { cur.fileTimers.delete(rel); void this.fileChanged(cur, rel); }, 350));
      });
      cur.watcher.on('error', () => {});
    } catch { cur.watcher = null; }
  }

  private async fileChanged(cur: Current, rel: string) {
    if (this.current !== cur) return;
    const abs = path.join(cur.mission.folder, rel);
    const st = await stat(abs).catch(() => null);
    if (!st || !st.isFile()) return;
    const files = cur.mission.files;
    const i = files.findIndex((f) => f.path === rel);
    if (i >= 0 && files[i].size === st.size && files[i].at === st.mtimeMs) return;
    const file: FileInfo = {
      path: rel, name: path.basename(rel), ext: path.extname(rel).slice(1).toLowerCase(), size: st.size, at: st.mtimeMs,
      by: cur.live?.norm.writers.get(abs) ?? (i >= 0 ? files[i].by : 'chef'),
    };
    if (i >= 0) files[i] = file; else files.push(file);
    this.record(cur, { k: 'file', file, isNew: i < 0 });
    this.save();
    if (st.size <= MAX_VERSION_SIZE) void this.keepVersion(cur.mission.id, rel, abs, st.mtimeMs, file.by);
  }

  /** Garde une copie de chaque version d'un rendu (l'historique des versions). */
  private async keepVersion(missionId: string, rel: string, abs: string, at: number, by: string) {
    try {
      const dir = path.join(this.verDir, missionId, versionDirName(rel));
      await mkdir(dir, { recursive: true });
      const safeBy = by.replace(/[^\w-]/g, '').slice(0, 64) || 'chef';
      await copyFile(abs, path.join(dir, `${Math.round(at)}__${safeBy}${path.extname(rel)}`));
      const all = (await readdir(dir)).sort();
      for (const old of all.slice(0, Math.max(0, all.length - MAX_VERSIONS))) await unlink(path.join(dir, old)).catch(() => {});
    } catch { /* pas de version cette fois : le fichier reste là */ }
  }

  /** Les versions d'un rendu, de la plus récente à la plus ancienne. */
  async versions(missionId: string, file: string): Promise<VersionInfo[]> {
    this.inside(missionId, file);
    const dir = path.join(this.verDir, missionId, versionDirName(file));
    const names = await readdir(dir).catch(() => [] as string[]);
    const out: VersionInfo[] = [];
    for (const n of names) {
      const m = n.match(/^(\d+)__([\w-]*)/);
      if (!m) continue;
      const st = await stat(path.join(dir, n)).catch(() => null);
      if (st) out.push({ id: n, at: Number(m[1]), size: st.size, by: m[2] || 'chef' });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /** Le chemin d'un fichier de la mission pour l'aperçu des sites (null s'il sort du dossier). */
  previewPath(missionId: string, rel: string): string | null {
    const m = this.mission(missionId);
    if (!m) return null;
    const target = path.resolve(m.folder, rel);
    if (!target.startsWith(m.folder + path.sep) || !existsSync(target)) return null;
    return target;
  }

  /** Tous les agents passés au bureau, mission par mission (les plus récentes d'abord). */
  async teamHistory(): Promise<TeamEntry[]> {
    const out: TeamEntry[] = [];
    for (const m of this.missions().slice(0, 40)) {
      const raw = await readFile(path.join(this.recDir, `${m.id}.jsonl`), 'utf8').catch(() => '');
      const byId = new Map<string, TeamEntry>();
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        let l: Logged;
        try { l = JSON.parse(line) as Logged; } catch { continue; }
        const ev = l.ev;
        if (ev.k === 'hire') {
          byId.set(ev.id, {
            missionId: m.id, missionTitle: m.title, at: l.at, id: ev.id, name: ev.name, role: normRole(ev.role), task: ev.task,
            status: 'working', tools: 0, tokens: 0, ms: 0, report: '',
          });
        } else if (ev.k === 'report') {
          const e = byId.get(ev.who);
          if (e) e.report = ev.text.slice(0, 600);
        } else if (ev.k === 'leave') {
          const e = byId.get(ev.who);
          if (e) Object.assign(e, { status: ev.ok ? 'done' : 'failed', tools: ev.tools, tokens: ev.tokens, ms: ev.ms || l.at - e.at });
        }
      }
      out.push(...[...byId.values()].reverse());
    }
    return out;
  }

  // ── Le garde-fou de l'équipe (hook PreToolUse) : places, modèles, interdits ──

  /** Les modèles dont le quota est plein en ce moment. */
  limited(): Set<string> {
    const now = Date.now();
    for (const [m, until] of this.limits) if (until <= now) this.limits.delete(m);
    return new Set(this.limits.keys());
  }

  /** Une limite propre à un modèle (rate_limit_event) : les prochains appels de ce modèle basculent sur leur repli. */
  private onLimit(info: Json) {
    if (info.status !== 'rejected') return;
    const type = String(info.rateLimitType ?? '');
    const fam: ModelId | null = type === 'seven_day_opus' ? 'opus' : type === 'seven_day_sonnet' ? 'sonnet' : null;
    if (fam) this.setLimited(fam, Number(info.resetsAt ?? 0) * 1000 || Date.now() + 3600_000, `limite de la semaine propre à ${modelLabel(fam)}`);
  }

  /** Note qu'un modèle n'a plus de quota jusqu'à « until », et le dit dans le journal. */
  setLimited(fam: ModelId, until: number, why: string) {
    const was = this.limits.has(fam);
    this.limits.set(fam, Math.max(until, this.limits.get(fam) ?? 0));
    if (was) return;
    const cur = this.current;
    const s = this.settings;
    const poles = (Object.keys(s.team) as Pole[]).filter((p) => s.team[p].model === fam);
    const text = `Quota de ${modelLabel(fam)} plein (${why}) : ${poles.map((p) => `${ROLES[p].label} → ${s.team[p].fallback === 'none' ? 'pause café' : modelLabel(s.team[p].fallback)}`).join(', ') || 'aucun pôle concerné'}.`;
    if (cur) this.record(cur, { k: 'note', who: 'chef', text, level: 'warn' });
    this.notify('model', text);
  }

  /** Les hooks du garde-fou, passés à Claude Code par --settings (actifs même en mode restreint). */
  private hookSettings(): string {
    const command = `"${process.execPath}" "${HOOK_SCRIPT}"`;
    return JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Agent|Task|Bash|Write|Edit|MultiEdit|NotebookEdit|mcp__serena__.*', hooks: [{ type: 'command', command, timeout: 1800 }] }] } });
  }

  /** Le jeton présenté par le hook est-il le bon ? (comparaison à temps constant) */
  hookAllowed(token: string): boolean {
    const a = Buffer.from(token);
    const b = Buffer.from(this.hookToken);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** Le hook demande si un appel d'outil est permis (et comment le modifier). */
  async onHook(p: Json): Promise<HookReply> {
    const cur = this.current;
    if (!cur || !cur.live) return pass;
    const tool = String(p.tool_name ?? '');
    const input = (p.tool_input ?? {}) as Json;
    // qui fait l'appel : Max, ou un membre de l'équipe (son agent_type)
    const agentType = typeof p.agent_type === 'string' ? p.agent_type : '';
    const pole = agentType ? roleOfType(agentType) : 'chef';
    const who = (agentType && cur.live.norm.agentOfTaskId(String(p.agent_id ?? ''))) || 'chef';
    // Serena : seulement ses outils de lecture (les écritures passent par Write et Edit, surveillés ici)
    if (isSerenaTool(tool)) return serenaToolAllowed(tool) ? pass : { exit: 2, stderr: 'Cet outil de Serena est interdit dans le bureau (lecture seule) : modifie les fichiers avec Write ou Edit, et lance les commandes avec Bash.' };
    if ((tool === 'Agent' || tool === 'Task' || tool === 'Bash') && this.memPause) await this.memWait(cur, who, tool === 'Bash' ? 'sa commande' : 'd’appeler un agent');
    if ((tool === 'Agent' || tool === 'Task') && cur.servicesDown) return deny(`Services injoignables (${cur.servicesDown}) : pas de nouvel agent tant que ton patron ne les a pas relancés. Attends le message du bureau.`);
    if (tool === 'Agent' || tool === 'Task') return this.hookAgent(cur, input, String(p.tool_use_id ?? ''));
    // les images jointes sont pour les agents : Max reçoit seulement leur liste
    if (who === 'chef' && tool === 'Read' && /(^|[\\/])pieces-jointes[\\/][^\\/]+\.(jpe?g|png|webp)$/i.test(String(input.file_path ?? ''))) {
      return deny('Les images jointes sont pour tes agents : confie-les à ceux qui en ont besoin (leur chemin dans le brief, 10 au plus par agent), sans les ouvrir toi-même.');
    }
    let why: string | null = null;
    // un rappel ajouté au contexte de l'agent, sans bloquer l'appel (une commande longue sans redirection)
    let hint: string | null = null;
    const withHintCtx = (r: HookReply): HookReply => {
      if (!hint) return r;
      const out = r.stdout ? JSON.parse(r.stdout) as Json : { hookSpecificOutput: { hookEventName: 'PreToolUse' } };
      out.hookSpecificOutput.additionalContext = hint;
      return { ...r, stdout: JSON.stringify(out) };
    };
    if (tool === 'Bash') {
      const cmd = String(input.command ?? '');
      hint = longOutputHint(cmd);
      // services injoignables : pas de tests (ils échoueraient pour rien)
      if (cur.servicesDown && longKinds(cmd).some((k) => k === 'tests' || k === 'playwright')) return deny(`Services injoignables (${cur.servicesDown}) : pas de tests tant que ton patron ne les a pas relancés.`);
      // plusieurs suites de tests en même temps, ou en arrière-plan : refusé
      const par = parallelTests(cmd, input.run_in_background === true);
      if (par) { this.record(cur, { k: 'note', who, text: par, level: 'warn' }); return deny(par); }
      // une seule commande longue à la fois par dépôt
      const kinds = longKinds(cmd);
      if (kinds.length) {
        const repo = (cur.mission.projectId ? this.project(cur.mission.projectId)?.path : null) ?? cur.mission.folder;
        const lock = this.runLocks.get(repo);
        const id = String(p.tool_use_id ?? '');
        const alive = lock && Date.now() - lock.since < 45 * 60_000 && (lock.mission !== cur.mission.id || cur.openActs.has(lock.id) || Date.now() - lock.since < 10_000);
        if (lock && alive && lock.id !== id) {
          const msg = `Une suite tourne déjà (${lock.name}, ${LONG_LABEL[lock.kind as keyof typeof LONG_LABEL] ?? lock.kind}, depuis ${Math.max(1, Math.round((Date.now() - lock.since) / 60_000))} min) : attends sa fin.`;
          this.record(cur, { k: 'note', who, text: `Refusé : ${msg}`, level: 'warn' });
          return deny(msg);
        }
        this.runLocks.set(repo, { id, who, name: who === 'chef' ? 'Max' : this.hireOf(cur, who)?.name ?? 'un agent', kind: kinds[0], since: Date.now(), mission: cur.mission.id });
      }
      // « Lecture seule » : relu à chaque appel (l'accès peut changer pendant la demande)
      why = this.projectReadOnlyBash(cur, cmd, typeof p.cwd === 'string' ? p.cwd : '');
      if (why) why = withHint(why, 'shell');
      if (!why && pole === 'relecture') { why = checkReviewBash(cmd); if (why) why = withHint(why, 'review'); }
      const git = why ? null : await this.projectBash(cur, cmd);
      if (git?.why) why = withHint(git.why, 'git');
      if (!why) {
        const v = classifyBash(cmd, await this.shellContext(cur));
        if (v.kind === 'deny') why = withHint(v.why, 'shell');
        else {
          // supprimer (ou écraser) un fichier suivi par Git : la permission, avec la liste des fichiers
          const proj = cur.mission.projectId ? this.project(cur.mission.projectId) : null;
          const cwd = typeof p.cwd === 'string' && path.isAbsolute(p.cwd) ? p.cwd : proj?.path ?? cur.mission.folder;
          const tracked = proj ? await trackedAmong(proj.path, cwd, deletionTargets(cmd, cwd)) : [];
          const del = tracked.length ? [{ key: `rm-suivi:${tracked.sort().join(',')}`, label: deletionLabel(tracked) }] : [];
          const asks = [...(git?.asks ?? []), ...del, ...(v.kind === 'ask' ? v.asks : [])].filter((a) => !cur.permKeys.has(a.key));
          if (asks.length) {
            const r = await this.askPermission(cur, who, cmd, asks);
            if (r === 'no') why = withHint(`Refusé par ton patron : ${asks.map((a) => a.label).join(' ; ')}.`, 'refused');
            else return withHintCtx(allow);
          } else if (v.kind === 'read' || (git?.asks.length ?? 0) > 0 || v.kind === 'ask') return withHintCtx(allow);
        }
      }
    } else {
      const file = String(input.file_path ?? input.notebook_path ?? '');
      if (file && path.resolve(file).startsWith(COMM_SKILLS_DIR + path.sep)) why = 'Les fiches de compétences du bureau se lisent, elles ne se modifient pas : écris dans le dossier de la demande.';
      else if (pole === 'relecture') why = checkReviewWrite(file);
      why ??= this.projectWrite(cur, file);
    }
    if (!why) return withHintCtx(pass);
    this.record(cur, { k: 'note', who, text: `Refusé : ${why.split('\n')[0]}`, level: 'warn' });
    return deny(why);
  }

  /** Où une commande peut écrire : le projet et les dossiers de la demande (ou seulement le dossier de la mission). */
  private async shellContext(cur: Current) {
    const proj = cur.mission.projectId ? this.project(cur.mission.projectId) : null;
    const dirs = proj ? [proj.path, cur.mission.folder, projectHome(this.dir, proj)] : [cur.mission.folder];
    let known: Set<string> | undefined;
    try {
      const pkg = JSON.parse(await readFile(path.join(dirs[0], 'package.json'), 'utf8')) as Json;
      known = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})]);
    } catch { /* pas de package.json */ }
    return { cwd: dirs[0], dirs, home: os.homedir(), strictRedirects: !!proj, known };
  }

  /**
   * Une permission demandée par le bureau : la main levée dans le bureau (Oui une fois / Oui pour cette demande / Non),
   * et la question sur Telegram (si relié), avec la commande exacte. Sans réponse au bout de 28 min : non.
   */
  private askPermission(cur: Current, who: string, cmd: string, asks: Ask[]): Promise<'once' | 'request' | 'no'> {
    const requestId = `perm-${randomBytes(6).toString('hex')}`;
    const label = asks.map((a) => a.label).join(' · ');
    this.record(cur, { k: 'ask', who, requestId, tool: 'Bash', label, detail: cmd, full: false, scoped: true });
    cur.states.set(who, 'waiting');
    this.state.askedBy = cur.mission.id;
    const name = who === 'chef' ? 'Max' : (cur.log.find((x) => x.ev.k === 'hire' && x.ev.id === who)?.ev as { name?: string } | undefined)?.name ?? 'Un agent';
    this.notify('question', `${name} demande la permission : ${label}\nCommande : ${cmd.slice(0, 800)}\nRéponds « oui » (une fois), « oui demande » (pour toute la demande) ou « non ».`);
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settleAsk(requestId, 'no', true), ASK_WAIT_MS);
      timer.unref();
      this.hookAsks.set(requestId, { cur, who, asks, resolve, timer, at: Date.now(), detail: cmd });
    });
  }

  /** La réponse à une permission du bureau (bouton, Telegram, ou délai dépassé). */
  private settleAsk(requestId: string, r: 'once' | 'request' | 'no', cancelled = false) {
    const h = this.hookAsks.get(requestId);
    if (!h) return false;
    this.hookAsks.delete(requestId);
    clearTimeout(h.timer);
    if (r === 'request') for (const a of h.asks) h.cur.permKeys.add(a.key);
    if (h.cur.states.get(h.who) === 'waiting') h.cur.states.set(h.who, 'working');
    this.record(h.cur, { k: 'ask_done', requestId, allow: r !== 'no', ...(cancelled ? { cancelled: true } : {}) });
    if (r === 'request') this.record(h.cur, { k: 'note', who: h.who, text: `Permis pour toute la demande : ${h.asks.map((a) => a.label).join(' ; ')}`, level: 'info' });
    h.resolve(r);
    return true;
  }

  /** Une permission du bureau attend-elle une réponse ? (pour lire « oui » / « non » sur Telegram) */
  hasPermissionAsk() { return this.hookAsks.size > 0; }

  /** « oui », « oui demande » ou « non » sur Telegram : la réponse à la dernière permission demandée. */
  answerLatestPermission(r: 'once' | 'request' | 'no'): string {
    const id = [...this.hookAsks.keys()].pop();
    if (!id) return 'Aucune permission en attente.';
    this.settleAsk(id, r);
    return r === 'no' ? 'Refusé ❌' : r === 'request' ? 'Permis pour toute la demande ✅' : 'Permis (une fois) ✅';
  }

  /** Un appel Agent : le modèle du pôle (ou son repli), sa puissance, et une place libre. */
  private async hookAgent(cur: Current, input: Json, id: string): Promise<HookReply> {
    const role = roleOfType(String(input.subagent_type ?? ''));
    if (role === 'renfort' || role === 'chef') return deny('Seuls les pôles du bureau peuvent être appelés : chercheur, designer, developpeur, relecteur, redacteur, communicant.');
    const pole = role;
    // les images jointes : 10 au plus par agent
    const imgs = citedImages(String(input.prompt ?? ''));
    if (imgs.length > MAX_IMAGES_PER_AGENT) return deny(`${MAX_IMAGES_PER_AGENT} images jointes au plus par agent (ce brief en cite ${imgs.length}) : partage-les entre plusieurs agents.`);
    const s = this.settings;
    const conf = s.team[pole];
    const model = poleModel(s, pole, this.limited());
    if (!model) {
      const until = Math.max(this.limits.get(conf.model) ?? 0, Date.now() + 15 * 60 * 1000);
      const why = `Le quota de ${modelLabel(conf.model)} est plein et le pôle ${ROLES[pole].label} n’a pas de repli : pause café jusqu’au reset.`;
      this.record(cur, { k: 'state', who: id, state: 'pause', reason: why });
      this.startPause(cur, until, `☕ Pause café : ${why}`);
      return deny(why);
    }
    if (!(await this.takeSlot(cur, pole, id))) {
      return deny(`Le pôle ${ROLES[pole].label} est complet (${conf.places} place${conf.places > 1 ? 's' : ''}) depuis trop longtemps : attends qu’un agent ait fini, puis rappelle-le.`);
    }
    // petites tâches : Max peut demander Haiku (et une puissance faible) ; rangement, docs ou git : Sonnet pour la Rédaction ;
    // jamais un modèle plus fort que celui du pôle. Sinon, le modèle et la puissance du pôle.
    const asked = typeof input.model === 'string' ? (modelFamily(input.model) ?? '') : '';
    const small = asked !== '' && modelRank(asked) < modelRank(model) && (asked === 'haiku' || (asked === 'sonnet' && (pole === 'redaction' || this.settings.lightSonnet)));
    const finalModel = small ? asked : model;
    const effort = small ? (asked === 'haiku' ? String(input.effort ?? 'low') : String(input.effort ?? conf.effort)) : conf.effort;
    cur.models.set(id, finalModel);
    // la tâche d'un agent arrêté en cours de route : le nouvel agent vérifie d'abord l'état réel
    const takeover = [...cur.unfinished.values()].some((u) => u.role === pole && sameTask(u.task, String(input.description ?? '')));
    if (takeover && typeof input.prompt === 'string' && !input.prompt.includes(TAKEOVER_TEXT.trim())) input.prompt = `${input.prompt}${TAKEOVER_TEXT}`;
    this.record(cur, { k: 'model', who: id, model: finalModel, effort, ...(!small && model !== conf.model ? { from: conf.model, reason: `quota de ${modelLabel(conf.model)} plein` } : {}) });
    return {
      exit: 0,
      stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { ...input, model: finalModel, effort } } }),
    };
  }

  /** Une place au pôle : tout de suite s'il en reste, sinon on attend qu'un agent du pôle s'en aille. */
  private takeSlot(cur: Current, pole: Pole, id: string): Promise<boolean> {
    const places = this.settings.team[pole].places;
    let set = cur.slots.get(pole);
    if (!set) cur.slots.set(pole, (set = new Set()));
    if (set.has(id) || set.size < places) { set.add(id); return Promise.resolve(true); }
    this.record(cur, { k: 'state', who: id, state: 'queued', reason: `Attend une place au pôle ${ROLES[pole].label} (${places} place${places > 1 ? 's' : ''})` });
    cur.states.set(id, 'queued');
    return new Promise((resolve) => {
      const w = { pole, id, resolve, timer: setTimeout(() => { cur.waiters = cur.waiters.filter((x) => x !== w); resolve(false); }, SLOT_WAIT_MS) };
      cur.waiters.push(w);
    });
  }

  private releaseSlot(cur: Current, id: string) {
    for (const [pole, set] of cur.slots) {
      if (!set.delete(id)) continue;
      const i = cur.waiters.findIndex((w) => w.pole === pole);
      if (i < 0 || set.size >= this.settings.team[pole].places) continue;
      const [w] = cur.waiters.splice(i, 1);
      clearTimeout(w.timer);
      set.add(w.id);
      cur.states.set(w.id, 'working');
      this.record(cur, { k: 'state', who: w.id, state: 'working', reason: 'Une place s’est libérée' });
      w.resolve(true);
    }
  }

  /** Un agent a planté : selon le réglage, on le fait relancer une fois, on prévient, ou on arrête la demande. */
  private onAgentCrash(cur: Current, who: string, reason: string) {
    // pendant une pause café : pas de « planté », pas de relance, pas d'alerte (seule l'alerte de pause part)
    if (this.pausing(cur)) { cur.states.set(who, 'pause'); this.record(cur, { k: 'state', who, state: 'pause', reason: this.memPause ? 'Pause mémoire' : 'Mis en pause par le garde-fou' }); return; }
    const policy = this.settings.follow.onCrash;
    const name = cur.log.find((l) => l.ev.k === 'hire' && l.ev.id === who)?.ev as { name?: string; role?: string } | undefined;
    const label = name?.name ?? (who === 'chef' ? 'Max' : 'Un agent');
    this.record(cur, { k: 'state', who, state: 'crashed', reason });
    this.notify('crash', `${label} a planté : ${reason}`);
    if (policy === 'stop') { this.record(cur, { k: 'note', who, text: 'Demande arrêtée (réglage « Arrêter la demande »).', level: 'error' }); this.stop(); return; }
    if (policy === 'retry' && who !== 'chef' && !cur.relaunched.has(who)) this.relaunch(who, true);
  }

  private releaseRun(match: (l: { id: string; who: string; mission: string }) => boolean) {
    for (const [repo, l] of this.runLocks) if (match(l)) this.runLocks.delete(repo);
  }

  /**
   * Le ménage : les processus de la séance (serveurs de dev, vite, navigateurs, lanceurs de tests) sont arrêtés ;
   * onlyOrphans : seulement ceux qui ne descendent plus de Claude Code (au rapport d'un agent). Jamais Docker, Serena,
   * le serveur du bureau ni Claude Code. Ce qui a été arrêté est noté dans le journal.
   */
  sweep(cur: Current, onlyOrphans: boolean): string[] {
    const procs = sessionProcs(cur.seance, this.procDir);
    const victims = toStop(procs, cur.live?.proc.pid, onlyOrphans).filter((p) => p.pid !== process.pid && killable(p.cmd));
    const names: string[] = [];
    for (const p of victims) {
      try { process.kill(p.pid, 'SIGTERM'); names.push(`${shortName(p.cmd)} (${p.pid})`); } catch { /* déjà parti */ }
    }
    if (names.length) this.record(cur, { k: 'note', who: 'chef', text: `Ménage : ${names.length > 1 ? 'processus arrêtés' : 'processus arrêté'} ${names.join(', ')}.`, level: 'info' });
    return names;
  }

  /**
   * Toutes les 30 s : un agent qui n'avance plus est noté « bloqué », avec la raison (permission attendue, commande
   * longue, processus arrêté, pause mémoire, services injoignables, ou aucune action depuis le délai réglé).
   */
  private watchdog() {
    const cur = this.current;
    const l = cur?.live;
    if (!cur || !l || cur.mission.status !== 'working') return;
    const now = Date.now();
    const running = l.proc.running;
    const ids = ['chef', ...l.norm.present];
    for (const id of ids) {
      if (cur.states.get(id) === 'queued' || cur.states.get(id) === 'pause') continue;
      // une question de Max attend ta réponse : ce n'est pas un blocage
      if (id === 'chef' && l.norm.pendingRequests().length > 0) continue;
      const ask = [...this.hookAsks.values()].filter((h) => h.cur === cur && h.who === id).map((h) => ({ detail: h.detail ?? h.asks.map((a) => a.label).join(', '), at: h.at ?? now }))[0] ?? null;
      const act = [...cur.openActs.values()].filter((a) => a.who === id && a.tool !== 'Agent' && a.tool !== 'Task').sort((a, b) => a.at - b.at)[0] ?? null;
      // Max attend son équipe : ce n'est pas un blocage tant qu'un agent travaille, et son délai ne compte
      // qu'à partir de la dernière activité de toute la demande (un rapport rendu compris)
      if (id === 'chef' && l.norm.present.size > 0 && running && !ask) continue;
      const last = id === 'chef' ? chefLastActivity(l.norm.lastSeen, cur.busySince) : Math.max(l.norm.lastSeen.get(id) ?? 0, cur.busySince ?? 0);
      const why = blockReason({ now, delayMin: this.settings.follow.blockedMin, ask, act, running, memory: !!this.memPause, services: this.servicesDown(cur), lastSeen: last });
      const prev = cur.blocks.get(id);
      if (!why) continue;
      if (prev && prev.cause === why.cause && prev.detail === why.detail) continue;
      cur.blocks.set(id, why);
      cur.states.set(id, 'blocked');
      const name = id === 'chef' ? 'Max' : this.hireOf(cur, id)?.name ?? 'Un agent';
      this.record(cur, { k: 'state', who: id, state: 'blocked', reason: why.text, cause: why.cause, since: why.since, ...(why.detail ? { detail: why.detail } : {}) });
      this.notify('blocked', `${name} est bloqué : ${why.text} (« ${cur.mission.title} »).`);
    }
  }

  /** Fait relancer un agent planté par Max, avec la même mission (bouton « Relancer », ou relance automatique). */
  relaunch(who: string, auto = false) {
    const cur = this.current;
    if (!cur) throw new Error('Aucune demande en cours.');
    const hire = cur.log.find((l) => l.ev.k === 'hire' && l.ev.id === who)?.ev;
    if (!hire || hire.k !== 'hire') throw new Error('Agent introuvable.');
    cur.relaunched.add(who);
    this.record(cur, { k: 'note', who, text: auto ? 'Relance automatique (une fois).' : 'Relance demandée.', level: 'info' });
    const text = `${hire.name} (pôle ${ROLES[normRole(hire.role)].label}) a planté sur « ${hire.task} ». Relance-le une seule fois, avec la même mission (subagent_type ${hire.type}).`;
    if (cur.mission.status === 'working' && cur.live?.proc.alive) cur.live.proc.send(text);
    else this.say(text, { from: 'bureau' });
  }

  /** Une alerte (Telegram, si relié et si la case est cochée dans l'onglet Suivi). */
  notify(kind: 'crash' | 'question' | 'pause' | 'done' | 'blocked' | 'model', text: string) {
    this.onNotify?.(kind, text);
  }
  onNotify: ((kind: 'crash' | 'question' | 'pause' | 'done' | 'blocked' | 'model', text: string) => void) | null = null;

  /** Les règles d'un projet pour une commande : interdits git, merge seulement si tout est vert, pas de signature d'IA. */
  private async projectBash(cur: Current, cmd: string): Promise<{ why: string | null; asks: Ask[] } | null> {
    const proj = cur.mission.projectId ? this.project(cur.mission.projectId) : null;
    if (!proj) return null;
    const no = (why: string) => ({ why, asks: [] as Ask[] });
    // l'équipe ne sort pas du projet (ni des dossiers de la demande)
    const allowed = [proj.path, cur.mission.folder, projectHome(this.dir, proj)];
    for (const m of cmd.matchAll(/(?:^|[;&|]\s*)cd\s+("[^"]+"|'[^']+'|\S+)/g)) {
      const target = m[1].replace(/^["']|["']$/g, '').replace(/^~(?=\/|$)/, os.homedir());
      if (!path.isAbsolute(target)) continue;
      const abs = path.resolve(target);
      if (!allowed.some((d) => abs === d || abs.startsWith(d + path.sep))) return no(`L’équipe reste dans le projet : « cd ${m[1]} » est refusé.`);
    }
    if (!/\bgit\b|merge/.test(cmd)) return null;
    const ctx = await this.gitContext(cur, proj, /\bpush\b/.test(cmd));
    const verdict = gitVerdict(cmd, ctx);
    if (verdict.why) return verdict;
    if (/\bgit\b[^;&|]*\bpush\b/.test(cmd)) {
      const sig = await signaturesBeforePush(proj.path, proj.base);
      if (sig) return no(`Refusé par le bureau : le commit ${sig} contient une signature d’IA (Co-Authored-By, « Generated with »…). Réécris son message sans, avec l’accord de ton patron.`);
    }
    if (isMergeToBase(cmd, ctx)) {
      // le merge vers la base n'est permis que si lint, typage, tests et build sont verts : le bureau les lance lui-même
      const checks = proj.commands.filter((c) => c.confirmed && c.name !== 'Merge');
      if (!checks.length) return no('Merge refusé : aucune commande de vérification confirmée pour ce projet (fiche du projet, « Commandes détectées »).');
      const down = await this.checkServices(proj);
      if (down.length) return no(`Merge refusé : ${down.join(', ')}. Les tests échoueraient pour rien : attends que ton patron relance les services (bouton « Relancer les services »).`);
      const lim = proj.checkMinutes ?? { tests: 20, other: 10 };
      for (const c of checks) {
        this.record(cur, { k: 'check', name: c.name, cmd: c.cmd, state: 'running' });
        const maxMs = (isTestCheck(c.name, c.cmd) ? lim.tests : lim.other) * 60_000;
        const r = await runCheck(c.cmd, proj.path, maxMs, this.checkSilentMs, { ...process.env, BUREAU_SEANCE: cur.seance });
        // rouge, avec la raison : « tests arrêtés : plus aucune sortie depuis 5 min, dernière ligne : … »
        const why = r.reason ? `${c.name.toLowerCase()} ${r.reason}` : r.ok ? '' : 'en échec';
        this.record(cur, { k: 'check', name: c.name, cmd: c.cmd, state: r.ok ? 'ok' : 'fail', ...(r.ok ? {} : { reason: why }) });
        this.record(cur, { k: 'note', who: 'chef', text: `Vérification avant merge : ${c.name} (${c.cmd}) ${r.ok ? 'verte' : r.reason ? `rouge (${why})` : 'en échec'}.`, level: r.ok ? 'info' : 'warn' });
        if (!r.ok) return no(r.reason ? `Merge refusé : ${why}. Regarde pourquoi (un test qui attend un service, un serveur resté ouvert…) avant de relancer.\n${r.out}` : `Merge refusé : ${c.name} (${c.cmd}) n’est pas vert.\n${r.out}`);
      }
      cur.baseOpen = true;
    }
    return verdict;
  }

  private projectWrite(cur: Current, file: string): string | null {
    const proj = cur.mission.projectId ? this.project(cur.mission.projectId) : null;
    if (!proj || proj.access !== 'read' || !file) return null;
    return checkReadOnlyWrite(file, proj.path, [cur.mission.folder]);
  }

  /** En « Lecture seule », une commande qui écrirait dans le dossier du projet est refusée. */
  private projectReadOnlyBash(cur: Current, cmd: string, cwd: string): string | null {
    const proj = cur.mission.projectId ? this.project(cur.mission.projectId) : null;
    if (!proj || proj.access !== 'read') return null;
    return checkReadOnlyBash(cmd, { repo: proj.path, cwd: cwd && path.isAbsolute(cwd) ? cwd : proj.path, writable: [cur.mission.folder], home: os.homedir() });
  }

  private async gitContext(cur: Current, proj: ProjectInfo, push = false): Promise<GitContext> {
    const current = (await git(proj.path, ['branch', '--show-current'])).out;
    const merge = proj.commands.find((c) => c.name === 'Merge' && c.confirmed)?.cmd;
    const ctx: GitContext = { access: proj.access, base: proj.base, work: cur.mission.branch ?? '', forbidden: proj.forbidden, current, mergeScript: merge?.replace(/^(npm run|pnpm|yarn|bash|sh)\s+/, ''), baseOpen: cur.baseOpen };
    if (push) {
      // pour un push : les branches et tags qui existent, et les branches distantes déjà fusionnées dans la base
      const lines = async (args: string[]) => (await git(proj.path, args)).out.split('\n').map((x) => x.trim()).filter(Boolean);
      const strip = (b: string) => b.replace(/^\*\s*/, '').replace(/^remotes\//, '').replace(/^[\w.-]+\//, '');
      ctx.branches = [...new Set([...(await lines(['branch', '--format=%(refname:short)'])), ...(await lines(['branch', '-r', '--format=%(refname:short)'])).map(strip)])];
      ctx.tags = await lines(['tag', '--list']);
      const baseRef = (await git(proj.path, ['rev-parse', '--verify', '--quiet', `origin/${proj.base}`])).out ? `origin/${proj.base}` : proj.base;
      ctx.mergedRemote = (await lines(['branch', '-r', '--merged', baseRef, '--format=%(refname:short)'])).map(strip).filter((b) => b !== 'HEAD' && b !== proj.base);
    }
    return ctx;
  }

  /** Où en est l'équipe (pour /status sur Telegram). */
  statusText(): string {
    const cur = this.current;
    const p = this.state.pause;
    if (!cur) return p ? `☕ Pause café : reprise ${whenFr(p.resumeAt)}.` : 'Personne au bureau : aucune demande en cours.';
    const hires = cur.log.filter((l) => l.ev.k === 'hire').map((l) => l.ev as Extract<OfficeEvent, { k: 'hire' }>);
    const present = cur.live?.norm.present ?? new Set<string>();
    const lines = hires.filter((h) => present.has(h.id)).map((h) => `• ${h.name} (${ROLES[normRole(h.role)].label}) : ${cur.states.get(h.id) === 'blocked' ? `bloqué (${cur.blocks.get(h.id)?.text ?? 'sans raison connue'})` : cur.states.get(h.id) === 'queued' ? 'attend une place' : 'travaille'} · ${h.task}`);
    const q = this.quota;
    return `<b>${cur.mission.title}</b> · ${cur.mission.status === 'working' ? 'en cours' : cur.mission.status === 'done' ? 'terminée' : 'arrêtée'}${p ? ' · ☕ pause café' : ''}\n${lines.join('\n') || 'Max travaille seul.'}${q ? `\nÉnergie : 5 h ${Math.round(q.fiveHour * 100)} %${q.sevenDay !== undefined ? `, semaine ${Math.round(q.sevenDay * 100)} %` : ''}` : ''}`;
  }

  /** /demande <projet> <texte> (Telegram) : lancée si le projet est libre, sinon rangée dans son carnet. */
  async remoteDemande(name: string, text: string): Promise<string> {
    const n = name.toLowerCase();
    const p = this.projects.find((x) => x.name.toLowerCase() === n || x.id === name) ?? this.projects.find((x) => x.name.toLowerCase().startsWith(n));
    if (!p) return `Projet inconnu. Les projets : ${this.projects.map((x) => x.name).join(', ') || 'aucun (ajoute-en dans le bureau)'}.`;
    if (this.current?.mission.status === 'working') {
      const row = await this.carnetAdd(p, text, this.current.mission.projectId === p.id ? this.current.mission.title : 'une autre demande');
      return `L’équipe est occupée : « ${row.title} » attend dans le carnet de ${p.name} (${row.id}).`;
    }
    await this.start(text, { projectId: p.id });
    return `C’est parti sur ${p.name} : Max lit ta demande.`;
  }

  // ── Les projets ──
  private get projects(): ProjectInfo[] { return (this.state.projects ??= []); }
  project(id: string) { return this.projects.find((p) => p.id === id) ?? null; }

  async projectList(): Promise<ProjectInfo[]> {
    const out: ProjectInfo[] = [];
    for (const p of this.projects) {
      const e = await enrich(p, this.dir).catch(() => ({ ...p }));
      const holder = this.locks.holder(p.id);
      e.busy = !!holder && this.current?.mission.id === holder && this.current.mission.status === 'working';
      e.missionId = holder ?? undefined;
      e.serenaUv = !!(await findUvx());
      out.push(e);
    }
    return out;
  }

  async sendProjects() { this.broadcast({ t: 'projects', list: await this.projectList() }); }

  async addProject(dir: string) {
    const abs = path.resolve(dir.replace(/^~(?=\/|$)/, os.homedir()));
    if (this.projects.some((p) => p.path === abs)) throw new Error('Ce dossier est déjà un projet du bureau.');
    if (abs === this.dir || abs.startsWith(this.dir + path.sep)) throw new Error('Le dossier du bureau ne peut pas être un projet.');
    const p = await newProject(abs);
    // un docker-compose avec Postgres ou Redis : les services à vérifier et la commande de relance sont préremplis
    const svc = detectServices(abs);
    if (svc && !p.services?.length) { p.services = svc.services; p.restartCmd = svc.restartCmd; }
    this.projects.push(p);
    this.save();
    await this.sendProjects();
  }

  async updateProject(id: string, patch: Partial<ProjectInfo>) {
    const p0 = this.project(id);
    if (!p0) throw new Error('Ce projet n’existe plus.');
    // on prépare la nouvelle fiche à part : pendant une demande, seuls l'accès et « Enchaîner les demandes » changent
    const p: ProjectInfo = JSON.parse(JSON.stringify(p0));
    const oldAccess = p0.access;
    this.applyProjectPatch(p, patch);
    if (this.locks.holder(id) && this.current?.mission.status === 'working') {
      const strip = (x: ProjectInfo) => JSON.stringify({ ...x, access: '', chain: undefined });
      if (strip(p) !== strip(p0)) throw new Error('Une demande travaille sur ce projet : attends qu’elle soit finie pour changer ses réglages (l’accès, lui, se change à tout moment).');
    }
    Object.assign(p0, p);
    this.save();
    if (p0.access !== oldAccess) await this.accessChanged(p0, oldAccess);
    await this.sendProjects();
  }

  /** L'accès d'un projet a changé : la demande en cours le suit tout de suite, et Max en est informé. */
  private async accessChanged(p: ProjectInfo, from: ProjectInfo['access']) {
    const cur = this.current;
    if (!cur || cur.mission.projectId !== p.id) return;
    const m = cur.mission;
    // on passe de « Lecture seule » au code : il faut une branche de travail
    if (from === 'read' && !m.branch && (await git(p.path, ['rev-parse', '--is-inside-work-tree'])).out === 'true') {
      m.branch = branchFromRequest(m.prompt, p.forbidden, p.base) ?? `bureau/${(m.requestId ?? 'd').toLowerCase()}-${slug(m.title)}`;
      m.branchAuto = !branchFromRequest(m.prompt, p.forbidden, p.base);
      if (cur.mission.status !== 'working') {
        const prep = await prepareBranch(p.path, p.base, m.branch, !!(await dirtyTree(p.path)));
        this.record(cur, { k: 'note', who: 'chef', text: prep.note, level: prep.ok ? 'info' : 'warn' });
      }
    }
    if (cur.brief) { cur.brief.access = p.access; cur.brief.branch = m.branch ?? ''; }
    const label = p.access === 'read' ? 'Lecture seule' : p.access === 'branch' ? 'Code sur branche' : 'Code + push';
    const rule = p.access === 'read'
      ? 'plus aucune écriture dans le dossier du projet (ni Write, ni Edit, ni redirection, ni git add ou commit) : seuls les fichiers du dossier de la demande se modifient.'
      : p.access === 'branch' ? `l’équipe peut modifier le code sur la branche ${m.branch ?? ''}${cur.mission.status === 'working' && from === 'read' ? ` (crée-la si besoin : git switch -c ${m.branch} ${p.base})` : ''} et commiter en local, sans push.`
        : `l’équipe peut modifier le code sur la branche ${m.branch ?? ''}${cur.mission.status === 'working' && from === 'read' ? ` (crée-la si besoin : git switch -c ${m.branch} ${p.base})` : ''}, commiter et pousser cette branche.`;
    const text = `Ton patron vient de changer l’accès au projet ${p.name} : « ${label} ». À partir de maintenant, ${rule} Préviens les agents en cours.`;
    this.record(cur, { k: 'note', who: 'chef', text: `Accès du projet changé : ${label}.`, level: 'warn' });
    if (cur.mission.status === 'working' && cur.live?.proc.alive) cur.live.proc.send(`[Message du bureau] ${text}`);
    else cur.notices.push(text);
    this.save();
  }

  /** Les champs d'une fiche de projet, vérifiés un par un (ce qui est invalide est ignoré). */
  private applyProjectPatch(p: ProjectInfo, patch: Partial<ProjectInfo>) {
    const str = (v: unknown, n = 200) => (typeof v === 'string' ? v.trim().slice(0, n) : null);
    const name = str(patch.name, 60); if (name) p.name = name;
    if (typeof patch.path === 'string' && patch.path.trim()) {
      const abs = path.resolve(patch.path.trim().replace(/^~(?=\/|$)/, os.homedir()));
      if (!existsSync(abs)) throw new Error('Ce dossier n’existe pas.');
      p.path = abs;
    }
    if (patch.access === 'read' || patch.access === 'branch' || patch.access === 'push') p.access = patch.access;
    const base = str(patch.base, 100); if (base && /^[\w./-]+$/.test(base)) p.base = base;
    if (Array.isArray(patch.forbidden)) p.forbidden = patch.forbidden.map((x) => String(x).trim()).filter((x) => /^[\w./-]+$/.test(x)).slice(0, 20);
    if (Array.isArray(patch.commands)) p.commands = patch.commands.slice(0, 12).map((c) => ({ name: String(c.name ?? '').slice(0, 30), cmd: String(c.cmd ?? '').slice(0, 300), confirmed: c.confirmed === true })).filter((c) => c.name && c.cmd);
    if (Array.isArray(patch.readFirst)) {
      const list = patch.readFirst.map((x) => String(x).trim().slice(0, 200)).filter((x) => x && !x.includes('..') && !path.isAbsolute(x)).slice(0, 20);
      // un dossier entier serait relu à chaque demande : seulement des fichiers
      // (un dossier déjà dans la liste reste, signalé dans la fiche : on ne bloque pas le reste de la fiche)
      const wide = wideReadFirst(p.path, list).filter((x) => !p.readFirst.includes(x));
      if (wide.length) throw new Error(`« ${wide[0]} » est un dossier : ajoute seulement des fichiers précis (par exemple docs/ARCHITECTURE.md). Un dossier entier serait relu à chaque demande.`);
      p.readFirst = list;
    }
    if (typeof patch.chain === 'boolean') p.chain = patch.chain;
    if (typeof patch.serena === 'boolean') p.serena = patch.serena;
    if (patch.checkMinutes && typeof patch.checkMinutes === 'object') {
      const n = (v: unknown, d: number) => Math.max(1, Math.min(120, Math.round(Number(v) || d)));
      p.checkMinutes = { tests: n(patch.checkMinutes.tests, 20), other: n(patch.checkMinutes.other, 10) };
    }
    if (Array.isArray(patch.services)) {
      p.services = patch.services.slice(0, 10).map((x) => ({ name: String(x.name ?? '').trim().slice(0, 30), host: String(x.host ?? '').trim().slice(0, 100), port: Math.round(Number(x.port)), type: (['postgres', 'redis', 'tcp'] as const).find((t) => t === x.type) ?? 'tcp' as const }))
        .filter((x) => x.name && /^[\w.-]+$/.test(x.host) && x.port > 0 && x.port < 65536);
    }
    if (typeof patch.restartCmd === 'string') p.restartCmd = patch.restartCmd.trim().slice(0, 300);
    if (typeof patch.backlogFile === 'string') { const f = patch.backlogFile.trim(); if (!f.includes('..') && !path.isAbsolute(f)) p.backlogFile = f.slice(0, 200); }
  }

  async removeProject(id: string) {
    if (this.locks.holder(id) && this.current?.mission.status === 'working') throw new Error('Une demande travaille sur ce projet.');
    this.state.projects = this.projects.filter((p) => p.id !== id);
    this.save();
    await this.sendProjects();
  }

  /** Les sous-dossiers d'un dossier, pour « Choisir… » (à partir du dossier personnel). */
  async browse(dir: string) {
    const abs = path.resolve((dir || os.homedir()).replace(/^~(?=\/|$)/, os.homedir()));
    const parent = path.dirname(abs) === abs ? null : path.dirname(abs);
    return { path: abs, parent, dirs: await listDirs(abs) };
  }

  /** Le fichier du carnet d'un projet (et s'il appartient au dépôt). */
  private carnetFile(p: ProjectInfo) {
    return p.backlogFile ? { abs: path.join(p.path, p.backlogFile), shown: p.backlogFile, external: true } : { abs: path.join(projectHome(this.dir, p), 'carnet.md'), shown: 'Projets/' + path.basename(projectHome(this.dir, p)) + '/carnet.md', external: false };
  }

  /** Ajoute une demande au carnet (À faire), sans la lancer. */
  async carnetAdd(p: ProjectInfo, title: string, wait: string): Promise<BacklogRow> {
    const f = this.carnetFile(p);
    const raw = await readFile(f.abs, 'utf8').catch(() => (f.external ? '' : EMPTY_BACKLOG(p.name)));
    const row: BacklogRow = { id: nextId(parseBacklog(raw)), title: titleOf(title), step: 'Questions', state: 'À faire', wait };
    // un backlog du dépôt n'est écrit que par Max (dans son format) : on garde la demande à part, dans le carnet du bureau
    const own = this.carnetFile({ ...p, backlogFile: '' });
    const ownRaw = await readFile(own.abs, 'utf8').catch(() => EMPTY_BACKLOG(p.name));
    await mkdir(path.dirname(own.abs), { recursive: true });
    await writeFile(own.abs, addRow(ownRaw, { ...row, title: `${row.title} :: ${title.replace(/\s+/g, ' ').slice(0, 300)}` }));
    return row;
  }

  async carnet(projectId: string): Promise<CarnetInfo> {
    const p = this.project(projectId);
    if (!p) throw new Error('Ce projet n’existe plus.');
    const f = this.carnetFile(p);
    const raw = await readFile(f.abs, 'utf8').catch(() => '');
    let rows = parseBacklog(raw);
    // les demandes en attente gardées par le bureau (projet avec un backlog à lui)
    if (f.external) {
      const own = parseBacklog(await readFile(this.carnetFile({ ...p, backlogFile: '' }).abs, 'utf8').catch(() => '')) ?? [];
      const waiting = own.filter((r) => r.state === 'À faire' && !(rows ?? []).some((x) => x.id === r.id));
      if (waiting.length) rows = [...(rows ?? []), ...waiting];
    }
    if (rows) rows = rows.map((r) => ({ ...r, title: r.title.split(' :: ')[0] }));
    const cur = this.current?.mission.projectId === p.id ? this.current : null;
    const reqId = cur?.brief?.requestId ?? '';
    const row = rows?.find((r) => r.id === reqId);
    const last = cur?.lastChefText ?? '';
    return {
      projectId: p.id, file: f.shown, external: f.external, rows, raw: raw.slice(0, 60000),
      current: cur ? { id: reqId, title: row?.title ?? cur.mission.title, step: row?.step ?? 'Questions', missionId: cur.mission.id, working: cur.mission.status === 'working' } : null,
      questions: cur ? questionCount(last) : 0,
      tests: (rows ?? []).filter((r) => /ton test/i.test(r.step) && !/termin/i.test(r.state)).length,
      toValidate: cur && cur.mission.status !== 'working' ? (/À valider\s*:\s*(.+)$/im.exec(last)?.[1] ?? '') : '',
      missions: Object.fromEntries(this.state.missions.filter((m) => m.projectId === p.id && m.requestId).sort((a, b) => a.createdAt - b.createdAt)
        .map((m) => [m.requestId!, { missionId: m.id, working: m.status === 'working', ...(m.usage ? { tokens: tokensOf(totalUsage(m.usage)) } : {}) }])),
      requests: this.state.missions.filter((m) => m.projectId === p.id).sort((a, b) => b.createdAt - a.createdAt).map((m) => {
        const t = m.usage ? totalUsage(m.usage) : null;
        const all = t ? tokensOf(t) : 0;
        const top = m.usage ? Object.values(m.usage.byAgent).sort((a, b) => b.tokens - a.tokens)[0] : undefined;
        return {
          missionId: m.id, id: m.requestId ?? '', title: m.title, at: m.createdAt, status: m.status,
          step: (m.requestId && rows?.find((r) => r.id === m.requestId)?.step) || '',
          tokens: all, cacheReadPct: all && t ? Math.round((t.cacheRead / all) * 100) : 0, top: top ? { name: top.name, tokens: top.tokens } : null,
        };
      }),
    };
  }

  /** Lance une demande du carnet (« À faire ») : on retrouve son texte complet. */
  async carnetLaunch(projectId: string, id: string) {
    const p = this.project(projectId);
    if (!p) throw new Error('Ce projet n’existe plus.');
    const own = this.carnetFile({ ...p, backlogFile: '' });
    const raw = await readFile(own.abs, 'utf8').catch(() => '');
    const row = parseBacklog(raw)?.find((r) => r.id === id);
    if (!row) throw new Error('Demande introuvable dans le carnet.');
    const text = row.title.includes(' :: ') ? row.title.split(' :: ').slice(1).join(' :: ') : row.title;
    await writeFile(own.abs, setRow(raw, id, { state: 'Lancée', wait: '—' }));
    await this.start(text, { projectId, requestId: id });
  }

  /** Prépare une demande dans un projet : numéro, branche, hook, arbre sale, carte, consignes. */
  /** Le numéro de la prochaine demande d'un projet (D-001…), d'après son carnet et celui du bureau. */
  private async nextRequestId(p: ProjectInfo): Promise<string> {
    const f = this.carnetFile(p);
    const raw = await readFile(f.abs, 'utf8').catch(() => '');
    const own = await readFile(this.carnetFile({ ...p, backlogFile: '' }).abs, 'utf8').catch(() => '');
    const used = this.state.missions.filter((m) => m.projectId === p.id && m.requestId).map((m) => ({ id: m.requestId! }) as BacklogRow);
    return nextId([...(parseBacklog(raw) ?? []), ...(parseBacklog(own) ?? []), ...used]);
  }

  private async prepareProject(p: ProjectInfo, m: MissionInfo, requestId: string): Promise<ProjectBrief & { notes: string[] }> {
    const notes: string[] = [];
    await mkdir(projectHome(this.dir, p), { recursive: true });
    // la ligne de la demande dans le carnet du bureau
    const f = this.carnetFile(p);
    const own = this.carnetFile({ ...p, backlogFile: '' });
    const ownRaw = await readFile(own.abs, 'utf8').catch(() => EMPTY_BACKLOG(p.name));
    const known = parseBacklog(ownRaw)?.some((r) => r.id === requestId);
    if (!f.external) await writeFile(own.abs, known ? setRow(ownRaw, requestId, { state: 'En cours', wait: '—' }) : addRow(ownRaw, { id: requestId, title: m.title, step: 'Questions', state: 'En cours', wait: '—' }));
    const isGit = (await git(p.path, ['rev-parse', '--is-inside-work-tree'])).out === 'true';
    // le nom de branche donné dans la demande (s'il n'est pas interdit), sinon le nom automatique
    const asked = branchFromRequest(m.prompt, p.forbidden, p.base);
    const branch = isGit && p.access !== 'read' ? asked ?? `bureau/${requestId.toLowerCase()}-${slug(m.title)}` : '';
    m.branch = branch || undefined;
    if (branch && !asked) m.branchAuto = true;
    let dirty: string | null = null;
    if (isGit) {
      dirty = await dirtyTree(p.path);
      if (p.access !== 'read') {
        const hook = await ensureCommitHook(p.path);
        if (hook === 'installed') notes.push('Hook commit-msg installé dans le dépôt : il retire les signatures d’IA.');
        else if (hook === 'skipped') notes.push('Le dépôt a son propre dossier de hooks : le bureau vérifiera les messages avant chaque push.');
        const prep = await prepareBranch(p.path, p.base, branch, !!dirty);
        notes.push(prep.note);
      }
      if (dirty) notes.push('Le dépôt a des modifications non commitées : Max ne jette rien et te propose une branche de sauvegarde.');
    }
    const brief = await this.projectBrief(p, m, branch, requestId, dirty);
    if (p.serena && !brief.serena) notes.push('Serena est coché, mais uv n’est pas installé : cette demande se fait sans Serena.');
    if (brief.serena) notes.push(`Serena ${SERENA_VERSION} (expérimental) : l’équipe lit le code par symbole, en lecture seule.`);
    return { ...brief, notes };
  }

  private async projectBrief(p: ProjectInfo, m: MissionInfo, branch: string, requestId: string, dirty: string | null): Promise<ProjectBrief> {
    const mapPath = path.join(projectHome(this.dir, p), 'carte.md');
    const ctx = await mapContext(p.path, mapPath);
    const f = this.carnetFile(p);
    // Serena : seulement si la fiche le demande et que uv est là ; son dossier .serena/ reste hors des commits
    const serena = p.serena === true && !!(await findUvx());
    if (serena) await excludeSerenaDir(p.path).catch(() => false);
    return {
      serena,
      name: p.name, access: p.access, base: p.base, branch, forbidden: p.forbidden,
      commands: p.commands.filter((c) => c.confirmed).map((c) => ({ name: c.name, cmd: c.cmd })),
      readFirst: p.readFirst, map: ctx.map, mapCommit: ctx.commit, diffSince: ctx.diff,
      backlog: f.external ? p.backlogFile : f.abs, backlogExternal: f.external, dirty, mapPath,
      deliverDir: m.folder, requestId: requestId || 'D-?', homeDir: projectHome(this.dir, p), lastRequest: await this.lastRequest(p, m),
    };
  }

  /** La dernière demande du projet avant celle-ci (rangée dans Projets/<projet>/demandes/), et son rapport s'il est court. */
  private async lastRequest(p: ProjectInfo, m: MissionInfo): Promise<{ folder: string; report: string | null } | null> {
    const home = path.join(projectHome(this.dir, p), 'demandes');
    const prev = this.state.missions
      .filter((x) => x.projectId === p.id && x.id !== m.id && x.createdAt <= m.createdAt && x.folder.startsWith(home + path.sep))
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!prev) return null;
    const report = await readFile(path.join(prev.folder, 'rapport.md'), 'utf8').catch(() => null);
    return { folder: path.relative(home, prev.folder), report: report ? report.trim().slice(0, 1500) : null };
  }

  // ── Les commandes du bureau ──
  stop() {
    const cur = this.current;
    if (!cur || cur.mission.status !== 'working') return;
    cur.stopAsked = true;
    if (cur.live?.proc.alive) cur.live.proc.interrupt();
    else this.finish(cur, false, cur.lastChefText, 0, true);
  }

  answer(requestId: string, allow: boolean, scope?: 'once' | 'request') {
    if (this.settleAsk(requestId, allow ? (scope === 'request' ? 'request' : 'once') : 'no')) return;
    const cur = this.current;
    const l = cur?.live;
    if (!cur || !l || !l.norm.hasRequest(requestId)) return;
    l.proc.answerPermission(requestId, allow, l.norm.inputOf(requestId));
    l.norm.forgetRequest(requestId);
    this.record(cur, { k: 'ask_done', requestId, allow });
  }

  /** On range la mission (fin de journée) : le bureau est prêt pour la suivante. */
  close() {
    const cur = this.current;
    if (!cur) return;
    // une demande de projet rangée avant la fin : « En pause » dans le carnet du bureau (Max la reprendra plus tard)
    const proj = cur.mission.projectId ? this.project(cur.mission.projectId) : null;
    if (proj && !proj.backlogFile && cur.brief?.requestId) {
      const f = this.carnetFile(proj);
      const raw = existsSync(f.abs) ? readFileSync(f.abs, 'utf8') : '';
      const row = parseBacklog(raw)?.find((r) => r.id === cur.brief!.requestId);
      if (row && /en cours/i.test(row.state)) writeFileSync(f.abs, setRow(raw, row.id, { state: 'En pause' }));
    }
    if (cur.mission.status === 'working') { cur.stopAsked = true; this.finish(cur, false, cur.lastChefText, 0, true); }
    if (cur.idleTimer) clearTimeout(cur.idleTimer);
    for (const t of cur.fileTimers.values()) clearTimeout(t);
    cur.watcher?.close();
    if (cur.live) { cur.live.stopping = true; cur.live.proc.stop(); }
    this.current = null;
    this.broadcast({ t: 'closed', missionId: cur.mission.id });
    this.save();
  }

  /** Le chemin d'un fichier de la mission (refusé s'il sort du dossier). */
  private inside(missionId: string, file?: string) {
    const m = this.mission(missionId);
    if (!m) throw new Error('Cette mission n’existe plus.');
    if (!file) return { m, target: m.folder };
    const target = path.resolve(m.folder, file);
    if (!target.startsWith(m.folder + path.sep) || !existsSync(target)) throw new Error('Ce fichier n’est pas dans le dossier de la mission.');
    return { m, target };
  }

  /** Les notes internes d'une demande (interne/), les plus récentes d'abord (1 000 au plus). */
  async internalFiles(missionId: string): Promise<FileInfo[]> {
    const { m } = this.inside(missionId);
    const root = path.join(m.folder, 'interne');
    const out: FileInfo[] = [];
    const walk = async (dir: string, depth: number) => {
      if (depth > 4 || out.length >= 1000) return;
      const items = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const it of items) {
        if (it.name.startsWith('.')) continue;
        const abs = path.join(dir, it.name);
        if (it.isDirectory()) await walk(abs, depth + 1);
        else if (it.isFile()) {
          const st = await stat(abs).catch(() => null);
          if (!st) continue;
          const rel = path.relative(m.folder, abs).split(path.sep).join('/');
          out.push({ path: rel, name: it.name, ext: path.extname(it.name).slice(1).toLowerCase(), size: st.size, at: st.mtimeMs, by: 'chef' });
          if (out.length >= 1000) return;
        }
      }
    };
    await walk(root, 0);
    return out.sort((a, b) => b.at - a.at);
  }

  /** Ouvre le dossier de la mission (ou un de ses fichiers) avec l'appli par défaut. */
  open(missionId: string, file?: string) {
    const { target } = this.inside(missionId, file);
    openPath(target);
  }

  /** Ouvre le dossier du bureau, ou son règlement (dans l'éditeur de texte par défaut). */
  openRoot(rules: boolean) {
    const target = rules ? path.join(this.dir, RULES_FILE) : this.dir;
    if (rules && !existsSync(target)) writeFileSync(target, RULES_TEMPLATE);
    openPath(target, { textEditor: rules });
  }

  /** Le texte d'un rendu (rapport, CSV…), pour le lire dans le bureau. */
  async readText(missionId: string, file: string, version?: string) {
    let { target } = this.inside(missionId, file);
    if (version) {
      if (!/^\d+__[\w-]*(\.[\w-]+)?$/.test(version)) throw new Error('Version inconnue.');
      target = path.join(this.verDir, missionId, versionDirName(file), version);
      if (!existsSync(target)) throw new Error('Cette version n’existe plus.');
    }
    const st = await stat(target);
    const max = 400_000;
    const buf = await readFile(target);
    return { text: buf.subarray(0, max).toString('utf8'), truncated: st.size > max };
  }

  /** L'enregistrement d'une mission, pour la rejouer (pratique pour filmer sans relancer l'équipe). */
  async replay(missionId: string): Promise<{ mission: MissionInfo; log: Logged[] }> {
    const m = this.mission(missionId);
    if (!m) throw new Error('Cette mission n’existe plus.');
    const raw = await readFile(path.join(this.recDir, `${m.id}.jsonl`), 'utf8').catch(() => '');
    const log: Logged[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try { log.push(JSON.parse(line) as Logged); } catch { /* ligne coupée */ }
    }
    if (!log.length) throw new Error('Cette mission n’a pas été enregistrée.');
    return { mission: m, log };
  }

  /** Sauvegarde groupée (au plus une fois par seconde), écrite d'un coup pour ne jamais laisser un fichier à moitié écrit. */
  save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(async () => {
      this.saveTimer = null;
      try {
        const tmp = this.stateFile + '.tmp';
        await writeFile(tmp, JSON.stringify(this.state));
        await rename(tmp, this.stateFile);
      } catch (e) {
        console.error('  ⚠  Sauvegarde du bureau impossible :', e instanceof Error ? e.message : e);
      }
    }, 1000);
  }

  /** Le pont s'arrête : tout le monde s'arrête tout de suite, et on sauvegarde. */
  shutdown() {
    const cur = this.current;
    if (cur) {
      if (cur.mission.status === 'working') { cur.mission.status = 'stopped'; cur.mission.endedAt = Date.now(); if (cur.busySince) cur.mission.workMs += Date.now() - cur.busySince; }
      cur.watcher?.close();
      if (cur.live) { cur.live.stopping = true; cur.live.proc.kill(); }
    }
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    try {
      const tmp = this.stateFile + '.tmp';
      writeFileSync(tmp, JSON.stringify(this.state));
      renameSync(tmp, this.stateFile);
    } catch { /* tant pis : l'état de la dernière sauvegarde reste */ }
  }
}
