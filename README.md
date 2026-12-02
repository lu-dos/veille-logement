# coloc-hunter

Veille automatique des annonces de location **2 chambres spacieuses / 3+ pièces, ≤ 1200 € tout compris**
dans le corridor utile entre **Pasteur (75015)** et **Orsay (91400)**, avec alerte sur téléphone.

Tourne toutes les **3 minutes sur un VPS** (cron), et sur le PC quand il est allumé
(tâche planifiée Windows `coloc-hunter`, toutes les 5 min — c'est lui qui voit Leboncoin).
La page publiée se **recharge toute seule** dès qu'une annonce paraît : rien à faire sur le
téléphone.

## Ce que ça fait

1. **Bien'ici** d'abord : API JSON publique (`realEstateAds.json`), sans navigateur ni compte.
   Un code postal → un `zoneId` (via `res.bienici.com/zones.json`), une requête pour les 38
   communes, triées par date de publication. C'est la source qui tourne **sur GitHub, PC éteint**.
2. Ouvre ensuite les pages de recherche **dans ton Brave réel** (CDP 9222) → pas de mur anti-bot, session normale.
   - **Leboncoin** : tri `sort=time`, donc les annonces les plus récentes passent en premier —
     les pages 1-2 suffisent à ne rien rater.
   - **PAP** (particulier à particulier) : pas d'API ni de RSS. La recherche utile est une
     URL canonique du type `…-g43124g43091…-3-pieces-jusqu-a-1200-euros`, où `g<id>` sont les
     identifiants géo PAP des communes. Ces identifiants sont relevés une fois dans
     `pap-geo.json` (`/json/ac-geo`), puis réutilisés : la table `code postal → id` que le site
     exposait avant répond désormais 403. PAP raisonne « aux alentours » : on ne garde que
     les codes postaux de `zones`. Comme PAP ne rend **qu'une page par tour** (15 cartes),
     les 40 communes sont interrogées par **groupes de 10 qui tournent** à chaque passage
     (`config.sources.pap.groups`) : en 4 tours, toute la zone a été vue.
3. Troisième famille de sources : **les réseaux d'agences** qui exposent encore leur catalogue.
   Aujourd'hui **Citya** (`lib/agences.mjs`) : `sitemap.location.xml` donne toutes les annonces
   (6 600+ URL), et chaque fiche porte un JSON-LD complet (loyer, pièces, surface, GPS, photos).
   Une fiche n'est téléchargée qu'**une seule fois** (cache `.state/citya-cache.json`), donc un
   tour normal coûte une requête. Le sitemap est mis à jour par Citya : c'est une source de
   **complément**, pas de temps réel.
   Les autres réseaux ont été sondés le 12/11/2026, résultat sans ambiguïté :

   | Site | Ce qui se passe |
   |---|---|
   | Century 21 | les URL de recherche par commune renvoient « page n'existe plus » ; `?ou=75015` renvoie une page générique sans prix |
   | SeLoger, Logic-Immo | page vide (DataDome) même depuis ton Brave connecté |
   | Foncia | 403 |
   | Guy Hoquet | certificat invalide sur `guyhoquet-immobilier.fr` |
   | Orpi | ne filtre plus par ville (« autour de moi », résultats nationaux) |
   | Stéphane Plaza, Arthurimmo, Laforêt, Nestenn | 404 sur les URL de recherche |
   | Paruvendu | OK mais ignore le code postal (liste nationale) et ses URL géo répondent 410 |
   | Vivastreet, Lodgis | aucune annonce exploitable sur le corridor |
   | Citya | OK : ~20 annonces dans le corridor, prix/pièces/surface/GPS/photos fiables |

   Conclusion utile : ces réseaux passent déjà, pour l'essentiel, par **Bien'ici** (qui agrège
   les annonces d'agences) et par Leboncoin. Citya est le seul qui ajoute des annonces
   *absentes des autres sources* sur ce corridor.
4. Extrait les champs structurés de chaque annonce (prix, surface, pièces, chambres, DPE/GES, lat/lon).
   Leboncoin et Bien'ici donnent les coordonnées ; les annonces PAP sont géocodées via la BAN ;
   Citya donne le GPS dans sa fiche.
5. Filtre dur : budget, pièces, chambres, chambre publiée < 10 m², surface < 35 m² (plancher technique), DPE/GES (E, F ou G écartés).
6. **Fusionne les doublons entre sites** (même code postal + même prix + même surface) et
   affiche les deux liens.
7. Calcule les temps de trajet réels :
   - **transports** vers Pasteur et vers Orsay — API Transitous (GTFS IDF, gratuite, sans clé)
   - **voiture** vers Étréchy — OSRM
8. Note chaque annonce sur 100 et pousse les meilleures sur le téléphone (ntfy).
9. Écrit `rapport.html` : **une seule liste** qui mélange retenus et hésitations, avec
   **les photos de l'annonce** (carrousel : flèches au survol, glisser au doigt, compteur
   `1/N`), le prix au m², les temps de trajet, **la date de publication** (`publiée il y a
   3 h`, badge `nouveau` sous 24 h) et **un badge cliquable par site où l'annonce existe**
   (Leboncoin orange, PAP bleu, Bien'ici vert, Citya ambre) : un tap ouvre l'annonce sur ce
   site-là. Un logement trouvé sur deux sites porte les deux badges, côte à côte.
10. Sur le téléphone, la liste est **triée par date de publication par défaut** (la plus
    récente en haut), avec six autres tris disponibles. Le choix est mémorisé.
11. Garde en mémoire ce que tu as déjà fait : annonce **vue** (dès que tu l'ouvres) et
    **postulé**. Compteur en haut, filtres `Tout / Pas encore vus / Postulés`.
    Sur le PC l'état vit côté serveur (`.cache/user-state.json`) et se partage avec le téléphone ;
    quand le PC est éteint, il reste dans le navigateur du téléphone.

Les alertes téléphone incluent aussi la **photo** (ntfy la télécharge et l'affiche dans la
notification), pour reconnaître une annonce d'un coup d'œil.

## Trois seaux, une seule liste

Les trois seaux existent toujours pour le calcul, mais l'affichage ne les sépare plus :
**retenus et hésitations sont mélangés**, du plus récent au plus ancien. Chaque carte porte
son code couleur et son étiquette dès le premier regard : liseré et pastille **verts =
Retenu**, **ambre = Hésitation**. Les annonces **trouvées par le téléphone** entrent dans
cette même liste, à leur place dans le tri par date, avec un liseré **bleu** et l'étiquette
`Téléphone`. Les écartés restent dans le bloc replié en bas de page, avec leur motif.

| Seau | Ce que ça veut dire | Alerte |
|---|---|---|
| **Retenus** | Tous les critères passent, aucun doute | push priorité haute |
| **Hésitation** | Ça pourrait coller, mais un point bloque ou manque | push discrète, préfixée `[a verifier]` |
| **Écartés** | Colocation, prix suspect, hors budget, trop petit, trajet rédhibitoire | rien, listés en bas du rapport |

Ce qui envoie une annonce en **hésitation** plutôt qu'en retenu :

- nombre de chambres **non précisé** dans l'annonce (fréquent) — à vérifier avant d'appeler
- surface non précisée
- prix **au-dessus du plafond** mais dans la tolérance (1200 → 1320 max)
- chambre annoncée entre 10 et 12 m², ou logement découpé en chambres trop petites
  (moins de 24 m² de logement par chambre)
- prix au m² **juste au-dessus** du plancher anti-arnaque (12-13,5 €/m²)
- trajet **un peu** au-delà de la limite (Pasteur 50-70 min, Orsay 75-95 min)
- note sous le seuil mais pas catastrophique

Au-delà de ces bornes, ce n'est plus une hésitation : c'est un non (trajet > limite + 20 min,
prix > plafond + 10 %, surface < 35 m², chambre publiée < 10 m²). La surface totale ne figure
pas dans cette liste : elle baisse la note mais n'écarte jamais une annonce. Le rapport affiche
le motif exact pour chaque hésitation, et la raison d'exclusion pour chaque annonce écartée.

## Filtrer, trier, écarter

Tout se fait à la main, sur le téléphone, sans PC : le rapport n'impose aucun filtre au
départ, il donne juste les outils pour réduire la liste à ce qui reste intéressant.

**Quatre boutons par annonce.** « ♥ J'aime », « Marquer vu », « J'ai postulé », et « Ça
m'intéresse pas ». Le cœur marque un coup de cœur : la carte garde un liseré rose et
l'annonce se retrouve dans l'onglet **♥ Aimées**. Aimer une annonce qu'on avait écartée la
remet automatiquement dans la liste. Le dernier bouton, lui, ne supprime rien : la carte part
dans un seau à part, barrée et en grisé, et le même bouton devient « Remettre dans la liste ».
Rien n'est perdu, tout est réversible.

**Filtres rapides**, en haut, à côté du compteur (`n` annonces · `n` aimées · `n` vues ·
`n` postulées · `n` sans intérêt) : `Tout` (par défaut, les annonces écartées à la main sont
masquées), `Pas encore vues`, `♥ Aimées`, `Postulées`, et `Sans intérêt` — c'est là qu'on
retrouve ce qu'on a poussé de côté, avec le bouton pour le remettre.

**Panneau « Filtres »**, replié par défaut. Les critères se cumulent, et un critère laissé
sur « tous » ne contraint rien :

| Critère | Effet |
|---|---|
| Recherche | texte libre, accents ignorés, plusieurs mots possibles : ville, titre, code postal, zone |
| Loyer max | 900 → 1 200 €, cache tout ce qui dépasse |
| Pièces min / Chambres min | 2, 3, 4 pièces / 1, 2, 3 chambres |
| Surface min | 40, 50, 60, 70 m² |
| Pasteur max / Orsay max | temps de trajet porte-à-porte plafonné |
| Site | Leboncoin, PAP, Bien'ici, Citya |
| Zone | une des zones de `config.json` présente dans la liste |
| parues depuis 24 h | uniquement les annonces fraîches |
| avec photo | écarte les annonces sans image |

Un critère ne fait **jamais** disparaître une annonce dont la valeur est inconnue (surface
non précisée, trajet non calculé) : elle reste visible, sinon les meilleures occasions
s'évaporeraient. Le résumé à côté du titre indique combien de filtres sont actifs
(`2 actif(s)`), et « Effacer les filtres » remet tout à zéro. La pastille de la liste passe
de `17` à `3 / 17` quand un filtre masque des cartes.

**Sept tris**, appliqués à la liste unique : `Date` (défaut), `Score`, `Prix ↑`, `Prix ↓`,
`Surface`, `Pasteur`, `Orsay`. Les tris par trajet placent les annonces sans trajet connu en
dernier. Les annonces trouvées par le téléphone suivent le même tri, elles sont simplement
insérées au fil de l'eau quand le bouton « Vérifier » les rapporte.

**Réglages mémorisés.** Filtres, tri et état « sans intérêt » sont écrits dans le
`localStorage` du navigateur : on retrouve la même vue en rouvrant la page, y compris après
un rechargement automatique. Quand le PC répond, « vu / postulé / sans intérêt » sont en plus
fusionnés avec son état (`/api/state`) ; PC éteint, l'état reste propre à l'appareil.

## Tailles des chambres

Quand le texte de l'annonce donne les dimensions, la carte affiche une ligne dédiée sous les
pastilles de trajet :

> Chambres : **12 m² · 11 m²**

Rien n'est estimé ni déduit de la surface totale : si l'annonce dit seulement « 3 pièces,
2 chambres, 52 m² », aucune ligne n'apparaît (le 52 m² est le logement, pas une chambre).
Les formulations reconnues : « chambre de 13 m² », « chambres de 11 et 12 m² »,
« chambre 1 : 12 m² », « 3 chambres de 9, 10 et 11 m² », « chambres (11 m² et 12 m²) ».
Quand une seule dimension est donnée pour plusieurs chambres, le rapport l'écrit
explicitement — `13 m² (1 sur 3)` — au lieu de laisser croire que les trois font 13 m².

Le calcul se fait à l'affichage (`lib/chambres.mjs`), donc il vaut aussi pour les annonces
déjà en mémoire et pour les annonces que le téléphone trouve lui-même dans Bien'ici, PC
éteint. Les alertes ntfy reprennent la même ligne quand l'information existe.

**Critère.** Un lit double (140 × 190) plus un bureau gaming demandent de la place : une
chambre publiée sous **10 m²** fait écarter l'annonce, entre **10 et 12 m²** elle part en
hésitation. La surface totale, elle, **ne rejette jamais** : un petit séjour avec deux
grandes chambres nous va. Elle pèse seulement sur la note — malus progressif de 0 à −18
points entre 70 et 40 m², divisé par quatre quand les tailles publiées prouvent que la
place est dans les chambres (toutes les chambres ≥ 14 m²). Sans taille de chambre publiée
(le cas le plus fréquent), le seul signal est le ratio : moins de **24 m² de logement par
chambre** part en hésitation « chambres probablement petites ».

## DPE et GES

Quand l'annonce les publie, la carte affiche deux pastilles colorées aux couleurs
officielles des classes A à G :

> **DPE** D · **GES** C

La valeur chiffrée (kWh/m²/an pour le DPE, kg CO₂/m²/an pour le GES) apparaît en
infobulle au survol, ou en appui long sur le téléphone.

- **Leboncoin** : attributs `energy_rate` et `ges` de la recherche.
- **Bien'ici** : `energyClassification`, `greenhouseGazClassification`, et leurs valeurs.
- **PAP / Citya** : lus dans le texte de l'annonce quand il l'écrit (`DPE : D`, `GES : B`).

Aucune estimation : sans classe explicite, la pastille reste absente. Les annonces déjà
en mémoire sont complétées au passage suivant ; la logique commune est dans `lib/dpe.mjs`.

**Critère dur** : DPE et GES doivent être **au moins D** (les deux). Une annonce qui publie
E, F ou G est écartée et apparaît dans la liste des annonces écartées avec le motif exact.
Une classe absente ne disqualifie pas — beaucoup d'annonces ne la publient pas, et exclure
ces logements viderait la liste ; la carte s'affiche alors sans pastille, à vérifier à
l'appel. Réglage : `energy.min_class` dans `config.json` (mettre `"G"` pour tout accepter).
Le même filtre s'applique aux annonces trouvées par le téléphone.

## Alertes téléphone

Canal : **ntfy** (gratuit, sans compte).

1. Installe l'app **ntfy** (iOS / Android).
2. Abonne-toi au topic : voir `notify.topic` dans `config.json`.
3. C'est tout — les alertes arrivent en push.

Pour changer de canal → `notify.provider` = `"telegram"` + `botToken` / `chatId`.
Le topic ntfy est public sur ntfy.sh : il est aléatoire, ne le partage pas.

### Boutons dans la notification

**Taper la notification** ouvre la fiche de l'annonce :
- PC allumé : la fiche servie par le PC (`/ad/<id>`) ;
- PC éteint : **la carte exacte du rapport publié** (`…/#a-<id>`), amenée à l'écran,
  marquée vue et mise en évidence — carrousel, prix au m², trajets, boutons `Vu` / `J'ai postulé`.

Les boutons de la notification dépendent de qui collecte :

| Collecteur | Boutons |
|---|---|
| PC (serveur local joignable) | `J'ai postulé`, `Pas postulé`, `Rapport` |
| VPS / runner (aucun serveur) | `Voir l'annonce`, `Rapport` |

Dans les deux cas le lien direct reste écrit en bas du texte, au cas où l'adresse fixe
serait momentanément indisponible.

Ce que ntfy **ne sait pas faire** : il affiche un titre, un texte, une photo et trois boutons.
Pas de filtre, pas de tri, pas de carrousel, pas d'historique « vu / postulé ». C'est un
avertisseur, pas l'application : la fiche complète reste le rapport, et un tap sur l'alerte
t'y amène directement sur la bonne carte.

### La fiche d'une annonce — c'est là que tu vois « déjà cliquée »

Une notification ntfy ne peut pas se modifier elle-même. Donc **taper une alerte n'ouvre plus
Leboncoin directement** : ça ouvre une fiche servie par le PC (`/ad/<id>`), et c'est cette
page qui te répond.

| Ce que tu vois | Quand |
|---|---|
| `Première ouverture` (jaune) | la première fois que tu ouvres l'annonce |
| `Déjà ouverte` (vert) + date + nombre d'ouvertures | à partir de la 2ᵉ fois |
| `Postulé` (violet) + date | si tu as coché « J'ai postulé » |

Sur la fiche : la photo en grand, prix au m², pièces/chambres, temps de trajet, puis trois
boutons — `Ouvrir l'annonce Leboncoin`, `J'ai postulé` (qui devient `Annuler « postulé »`), et
`Retour au rapport`. Les boutons de la notification (`J'ai postulé` / `Pas postulé` / `Rapport`)
tapent directement sur le même état.

### Suivre une candidature — postulé, visite, réponse

Dès que tu appuies sur `J'ai postulé` dans le rapport, un bloc de suivi apparaît sous la carte :

| Étape | Ce que ça affiche |
|---|---|
| `Postulé` | la date du clic |
| `Visite prévue` | un champ date + heure ; la carte porte alors `Visite 05/12 14:30` |
| `Visite faite` | la date de la visite |
| `Réponse positive` / `Réponse négative` | la suite de la visite |

Les visites à venir sont rappelées **en haut de la page**, triées par date ; un clic dessus
saute à l'annonce. Le même choix existe sur la fiche (`Enregistrer la visite`), et l'état
le plus récent gagne quand le téléphone et le PC se synchronisent.

### Quand le tunnel tombe

Les tunnels Cloudflare gratuits se font révoquer au bout d'un moment (le nom disparaît du DNS
alors que le processus tourne encore). Le superviseur vérifie donc l'URL publique toutes les
45 s et relance `cloudflared` si elle ne répond plus. Comme l'adresse change, il envoie **un
seul** message `Nouvelle adresse du rapport` — pas de re-spam des annonces. Les boutons des
alertes plus anciennes pointent alors dans le vide : ouvre le rapport par le lien fixe.

## Adresse fixe : GitHub Pages + copie de secours

Le lien à garder sur le téléphone — celui qui ne change **jamais** :

**https://lu-dos.github.io/veille-logement/**

Copie de secours, sur un hébergeur indépendant de GitHub :

**https://veille-logement-ludo.surge.sh/**

Les deux servent exactement le même fichier, publié au même moment. Le 11/11 vers 22 h,
GitHub a eu une panne majeure (`Actions` et `Pages` en `major_outage`) : le premier lien
répondait 404. C'est pour ça que le second existe — il a continué de marcher pendant la panne.

`publish.mjs` fait les deux à chaque fois : copie `rapport.html` dans `index.html`, pousse
sur le dépôt `lu-dos/veille-logement` (public, `noindex`) et envoie le même fichier sur
surge.sh. Il ne publie que **si le contenu a changé** (empreinte des annonces, pas
l'horodatage) : la collecte peut tourner toutes les 3 minutes sans 480 déploiements par jour.
Un marqueur de vie repart quand même toutes les 12 minutes, pour que les autres collecteurs
sachent que cette machine est vivante.

L'empreinte est aussi écrite dans la page (`<meta name="veille-build">`) : le téléphone la lit
une fois par minute et **se recharge tout seul** quand elle change (l'adresse garde son `#a-<id>`).

- GitHub : un seul commit, réécrit à chaque fois (`commit --amend` + `push --force`).
  Le déploiement passe par un workflow GitHub Actions (`.github/workflows/pages.yml`) :
  le build « legacy » de Pages échouait avec un `Page build failed.` sans détail.
- surge.sh : compte gratuit `ludorouge7@gmail.com`, adresse vérifiée (un compte non vérifié
  voit ses projets supprimés). Token dans `.cache/surge-token.txt`, à régénérer avec
  `node switch-pages.mjs`-like : `POST https://surge.surge.sh/token` en Basic auth.
- QR à scanner : `rapport-qr.png` (`node make-qr.mjs`).

Ce que la page publiée sait faire PC allumé / PC éteint :

| Sur l'adresse fixe | PC allumé | PC éteint |
|---|---|---|
| Photos, prix, trajets, tri par date | ✅ | ✅ |
| Boutons « vu / postulé / sans intérêt » | ✅ et synchronisés avec le PC | ✅ mais **locaux au navigateur** |
| Cœur « j'aime » | ✅ synchronisé avec le PC | ✅ local, gardé sur le téléphone |
| Filtres, tris, seau « sans intérêt » | ✅ | ✅ (locaux, gardés sur le téléphone) |
| Fiche détaillée `/ad/:id` | ✅ | ❌ (elle existe seulement sur le PC) |
| Nouvelles annonces (toutes sources) | ✅ VPS/PC toutes les 3-5 min, page rechargée seule | ✅ VPS toutes les 3 min, page rechargée seule |
| Nouvelles annonces **Bien'ici** | ✅ idem | ✅ quand tu appuies sur « Vérifier les nouvelles annonces » |

La page publiée sait aussi chercher elle-même dans l'API Bien'ici (CORS ouvert), avec les
mêmes règles de filtre, et insère les annonces publiées depuis ta dernière visite **dans la
liste unique**, à leur place dans le tri par date, avec un liseré bleu et l'étiquette
`Téléphone` (plus de section séparée en haut de page). Cette recherche ne part **que sur
demande** : à l'ouverture il ne se passe rien, et aucune requête n'est envoyée en
arrière-plan. C'est le bouton « Vérifier les nouvelles annonces » qui déclenche tout, une
fois, quand tu le veux.

La page publiée lit `tunnel.txt` pour retrouver le PC : s'il répond, l'état « vu / postulé »
est fusionné dans les deux sens ; sinon elle continue avec le `localStorage` du téléphone.

## Commandes

```powershell
cd C:\Users\Ludo\projets\coloc-hunter
node run.mjs              # run normal (notifie les nouveautés)
node run.mjs --dry        # simule, n'envoie rien
node run.mjs --no-notify  # collecte + rapport, sans push
node run.mjs --no-browser # seulement Bien'ici (aucun Brave)
node resend.mjs           # renvoie toutes les annonces connues (avec photo)
node resend.mjs --surs    # renvoie seulement les "retenus"
node seed-state.mjs       # aligne la memoire du runner sur celle du PC
node deploy-agent.mjs     # pousse code + config + workflows vers le depot
node publish-only.mjs     # republie rapport.html tel quel (apres une modif du gabarit)
node server.mjs           # sert le rapport + l'API d'etat (port 8787)
node tunnel.mjs           # superviseur : serveur + tunnel public, singleton
```

Variables d'environnement qui changent le comportement (utilisées par le VPS) :

| Variable | Effet |
|---|---|
| `PW=1` | Chromium local (Playwright) au lieu du Brave du PC |
| `NO_LEBONCOIN=1` | saute Leboncoin (403 DataDome depuis une IP datacenter) |
| `NO_SERVER=1` | pas de serveur local : les boutons renvoient vers la page publiée |
| `PUBLISH_LOCAL=1` | écrit `index.html` à la racine du dépôt (le workflow commite) |
| `HEARTBEAT=1` + `HEARTBEAT_HOST=vps` | déclare ce collecteur vivant dans `heartbeat.json` |
| `STATE_DIR=.state` | mémoire dans le dépôt (`.state/`) au lieu de `.cache/` |
| `OWN=vps` + `DEFER_TO=pc` | je m'efface devant le PC s'il a publié il y a moins de 15 min |

Collecte sans PC : le **VPS** (`ludo@10.200.114.203`) toutes les 3 minutes.

```bash
ssh -i 'C:/Users/Ludo/.ssh/id_ed25519_ludo' ludo@10.200.114.203
cd ~/veille-logement && bash ci/vps-run.sh      # un tour à la main
tail -f ~/veille-logement.log                   # journal du cron
crontab -l                                      # */3
```

Le runner GitHub reste un filet de sécurité :

```powershell
gh workflow run collect.yml --repo lu-dos/veille-logement   # force un tour maintenant
gh run list --repo lu-dos/veille-logement --limit 5         # voir les derniers tours
gh run view --repo lu-dos/veille-logement --log             # journal detaille
```

Tâches planifiées :

```powershell
# veille : analyse les annonces toutes les 5 min
Start-ScheduledTask -TaskName coloc-hunter
Get-ScheduledTaskInfo -TaskName coloc-hunter

# acces telephone : relance serveur + tunnel toutes les 2 min (silencieux)
Start-ScheduledTask -TaskName coloc-hunter-keepalive
Get-ScheduledTaskInfo -TaskName coloc-hunter-keepalive

Get-Content logs\run.log -Tail 40            # journal de veille
Get-Content .cache\tunnel.out.log -Tail 20   # journal du tunnel
Unregister-ScheduledTask -TaskName coloc-hunter          # arreter la veille
Unregister-ScheduledTask -TaskName coloc-hunter-keepalive # couper l'acces telephone
```

## Réglages — `config.json`

| Clé | Rôle |
|---|---|
| `budget.max_total_eur` | plafond loyer **total** pour 2 (1200) |
| `budget.target_total_eur` | cible confort (1100) |
| `requirements.min_rooms` / `min_bedrooms` | critères durs : 3 pièces, 2 chambres |
| `requirements.min_bedroom_m2` | chambre confortable (12 m²) : en dessous, hésitation |
| `energy.min_class` | DPE **et** GES minimum (D). E, F ou G = écartée ; classe absente = acceptée |
| `anchors.pasteur` / `anchors.orsay` | points d'arrivée + `max_min` toléré |
| `car_anchor` | Étréchy, bonus/malus voiture (`weight`) |
| `scoring.notify_threshold` | note minimale pour être retenu (55) |
| `scoring.maybe_gap` | écart de note sous lequel on garde en hésitation (20) |
| `scoring.notify_maybe` | notifier aussi les hésitations (`true`) |
| `scoring.max_maybe_alerts_per_run` | plafond de push hésitation par run (3) |
| `tolerances.price_over_pct` | dépassement de budget encore acceptable (10 %) |
| `tolerances.surface_min_hard` | plancher technique : sous 35 m², un 3 pièces 2 chambres n'existe pas |
| `tolerances.bedroom_min_hard` | chambre publiée en dessous de laquelle on écarte (10 m²) |
| `tolerances.surface_per_bedroom_min` | m² de logement par chambre sous lesquels on doute (24) |
| `tolerances.transit_over_min` | minutes de trajet au-delà desquelles on écarte (20) |
| `zones[].locations` | villes surveillées, format Leboncoin `Ville_CP` (10 max par zone) |

Ajouter une ville = ajouter `"Ville_CP"` dans une zone. Leboncoin accepte 10 localisations
par recherche, d'où le découpage en zones.

## Détail important : colocation exclue

Une annonce « chambre dans un 4P » est à **prix par personne**. Le script ne les veut plus du
tout — le but est un **logement entier** avec 2 chambres, pas une chambre dans un appartement
partagé.

Deux garde-fous, appliqués avant tout calcul de trajet :

1. **Détection coloc** — mots-clés (`chambre`, `coloc`, `colocation`, `colocataire`) ou prix
   incohérent avec la surface / le nombre de pièces.
2. **Plancher de prix au m²** — `scam.min_eur_per_m2` (12 par défaut). Sous 12 €/m² en IDF,
   un logement entier n'existe pas : c'est une chambre au détail ou une arnaque.
   Les vrais T3 de la zone tournent entre **15 et 23 €/m²** — la marge est nette.

Les annonces écartées restent visibles en bas de `rapport.html`, avec la raison
(« colocation / chambre au détail », « prix suspect (7.4 €/m²) ») pour que tu puisses vérifier
que le filtre ne jette rien de bon.

## Limites assumées

- **Trois sources** : Bien'ici (API JSON), PAP (Chromium), Leboncoin (Brave du PC).
  SeLoger est protégé (DataDome). Pour en ajouter une, duplique `lib/pap.mjs` :
  `collectX(tab, opts)` doit renvoyer des annonces normalisées
  (`id`, `subject`, `price`, `zip`, `rooms`, `bedrooms`, `surface`, `images`, `source`).
- **PAP ne donne pas la date de publication** dans la liste : ces annonces affichent
  `date inconnue` et passent en fin de tri « Date de publication ».
- **PAP depuis le VPS** : Cloudflare n'accorde qu'**une requête par contexte de navigation**
  (la deuxième part en 403 « Just a moment… »). D'où `freshExtract` dans `lib/pw.mjs` : un
  contexte neuf pour la page de résultats, puis jeté. Une seule page par tour, soit 15 cartes —
  d'où les groupes de communes qui tournent : en 4 tours de 3 min, les 40 communes sont vues.
- **Leboncoin reste sur le PC** : DataDome refuse l'IP du VPS comme celle des runners
  (vérifié en `curl` et avec un vrai Chromium). Aucun contournement propre.
- **Identifiants géo PAP** : `pap-geo.json` a été relevé le 12/11/2026 via `/json/ac-geo`
  (`q=Ville CP` → champ `id`). Si PAP les change, refaire ce relevé.
- Les temps de trajet sont calculés pour un **jour ouvré 9h00** en transports.
- Le scraping de pages publiques reste sous ta responsabilité vis-à-vis des CGU du site ;
  le rythme (1 run / 3 min, 1 page PAP + l'API Bien'ici) reste celui d'un usage humain.
  La publication, elle, ne part que quand le contenu change.

## Disponibilité : ni le PC ni le téléphone ne sont nécessaires

| Situation | Résultat |
|---|---|
| **PC éteint** | ✅ **VPS toutes les 3 min** : Bien'ici + PAP, rapport, photos, tri par date, notifications ntfy, publication Pages + surge |
| PC allumé, session ouverte | ✅ pareil, **plus** Leboncoin et la fiche détaillée `/ad/:id` ; le VPS s'efface |
| VPS en panne | ✅ runner GitHub (Bien'ici seul) ; et la page du téléphone cherche dans Bien'ici au clic sur « Vérifier » |

Trois collecteurs, un seul actif à la fois — chacun lit `heartbeat.json` et sait devant qui
il s'efface :

1. **Le PC** (tâche planifiée `coloc-hunter`, toutes les 5 min) interroge Leboncoin + PAP
   dans le vrai Brave, plus Bien'ici en JSON. C'est le patron : personne ne l'attend.
2. **Le VPS** (cron `*/3`, `ci/vps-run.sh`) prend le relais dès que le PC n'a rien publié
   depuis 15 min. Il collecte Bien'ici + PAP dans un Chromium local, publie et pousse.
3. **Le runner GitHub** (workflow `collect`, cron `*/15`) ne collecte que si **ni** le PC
   **ni** le VPS n'ont publié depuis 40 min. Dernier filet, Bien'ici seulement.

Le tri se fait sur le champ `host` de `heartbeat.json` (`pc`, `vps`) : `ci/skip.mjs` ne
s'efface jamais devant lui-même, sinon le VPS se mettrait en veille tout seul.

La mémoire des annonces vit à deux endroits : `.cache/store.json` sur le PC, `.state/store.json`
dans le dépôt (VPS et runner). `publish.mjs` fusionne les deux à chaque publication : une
annonce notifiée par le VPS ne repart pas sur le téléphone quand le PC reprend.

Ce qui **exige encore le PC** : la fiche `/ad/:id` et la synchronisation de l'état « vu /
postulé » avec le PC (sur le téléphone il reste dans le navigateur). Le rapport publié, lui,
est complet sans lui.
Pour couper le blocage de veille : `"options": { "keepAwake": false }` dans `config.json`.
