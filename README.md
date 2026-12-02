# Voir un chemin — perception humaine de la percolation

Expérience de psychologie cognitive exécutable dans un navigateur : le participant regarde un pavage dont les cellules
s’allument une à une et doit détecter l’instant où un **chemin continu de cellules actives relie le bord gauche au bord droit**
(percolation de sites). On mesure le délai entre l’instant mathématique de percolation $t_c$ et la réponse, selon la
géométrie du pavage, la dynamique (monotone ou réversible), la finesse de la grille et le contraste figure-fond ; deux
conditions en choix forcé testent la mémoire iconique et l’effet d’un masque visuel.

- **Passer l’expérience** : `https://<utilisateur>.github.io/<depot>/` (≈ 12 min, ordinateur avec clavier recommandé).
- **Code source** : HTML/CSS/JavaScript sans dépendance ni compilation ; `index.html` s’ouvre aussi localement par double-clic.

## 1. Plan expérimental

Tutoriel (démonstration animée, exemples, 2 essais d’entraînement), puis 9 vagues de 8 essais (72 essais) **en ordre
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
| 8 Mémoire iconique | carrés 30 × 20 | monotone, arrêt à $t_c \pm 250$ ms puis **écran noir** 300 ms | 2AFC : F = non, J = oui |
| 9 Masquage | carrés 30 × 20 | monotone, arrêt à $t_c \pm 250$ ms puis **masque de bruit** 300 ms | 2AFC |

Dans les vagues 8-9, les conditions « avant » et « après » sont équilibrées (4 + 4) et mélangées. Dans chaque vague,
les instants $t_c$ sont stratifiés : une valeur uniforme dans chacune des 8 tranches de $[3{,}0 ; 4{,}5]$ s.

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
$$t_j = t_{\text{cible}} + \frac{j - j_c}{R}, \qquad t_{\text{cible}} \in [3{,}0 ; 4{,}5]\ \text{s}.$$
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
| `rt_ms`, `statut` | $t_{\text{rep}} - t_c$ affiché ; `reussi`, `anticipe`, `rate` (pas de réponse en 6 s), `interrompu` |
| `condition_2afc`, `reponse_2afc`, `correct`, `rt_2afc_ms` | vagues 8-9 : `avant_tc-250` / `apres_tc+250`, OUI/NON |
| `t_stop_effectif_ms`, `duree_post_ms`, `percole_a_l_arret` | contrôle de l’arrêt et de l’écran noir/masque |
| `densite_initiale`, `densite_tc`, `densite_reponse`, `percole_a_la_reponse` | état du stimulus |
| `duree_frame_ms`, `frames_lentes` | période d’image médiane et nombre d’images > 1,5 période |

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
js/data.js          session, CSV, envoi
js/experiment.js    déroulé (accueil, tutoriel, vagues, fin)
apps-script/Code.gs réception dans Google Sheets
tests/              node tests/test_core.js ; node tests/test_apps_script.js
```

`test_core.js` vérifie notamment l’absence de chevauchement des pavages, la symétrie de l’adjacence, l’accord entre
l’Union-Find réversible et un parcours en largeur indépendant à chaque événement, l’égalité $t_{j_c} = t_{\text{cible}}$,
la non-percolation de l’état initial et l’état attendu aux instants $t_c \pm 250$ ms.

## 6. Analyse (à compléter)

Exclusions usuelles : réponses de moins de 150 ms après $t_c$ (anticipations physiologiques), essais `interrompu`,
participants avec `frames_lentes` élevé. Comparaisons prévues : `rt_ms` et taux d’anticipation par vague (modèle mixte
avec effet aléatoire participant), sensibilité $d'$ des vagues 8 et 9.
