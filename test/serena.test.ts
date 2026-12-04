// Serena (expérimental) : la commande lancée, les outils permis, les consignes, le dossier .serena/ hors des commits.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { isSerenaTool, SERENA_ALLOWED, SERENA_DENIED, SERENA_VERSION, serenaCommand, serenaMcpConfig, serenaToolAllowed } from '../shared/serena.ts';
import { excludeSerenaDir } from '../server/serena.ts';
import { agentsJson, chefPrompt, type ProjectBrief } from '../server/team.ts';
import { defaultSettings } from '../shared/settings.ts';

const root = mkdtempSync(path.join(os.tmpdir(), 'bureau-serena-'));
after(() => rmSync(root, { recursive: true, force: true }));

test('La commande : version épinglée (un tag), contexte ide, outils séparés, lecture seule, sans tableau de bord', () => {
  assert.match(SERENA_VERSION, /^v\d+\.\d+\.\d+$/);
  const c = serenaCommand('/projets/erp');
  assert.equal(c.command, 'uvx');
  const a = c.args;
  const val = (o: string) => a[a.indexOf(o) + 1];
  assert.equal(val('--from'), `git+https://github.com/oraios/serena@${SERENA_VERSION}`);
  assert.deepEqual(a.slice(2, 4), ['serena', 'start-mcp-server']);
  assert.equal(val('--context'), 'ide');
  assert.equal(val('--agent-interface'), 'tools');
  assert.equal(val('--project'), '/projets/erp');
  assert.deepEqual(a.filter((_, i) => a[i - 1] === '--mode'), ['planning', 'no-memories']);
  assert.equal(val('--enable-web-dashboard'), 'false');
  assert.equal(val('--open-web-dashboard'), 'false');
  assert.equal(val('--enable-gui-log-window'), 'false');
  assert.ok(!a.some((x) => /@main\b/.test(x)), 'jamais main');
  const cfg = JSON.parse(serenaMcpConfig('/projets/erp', '/opt/uvx'));
  assert.deepEqual(Object.keys(cfg.mcpServers), ['serena']);
  assert.equal(cfg.mcpServers.serena.command, '/opt/uvx');
  assert.equal(cfg.mcpServers.serena.type, 'stdio');
});

test('Les outils : seulement la lecture ; écriture, shell et mémoire refusés', () => {
  assert.deepEqual(SERENA_ALLOWED, ['mcp__serena__get_symbols_overview', 'mcp__serena__find_symbol', 'mcp__serena__find_referencing_symbols', 'mcp__serena__search_for_pattern']);
  for (const t of SERENA_ALLOWED) assert.ok(!SERENA_DENIED.includes(t));
  for (const t of ['replace_symbol_body', 'replace_content', 'replace_in_files', 'rename_symbol', 'safe_delete_symbol', 'create_text_file', 'insert_after_symbol', 'execute_shell_command', 'serena_repl', 'write_memory', 'read_memory', 'onboarding', 'activate_project']) {
    assert.ok(SERENA_DENIED.includes(`mcp__serena__${t}`), t);
    assert.equal(serenaToolAllowed(`mcp__serena__${t}`), false, t);
  }
  assert.equal(serenaToolAllowed('mcp__serena__find_symbol'), true);
  assert.equal(serenaToolAllowed('mcp__serena__un_outil_inconnu'), false, 'un outil inconnu est refusé');
  assert.equal(isSerenaTool('mcp__serena__find_symbol'), true);
  assert.equal(isSerenaTool('mcp__claude_ai_Gmail__search'), false);
});

test('Les consignes : Code, Relecture et Recherche ont Serena ; Design et Rédaction non ; Max est prévenu', () => {
  const s = defaultSettings();
  const off = JSON.parse(agentsJson(s)) as Record<string, { tools: string[]; prompt: string }>;
  for (const a of Object.values(off)) { assert.ok(!a.tools.some(isSerenaTool)); assert.doesNotMatch(a.prompt, /Serena/); }
  const on = JSON.parse(agentsJson(s, new Set(), true)) as Record<string, { tools: string[]; prompt: string }>;
  for (const t of ['developpeur', 'relecteur', 'chercheur']) {
    assert.deepEqual(on[t].tools.filter(isSerenaTool), SERENA_ALLOWED, t);
    assert.match(on[t].prompt, /cherche par symbole avant de lire un fichier/);
  }
  for (const t of ['designer', 'redacteur']) assert.ok(!on[t].tools.some(isSerenaTool), t);
  const brief: ProjectBrief = { name: 'erp', access: 'read', base: 'dev', branch: '', forbidden: [], commands: [], readFirst: [], map: 'carte', mapCommit: 'abc', diffSince: null, backlog: 'carnet.md', backlogExternal: false, dirty: null, mapPath: '/b/carte.md', deliverDir: '/b/d', requestId: 'D-001', homeDir: '/b' };
  assert.doesNotMatch(chefPrompt('', s, new Set(), brief), /Serena/);
  assert.match(chefPrompt('', s, new Set(), { ...brief, serena: true }), /Serena \(expérimental\) est activé/);
});

test('.serena/ va dans .git/info/exclude (une seule fois), jamais dans le .gitignore', async () => {
  const dir = path.join(root, 'depot');
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  assert.equal(await excludeSerenaDir(dir), true);
  assert.equal(await excludeSerenaDir(dir), true);
  const ex = readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(ex.split('\n').filter((l) => l === '.serena/').length, 1);
  assert.throws(() => readFileSync(path.join(dir, '.gitignore')));
  assert.equal(execFileSync('git', ['check-ignore', '.serena/project.yml'], { cwd: dir }).toString().trim(), '.serena/project.yml');
  const plain = path.join(root, 'pas-git');
  mkdirSync(plain);
  assert.equal(await excludeSerenaDir(plain), false);
});
