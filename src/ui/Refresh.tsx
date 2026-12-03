// « Actualiser » : le bureau mesure tout de suite la consommation réelle (après un reset de l'abonnement, par exemple).
// Sous le plafond, la pause café est levée et la demande reprend. Grisé pendant la mesure, et au plus un clic toutes les 30 s.
import { useEffect, useState } from 'react';
import { sfx } from '../audio/sfx.ts';
import { useOffice } from '../state/store.ts';

export function RefreshButton({ label, className = 'btn small' }: { label: string; className?: string }) {
  const refresh = useOffice((s) => s.refresh);
  const send = useOffice((s) => s.send);
  const live = useOffice((s) => s.connection === 'live');
  const [now, setNow] = useState(Date.now());
  const wait = Math.max(0, refresh.until - now);
  // le bouton se réactive tout seul à la fin des 30 s
  useEffect(() => {
    if (!wait) return;
    const t = setTimeout(() => setNow(Date.now()), Math.min(wait, 1000));
    return () => clearTimeout(t);
  }, [wait, now]);
  const disabled = !live || refresh.busy || wait > 0;
  const text = refresh.busy ? 'Mesure en cours…' : wait > 0 ? `${label} (${Math.ceil(wait / 1000)} s)` : label;
  return (
    <button
      className={className}
      disabled={disabled}
      title="Mesure tout de suite ta consommation réelle (un tout petit appel à Claude Code). Sous le plafond, la pause café est levée."
      onClick={(e) => {
        e.stopPropagation();
        sfx('click');
        // grisé tout de suite, sans attendre la réponse du serveur
        useOffice.setState({ refresh: { busy: true, until: Date.now() + 30_000 } });
        send({ t: 'refresh_quota' });
      }}
    >
      {text}
    </button>
  );
}
