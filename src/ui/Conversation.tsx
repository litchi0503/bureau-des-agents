// La conversation complète d'une demande : tes messages et ceux de Max, en entier (conversation.jsonl, dans le dossier
// de la demande). Horodatés, avec le canal (Telegram), les séances de Max, une recherche, « Copier », et les fichiers
// cités qu'on ouvre d'un clic.
import { useEffect, useMemo, useRef, useState } from 'react';
import { sfx } from '../audio/sfx.ts';
import { useOffice } from '../state/store.ts';
import type { ConvLine } from '../../shared/protocol.ts';
import { mdToHtml } from './md.ts';
import { tidy } from './tidy.ts';

const FILE_RE = /^[\w\-./ ]{1,160}\.(md|html?|css|js|mjs|ts|tsx|json|txt|csv|pdf|png|jpe?g|webp|gif|svg|py|sh|ya?ml)$/i;
const hm = (at: number) => new Date(at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const day = (at: number) => new Date(at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });
const WHO: Record<ConvLine['who'], string> = { toi: 'Toi', max: 'Max', bureau: 'Le bureau' };

/** Un message : le markdown rendu, l'heure, le canal, et « Copier ». */
function Message({ l, missionId, files }: { l: ConvLine; missionId: string; files: Set<string> }) {
  const html = useMemo(() => mdToHtml(tidy(l.text)), [l.text]);
  const box = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  // les fichiers cités (en `code`) deviennent des liens vers leur lecture
  useEffect(() => {
    box.current?.querySelectorAll('code').forEach((c) => {
      const name = (c.textContent ?? '').trim().replace(/^\.\//, '');
      if (FILE_RE.test(name) && (files.size === 0 || files.has(name) || [...files].some((f) => f.endsWith(`/${name}`)))) {
        c.classList.add('file-link');
        c.setAttribute('role', 'link');
        c.setAttribute('tabindex', '0');
        c.dataset.file = [...files].find((f) => f === name || f.endsWith(`/${name}`)) ?? name;
      }
    });
  }, [html, files]);
  const open = (target: EventTarget | null) => {
    const el = (target as HTMLElement | null)?.closest?.('.file-link') as HTMLElement | null;
    const file = el?.dataset.file;
    if (!file) return;
    sfx('open');
    const send = useOffice.getState().send;
    useOffice.setState({ modal: null, viewer: { missionId, file } });
    send({ t: 'read', missionId, file });
    send({ t: 'versions', missionId, file });
  };
  const copy = () => {
    void navigator.clipboard?.writeText(l.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {});
  };
  return (
    <li className={`conv-msg ${l.who}`}>
      <div className="conv-meta">
        <b>{WHO[l.who]}</b>
        {l.via === 'telegram' && <span className="conv-tg" title="Envoyé par Telegram" aria-label="par Telegram">✈ Telegram</span>}
        <time dateTime={new Date(l.at).toISOString()} title={`${day(l.at)} à ${hm(l.at)}`}>{hm(l.at)}</time>
        <button className="link conv-copy" onClick={copy}>{copied ? 'Copié' : 'Copier'}</button>
      </div>
      <div
        ref={box}
        className="md conv-text"
        dangerouslySetInnerHTML={{ __html: html }}
        onClick={(e) => open(e.target)}
        onKeyDown={(e) => { if (e.key === 'Enter') open(e.target); }}
      />
      {l.images?.length ? (
        <div className="conv-images">
          {l.images.map((p) => {
            const url = `/apercu/${encodeURIComponent(missionId)}/${p.split('/').map(encodeURIComponent).join('/')}`;
            return <a key={p} href={url} target="_blank" rel="noreferrer"><img src={url} alt={p.split('/').pop()} loading="lazy" /></a>;
          })}
        </div>
      ) : null}
    </li>
  );
}

/** Le fil de la conversation d'une demande (dans une fenêtre, un onglet de la fiche de Max, ou l'onglet mobile). */
export function ConversationView({ missionId }: { missionId: string }) {
  const conv = useOffice((s) => s.conversations[missionId]);
  const send = useOffice((s) => s.send);
  const connection = useOffice((s) => s.connection);
  const working = useOffice((s) => s.mission?.id === missionId && s.busySince !== null);
  const fileList = useOffice((s) => (s.mission?.id === missionId ? s.files : null));
  const files = useMemo(() => new Set((fileList ?? []).map((f) => f.path)), [fileList]);
  const [q, setQ] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (connection !== 'live') return;
    send({ t: 'conversation', missionId });
    if (!working) return;
    const t = setInterval(() => send({ t: 'conversation', missionId }), 4000);
    return () => clearInterval(t);
  }, [connection, missionId, working, send]);
  const lines = conv?.lines ?? [];
  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    return k ? lines.filter((l) => l.kind !== 'session' && l.text.toLowerCase().includes(k)) : lines;
  }, [lines, q]);
  const count = lines.length;
  useEffect(() => { if (!q) end.current?.scrollIntoView({ block: 'end' }); }, [count, q]);
  if (connection !== 'live') return <p className="muted small">La conversation complète vit sur ton ordinateur (lance le bureau avec Claude Code).</p>;
  if (!conv) return <p className="muted small">Chargement…</p>;
  return (
    <div className="conv">
      <div className="conv-tools">
        <input type="search" placeholder="Chercher dans la conversation" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Chercher dans la conversation" />
        {q && <span className="small muted">{shown.length} message{shown.length > 1 ? 's' : ''}</span>}
      </div>
      {conv.since && <p className="conv-since small muted">Historique disponible à partir du {day(conv.since)}.</p>}
      {conv.rebuilt && <p className="conv-since small muted">Le début a été retrouvé dans l’enregistrement de la demande.</p>}
      {!shown.length ? <p className="muted small">{q ? 'Aucun message ne contient ce mot.' : 'Pas encore de message.'}</p> : (
        <ol className="conv-list">
          {shown.map((l, i) => l.kind === 'session'
            ? <li key={i} className="conv-sep" title={tidy(l.text)}><span>Nouvelle séance · {hm(l.at)}</span></li>
            : <Message key={i} l={l} missionId={missionId} files={files} />)}
        </ol>
      )}
      <div ref={end} />
    </div>
  );
}
