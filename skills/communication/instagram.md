# Instagram : fiche pratique

Instagram sert à montrer : les camions, les quais, les équipes, les coulisses. En B2B transport, c'est un réseau d'image de marque
et de recrutement plus que de vente directe. Les valeurs ci-dessous ont été vérifiées le 2026-12-17. Elles changent : en cas de doute,
contrôle dans l'application avant de livrer.

## Formats et dimensions

| Format | Ce qu'il faut livrer | Statut |
|---|---|---|
| Photo du fil | Largeur d'au moins 1080 px, ratio entre 1,91:1 (paysage) et 4:5 (portrait). En 1080 px de large : hauteur entre 566 et 1350 px | Vérifié (aide Instagram) |
| Photo portrait conseillée | 1080 × 1350 px (4:5) : prend le plus de place dans le fil | Vérifié (déduit de la règle ci-dessus) |
| Ratio 3:4 | Une version de la page d'aide cite 3:4 au lieu de 4:5 | À vérifier |
| Carrousel | Jusqu'à 20 photos ou vidéos, mélange possible | Vérifié (doc API Meta) ; une page d'aide dit encore 10 : à vérifier dans l'app |
| Reel | Ratio entre 1,91:1 et 9:16, 9:16 conseillé (1080 × 1920 px), au moins 720 px et 30 images par seconde | Vérifié (aide Instagram, via l'index de recherche) |
| Durée d'un Reel | Par l'API : 3 s à 15 min. Dans l'app : durée maximale | À vérifier |
| Story | 9:16 conseillé. Vidéo par l'API : 3 s à 60 s. Disparaît après 24 h | Vérifié (doc API Meta) |
| Zones de sécurité (Story, Reel) | Garde libres de texte et de logo : 14 % en haut, 35 % en bas, 6 % sur chaque côté | Vérifié (guide des publicités Meta) |
| Texte alternatif | Jusqu'à 1000 caractères (images) | Vérifié (doc API Meta) |

Pour la publicité Instagram (fil, Stories, Reels), voir `publicite.md`.

## Longueurs de texte

- Légende : 2200 caractères au maximum (vérifié, doc API Meta).
- Seules les premières lignes s'affichent avant « plus » : l'accroche doit tenir dans la première phrase.
- Longueur conseillée (conseil éditorial, pas une règle Instagram) : 3 à 8 lignes pour un post courant, plus pour un carrousel pédagogique.
- Mentions @ : 20 au maximum par légende (vérifié, doc API Meta).

## Structure d'un bon post

1. **Accroche** (première ligne) : un fait concret, une question métier, une scène. Pas de « Nous sommes fiers de… ».
2. **Corps** : 2 à 5 phrases courtes. Une idée par post. Des détails réels (lieu, métier, véhicule, horaire).
3. **Appel à l'action** : un seul. « Postule via le lien en bio », « Écris-nous en message privé », « Enregistre ce post ».
4. **Hashtags** : en fin de légende, après une ligne vide.

Pour un carrousel : la première image porte la promesse (titre lisible sur mobile), les suivantes une idée chacune, la dernière
l'appel à l'action et le logo.

## Hashtags

- Limite : Instagram a annoncé le passage à **5 hashtags maximum** par post et par Reel (annonce du compte @creators sur Threads,
  relayée le 18 décembre 2025, déploiement progressif). La doc API Meta indique encore 30. Vise 3 à 5, jamais plus de 5.
- Lesquels : 1 hashtag de métier (#transportroutier, #logistique), 1 de lieu (#[ville], #[région]), 1 de marque (#[NomEntreprise]),
  éventuellement 1 de sujet (#recrutement, #chauffeurpl).
- Évite les hashtags génériques géants (#love, #instagood) : aucun lien avec ta cible.

## Erreurs à éviter

- Texte trop petit ou trop long sur l'image : illisible sur un téléphone.
- Texte ou logo dans les zones de sécurité des Stories et Reels : caché par l'interface.
- Photo floue, camion sale, absence d'équipements de sécurité (gilet, chaussures) sur une photo de quai.
- Plaques d'immatriculation, visages de clients ou documents de transport lisibles sans accord.
- Lien cliquable dans la légende : il ne l'est pas. Renvoie au lien en bio.
- Chiffres non vérifiés (« le plus rapide de la région ») ou témoignage inventé.
- Plus de 5 hashtags, ou les mêmes hashtags copiés sur chaque post.

## Check-list avant livraison

- [ ] Format adapté (4:5 pour le fil, 9:16 pour Story et Reel), largeur d'au moins 1080 px.
- [ ] Rien d'important dans les zones de sécurité (14 % haut, 35 % bas, 6 % côtés) pour Story et Reel.
- [ ] Accroche dans la première ligne.
- [ ] Un seul appel à l'action, clair.
- [ ] 3 à 5 hashtags, pertinents, en fin de légende.
- [ ] Texte alternatif rédigé.
- [ ] Aucun chiffre, nom de client ou témoignage non fourni par le client : sinon, emplacement [à remplir].
- [ ] Droit à l'image vérifié pour chaque personne visible.
- [ ] Charte respectée (voir `ton-et-charte.md`).
- [ ] Orthographe et accents relus.

## Exemple complet : transporteur régional (recrutement)

**Format** : carrousel 4:5, 1080 × 1350 px, 4 images.

- Image 1 : photo d'un conducteur devant un porteur au dépôt, au lever du jour. Texte : « Une journée de chauffeur chez [Nom de l'entreprise] ».
- Image 2 : « Départ du dépôt de [ville] à [heure réelle] ». Photo du chargement à quai.
- Image 3 : « Tournées en messagerie sur [zone desservie], retour au dépôt le soir ». Photo de la cabine.
- Image 4 : « On recrute [nombre de postes] conducteurs [permis C / CE]. Postule : lien en bio. » Logo.

**Légende** :

> 5 h 30, le dépôt de [ville] s'allume.
>
> Chez [Nom de l'entreprise], nos conducteurs partent en tournée de messagerie sur [zone desservie].
> Chargement à quai, livraisons chez nos clients professionnels, retour au dépôt le soir.
> Notre flotte : [nombre de camions] véhicules, entretenus dans notre atelier de [ville].
>
> On recrute [nombre de postes] conducteurs [permis C / CE] en CDI.
> Postule via le lien en bio, ou écris-nous en message privé.
>
> #transportroutier #recrutement #chauffeurpl #[ville] #[NomEntreprise]

**Texte alternatif (image 1)** : « Un conducteur en gilet jaune devant un camion porteur blanc, sur le quai du dépôt, tôt le matin. »

## Sources

- Instagram Help Center, « Résolution des photos que vous partagez sur Instagram » : https://help.instagram.com/1631821640426723 , consulté le 2026-12-17. La page ne s'affiche pas en lecture automatique : contenu lu via l'extrait de l'index de recherche (1080 px, 1,91:1 à 4:5). Une version liée cite 3:4 : à vérifier.
- Instagram Help Center, « Reel size & aspect ratios on Instagram » : https://help.instagram.com/1038071743007909 , consulté le 2026-12-17, via l'index de recherche (page non affichée en lecture automatique).
- Meta for Developers, « IG User Media » (Instagram Graph API) : https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media , consulté le 2026-12-17 (légende 2200 caractères, 30 hashtags, 20 mentions, carrousel 20 éléments, Reels 3 s à 15 min, Stories 3 s à 60 s, texte alternatif 1000 caractères).
- Meta for Business, « Caractéristiques des publicités vidéo Stories Instagram » : https://www.facebook.com/business/ads-guide/update/video/instagram-story , consulté le 2026-12-17 (zones de sécurité 14 % / 35 % / 6 %).
- Meta for Business, « Caractéristiques des publicités vidéo Reels Instagram » : https://www.facebook.com/business/ads-guide/update/video/instagram-reels , consulté le 2026-12-17.
- Social Media Today, « Instagram Implements New Limits on Hashtag Use » (18 décembre 2025, cite l'annonce du compte @creators sur Threads) : https://www.socialmediatoday.com/news/instagram-implements-new-limits-on-hashtag-use/808309/ , consulté le 2026-12-17. Source de presse, pas une page d'aide officielle : la limite de 5 est à confirmer dans l'app.
