# Voir un chemin — perception humaine de la percolation

Expérience de psychologie cognitive exécutable dans un navigateur : le participant regarde un pavage dont les cellules
s’allument une à une et doit détecter l’instant où un **chemin continu de cellules actives relie le bord gauche au bord droit**
(percolation de sites). On mesure le délai entre l’instant mathématique de percolation $t_c$ et la réponse, selon la
géométrie du pavage, la dynamique (monotone ou réversible), la finesse de la grille et le contraste figure-fond ; deux
conditions en choix forcé testent la mémoire iconique et l’effet d’un masque visuel.

- **Passer l’expérience** : `https://<utilisateur>.github.io/<depot>/` (≈ 12 min, ordinateur avec clavier recommandé).
- **Code source** : HTML/CSS/JavaScript sans dépendance ni compilation ; `index.html` s’ouvre aussi localement par double-clic.

## 1. Plan expérimental

Tutoriel (démonstration animée avec aide visuelle verte, consigne de stratégie, exemples, 2 essais d’entraînement), puis 9 vagues de 8 essais (72 essais) **en ordre
aléatoire propre à chaque participant**.

| Vague | Pavage | Dynamique | Tâche |
|---|---|---|---|
| 1 Référence | carrés 30 × 20 | monotone | temps de réaction (Espace) |
| 2 Réversibilité | carrés 30 × 20 | 20 % des événements sont des extinctions | TR |
| 3 Haute résolution | carrés 72 × 48 | réversible (20 %) | TR |
| 4 Hexagonal | ≈ 625 hexagones | monotone | TR |
| 5 Triangulaire | ≈ 620 triangles équilatéraux | monotone | TR |
| 6 Penrose | ≈ 610 triangles de Robinson (triangles et gnomons d’or) | monotone | TR |
| 7 Inversion | carrés 30 × 20, cellules actives **noires** sur fond blanc | monotone | TR |
| 8 Mémoire iconique | carrés 30 × 20 | monotone, arrêt à $t_c \pm 500$ ms puis **écran noir** 120 ms | 2AFC : F = non, J = oui |
| 9 Masquage | carrés 30 × 20 | monotone, arrêt à $t_c \pm 500$ ms puis **masque de blocs aléatoires** (grain 30 px) 120 ms | 2AFC |

Dans les vagues 8-9, les conditions « avant » et « après » sont équilibrées (4 + 4) et mélangées ; un rappel discret
précède ces vagues (« Les essais sont indépendants : ne cherchez pas à équilibrer vos réponses Oui/Non… », texte
modifiable : `ANTI_BIAS_NOTE`). Dans chaque vague, les instants $t_c$ sont stratifiés : une valeur uniforme dans chacune
des 8 tranches de $[2{,}5 ; 4{,}0]$ s, de sorte que le participant dispose toujours d’au moins 4 s de lecture après $t_c$
avant le plafond de 8 s.

**Tutoriel.** La démonstration colore en **vert** les plus gros blocs de cellules actives reliés au bord gauche ou au
bord droit (au moins `GREEN_MIN_SIZE` = 3 cellules) ; les cellules actives isolées restent blanches et le chemin final
est surligné en jaune. Cette aide n’existe que dans le tutoriel : les vagues d’expérience (et l’entraînement) sont
strictement noir et blanc. Un encadré rappelle la stratégie : repérer les grands blocs déjà formés à gauche et à droite,
surveiller les petits espaces vides entre eux et appuyer dès que le dernier pont se ferme.

**Pénalité d’anticipation.** Un appui avant l’instant $t_c$ affiché (statut `anticipe`) bloque l’essai suivant pendant
1,5 s sous un cadre et un bandeau rouges (« TROP TÔT ! Le chemin n’était pas encore relié (+1,5 s) »), afin de décourager
les réponses fondées sur la seule densité de cellules allumées.

## 2. Stimulus

**Cellules et adjacence.** Le cadre est le rectangle $[0, 1{,}5] \times [0, 1]$ (unités normalisées). Deux cellules sont
adjacentes si elles partagent un segment de bord de longueur non nulle ; un contact par un sommet ne compte pas (règle
expliquée au participant). Une cellule touche le bord gauche si elle possède une arête de longueur non nulle sur $x = 0$.
Les cellules coupées par le cadre sont conservées si au moins 40 % de leur aire est visible, sinon elles restent
inactives. Toutes les cellules ont la même aire moyenne que les carrés de référence (côté $1{,}5/30$).
Seuils empiriques mesurés sur ces pavages finis (densité au premier instant de percolation, 300 tirages) :
carrés 30 × 20 : 0,617 ; carrés 72 × 48 : 0,603 ; hexagones : 0,529 ; triangles : 0,716 ; Penrose : 0,755.

**Dynamique.** Depuis la grille vide, on tire des événements : allumage d’une cellule inactive uniforme (probabilité
$1-q$) ou extinction d’une cellule active uniforme (probabilité $q$ ; $q = 0$ dans les vagues monotones, $q = 0{,}2$
dans les vagues 2-3). La connexion gauche–droite est suivie par Union-Find avec deux nœuds virtuels (algorithme de
Newman–Ziff lorsque $q = 0$) ; après une extinction, l’Union-Find est reconstruit. On note $j_c$ l’indice du premier
événement après lequel la configuration percole.

**Contrôle de $t_c$.** Les événements sont cadencés à débit constant $R = \mathrm{RATE}\cdot n/(1-2q)$ (la densité
nette croît de RATE = 0,06 par seconde) et datés par
$$t_j = t_{\text{cible}} + \frac{j - j_c}{R}, \qquad t_{\text{cible}} \in [2{,}5 ; 4{,}0]\ \text{s}.$$
Les événements de date $t_j \le 0$ forment l’état initial, qui ne percole jamais puisque $j_c$ est le premier instant de
percolation. *Exemple* : $n = 600$, $q = 0$, donc $R = 36$ événements/s ($1/R \approx 27{,}8$ ms) ; si $j_c = 370$ et
$t_{\text{cible}} = 3{,}5$ s, alors $t_{244} = 3500 - 126/36 \cdot 1000 = 0$ : les événements $0, \dots, 244$ forment l’état
initial (245 cellules blanches, densité 0,41), l’événement 245 est dessiné vers 27,8 ms et l’événement critique 370 est
daté 3500 ms exactement.

**Rendu.** Chaque pixel physique du cadre est attribué une fois pour toutes à la cellule contenant son centre ; une
cellule est repeinte en écrivant ses pixels dans un `ImageData`. Il n’y a donc aucun anticrénelage : deux cellules
voisines de même couleur fusionnent sans liseré parasite.

## 3. Chronométrie et données

Tous les instants sont pris sur l’horloge `performance.now()` : horodatage `requestAnimationFrame` des images,
`event.timeStamp` des touches. Un événement de date $t_j$ est dessiné à la première image d’instant écoulé $\ge t_j$ ;
$t_c$ affiché $-$ $t_c$ prévu est donc compris entre 0 et une période d’image (16,7 ms à 60 Hz). Le temps de réaction
`rt_ms` est mesuré depuis l’image où l’événement critique est dessiné ; la latence propre de l’écran et du clavier
(typiquement 10 à 50 ms, constante pour un même poste) n’est pas mesurable dans un navigateur.

Une ligne par essai est envoyée à la fin vers une feuille Google Sheets (Apps Script), avec repli : bouton de
téléchargement CSV en cas d’échec, envoi partiel par `sendBeacon` si la page est fermée avant la fin (`complet = 0`).

| Colonne | Contenu |
|---|---|
| `participant_id`, `code_groupe`, `age` | identifiant anonyme aléatoire, code groupe nettoyé (`#X24`), âge déclaré |
| `resolution_ecran`, `dpr`, `fenetre`, `navigateur`, `systeme`, `plein_ecran` | contexte matériel |
| `vague`, `nom_vague`, `ordre_vague`, `essai` | vague 1-9 (0 = entraînement), rang de la vague, essai 1-8 |
| `graine_session`, `graine_essai` | graines permettant de régénérer exactement le stimulus |
| `t_debut_epoch_ms`, `t_c_epoch_ms`, `t_rep_epoch_ms` | instants absolus (ms depuis 1970, au dixième) |
| `t_c_prevu_ms`, `t_c_affiche_ms`, `t_rep_ms` | instants relatifs au début de l’animation |
| `rt_ms`, `rt_prevu_ms` | $t_{\text{rep}} - t_c$ affiché (depuis l’image où l’événement critique est dessiné) ; idem par rapport au $t_c$ prévu |
| `statut` | `reussi`, `reussi_apres_rupture`, `anticipe`, `rate` (pas de réponse en 8 s), `interrompu` |
| `penalite_ms` | 1500 si `statut = anticipe`, sinon 0 |
| `condition_2afc`, `reponse_2afc`, `correct`, `rt_2afc_ms` | vagues 8-9 : `avant_tc-500` / `apres_tc+500`, OUI/NON |
| `t_stop_effectif_ms`, `duree_post_ms`, `percole_a_l_arret` | contrôle de l’arrêt et de l’écran noir/masque |
| `densite_initiale`, `densite_tc`, `densite_reponse`, `percole_a_la_reponse` | état du stimulus |
| `duree_frame_ms`, `frames_lentes` | période d’image médiane et nombre d’images > 1,5 période |

**Statuts.** `reussi` : appui à partir de $t_c$ affiché alors que le chemin est présent. `reussi_apres_rupture` : vagues
réversibles uniquement (2-3), appui après $t_c$ mais alors qu’une extinction a rompu le chemin (`percole_a_la_reponse = 0`) ;
`anticipe` : appui avant $t_c$ ; `rate` : aucun appui en 8 s ; `interrompu` : onglet masqué ou fenêtre quittée pendant l’essai.
La logique de classement est isolée dans `js/scoring.js` (fonctions pures, testées sous Node). Le script d’analyse exclut
par défaut `reussi_apres_rupture` des statistiques de TR et le compte à part.

## 4. Déploiement

1. **Google Sheets.** Créer une feuille, puis *Extensions → Apps Script* ; coller `apps-script/Code.gs`, enregistrer.
   *Déployer → Nouveau déploiement → Application Web* ; *Exécuter en tant que* : moi ; *Qui a accès* : tout le monde.
   Autoriser, copier l’URL terminée par `/exec` et la coller dans `js/config.js` (`APPS_SCRIPT_URL`). Ouvrir cette URL
   dans un navigateur doit afficher `{"status":"ok", …}`. Après toute modification du script, publier une *nouvelle
   version* du déploiement (sinon l’ancienne reste servie).
2. **GitHub Pages.** Pousser le dépôt, puis *Settings → Pages → Deploy from a branch → main / (root)*.
3. **Lien par groupe.** `https://…/?groupe=FOOT` pré-remplit le code groupe (utile avec un QR code lors d’un événement).
4. **Test local.** Ouvrir `index.html` ; sans URL configurée, l’envoi échoue proprement et propose le CSV.

## 5. Structure et tests

```
index.html, css/style.css
js/config.js        paramètres et définition des vagues
js/rng.js           générateur reproductible, identifiants
js/tilings.js       pavages, découpe au cadre, graphe d'adjacence
js/percolation.js   Union-Find, historiques, calendrier de t_c, plus court chemin (BFS)
js/renderer.js      rendu par carte d'étiquettes, masque
js/scoring.js       classement des essais (statuts, 2AFC), fonctions pures
js/data.js          session, CSV, envoi
js/experiment.js    déroulé (accueil, tutoriel, vagues, pénalité, fin)
apps-script/Code.gs réception dans Google Sheets (les colonnes manquantes sont ajoutées automatiquement)
analysis/           analyse.py, requirements.txt
tests/              node tests/test_core.js ; node tests/test_scoring.js ; node tests/test_apps_script.js
```

`test_core.js` vérifie notamment l’absence de chevauchement des pavages, la symétrie de l’adjacence, l’accord entre
l’Union-Find réversible et un parcours en largeur indépendant à chaque événement, l’égalité $t_{j_c} = t_{\text{cible}}$,
la non-percolation de l’état initial et l’état attendu aux instants $t_c \pm 500$ ms ; `test_scoring.js` vérifie la table de classement des essais, le calcul des blocs verts (exemple minimal 4 × 3 vérifiable à la main, chemin ⊂ blocs verts à $t_c$ sur 200 tirages) et les paramètres V2.

## 6. Analyse

```
pip install -r analysis/requirements.txt
python analysis/analyse.py donnees.csv --out resultats --min-rt 150 --version 2
```

Entrée : export CSV (ou .xlsx) de la feuille Google Sheets, une ligne par essai. Options : `--min-rt` (seuil en ms sous
lequel une réponse « réussie » est jugée physiologiquement impossible, défaut 150), `--version` (filtre sur la version de
l’expérience ; utile si des données V1 et V2 sont mélangées), `--groupe` (filtre sur le code groupe),
`--include-incomplete`, `--exclude-participants`, `--exclude-trials` (liste `participant:essai_global`).

Le script (1) nettoie : suppression des entraînements, des essais `interrompu`, des doublons d’envoi et des participants
incomplets, avec journal des exclusions ; (2) pour les vagues 1-7, donne TR moyen/médian/écart-type, répartition des
statuts, taux d’anticipation et de manque avec intervalle de Wilson à 95 %, contrastes planifiés (Wilcoxon sur médianes
individuelles à partir de 6 participants, sinon Mann–Whitney exploratoire sur les essais) corrigés par Holm, test de
Friedman ; (3) pour les vagues 8-9, table de contingence, sensibilité $d' = z(H) - z(F)$ et critère
$c = -\tfrac{1}{2}(z(H) + z(F))$ avec correction log-linéaire $(k + 0{,}5)/(n + 1)$, test binomial, comparaison des vagues 8 et 9,
temps de décision ; (4) contrôle la qualité technique (écart $t_c$ affiché − prévu, images lentes, durée de l’arrêt et de
l’écran noir). Les tableaux sont écrits en CSV dans le dossier `--out`, avec `essais_nettoyes.csv`.

## 7. Limites connues

- $d'$ et $c$ supposent que « oui » = chemin présent à l’arrêt (`percole_a_l_arret`) ; les conditions `avant`/`après` sont
  équilibrées par construction (4 + 4), ce que la consigne de non-compensation ne dit pas au participant.
- La durée post-arrêt est quantifiée à la période d’image : 116,7 ms à 60 Hz, 125 ms à 120 Hz ; `duree_post_ms` est enregistrée.
- Le grain du masque (30 px CSS) n’égale la taille d’une cellule qu’à environ 1366 × 768 ; sur un écran plus grand le
  masque est relativement plus fin.
- La latence écran + clavier n’est pas mesurable dans un navigateur ; elle est constante à poste fixe, donc les
  comparaisons intra-participant ne sont pas affectées.
