// Prix, réglages et petites fonctions partagés par les deux pages.
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const eu = v => v.toFixed(2).replace('.', ',') + '\u00a0€';
const num = (v, min, max, sinon) => { v = parseFloat(String(v).replace(',', '.')); return isFinite(v) ? Math.min(max, Math.max(min, v)) : sinon; };
const jour = d => new Date(d + 'T12:00').toLocaleDateString('fr-BE', { day: 'numeric', month: 'long', year: 'numeric' });

const DEFAUT = {
  mode: 'T', a: null, b: null, c: null, soc: '50', res: '10', conso: '21', bat: '80.7', to: '80',
  heure: 'now', kw: '150', det: '10', rad: '20', tri: 'prix', plan: 'app', hour: '1', from: '10', n: '1', fix: {}
};
let S = { ...DEFAUT, fix: {} };
try { S = { ...S, ...JSON.parse(localStorage.getItem('bornes3') || '{}') }; } catch (e) { /* stockage indisponible */ }
S.fix ??= {};
// La position GPS n'est jamais enregistrée.
const garder = () => { try { localStorage.setItem('bornes3', JSON.stringify(S, (k, v) => v?.gps ? null : v)); } catch (e) { /* idem */ } };

let TAR = null, T0 = {};
async function chargerTarifs() {
  const r = await fetch('tarifs.json', { cache: 'no-cache' });
  if (!r.ok) throw new Error('tarifs ' + r.status);
  TAR = await r.json();
  T0 = TAR.reseaux;
  for (const n in T0) T0[n][3] = T0[n][3].replace('{mois}', TAR.mois);
  const v = [TAR.verifie, TAR.tesla.verifie, TAR.electra.verifie].sort()[0], vieux = (Date.now() - new Date(v)) / 864e5 > 45;
  $('maj').textContent = `Prix vérifiés le ${jour(v)}.` + (vieux ? ' Ils sont peut-être dépassés.' : '');
}

const direct = n => S.fix[n]?.[0] ?? T0[n]?.[0];
const appli = n => S.fix[n]?.[1] ?? T0[n]?.[1];
const ABO = { ess: ['Essential', 1.99], smart: ['Smart', 4.99] };
const REMISE = { app: 0, ess: .1, smart: .2 };
const ECART = [-.1, 0, .11]; // Electra : heure creuse, standard, pointe
const heureBxl = () => { const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Brussels', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date()).split(':'); return +h + m / 60; };
const JOURS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const jourBxl = () => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Brussels', weekday: 'short' }).format(new Date()));
// Moments comptés en heures depuis lundi 0 h (0 à 167). Une heure déjà passée aujourd'hui veut dire demain.
const depart = () => { const n = heureBxl(), h = S.heure === 'now' ? n : +S.heure; return jourBxl() * 24 + h + (h < Math.floor(n) ? 24 : 0); };
// Horaires d'une borne ce jour-là. Tesla : les mêmes chaque jour. Electra : selon le jour.
const tranches = (s, q) => s.sem ? s.sem.find(g => g[0].includes(Math.floor(q / 24) + 1))[1] : s.tp;

// Prix d'une borne à un moment donné : d sans carte, a avec l'appli, min le plus bas des deux.
function prix(s, q) {
  const net = s.net, t = tranches(s, q)?.find(t => q % 24 >= t[0] && q % 24 < t[1]);
  if (net === 'Tesla' && t && S.fix[net]?.[0] == null) return { d: t[2], a: t[2], min: t[2], qui: T0[net][2], station: true };
  const d = direct(net);
  if (d == null) return null;
  let a = appli(net), qui = T0[net][2], abo = false, station = false;
  if (net === 'Electra') {
    if (t && S.fix[net]?.[1] == null) { a = t[2]; station = true; }
    a = Math.max(0, a - REMISE[S.plan]);
    qui = 'Electra' + ({ app: '', ess: '+ Essential', smart: '+ Smart' })[S.plan];
    abo = S.plan !== 'app';
  }
  if (S.plan === 'smart' && /Ionity|Fastned/.test(net) && d * .9 < a) { a = d * .9; qui = 'Electra+ Smart'; abo = true; }
  return { d, a, qui, station, abo: abo && a < d, min: Math.min(d, a) };
}
const noteAbo = () => ABO[S.plan] ? `Abonnement ${ABO[S.plan][0]} de ${eu(ABO[S.plan][1])}/mois non compris.` : '';
// Durée de charge estimée, par temps doux, avec la puissance moyenne qu'accepte une i4.
const minutes = (kw, kwh) => Math.max(1, Math.round(kwh / (kw <= 50 ? kw : kw <= 150 ? 50 + (kw - 50) * .55 : 112) * 60));
