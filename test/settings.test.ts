// Les préréglages de l'équipe et le repli quand un modèle n'a plus de quota.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cloneTeam, defaultSettings, mergeSettings, migrateTeam, PRESET_TEAMS, presetOf } from '../shared/settings.ts';
import { agentsJson, chefPrompt, poleModel } from '../server/team.ts';

test('Équilibré par défaut, et les valeurs demandées', () => {
  const s = defaultSettings();
  assert.equal(presetOf(s.team), 'equilibre');
  assert.deepEqual(s.team.chef, { model: 'opus', effort: 'high', places: 1, fallback: 'sonnet' });
  assert.deepEqual(s.team.recherche, { model: 'sonnet', effort: 'medium', places: 2, fallback: 'haiku' });
  assert.deepEqual(s.team.code, { model: 'opus', effort: 'xhigh', places: 1, fallback: 'sonnet' });
  assert.equal(s.guard.max5h, 80);
  assert.equal(s.guard.liftDay, 6);
  assert.equal(s.follow.blockedMin, 10);
});

test('Économe et Maximum', () => {
  assert.equal(PRESET_TEAMS.econome.chef.model, 'opus');
  assert.equal(PRESET_TEAMS.econome.code.model, 'sonnet');
  assert.equal(PRESET_TEAMS.econome.code.effort, 'xhigh');
  assert.equal(PRESET_TEAMS.econome.recherche.places, 1);
  for (const p of Object.values(PRESET_TEAMS.maximum)) { assert.equal(p.model, 'fable'); assert.equal(p.fallback, 'opus'); }
  assert.equal(PRESET_TEAMS.maximum.code.effort, 'max');
  assert.equal(PRESET_TEAMS.maximum.relecture.effort, 'max');
  assert.equal(PRESET_TEAMS.maximum.design.effort, 'xhigh');
  assert.equal(PRESET_TEAMS.maximum.recherche.places, 3);
});

test('Une ligne modifiée = Personnalisé', () => {
  const t = cloneTeam(PRESET_TEAMS.equilibre);
  t.design.places = 2;
  assert.equal(presetOf(t), null);
  assert.equal(presetOf(cloneTeam(PRESET_TEAMS.maximum)), 'maximum');
});

test('Réglages venus du navigateur : rien hors des bornes', () => {
  const s = mergeSettings(defaultSettings(), { team: { chef: { places: 3, model: 'gpt' }, code: { places: 9, effort: 'max' } }, guard: { max5h: 83, maxWeek: 95 }, follow: { blockedMin: 7 } });
  assert.equal(s.team.chef.places, 1);
  assert.equal(s.team.chef.model, 'opus');
  assert.equal(s.team.code.places, 1);
  assert.equal(s.team.code.effort, 'max');
  assert.equal(s.guard.max5h, 80);
  assert.equal(s.guard.maxWeek, 95);
  assert.equal(s.follow.blockedMin, 10);
});

test('Repli quand le quota d’un modèle est plein', () => {
  const s = defaultSettings();
  // Fable au pôle Code : seulement si tu le choisis
  s.team.code = { model: 'fable', effort: 'xhigh', places: 1, fallback: 'opus' };
  assert.equal(poleModel(s, 'code', new Set()), 'fable');
  assert.equal(poleModel(s, 'code', new Set(['fable'])), 'opus');
  assert.equal(poleModel(s, 'code', new Set(['fable', 'opus'])), null);
  s.team.redaction.fallback = 'none';
  assert.equal(poleModel(s, 'redaction', new Set(['sonnet'])), null);
  const agents = JSON.parse(agentsJson(s, new Set(['fable'])));
  assert.equal(agents.developpeur.model, 'opus');
  assert.equal(agents.developpeur.effort, 'xhigh');
  assert.deepEqual(agents.relecteur.tools, ['Read', 'Grep', 'Glob', 'Bash', 'Write']);
});

test('Consignes de Max : le fixe d’abord, identique d’une demande à l’autre', () => {
  const a = chefPrompt('', defaultSettings());
  const s2 = defaultSettings(); s2.team.recherche.places = 3;
  const b = chefPrompt('Je suis coach.', s2);
  const fixed = a.slice(0, a.indexOf('## Les réglages de cette demande'));
  assert.ok(fixed.length > 1500);
  assert.ok(b.startsWith(fixed));
  assert.match(a, /relu par le pôle Relecture/);
  assert.match(b, /Recherche \(chercheur\) : 3 places/);
});

test('L’ancien Équilibré (Max et Code en Fable) passe au nouveau (Opus) ; une équipe personnalisée ne bouge pas', () => {
  const old = { ...cloneTeam(PRESET_TEAMS.equilibre), chef: { model: 'fable' as const, effort: 'high' as const, places: 1, fallback: 'opus' as const }, code: { model: 'fable' as const, effort: 'xhigh' as const, places: 1, fallback: 'opus' as const } };
  assert.deepEqual(migrateTeam(old), PRESET_TEAMS.equilibre);
  const custom = { ...old, recherche: { ...old.recherche, places: 3 } };
  assert.equal(migrateTeam(custom), custom);
  // Équilibré : plus de Fable par défaut (Max et Code en Opus)
  for (const p of Object.values(PRESET_TEAMS.equilibre)) assert.notEqual(p.model, 'fable');
  assert.deepEqual(PRESET_TEAMS.equilibre.code, { model: 'opus', effort: 'xhigh', places: 1, fallback: 'sonnet' });
});

test('La règle des captures d’écran est dans les consignes de Max et de tous les pôles', () => {
  const s = defaultSettings();
  assert.match(chefPrompt('', s), /jamais plus de 10 images par agent et par tâche/);
  for (const a of Object.values(JSON.parse(agentsJson(s)) as Record<string, { prompt: string }>)) assert.match(a.prompt, /jamais plus de 10 images par tâche/);
});
