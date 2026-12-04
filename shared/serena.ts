// Serena (github.com/oraios/serena) : un serveur MCP qui donne à l'équipe des outils de navigation dans le code
// (aperçu des symboles d'un fichier, recherche d'un symbole, ses références, recherche de motif) au lieu de lire
// des fichiers entiers. Expérimental, réglé projet par projet, en lecture seule.
// Fonctions pures : testées dans test/serena.test.ts.

/** La version épinglée (un tag publié, jamais main). */
export const SERENA_VERSION = 'v2.1.0';

/** Le nom du serveur dans --mcp-config : ses outils s'appellent mcp__serena__<outil>. */
export const SERENA_SERVER = 'serena';

/** Les seuls outils de Serena permis : la lecture. */
export const SERENA_READ = ['get_symbols_overview', 'find_symbol', 'find_referencing_symbols', 'search_for_pattern'] as const;

/** Tous les autres outils de Serena (v2.1.0, « serena tools list -a ») : écriture, shell, mémoire, configuration. */
export const SERENA_OTHERS = [
  'activate_project', 'create_text_file', 'delete_lines', 'delete_memory', 'edit_memory', 'execute_shell_command',
  'find_declaration', 'find_file', 'find_implementations', 'get_current_config', 'get_diagnostics_for_file',
  'get_diagnostics_for_symbol', 'initial_instructions', 'insert_after_symbol', 'insert_at_line', 'insert_before_symbol',
  'jet_brains_debug', 'jet_brains_find_declaration', 'jet_brains_find_implementations', 'jet_brains_find_referencing_symbols',
  'jet_brains_find_symbol', 'jet_brains_get_symbols_overview', 'jet_brains_inline_symbol', 'jet_brains_list_inspections',
  'jet_brains_move', 'jet_brains_rename', 'jet_brains_run_inspections', 'jet_brains_safe_delete', 'jet_brains_type_hierarchy',
  'list_dir', 'list_memories', 'list_queryable_projects', 'onboarding', 'open_dashboard', 'query_project', 'read_file',
  'read_memory', 'remove_project', 'rename_memory', 'rename_symbol', 'replace_content', 'replace_in_files', 'replace_lines',
  'replace_symbol_body', 'restart_language_server', 'safe_delete_symbol', 'serena_info', 'serena_repl', 'write_memory',
] as const;

const mcp = (t: string) => `mcp__${SERENA_SERVER}__${t}`;

/** Les outils permis, sous leur nom Claude Code. */
export const SERENA_ALLOWED: string[] = SERENA_READ.map(mcp);

/** Les outils refusés à Claude Code (--disallowedTools) : tout le reste de Serena. */
export const SERENA_DENIED: string[] = SERENA_OTHERS.map(mcp);

/** Un appel d'outil de Serena ? */
export const isSerenaTool = (tool: string) => tool.startsWith(`mcp__${SERENA_SERVER}__`);

/** Un outil de Serena permis par le bureau ? (tout outil inconnu de Serena est refusé) */
export const serenaToolAllowed = (tool: string) => SERENA_ALLOWED.includes(tool);

/**
 * La commande qui lance Serena pour un projet : la version épinglée, le contexte « ide » (Claude Code lit et
 * modifie lui-même les fichiers ; l'ancien « ide-assistant » est devenu « claude-code », dont les consignes imposent
 * les outils d'écriture de Serena), un outil par opération (et pas le REPL Python, choix par défaut de la v2), les modes « planning » (lecture seule) et « no-memories » (ni mémoire ni
 * onboarding), sans tableau de bord ni fenêtre.
 */
export function serenaCommand(projectDir: string, uvx = 'uvx'): { command: string; args: string[] } {
  return {
    command: uvx,
    args: [
      '--from', `git+https://github.com/oraios/serena@${SERENA_VERSION}`, 'serena', 'start-mcp-server',
      '--context', 'ide', '--agent-interface', 'tools', '--mode', 'planning', '--mode', 'no-memories', '--project', projectDir,
      '--enable-web-dashboard', 'false', '--open-web-dashboard', 'false', '--enable-gui-log-window', 'false',
    ],
  };
}

/** Le JSON de --mcp-config : le seul serveur MCP de la séance. */
export function serenaMcpConfig(projectDir: string, uvx = 'uvx'): string {
  return JSON.stringify({ mcpServers: { [SERENA_SERVER]: { type: 'stdio', ...serenaCommand(projectDir, uvx) } } });
}

/** La consigne ajoutée aux agents qui ont Serena. */
export const SERENA_HINT = `Serena est disponible (outils mcp__serena__, lecture seule) : pour le code, cherche par symbole avant de lire un fichier. get_symbols_overview pour voir ce que contient un fichier, find_symbol (avec include_body seulement pour le corps utile) pour une fonction ou une classe, find_referencing_symbols pour savoir qui l'appelle, search_for_pattern pour un texte. Read seulement ensuite, avec offset et limit. Les autres outils de Serena sont interdits : tu modifies les fichiers avec Write et Edit.`;
