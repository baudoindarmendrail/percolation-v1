/*
 * Configuration de l'expérience « Voir un chemin » (perception de la percolation).
 * Seule APPS_SCRIPT_URL doit obligatoirement être renseignée avant déploiement.
 * Unités : temps en millisecondes ; géométrie en unités normalisées (hauteur du cadre = 1).
 */
(function (root) {
  'use strict';
  const P = (root.Perco = root.Perco || {});

  const CONFIG = {
    // URL « /exec » du déploiement Web App de Google Apps Script (voir apps-script/Code.gs).
    APPS_SCRIPT_URL: 'https://script.google.com/macros/s/AKfycbyYK827640QpNmAgENwdQGsDMRb_jD5qTWOeLA8MsBoKF--mEHaok4faVXkealFpNkh/exec',
    VERSION: '2.0.0',

    // --- Géométrie et affichage ---
    ASPECT: 1.5,                 // largeur / hauteur du cadre
    FRAME_FRAC_W: 0.9,           // fraction maximale de la largeur de fenêtre occupée par le cadre
    FRAME_FRAC_H: 0.78,          // idem en hauteur (laisse une marge pour les messages)
    MAX_DPR: 2,                  // plafond du devicePixelRatio (coût de rendu)
    EDGE_BAR_CSS_PX: 8,          // épaisseur des barres bleues marquant les bords gauche et droit
    KEEP_AREA_FRACTION: 0.4,     // une cellule coupée par le cadre est conservée si >= 40 % de son aire est visible
    MASK_GRAIN_CSS_PX: 30,       // côté d'un bloc du masque aléatoire (vague 9) ; ≈ une cellule de la grille sur un écran 1366×768

    // --- Dynamique ---
    RATE: 0.06,                  // vitesse nette de remplissage : fraction des cellules activées par seconde
    REVERT_FRACTION: 0.2,        // vagues réversibles : part des événements qui sont des extinctions

    // --- Chronométrie ---
    TRIAL_MAX_MS: 8000,          // durée maximale d'un essai de réaction (vagues 1-7)
    TC_MIN_MS: 2500,             // t_c cible stratifié dans [TC_MIN_MS, TC_MAX_MS] : au moins 4 s de lecture après t_c
    TC_MAX_MS: 4000,
    STOP_OFFSET_MS: 500,         // vagues 8-9 : arrêt à t_c - 500 ms ou t_c + 500 ms
    POST_STOP_MS: 120,           // durée de l'écran noir / du masque (arrondie à un nombre entier d'images : 116,7 ms à 60 Hz)
    PRE_TRIAL_MS: 700,           // cadre vide affiché avant chaque essai
    FEEDBACK_MS: 900,
    PENALTY_MS: 1500,            // blocage et alerte rouge après un appui anticipé (statut « anticipe »)
    MIN_PANEL_MS: 600,           // délai avant qu'un écran d'instructions accepte une touche

    // --- Plan expérimental ---
    TRIALS_PER_WAVE: 8,
    PRACTICE_TRIALS: 2,
    SHOW_RT_FEEDBACK: true,      // affiche le temps de réaction après un essai réussi
    GREEN_MIN_SIZE: 3,           // démonstration du tutoriel : taille minimale (en cellules) d'un bloc relié à un bord coloré en vert

    // Rappel affiché avant les vagues 8 et 9 (texte modifiable ici).
    ANTI_BIAS_NOTE: 'Les essais sont indépendants : ne cherchez pas à équilibrer vos réponses Oui/Non, fiez-vous uniquement à ce que vous avez vu.',

    UPLOAD_TIMEOUT_MS: 20000,

    // --- Pseudo, score et classement (n'altèrent pas les données scientifiques : colonnes ajoutées à la fin) ---
    LEADERBOARD: true,           // false : ni pseudo, ni classement, ni bouton « Rejouer » (le score reste calculé)
    LEADERBOARD_TIMEOUT_MS: 8000,
    PSEUDO_MAX: 16,
    // Score sur 1000 = rapidité (vagues 1-7) + exactitude (vagues 8-9) − pénalités d'appui anticipé, borné à [0 ; 1000].
    //  rapidité   : SPEED_MAX × moyenne, sur les 56 essais, de clamp((RT_REF − TR)/(RT_REF − RT_BEST), 0, 1) pour un essai « reussi »
    //               (TR < MIN_HUMAN_RT ne rapporte rien : un TR aussi court n'est pas une réaction) ; 0 pour tout autre statut
    //  exactitude : ACC_MAX × max(0, 2 × (bonnes réponses / 16) − 1)  (le hasard rapporte 0)
    //  pénalité   : EARLY_PENALTY points par appui anticipé (≈ 2,5 fois le gain moyen d'un bon essai)
    // Ces constantes sont dupliquées dans apps-script/Code.gs (le serveur recalcule le score) : les modifier aux deux endroits.
    SCORE: { SPEED_MAX: 600, ACC_MAX: 400, RT_BEST_MS: 300, RT_REF_MS: 2500, MIN_HUMAN_RT_MS: 150, EARLY_PENALTY: 25 },

    COLORS: {
      background: '#808080',     // gris moyen : contraste égal avec le noir et le blanc
      edge: '#2f80ed',
      highlight: '#f5c400',      // chemin montré pendant l'entraînement et à la fin de la démonstration
      island: '#22c55e'          // blocs reliés à un bord : réservé à la démonstration du tutoriel
    }
  };

  // Surcharges éventuelles (tests automatisés) : window.Perco.CONFIG_OVERRIDES défini avant ce fichier.
  if (P.CONFIG_OVERRIDES) Object.assign(CONFIG, P.CONFIG_OVERRIDES);

  // Côté de la cellule carrée de référence (30 colonnes) : les autres pavages ont la même aire moyenne de cellule.
  const S_REF = CONFIG.ASPECT / 30;

  const WAVES = [
    {
      id: 0, key: 'entrainement', name: 'Entraînement (carrés)', mode: 'rt',
      tiling: { type: 'square', cols: 30 }, revert: 0, invert: false
    },
    {
      id: 1, key: 'carre_reference', name: 'Référence carrée', mode: 'rt',
      tiling: { type: 'square', cols: 30 }, revert: 0, invert: false,
      title: 'Grille de carrés',
      intro: 'Des cases noires deviennent blanches une à une. Appuyez sur <kbd>Espace</kbd> dès qu’un chemin blanc continu relie la barre bleue de gauche à celle de droite.'
    },
    {
      id: 2, key: 'carre_reversible', name: 'Réversibilité (bruit dynamique)', mode: 'rt',
      tiling: { type: 'square', cols: 30 }, revert: CONFIG.REVERT_FRACTION, invert: false,
      title: 'Grille qui scintille',
      intro: 'Cette fois, quelques cases blanches peuvent redevenir noires. Appuyez sur <kbd>Espace</kbd> dès que vous voyez un chemin blanc complet de gauche à droite.'
    },
    {
      id: 3, key: 'carre_fin_reversible', name: 'Haute résolution (réversible)', mode: 'rt',
      tiling: { type: 'square', cols: 72 }, revert: CONFIG.REVERT_FRACTION, invert: false,
      title: 'Grille fine qui scintille',
      intro: 'Les cases sont beaucoup plus petites, et certaines cases blanches peuvent redevenir noires. Même consigne : <kbd>Espace</kbd> dès qu’un chemin blanc relie la gauche à la droite.'
    },
    {
      id: 4, key: 'hexagonal', name: 'Pavage hexagonal', mode: 'rt',
      tiling: { type: 'hex', s: S_REF }, revert: 0, invert: false,
      title: 'Hexagones',
      intro: 'Les cases sont des hexagones, comme dans une ruche : deux hexagones voisins partagent toujours un côté. Même consigne : <kbd>Espace</kbd> dès qu’un chemin blanc relie la gauche à la droite.'
    },
    {
      id: 5, key: 'triangulaire', name: 'Pavage triangulaire', mode: 'rt',
      tiling: { type: 'tri', s: S_REF }, revert: 0, invert: false,
      title: 'Triangles',
      intro: 'Les cases sont des triangles. Rappel : deux triangles qui ne se touchent que par une pointe ne sont <strong>pas</strong> reliés. Même consigne : <kbd>Espace</kbd> dès qu’un chemin blanc relie la gauche à la droite.'
    },
    {
      id: 6, key: 'penrose', name: 'Pavage apériodique (Penrose, triangles d’or)', mode: 'rt',
      tiling: { type: 'penrose', s: S_REF }, revert: 0, invert: false,
      title: 'Triangles d’or',
      intro: 'Les cases sont des triangles de deux formes, assemblés sans motif répétitif. Les cases doivent partager un côté pour être reliées. Même consigne : <kbd>Espace</kbd> dès qu’un chemin blanc relie la gauche à la droite.'
    },
    {
      id: 7, key: 'inversion', name: 'Inversion figure-fond', mode: 'rt',
      tiling: { type: 'square', cols: 30 }, revert: 0, invert: true,
      title: 'Couleurs inversées',
      intro: 'Attention : le fond est <strong>blanc</strong> et ce sont des cases <strong>noires</strong> qui apparaissent. Appuyez sur <kbd>Espace</kbd> dès qu’un chemin <strong>noir</strong> relie la gauche à la droite.'
    },
    {
      id: 8, key: 'arret_ecran_noir', name: 'Arrêt sur image + mémoire iconique', mode: '2afc', post: 'black',
      tiling: { type: 'square', cols: 30 }, revert: 0, invert: false,
      title: 'Image arrêtée',
      intro: 'L’animation va s’arrêter brusquement et l’écran deviendra noir un très court instant. N’appuyez sur rien pendant l’animation. Répondez ensuite : <em>au moment de l’arrêt, un chemin blanc reliait-il les deux bords ?</em> <kbd>F</kbd> = NON, <kbd>J</kbd> = OUI. Prenez votre temps ; en cas de doute, donnez votre meilleure impression.'
    },
    {
      id: 9, key: 'arret_masque', name: 'Arrêt sur image + masquage visuel', mode: '2afc', post: 'mask',
      tiling: { type: 'square', cols: 30 }, revert: 0, invert: false,
      title: 'Image arrêtée et brouillée',
      intro: 'Même tâche, mais au moment de l’arrêt l’image sera remplacée un très court instant par un damier aléatoire de gros carrés noirs et blancs. Répondez ensuite : un chemin blanc reliait-il les deux bords ? <kbd>F</kbd> = NON, <kbd>J</kbd> = OUI.'
    }
  ];

  P.CONFIG = CONFIG;
  P.WAVES = WAVES;
})(typeof window !== 'undefined' ? window : globalThis);
