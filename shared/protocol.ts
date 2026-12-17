// Le contrat entre le bureau (navigateur) et le pont (serveur Node qui pilote Claude Code).
// Tout passe par une seule connexion WebSocket, en JSON. Syntaxe « effaçable » uniquement :
// ce fichier est lu tel quel par Node (sans compilation) et par Vite.

/**
 * Les pôles du bureau. « chef » = Max, l'agent principal, celui à qui tu parles.
 * (Les anciennes missions peuvent contenir « analyse » : il est rangé dans Recherche, voir normRole.)
 */
export type Role = 'chef' | 'recherche' | 'design' | 'code' | 'relecture' | 'redaction' | 'communication' | 'renfort';

/** Les sept pôles qu'on règle (le renfort, c'est un agent inconnu du bureau). */
export type Pole = Exclude<Role, 'renfort'>;

/** Ce que fait un agent à un instant : sert à l'animation, à l'icône et à la bulle. */
export type ActKind = 'search' | 'web' | 'read' | 'write' | 'edit' | 'bash' | 'plan' | 'skill' | 'mcp' | 'other';

export interface PlanItem { text: string; status: 'pending' | 'in_progress' | 'completed' }

/** Un fichier produit par l'équipe, dans le dossier de la mission. */
export interface FileInfo { path: string; name: string; ext: string; size: number; at: number; by: string }

export interface MissionStats { agents: number; searches: number; pages: number; reads: number; writes: number; commands: number }

export type MissionStatus = 'working' | 'done' | 'stopped' | 'error';

export interface MissionInfo {
  id: string;
  title: string;
  prompt: string;
  /** le dossier de la mission, sur ton ordinateur */
  folder: string;
  createdAt: number;
  endedAt?: number;
  /** temps de travail cumulé (toutes les reprises comprises) */
  workMs: number;
  status: MissionStatus;
  sessionId?: string;
  model?: string;
  stats: MissionStats;
  files: FileInfo[];
  /** le dernier message du chef, une fois la mission rendue */
  final?: string;
  /** « Ignorer le garde-fou pour cette demande » (avec confirmation) */
  bypass?: boolean;
  /** le projet (dossier existant) sur lequel travaille la demande */
  projectId?: string;
  /** la branche de travail de la demande (bureau/…) */
  branch?: string;
  /** le numéro de la demande dans le carnet du projet (D-001…) */
  requestId?: string;
  /** « Nouvelle demande avec le contexte » : la demande dont elle reprend le contexte */
  contextFrom?: string;
  /** la branche a été nommée par le bureau (bureau/d-xxx-…) et non par la demande */
  branchAuto?: boolean;
  /** la branche automatique, restée sans commit, a été supprimée en local (recréée si la demande reprend) */
  branchGone?: boolean;
  /** la taille de la séance de Max (jetons de contexte du dernier échange) et l'heure de sa dernière activité */
  contextTokens?: number;
  lastActiveAt?: number;
  /** la consommation de la demande (Max et tous ses agents, toutes les séances), d'après l'usage du flux */
  usage?: MissionUsage;
}

/** Des jetons, comme Claude Code les compte : entrée, sortie, écriture et relecture du cache. */
export interface TokenCount { input: number; output: number; cacheWrite: number; cacheRead: number }

/** La consommation d'une demande : par modèle, et par agent (« chef » ou l'identifiant de l'agent). */
export interface MissionUsage {
  byModel: Record<string, TokenCount>;
  byAgent: Record<string, { name: string; tokens: number; context: number; maxContext: number }>;
}

/**
 * Ce qui se passe dans le bureau. `who` vaut « chef » ou l'identifiant d'un agent de l'équipe
 * (l'identifiant de l'appel Agent qui l'a fait venir).
 */
/**
 * Pourquoi un agent est « bloqué » : il attend ta permission, une commande tourne depuis longtemps, son processus est
 * arrêté, la pause mémoire, des services injoignables, ou (en dernier recours) aucune action depuis le délai réglé.
 */
export type BlockCause = 'permission' | 'command' | 'process' | 'memory' | 'services' | 'idle';

/** La mémoire de l'ordinateur (Linux, WSL) : part utilisée en % (null si illisible), seuil réglé, pause en cours. */
export interface MemInfo { pct: number | null; cap: number; paused: boolean; since?: number }

/**
 * Une ligne de conversation.jsonl (dossier de la demande) : un message complet de toi, de Max ou du bureau, son canal
 * (bureau ou Telegram), ou le début d'une nouvelle séance de Max (kind: 'session'). images : les pièces jointes.
 */
/** Une image jointe, réduite par le navigateur (1 568 px au plus, JPEG ou PNG, sans métadonnées), en base64. */
export interface ImageOut { type: 'image/jpeg' | 'image/png'; data: string; caption?: string; name?: string }

export interface ConvLine { at: number; who: 'toi' | 'max' | 'bureau'; via: 'bureau' | 'telegram'; text: string; kind?: 'session'; images?: string[] }

export type OfficeEvent =
  | { k: 'start'; text: string }
  | { k: 'init'; model: string; auth: string }
  | { k: 'think'; who: string }
  | { k: 'typing'; who: string; text: string }
  | { k: 'say'; who: string; text: string }
  | { k: 'plan'; items: PlanItem[] }
  | { k: 'hire'; id: string; role: Role; type: string; name: string; task: string; prompt: string }
  | { k: 'act'; who: string; id: string; kind: ActKind; tool: string; label: string; detail: string }
  | { k: 'act_done'; who: string; id: string; ok: boolean }
  /** le rapport qu'un agent rend au chef */
  | { k: 'report'; who: string; text: string }
  /**
   * un agent a fini son travail et quitte son poste ; end : il n'a pas planté, il a été mis en pause par le garde-fou
   * (pause café) ou interrompu (bureau redémarré, demande arrêtée)
   */
  | { k: 'leave'; who: string; ok: boolean; tokens: number; tools: number; ms: number; end?: 'paused' | 'interrupted' | 'memory' }
  /** une vérification avant merge lancée par le bureau (tests, build…) : en cours, verte, ou rouge avec la raison */
  | { k: 'check'; name: string; cmd: string; state: 'running' | 'ok' | 'fail'; reason?: string }
  /** Max a confié à nouveau la tâche d'un agent arrêté (pause, plantage, interruption) à un autre agent */
  | { k: 'replaced'; who: string; by: string; byName: string }
  /** un échange avec le modèle : ses jetons (context = la taille du contexte relu à cet échange) */
  | { k: 'usage'; who: string; model: string; input: number; output: number; cacheWrite: number; cacheRead: number }
  | { k: 'file'; file: FileInfo; isNew: boolean }
  /** full = la bulle montre l'action en entier (sinon, on répond dans le panneau, où tout est affiché) */
  | { k: 'ask'; who: string; requestId: string; tool: string; label: string; detail: string; full: boolean; scoped?: boolean }
  | { k: 'ask_done'; requestId: string; allow: boolean; cancelled?: boolean }
  | { k: 'end'; ok: boolean; text: string; ms: number; stopped?: boolean }
  /** une note du bureau dans le journal d'un agent (un appel refusé par le garde-fou, une relance…) */
  | { k: 'note'; who: string; text: string; level: 'info' | 'warn' | 'error' }
  /** un changement d'état noté par le bureau (bloqué, planté, en attente d'une place, pause café…) */
  /**
   * l'état noté par le bureau ; pour « bloqué » : cause (pourquoi), since (depuis quand, ms), detail (la commande…)
   */
  | { k: 'state'; who: string; state: AgentState; reason?: string; cause?: BlockCause; since?: number; detail?: string }
  /** le modèle et la puissance d'un agent ; « from » = une bascule (le quota de l'autre modèle est plein) */
  | { k: 'model'; who: string; model: string; effort: string; from?: string; reason?: string }
  | { k: 'error'; message: string };

/**
 * L'état d'un agent, pour sa pastille : il travaille, attend ta réponse (ou une place libre), fait la pause café,
 * est bloqué (rien depuis longtemps), a planté, ou a fini.
 */
export type AgentState = 'working' | 'waiting' | 'queued' | 'pause' | 'blocked' | 'crashed' | 'done' | 'interrupted';

/** Un événement daté, tel qu'il est enregistré. */
export interface Logged { at: number; ev: OfficeEvent }

export interface ClaudeInfo { found: boolean; version?: string; path?: string }

/** Une version enregistrée d'un fichier rendu (à chaque modification par l'équipe). */
export interface VersionInfo { id: string; at: number; size: number; by: string }

/** Une ligne de l'historique d'un agent : l'heure, le type, le détail, le modèle. */
/** full : la ligne entière, quand detail a été coupé (« … ») */
export interface HistLine { at: number; type: 'action' | 'erreur' | 'état' | 'modèle' | 'mission' | 'rapport' | 'message' | 'note'; detail: string; full?: string; model?: string }

/** Un passage d'un agent au bureau, dans l'historique sur disque (fenêtre 👥). */
export interface HistEntry {
  missionId: string;
  missionTitle: string;
  projectId?: string;
  id: string;
  name: string;
  role: Role;
  task: string;
  prompt?: string;
  at: number;
  endAt?: number;
  /** interrupted : le bureau a été coupé pendant qu'il travaillait ; paused : mis en pause par le garde-fou */
  status: 'working' | 'done' | 'crashed' | 'interrupted' | 'paused';
  /** sa tâche a été reprise par un autre agent (son identifiant et son nom) */
  replacedBy?: { id: string; name: string };
  model?: string;
  effort?: string;
  switched?: string;
  tokens?: number;
  ms?: number;
  report?: string;
}

/** Un passage d'un agent au bureau (pour l'historique de l'équipe). */
export interface TeamEntry {
  missionId: string;
  missionTitle: string;
  at: number;
  id: string;
  name: string;
  role: Role;
  task: string;
  status: 'working' | 'done' | 'failed';
  tools: number;
  tokens: number;
  ms: number;
  report: string;
}

export type { Settings } from './settings.ts';
import type { Settings } from './settings.ts';

/** L'énergie de l'abonnement : part utilisée (0-1) de la fenêtre de 5 h et de celle de la semaine, et leur recharge (secondes). */
export interface Quota {
  fiveHour: number; resetsAt: number | null; sevenDay?: number; sevenDayResetsAt?: number | null;
  /** les limites propres à un modèle (rateLimitType seven_day_opus, seven_day_sonnet…), quand Claude Code les donne */
  models?: Record<string, { used: number; resetsAt: number | null }>;
}

/** Un projet : un dossier existant (souvent un dépôt git) dans lequel l'équipe travaille. */
/** Un service du projet à vérifier : Redis (PING), Postgres (SSLRequest) ou une simple connexion TCP. */
export interface ServiceCheck { name: string; host: string; port: number; type: 'postgres' | 'redis' | 'tcp' }

export interface ProjectInfo {
  id: string;
  name: string;
  /** le dossier du projet, sur ton ordinateur */
  path: string;
  /** read = lecture seule ; branch = code sur une branche (commits locaux) ; push = code + push */
  access: 'read' | 'branch' | 'push';
  /** la branche de base (dev si elle existe, sinon main) */
  base: string;
  /** les branches où l'équipe ne commite, ne pousse et ne merge jamais */
  forbidden: string[];
  /** les commandes du projet (lint, typage, tests, build, merge), détectées puis confirmées */
  commands: { name: string; cmd: string; confirmed: boolean }[];
  /** ce que Max lit avant chaque demande (des fichiers, jamais un dossier entier) */
  readFirst: string[];
  /** calculé : les entrées de readFirst qui sont des dossiers (« Liste trop large, coûteux ») */
  readFirstWide?: string[];
  /** le carnet : '' = celui du bureau (Projets/<projet>/carnet.md), sinon un fichier du dépôt (son backlog) */
  backlogFile: string;
  createdAt: number;
  /** calculé à chaque envoi : */
  isGit?: boolean;
  branches?: string[];
  author?: string;
  hookOk?: boolean;
  map?: { commit: string; at: number } | null;
  /** enchaîner les demandes du carnet (activé si absent) */
  chain?: boolean;
  /** Serena (expérimental) : la lecture du code par symbole, pour les demandes de ce projet (désactivé si absent) */
  serena?: boolean;
  /** calculé : uv est installé (sinon Serena ne peut pas être lancé) */
  serenaUv?: boolean;
  /** durée maximale des vérifications avant merge, en minutes (tests : 20, le reste : 10 si absent) */
  checkMinutes?: { tests: number; other: number };
  /** les services à vérifier (base, cache…) avant de lancer l'équipe et les vérifications */
  services?: ServiceCheck[];
  /** la commande qui relance les services (bouton « Relancer les services » ; le clic vaut permission) */
  restartCmd?: string;
  busy?: boolean;
  missionId?: string;
}

/** Une ligne du carnet de Max. */
export interface BacklogRow { id: string; title: string; step: string; state: string; wait: string }

/** Une demande du projet suivie par le bureau (liste du Carnet), avec sa consommation. */
export interface CarnetRequest {
  missionId: string;
  /** le numéro de la demande (D-001…), ou '' pour une ancienne demande sans numéro */
  id: string;
  title: string;
  at: number;
  /** l'étape lue dans le carnet (si la demande y est), sinon '' */
  step: string;
  status: MissionStatus;
  /** total des jetons (Max et ses agents, toutes les séances) */
  tokens: number;
  /** la part de relecture de contexte, en % */
  cacheReadPct: number;
  /** l'agent le plus coûteux : son nom et ses jetons */
  top: { name: string; tokens: number } | null;
}

/** Le carnet d'un projet, tel que l'écran « Carnet » l'affiche. */
export interface CarnetInfo {
  projectId: string;
  /** le fichier, tel qu'on peut l'afficher (relatif au dépôt, ou dans le dossier du bureau) */
  file: string;
  external: boolean;
  /** null = pas de tableau lisible (on montre le texte tel quel) */
  rows: BacklogRow[] | null;
  raw: string;
  /** la demande en cours sur ce projet */
  current: { id: string; title: string; step: string; missionId: string; working: boolean } | null;
  /** « Max a N questions » (dans son dernier message) */
  questions: number;
  /** les sessions de test qui t'attendent */
  tests: number;
  /** la dernière chose que Max demande de valider */
  toValidate: string;
  /** les demandes passées du carnet (N° → mission), pour « Rejouer » et « Reprendre » */
  missions: Record<string, { missionId: string; working: boolean; tokens?: number }>;
  /** toutes les demandes du projet suivies par le bureau, de la plus récente à la plus ancienne */
  requests: CarnetRequest[];
}

/** La pause café en cours : quelle demande, et quand elle reprend (ms). */
export interface PauseInfo { missionId: string; resumeAt: number }

/** « Actualiser » : une mesure est en cours, et le bouton se réactive à « until » (ms). */
export interface RefreshInfo { busy: boolean; until: number }

/** Reprendre cette séance renverrait beaucoup de jetons : le bureau demande d'abord (texte = le message gardé). */
export interface ResumeWarn { missionId: string; title: string; tokens: number; text?: string }

/** Telegram : relié ou pas (le jeton et le chat ne quittent jamais le serveur). */
export interface TelegramStatus { linked: boolean; step: 'none' | 'token' | 'start' | 'test' | 'linked'; botName?: string; error?: string }

// ── Navigateur → serveur ──
export type ClientMsg =
  | { t: 'start'; prompt: string; bypass?: boolean; projectId?: string; contextFrom?: string; images?: ImageOut[] }
  /** rouvrir la séance d'une mission terminée (« Reprendre ») */
  | { t: 'resume'; missionId: string }
  /** la conversation complète d'une demande (panneau « Conversation ») */
  | { t: 'conversation'; missionId: string }
  /** les notes internes (interne/) d'une demande, sur demande (elles ne sont pas suivies comme des rendus) */
  | { t: 'internal_files'; missionId: string }
  /** « Relancer les services » : la commande de relance du projet (le clic vaut permission), puis une nouvelle vérification */
  | { t: 'services_restart'; projectId: string }
  | { t: 'say'; text: string; images?: ImageOut[] }
  | { t: 'stop' }
  /** scope : « Oui pour cette demande » (les permissions demandées par le bureau) */
  | { t: 'answer'; requestId: string; allow: boolean; scope?: 'once' | 'request' }
  | { t: 'new' }
  | { t: 'open'; missionId: string; file?: string }
  /** ouvre le dossier du bureau (ou son règlement) */
  | { t: 'open_root'; rules?: boolean }
  | { t: 'read'; missionId: string; file: string; version?: string }
  | { t: 'versions'; missionId: string; file: string }
  | { t: 'team_history' }
  | { t: 'replay'; missionId: string }
  | { t: 'settings'; settings: Partial<Settings> }
  /** le journal d'un agent (sa fiche), et une page de l'historique de l'équipe (👥) */
  /** le journal d'un agent : les « limit » derniers événements (200 par défaut) */
  | { t: 'agent_log'; missionId: string; who: string; limit?: number }
  | { t: 'history_search'; q: string; page: number }
  /** les projets, le choix d'un dossier, le carnet */
  | { t: 'projects' }
  | { t: 'project_add'; path: string }
  | { t: 'project_update'; id: string; patch: Partial<ProjectInfo> }
  | { t: 'project_remove'; id: string }
  | { t: 'browse'; path: string }
  | { t: 'carnet'; projectId: string }
  | { t: 'carnet_add'; projectId: string; text: string }
  | { t: 'carnet_launch'; projectId: string; id: string }
  | { t: 'map_update'; projectId: string }
  /** les boutons « Valider » et « Modifier » (cahier des charges, plan, maquette) */
  | { t: 'validate'; ok: boolean; text?: string }
  /** Telegram : le token (étape 2), le message de test (étape 4), délier */
  | { t: 'tg_token'; token: string }
  | { t: 'tg_test' }
  | { t: 'tg_unlink' }
  /** relancer un agent planté (bouton « Relancer » de sa fiche) */
  | { t: 'relaunch'; who: string }
  /** « Actualiser » : mesurer tout de suite la consommation réelle (et lever la pause si on est sous le plafond) */
  | { t: 'refresh_quota' }
  /** la réponse à l'avertissement avant une reprise coûteuse */
  /** text : ton message, tel que tu l'as relu et peut-être modifié dans la fenêtre */
  | { t: 'resume_choice'; missionId: string; choice: 'summary' | 'force'; text?: string };

// ── Serveur → navigateur ──
export type ServerMsg =
  | { t: 'hello'; memory?: MemInfo; services?: { projectId: string; name: string; down: string[]; canRestart: boolean }[]; claude: ClaudeInfo; dir: string; settings: Settings; quota: Quota | null; missions: MissionInfo[]; current: { mission: MissionInfo; log: Logged[] } | null; build?: string; pause: PauseInfo | null; projects: ProjectInfo[]; refresh?: RefreshInfo }
  | { t: 'pause'; pause: PauseInfo | null }
  | { t: 'refresh'; refresh: RefreshInfo }
  | { t: 'resume_warn'; warn: ResumeWarn }
  | { t: 'mission'; mission: MissionInfo }
  | { t: 'ev'; missionId: string; at: number; ev: OfficeEvent }
  | { t: 'closed'; missionId: string }
  | { t: 'replay'; mission: MissionInfo; log: Logged[] }
  | { t: 'file_text'; missionId: string; file: string; text: string; truncated: boolean; version?: string }
  | { t: 'versions'; missionId: string; file: string; list: VersionInfo[] }
  | { t: 'team_history'; entries: TeamEntry[] }
  | { t: 'quota'; quota: Quota }
  /** la mémoire de l'ordinateur : part utilisée (%), seuil de la pause, pause mémoire en cours */
  | { t: 'memory'; memory: MemInfo }
  /** since : l'historique ne commence qu'à cette date (demande plus ancienne que conversation.jsonl) */
  | { t: 'conversation'; missionId: string; lines: ConvLine[]; since?: number; rebuilt?: boolean }
  | { t: 'internal_files'; missionId: string; files: FileInfo[] }
  /** les services injoignables d'un projet (vide : tout répond) ; restarting : la relance est en cours */
  | { t: 'services'; projectId: string; name: string; down: string[]; canRestart: boolean; restarting?: boolean }
  | { t: 'settings'; settings: Settings }
  | { t: 'telegram'; status: TelegramStatus }
  /** total : le nombre d'événements du journal ; error : il n'a pas pu être lu */
  | { t: 'agent_log'; missionId: string; who: string; entry: HistEntry | null; lines: HistLine[]; total?: number; error?: string }
  | { t: 'history_page'; q: string; page: number; total: number; entries: HistEntry[] }
  | { t: 'projects'; list: ProjectInfo[] }
  | { t: 'browse'; path: string; parent: string | null; dirs: string[] }
  | { t: 'carnet'; carnet: CarnetInfo }
  | { t: 'toast'; kind: 'info' | 'error'; text: string }
  /** la séance d'une mission n'est plus reprenable : le bureau propose une nouvelle demande avec son contexte */
  | { t: 'resume_failed'; missionId: string; title: string; reason: string };
