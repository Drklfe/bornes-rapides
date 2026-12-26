#!/usr/bin/env python3
"""Actualise les prix dans tarifs.json.

  python3 maj_tarifs.py                    prix médians Kargit (CSV en données ouvertes)
  python3 maj_tarifs.py --tesla t.json     prix Tesla relevés sur tesla.com, même format
                                           que « stations » dans tarifs.json
  python3 maj_tarifs.py --electra          stations et horaires Electra (site officiel)
  --essai     montre les changements sans rien écrire
  --forcer    accepte aussi les variations de plus de 25 %

Les prix par réseau d'Electra, Ionity, Fastned et TotalEnergies ne sont pas touchés :
ils se vérifient sur leurs pages officielles.
"""
import argparse, collections, csv, datetime, html, io, json, pathlib, re, sys, time, urllib.request

URL = "https://kargit.be/nl/snelladers/prijsbarometer.csv"
PAGE = pathlib.Path(__file__).with_name("tarifs.json")
ELECTRA = "https://stations.go-electra.com/fr/"
ELECTRA_API = "https://emsp.go-electra.com/graphql"
JOURS = "MONDAY TUESDAY WEDNESDAY THURSDAY FRIDAY SATURDAY SUNDAY".split()
MOIS = "janvier février mars avril mai juin juillet août septembre octobre novembre décembre".split()


def ecrire(d):
    j = lambda v: json.dumps(v, ensure_ascii=False)
    tete = ",\n".join(f'"{k}":{j(d[k])}' for k in ("verifie", "mois", "kargit"))
    res = ",\n".join(f"{j(k)}:{j(v)}" for k, v in d["reseaux"].items())
    sta = ",\n".join(j(t) for t in d["tesla"]["stations"])
    ele = ",\n".join(j(t) for t in d["electra"]["stations"])
    return (f'{{\n{tete},\n"reseaux":{{\n{res}}},\n"tesla":{{"verifie":{j(d["tesla"]["verifie"])},'
            f'"stations":[\n{sta}]}},\n"electra":{{"verifie":{j(d["electra"]["verifie"])},'
            f'"stations":[\n{ele}]}}\n}}\n')


def controle_tesla(st):
    if len(st) < 20:
        sys.exit(f"Arrêt : {len(st)} stations Tesla seulement, relevé incomplet.")
    for id_, nom, lat, lon, prises, kw, ouvert, tranches in st:
        if not (49.4 < lat < 51.6 and 2.5 < lon < 6.5):
            sys.exit(f"Arrêt : position impossible pour {nom}.")
        controle_jour(nom, tranches)


def controle_jour(nom, tranches):
    h = 0
    for a, b, prix in tranches:
        if a != h or b <= a or not 0.1 <= prix <= 1.5:
            sys.exit(f"Arrêt : horaire ou prix incohérent pour {nom} : {tranches}")
        h = b
    if h != 24:
        sys.exit(f"Arrêt : la journée n'est pas couverte pour {nom}.")


def lire(url, donnees=None):
    req = urllib.request.Request(url, donnees, {"User-Agent": "maj-tarifs/1.0", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=40) as f:
        return f.read().decode("utf-8")


def heure(t, fin=False):
    if t is None:
        return 24 if fin else 0
    h, m = map(int, t.split(":")[:2])
    if m:
        sys.exit(f"Arrêt : horaire Electra à la demi-heure ({t}), format non prévu.")
    return 24 if fin and h == 0 else h


def tranches_electra(nom, tarif, jour):
    """Prix heure par heure : la règle la plus précise (jour, puis heure) l'emporte."""
    prix, score = [None] * 24, [-1] * 24
    for e in tarif["elements"]:
        p = next((c["price"] for c in e["priceComponents"] if c["type"] == "ENERGY"), None)
        r = e["restrictions"] or {}
        jours = r.get("dayOfWeek") or []
        if p is None or (jours and jour not in jours):
            continue
        a, b = heure(r.get("startTime")), heure(r.get("endTime"), True)
        n = 2 * bool(jours) + 2 * bool(r.get("startTime") or r.get("endTime"))
        for h in (range(a, b) if a < b else [*range(a, 24), *range(b)]):
            if n > score[h]:
                prix[h], score[h] = round(p, 4), n
    if None in prix:
        sys.exit(f"Arrêt : journée Electra incomplète pour {nom}, {jour}.")
    t = []
    for h, p in enumerate(prix):
        if t and t[-1][2] == p:
            t[-1][1] = h + 1
        else:
            t.append([h, h + 1, p])
    return t


def releve_electra():
    page = html.unescape(lire(ELECTRA)).replace('\\"', '"')
    motif = (r'"coordinates":\[([\d.-]+),([\d.-]+)\]\},"properties":\{"id":"([0-9a-f-]{36})","name":"([^"]*)"'
             r'[^{}]*?"country":"BE"')
    liste = {m[2]: (m[3].strip(), round(float(m[1]), 5), round(float(m[0]), 5)) for m in re.findall(motif, page)}
    if len(liste) < 100:
        sys.exit(f"Arrêt : {len(liste)} stations Electra seulement, la page a changé.")
    ids, st, sans = list(liste), [], []
    for i in range(0, len(ids), 20):
        q = " ".join(f'l{n}: location(id: "{x}") {{ evses {{ status connectors {{ chargeTariffId maxElectricPower }} }} '
                     "chargeTariffs { chargeTariffId currency elements { restrictions { dayOfWeek startTime endTime } "
                     "priceComponents { type price } } } }" for n, x in enumerate(ids[i:i + 20]))
        rep = json.loads(lire(ELECTRA_API, json.dumps({"query": "{" + q + "}"}).encode()))
        if rep.get("errors") or not rep.get("data"):
            sys.exit(f"Arrêt : réponse Electra en erreur : {str(rep.get('errors'))[:200]}")
        for n, x in enumerate(ids[i:i + 20]):
            nom, lat, lon = liste[x]
            loc = rep["data"][f"l{n}"] or {"evses": [], "chargeTariffs": []}
            ev = [e for e in loc["evses"] if e["status"] not in ("PLANNED", "REMOVED")]
            co = [c for e in ev for c in e["connectors"] if (c["maxElectricPower"] or 0) >= 50000]
            tarifs = {t["chargeTariffId"]: t for t in loc["chargeTariffs"]}
            usage = collections.Counter(c["chargeTariffId"] for c in co if c["chargeTariffId"] in tarifs)
            if not usage:
                sans.append(nom)
                continue
            if len(usage) > 1:
                print(f"Electra {nom} : {len(usage)} tarifs selon la prise, le plus courant est gardé")
            t = tarifs[usage.most_common(1)[0][0]]
            if t["currency"] != "EUR":
                sys.exit(f"Arrêt : devise inattendue pour {nom}.")
            groupes = {}
            for k, jour in enumerate(JOURS):
                tr = tranches_electra(nom, t, jour)
                controle_jour(nom, tr)
                groupes.setdefault(json.dumps(tr), [tr, ""])[1] += str(k + 1)
            if not (49.4 < lat < 51.6 and 2.5 < lon < 6.5):
                sys.exit(f"Arrêt : position impossible pour {nom}.")
            st.append([x[:8], nom, lat, lon, sum(1 for e in ev if any((c["maxElectricPower"] or 0) >= 50000 for c in e["connectors"])),
                       round(max(c["maxElectricPower"] for c in co) / 1000), [[j, tr] for tr, j in groupes.values()]])
        time.sleep(1)
    if sans:
        print(f"Electra : {len(sans)} stations sans prise rapide ou sans prix, ignorées : {', '.join(sans)}")
    if len(st) < 100 or len({t[0] for t in st}) != len(st):
        sys.exit(f"Arrêt : relevé Electra incomplet ({len(st)} stations).")
    return sorted(st, key=lambda t: t[1])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tesla")
    ap.add_argument("--electra", action="store_true")
    ap.add_argument("--essai", action="store_true")
    ap.add_argument("--forcer", action="store_true")
    o = ap.parse_args()
    d = json.loads(PAGE.read_text(encoding="utf-8"))
    jour = datetime.date.today().isoformat()

    if o.electra:
        st = releve_electra()
        avant = {t[0]: t for t in d.get("electra", {}).get("stations", [])}
        nouv = [t[1] for t in st if t[0] not in avant]
        modif = sum(t[0] in avant and t[6] != avant[t[0]][6] for t in st)
        print(f"Electra : {len(st)} stations, {len(nouv)} nouvelles, {len(avant.keys() - {t[0] for t in st})} retirées, {modif} horaires modifiés")
        prix = [p for t in st for _, tr in t[6] for _, _, p in tr]
        print(f"Electra : prix de {min(prix):.2f} à {max(prix):.2f} €")
        if avant and len(st) < .85 * len(avant) and not o.forcer:
            sys.exit("Arrêt : trop de stations Electra ont disparu, à vérifier.")
        d["electra"] = {"verifie": jour, "stations": st}
    elif o.tesla:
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
