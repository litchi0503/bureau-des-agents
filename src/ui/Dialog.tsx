// En bas de l'écran, comme dans un jeu de rôle : Max te parle (son texte s'écrit lettre par lettre),
// et tu lui réponds : au clavier ou à la voix. C'est le seul endroit où taper : une demande, et l'équipe s'y met.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ROLES } from '../../shared/activity.ts';
import { sfx } from '../audio/sfx.ts';
import { world } from '../engine/instance.ts';
import { robotSprite } from '../engine/robots.ts';
import { drafts, useOffice } from '../state/store.ts';
import { ACCEPT_ATTR, imageFiles, prepareImage, type Attachment } from './attach.ts';
import { tidy } from './tidy.ts';
import { dictationHelp, useDictation } from './voice.ts';

export const EXAMPLES: { label: string; prompt: string }[] = [
  {
    label: '🔎 Analyse mes concurrents',
    prompt: 'Analyse mes 5 principaux concurrents : pour chacun, son offre, ses prix et ce que ses clients en disent. Lance un chercheur par concurrent, puis rends-moi un tableau comparatif et 3 idées concrètes pour me démarquer.',
  },
  {
    label: '📰 Ma veille IA',
    prompt: 'Fais ma veille IA de la semaine : les 5 nouveautés qui comptent pour un entrepreneur (outils, annonces, usages), avec pour chacune une phrase sur ce que ça change pour moi et le lien de la source.',
  },
  {
    label: '🌐 Ma page de vente',
    prompt: 'Crée la page de vente de mon offre : une page web moderne en un seul fichier, avec un titre fort, les bénéfices, une section témoignages à compléter et un bouton d’appel à l’action. Fais-la relire par un rédacteur.',
  },
  {
    label: '✍️ 3 posts LinkedIn',
    prompt: 'Écris-moi 3 posts LinkedIn sur mon activité, chacun avec une accroche différente, et prépare un visuel de citation en HTML pour le meilleur des trois.',
  },
];

const stripMd = (s: string) =>
  tidy(s).replace(/```[\s\S]*?```/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>]+/g, '').replace(/^\s*[-•]\s+/gm, '• ').replace(/\n{2,}/g, '\n').trim();

/** Le texte de Max, qui s'écrit lettre par lettre, avec un petit « bip » (comme dans les vieux jeux). */
function useTypewriter(text: string, cps = 55) {
  const [n, setN] = useState(0);
  const shown = useRef('');
  useEffect(() => {
    // si le nouveau texte prolonge celui qui s'affiche, on continue ; sinon on recommence
    if (!text.startsWith(shown.current)) setN(0);
  }, [text]);
  useEffect(() => {
    if (n >= text.length) return;
    const t = setTimeout(() => {
      const step = text.length - n > 260 ? 8 : 2;
      setN((x) => Math.min(text.length, x + step));
      if (n % 6 === 0) sfx('blip', 0.85 + Math.random() * 0.3);
    }, (1000 / cps) * 2);
    return () => clearTimeout(t);
  }, [n, text, cps]);
  const out = text.slice(0, Math.min(n, text.length));
  shown.current = out;
  return { out, done: n >= text.length };
}

/** Le visage de Max, en grand, qui cligne des yeux (et sourit quand c'est fini). */
function Portrait({ happy }: { happy: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const g = ref.current!.getContext('2d')!;
    g.imageSmoothingEnabled = false;
    let blink = 0;
    const draw = () => {
      const chef = world.chef;
      const eyes = happy ? 'happy' : blink > 0 ? 'blink' : chef.eyes === 'blink' ? 'open' : chef.eyes === 'happy' ? 'happy' : chef.eyes;
      g.clearRect(0, 0, 64, 64);
      g.drawImage(robotSprite('chef', 'stand', 'down', 0, eyes), 2, 0, 16, 16, 0, 0, 64, 64);
      if (blink > 0) blink--;
      else if (Math.random() < 0.02) blink = 2;
    };
    draw();
    const t = setInterval(draw, 120);
    return () => clearInterval(t);
  }, [happy]);
  return <canvas ref={ref} width={64} height={64} className="portrait" />;
}

export function Dialog() {
  const connection = useOffice((s) => s.connection);
  const claude = useOffice((s) => s.claude);
  const mission = useOffice((s) => s.mission);
  const busy = useOffice((s) => s.busySince !== null);
  const replaying = useOffice((s) => s.replaying);
  const chef = useOffice((s) => s.chef);
  const final = useOffice((s) => s.final);
  const tour = useOffice((s) => s.tour);

  let text: string;
  if (tour) text = tour.text;
  else if (connection === 'offline') text = 'Je ne suis pas relié à Claude Code. Lance « npm start » dans le dossier du bureau, et on se met au travail.';
  else if (claude && !claude.found) text = 'Je ne trouve pas Claude Code sur cet ordinateur. Installe-le (claude.com/claude-code), connecte-toi, puis relance le bureau.';
  else if (!mission) text = 'Salut ! Moi, c’est Max, le chef du bureau. Dis-moi ce dont tu as besoin : je monte l’équipe, et on s’y met sous tes yeux.';
  else if (chef.typing) text = stripMd(chef.typing);
  else if (final && !busy) text = stripMd(final.text) || (final.ok ? 'C’est prêt !' : 'Mission arrêtée.');
  else if (chef.say) text = stripMd(chef.say);
  else text = busy ? 'Je lis ta demande…' : '';

  const { out } = useTypewriter(text);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [out]);

  return (
    <footer className="dialog">
      <div className="dialog-box">
        <div className="dialog-face"><Portrait happy={!!final?.ok && !busy} /></div>
        <div className="dialog-main">
          <div className="dialog-name">Max <span>chef de projet</span>{replaying && <em className="pill replay">Rediffusion</em>}</div>
          <div className="dialog-text" ref={box}>{out}<span className="caret" /></div>
        </div>
      </div>
      <Composer />
    </footer>
  );
}

export function AskBar() {
  const asks = useOffice(useShallow((s) => Object.values(s.asks)));
  const agents = useOffice((s) => s.agents);
  const send = useOffice((s) => s.send);
  const a = asks[0];
  if (!a) return null;
  const who = a.who === 'chef' ? 'Max' : agents[a.who]?.name ?? 'Un agent';
  const role = a.who === 'chef' ? 'chef' : agents[a.who]?.role ?? 'renfort';
  const answer = (allow: boolean, scope?: 'request') => { sfx(allow ? 'yes' : 'no'); send({ t: 'answer', requestId: a.requestId, allow, ...(scope ? { scope } : {}) }); };
  return (
    <div className="askbar">
      <div className="askbar-head">🙋 <b style={{ color: ROLES[role].color }}>{who}</b> te demande la permission{asks.length > 1 ? ` (et ${asks.length - 1} autre${asks.length > 2 ? 's' : ''})` : ''}</div>
      <div className="askbar-label">{a.label}</div>
      {!a.full && a.detail && <pre className="askbar-detail">{tidy(a.detail)}</pre>}
      {a.scoped ? (
        <div className="askbar-actions">
          <button className="btn primary" onClick={() => answer(true)}>Oui, une fois</button>
          <button className="btn" onClick={() => answer(true, 'request')}>Oui pour cette demande</button>
          <button className="btn" onClick={() => answer(false)}>Non</button>
        </div>
      ) : (
        <div className="askbar-actions">
          <button className="btn primary" onClick={() => answer(true)}>Autoriser</button>
          <button className="btn" onClick={() => answer(false)}>Refuser</button>
        </div>
      )}
    </div>
  );
}

function Composer() {
  const mission = useOffice((s) => s.mission);
  const busy = useOffice((s) => s.busySince !== null);
  const replaying = useOffice((s) => s.replaying);
  const send = useOffice((s) => s.send);
  const draft = useOffice((s) => s.draft);
  const demo = useOffice((s) => s.connection === 'demo');
  const [text, setText] = useState('');
  const [bypass, setBypass] = useState(false);
  const allowBypass = useOffice((s) => s.settings.guard.allowBypass);
  const projects = useOffice((s) => s.projects);
  const projectId = useOffice((s) => s.projectId);
  const contextFrom = useOffice((s) => s.contextFrom);
  const area = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef(text);
  textRef.current = text;
  // le brouillon de cette demande (ou de la prochaine, par projet) : gardé à chaque frappe, rendu au retour
  const key = mission ? mission.id : `new:${projectId || ''}`;
  const loaded = useRef('');
  useEffect(() => {
    let t = drafts.get(key);
    // envoyé mais jamais accusé par le serveur (bureau coupé, page rechargée) : le texte revient
    const p = drafts.getPending(key);
    if (p && Date.now() - p.at > 10_000) { drafts.dropPending(key); if (!t.includes(p.text)) t = t ? `${t}\n${p.text}` : p.text; }
    loaded.current = key;
    setText(t);
  }, [key]);
  useEffect(() => { if (loaded.current === key) drafts.set(key, text); }, [text, key]);
  // une erreur juste après l'envoi : le texte revient dans le champ
  const toasts = useOffice((s) => s.toasts);
  useEffect(() => {
    const last = toasts[toasts.length - 1];
    const p = drafts.getPending(key);
    if (last?.kind === 'error' && p && Date.now() - p.at < 15_000) { drafts.dropPending(key); setText((cur) => (cur ? cur : p.text)); }
  }, [toasts, key]);
  // la zone grandit avec le texte, jusqu'à 10 lignes
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    const line = parseFloat(getComputedStyle(el).lineHeight) || 21;
    el.style.height = `${Math.min(el.scrollHeight + 2, line * 10 + 22)}px`;
  }, [text]);

  // un exemple choisi ailleurs (ou « demander une retouche ») remplit la zone de texte
  useEffect(() => {
    if (!draft) return;
    setText(draft === ' ' ? '' : draft);
    useOffice.setState({ draft: '' });
    setTimeout(() => area.current?.focus(), 30);
  }, [draft]);

  const getBase = useCallback(() => textRef.current, []);
  const dict = useDictation(getBase, setText);

  const mode: 'new' | 'steer' | 'retouch' = !mission ? 'new' : busy ? 'steer' : 'retouch';
  const placeholder = mode === 'new'
    ? 'Dis à Max ce que tu veux… (par exemple : analyse mes 5 concurrents)'
    : mode === 'steer' ? 'Une précision pour Max ? Il la lira entre deux étapes.' : 'Demande une retouche à Max… ou lance une nouvelle mission.';

  // les images jointes : trombone, glisser-déposer, Ctrl+V, photo (téléphone)
  const [atts, setAtts] = useState<Attachment[]>([]);
  const [drag, setDrag] = useState(false);
  const limits = useOffice((s) => s.settings.attachments ?? { perMessage: 5, perRequest: 30 });
  const already = useOffice((s) => (mission ? s.files.filter((f) => f.path.startsWith('pieces-jointes/') && /\.(jpe?g|png|webp)$/i.test(f.path)).length : 0));
  const toast = useOffice((s) => s.toast);
  const fileInput = useRef<HTMLInputElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const addFiles = async (files: File[]) => {
    if (!files.length || replaying || demo) return;
    const room = Math.min(limits.perMessage - atts.length, limits.perRequest - already - atts.length);
    if (room <= 0) { toast('error', atts.length >= limits.perMessage ? `${limits.perMessage} images au plus par message.` : `${limits.perRequest} images au plus par demande.`); return; }
    if (files.length > room) toast('error', `J’en garde ${room} : ${limits.perMessage} images au plus par message, ${limits.perRequest} par demande.`);
    for (const f of files.slice(0, room)) {
      try { const a = await prepareImage(f); setAtts((x) => [...x, a]); } catch (e) { toast('error', e instanceof Error ? e.message : String(e)); }
    }
  };
  const dropAtt = (id: number) => setAtts((x) => { const a = x.find((y) => y.id === id); if (a) URL.revokeObjectURL(a.url); return x.filter((y) => y.id !== id); });

  const submit = () => {
    const t = text.trim();
    if (replaying || (!t && !(atts.length && mode !== 'new'))) return;
    const images = atts.length ? atts.map(({ type, data, caption, name }) => ({ type, data, caption: caption.trim(), name })) : undefined;
    if (dict.listening) dict.stop();
    if (mode === 'new' && bypass && allowBypass && !window.confirm('Ignorer le garde-fou pour cette demande ? L’équipe pourra utiliser ton abonnement jusqu’à 100 %, sans pause café.')) return;
    sfx('send');
    if (mode === 'new') {
      send({ t: 'start', prompt: t, bypass: bypass && allowBypass, projectId: projectId || undefined, ...(contextFrom ? { contextFrom: contextFrom.missionId } : {}), ...(images ? { images } : {}) });
      useOffice.setState({ contextFrom: null });
    } else send({ t: 'say', text: t, ...(images ? { images } : {}) });
    for (const a of atts) URL.revokeObjectURL(a.url);
    setAtts([]);
    // le brouillon n'est effacé qu'à l'accusé du serveur : en attendant, il est gardé à part
    if (t) drafts.pending(key, t);
    setText('');
    setBypass(false);
  };

  return (
    <div
      className={`composer ${drag ? 'dragging' : ''}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDrag(true); } }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => { const f = imageFiles(e.dataTransfer.files); if (f.length) { e.preventDefault(); void addFiles(f); } setDrag(false); }}
    >
      {atts.length > 0 && (
        <ul className="atts" aria-label="Images jointes">
          {atts.map((a) => (
            <li key={a.id} className="att">
              <img src={a.url} alt={a.name} />
              <button className="att-x" aria-label={`Retirer ${a.name}`} onClick={() => dropAtt(a.id)}>✕</button>
              <input value={a.caption} maxLength={300} placeholder="Légende" aria-label={`Légende de ${a.name}`} onChange={(e) => setAtts((x) => x.map((y) => (y.id === a.id ? { ...y, caption: e.target.value } : y)))} />
            </li>
          ))}
        </ul>
      )}
      <div className={`composer-row ${dict.listening ? 'listening' : ''}`}>
        <input ref={fileInput} type="file" accept={ACCEPT_ATTR} multiple hidden onChange={(e) => { void addFiles(imageFiles(e.target.files)); e.target.value = ''; }} />
        <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={(e) => { void addFiles(imageFiles(e.target.files)); e.target.value = ''; }} />
        <textarea
          onPaste={(e) => { const f = imageFiles(e.clipboardData?.files); if (f.length) { e.preventDefault(); void addFiles(f); } }}
          ref={area}
          value={text}
          rows={3}
          aria-label="Ton message à Max (Entrée pour envoyer, Maj + Entrée pour aller à la ligne)"
          placeholder={demo ? 'C’est une démo : la vraie version tourne sur ton ordinateur, avec Claude Code.' : replaying ? 'Rediffusion en cours…' : placeholder}
          disabled={replaying}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
          }}
        />
        <button className="mic clip" title="Joindre des images (ou glisse-les ici, ou colle-les avec Ctrl+V)" aria-label="Joindre des images" disabled={replaying || demo} onClick={() => fileInput.current?.click()}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M20 11.5 12.2 19.3a5 5 0 0 1-7.1-7.1l8.2-8.2a3.4 3.4 0 0 1 4.8 4.8l-8.1 8.1a1.7 1.7 0 0 1-2.4-2.4l7.4-7.4" /></svg>
        </button>
        <button className="mic photo" title="Joindre une photo (appareil photo ou galerie)" aria-label="Joindre une photo" disabled={replaying || demo} onClick={() => photoInput.current?.click()}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" fill="none" stroke="currentColor" strokeWidth="2" /></svg>
        </button>
        <button
          className={`mic ${dict.listening ? 'on' : ''}`}
          title={dict.listening ? 'Arrêter la dictée' : 'Dicter (en français)'}
          aria-label="Dicter"
          disabled={replaying}
          onClick={() => (dict.listening ? dict.stop() : dict.start())}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-2.08A7 7 0 0 0 19 12h-2Z" /></svg>
        </button>
        {busy && !replaying ? (
          <>
            {(text.trim() || atts.length > 0) && <button className="btn primary send" aria-label="Envoyer" onClick={submit}><span className="btn-label">Envoyer</span><span className="btn-ico" aria-hidden="true">➜</span></button>}
            <button className="btn stop" aria-label="Arrêter" onClick={() => { sfx('click'); send({ t: 'stop' }); }}>■<span className="btn-label"> Arrêter</span></button>
          </>
        ) : (
          <button className="btn primary send" aria-label={mode === 'new' ? 'C’est parti' : 'Envoyer'} disabled={(!text.trim() && !(atts.length > 0 && mode !== 'new')) || replaying} onClick={submit}>
            <span className="btn-label">{mode === 'new' ? 'C’est parti' : 'Envoyer'} </span><span aria-hidden="true">➜</span>
          </button>
        )}
        {mode === 'retouch' && !replaying && (
          <button className="btn ghost" aria-label="Nouvelle demande" title="Range cette mission et repars de zéro (sinon, ton message continue la mission)" onClick={() => { sfx('click'); send({ t: 'new' }); }}>＋<span className="btn-label"> Nouvelle demande</span></button>
        )}
      </div>
      {mode === 'new' && contextFrom && !replaying && (
        <div className="composer-opts">
          <span className="chip on">Avec le contexte de « {contextFrom.title} » <button className="link" aria-label="Sans le contexte" onClick={() => useOffice.setState({ contextFrom: null })}>✕</button></span>
        </div>
      )}
      {mode === 'new' && !replaying && !demo && (projects.length > 0 || allowBypass) && (
        <div className="composer-opts">
          {projects.length > 0 && (
            <label>Où travailler :
              <select value={projectId} onChange={(e) => useOffice.setState({ projectId: e.target.value })}>
                <option value="">Un nouveau dossier de demande</option>
                {projects.map((p) => <option key={p.id} value={p.id}>Projet {p.name}{p.busy ? ' (demande en cours)' : ''}</option>)}
              </select>
            </label>
          )}
          {allowBypass && <label className={bypass ? 'warn' : ''}><input type="checkbox" checked={bypass} onChange={(e) => setBypass(e.target.checked)} /> Ignorer le garde-fou pour cette demande</label>}
        </div>
      )}
      {dict.problem && (
        <div className="hint" onClick={dict.clearProblem}>🎙️ {dictationHelp(dict.problem)}</div>
      )}
    </div>
  );
}
