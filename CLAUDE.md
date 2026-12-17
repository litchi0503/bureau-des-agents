# Le Bureau des agents : notes pour Claude Code

Tu travailles sur un logiciel open source : un bureau en pixel art où l'on regarde de vrais sous-agents Claude Code travailler.
Lis ce fichier avant de modifier le code. Pour installer et lancer le bureau, suis la section « Pour Claude Code » du README.

## Les commandes

- `npm start` : vérifie Node, construit le client, lance le serveur sur http://localhost:4848 et ouvre le navigateur.
- `npm run dev` : serveur + Vite avec rechargement à chaud sur http://localhost:5174.
- `npm run check` : les types (client et serveur). `npm run build` : la construction. `npm test` : les tests (`node --test`, dossier
  `test/`). Les trois doivent passer avant une pull request.
- Variables utiles : `PORT` (le port du serveur), `BUREAU_DIR` (le dossier du bureau, par défaut `~/Documents/Bureau des agents`).

Node 22.18 ou plus récent exécute directement le TypeScript du serveur (suppression des types) : dans `server/` et `shared/`, les imports
gardent l'extension `.ts`, et rien qui demande une vraie compilation (pas d'`enum`, pas de `namespace`, pas de paramètres-propriétés).

## Comment c'est fait

- **`server/`** : `index.ts` (HTTP, WebSocket, sécurité, route `/hook`), `bureau.ts` (les missions, les fichiers, les versions, les places,
  le garde-fou, les projets), `claude.ts` (lance `claude -p` en stream-json et traduit sa sortie en événements du bureau), `team.ts`
  (les sept pôles et les consignes de Max : partie fixe en tête, pour le cache de prompt), `hook.ts` (le hook PreToolUse, relié au
  serveur par un jeton), `policy.ts` (interdits git, Relecture, lecture seule), `guard.ts` (la règle du garde-fou), `watchdog.ts`
  (bloqué, planté), `history.ts` (l'historique des agents sur disque), `projects.ts` et `backlog.ts` (projets, carte, carnet),
  `telegram.ts`, `opener.ts` (ouvrir un dossier, WSL compris), `serena.ts` (uv présent ?, `.serena/` dans `.git/info/exclude`).
- **`server/attachments.ts`** : les images jointes (format vérifié aux octets, limites, `pieces-jointes/` et `pieces-jointes.md`,
  la liste pour Max). **`conversation.jsonl`** (dossier de la demande) : tous les messages, en entier (`Bureau.conversation()`).
- **`shared/serena.ts`** : Serena (expérimental, par projet) : la commande épinglée passée par `--mcp-config` (avec
  `--strict-mcp-config`), les outils de lecture permis, tous les autres refusés (`--disallowedTools` et le hook).
- **`shared/settings.ts`** : les réglages (équipe, préréglages, garde-fou, suivi), partagés par le serveur et le navigateur.
- **`shared/usage.ts`** : la consommation par demande (usage du flux, par modèle et par agent), l'alerte de contexte à 150 000.
- **`shared/protocol.ts`** : tous les messages entre le serveur et le navigateur, et les événements (`OfficeEvent`) : `start`, `hire`,
  `act`, `report`, `leave`, `file`, `ask`, `end`… **`shared/activity.ts`** : les métiers, leurs outils, les textes affichés.
- **`src/state/store.ts`** (zustand) range chaque événement, puis le transmet au moteur (`src/state/bus.ts` → `src/engine/world.ts`).
- **`src/engine/`** : le monde (`world.ts` : robots, déplacements A*, chat, mode soirée), le dessin (`render.ts`, `room.ts`,
  `furniture.ts`, `robots.ts` : tout le pixel art est dessiné en code, sur une image de 352 × 256), la caméra et son réalisateur
  (`camera.ts`), les clics (`hits.ts`).
- **`src/ui/`** : l'interface React. `Office.tsx` (le canevas, les bulles, la boucle d'animation), `Dialog.tsx` (Max et la boîte de
  saisie, le brouillon, les images jointes avec `attach.ts`), `Rooms.tsx` (les fenêtres qu'on ouvre en cliquant), `interact.ts` (ce
  que fait chaque clic), `RequestPanel.tsx` (le panneau de la demande : équipe par pôle, direct, rendus rangés par `shared/rendus.ts` ;
  onglets sur téléphone), `Conversation.tsx` (la conversation complète). Sous 760 px, l'application prend la classe `narrow`.
- **`src/audio/`** : bruitages ZzFX, jukebox (`public/music/`), voix de Max (`public/voice/`).
- **`public/demo/mission.json`** : une vraie mission enregistrée, rejouée quand le serveur n'est pas là (`scripts/make-demo.ts`).

## Tester sans dépenser l'abonnement

Le faux `claude` (`test/fake/claude.mjs`) parle stream-json et garde ses séances dans `$CLAUDE_CONFIG_DIR/projects/` : `test/bureau.test.ts`
s'en sert pour la reprise, les dossiers des demandes, l'enchaînement et le hook (et `CLAUDE_BIN=test/fake/claude.mjs npm run serve` pour
voir l'interface sans rien dépenser). Une mission enregistrée se rejoue à l'identique (`H`, puis « Rejouer »), et sans serveur le bureau passe en démo. Dans la console du
navigateur, `window.__bureau` donne accès au store, au monde, à la caméra et à `playReplay(mission, log, vitesse)`.
Pour filmer le bureau image par image (un script de capture qui pilote l'horloge), `window.__CAPTURE` fait dessiner chaque image et
fournit le rythme de la musique (voir la boucle de `Office.tsx`).

## Ce que Claude Code permet vraiment (vérifié sur 2.1.327)

- `--agents` : `model` et `effort` par sous-agent ; l'outil `Agent` accepte aussi `model` et `effort` à chaque appel.
- Les hooks passés par `--settings` restent actifs en `--restricted` ; un hook PreToolUse reçoit `agent_type` et `agent_id` pour les
  appels d'un sous-agent, peut modifier l'appel (`updatedInput`) ou le refuser (code 2), et un hook qui attend ne bloque pas les autres.
- Les limites propres à un modèle arrivent dans `rate_limit_event` (`rateLimitType` : `seven_day_opus`, `seven_day_sonnet`).
- `--autocompact <jetons>` (au moins 100 000, vérifié sur 2.1.335) fixe le seuil du résumé automatique en `-p` : le résumé part
  vers ce seuil moins une marge (≈ 83 000 pour 100 000), annoncé par `system/status` `compacting`. La variable
  `CLAUDE_CODE_AUTO_COMPACT_WINDOW` passerait avant : le bureau la retire. Un hook PreToolUse peut ajouter `additionalContext`.

## Les règles

- **Français, tutoiement, phrases courtes** dans tout ce que l'utilisateur lit. Le bureau est fait pour des débutants.
- **Jamais de chemin complet ni de nom d'utilisateur à l'écran** : `tidy()` (`src/ui/tidy.ts`) et `tilde()` (`src/ui/format.ts`).
- **Léger** : la boucle dessine au plus 24 images par seconde en mission, 8 au repos, rien quand l'onglet est caché ; environ une
  milliseconde par image. Pas de 3D, pas de bibliothèque lourde.
- **Sécurité** : le serveur n'écoute que sur 127.0.0.1 et vérifie l'origine des WebSocket ; l'équipe tourne en `--restricted`, avec
  seulement les outils de son métier ; les sites créés s'affichent sous `/apercu/` dans un bac à sable (CSP `sandbox`).
- **zustand** : un sélecteur qui renvoie un nouveau tableau ou objet passe par `useShallow`, sinon React boucle.
- **Pas d'image externe** dans le bureau : un nouveau meuble se dessine en code dans `furniture.ts`, avec sa place dans `layout.ts`
  et, s'il est cliquable, une entrée dans `hits.ts` et `interact.ts`.
- **Musique et voix** : seulement des fichiers qu'on a le droit de partager, avec leur origine dans le README.
