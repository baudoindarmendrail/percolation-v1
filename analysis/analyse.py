#!/usr/bin/env python3
"""
Analyse automatique des données de l'expérience « Voir un chemin » (V2).

Entrée : le CSV (ou le .xlsx) exporté depuis la feuille Google Sheets « Donnees » — une ligne par essai.
Sortie : tableaux imprimés dans le terminal et enregistrés en CSV dans le dossier --out.

Étapes
  1. Nettoyage : suppression des entraînements (vague 0), des essais « interrompu », des doublons d'envoi, des parties rejouées
     (tentative > 1, sauf --toutes-tentatives), des
     participants incomplets (sauf --include-incomplete) et des essais exclus à la main (--exclude-trials).
  2. Vagues 1 à 7 (temps de réaction) : TR moyen/médian/écart-type des essais « reussi » (chemin présent à
     l'appui), répartition des statuts (reussi, reussi_apres_rupture, anticipe, rate), taux avec intervalle de
     Wilson à 95 %, contrastes planifiés (Wilcoxon sur médianes individuelles si assez de participants, sinon
     Mann–Whitney sur les essais, à titre exploratoire), correction de Holm.
  3. Vagues 8 et 9 (2AFC) : table de contingence, sensibilité d' et critère c avec correction log-linéaire
     (k + 0,5)/(n + 1), test binomial, comparaison des vagues, temps de décision.
  4. Contrôles techniques : écart t_c affiché − prévu, images lentes, arrêts, durée de l'écran noir / du masque.

Usage
  python analysis/analyse.py donnees.csv
  python analysis/analyse.py donnees.csv --out resultats --min-rt 150 --groupe "#X24" --version 2
  python analysis/analyse.py donnees.csv --exclude-trials USER_AB12C:17,USER_AB12C:18

Dépendances : pandas, numpy, scipy (et openpyxl pour lire un .xlsx).
"""
import argparse
import sys
from itertools import combinations
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import stats

WAVES = {
    1: 'Référence carrée', 2: 'Réversibilité', 3: 'Haute résolution', 4: 'Hexagonal',
    5: 'Triangulaire', 6: 'Penrose', 7: 'Inversion figure-fond',
    8: 'Arrêt + écran noir', 9: 'Arrêt + masque',
}
RT_WAVES = [1, 2, 3, 4, 5, 6, 7]
AFC_WAVES = [8, 9]
DETECTED = ('reussi', 'reussi_apres_rupture')
# Contrastes planifiés sur les temps de réaction : (vague test, vague référence, interprétation)
CONTRASTS = [
    (2, 1, 'réversibilité (2 vs 1)'), (3, 2, 'résolution (3 vs 2)'), (4, 1, 'hexagones vs carrés (4 vs 1)'),
    (5, 1, 'triangles vs carrés (5 vs 1)'), (6, 1, 'Penrose vs carrés (6 vs 1)'), (6, 5, 'Penrose vs triangles (6 vs 5)'),
    (7, 1, 'inversion figure-fond (7 vs 1)'),
]
MIN_PARTICIPANTS_PAIRED = 6      # en dessous : tests sur les essais (exploratoires)

NUMERIC = [
    'age', 'dpr', 'graine_session', 'complet', 'vague', 'ordre_vague', 'essai', 'essai_global', 'graine_essai',
    'n_cellules', 'inversion', 'reversible', 'plein_ecran', 't_c_prevu_ms', 't_c_affiche_ms', 't_rep_ms', 'rt_ms',
    'rt_prevu_ms', 'penalite_ms', 't_stop_prevu_ms', 't_stop_effectif_ms', 'duree_post_ms', 'percole_a_l_arret',
    'correct', 'rt_2afc_ms', 'densite_initiale', 'densite_tc', 'densite_reponse', 'n_evenements_tc',
    'percole_a_la_reponse', 'duree_frame_ms', 'frames_lentes', 'tentative', 'score_session',
]
REQUIRED = ['participant_id', 'vague', 'essai_global', 'statut', 'mode']


# ------------------------------------------------------------------------------------------ lecture

def _to_num(s):
    """Convertit une colonne en nombres : virgule décimale, VRAI/FAUX/TRUE/FALSE tolérés."""
    if pd.api.types.is_numeric_dtype(s):
        return s
    t = s.astype('string').str.strip().str.replace(',', '.', regex=False).str.upper()
    t = t.replace({'TRUE': '1', 'VRAI': '1', 'FALSE': '0', 'FAUX': '0', '': pd.NA})
    return pd.to_numeric(t, errors='coerce')


def load(path):
    path = Path(path)
    if path.suffix.lower() in ('.xlsx', '.xlsm', '.xls'):
        xl = pd.ExcelFile(path)
        sheet = 'Donnees' if 'Donnees' in xl.sheet_names else next(
            (n for n in xl.sheet_names if xl.parse(n).shape[0] > 0), xl.sheet_names[0])
        df = xl.parse(sheet)
    else:
        df = pd.read_csv(path, sep=None, engine='python', encoding='utf-8-sig', dtype=str)
    df.columns = [str(c).strip() for c in df.columns]
    missing = [c for c in REQUIRED if c not in df.columns]
    if missing:
        sys.exit(f"Colonnes obligatoires absentes : {missing}. Le fichier est-il bien l'export de la feuille « Donnees » ?")
    for c in NUMERIC:
        if c in df.columns:
            df[c] = _to_num(df[c])
    for c in ('statut', 'mode', 'participant_id', 'reponse_2afc', 'condition_2afc', 'code_groupe', 'version', 'pavage'):
        if c in df.columns:
            df[c] = df[c].astype('string').str.strip()
    if 'penalite_ms' not in df.columns:
        df['penalite_ms'] = np.nan
    if 'tentative' not in df.columns:            # données antérieures au classement : une seule partie par participant
        df['tentative'] = 1
    df['tentative'] = df['tentative'].fillna(1)
    return df


def clean(df, args):
    """Retourne (df nettoyé, journal des exclusions)."""
    log = [('lignes lues', len(df))]
    df = df.dropna(subset=['participant_id', 'vague', 'essai_global']).copy()
    # doublons (envoi répété, envoi partiel puis complet) : on garde la ligne la plus complète et la plus récente
    keys = [c for c in ('complet', 'recu_le_serveur') if c in df.columns]
    if keys:
        df = df.sort_values(keys, kind='stable')
    n0 = len(df)
    # un participant peut avoir rejoué (tentative > 1) : une session = (participant_id, graine_session)
    dup_keys = ['participant_id', 'graine_session', 'essai_global', 'vague'] if 'graine_session' in df.columns else ['participant_id', 'essai_global', 'vague']
    df = df.drop_duplicates(dup_keys, keep='last')
    log.append(('doublons supprimés', n0 - len(df)))
    if not args.toutes_tentatives:
        n0 = len(df)
        df = df[df['tentative'] == 1]
        log.append(('parties rejouées (tentative > 1)', n0 - len(df)))

    if args.version:
        n0 = len(df)
        df = df[df['version'].astype('string').str.startswith(args.version, na=False)]
        log.append((f'hors version « {args.version} »', n0 - len(df)))
    elif 'version' in df.columns and df['version'].nunique() > 1:
        print(f"ATTENTION : versions mélangées {sorted(df['version'].dropna().unique())} — "
              "les paramètres diffèrent ; utilisez --version pour n'analyser qu'une version.\n")
    if args.groupe:
        n0 = len(df)
        df = df[df['code_groupe'].astype('string').str.upper() == args.groupe.upper()]
        log.append((f'hors groupe « {args.groupe} »', n0 - len(df)))
    if args.exclude_participants:
        n0 = len(df)
        df = df[~df['participant_id'].isin(args.exclude_participants)]
        log.append(('participants exclus (--exclude-participants)', n0 - len(df)))
    if args.exclude_trials:
        n0 = len(df)
        bad = set()
        for item in args.exclude_trials:
            pid, _, num = item.partition(':')
            bad.add((pid.strip(), int(num)))
        df = df[[(p, int(g)) not in bad for p, g in zip(df['participant_id'], df['essai_global'])]]
        log.append(('essais exclus à la main (--exclude-trials)', n0 - len(df)))
    if 'complet' in df.columns and not args.include_incomplete:
        done = df.groupby('participant_id')['complet'].max()
        partial = done[done != 1].index
        n0 = len(df)
        df = df[~df['participant_id'].isin(partial)]
        log.append((f'participants incomplets ({len(partial)})', n0 - len(df)))
    n0 = len(df)
    df = df[df['vague'] > 0]
    log.append(('essais d\'entraînement (vague 0)', n0 - len(df)))
    n0 = len(df)
    df = df[df['statut'] != 'interrompu']
    log.append(('essais interrompus', n0 - len(df)))
    df['vague'] = df['vague'].astype(int)
    log.append(('essais conservés', len(df)))
    return df, log


# ------------------------------------------------------------------------------------------ outils

def wilson(k, n, z=1.96):
    """Intervalle de Wilson (95 %) pour une proportion k/n."""
    if n == 0:
        return (np.nan, np.nan)
    p = k / n
    den = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / den
    half = z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return (max(0.0, centre - half), min(1.0, centre + half))


def holm(pvals):
    """Correction de Holm–Bonferroni (liste de p, éventuellement NaN)."""
    p = np.array(pvals, dtype=float)
    out = np.full_like(p, np.nan)
    idx = [i for i in np.argsort(p) if not np.isnan(p[i])]
    m, running = len(idx), 0.0
    for rank, i in enumerate(idx):
        running = max(running, min(1.0, (m - rank) * p[i]))
        out[i] = running
    return out


def dprime(hits, n_signal, fas, n_noise):
    """d' et critère c avec correction log-linéaire (k + 0,5)/(n + 1)."""
    h = (hits + 0.5) / (n_signal + 1)
    f = (fas + 0.5) / (n_noise + 1)
    zh, zf = stats.norm.ppf(h), stats.norm.ppf(f)
    return zh - zf, -0.5 * (zh + zf), h, f


def fmt(df, nd=1):
    return df.round(nd).to_string()


def show(title, df, nd=1, out=None, name=None, index=True):
    print(f'\n{title}')
    print(fmt(df, nd) if index else df.round(nd).to_string(index=False))
    if out is not None and name:
        df.round(4).to_csv(out / f'{name}.csv', index=index, encoding='utf-8-sig')


# ------------------------------------------------------------------------------------------ vagues 1-7

def rt_tables(df, min_rt):
    rt = df[df['mode'] == 'rt'].copy()
    rt['rt_ms'] = pd.to_numeric(rt['rt_ms'], errors='coerce')
    rt['trop_rapide'] = (rt['statut'] == 'reussi') & (rt['rt_ms'] < min_rt) if min_rt > 0 else False
    ok = rt[(rt['statut'] == 'reussi') & ~rt['trop_rapide']]

    rows = []
    for v in RT_WAVES:
        g = rt[rt['vague'] == v]
        if g.empty:
            continue
        n = len(g)
        k = g['statut'].value_counts()
        a, r, rup = int(k.get('anticipe', 0)), int(k.get('rate', 0)), int(k.get('reussi_apres_rupture', 0))
        s = ok[ok['vague'] == v]['rt_ms']
        lo, hi = wilson(a, n)
        med_part = ok[ok['vague'] == v].groupby('participant_id')['rt_ms'].median()
        rows.append({
            'vague': v, 'nom': WAVES[v], 'participants': g['participant_id'].nunique(), 'essais': n,
            'reussi': int((g['statut'] == 'reussi').sum()) - int(g['trop_rapide'].sum()), 'apres_rupture': rup,
            'anticipe': a, 'rate': r, 'trop_rapide': int(g['trop_rapide'].sum()),
            'anticipe_%': 100 * a / n, 'anticipe_IC95_bas_%': 100 * lo, 'anticipe_IC95_haut_%': 100 * hi,
            'rate_%': 100 * r / n,
            'TR_moyen': s.mean(), 'TR_median': s.median(), 'TR_sd': s.std(), 'TR_Q1': s.quantile(.25), 'TR_Q3': s.quantile(.75),
            'mediane_des_medianes_indiv': med_part.median(),
        })
    summary = pd.DataFrame(rows).set_index('vague')

    # TR médian par participant et par vague (format large)
    wide = ok.pivot_table(index='participant_id', columns='vague', values='rt_ms', aggfunc='median')
    return rt, ok, summary, wide


def contrasts(rt, ok, wide):
    """Contrastes planifiés sur le TR et sur le taux d'erreurs (anticipé + raté)."""
    n_part = rt['participant_id'].nunique()
    paired = n_part >= MIN_PARTICIPANTS_PAIRED
    rt = rt.assign(erreur=rt['statut'].isin(['anticipe', 'rate']).astype(int))
    err_part = rt.pivot_table(index='participant_id', columns='vague', values='erreur', aggfunc='mean')
    rows = []
    for a, b, lab in CONTRASTS:
        row = {'contraste': lab}
        if paired:
            d = wide[[a, b]].dropna() if a in wide and b in wide else pd.DataFrame()
            row['n_participants'] = len(d)
            row['delta_TR_median_ms'] = float((d[a] - d[b]).median()) if len(d) else np.nan
            row['p_TR'] = stats.wilcoxon(d[a], d[b]).pvalue if len(d) >= 5 and (d[a] != d[b]).any() else np.nan
            e = err_part[[a, b]].dropna() if a in err_part and b in err_part else pd.DataFrame()
            row['p_erreurs'] = stats.wilcoxon(e[a], e[b]).pvalue if len(e) >= 5 and (e[a] != e[b]).any() else np.nan
            row['test'] = 'Wilcoxon (médianes individuelles)'
        else:
            xa, xb = ok[ok['vague'] == a]['rt_ms'], ok[ok['vague'] == b]['rt_ms']
            row['n_participants'] = n_part
            row['delta_TR_median_ms'] = float(xa.median() - xb.median()) if len(xa) and len(xb) else np.nan
            row['p_TR'] = stats.mannwhitneyu(xa, xb).pvalue if len(xa) >= 3 and len(xb) >= 3 else np.nan
            ga, gb = rt[rt['vague'] == a]['erreur'], rt[rt['vague'] == b]['erreur']
            if len(ga) and len(gb):
                tab = [[int(ga.sum()), int(len(ga) - ga.sum())], [int(gb.sum()), int(len(gb) - gb.sum())]]
                row['p_erreurs'] = stats.fisher_exact(tab)[1]
            else:
                row['p_erreurs'] = np.nan
            row['test'] = 'Mann–Whitney / Fisher sur les essais (exploratoire)'
        rows.append(row)
    out = pd.DataFrame(rows).set_index('contraste')
    out['p_TR_Holm'] = holm(out['p_TR'])
    out['p_erreurs_Holm'] = holm(out['p_erreurs'])
    friedman = None
    if paired:
        full = wide.dropna()
        if len(full) >= MIN_PARTICIPANTS_PAIRED and full.shape[1] >= 3:
            friedman = stats.friedmanchisquare(*[full[c] for c in full.columns])
    return out, friedman


# ------------------------------------------------------------------------------------------ vagues 8-9

def afc_tables(df):
    a = df[df['mode'] == '2afc'].copy()
    if a.empty:
        return None, None, None
    a = a.dropna(subset=['percole_a_l_arret', 'reponse_2afc'])
    a['oui'] = (a['reponse_2afc'].str.upper() == 'OUI').astype(int)
    a['signal'] = a['percole_a_l_arret'].astype(int)

    def sdt(g):
        ns, nn = int((g['signal'] == 1).sum()), int((g['signal'] == 0).sum())
        h = int(((g['signal'] == 1) & (g['oui'] == 1)).sum())
        fa = int(((g['signal'] == 0) & (g['oui'] == 1)).sum())
        d, c, hr, fr = dprime(h, ns, fa, nn)
        n = ns + nn
        k = h + (nn - fa)
        return pd.Series({
            'essais': n, 'chemin_present': ns, 'bonnes_detections': h, 'omissions': ns - h,
            'fausses_alarmes': fa, 'rejets_corrects': nn - fa, 'pct_correct': 100 * k / n if n else np.nan,
            'pct_reponses_OUI': 100 * g['oui'].mean(), 'taux_H_corrige': hr, 'taux_FA_corrige': fr,
            'd_prime': d, 'critere_c': c, 'p_binomial_vs_hasard': stats.binomtest(k, n, 0.5).pvalue if n else np.nan,
        })

    pooled = a.groupby('vague').apply(sdt, include_groups=False)
    per = a.groupby(['participant_id', 'vague']).apply(sdt, include_groups=False)
    rtdec = a.groupby(['vague', 'signal'])['rt_2afc_ms'].agg(['count', 'median', 'mean', 'std'])
    rtdec.index = pd.MultiIndex.from_tuples(
        [(v, 'chemin présent' if s == 1 else 'chemin absent') for v, s in rtdec.index], names=['vague', 'état'])
    return pooled, per, (rtdec, a)


# ------------------------------------------------------------------------------------------ contrôles

def qc_tables(df):
    tc = (df['t_c_affiche_ms'] - df['t_c_prevu_ms']).dropna()
    rows = [
        ('écart t_c affiché − prévu (ms)', tc.mean(), tc.min(), tc.max(), len(tc)),
        ('t_c prévu (ms)', df['t_c_prevu_ms'].mean(), df['t_c_prevu_ms'].min(), df['t_c_prevu_ms'].max(), df['t_c_prevu_ms'].count()),
        ('période d\'image médiane (ms)', df['duree_frame_ms'].mean(), df['duree_frame_ms'].min(), df['duree_frame_ms'].max(), df['duree_frame_ms'].count()),
    ]
    afc = df[df['mode'] == '2afc']
    if len(afc):
        stop = (afc['t_stop_effectif_ms'] - afc['t_stop_prevu_ms']).dropna()
        rows.append(('arrêt effectif − prévu (ms)', stop.mean(), stop.min(), stop.max(), len(stop)))
        p = afc['duree_post_ms'].dropna()
        rows.append(('durée écran noir / masque (ms)', p.mean(), p.min(), p.max(), len(p)))
    qc = pd.DataFrame(rows, columns=['indicateur', 'moyenne', 'min', 'max', 'n']).set_index('indicateur')
    slow = df.groupby('vague')['frames_lentes'].agg(
        essais='count', essais_avec_image_lente=lambda s: int((s > 0).sum()), images_lentes_total='sum')
    slow['images_lentes_par_essai'] = slow['images_lentes_total'] / slow['essais']
    env = df.groupby('participant_id').agg(
        navigateur=('navigateur', 'first'), systeme=('systeme', 'first'), resolution=('resolution_ecran', 'first'),
        plein_ecran_pct=('plein_ecran', lambda s: 100 * s.mean()), versions=('version', lambda s: ','.join(sorted(set(s.dropna())))),
    ) if 'navigateur' in df.columns else None
    warnings = []
    # t_c affiché − prévu est borné par la période d'image *du participant* (écrans 60/144 Hz mélangés)
    per_frame = df.groupby('participant_id')['duree_frame_ms'].transform('median')
    tc_all = (pd.to_numeric(df['t_c_affiche_ms'], errors='coerce') - pd.to_numeric(df['t_c_prevu_ms'], errors='coerce'))
    if (tc_all > 1.5 * per_frame).any():
        warnings.append(f"écart t_c supérieur à 1,5 période d'image du participant pour {int((tc_all > 1.5 * per_frame).sum())} essai(s)")
    if df['duree_frame_ms'].median() > 20:
        warnings.append(f"fréquence d'affichage < 50 Hz (période médiane {df['duree_frame_ms'].median():.1f} ms)")
    if (df['frames_lentes'] > 0).mean() > 0.25:
        warnings.append(f"{100 * (df['frames_lentes'] > 0).mean():.0f} % des essais contiennent une image lente")
    if 'plein_ecran' in df.columns and df['plein_ecran'].mean() < 0.9:
        warnings.append(f"plein écran seulement dans {100 * df['plein_ecran'].mean():.0f} % des essais")
    if 'modalite_reponse' in df.columns:
        m = afc['modalite_reponse'].value_counts(normalize=True)
        if m.get('souris', 0) > 0.2:
            warnings.append(f"{100 * m.get('souris', 0):.0f} % des réponses 2AFC données à la souris (temps de décision = lecture + pointage)")
    return qc, slow, env, warnings


# ------------------------------------------------------------------------------------------ principal

def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('fichier', help='CSV (ou .xlsx) exporté depuis la feuille Google Sheets « Donnees »')
    ap.add_argument('--out', default='resultats', help='dossier de sortie des tableaux CSV (défaut : ./resultats)')
    ap.add_argument('--min-rt', type=float, default=0.0,
                    help='TR minimal plausible en ms : les « reussi » plus rapides sont écartés des TR (défaut 0 = désactivé ; 150 est usuel)')
    ap.add_argument('--version', default=None, help="ne garder que cette version de l'expérience (préfixe, ex. 2 ou 2.0.0)")
    ap.add_argument('--groupe', default=None, help='ne garder que ce code groupe (ex. "#X24")')
    ap.add_argument('--toutes-tentatives', action='store_true',
                    help='garder les parties rejouées (tentative > 1) : par défaut seule la 1re partie de chaque participant est analysée '
                         '(les suivantes ne sont pas indépendantes : apprentissage, recherche de record)')
    ap.add_argument('--include-incomplete', action='store_true', help='garder les participants n’ayant pas terminé (complet = 0)')
    ap.add_argument('--exclude-participants', type=lambda s: [x for x in s.split(',') if x], default=[],
                    help='identifiants à exclure, séparés par des virgules')
    ap.add_argument('--exclude-trials', type=lambda s: [x for x in s.split(',') if x], default=[],
                    help='essais à exclure à la main, format ID:essai_global,ID:essai_global (ex. essais « pour tester »)')
    args = ap.parse_args(argv)

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    raw = load(args.fichier)
    df, log = clean(raw, args)
    if df.empty:
        sys.exit('Aucun essai exploitable après nettoyage.')

    print('=' * 78)
    print(f"Analyse de {args.fichier}")
    print('=' * 78)
    print('\n0. NETTOYAGE')
    for lab, n in log:
        print(f'  {lab:<52s} {n:>6d}')
    if 'score_session' in df.columns and df['score_session'].notna().any():
        n_sc = df.loc[df['score_session'].notna(), 'participant_id'].nunique()
        print(f"  NB : {n_sc}/{df['participant_id'].nunique()} participants ont joué avec score et classement affichés "
              "(contexte motivationnel différent des sessions sans score : à comparer avant de les regrouper).")
    if args.toutes_tentatives and df['tentative'].max() > 1:
        sg0 = df[(df['mode'] == 'rt') & df['statut'].isin(['reussi', 'reussi_apres_rupture', 'anticipe'])]
        lc = pd.DataFrame({
            'score': df.groupby(['participant_id', 'tentative'])['score_session'].max(),
            'ecart_signe_median_ms': sg0.groupby(['participant_id', 'tentative'])['rt_ms'].median(),
            'anticipations_%': 100 * df[df['mode'] == 'rt'].assign(a=lambda x: x['statut'].eq('anticipe')).groupby(['participant_id', 'tentative'])['a'].mean(),
        }).round(1)
        print('\n  Courbe d\'apprentissage par tentative (parties rejouées incluses)')
        print(lc.to_string())
        lc.to_csv(out / 'courbe_apprentissage.csv')
    print(f"  participants : {df['participant_id'].nunique()}  |  versions : "
          f"{', '.join(sorted(df['version'].dropna().unique())) if 'version' in df.columns else 'n.d.'}")

    # ---- vagues 1-7
    rt, ok, summary, wide = rt_tables(df, args.min_rt)
    print('\n1. VAGUES 1 À 7 : TEMPS DE RÉACTION (TR en ms, essais « reussi » uniquement)')
    cols = ['nom', 'participants', 'essais', 'reussi', 'apres_rupture', 'anticipe', 'rate', 'anticipe_%', 'anticipe_IC95_bas_%',
            'anticipe_IC95_haut_%', 'rate_%', 'TR_moyen', 'TR_median', 'TR_sd', 'TR_Q1', 'TR_Q3']
    show('Résumé par vague (pourcentages sur tous les essais de la vague ; IC = intervalle de Wilson à 95 % du taux d\'anticipation)',
         summary[cols], 1, out, 'resume_vagues_1_7')
    tot = rt['statut'].value_counts()
    print(f"\n  Tous essais de réaction : {len(rt)} essais ; "
          f"reussi {tot.get('reussi', 0)}, reussi_apres_rupture {tot.get('reussi_apres_rupture', 0)}, "
          f"anticipe {tot.get('anticipe', 0)}, rate {tot.get('rate', 0)}")
    if len(ok):
        print(f"  TR global (reussi) : médiane {ok['rt_ms'].median():.0f} ms, quartiles "
              f"{ok['rt_ms'].quantile(.25):.0f}–{ok['rt_ms'].quantile(.75):.0f}, centile 90 {ok['rt_ms'].quantile(.9):.0f}")
    if args.min_rt > 0:
        print(f"  Essais « reussi » plus rapides que {args.min_rt:.0f} ms écartés des TR : {int(rt['trop_rapide'].sum())}")
    show('TR médian par participant et par vague (ms)', wide, 0, out, 'tr_median_par_participant')

    # Écart signé t_rep − t_c (anticipations négatives incluses) : sans censure quand aucun essai n'est « rate »
    sg = rt[rt['statut'].isin(['reussi', 'reussi_apres_rupture', 'anticipe'])]
    signed = sg.pivot_table(index='participant_id', columns='vague', values='rt_ms', aggfunc='median')
    show('Écart signé médian t_rep − t_c par participant et par vague (ms ; anticipations incluses, négatives)', signed, 0, out, 'ecart_signe_median')
    print('\n  Médiane globale de l\'écart signé par vague : ' + ', '.join(
        f"V{v} {g['rt_ms'].median():.0f}" for v, g in sg.groupby('vague')))
    if len(signed) >= MIN_PARTICIPANTS_PAIRED and signed.dropna().shape[1] == len(RT_WAVES):
        srows = []
        for a, b, lab in CONTRASTS:
            dd = (signed[a] - signed[b]).dropna()
            srows.append({'contraste': lab, 'delta_ecart_signe_median_ms': dd.median(), 'n_participants_plus_rapides': int((dd < 0).sum()),
                          'n': len(dd), 'p': stats.wilcoxon(dd).pvalue if (dd != 0).any() else np.nan})
        sct = pd.DataFrame(srows).set_index('contraste')
        sct['p_Holm'] = holm(sct['p'].fillna(1).tolist())
        show('Contrastes sur l\'écart signé (Wilcoxon sur médianes individuelles ; Δ < 0 : plus rapide que la référence)', sct, 3, out, 'contrastes_ecart_signe')
        fs = stats.friedmanchisquare(*[signed[c] for c in signed.columns])
        print(f"\n  Friedman sur l'écart signé : χ²({signed.shape[1] - 1}) = {fs.statistic:.2f}, p = {fs.pvalue:.4f}")

    # pénalités (V2) : nombre de blocages de 1,5 s subis
    if rt['penalite_ms'].notna().any():
        pen = rt.groupby('vague')['penalite_ms'].agg(lambda s: int((s > 0).sum()))
        print(f"\n  Pénalités subies (appuis anticipés) par vague : {pen.to_dict()}")

    ct, fr = contrasts(rt, ok, wide)
    show('Contrastes planifiés (Δ = vague test − vague référence ; p = non corrigé ; Holm = corrigé sur les 7 contrastes)',
         ct, 3, out, 'contrastes')
    if fr is not None:
        print(f"\n  Test de Friedman sur les TR médians des 7 vagues : χ²({wide.dropna().shape[1] - 1}) = {fr.statistic:.2f}, p = {fr.pvalue:.4f}")
    elif rt['participant_id'].nunique() < MIN_PARTICIPANTS_PAIRED:
        print(f"\n  Moins de {MIN_PARTICIPANTS_PAIRED} participants : tests sur les essais (non indépendants), à lire comme exploratoires.")

    # ---- vagues 8-9
    pooled, per, extra = afc_tables(df)
    print('\n2. VAGUES 8 ET 9 : CHOIX FORCÉ 2AFC (signal = chemin présent à l\'arrêt ; « OUI » = réponse chemin présent)')
    if pooled is None:
        print('  Aucun essai 2AFC.')
    else:
        pooled.index = [f'{v} — {WAVES[v]}' for v in pooled.index]
        show('Tous participants confondus (d\' = z(H) − z(FA) ; c > 0 : tendance à répondre NON)', pooled.T, 2, out, 'sdt_vagues_8_9')
        per_out = per.copy()
        show('Par participant et par vague', per_out[['essais', 'bonnes_detections', 'fausses_alarmes', 'pct_correct', 'd_prime', 'critere_c']], 2,
             out, 'sdt_par_participant')
        rtdec, a = extra
        show('Temps de décision 2AFC (ms)', rtdec, 0, out, 'temps_decision_2afc')
        if 'condition_2afc' in a.columns:
            print(f"\n  Conditions : {a.groupby('vague')['condition_2afc'].value_counts().to_dict()}")
        # comparaison des vagues 8 et 9
        k = {v: (int(a[(a['vague'] == v) & (a['correct'] == 1)].shape[0]), int((a['vague'] == v).sum())) for v in AFC_WAVES}
        if all(n > 0 for _, n in k.values()):
            tab = [[k[8][0], k[8][1] - k[8][0]], [k[9][0], k[9][1] - k[9][0]]]
            print(f"\n  Exactitude vague 8 : {k[8][0]}/{k[8][1]} ; vague 9 : {k[9][0]}/{k[9][1]} ; "
                  f"Fisher (essais confondus) p = {stats.fisher_exact(tab)[1]:.4f}")
        d = per['d_prime'].unstack('vague') if per is not None else None
        if d is not None and all(v in d.columns for v in AFC_WAVES):
            dd = d[AFC_WAVES].dropna()
            if len(dd) >= MIN_PARTICIPANTS_PAIRED and (dd[8] != dd[9]).any():
                w = stats.wilcoxon(dd[8], dd[9])
                print(f"  d' vague 8 vs 9 (Wilcoxon apparié, {len(dd)} participants) : p = {w.pvalue:.4f}")
            else:
                print(f"  d' vague 8 vs 9 : {len(dd)} participant(s), test apparié non réalisé (< {MIN_PARTICIPANTS_PAIRED}).")

    # ---- contrôles
    qc, slow, env, warnings = qc_tables(df)
    print('\n3. CONTRÔLES TECHNIQUES')
    show('Chronométrie', qc, 2, out, 'controle_chronometrie')
    show('Images lentes (> 1,5 période) par vague', slow, 2, out, 'images_lentes')
    if env is not None:
        show('Environnement des participants', env, 0, out, 'environnement', )
    if warnings:
        print('\n  AVERTISSEMENTS :')
        for w in warnings:
            print('   - ' + w)
    else:
        print('\n  Aucun avertissement technique.')

    df.to_csv(out / 'essais_nettoyes.csv', index=False, encoding='utf-8-sig')
    print(f"\nTableaux enregistrés dans {out.resolve()}/")


if __name__ == '__main__':
    main()
