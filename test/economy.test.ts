// Reprendre une longue séance : quand le bureau prévient avant (incident du 02-03/12).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastContextTokens, resumeRisky } from '../server/economy.ts';

const MIN = 60_000;

test('Avertissement : au-delà de 150 000 jetons, ou cache expiré avec plus de 50 000 jetons', () => {
  const now = 10_000_000;
  assert.equal(resumeRisky(160_000, now - 1000, now), true, 'trop grosse, même cache chaud');
  assert.equal(resumeRisky(120_000, now - 2 * MIN, now), false, 'cache chaud');
  assert.equal(resumeRisky(60_000, now - 6 * MIN, now), true, 'cache expiré');
  assert.equal(resumeRisky(40_000, now - 60 * MIN, now), false, 'petite séance');
});

test('La taille de la séance : le dernier échange de l’agent principal (pas un sous-agent)', () => {
  const tail = [
    '{"type":"assistant","message":{"usage":{"input',  // ligne coupée en tête du morceau lu
    JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 5, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 10_000, output_tokens: 500 } } }),
    JSON.stringify({ type: 'assistant', isSidechain: true, message: { usage: { input_tokens: 3, cache_read_input_tokens: 1_000 } } }),
    JSON.stringify({ type: 'user', message: { content: 'ok' } }),
  ].join('\n');
  assert.equal(lastContextTokens(tail), 100_505);
  assert.equal(lastContextTokens(''), 0);
});
