// Les bandeaux sous la barre du haut : services injoignables (avec « Relancer les services »).
import { useShallow } from 'zustand/react/shallow';
import { sfx } from '../audio/sfx.ts';
import { useOffice } from '../state/store.ts';

export function Banners() {
  const list = useOffice(useShallow((s) => Object.values(s.services).filter((x) => x.down.length > 0)));
  const send = useOffice((s) => s.send);
  if (!list.length) return null;
  return (
    <div className="banners">
      {list.map((x) => (
        <div key={x.projectId} className="banner red" role="alert">
          <div className="banner-text">
            <b>{x.down.join(' · ')}</b>
            <span>Projet {x.name} : ni agent ni test tant que ça ne répond pas. Après un wsl --shutdown, les ports Docker se cassent souvent : « Relancer les services » suffit en général.</span>
          </div>
          {x.canRestart && (
            <button className="btn small primary" disabled={x.restarting} onClick={() => { sfx('click'); send({ t: 'services_restart', projectId: x.projectId }); }}>
              {x.restarting ? 'Relance en cours…' : 'Relancer les services'}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
