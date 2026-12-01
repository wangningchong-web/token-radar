// Token Launch Radar dashboard logic. Data arrives as window.RADAR (data.js).
// Row columns: 0 slug, 1 name, 2 rank, 3 implied, 4 tvl, 5 chg7d, 6 ageDays,
// 7 catIdx, 8 chains, 9 watch, 10 multiple, 11 growthF, 12 ageF, 13 planCsv,
// 14 amtUsd, 15 gasIdx, 16 assetIdx, 17 weeksIdx, 18 tvlShort, 19 chain.
(function () {
  'use strict';
  var D = window.RADAR;
  var M = D.meta;
  var C = { slug: 0, name: 1, rank: 2, implied: 3, tvl: 4, chg: 5, age: 6, cat: 7, chains: 8, watch: 9, mult: 10, gf: 11, af: 12, plan: 13, amt: 14, gas: 15, asset: 16, weeks: 17, tvlShort: 18, chain: 19 };
  var BAND_EDGES = [0, 50000000, 200000000, 1000000000, Infinity];

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function commas(n) { return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function usd(n) { return '$' + commas(n); }
  function usdShort(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + Math.round(n / 1e6) + 'M';
    if (n >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function pct(x) {
    if (x === null || x === undefined) return '—';
    var s = (x > 0 ? '+' : '') + x.toFixed(1) + '%';
    return '<span class="' + (x >= 0 ? 'pos' : 'neg') + '">' + s + '</span>';
  }
  function ageText(days) {
    if (days === null || days === undefined) return '—';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return days + 'd';
  }
  function bandOf(tvl) {
    for (var i = 0; i < BAND_EDGES.length - 1; i++) if (tvl >= BAND_EDGES[i] && tvl < BAND_EDGES[i + 1]) return i;
    return BAND_EDGES.length - 2;
  }
  function catName(r) { return D.cats[r[C.cat]] || 'Other'; }
  function chainList(r) { return r[C.chains] ? r[C.chains].split('|') : []; }

  // Farm plan expansion: same templates and parameters the board was built with.
  function expandSteps(r) {
    var params = {
      name: r[C.name],
      chain: r[C.chain],
      asset: r[C.asset] === 1 ? 'BTC' : 'USDC',
      amt: '$' + commas(r[C.amt]),
      gas: D.gasNotes[r[C.gas]],
      weeks: r[C.weeks] === 1 ? '4–8 weeks' : '8–12 weeks',
      tvl: r[C.tvlShort],
    };
    return r[C.plan].split(',').map(function (idx) {
      return D.templates[Number(idx)].replace(/\{(\w+)\}/g, function (m, k) {
        return params[k] !== undefined ? params[k] : m;
      });
    });
  }

  // ---------------------------------------------------------- header / stats / method
  $('asof').innerHTML = 'Snapshot as of <b>' + esc(M.asOf) + '</b><br>' + esc(M.source);
  var boardTvl = D.rows.reduce(function (n, r) { return n + r[C.tvl]; }, 0);
  var stats = [
    [M.protocolCount, 'protocols tracked'],
    [M.boardCount, 'on the radar'],
    [M.watchlistCount, 'house watchlist'],
    [M.liveCount, 'token already live'],
    [M.productCount, 'products excluded'],
    [usdShort(boardTvl), 'radar TVL combined'],
  ];
  $('stats').innerHTML = stats.map(function (s) {
    return '<div class="stat"><div class="v">' + esc(s[0]) + '</div><div class="k">' + esc(s[1]) + '</div></div>';
  }).join('');

  var bandRows = M.bandLabels.map(function (label, i) {
    return '<tr><td>' + esc(label) + '</td><td class="num">' + M.bandMedians[i].toFixed(3) + '×</td><td class="num">' + M.bandCounts[i] + '</td></tr>';
  }).join('');
  var catRows = M.catMedians.map(function (c) {
    return '<tr><td>' + esc(c[0]) + '</td><td class="num">' + c[1].toFixed(3) + '×</td><td class="num">' + c[2] + '</td></tr>';
  }).join('');
  $('method-body').innerHTML =
    '<p>Each candidate records no token ticker on DefiLlama and is not a wrapped, staked, bridged or exchange product of a token that already trades. Its implied launch value is ' +
    '<code>TVL × multiple × growth × age</code>, where the multiple is the median market-cap-to-TVL ratio of the ' +
    M.refCount + ' live protocols in the same TVL band, blended with its category median (weight n/(n+6), so thin categories barely move it) and clamped to [0.005, 2]. ' +
    'Growth tilts ±10% with seven-day TVL change; age adds up to ~9% for years tracked with no token. Overall live median: <b>' + M.overallMedian.toFixed(3) + '×</b>.</p>' +
    '<div class="method-grid">' +
    '<div><h3>Multiple by TVL band</h3><table class="mini"><tr><th>TVL band</th><th class="num">Median</th><th class="num">n</th></tr>' + bandRows + '</table></div>' +
    '<div><h3>Category medians (n ≥ 4)</h3><table class="mini"><tr><th>Category</th><th class="num">Median</th><th class="num">n</th></tr>' + catRows + '</table></div>' +
    '<div><h3>Reading the board</h3><p>Rank 1 is the highest implied value. The amber <b>WATCHLIST</b> badge marks the house watchlist (≥ ' + usdShort(M.floorUsd) + ' TVL, no token recorded, not a product). Everything below that floor is the radar\'s own find. Click any row for its value breakdown and farm plan.</p></div>' +
    '</div>';
  $('foot-source').textContent = 'Data: ' + M.source + '. Snapshot floor for the house watchlist: ' + usd(M.floorUsd) + ' TVL.';

  // ---------------------------------------------------------- filters
  var state = { view: 'board', q: '', cat: '', chain: '', minTvl: 0, watchOnly: false, sortKey: 'rank', sortDir: 1 };
  var catSet = {};
  var chainSet = {};
  D.rows.forEach(function (r) {
    catSet[catName(r)] = true;
    chainList(r).forEach(function (c) { chainSet[c] = true; });
  });
  Object.keys(catSet).sort().forEach(function (c) {
    var o = document.createElement('option'); o.value = c; o.textContent = c; $('f-cat').appendChild(o);
  });
  Object.keys(chainSet).sort().forEach(function (c) {
    var o = document.createElement('option'); o.value = c; o.textContent = c; $('f-chain').appendChild(o);
  });

  var HEADERS = [
    ['rank', '#'], ['name', 'Protocol'], ['cat', 'Category'], ['chains', 'Chains'],
    ['tvl', 'TVL'], ['chg', '7d'], ['age', 'No-token age'], ['implied', 'Implied value'],
  ];
  function renderHead() {
    $('board-head').innerHTML = HEADERS.map(function (h) {
      var key = h[0];
      var sortable = ['rank', 'tvl', 'chg', 'age', 'implied'].indexOf(key) >= 0;
      var arrow = state.sortKey === key ? ' <span class="arrow">' + (state.sortDir === 1 ? '↑' : '↓') + '</span>' : '';
      var numCls = ['tvl', 'chg', 'age', 'implied'].indexOf(key) >= 0 ? ' num' : '';
      return '<th class="' + (sortable ? 'sortable' : '') + numCls + '" data-key="' + key + '">' + h[1] + arrow + '</th>';
    }).join('');
    Array.prototype.forEach.call($('board-head').querySelectorAll('th.sortable'), function (th) {
      th.addEventListener('click', function () {
        var k = th.getAttribute('data-key');
        if (state.sortKey === k) state.sortDir = -state.sortDir;
        else { state.sortKey = k; state.sortDir = k === 'rank' ? 1 : -1; }
        renderBoard();
      });
    });
  }

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    return D.rows.filter(function (r) {
      if (state.watchOnly && r[C.watch] !== 1) return false;
      if (state.cat && catName(r) !== state.cat) return false;
      if (state.chain && chainList(r).indexOf(state.chain) < 0) return false;
      if (r[C.tvl] < state.minTvl) return false;
      if (q && r[C.name].toLowerCase().indexOf(q) < 0 && r[C.slug].toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  function sortRows(rows) {
    var keyIdx = { rank: C.rank, tvl: C.tvl, chg: C.chg, age: C.age, implied: C.implied }[state.sortKey];
    return rows.slice().sort(function (a, b) {
      var av = a[keyIdx], bv = b[keyIdx];
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      return (av - bv) * state.sortDir || (a[C.rank] - b[C.rank]);
    });
  }

  function renderBoard() {
    renderHead();
    var rows = sortRows(filteredRows());
    $('count').textContent = 'Showing ' + rows.length + ' of ' + D.rows.length;
    $('board-empty').hidden = rows.length > 0;
    $('board-body').innerHTML = rows.map(function (r) {
      var chains = chainList(r).slice(0, 3).map(function (c) { return '<span class="chip">' + esc(c) + '</span>'; }).join(' ');
      var more = chainList(r).length > 3 ? ' <span class="chip">+' + (chainList(r).length - 3) + '</span>' : '';
      return '<tr data-slug="' + esc(r[C.slug]) + '"' + (r[C.rank] <= 3 ? ' class="top3"' : '') + '>' +
        '<td class="rank">' + r[C.rank] + '</td>' +
        '<td><span class="pname">' + esc(r[C.name]) + '</span>' + (r[C.watch] === 1 ? '<span class="badge">WATCHLIST</span>' : '') + '<br><span class="pslug">' + esc(r[C.slug]) + '</span></td>' +
        '<td>' + esc(catName(r)) + '</td>' +
        '<td><span class="chips">' + chains + more + '</span></td>' +
        '<td class="num">' + usdShort(r[C.tvl]) + '</td>' +
        '<td class="num">' + pct(r[C.chg]) + '</td>' +
        '<td class="num">' + ageText(r[C.age]) + '</td>' +
        '<td class="num value">' + usd(r[C.implied]) + '</td></tr>';
    }).join('');
    Array.prototype.forEach.call($('board-body').querySelectorAll('tr'), function (tr) {
      tr.addEventListener('click', function () { openDetail(tr.getAttribute('data-slug')); });
    });
  }

  // ---------------------------------------------------------- other views
  $('live-body').innerHTML = D.live.map(function (r) {
    return '<tr><td class="pname">' + esc(r[0]) + '</td><td>' + esc(r[1]) + '</td><td>' + esc(D.cats[r[5]] || 'Other') + '</td>' +
      '<td class="num">' + usdShort(r[2]) + '</td><td class="num">' + usdShort(r[3]) + '</td><td class="num">' + r[4].toFixed(3) + '×</td></tr>';
  }).join('');
  $('excluded-counts').innerHTML = Object.keys(D.excluded.counts).sort().map(function (k) {
    return '<span class="chip">' + esc(k) + ': ' + D.excluded.counts[k] + '</span>';
  }).join(' ');
  $('excluded-body').innerHTML = D.excluded.top.map(function (r) {
    return '<tr><td class="pname">' + esc(r[0]) + '</td><td>' + esc(D.cats[r[3]] || 'Other') + '</td>' +
      '<td class="num">' + usdShort(r[1]) + '</td><td>' + esc(r[2]) + '</td></tr>';
  }).join('');

  function setView(v) {
    state.view = v;
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
      t.classList.toggle('active', t.getAttribute('data-view') === v);
    });
    $('view-board').hidden = v !== 'board';
    $('view-live').hidden = v !== 'live';
    $('view-excluded').hidden = v !== 'excluded';
    $('controls').style.display = v === 'board' ? '' : 'none';
  }
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
    t.addEventListener('click', function () { setView(t.getAttribute('data-view')); });
  });

  // ---------------------------------------------------------- detail drawer
  var bySlug = {};
  D.rows.forEach(function (r) { bySlug[r[C.slug]] = r; });
  function openDetail(slug) {
    var r = bySlug[slug];
    if (!r) return;
    var band = bandOf(r[C.tvl]);
    var catMed = null;
    M.catMedians.forEach(function (c) { if (c[0] === catName(r)) catMed = c; });
    var steps = expandSteps(r).map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    $('drawer-body').innerHTML =
      '<h2>' + esc(r[C.name]) + (r[C.watch] === 1 ? '<span class="badge">WATCHLIST</span>' : '') + '</h2>' +
      '<div class="sub">' + esc(r[C.slug]) + ' · ' + esc(catName(r)) + ' · rank #' + r[C.rank] + ' of ' + D.rows.length + '</div>' +
      '<div class="big-value">' + usd(r[C.implied]) + '</div>' +
      '<div class="sub">implied launch value (model claim)</div>' +
      '<div class="breakdown"><h3>Value breakdown</h3>' +
      '<div class="row"><span>TVL</span><span>' + usd(r[C.tvl]) + '</span></div>' +
      '<div class="row"><span>× multiple (band ' + esc(M.bandLabels[band]) + ' median ' + M.bandMedians[band].toFixed(3) + '×' + (catMed ? ', category ' + catMed[1].toFixed(3) + '× n=' + catMed[2] : '') + ')</span><span>' + r[C.mult].toFixed(3) + '×</span></div>' +
      '<div class="row"><span>× growth (7d ' + (r[C.chg] === null ? 'unreported' : (r[C.chg] > 0 ? '+' : '') + r[C.chg].toFixed(1) + '%') + ')</span><span>' + r[C.gf].toFixed(3) + '</span></div>' +
      '<div class="row"><span>× age (' + ageText(r[C.age]) + ' tracked, no token)</span><span>' + r[C.af].toFixed(3) + '</span></div>' +
      '<div class="row total"><span>Implied value</span><span>' + usd(r[C.implied]) + '</span></div></div>' +
      '<dl class="kv">' +
      '<dt>Chains</dt><dd>' + esc(chainList(r).join(', ') || '—') + '</dd>' +
      '<dt>TVL</dt><dd>' + usd(r[C.tvl]) + '</dd>' +
      '<dt>7-day change</dt><dd>' + (r[C.chg] === null ? 'unreported' : (r[C.chg] > 0 ? '+' : '') + r[C.chg].toFixed(2) + '%') + '</dd>' +
      '<dt>Tracked with no token</dt><dd>' + (r[C.age] === null ? 'unreported' : commas(r[C.age]) + ' days') + '</dd>' +
      '<dt>Token status</dt><dd>records no token on DefiLlama</dd></dl>' +
      '<h3>Farm plan</h3><ol class="steps">' + steps + '</ol>' +
      '<p class="note">Plan assumes farming on ' + esc(r[C.chain]) + ' (cheapest chain it runs on), about ' + usd(r[C.amt]) + ' of capital. Costs are typical transaction fees, not quotes.</p>';
    $('drawer').hidden = false;
    $('scrim').hidden = false;
    try { history.replaceState(null, '', '#p/' + encodeURIComponent(slug)); } catch (e) { /* file URLs may refuse */ }
  }
  function closeDetail() {
    $('drawer').hidden = true;
    $('scrim').hidden = true;
    try { history.replaceState(null, '', '#'); } catch (e) { /* ignore */ }
  }
  $('drawer-close').addEventListener('click', closeDetail);
  $('scrim').addEventListener('click', closeDetail);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDetail(); });

  // ---------------------------------------------------------- wiring + deep links
  $('q').addEventListener('input', function () { state.q = this.value; renderBoard(); });
  $('f-cat').addEventListener('change', function () { state.cat = this.value; renderBoard(); });
  $('f-chain').addEventListener('change', function () { state.chain = this.value; renderBoard(); });
  $('f-tvl').addEventListener('change', function () { state.minTvl = Number(this.value); renderBoard(); });
  $('f-watch').addEventListener('change', function () { state.watchOnly = this.checked; renderBoard(); });

  renderBoard();
  var hash = window.location.hash || '';
  if (hash.indexOf('#p/') === 0) {
    openDetail(decodeURIComponent(hash.slice(3)));
  } else if (hash.indexOf('#f/') === 0) {
    var cat = decodeURIComponent(hash.slice(3));
    if (catSet[cat]) { state.cat = cat; $('f-cat').value = cat; renderBoard(); }
  }
})();
