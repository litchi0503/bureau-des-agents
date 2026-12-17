# Site vitrine : fiche pratique

Le site vitrine d'une PME du transport doit répondre vite à trois questions : que transportez-vous, où, et comment vous joindre.
Tu écris les textes et la structure ; le pôle Design ou Développement construit les pages. Valeurs vérifiées le 2026-12-17.

## Arborescence type

```
Accueil
├── Nos services
│   ├── Messagerie (palettes, colis)
│   ├── Lots complets et affrètement
│   ├── Logistique et stockage
│   └── [Service spécifique : température dirigée, ADR, hayon…]
├── Zones desservies (une page par région ou grande ville si pertinent)
├── L'entreprise (histoire, flotte, sites, engagements vérifiés)
├── Recrutement (offres, métiers, candidature)
├── Actualités (facultatif, seulement si alimenté)
├── Contact et devis
└── Pied de page : Mentions légales, Politique de confidentialité, Gestion des cookies, Accessibilité
```

## Page d'accueil : sections

1. **Bandeau** : une phrase qui dit le métier et la zone (« Transport de palettes et lots complets depuis [ville], sur [zone] »),
   un bouton « Demander un devis », une photo réelle.
2. **Services** : 3 ou 4 blocs courts, chacun avec un lien vers sa page.
3. **Zone desservie** : carte ou liste des départements.
4. **Pourquoi nous** : 3 arguments vérifiables ([nombre de camions], [nombre de sites], [année de création]), fournis par le client.
5. **Références** : logos ou citations clients seulement avec accord écrit. Sinon, retire la section.
6. **Recrutement** : une phrase et un lien.
7. **Contact** : téléphone, adresse, horaires, formulaire court (nom, entreprise, email, téléphone, besoin).

## SEO local

**Google Business Profile (fiche d'établissement)**
- Nom : celui de l'enseigne réelle. Pas de mots-clés, slogan, ville ou forme juridique (SARL…) ajoutés, sauf s'ils figurent
  sur l'enseigne.
- Adresse : adresse réelle où l'on reçoit des clients, avec enseigne permanente. Pas de boîte postale ni de bureau virtuel.
  Une entreprise qui se déplace chez ses clients sans les recevoir masque son adresse et définit une zone desservie
  (environ deux heures de trajet maximum, sauf exception).
- Téléphone local contrôlé par l'entreprise, pas de numéro surtaxé. Site web de l'entreprise, pas un réseau social.
- Catégories : le moins possible, la plus précise pour décrire ce qu'est l'entreprise.
- Horaires : Google cite les services de transport parmi les activités qui ne devraient pas indiquer d'horaires. Vérifie la
  règle pour la catégorie choisie (à vérifier au cas par cas).
- Description : 750 caractères maximum, sans URL, HTML, promotion ni prix.
- Une seule fiche par site physique.

**NAP (Nom, Adresse, Téléphone)** : écrits exactement de la même façon sur le site (pied de page, page contact), la fiche Google,
les réseaux sociaux et les annuaires.

**Balises title et meta description**
- Google ne fixe pas de longueur : il tronque selon la largeur de l'écran. Reste concis.
- Title : unique par page, descriptif, sans répétition de mots-clés. Nom du site au début ou à la fin, séparé par « | » ou « - ».
  Exemple : « Messagerie palettes en [région] | [Nom de l'entreprise] ».
- Meta description : unique par page, résume vraiment la page, écrite pour un humain. Pas de suite de mots-clés.

**Données structurées LocalBusiness** (JSON-LD dans le `<head>`)
- Obligatoires : `name`, `address` (`PostalAddress`).
- Conseillées : `telephone` (avec indicatif pays), `url`, `geo` (latitude et longitude, au moins 5 décimales),
  `openingHoursSpecification`.
- Utilise le sous-type schema.org le plus précis s'il en existe un pour l'activité (à vérifier sur schema.org), sinon `LocalBusiness`.

```html
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "LocalBusiness",
  "name": "[Nom de l'entreprise]",
  "address": {
    "@type": "PostalAddress",
    "streetAddress": "[numéro et rue]",
    "addressLocality": "[ville]",
    "postalCode": "[code postal]",
    "addressCountry": "FR"
  },
  "telephone": "+33[numéro sans le 0]",
  "url": "https://[domaine]/"
}
</script>
```

## Mentions légales et RGPD (France)

**Mentions légales obligatoires** (loi n° 2004-575, dite LCEN), pour une société :
- dénomination sociale, forme juridique, montant du capital social ;
- adresse du siège, adresse email, numéro de téléphone ;
- numéro d'immatriculation au RCS et/ou au RNE ;
- numéro de TVA intracommunautaire, s'il existe ;
- nom du directeur de la publication (et du responsable de la rédaction, le cas échéant) ;
- hébergeur : nom ou dénomination, adresse, téléphone ;
- activité réglementée : nom et adresse de l'autorité qui a délivré l'autorisation (service-public cite la Dreal en exemple ;
  pour un transporteur, l'autorité et le numéro à afficher sont à vérifier avec le client).
- Sanction indiquée par service-public pour une société sans ces mentions : 375 000 € d'amende.

**Politique de confidentialité** (dès qu'un formulaire collecte des données) : identité du responsable de traitement, données
collectées, finalités, base légale, destinataires, durées de conservation, droits des personnes, possibilité de saisir la CNIL.

**Cookies et consentement (CNIL)**
- Consentement préalable pour les traceurs non essentiels (publicité, boutons de réseaux sociaux, pixels publicitaires).
- Refuser doit être aussi simple qu'accepter ; retirer son choix aussi simple que le donner, à tout moment (lien « Gérer mes cookies »).
- Information claire : finalités et identité des responsables.
- Mesure d'audience exemptée de consentement seulement si : usage limité à la mesure d'audience pour le seul éditeur,
  statistiques anonymes, pas de recoupement, pas de suivi sur d'autres sites. Durée de vie du traceur conseillée par la CNIL :
  par exemple 13 mois, sans prolongation automatique ; données conservées 25 mois maximum.
- Conserver le choix (acceptation ou refus) pendant 6 mois : bonne pratique citée par la recommandation CNIL (à vérifier dans le texte).

**Accessibilité** : service-public indique que, depuis le 28 juin 2025, un site réalisé par une PME doit être accessible aux
personnes handicapées. Périmètre exact pour un site vitrine B2B et exemptions : à vérifier.

**CGV** : facultatives en ligne pour des clients professionnels, mais à communiquer sur demande.

## Erreurs à éviter

- Page d'accueil qui parle de « solutions globales » sans dire ce qui est transporté ni où.
- Formulaire de devis trop long.
- NAP différents entre le site et la fiche Google.
- Mots-clés ajoutés au nom de la fiche Google : risque de suspension.
- Logos clients sans accord, chiffres non sourcés.
- Pixel publicitaire ou Google Analytics déposé avant consentement.
- Bouton « Tout refuser » absent ou caché.

## Check-list avant livraison

- [ ] Métier et zone compris en 5 secondes sur l'accueil.
- [ ] Bouton devis visible sur chaque page.
- [ ] Title et meta description uniques sur chaque page.
- [ ] NAP identiques partout.
- [ ] JSON-LD LocalBusiness avec `name` et `address`, testé dans l'outil de test des résultats enrichis de Google.
- [ ] Mentions légales complètes (liste ci-dessus), hébergeur compris.
- [ ] Politique de confidentialité liée depuis chaque formulaire.
- [ ] Bandeau cookies : accepter, refuser, personnaliser, au même niveau.
- [ ] Aucun chiffre, client ou témoignage non fourni : sinon, emplacement [à remplir].
- [ ] Textes en français correct, accents relus.

## Exemple complet : textes de l'accueil

- **Title** : « Transport routier et messagerie en [région] | [Nom de l'entreprise] »
- **Meta description** : « [Nom de l'entreprise], transporteur à [ville] : messagerie palettisée, lots complets et stockage sur
  [zone desservie]. Demandez votre devis en ligne. »
- **Bandeau (H1)** : « Vos palettes et vos lots complets, transportés depuis [ville] »
- **Sous-titre** : « Messagerie, affrètement et logistique sur [zone desservie], avec un interlocuteur unique. »
- **Bouton** : « Demander un devis »
- **Pourquoi nous** : « [nombre de camions] véhicules » ; « [nombre de sites] plateformes à [villes] » ; « Créée en [année] ».
- **Recrutement** : « Conducteurs, exploitants, caristes : rejoignez l'équipe. Voir les offres. »
- **Contact** : « [adresse], [code postal] [ville]. [téléphone]. Du [jour] au [jour], de [heure] à [heure]. »

## Sources

- Google Business Profile Help, « Consignes de représentation de votre établissement sur Google » : https://support.google.com/business/answer/3038177?hl=fr , consulté le 2026-12-17.
- Google Business Profile Help, « Edit your Business Profile » : https://support.google.com/business/answer/3039617?hl=en , consulté le 2026-12-17 via l'index de recherche (description : 750 caractères).
- Google Search Central, « Données structurées pour les établissements locaux (LocalBusiness) » : https://developers.google.com/search/docs/appearance/structured-data/local-business?hl=fr , consulté le 2026-12-17.
- Google Search Central, « Liens de titre dans les résultats de recherche » : https://developers.google.com/search/docs/appearance/title-link?hl=fr , consulté le 2026-12-17.
- Google Search Central, « Extraits et meta descriptions » : https://developers.google.com/search/docs/appearance/snippet?hl=fr , consulté le 2026-12-17.
- Entreprendre.Service-Public.gouv.fr, « Mentions obligatoires sur le site internet d'une entreprise » (vérifié le 13 octobre 2026) : https://entreprendre.service-public.gouv.fr/vosdroits/F37351 , consulté le 2026-12-17.
- Entreprendre.Service-Public.gouv.fr, « Gérer les cookies et autres traceurs sur le site internet d'une entreprise » : https://entreprendre.service-public.gouv.fr/vosdroits/F31228 , consulté le 2026-12-17.
- CNIL, « Cookies et traceurs : que dit la loi ? » : https://www.cnil.fr/fr/cookies-et-autres-traceurs/regles/cookies/que-dit-la-loi , consulté le 2026-12-17.
- CNIL, « Cookies : solutions pour les outils de mesure d'audience » : https://www.cnil.fr/fr/cookies-et-autres-traceurs/regles/cookies-solutions-pour-les-outils-de-mesure-daudience , consulté le 2026-12-17.
- CNIL, recommandation « cookies et autres traceurs » consolidée (PDF) : https://cnil-d10.cnil.fr/sites/default/files/2026-01/recommandation_cookies_consolidee.pdf , vu via l'index de recherche le 2026-12-17, non lu en entier (durée de 6 mois : à vérifier).
