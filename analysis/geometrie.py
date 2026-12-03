#!/usr/bin/env python3
"""Géométrie des stimuli : régénère chaque essai à partir de ses graines et mesure ce que le participant avait sous les yeux.

Pour chaque essai du CSV/.xlsx exporté de Google Sheets, `regenerer_stimuli.js` reconstruit le pavage et la séquence
d'événements avec le code de js/ (mêmes graines, aucune donnée d'écran n'est nécessaire) et calcule :

  gap_at_resp, gap_stop   nombre minimal de cellules noires à allumer pour obtenir un chemin gauche-droite (0 = chemin présent)
  crit_tc, crit_stop      cellules critiques du plus court chemin (0 : liens redondants ; grand : chaîne fragile)
  len4_tc, len4_stop      longueur du plus court chemin
  perc8_*, t8_minus_tc    connectivité « par les coins » (présence, et instant d'apparition relatif à t_c)
  events_since_tc         événements entre t_c et l'arrêt (vagues 8-9)

Chaque essai est aussi validé : la reconstruction doit retrouver n_cellules, n_evenements_tc, densités et percolation à
la réponse / à l'arrêt enregistrés (quelques essais isolés peuvent différer d'une image d'écran près).
Le code de js/ doit être celui qui a produit les données (les paramètres de la V1 diffèrent de ceux de la V2).

Usage
  python analysis/geometrie.py donnees.csv                      # écrit resultats/geometrie_essais.csv
  python analysis/geometrie.py donnees.xlsx --out resultats --version 2.0.0 --toutes-tentatives

Dépendances : pandas, numpy (et openpyxl pour un .xlsx) ; Node.js ≥ 16 dans le PATH.
"""
import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from analyse import load, clean  # noqa: E402  (même lecture et même nettoyage que analyse.py)

NODE_SCRIPT = Path(__file__).resolve().parent / 'regenerer_stimuli.js'
FIELDS = ['vague', 'essai', 'essai_global', 'graine_essai', 'graine_session', 't_c_prevu_ms', 't_rep_ms', 'statut', 'mode',
          'condition_2afc', 't_stop_effectif_ms', 't_stop_prevu_ms', 'percole_a_l_arret', 'reponse_2afc', 'densite_tc',
          'densite_initiale', 'densite_reponse', 'n_evenements_tc', 'percole_a_la_reponse', 'pavage', 'n_cellules', 'rt_ms', 'rt_prevu_ms']
GEO = ['gap_at_resp', 'perc4_at_resp', 'perc8_at_resp', 'len4_tc', 'crit_tc', 'gap_stop', 'perc8_stop', 'crit_stop', 'len4_stop',
       'events_since_tc', 't8_minus_tc']


def regenerate(group, tmp):
    """Appelle Node pour une session (un participant, une graine_session) ; retourne (DataFrame géométrie, nb d'essais invalides)."""
    rows = group[[c for c in FIELDS if c in group.columns]].astype(object).where(group[[c for c in FIELDS if c in group.columns]].notna(), None)
    recs = [{k: (v.item() if hasattr(v, 'item') else v) for k, v in r.items()} for r in rows.to_dict('records')]
    fin, fout = tmp / 'in.json', tmp / 'out.json'
    fin.write_text(json.dumps(recs), encoding='utf-8')
    res = subprocess.run(['node', str(NODE_SCRIPT), str(fin), str(fout)], capture_output=True, text=True)
    if res.returncode != 0:
        sys.exit(f'regenerer_stimuli.js a échoué :\n{res.stderr or res.stdout}')
    out = json.loads(fout.read_text(encoding='utf-8'))
    bad = sum(1 for o in out if any(v is False for v in o['valid'].values()))
    g = pd.DataFrame(out).rename(columns={'g': 'essai_global'})
    for c in GEO:
        if c not in g.columns:
            g[c] = np.nan
    return g[['essai_global'] + GEO], bad


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('fichier', help='CSV (ou .xlsx) exporté de la feuille « Donnees »')
    ap.add_argument('--out', default='resultats', help='dossier de sortie (défaut : ./resultats)')
    ap.add_argument('--version', default='2', help="version de l'expérience à régénérer (préfixe ; défaut « 2 »)")
    ap.add_argument('--toutes-tentatives', action='store_true', help='inclure les parties rejouées (tentative > 1)')
    ap.add_argument('--include-incomplete', action='store_true')
    args = ap.parse_args(argv)
    if shutil.which('node') is None:
        sys.exit('Node.js est introuvable dans le PATH (https://nodejs.org) : il exécute le code de js/ pour régénérer les stimuli.')

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    ns = SimpleNamespace(version=args.version, groupe=None, exclude_participants=[], exclude_trials=[],
                         include_incomplete=args.include_incomplete, toutes_tentatives=args.toutes_tentatives)
    df, _ = clean(load(args.fichier), ns)
    df = df[df['statut'] != 'interrompu']
    parts, n_bad = [], 0
    with tempfile.TemporaryDirectory() as t:
        tmp = Path(t)
        for (pid, seed), g in df.groupby(['participant_id', 'graine_session'], sort=True):
            geo, bad = regenerate(g.sort_values('essai_global'), tmp)
            n_bad += bad
            geo['participant_id'], geo['graine_session'] = pid, seed
            parts.append(geo)
            print(f'  {pid} (graine {int(seed)}) : {len(g)} essais régénérés, {bad} avec un écart de validation')
    geo = pd.concat(parts)
    keep = ['participant_id', 'graine_session', 'essai_global', 'vague', 'essai', 'mode', 'statut', 'rt_ms', 'condition_2afc',
            'reponse_2afc', 'correct', 'percole_a_l_arret', 'n_cellules']
    res = df[[c for c in keep if c in df.columns]].merge(geo, on=['participant_id', 'graine_session', 'essai_global'], how='left')
    res.to_csv(out / 'geometrie_essais.csv', index=False)
    print(f"\n{len(res)} essais, {n_bad} avec un écart de validation (reconstruction ≠ valeurs enregistrées) → {out / 'geometrie_essais.csv'}")

    rt = res[res['mode'] == 'rt']
    ant = rt[rt['statut'] == 'anticipe']
    if len(ant):
        print(f"\nAppuis anticipés ({len(ant)}) : cellules noires manquant pour un chemin à l'appui (gap)")
        print('  ' + ', '.join(f'gap {int(k)} : {v}' for k, v in ant['gap_at_resp'].value_counts().sort_index().items()))
        print(f"  part de gap = 1 : {(ant['gap_at_resp'] == 1).mean():.0%} ; gap ≤ 2 : {(ant['gap_at_resp'] <= 2).mean():.0%}")
    print('\nGéométrie à t_c par vague (médianes) : longueur du chemin, cellules critiques, apparition du chemin « par les coins » (ms avant t_c)')
    print(rt.groupby('vague')[['len4_tc', 'crit_tc', 't8_minus_tc']].median().round(1).to_string())
    afc = res[res['mode'] == '2afc'].copy()
    if len(afc):
        afc['erreur'] = 1 - afc['correct']
        av, ap_ = afc[afc['condition_2afc'].str.startswith('avant', na=False)], afc[afc['condition_2afc'].str.startswith('apres', na=False)]
        print('\n2AFC, arrêt avant t_c : taux d\'erreur (fausses alarmes) selon le gap à l\'arrêt')
        print(av.groupby('gap_stop')['erreur'].agg(['mean', 'count']).round(2).T.to_string())
        if ap_['crit_stop'].nunique() > 2:
            print('2AFC, arrêt après t_c : taux d\'erreur (omissions) par tertile de cellules critiques (robuste → fragile)')
            print(ap_.groupby(pd.qcut(ap_['crit_stop'], 3, duplicates='drop'), observed=True)['erreur'].agg(['mean', 'count']).round(2).T.to_string())


if __name__ == '__main__':
    main()
