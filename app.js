// Trajet réel (OSRM), choix des bornes selon la batterie, carte MapLibre.
const OSRM = ['https://routing.openstreetmap.de/routed-car', 'https://router.project-osrm.org'];
const HPC = /Electra|Fastned|Ionity|Tesla|Sparki/;
let bornes = [], liste = [], ouvert = null, trajet = null, tour = 0, etat = '', sansItin = false, limite = 20;

/* ---------- Services externes ---------- */
// Au plus une requête d'itinéraire par seconde, comme le demande FOSSGIS.
let file = Promise.resolve();
const creneau = () => { const p = file; file = file.then(() => new Promise(r => setTimeout(r, 1100))); return p; };
async function osrm(chemin) {
  let err;
  for (const base of OSRM) {
    await creneau();
    try {
      const r = await fetch(base + chemin, { signal: AbortSignal.timeout(12000) }), d = await r.json();
      if (d.code === 'Ok') return d;
      if (d.code === 'NoRoute' || d.code === 'NoSegment') { err = new Error('NoRoute'); break; }
      err = new Error(d.code);
    } catch (e) { err = e; }
  }
  throw err;
}
const pt = p => p.lon.toFixed(5) + ',' + p.lat.toFixed(5);
const memo = new Map();
async function itineraire(a, b) {
  const cle = pt(a) + ';' + pt(b);
  if (memo.has(cle)) return memo.get(cle);
  const d = await osrm(`/route/v1/driving/${cle}?overview=full&geometries=geojson&annotations=duration,distance`);
  const r = d.routes[0], an = r.legs[0].annotation, km = [0], h = [0];
  an.distance.forEach((x, i) => { km.push(km[i] + x / 1000); h.push(h[i] + an.duration[i] / 3600); });
  const t = { pts: r.geometry.coordinates, kms: km, hs: h, km: r.distance / 1000, h: r.duration / 3600, a, b, via: new Map() };
  memo.set(cle, t);
  return t;
}
// Vrai détour : distances et durées départ -> borne -> arrivée, en une seule requête.
async function detours(t, choix) {
  const m = choix.filter(s => !t.via.has(s.id));
  if (!m.length) return;
  const n = m.length, src = [...Array(n + 1).keys()], dst = src.map(i => i + 1);
  const d = await osrm(`/table/v1/driving/${[t.a, ...m, t.b].map(pt).join(';')}?sources=${src.join(';')}&destinations=${dst.join(';')}&annotations=duration,distance`);
  m.forEach((s, i) => {
    const v = [d.distances[0][i], d.durations[0][i], d.distances[i + 1][n], d.durations[i + 1][n]];
    t.via.set(s.id, v.some(x => x == null) ? null : { k1: v[0] / 1000, h1: v[1] / 3600, k2: v[2] / 1000, h2: v[3] / 3600 });
  });
}

/* ---------- Calcul ---------- */
const X = 111.3 * Math.cos(50.6 * Math.PI / 180), Y = 111.2;
const vol = (p, q) => Math.hypot((p.lon - q.lon) * X, (p.lat - q.lat) * Y);
function projeter(s, t) {
  let m = 1e9, km = 0, h = 0;
  for (let i = 1; i < t.pts.length; i++) {
    const a = t.pts[i - 1], b = t.pts[i], u = (b[0] - a[0]) * X, v = (b[1] - a[1]) * Y, x = (s.lon - a[0]) * X, y = (s.lat - a[1]) * Y;
    if (Math.abs(x) > m + Math.abs(u) || Math.abs(y) > m + Math.abs(v)) continue;
    const l = u * u + v * v, f = l ? Math.max(0, Math.min(1, (x * u + y * v) / l)) : 0, d = Math.hypot(x - f * u, y - f * v);
    if (d < m) { m = d; km = t.kms[i - 1] + f * (t.kms[i] - t.kms[i - 1]); h = t.hs[i - 1] + f * (t.hs[i] - t.hs[i - 1]); }
  }
  return { d: m, km, h };
}
const batterie = () => {
  const bat = +S.bat, c = num(S.conso, 8, 60, 21) / 100, a = bat * num(S.soc, 0, 100, 50) / 100, garde = bat * num(S.res, 0, 60, 10) / 100;
  // Déjà sous la réserve : on accepte d'arriver à une borne avec 2 %.
  return { bat, c, a, garde, seuil: a > garde ? garde : bat * .02, max: bat * num(S.to, 20, 100, 80) / 100 };
};
const assezPuissante = s => (s.kw || s.kwEst) >= +S.kw;
const heureA = h => Math.floor((depart() + h) % 168);

async function calculTrajet(moi) {
  const t = await itineraire(S.a, S.b);
  if (moi !== tour) return;
  const B = batterie(), dmax = +S.det;
  t.besoin = B.a - t.km * B.c < B.garde - 1e-9;
  t.portee = Math.max(0, (B.a - B.garde) / B.c);
  t.fin = (B.a - t.km * B.c) / B.bat * 100;
  // 1. Tri rapide à vol d'oiseau, 2. vrai détour pour les meilleures.
  const pres = [];
  for (const s of bornes) {
    if (!assezPuissante(s)) continue;
    const p = projeter(s, t);
    if (p.d > dmax * .8 + 1) continue;
    const ar = B.a - (p.km + p.d * 1.3) * B.c, pr = prix(s, heureA(p.h));
    pres.push({ s, p, ar, pr, v: pr ? pr.min * (t.besoin ? Math.max(1, (t.km + p.d * 2.6) * B.c + B.garde - B.a) : 1) + p.d * .02 : 99 });
  }
  const cher = (x, y) => x.v - y.v, ok = pres.filter(x => x.ar >= B.seuil), loin = pres.filter(x => x.ar < B.seuil);
  let choix = [...new Set([...[...ok].sort(cher).slice(0, 30), ...[...ok].sort((x, y) => y.p.km - x.p.km).slice(0, 8)])];
  const unSeul = ok.some(x => (t.km - x.p.km) * B.c + B.garde <= B.bat);
  if (t.besoin && !unSeul) choix = choix.concat(loin.sort(cher).slice(0, 30));
  t.estime = false;
  try { await detours(t, choix.map(x => x.s)); } catch (e) { t.estime = true; }
  if (moi !== tour) return;
  const C = [];
  for (const x of choix) {
    const v = t.estime ? { k1: x.p.km + x.p.d * 1.3, h1: x.p.h + x.p.d / 40, k2: t.km - x.p.km + x.p.d * 1.3, h2: t.h - x.p.h + x.p.d / 40 } : t.via.get(x.s.id);
    if (!v) continue;
    const dm = Math.max(0, (v.h1 + v.h2 - t.h) * 60);
    if (dm > dmax + .5) continue;
    C.push({ s: x.s, ...v, dm, dk: Math.max(0, v.k1 + v.k2 - t.km), ar: B.a - v.k1 * B.c, h: heureA(v.h1), pr: prix(x.s, heureA(v.h1)) });
  }
  t.deux = null;
  const seuls = C.filter(x => {
    if (x.ar < B.seuil) return false;
    const reste = x.k2 * B.c + B.garde - x.ar;
    x.E = t.besoin ? Math.max(1, reste) : Math.max(0, B.max - x.ar);
    x.cible = (x.ar + x.E) / B.bat * 100;
    return x.ar + reste <= B.bat + 1e-9;
  });
  if (t.besoin && !seuls.length) t.deux = deuxArrets(C, B);
  const perdu = x => x.dm + minutes(x.s.kw || x.s.kwEst, x.E), val = x => x.pr ? (t.besoin ? x.pr.min * x.E : x.pr.min) : 99;
  liste = seuls.sort((x, y) => !x.pr - !y.pr || (S.tri === 'temps' ? perdu(x) - perdu(y) : val(x) - val(y)) || x.dm - y.dm);
  trajet = t;
}
// Deux arrêts : toutes les paires, en chargeant surtout là où c'est le moins cher.
function deuxArrets(C, B) {
  let best = null;
  for (const x of C) {
    if (x.ar < B.seuil || !x.pr) continue;
    for (const y of C) {
      const k = y.k1 - x.k1 + x.dk;
      if (!y.pr || y.k1 - x.k1 < 10) continue;
      const mini = Math.max(1, k * B.c + B.garde - x.ar), total = (k + y.k2) * B.c + B.garde - x.ar;
      if (x.ar + mini > B.bat) continue;
      const E1 = x.pr.min <= y.pr.min ? Math.max(mini, Math.min(B.max - x.ar, total - 1)) : mini, ar2 = x.ar + E1 - k * B.c, E2 = Math.max(1, total - E1);
      if (ar2 + E2 > B.bat + 1e-9) continue;
      const cout = E1 * x.pr.min + E2 * y.pr.min + (x.dm + y.dm) * .02;
      if (!best || cout < best.cout) best = { cout, x: { ...x, E: E1, cible: (x.ar + E1) / B.bat * 100 }, y: { ...y, ar: ar2, E: E2, cible: (ar2 + E2) / B.bat * 100, h: heureA(y.h1 + x.dm / 60 + minutes(x.s.kw || x.s.kwEst, E1) / 60) } };
    }
  }
  if (best) best.y.pr = prix(best.y.s, best.y.h);
  return best;
}
function calculAutour(c, rayon) {
  const h = heureA(0), E = +S.bat * .7;
  trajet = null;
  liste = bornes.filter(assezPuissante).map(s => ({ s, d: vol(s, c), h, E, pr: prix(s, h) })).filter(x => x.d <= rayon)
    .sort((x, y) => (x.pr?.min ?? 99) - (y.pr?.min ?? 99) || x.d - y.d);
}
async function calcul(recadrer) {
  const moi = ++tour;
  garder(); etat = ''; sansItin = false; limite = 20;
  if (recadrer) ouvert = null;
  if (S.mode === 'A') {
    if (S.c) calculAutour(S.c, +S.rad); else { liste = []; trajet = null; etat = 'Indique un lieu, ou utilise ta position.'; }
  } else if (!S.a || !S.b) {
    liste = []; trajet = null; etat = 'Indique un départ et une destination.';
  } else {
    if (!memo.has(pt(S.a) + ';' + pt(S.b))) { $('sum').innerHTML = '<p>Calcul du trajet…</p>'; $('list').innerHTML = ''; }
    try { await calculTrajet(moi); } catch (e) {
      if (moi !== tour) return;
      if (e.message === 'NoRoute') { liste = []; trajet = null; etat = 'Aucune route trouvée entre ces deux lieux.'; } else {
        sansItin = true;
        calculAutour(S.a, Math.max(2, Math.min(60, (batterie().a - batterie().seuil) / batterie().c / 1.4)));
        console.warn('Itinéraire indisponible', e);
      }
    }
  }
  if (moi !== tour) return;
  if (ouvert && !affichees().some(x => x.s.id === ouvert)) ouvert = null;
  afficher(); carte(recadrer);
}
const affichees = () => trajet?.deux ? [trajet.deux.x, trajet.deux.y] : liste;

/* ---------- Affichage ---------- */
const duree = h => { const m = Math.round(h * 60); return m < 60 ? m + '\u00a0min' : Math.floor(m / 60) + '\u00a0h\u00a0' + String(m % 60).padStart(2, '0'); };
const nom = x => `${esc(x.s.net)}, ${esc(x.s.ville)}`;
const dureeCharge = x => minutes(x.s.kw || x.s.kwEst, x.E);
const pct = kwh => Math.round(kwh / +S.bat * 100);
const boite = (x, titre) => `<div class="pickbox">${titre}<b>${nom(x)}</b>Km ${Math.round(x.k1)}, détour de ${Math.round(x.dm)} min. Charge de ${pct(x.ar)} à ${Math.ceil(x.cible)} % : ${Math.round(x.E)} kWh, environ ${dureeCharge(x)} min${x.pr ? `, <strong>${eu(x.pr.min * x.E)}</strong>` : ''}.${x.s.doute ? ' <strong>Accès public à vérifier.</strong>' : ''}</div>`;
function resume() {
  if (etat) return `<p>${etat}</p>`;
  if (S.mode === 'A' || sansItin) {
    const tete = sansItin ? '<p><strong>Le calcul d\'itinéraire ne répond pas.</strong> Voici les bornes autour de ton départ, à portée de ta batterie. Réessaie dans quelques minutes.</p>' : '';
    if (!liste.length) return tete + `<p>Aucune borne ici. ${sansItin ? 'Baisse' : 'Élargis le rayon ou baisse'} la puissance minimale.</p>`;
    return tete + `<p>${liste.length} borne${liste.length > 1 ? 's' : ''} autour de ${esc((sansItin ? S.a : S.c).nom)}. ${liste.some(x => x.pr?.abo) ? noteAbo() : ''}</p>`;
  }
  const t = trajet, B = batterie();
  let o = `<p>${Math.round(t.km)} km, ${duree(t.h)} de route sans trafic. `;
  o += !t.besoin ? `<strong>Tu arrives avec environ ${Math.round(t.fin)} % sans charger.</strong></p>` : t.portee > 0 ? `Ta batterie permet environ ${Math.round(t.portee)} km en gardant ${Math.round(B.garde / B.bat * 100)} %.</p>` : 'Ta batterie est déjà sous la réserve à garder.</p>';
  if (t.deux) o += boite(t.deux.x, 'Premier arrêt') + boite(t.deux.y, 'Deuxième arrêt');
  else if (t.besoin && liste[0]) o += boite(liste[0], S.tri === 'temps' ? 'Arrêt le plus rapide' : 'Arrêt le moins cher');
  else if (t.besoin) o += '<p><strong>Aucune solution avec un ou deux arrêts.</strong> Charge avant de partir, augmente le détour ou baisse la puissance minimale.</p>';
  else if (liste.length) o += '<p>Si tu veux charger quand même, voici les bornes sur la route.</p>';
  if (affichees().some(x => x.pr?.abo)) o += `<p class="note">${noteAbo()}</p>`;
  if (t.estime) o += '<p class="note">Détours estimés : le service de calcul ne répond pas.</p>';
  if ([S.a, S.b].some(p => p.pays && p.pays !== 'BE')) o += '<p class="note">Seules les bornes en Belgique sont connues. Hors de Belgique, il en existe d\'autres sur ta route.</p>';
  return o;
}
function detail(x) {
  const p = x.pr, T = trajet && !sansItin, s = x.s;
  const h = []; for (const a of tranches(s, x.h) || []) { const l = h.at(-1); if (l && l[2] === a[2]) l[1] = a[1]; else h.push([...a]); }
  let o = '<div class="more">';
  if (T) o += `<p>Arrivée avec environ ${pct(x.ar)} %, charge jusqu'à ${Math.ceil(x.cible)} % : ${Math.round(x.E)} kWh, environ ${dureeCharge(x)} min.</p>`;
  else o += `<p>Exemple pour ${Math.round(x.E)} kWh (de 10 à 80 %), environ ${dureeCharge(x)} min.</p>`;
  const tab = moins => `<table class="tou">${h.map(a => { const v = Math.max(0, a[2] - moins); return `<tr${x.h % 24 >= a[0] && x.h % 24 < a[1] ? ' class="on"' : ''}><td>${a[0]} h à ${a[1]} h</td><td><b>${eu(v)}</b>/kWh</td><td>${eu(v * x.E)}</td></tr>`; }).join('')}</table>`;
  if (p?.station && s.sem) o += `<p>Prix de cette station le ${JOURS[Math.floor(x.h / 24)]}, avec ${esc(p.qui)} :</p>${tab(REMISE[S.plan])}<p>Par carte bancaire à la borne : environ <b>${eu(p.d)}</b>/kWh, soit ${eu(p.d * x.E)}.</p><p class="note">Horaires relevés le ${jour(TAR.electra.verifie)}. Le prix du début de charge reste fixe jusqu'à la fin.</p>`;
  else if (p?.station) o += `<p>Prix de cette station, autres marques, sans abonnement :</p>${tab(0)}<p>Des frais d'encombrement de 0,50 €/min peuvent s'ajouter.</p>`;
  else if (p) o += `<p>Prix habituel du réseau, à vérifier à la borne.</p><p>Sans carte : <b>${eu(p.d)}</b>/kWh, soit ${eu(p.d * x.E)}.</p>${p.a < p.d - .001 ? `<p>Avec ${esc(p.qui)} : <b>${eu(p.a)}</b>/kWh, soit ${eu(p.a * x.E)}.</p>` : ''}<p class="note">${esc(T0[s.net][3])}</p>`;
  else o += '<p>Aucun prix fiable pour ce réseau.</p>';
  if (s.doute) o += '<p>Accès public non confirmé : vérifie avant de partir.</p>';
  if (!s.kw) o += '<p>Puissance inconnue : vérifie-la avant de partir.</p>';
  const but = `${s.lat},${s.lon}`, g = T ? `origin=${S.a.lat},${S.a.lon}&destination=${S.b.lat},${S.b.lon}&waypoints=${but}` : `destination=${but}`;
  return o + `<a href="https://www.google.com/maps/dir/?api=1&${g}" target="_blank" rel="noopener">${T ? 'Trajet avec cet arrêt' : 'Itinéraire'} dans Google Maps</a></div>`;
}
function afficher() {
  $('sum').innerHTML = resume();
  const T = trajet && !sansItin, L = affichees(), cout = T && trajet.besoin;
  $('list').innerHTML = L.slice(0, limite).map(x => {
    const on = x.s.id === ouvert, p = x.pr;
    return `<li><button class="row" type="button" data-i="${x.s.id}" aria-expanded="${on}"><b>${nom(x)}</b><span class="pr">${p ? eu(cout ? p.min * x.E : p.min) : 'Prix inconnu'}</span><small>${T ? `Km ${Math.round(x.k1)}, détour ${Math.round(x.dm)} min, arrivée à ${pct(x.ar)} %` : `à ${x.d.toFixed(1).replace('.', ',')} km`}, ${x.s.kw ? x.s.kw + ' kW' : 'puissance à vérifier'}, ${x.s.q} prise${x.s.q > 1 ? 's' : ''}</small><small>${p ? (cout ? eu(p.min) : '') + '/kWh' + (p.station ? `<br>à ${x.h % 24} h` : '<br>prix réseau') : ''}</small></button>${on ? detail(x) : ''}</li>`;
  }).join('') + (L.length > limite ? `<li><button class="btn" id="plus" type="button">Voir les ${L.length - limite} autres</button></li>` : '');
}
function choisir(id, defiler) {
  ouvert = ouvert === id ? null : id;
  if (affichees().findIndex(x => x.s.id === id) >= limite) limite = 999;
  afficher(); carte();
  const b = $('list').querySelector(`[data-i="${id}"]`);
  if (defiler) b?.scrollIntoView({ block: 'nearest' }); else b?.focus({ preventScroll: true });
}

/* ---------- Carte ---------- */
let map = null, pret = false, reperes = [], cadre = null;
const sombre = matchMedia('(prefers-color-scheme:dark)');
const fond = () => 'https://tiles.openfreemap.org/styles/' + (sombre.matches ? 'fiord' : 'liberty');
const vide = { type: 'FeatureCollection', features: [] };
const panne = t => { $('nomap').textContent = t; $('nomap').hidden = !t; };
function creerCarte() {
  try {
    map = new maplibregl.Map({ container: 'map', style: fond(), bounds: [[2.4, 49.45], [6.45, 51.55]], attributionControl: { compact: false }, dragRotate: false, pitchWithRotate: false, cooperativeGestures: innerWidth < 820, locale: { 'CooperativeGesturesHandler.MobileHelpText': 'Utilise deux doigts pour déplacer la carte', 'CooperativeGesturesHandler.MacHelpText': 'Utilise ⌘ + défilement pour zoomer', 'CooperativeGesturesHandler.WindowsHelpText': 'Utilise Ctrl + défilement pour zoomer', 'NavigationControl.ZoomIn': 'Zoomer', 'NavigationControl.ZoomOut': 'Dézoomer' } });
  } catch (e) { map = null; panne('La carte ne peut pas s\'afficher ici. La liste des bornes reste utilisable.'); return; }
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  const garde = setTimeout(() => { if (!pret) panne('Le fond de carte ne répond pas. La liste des bornes reste utilisable.'); }, 12000);
  map.on('style.load', () => {
    clearTimeout(garde); panne('');
    for (const l of map.getStyle().layers) if (l.type === 'symbol' && /place/.test(l['source-layer'] || '')) map.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:fr'], ['get', 'name:latin'], ['get', 'name']]);
    map.addSource('route', { type: 'geojson', data: vide });
    map.addSource('bornes', { type: 'geojson', data: vide });
    const trait = { 'line-cap': 'round', 'line-join': 'round' };
    map.addLayer({ id: 'r0', type: 'line', source: 'route', layout: trait, paint: { 'line-color': '#fff', 'line-width': 9 } });
    map.addLayer({ id: 'r1', type: 'line', source: 'route', filter: ['==', ['get', 'k'], 'ok'], layout: trait, paint: { 'line-color': '#0a63e0', 'line-width': 5.5 } });
    map.addLayer({ id: 'r2', type: 'line', source: 'route', filter: ['==', ['get', 'k'], 'ko'], paint: { 'line-color': '#d9002b', 'line-width': 4, 'line-dasharray': [2, 1.5] } });
    map.addLayer({ id: 'pts', type: 'circle', source: 'bornes', layout: { 'circle-sort-key': ['-', 0, ['get', 'r']] }, paint: { 'circle-radius': ['case', ['get', 'on'], 11, 7.5], 'circle-color': ['get', 'c'], 'circle-stroke-color': ['case', ['get', 'on'], '#d9002b', '#0a1f3d'], 'circle-stroke-width': ['case', ['get', 'on'], 3.5, 1.5] } });
    map.addLayer({ id: 'txt', type: 'symbol', source: 'bornes', layout: { 'text-field': ['get', 't'], 'text-font': ['Noto Sans Bold'], 'text-size': 14, 'text-variable-anchor': ['bottom', 'left', 'right', 'top'], 'text-radial-offset': .8, 'symbol-sort-key': ['get', 'r'] }, paint: { 'text-color': '#0a1f3d', 'text-halo-color': '#ffe682', 'text-halo-width': 2.5 } });
    pret = true; carte();
  });
  map.on('click', 'pts', e => choisir(e.features[0].properties.id, true));
  map.on('mouseenter', 'pts', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'pts', () => { map.getCanvas().style.cursor = ''; });
  sombre.addEventListener('change', () => { pret = false; map.setStyle(fond(), { diff: false }); });
}
function repere(p, classe, texte, ancre) {
  const d = document.createElement('div'); d.className = 'pin ' + classe; d.textContent = texte;
  reperes.push(new maplibregl.Marker({ element: d, anchor: ancre || 'bottom' }).setLngLat([p.lon, p.lat]).addTo(map));
}
function carte(recadrer) {
  if (!map) return;
  const L = affichees(), T = trajet && !sansItin, F = (g, p) => ({ type: 'Feature', geometry: g, properties: p });
  if (recadrer) {
    const P = T ? trajet.pts : S.mode === 'A' && S.c ? [[S.c.lon - S.rad / X, S.c.lat - S.rad / Y], [S.c.lon + S.rad / X, S.c.lat + S.rad / Y]] : sansItin ? [[S.a.lon - .6, S.a.lat - .4], [S.a.lon + .6, S.a.lat + .4]] : null;
    if (P) { const b = new maplibregl.LngLatBounds(); P.forEach(p => b.extend(p)); map.fitBounds(b, { padding: innerWidth < 820 ? 40 : 70, duration: 0, maxZoom: 14 }); }
  }
  reperes.forEach(m => m.remove()); reperes = [];
  if (S.mode === 'A') { if (S.c) repere(S.c, 'a', S.c.nom); } else { if (S.a) repere(S.a, 'a', 'Départ'); if (S.b) repere(S.b, 'b', 'Arrivée'); }
  if (T && trajet.besoin) (trajet.deux ? L : L.slice(0, 1)).forEach((x, i) => repere(x.s, 's', trajet.deux ? `Arrêt ${i + 1}` : 'Arrêt conseillé', 'top'));
  if (!pret) return;
  const R = [];
  if (T) {
    const i = trajet.besoin ? trajet.kms.findIndex(k => k > trajet.portee) : -1, l = c => ({ type: 'LineString', coordinates: c });
    if (i < 0) R.push(F(l(trajet.pts), { k: 'ok' })); else { if (i > 1) R.push(F(l(trajet.pts.slice(0, i)), { k: 'ok' })); R.push(F(l(trajet.pts.slice(Math.max(0, i - 1))), { k: 'ko' })); }
  }
  map.getSource('route').setData({ type: 'FeatureCollection', features: R });
  map.getSource('bornes').setData({ type: 'FeatureCollection', features: L.map((x, r) => F({ type: 'Point', coordinates: [x.s.lon, x.s.lat] }, { id: x.s.id, r, on: x.s.id === ouvert, t: x.pr ? x.pr.min.toFixed(2).replace('.', ',') : '?', c: !x.pr ? '#9aa5b1' : x.pr.min <= .65 ? '#ffd21f' : x.pr.min <= .755 ? '#fff' : '#8db8f0' })) });
}

/* ---------- Recherche d'adresse ---------- */
async function chercher(q, signal) {
  const r = await fetch('https://photon.komoot.io/api/?limit=8&lang=fr&lat=50.6&lon=4.6&q=' + encodeURIComponent(q), { signal });
  if (!r.ok) throw new Error('photon ' + r.status);
  const vus = new Set(), o = [];
  for (const f of (await r.json()).features) {
    const p = f.properties, [lon, lat] = f.geometry.coordinates;
    if (/bus_stop|platform|stop/.test(p.osm_value)) continue;
    const n = p.name || [p.street, p.housenumber].filter(Boolean).join(' '), v = [p.name && p.street ? [p.street, p.housenumber].filter(Boolean).join(' ') : '', p.city !== n ? p.city : '', p.countrycode === 'BE' ? (p.city || !p.state ? '' : /Brux/.test(p.state) ? 'Bruxelles' : 'prov. ' + p.state) : p.country].filter(Boolean).join(', ');
    const t = v ? `${n}, ${v}` : n;
    if (!n || vus.has(t)) continue;
    vus.add(t); o.push({ nom: n, texte: t, lat, lon, pays: p.countrycode });
  }
  return o.slice(0, 5);
}
function champ(boiteEl) {
  const k = boiteEl.dataset.k, i = boiteEl.querySelector('input'), u = boiteEl.querySelector('ul');
  let sug = [], sel = -1, min = 0, ctl = null;
  const fermer = () => { u.hidden = true; i.setAttribute('aria-expanded', 'false'); i.removeAttribute('aria-activedescendant'); sel = -1; };
  const montrer = msg => { u.innerHTML = msg ? `<li>${msg}</li>` : sug.map((s, n) => `<li id="${u.id}-${n}" role="option" data-n="${n}" aria-selected="${n === sel}">${esc(s.texte)}</li>`).join(''); u.hidden = false; i.setAttribute('aria-expanded', 'true'); if (sel >= 0) i.setAttribute('aria-activedescendant', `${u.id}-${sel}`); };
  const prendre = p => { clearTimeout(min); ctl?.abort(); S[k] = p; i.value = p.texte; sug = []; fermer(); calcul(true); };
  const lancer = async premier => {
    const q = i.value.trim(); ctl?.abort(); if (q.length < 3) return fermer();
    const c = ctl = new AbortController(), lim = setTimeout(() => c.abort('lent'), 10000);
    try { sug = await chercher(q, c.signal); if (c !== ctl) return; sel = -1; if (premier && sug[0]) prendre(sug[0]); else montrer(sug.length ? '' : 'Adresse introuvable'); } catch (e) { if (c === ctl && (!c.signal.aborted || c.signal.reason === 'lent')) { sug = []; montrer('La recherche d\'adresse ne répond pas'); } } finally { clearTimeout(lim); }
  };
  i.addEventListener('input', () => { clearTimeout(min); sug = []; min = setTimeout(lancer, 350); });
  i.addEventListener('focus', () => i.select());
  i.addEventListener('blur', () => setTimeout(() => { fermer(); ctl?.abort(); if (S[k]) i.value = S[k].texte; }, 150));
  i.addEventListener('keydown', e => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && sug.length) { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + sug.length) % sug.length; montrer(); }
    if (e.key === 'Enter') { e.preventDefault(); clearTimeout(min); if (sug.length) prendre(sug[Math.max(0, sel)]); else if (i.value !== S[k]?.texte) lancer(true); }
    if (e.key === 'Escape') fermer();
  });
  u.addEventListener('mousedown', e => { e.preventDefault(); const l = e.target.closest('[data-n]'); if (l) prendre(sug[+l.dataset.n]); });
  return () => { i.value = S[k]?.texte || ''; };
}

/* ---------- Démarrage ---------- */
const REGL = ['soc', 'heure', 'rad', 'bat', 'conso', 'res', 'det', 'kw', 'tri', 'plan'];
let remplir = [];
function mode() {
  $('mT').setAttribute('aria-pressed', S.mode === 'T'); $('mA').setAttribute('aria-pressed', S.mode === 'A');
  document.querySelectorAll('[data-m]').forEach(e => { e.hidden = e.dataset.m !== S.mode; });
  document.querySelectorAll('.place').forEach(e => { e.hidden = (e.dataset.k === 'c') !== (S.mode === 'A'); });
  $('hl').textContent = S.mode === 'T' ? 'Heure de départ' : 'Heure de charge';
}
async function demarrer() {
  $('heure').innerHTML = '<option value="now">Maintenant</option>' + Array.from({ length: 24 }, (_, h) => `<option value="${h}">${h} h</option>`).join('');
  $('f').addEventListener('submit', e => e.preventDefault());
  remplir = [...document.querySelectorAll('.place')].map(champ);
  remplir.forEach(f => f());
  let att = 0;
  for (const i of REGL) { $(i).value = S[i]; $(i).addEventListener('input', e => { S[i] = e.target.value; clearTimeout(att); att = setTimeout(() => calcul(i === 'rad'), 300); }); }
  for (const m of ['T', 'A']) $('m' + m).onclick = () => { S.mode = m; mode(); calcul(true); };
  $('inv').onclick = () => { [S.a, S.b] = [S.b, S.a]; remplir.forEach(f => f()); calcul(true); };
  document.querySelectorAll('[data-gps]').forEach(b => {
    b.onclick = () => {
      if (!navigator.geolocation) { b.textContent = 'Indisponible'; return; }
      b.textContent = 'Recherche…';
      navigator.geolocation.getCurrentPosition(p => { b.textContent = 'Ma position'; S[b.dataset.gps] = { nom: 'ma position', texte: 'Ma position', lat: p.coords.latitude, lon: p.coords.longitude, gps: true }; remplir.forEach(f => f()); calcul(true); }, () => { b.textContent = 'Position refusée'; }, { timeout: 15000, maximumAge: 60000 });
    };
  });
  $('list').addEventListener('click', e => { if (e.target.id === 'plus') { limite = 999; afficher(); return; } const b = e.target.closest('.row'); if (b) choisir(b.dataset.i); });
  mode(); creerCarte();
  try {
    const [r] = await Promise.all([fetch('bornes.json', { cache: 'no-cache' }), chargerTarifs()]);
    if (!r.ok) throw new Error('bornes ' + r.status);
    bornes = (await r.json()).map(([net, lat, lon, kw, q, ville, doute], n) => ({ id: 'b' + n, net, lat, lon, kw, q, ville, doute }));
    for (const [id, ville, lat, lon, q, kw, ouvertA, tp] of TAR.tesla.stations) if (ouvertA) bornes.push({ id: 't' + id, net: 'Tesla', ville, lat, lon, kw, q, tp });
    for (const [id, ville, lat, lon, q, kw, sem] of TAR.electra.stations) bornes.push({ id: 'e' + id, net: 'Electra', ville, lat, lon, kw, q, sem });
    for (const s of bornes) s.kwEst = HPC.test(s.net) ? 150 : 50; // sert seulement si la puissance est inconnue
  } catch (e) { $('sum').innerHTML = '<p>Les données ne se chargent pas. Recharge la page.</p>'; console.error(e); return; }
  calcul(true);
  let h = Math.floor(heureBxl());
  setInterval(() => { const n = Math.floor(heureBxl()); if (n !== h) { h = n; if (S.heure === 'now') calcul(); } }, 60000);
}
demarrer();
