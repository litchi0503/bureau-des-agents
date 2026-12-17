// Le panneau d'une demande (corrections 6, B12) : l'équipe groupée par pôle, le direct, les rendus.
// Sur ordinateur : trois blocs repliables et redimensionnables, leur état gardé par demande.
// Sur téléphone : des onglets Équipe · Direct · Rendus · Conversation.
// Pensé pour 500 agents et 2 000 fichiers : chaque groupe n'affiche d'abord qu'une partie (« Voir les N autres »).
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { POLES, ROLES } from '../../shared/activity.ts';
import type { FileInfo, Role } from '../../shared/protocol.ts';
import { groupFiles, pinnedFiles, type FileSort } from '../../shared/rendus.ts';
import { CONTEXT_ALERT, shortTokens } from '../../shared/usage.ts';
import { sfx } from '../audio/sfx.ts';
import { teamList, useOffice, type AgentView, type TrackView } from '../state/store.ts';
import { ConversationView } from './Conversation.tsx';
import { fileIcon, fmtDuration, fmtSize, readable } from './format.ts';
import { tidy } from './tidy.ts';

// ── L'état mémorisé du panneau, par demande ──
type Block = 'team' | 'live' | 'files';
interface PanelPrefs { open: Record<Block, boolean>; h: Partial<Record<Block, number>>; tab: Block | 'conv' }
const DEFAULT_PREFS: PanelPrefs = { open: { team: true, live: true, files: true }, h: {}, tab: 'team' };
const prefKey = (id: string) => `bureau.panel.${id}`;
function loadPrefs(id: string): PanelPrefs {
  try {
    const p = JSON.parse(localStorage.getItem(prefKey(id)) ?? 'null') as PanelPrefs | null;
    return p ? { ...DEFAULT_PREFS, ...p, open: { ...DEFAULT_PREFS.open, ...p.open } } : DEFAULT_PREFS;
  } catch { return DEFAULT_PREFS; }
}
function usePrefs(id: string) {
  const [prefs, setPrefs] = useState<PanelPrefs>(() => loadPrefs(id));
  useEffect(() => { setPrefs(loadPrefs(id)); }, [id]);
  const update = (f: (p: PanelPrefs) => PanelPrefs) => setPrefs((p) => {
    const n = f(p);
    try { localStorage.setItem(prefKey(id), JSON.stringify(n)); } catch { /* stockage plein */ }
    return n;
  });
  return [prefs, update] as const;
}

/** Vrai sur un écran étroit (téléphone) : le panneau passe en onglets. */
export function useNarrow(max = 760) {
  const q = `(max-width: ${max}px)`;
  const [narrow, setNarrow] = useState(() => typeof matchMedia === 'function' && matchMedia(q).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(q);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [q]);
  return narrow;
}

/** Le panneau de la demande en cours (sous le plan). */
export function RequestBlocks() {
  const mission = useOffice((s) => s.mission);
  const narrow = useNarrow();
  const [prefs, update] = usePrefs(mission?.id ?? 'aucune');
  const teamCount = useOffice((s) => s.order.length);
  const files = useOffice((s) => s.files.length);
  if (!mission) return null;
  if (narrow) {
    const tabs: [PanelPrefs['tab'], string][] = [['team', `Équipe${teamCount ? ` (${teamCount})` : ''}`], ['live', 'Direct'], ['files', `Rendus${files ? ` (${files})` : ''}`], ['conv', 'Conversation']];
    return (
      <div className="req-tabs-wrap">
        <nav className="req-tabs" role="tablist" aria-label="Le panneau de la demande">
          {tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={prefs.tab === k} className={prefs.tab === k ? 'on' : ''} onClick={() => update((p) => ({ ...p, tab: k }))}>{l}</button>)}
        </nav>
        <div className="req-tab-body" role="tabpanel">
          {prefs.tab === 'team' && <TeamBlock />}
          {prefs.tab === 'live' && <LiveBlock />}
          {prefs.tab === 'files' && <FilesBlock />}
          {prefs.tab === 'conv' && <ConversationView missionId={mission.id} />}
        </div>
      </div>
    );
  }
  const block = (k: Block, title: string, count: React.ReactNode, body: React.ReactNode, extra?: React.ReactNode) => (
    <Resizable key={k} k={k} prefs={prefs} update={update} title={title} count={count} extra={extra}>{body}</Resizable>
  );
  return (
    <>
      {block('team', 'L’équipe', <TeamCount />, <TeamBlock />)}
      {block('live', 'En direct', null, <LiveBlock />, <button className="link small" onClick={() => { sfx('open'); useOffice.setState({ modal: { kind: 'conversation', missionId: mission.id, title: mission.title } }); }}>Conversation</button>)}
      {block('files', 'Les rendus', files || null, <FilesBlock />)}
    </>
  );
}

/** Un bloc repliable, dont on règle la hauteur en tirant son bord du bas (la hauteur est gardée). */
function Resizable({ k, prefs, update, title, count, extra, children }: { k: Block; prefs: PanelPrefs; update: (f: (p: PanelPrefs) => PanelPrefs) => void; title: string; count: React.ReactNode; extra?: React.ReactNode; children: React.ReactNode }) {
  const open = prefs.open[k];
  const body = useRef<HTMLDivElement>(null);
  const drag = (e: React.PointerEvent) => {
    const el = body.current;
    if (!el) return;
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = el.offsetHeight;
    const move = (ev: PointerEvent) => { el.style.height = `${Math.max(90, Math.min(1400, h0 + ev.clientY - y0))}px`; };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      const h = el.offsetHeight;
      update((p) => ({ ...p, h: { ...p.h, [k]: h } }));
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const keyResize = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const h = Math.max(90, (body.current?.offsetHeight ?? 240) + (e.key === 'ArrowDown' ? 40 : -40));
    update((p) => ({ ...p, h: { ...p.h, [k]: h } }));
  };
  return (
    <section className={`card blk ${open ? 'open' : 'shut'}`}>
      <h3>
        <button className="blk-toggle" aria-expanded={open} onClick={() => update((p) => ({ ...p, open: { ...p.open, [k]: !open } }))}>
          <span className="blk-caret" aria-hidden="true">{open ? '▾' : '▸'}</span>{title}
        </button>
        <span className="blk-right">{extra}{count !== null && count !== undefined && <span className="count">{count}</span>}</span>
      </h3>
      {open && (
        <>
          <div className="blk-body" ref={body} style={prefs.h[k] ? { height: prefs.h[k] } : undefined}>{children}</div>
          <div className="blk-grip" role="separator" aria-orientation="horizontal" aria-label={`Hauteur du bloc ${title} (flèches haut et bas)`} tabIndex={0} onPointerDown={drag} onKeyDown={keyResize} />
        </>
      )}
    </section>
  );
}

// ── L'équipe ──
type TeamFilter = 'all' | 'active' | 'watch' | 'done';
const isActive = (a: AgentView) => a.status === 'working' || a.status === 'reporting';
const watched = (a: AgentView, t?: TrackView) =>
  t?.state === 'blocked' || t?.state === 'crashed' || (a.status === 'failed' && !a.end && !a.replacedBy) || (t?.maxContext ?? 0) > CONTEXT_ALERT;
const FINISHED_SHOWN = 5;
const ACTIVE_SHOWN = 40;

function TeamCount() {
  const { active, total } = useOffice(useShallow((s) => ({ active: s.order.filter((id) => { const a = s.agents[id]; return a && isActive(a); }).length, total: s.order.length })));
  if (!total) return null;
  return <>{active ? `${active} au travail` : `${total} passé${total > 1 ? 's' : ''}`}</>;
}

function TeamBlock() {
  const team = useOffice(useShallow(teamList));
  const track = useOffice((s) => s.track);
  const [filter, setFilter] = useState<TeamFilter>('all');
  const [q, setQ] = useState('');
  const counts = useMemo(() => ({
    all: team.length,
    active: team.filter(isActive).length,
    watch: team.filter((a) => watched(a, track[a.id])).length,
    done: team.filter((a) => !isActive(a)).length,
  }), [team, track]);
  const groups = useMemo(() => {
    const k = q.trim().toLowerCase();
    const keep = team.filter((a) => {
      if (filter === 'active' && !isActive(a)) return false;
      if (filter === 'watch' && !watched(a, track[a.id])) return false;
      if (filter === 'done' && isActive(a)) return false;
      return !k || `${a.name} ${a.task} ${ROLES[a.role].label}`.toLowerCase().includes(k);
    });
    const by = new Map<Role, AgentView[]>();
    for (const a of keep) { const l = by.get(a.role); if (l) l.push(a); else by.set(a.role, [a]); }
    const order = [...POLES, ...[...by.keys()].filter((r) => !POLES.includes(r as never))];
    return order.filter((r) => by.has(r as Role)).map((r) => ({ role: r as Role, list: by.get(r as Role)! }));
  }, [team, track, filter, q]);
  if (!team.length) return <p className="small muted">Max lit ta demande et choisit qui appeler…</p>;
  const F: [TeamFilter, string][] = [['all', 'Tous'], ['active', 'En cours'], ['watch', 'À surveiller'], ['done', 'Terminés']];
  return (
    <div className="team2">
      <div className="seg small team-filter" role="group" aria-label="Filtrer l’équipe">
        {F.map(([k, l]) => <button key={k} className={filter === k ? 'on' : ''} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l} <span>{counts[k]}</span></button>)}
      </div>
      {team.length > 6 && <input type="search" className="blk-search" placeholder="Chercher un agent, une tâche" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Chercher dans l’équipe" />}
      {!groups.length && <p className="small muted">Personne pour ce filtre.</p>}
      {groups.map((g) => <PoleGroup key={g.role} role={g.role} list={g.list} track={track} />)}
    </div>
  );
}

function PoleGroup({ role, list, track }: { role: Role; list: AgentView[]; track: Record<string, TrackView> }) {
  const [open, setOpen] = useState(true);
  const [moreDone, setMoreDone] = useState(false);
  const [moreActive, setMoreActive] = useState(false);
  const info = ROLES[role];
  const active = list.filter(isActive);
  // les terminés : les plus récents d'abord, 5 seulement tant qu'on ne demande pas les autres
  const done = list.filter((a) => !isActive(a)).sort((a, b) => (b.leftAt ?? b.hiredAt) - (a.leftAt ?? a.hiredAt));
  const tokens = list.reduce((n, a) => n + (track[a.id]?.tokens || a.tokens || 0), 0);
  const shownActive = moreActive ? active : active.slice(0, ACTIVE_SHOWN);
  const shownDone = moreDone ? done : done.slice(0, FINISHED_SHOWN);
  return (
    <div className="pole" style={{ ['--c' as string]: info.color }}>
      <button className="pole-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        <b>{info.icon} {info.label}</b>
        <span className="pole-counts">{active.length ? `${active.length} en cours · ` : ''}{list.length} au total{tokens ? ` · ${shortTokens(tokens)}` : ''}</span>
      </button>
      {open && (
        <div className="pole-list">
          {shownActive.map((a) => <AgentRow key={a.id} a={a} t={track[a.id]} />)}
          {active.length > shownActive.length && <button className="btn small more" onClick={() => setMoreActive(true)}>Voir les {active.length - shownActive.length} autres en cours</button>}
          {shownDone.map((a) => <AgentRow key={a.id} a={a} t={track[a.id]} />)}
          {done.length > FINISHED_SHOWN && (
            <button className="btn small more" onClick={() => setMoreDone(!moreDone)}>{moreDone ? 'Replier les terminés' : `Voir les ${done.length - FINISHED_SHOWN} autres`}</button>
          )}
        </div>
      )}
    </div>
  );
}

const STATUS: Record<AgentView['status'], string> = { working: 'Au travail', reporting: 'Rend son rapport', done: 'A rendu son travail', failed: 'N’a pas pu finir' };
const END: Record<NonNullable<AgentView['end']>, string> = { paused: 'Pause café', interrupted: 'Interrompu', memory: 'Pause mémoire' };

/** Un agent, sur une ligne : un clic ouvre sa fiche. */
const AgentRow = memo(function AgentRow({ a, t }: { a: AgentView; t?: TrackView }) {
  const working = isActive(a);
  const warn = watched(a, t);
  const now = a.replacedBy ? `Repris par ${a.replacedBy.name}`
    : t?.state === 'blocked' ? `Bloqué${t.reason ? ` : ${t.reason}` : ''}`
      : working ? (a.act?.label ?? 'S’installe à son bureau…')
        : `${a.status === 'failed' && a.end ? END[a.end] : STATUS[a.status]}${a.leftAt ? ` · ${fmtDuration(a.leftAt - a.hiredAt)}` : ''}`;
  const tokens = t?.tokens || a.tokens || 0;
  return (
    <button className={`arow ${a.status} ${warn ? 'warn' : ''}`} onClick={() => { sfx('open'); useOffice.setState({ modal: { kind: 'agent', id: a.id } }); }}>
      <span className={`agent-status ${a.status}`} aria-hidden="true" />
      <span className="arow-id">
        <b>{a.name}</b>
        <span className="arow-task">{a.task}</span>
        <span className="arow-now">{tidy(now)}</span>
      </span>
      {tokens > 0 && <span className="arow-tok">{shortTokens(tokens)}</span>}
    </button>
  );
});

// ── Le direct ──
const LIVE_PAGE = 30;
function LiveBlock() {
  const feed = useOffice((s) => s.feed);
  const [n, setN] = useState(LIVE_PAGE);
  const [who, setWho] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const names = useMemo(() => [...new Set(feed.map((l) => l.who))].filter((w) => w && w !== 'Toi' && w !== 'Max').sort((a, b) => a.localeCompare(b, 'fr')), [feed]);
  const lines = useMemo(() => (who ? feed.filter((l) => l.who === who) : feed), [feed, who]);
  const shown = lines.slice(-n);
  const last = feed[feed.length - 1]?.id;
  useEffect(() => { if (box.current && n === LIVE_PAGE) box.current.scrollTop = box.current.scrollHeight; }, [last, n, who]);
  return (
    <div className="live">
      <label className="live-follow">Suivre :
        <select value={who} onChange={(e) => { setWho(e.target.value); setN(LIVE_PAGE); }}>
          <option value="">tous</option>
          <option value="Max">Max</option>
          {names.map((w) => <option key={w} value={w}>{w}</option>)}
        </select>
      </label>
      <div className="feed" ref={box}>
        {lines.length > shown.length && <button className="btn small more" onClick={() => setN((x) => x + LIVE_PAGE)}>Plus ancien ({lines.length - shown.length})</button>}
        {!shown.length && <p className="small muted">Rien pour l’instant.</p>}
        {shown.map((l) => (
          <div key={l.id} className={`feed-line ${l.kind}`}>
            <span className="feed-time">{new Date(l.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
            <b>{l.who}</b> {tidy(l.kind === 'chef' || l.kind === 'user' ? l.text.slice(0, 220) : l.text)}
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Les rendus ──
const IMG = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg']);
type Sort = FileSort;

function FilesBlock() {
  const files = useOffice((s) => s.files);
  const mission = useOffice((s) => s.mission);
  const finalText = useOffice((s) => s.final?.text ?? '');
  const replaying = useOffice((s) => s.replaying);
  const send = useOffice((s) => s.send);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('date');
  const pinned = useMemo(() => pinnedFiles(files, finalText), [files, finalText]);
  const g = useMemo(() => groupFiles(files, q, sort, pinned), [files, q, sort, pinned]);
  if (!mission) return null;
  return (
    <div className="rendus">
      {files.length > 0 && (
        <div className="rendus-tools">
          <input type="search" className="blk-search" placeholder="Chercher un fichier" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Chercher dans les rendus" />
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Trier les rendus">
            <option value="date">Les plus récents</option>
            <option value="name">Par nom</option>
            <option value="size">Les plus gros</option>
          </select>
        </div>
      )}
      {!files.length && <p className="small muted">Les fichiers de l’équipe arriveront ici (et dans le dossier de la mission).</p>}
      {g.finals.length > 0 && (
        <div className="fgroup pinned">
          <div className="fgroup-head"><b>📌 Rendus finaux</b><span className="count">{g.finals.length}</span></div>
          {g.finals.map((f) => <FileRow key={f.path} f={f} missionId={mission.id} disabled={replaying} />)}
        </div>
      )}
      {g.groups.map((x) => <FileGroup key={x.kind} label={x.label} count={x.count} lots={x.lots} missionId={mission.id} disabled={replaying} startOpen={x.count <= 200} />)}
      {q && !g.total && <p className="small muted">Aucun fichier ne correspond.</p>}
      {!replaying && <InternalGroup missionId={mission.id} />}
      {!replaying && <button className="btn small ghost" onClick={() => send({ t: 'open', missionId: mission.id })}>Ouvrir le dossier de la mission</button>}
    </div>
  );
}

const FILES_SHOWN = 50;

function FileGroup({ label, count, lots, missionId, disabled, startOpen }: { label: string; count: number; lots: { lot: string; files: FileInfo[] }[]; missionId: string; disabled: boolean; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [all, setAll] = useState(false);
  let left = all ? Infinity : FILES_SHOWN;
  return (
    <div className="fgroup">
      <button className="fgroup-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span><b>{label}</b><span className="count">{count}</span>
      </button>
      {open && (
        <>
          {lots.map(({ lot, files }) => {
            if (left <= 0) return null;
            const part = files.slice(0, left);
            left -= part.length;
            return (
              <div key={lot || '.'} className="flot">
                {lots.length > 1 && <div className="flot-head">{lot ? `${lot}/` : 'À la racine'} <span className="muted">({files.length})</span></div>}
                {part.map((f) => <FileRow key={f.path} f={f} missionId={missionId} disabled={disabled} />)}
              </div>
            );
          })}
          {!all && count > FILES_SHOWN && <button className="btn small more" onClick={() => setAll(true)}>Voir les {count - FILES_SHOWN} autres</button>}
        </>
      )}
    </div>
  );
}

const src = (missionId: string, file: string) => `/apercu/${encodeURIComponent(missionId)}/${file.split('/').map(encodeURIComponent).join('/')}`;

/** Un fichier : vignette pour une image, « Voir le site » pour une page, « Lire », « Ouvrir ». */
const FileRow = memo(function FileRow({ f, missionId, disabled }: { f: FileInfo; missionId: string; disabled: boolean }) {
  const send = useOffice((s) => s.send);
  const by = useOffice((s) => (f.by === 'chef' ? 'Max' : s.agents[f.by]?.name ?? 'l’équipe'));
  const img = IMG.has(f.ext.toLowerCase());
  const read = () => { sfx('open'); useOffice.setState({ modal: null, viewer: { missionId, file: f.path } }); send({ t: 'read', missionId, file: f.path }); send({ t: 'versions', missionId, file: f.path }); };
  return (
    <div className="file">
      {img && !disabled ? <a className="file-thumb" href={src(missionId, f.path)} target="_blank" rel="noreferrer"><img src={src(missionId, f.path)} alt="" loading="lazy" /></a> : <span className="file-icon">{fileIcon(f.ext)}</span>}
      <div className="file-id">
        <b title={f.path}>{f.name}</b>
        <span className="small muted">{fmtSize(f.size)} · par {by}</span>
      </div>
      {!disabled && (f.ext === 'html' || f.ext === 'htm') && (
        <button className="btn small primary" onClick={() => { sfx('open'); useOffice.setState({ modal: { kind: 'preview', missionId, file: f.path } }); }}>Voir</button>
      )}
      {!disabled && readable(f.ext) && <button className="btn small" onClick={read}>Lire</button>}
      {!disabled && <button className="btn small ghost" onClick={() => send({ t: 'open', missionId, file: f.path })}>Ouvrir</button>}
    </div>
  );
});

/** Les notes internes des pôles (interne/) : repliées, chargées seulement quand on les ouvre. */
function InternalGroup({ missionId }: { missionId: string }) {
  const [open, setOpen] = useState(false);
  const list = useOffice((s) => (s.internalFiles?.missionId === missionId ? s.internalFiles.files : null));
  const send = useOffice((s) => s.send);
  useEffect(() => { if (open) send({ t: 'internal_files', missionId }); }, [open, missionId, send]);
  return (
    <div className="fgroup internal">
      <button className="fgroup-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span><b>Notes internes (interne/)</b>{list && <span className="count">{list.length}</span>}
      </button>
      {open && (!list ? <p className="small muted">Chargement…</p> : !list.length ? <p className="small muted">Aucune note interne.</p>
        : <>{list.slice(0, 200).map((f) => <FileRow key={f.path} f={f} missionId={missionId} disabled={false} />)}{list.length > 200 && <p className="small muted">Et {list.length - 200} autres dans le dossier.</p>}</>)}
    </div>
  );
}
