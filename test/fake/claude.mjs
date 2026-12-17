#!/usr/bin/env node
// Un faux « claude » pour les tests : il parle stream-json comme Claude Code, sans rien dépenser.
//   - chaque séance est un fichier ${CLAUDE_CONFIG_DIR}/projects/fake/<séance>.jsonl (comme Claude Code) ;
//   - --resume <séance> : il relit la séance (et s'en souvient), ou s'arrête en erreur si elle n'existe plus ;
//   - à chaque message, il répond « Reçu : … » et rappelle le premier message de la séance ;
//   - « QUESTION » dans le message : il finit par une question (« Chef, j'ai 1 question… ») ;
//   - « SILENCE » : il ne répond pas (une demande qui travaille encore).
//   - « AGENT » : il confie le « Lot A » au pôle Code, dont l'agent lance « npm test » et ne finit pas ; « PLANTE » : l'agent plante ;
//     à la fin d'une pause café (séance qui a commencé par « AGENT ») : il confie à nouveau le « Lot A » à un autre agent.
//   - FAKE_QUOTA=0.42 : la petite requête de mesure renvoie un rate_limit_event (5 h à 42 %) ;
//   - FAKE_CONTEXT=200000 : la taille de contexte annoncée dans l'usage de ses réponses ;
//   - FAKE_ARGS_FILE=<fichier> : il y note ses arguments (une ligne JSON par lancement) ;
//   - « ETAPE » dans le message (ou la demande du bureau d'écrire etat.md) : il écrit etat.md dans son dossier et finit
//     son tour par « [Étape terminée] » ; une séance neuve (« [Nouvelle séance] ») n'annonce jamais FAKE_CONTEXT.
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
if (args[0] === '--version') { console.log('2.1.327 (Claude Code)'); process.exit(0); }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const dir = path.join(process.env.CLAUDE_CONFIG_DIR ?? '/nonexistent', 'projects', 'fake');
if (process.env.FAKE_ARGS_FILE) appendFileSync(process.env.FAKE_ARGS_FILE, JSON.stringify(args) + '\n');

// la petite requête du bureau qui mesure l'énergie : une réponse, et c'est fini
if (opt('--input-format') !== 'stream-json') {
  process.stdin.resume();
  process.stdin.on('end', () => {
    const q = process.env.FAKE_QUOTA;
    if (q) {
      const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;
      out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: Number(q), resetsAt }, seven_day: { utilization: 0.1, resetsAt: resetsAt + 86400 } } } });
    }
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', duration_ms: 1 });
    process.exit(0);
  });
} else {
  const resume = opt('--resume');
  if (resume && !existsSync(path.join(dir, `${resume}.jsonl`))) {
    process.stderr.write(`No conversation found with session ID: ${resume}\n`);
    process.exit(1);
  }
  const sid = resume ?? randomUUID();
  const file = path.join(dir, `${sid}.jsonl`);
  mkdirSync(dir, { recursive: true });
  const past = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).text) : [];
  out({ type: 'system', subtype: 'init', session_id: sid, model: opt('--model') ?? 'haiku', apiKeySource: 'none', cwd: process.cwd() });
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.type !== 'user') return;
    const text = (m.message?.content ?? []).map((c) => c.text ?? '').join('');
    past.push(text);
    appendFileSync(file, JSON.stringify({ text }) + '\n');
    // « CARNET:<étape> » : il change l'étape de la demande dans le carnet du bureau (outil Edit, comme Max)
    const carnetStep = /CARNET:(\S+)/.exec(text)?.[1];
    const carnet = /Le carnet des demandes est (\S+carnet\.md)/.exec(opt('--append-system-prompt') ?? '')?.[1];
    if (carnetStep && carnet && existsSync(carnet) && !text.includes('[Nouvelle séance]')) {
      const id = `toolu_${randomUUID()}`;
      out({ type: 'assistant', message: { id: `msg_${randomUUID()}`, model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'tool_use', id, name: 'Edit', input: { file_path: carnet, old_string: 'Questions', new_string: carnetStep } }] } });
      writeFileSync(carnet, readFileSync(carnet, 'utf8').replace(/\| Questions \|/, `| ${carnetStep} |`));
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
    }
    // « AGENT » : il confie le « Lot A » au pôle Code ; l'agent lance une commande et travaille sans fin.
    // « PLANTE » : en plus, l'agent plante (task_notification failed) et Max finit son tour.
    if (/\bAGENT\b|PLANTE/.test(text) || (text.includes('La pause café est finie') && /\bAGENT\b/.test(past[0]))) {
      const agent = `toolu_${randomUUID()}`;
      out({ type: 'assistant', message: { id: `msg_${randomUUID()}`, model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'tool_use', id: agent, name: 'Agent', input: { subagent_type: 'developpeur', description: 'Lot A : page contact', prompt: 'Fais le lot A : la page contact.' } }] } });
      out({ type: 'system', subtype: 'task_started', task_id: `t_${agent}`, tool_use_id: agent });
      out({ type: 'assistant', parent_tool_use_id: agent, message: { id: `msg_${randomUUID()}`, model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${randomUUID()}`, name: 'Bash', input: { command: 'npm test' } }] } });
      if (text.includes('PLANTE')) {
        out({ type: 'system', subtype: 'task_notification', task_id: `t_${agent}`, tool_use_id: agent, status: 'failed' });
        out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: agent, is_error: true, content: 'Agent failed' }] } });
        out({ type: 'assistant', message: { id: `msg_${randomUUID()}`, model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'text', text: 'L’agent a planté.' }] } });
        out({ type: 'result', subtype: 'success', is_error: false, result: 'L’agent a planté.', duration_ms: 5 });
      }
      return;
    }
    if (text.includes('SILENCE') && !text.includes('[Nouvelle séance]')) return; // il « travaille » sans fin (pour couper le bureau en pleine demande)
    const step = !text.includes('[Nouvelle séance]') && (text.includes('ETAPE') || (text.includes('[Message du bureau]') && text.includes('écris etat.md')));
    // dans un projet, etat.md va dans le dossier de la demande (donné dans les consignes), sinon dans son dossier
    const deliver = /dossier de la demande : (.+?) \(les notes/.exec(opt('--append-system-prompt') ?? '')?.[1] ?? process.cwd();
    if (step) writeFileSync(path.join(deliver, 'etat.md'), `# État\n- Étape faite (ETAT-OK ${past.length})\n`);
    const reply = `Reçu : ${text.slice(-60)}. Je me souviens de ta première demande : « ${past[0].slice(0, 80)} ».${text.includes('QUESTION') ? ' Chef, j’ai 1 question : 1) A) oui B) non (je te conseille A) ?' : ''}${step ? '\n[Étape terminée]' : ''}`;
    const usage = process.env.FAKE_CONTEXT && !past[0].includes('[Nouvelle séance]') ? { input_tokens: 0, cache_read_input_tokens: Number(process.env.FAKE_CONTEXT), output_tokens: 10 } : undefined;
    // comme Claude Code : un échange peut arriver en plusieurs messages (même id, même usage)
    const msg = { id: `msg_${randomUUID()}`, model: 'claude-haiku-5-5', role: 'assistant', content: [{ type: 'text', text: reply }], ...(usage ? { usage } : {}) };
    out({ type: 'assistant', message: msg });
    if (usage) out({ type: 'assistant', message: { ...msg, content: [] } });
    out({ type: 'result', subtype: 'success', is_error: false, result: reply, duration_ms: 5 });
  });
  process.stdin.on('end', () => process.exit(0));
}
