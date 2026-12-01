// Token launch radar entrypoint.
//
// Reads the sealed DefiLlama snapshot, builds the ranked board of
// protocols that record no token yet, writes board.json, copies the
// dashboard and screenshots into the output directory, writes the
// dashboard's data file beside the page, and builds dossier.json.
//
//   node main.ts [--input <snapshot.json>] [--output <dir>]
//   input  default /input/snapshot.json
//   output default $MAKEFUN_OUTPUT_DIR or /output
//
// Deterministic: no clock, no randomness; every list is sorted before it
// is written, so two runs write the same bytes.

import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildBoard,
  classify,
  PLAN_TEMPLATES,
  productReason,
  type BoardRow,
  type Protocol,
  type Snapshot,
} from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1]! : null;
}

const inputPath = argValue('--input') ?? '/input/snapshot.json';
const outputDir = argValue('--output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const repoRoot = fileURLToPath(new URL('.', import.meta.url));

const snapshot = JSON.parse(readFileSync(inputPath, 'utf8')) as Snapshot;
const { rows, stats, liveCount, productCount } = buildBoard(snapshot);

mkdirSync(outputDir, { recursive: true });

// ------------------------------------------------------------ board.json

const boardDoc = {
  rows: rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied_value_usd,
    farm_steps: r.farm_steps,
    category: r.category,
    chains: r.chains,
    tvl_usd: r.tvl_usd,
    change_7d: r.change_7d,
    age_days: r.age_days,
    watchlist: r.watchlist,
    multiple: r.multiple,
    band_median: r.band_median,
    category_median: r.category_median,
    category_n: r.category_n,
    growth_factor: r.growth_factor,
    age_factor: r.age_factor,
  })),
  model: {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    reference_protocols: stats.refCount,
    overall_median_multiple: stats.overallMedian,
    band_medians: stats.bandMedians,
    band_counts: stats.bandCounts,
    formula:
      'implied = tvl_usd x multiple x growth_factor x age_factor; multiple blends the TVL-band median mcap/TVL with the category median (log-space, weight n/(n+6)), clamped to [0.005, 2]; growth_factor = 1 + 0.4*clamp(change_7d,-25,25)/100; age_factor = 1 + 0.12*log10(1+years tracked)',
  },
};
writeFileSync(join(outputDir, 'board.json'), JSON.stringify(boardDoc, null, 1) + '\n', 'utf8');

// ------------------------------------------------------------ copy dashboard + screenshots

function copyTree(src: string, dst: string): void {
  mkdirSync(dst, { recursive: true });
  for (const e of readdirSync(src, { withFileTypes: true })) {
    const from = join(src, e.name);
    const to = join(dst, e.name);
    if (e.isDirectory()) copyTree(from, to);
    else if (e.isFile()) copyFileSync(from, to);
  }
}

copyTree(join(repoRoot, 'dashboard'), join(outputDir, 'dashboard'));
copyTree(join(repoRoot, 'screenshots'), join(outputDir, 'screenshots'));

// ------------------------------------------------------------ dashboard data (compact)

// Categories interned; rows are positional arrays (see app.js for the map):
// [slug, name, rank, implied, tvl, chg7d, ageDays, catIdx, chains, watch,
//  multiple, growthF, ageF, planIdxCsv, amtUsd, gasIdx, assetIdx, weeksIdx,
//  tvlShort, chain]
const catNames: string[] = [];
const catIndex = new Map<string, number>();
const internCat = (c: string | null): number => {
  const key = c ?? 'Other';
  let i = catIndex.get(key);
  if (i === undefined) {
    i = catNames.length;
    catNames.push(key);
    catIndex.set(key, i);
  }
  return i;
};
const gasNotes: string[] = [];
const gasIndex = new Map<string, number>();
const internGas = (g: string): number => {
  let i = gasIndex.get(g);
  if (i === undefined) {
    i = gasNotes.length;
    gasNotes.push(g);
    gasIndex.set(g, i);
  }
  return i;
};
const templateIndex = new Map(PLAN_TEMPLATES.map((t, i) => [t.id, i]));
const round3 = (x: number): number => Math.round(x * 1000) / 1000;
const round1 = (x: number): number => Math.round(x * 10) / 10;

function compactRow(r: BoardRow): unknown[] {
  return [
    r.slug,
    r.name,
    r.rank,
    r.implied_value_usd,
    r.tvl_usd,
    r.change_7d === null ? null : round1(r.change_7d),
    r.age_days,
    internCat(r.category),
    r.chains.join('|'),
    r.watchlist ? 1 : 0,
    round3(r.multiple),
    round3(r.growth_factor),
    round3(r.age_factor),
    r.plan_templates.map((id) => templateIndex.get(id)!).join(','),
    Number(r.plan_params.amt.replace(/[$,]/g, '')),
    internGas(r.plan_params.gas),
    r.plan_params.asset === 'BTC' ? 1 : 0,
    r.plan_params.weeks === '4–8 weeks' ? 1 : 0,
    r.plan_params.tvl,
    r.plan_params.chain,
  ];
}

// Reference set for the "token already live" section: top by market cap.
const liveTop = snapshot.protocols
  .filter((p: Protocol) => classify(p) === 'live' && p.mcap_usd !== null && p.mcap_usd > 0)
  .sort((a, b) => b.mcap_usd! - a.mcap_usd! || (a.slug < b.slug ? -1 : 1))
  .slice(0, 28)
  .map((p) => [p.name, p.symbol, p.mcap_usd, p.tvl_usd, round3(p.mcap_usd! / p.tvl_usd), internCat(p.category)]);

// Excluded products: counts by reason plus the largest few, for the page.
const excludedAll = snapshot.protocols.filter((p) => classify(p) === 'product');
const reasonCounts: Record<string, number> = {};
for (const p of excludedAll) {
  const reason = productReason(p) ?? 'product';
  reasonCounts[reason] = (reasonCounts[reason] ?? 0) + 1;
}
const excludedTop = [...excludedAll]
  .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
  .slice(0, 12)
  .map((p) => [p.name, p.tvl_usd, productReason(p) ?? 'product', internCat(p.category)]);

// Category medians worth showing in the methodology panel (n >= 4).
const catMediansShown = [...stats.categoryMedians.entries()]
  .filter(([, v]) => v.n >= 4)
  .sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1))
  .map(([name, v]) => [name, round3(v.median), v.n]);

const dataDoc = {
  meta: {
    asOf: snapshot.as_of,
    // Scheme stripped: dashboard files must not carry http(s) addresses.
    source: snapshot.source.replace(/https?:\/\//g, ''),
    floorUsd: snapshot.floor_usd,
    protocolCount: snapshot.protocols.length,
    watchlistCount: snapshot.watchlist.length,
    liveCount,
    productCount,
    boardCount: rows.length,
    refCount: stats.refCount,
    overallMedian: round3(stats.overallMedian),
    bandMedians: stats.bandMedians.map(round3),
    bandCounts: stats.bandCounts,
    bandLabels: ['<$50M', '$50–200M', '$200M–$1B', '≥$1B'],
    catMedians: catMediansShown,
  },
  cats: catNames,
  gasNotes,
  templates: PLAN_TEMPLATES.map((t) => t.text),
  rows: rows.map(compactRow),
  live: liveTop,
  excluded: { counts: reasonCounts, top: excludedTop },
};
writeFileSync(join(outputDir, 'dashboard', 'data.js'), `window.RADAR = ${JSON.stringify(dataDoc)};\n`, 'utf8');

// ------------------------------------------------------------ dossier

const dossier = buildDossier(outputDir, { text_max_bytes: 65536 });
writeFileSync(join(outputDir, 'dossier.json'), dossier);

// ------------------------------------------------------------ summary

const dashBytes = readdirSync(join(outputDir, 'dashboard')).reduce(
  (n, f) => n + statSync(join(outputDir, 'dashboard', f)).size,
  0,
);
console.log(`snapshot: ${snapshot.protocols.length} protocols, as_of ${snapshot.as_of}`);
console.log(`board: ${rows.length} rows (watchlist ${snapshot.watchlist.length} covered), live ${liveCount}, products ${productCount}`);
console.log(`top 5: ${rows.slice(0, 5).map((r) => `${r.rank}. ${r.name} $${r.implied_value_usd.toLocaleString('en-US')}`).join(' | ')}`);
console.log(`dashboard bytes: ${dashBytes}; dossier bytes: ${dossier.length}`);
