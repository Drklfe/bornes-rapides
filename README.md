# Bornes rapides pas chères

Trouve la borne de recharge rapide la moins chère sur un trajet en Belgique, selon la charge de la batterie.

- `index.html`, `app.js` : trajet et carte
- `tarifs.html`, `tarifs.js` : prix par réseau et abonnements
- `commun.js` : calcul des prix, partagé par les deux pages
- `bornes.json` : bornes `[réseau, latitude, longitude, kW, prises, commune, 1 si l'accès public n'est pas confirmé]`, 0 kW si la puissance est inconnue (Tesla et Electra sont dans `tarifs.json`)
- `tarifs.json` : prix, actualisés chaque semaine avec `maj_tarifs.py`

## Sources

- Bornes : © contributeurs OpenStreetMap, licence ODbL.
- Bornes de 150 kW ou plus en Wallonie, ajoutées en décembre 2026 : Service public de Wallonie (geoportail.wallonie.be, « Infrastructures de recharge pour véhicules électriques en Wallonie »), CC BY 4.0. Doublons retirés, noms de communes en français, accès semi-public ou restreint marqué comme non confirmé.
- Prix médians : Kargit-prijsbarometer snelladen (kargit.be), CC BY 4.0, arrondis au centime.
- Prix Tesla, Electra, Fastned, Ionity : pages officielles.
- Carte : OpenFreeMap et MapLibre. Itinéraire : OSRM (FOSSGIS). Adresses : Photon (komoot).

Site indépendant, sans lien avec les marques citées. Les prix sont indicatifs : seul le prix affiché à la borne compte.
