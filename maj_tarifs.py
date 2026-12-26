#!/usr/bin/env python3
"""Actualise les prix dans tarifs.json.

  python3 maj_tarifs.py                    prix médians Kargit (CSV en données ouvertes)
  python3 maj_tarifs.py --tesla t.json     prix Tesla relevés sur tesla.com, même format
                                           que « stations » dans tarifs.json
  --essai     montre les changements sans rien écrire
  --forcer    accepte aussi les variations de plus de 25 %

Electra, Ionity, Fastned et TotalEnergies ne sont pas touchés : leur prix sans
abonnement se vérifie sur leurs pages officielles.
"""
import argparse, csv, datetime, io, json, pathlib, sys, urllib.request

URL = "https://kargit.be/nl/snelladers/prijsbarometer.csv"
PAGE = pathlib.Path(__file__).with_name("tarifs.json")
MOIS = "janvier février mars avril mai juin juillet août septembre octobre novembre décembre".split()


def ecrire(d):
    j = lambda v: json.dumps(v, ensure_ascii=False)
    tete = ",\n".join(f'"{k}":{j(d[k])}' for k in ("verifie", "mois", "kargit"))
    res = ",\n".join(f"{j(k)}:{j(v)}" for k, v in d["reseaux"].items())
    sta = ",\n".join(j(t) for t in d["tesla"]["stations"])
    return (f'{{\n{tete},\n"reseaux":{{\n{res}}},\n"tesla":{{"verifie":{j(d["tesla"]["verifie"])},'
            f'"stations":[\n{sta}]}}\n}}\n')


def controle_tesla(st):
    if len(st) < 20:
        sys.exit(f"Arrêt : {len(st)} stations Tesla seulement, relevé incomplet.")
    for id_, nom, lat, lon, prises, kw, ouvert, tranches in st:
        if not (49.4 < lat < 51.6 and 2.5 < lon < 6.5):
            sys.exit(f"Arrêt : position impossible pour {nom}.")
        h = 0
        for a, b, prix in tranches:
            if a != h or b <= a or not 0.1 <= prix <= 1.5:
                sys.exit(f"Arrêt : horaire ou prix incohérent pour {nom} : {tranches}")
            h = b
        if h != 24:
            sys.exit(f"Arrêt : la journée n'est pas couverte pour {nom}.")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tesla")
    ap.add_argument("--essai", action="store_true")
    ap.add_argument("--forcer", action="store_true")
    o = ap.parse_args()
    d = json.loads(PAGE.read_text(encoding="utf-8"))
    jour = datetime.date.today().isoformat()

    if o.tesla:
        st = json.loads(pathlib.Path(o.tesla).read_text(encoding="utf-8"))
        controle_tesla(st)
        avant = {t[0]: t for t in d["tesla"]["stations"]}
        for t in st:
            if t != avant.get(t[0]):
                print(f"Tesla {t[1]} : {'nouvelle station' if t[0] not in avant else 'modifiée'} {t[7]}")
        for i in avant.keys() - {t[0] for t in st}:
            print(f"Tesla {avant[i][1]} : retirée")
        d["tesla"] = {"verifie": jour, "stations": st}
    else:
        req = urllib.request.Request(URL, headers={"User-Agent": "maj-tarifs/1.0"})
        with urllib.request.urlopen(req, timeout=40) as f:
            lignes = list(csv.DictReader(io.StringIO(f.read().decode("utf-8-sig")), delimiter=";"))
        if not lignes or "mediaanprijs_eur_kwh" not in lignes[0]:
            sys.exit("Arrêt : le CSV Kargit a changé de format.")
        mois = max(l["maand"] for l in lignes)
        prix = {l["reeks"][3:]: float(l["mediaanprijs_eur_kwh"]) for l in lignes
                if l["maand"] == mois and l["reeks"].startswith("op:")}
        refus = 0
        for nom, cle in d["kargit"].items():
            r = d["reseaux"][nom]
            if cle not in prix:
                print(f"{nom} : absent du CSV de {mois}, prix gardé ({r[0]:.2f})")
                continue
            n = round(prix[cle], 2)
            if n == round(r[0], 2):
                continue
            if abs(n - r[0]) / r[0] > .25 and not o.forcer:
                print(f"{nom} : {r[0]:.2f} -> {n:.2f} REFUSÉ, variation de plus de 25 %, à vérifier")
                refus += 1
                continue
            print(f"{nom} : {r[0]:.2f} -> {n:.2f}")
            if r[1] == r[0] or r[1] > n:
                r[1] = n
            r[0] = n
        d["mois"] = f"{MOIS[int(mois[5:]) - 1]} {mois[:4]}"
        if not refus:
            d["verifie"] = jour
    if not o.essai:
        PAGE.write_text(ecrire(d), encoding="utf-8")
    print("Essai, rien d'écrit." if o.essai else "tarifs.json à jour.")


main()
