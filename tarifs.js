const CHAMPS = ['bat', 'from', 'to', 'n', 'hour'];
function cout() {
  const E = Math.max(0, (num(S.to, 0, 100, 80) - num(S.from, 0, 100, 10)) / 100 * S.bat), n = num(S.n, 0, 60, 0);
  const b = Math.max(0, appli('Electra') + ECART[+S.hour]);
  const R = [['Electra, carte bancaire à la borne', direct('Electra') * E * n], ['Electra, appli gratuite', b * E * n],
    ['Electra+ Essential, abonnement compris', (b - .1) * E * n + 1.99], ['Electra+ Smart, abonnement compris', (b - .2) * E * n + 4.99],
    ['Lidl, sans abonnement', direct('Lidl') * E * n]];
  const max = Math.max(...R.map(r => r[1]), 1), el = R.slice(1, 4), w = [...el].sort((x, y) => x[1] - y[1])[0], pl = n > 1 ? 's' : '';
  $('verdict').textContent = !(E && n) ? 'Indique un niveau de charge et un nombre de charges pour comparer.'
    : w === el[0] ? `Avec ${n} charge${pl} par mois chez Electra, l'appli gratuite suffit.`
    : `Avec ${n} charge${pl} de ${Math.round(E)} kWh par mois chez Electra, ${w[0].split(',')[0]} est la formule la moins chère : ${eu(el[0][1] - w[1])} de moins par mois que l'appli gratuite.`;
  $('bars').innerHTML = R.map(r => `<div class="bar${r === w && E && n ? ' win' : ''}"><span>${r[0]}</span><strong>${eu(r[1])}/mois</strong><i><b style="width:${Math.max(0, r[1] / max * 100)}%"></b></i></div>`).join('');
}
function reseaux() {
  const noms = Object.keys(T0), moitie = Math.ceil(noms.length / 2);
  $('nets').innerHTML = [noms.slice(0, moitie), noms.slice(moitie)].map(col => `<div><div class="net hd"><span>Réseau</span><span>Sans carte</span><span>Avec appli</span></div>${col.map(n => {
    const auto = j => n === 'Tesla' && S.fix[n]?.[j] == null;
    return `<div class="net"><b>${esc(n)}</b>${[0, 1].map(j => `<input data-n="${esc(n)}" data-j="${j}" type="number" step="0.01" min="0" max="3" value="${auto(j) ? '' : (S.fix[n]?.[j] ?? T0[n][j]).toFixed(2)}" placeholder="${auto(j) ? 'horaire' : ''}" aria-label="${esc(n)}, ${j ? 'avec appli' : 'sans carte'}, en euros par kWh">`).join('')}<small>${esc(T0[n][3])}</small></div>`;
  }).join('')}</div>`).join('');
}
chargerTarifs().then(() => {
  for (const i of CHAMPS) { $(i).value = S[i]; $(i).addEventListener('input', e => { S[i] = e.target.value; cout(); garder(); }); }
  $('nets').addEventListener('input', e => {
    const { n, j } = e.target.dataset;
    (S.fix[n] ??= [null, null])[j] = e.target.value === '' ? null : num(e.target.value, 0, 3, null);
    cout(); garder();
  });
  $('reset').onclick = () => { S.fix = {}; reseaux(); cout(); garder(); };
  reseaux(); cout();
}).catch(() => { $('maj').textContent = 'Les prix ne se chargent pas. Recharge la page.'; });
