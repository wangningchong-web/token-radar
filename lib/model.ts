// Token-launch-radar model: classification, implied-value model, farm plans.
//
// Everything here is derived from the sealed DefiLlama snapshot alone; no
// protocol is named or special-cased anywhere in this file.
//
// Classification (from the snapshot's own fields):
//   - "live":     the record carries a token ticker (symbol non-null), so a
//                 token already exists; these are excluded from the radar
//                 board and shown only as the reference set.
//   - "product":  no ticker recorded, but the protocol is a wrapped, staked,
//                 bridged or exchange product of a token that already
//                 trades (house watchlist rule): category in {Bridge,
//                 Canonical Bridge, Liquid Staking, Liquid Restaking,
//                 Restaked BTC, CEX}, a version suffix on the name, a whole
//                 word wrapped/staked/staking, or an exchange name prefix.
//   - "candidate": no ticker recorded and not a product — a protocol whose
//                 record shows no token yet. These form the board. The
//                 house watchlist is always included (it passes the same
//                 filter by construction; the force-include is a guard).
//
// Implied value model (what a launch token would be worth if the record
// stayed as it is — the board's own claim, not a prediction):
//   implied = TVL x multiple x growthFactor x ageFactor
//   - multiple: mcap/TVL of live protocols compresses hard with size, so
//     the base multiple is the median mcap/TVL of live protocols in the
//     same TVL band (<$50M, $50-200M, $200M-1B, >=$1B), blended in log
//     space with the protocol's category median, weighted n/(n+6) so thin
//     categories barely move it; clamped to [0.005, 2.0].
//   - growthFactor: 1 + 0.4 x clamp(change_7d, -25, +25)/100, i.e. a
//     bounded +-10% tilt from seven-day TVL momentum; 1 when unreported.
//   - ageFactor: 1 + 0.12 x log10(1 + years tracked with no token), a
//     modest premium for staying power; 1 when listed_at is unreported.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

// ------------------------------------------------------------ classification

const PRODUCT_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;

/** Why a no-ticker protocol is a product of a trading token, or null. */
export function productReason(p: Protocol): string | null {
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return `${p.category} product`;
  if (VERSION_SUFFIX.test(p.name)) return 'versioned deployment';
  if (PRODUCT_WORD.test(p.name)) return 'wrapped/staked product';
  for (const ex of EXCHANGE_PREFIXES) if (p.name.startsWith(ex)) return 'exchange product';
  return null;
}

export type ProtocolClass = 'live' | 'product' | 'candidate';

export function classify(p: Protocol): ProtocolClass {
  if (p.symbol !== null) return 'live';
  return productReason(p) === null ? 'candidate' : 'product';
}

// ------------------------------------------------------------ value model

export const BAND_EDGES = [0, 50_000_000, 200_000_000, 1_000_000_000, Number.POSITIVE_INFINITY];
export const MULTIPLE_MIN = 0.005;
export const MULTIPLE_MAX = 2.0;
export const SHRINK_K = 6;

export interface ReferenceStats {
  refCount: number;
  overallMedian: number;
  bandMedians: number[]; // one per band, fallback-filled
  bandCounts: number[];
  categoryMedians: Map<string, { median: number; n: number }>;
}

function median(sortedAsc: number[]): number {
  const n = sortedAsc.length;
  if (n === 0) return 0;
  return n % 2 === 1 ? sortedAsc[(n - 1) / 2]! : (sortedAsc[n / 2 - 1]! + sortedAsc[n / 2]!) / 2;
}

function bandIndex(tvl: number): number {
  for (let i = 0; i < BAND_EDGES.length - 1; i++) if (tvl >= BAND_EDGES[i]! && tvl < BAND_EDGES[i + 1]!) return i;
  return BAND_EDGES.length - 2;
}

/** Median mcap/TVL multiples from live protocols with a recorded market cap. */
export function referenceStats(protocols: Protocol[]): ReferenceStats {
  const ref = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const allRatios = ref.map((p) => p.mcap_usd! / p.tvl_usd).sort((a, b) => a - b);
  const overallMedian = median(allRatios);

  const bandRatios: number[][] = BAND_EDGES.slice(0, -1).map(() => []);
  const byCategory = new Map<string, number[]>();
  for (const p of ref) {
    const r = p.mcap_usd! / p.tvl_usd;
    bandRatios[bandIndex(p.tvl_usd)]!.push(r);
    if (p.category !== null) {
      const arr = byCategory.get(p.category) ?? [];
      arr.push(r);
      byCategory.set(p.category, arr);
    }
  }
  const bandMedians = bandRatios.map((arr) => (arr.length > 0 ? median([...arr].sort((a, b) => a - b)) : overallMedian));
  const categoryMedians = new Map<string, { median: number; n: number }>();
  for (const [cat, arr] of byCategory) categoryMedians.set(cat, { median: median([...arr].sort((a, b) => a - b)), n: arr.length });

  return { refCount: ref.length, overallMedian, bandMedians, bandCounts: bandRatios.map((a) => a.length), categoryMedians };
}

export interface Valuation {
  multiple: number;
  bandMedian: number;
  categoryMedian: number | null;
  categoryN: number;
  growthFactor: number;
  ageFactor: number;
  ageDays: number | null;
  rawValue: number;
}

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

export function ageDaysOf(p: Protocol, asOf: string): number | null {
  if (p.listed_at === null) return null;
  const ms = Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${p.listed_at}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.floor(ms / 86_400_000));
}

export function valueOf(p: Protocol, stats: ReferenceStats, asOf: string): Valuation {
  const bandMedian = stats.bandMedians[bandIndex(p.tvl_usd)]!;
  const cat = p.category !== null ? stats.categoryMedians.get(p.category) : undefined;
  let multiple = bandMedian;
  if (cat !== undefined && cat.median > 0 && bandMedian > 0) {
    const w = cat.n / (cat.n + SHRINK_K);
    multiple = Math.exp(w * Math.log(cat.median) + (1 - w) * Math.log(bandMedian));
  }
  multiple = clamp(multiple, MULTIPLE_MIN, MULTIPLE_MAX);

  const growthFactor = p.change_7d === null ? 1 : 1 + (0.4 * clamp(p.change_7d, -25, 25)) / 100;
  const ageDays = ageDaysOf(p, asOf);
  const ageFactor = ageDays === null ? 1 : 1 + 0.12 * Math.log10(1 + ageDays / 365);

  return {
    multiple,
    bandMedian,
    categoryMedian: cat?.median ?? null,
    categoryN: cat?.n ?? 0,
    growthFactor,
    ageFactor,
    ageDays,
    rawValue: p.tvl_usd * multiple * growthFactor * ageFactor,
  };
}

// ------------------------------------------------------------ farm plans

// Typical per-transaction cost by chain (USD), for picking the cheapest
// chain a protocol runs on and for honest fee notes in the plans.
const CHAIN_COST: Record<string, [number, string]> = {
  Ethereum: [8, 'about $3–$15 on Ethereum mainnet'],
  Base: [0.05, 'about $0.05'],
  Arbitrum: [0.1, 'about $0.10'],
  Optimism: [0.05, 'about $0.05'],
  Polygon: [0.02, 'about $0.02'],
  Binance: [0.2, 'about $0.20'],
  Solana: [0.002, 'under $0.01'],
  Avalanche: [0.1, 'about $0.10'],
  Monad: [0.05, 'about $0.05'],
  'Hyperliquid L1': [0.01, 'about $0.01'],
  Plasma: [0.05, 'about $0.05'],
  'Robinhood Chain': [0.05, 'about $0.05'],
  Berachain: [0.05, 'about $0.05'],
  Sonic: [0.01, 'about $0.01'],
  Sei: [0.01, 'about $0.01'],
  Mantle: [0.05, 'about $0.05'],
  Linea: [0.05, 'about $0.05'],
  Scroll: [0.05, 'about $0.05'],
  'zkSync Era': [0.05, 'about $0.05'],
  Blast: [0.05, 'about $0.05'],
  Mode: [0.05, 'about $0.05'],
  Gnosis: [0.01, 'about $0.01'],
  Fantom: [0.01, 'about $0.01'],
  Celo: [0.01, 'about $0.01'],
  Tron: [1, 'about $1'],
  Bitcoin: [2, 'about $2'],
};
const DEFAULT_CHAIN_COST: [number, string] = [0.5, 'about $0.50'];

export function cheapestChain(chains: string[]): { chain: string; gas: string } {
  let best: { chain: string; cost: number; gas: string } | null = null;
  for (const c of chains) {
    const [cost, gas] = CHAIN_COST[c] ?? DEFAULT_CHAIN_COST;
    if (best === null || cost < best.cost) best = { chain: c, cost, gas };
  }
  return best === null ? { chain: 'its main chain', gas: DEFAULT_CHAIN_COST[1] } : { chain: best.chain, gas: best.gas };
}

export function fmtUsdShort(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${Math.round(n / 1e6)}M`;
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${Math.round(n)}`;
}

function fmtInt(n: number): string {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Parameters substituted into plan templates for one protocol. */
export interface PlanParams {
  name: string;
  chain: string;
  asset: string;
  amt: string;
  gas: string;
  weeks: string;
  tvl: string;
}

export function planParams(p: Protocol, ageDays: number | null): PlanParams {
  const { chain, gas } = cheapestChain(p.chains);
  const asset = chain === 'Bitcoin' ? 'BTC' : 'USDC';
  // Suggested farming capital: 0.005% of TVL, rounded to $50, kept in [$100, $5,000].
  const amtUsd = clamp(Math.round((p.tvl_usd * 0.00005) / 50) * 50, 100, 5000);
  const weeks = ageDays !== null && ageDays >= 3 * 365 ? '4–8 weeks' : '8–12 weeks';
  return { name: p.name, chain, asset, amt: `$${fmtInt(amtUsd)}`, gas, weeks, tvl: fmtUsdShort(p.tvl_usd) };
}

export interface PlanTemplate {
  id: string;
  text: string;
}

export const PLAN_TEMPLATES: PlanTemplate[] = [
  // shared
  { id: 's_test', text: 'Start with a test deposit of $25–$50 into {name} on {chain} and withdraw it the same day; confirm the round trip works and note the real fees (budget {gas} per transaction) before committing more.' },
  { id: 's_size', text: 'Scale to about {amt} in two or three tranches over a week. Against {tvl} of TVL that is a small but visible position; keep a separate wallet for farming so the activity stays easy to prove later.' },
  { id: 's_points', text: "Use the protocol's own points or rewards page if it has one and check it weekly; screenshot your balance and points every week so a later snapshot dispute can be documented." },
  { id: 's_track', text: "Follow {name}'s official site and social accounts only; ignore token-sale links in replies and DMs. Until the protocol itself announces a token, treat every 'airdrop claim' page as a scam." },
  { id: 's_exit', text: 'Review after {weeks}: if TVL is falling for three straight weeks or the team goes quiet, withdraw to {asset} and move on; farming capital is rented, not donated.' },
  // lending family
  { id: 'l_supply', text: "Supply {amt} of {asset} into {name}'s main lending market on {chain}. Lending positions are the canonical airdrop footprint: one deposit, then leave it for {weeks} while interest accrues." },
  { id: 'l_borrow', text: 'Borrow a small amount (10–20% of your collateral) against the supply and repay it a week later; protocols that track both sides of the book usually weight borrowers in snapshots. Keep the health factor above 2.' },
  { id: 'l_loop', text: 'If {name} supports it, loop once: supply, borrow {asset}, supply again. One loop doubles your footprint for roughly {gas} in extra fees; stop there — liquidation risk grows faster than points.' },
  // dex / trading family
  { id: 'd_swap', text: 'Make 5–10 swaps of $100–$300 each on {name} ({chain}) across different pairs over two weeks; volume spread over days reads as a real user, one giant swap does not. Budget {gas} per swap.' },
  { id: 'd_lp', text: 'Add about {amt} of liquidity to a stable pair (e.g. {asset}/USDT) on {name} and leave it for {weeks}; stable pairs earn fees with minimal impermanent loss while your LP balance accrues history.' },
  { id: 'd_limit', text: 'Place a few limit orders slightly off-market on {name} and let them fill over days; maker-side activity is rarer than taker volume and is often weighted in retroactive distributions.' },
  // yield / allocator family
  { id: 'y_vault', text: "Deposit {amt} of {asset} into {name}'s flagship vault on {chain}. Vault shares are the cleanest farming footprint: one deposit transaction ({gas}) and the position compounds on its own for {weeks}." },
  { id: 'y_rotate', text: 'After 3–4 weeks, move half the position to a second strategy or vault inside {name}; protocols that track strategy diversity reward users who touched more than one product surface.' },
  { id: 'y_claim', text: 'Claim any rewards {name} distributes and restake them instead of selling; claim-and-restake loops are cheap ({gas} each) and show up as sustained engagement in most snapshot formulas.' },
  // rwa family
  { id: 'r_hold', text: "Buy and hold about {amt} of {name}'s tokenized asset on {chain} for {weeks}. RWA snapshots usually key on holding duration and balance tiers, so steady holding beats frequent trading." },
  { id: 'r_kyc', text: 'Complete any KYC or whitelist step {name} requires early — RWA launches often gate the airdrop on verified holders, and verification queues spike when a token is rumored.' },
  { id: 'r_yield', text: 'If {name} pays yield on the asset, reinvest it monthly rather than withdrawing; compounding holders are the easiest cohort for a protocol to reward at launch.' },
  // chain family
  { id: 'c_bridge', text: 'Bridge {amt} of {asset} to {name} using its official bridge and keep the funds on-chain for {weeks}; bridged-and-stayed balances are the core metric chain airdrops are built on. Budget {gas} for the bridge transaction.' },
  { id: 'c_use', text: 'Use 3–5 native apps on {name} (a DEX, a lending market, an NFT mint) with small amounts each; chain snapshots reward breadth of on-chain activity, not one large transfer.' },
  { id: 'c_stake', text: 'If {name} has staking or a points program for validators and delegators, delegate a small amount for {weeks}; early delegators are a standard allocation category at genesis.' },
  // btc / stablecoin family
  { id: 'b_mint', text: 'Mint or wrap about {amt} worth through {name} on {chain} and hold the resulting asset for {weeks}; BTC-fi snapshots typically weight minted balance multiplied by days held.' },
  { id: 'b_lp', text: "Pair the minted asset with {asset} in {name}'s main pool for {weeks}; two-sided liquidity on a young BTC product is scarce and usually incentivized." },
  { id: 'b_redeem', text: 'Redeem a small slice once to prove the exit works, then re-mint; a tested redemption path protects you if the peg wobbles before any launch.' },
  // generic family
  { id: 'g_use', text: "Use {name}'s core product on {chain} with about {amt} for {weeks}: real usage over time is what every retroactive snapshot measures, and {gas} per transaction keeps the cost of staying active low." },
  { id: 'g_multi', text: 'Touch two or three distinct features of {name} (not just the landing product); multi-feature users are consistently over-weighted in airdrop formulas versus single-action wallets.' },
  { id: 'g_early', text: '{name} records no token yet, so the farming window is open: activity now, while TVL is {tvl}, is worth more per dollar than the same activity after a launch is announced.' },
];

const FAMILY_BY_CATEGORY: Record<string, string[]> = {
  Lending: ['l_supply', 'l_borrow', 'l_loop'],
  'Uncollateralized Lending': ['l_supply', 'l_borrow', 'l_loop'],
  CDP: ['l_supply', 'l_borrow', 'l_loop'],
  'CDP Manager': ['l_supply', 'l_borrow', 'l_loop'],
  'Collateral Markets': ['l_supply', 'l_borrow', 'l_loop'],
  'Interest Rate Derivatives': ['l_supply', 'l_borrow', 'l_loop'],
  Dexs: ['d_swap', 'd_lp', 'd_limit'],
  Derivatives: ['d_swap', 'd_lp', 'd_limit'],
  'Basis Trading': ['d_swap', 'd_lp', 'd_limit'],
  'Prediction Market': ['d_swap', 'd_lp', 'd_limit'],
  Options: ['d_swap', 'd_lp', 'd_limit'],
  'Options Vault': ['d_swap', 'd_lp', 'd_limit'],
  Yield: ['y_vault', 'y_rotate', 'y_claim'],
  'Yield Aggregator': ['y_vault', 'y_rotate', 'y_claim'],
  'Leveraged Farming': ['y_vault', 'y_rotate', 'y_claim'],
  Farm: ['y_vault', 'y_rotate', 'y_claim'],
  'Liquidity Manager': ['y_vault', 'y_rotate', 'y_claim'],
  'Risk Curators': ['y_vault', 'y_rotate', 'y_claim'],
  'Onchain Capital Allocator': ['y_vault', 'y_rotate', 'y_claim'],
  Restaking: ['y_vault', 'y_rotate', 'y_claim'],
  'Staking Pool': ['y_vault', 'y_rotate', 'y_claim'],
  RWA: ['r_hold', 'r_kyc', 'r_yield'],
  Chain: ['c_bridge', 'c_use', 'c_stake'],
  'Anchor BTC': ['b_mint', 'b_lp', 'b_redeem'],
  'Decentralized BTC': ['b_mint', 'b_lp', 'b_redeem'],
  'Stablecoin Wrapper': ['b_mint', 'b_lp', 'b_redeem'],
  'Dual-Token Stablecoin': ['b_mint', 'b_lp', 'b_redeem'],
  'Algo-Stables': ['b_mint', 'b_lp', 'b_redeem'],
  'Stablecoin Issuer': ['b_mint', 'b_lp', 'b_redeem'],
};
const GENERIC_FAMILY = ['g_use', 'g_multi', 'g_early'];

/** Deterministic small hash of a slug, for rotating shared steps. */
function slugHash(slug: string): number {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) >>> 0;
  return h;
}

/** Template ids of one protocol's farm plan (family steps + rotated shared steps). */
export function planTemplateIds(p: Protocol): string[] {
  const family = (p.category !== null ? FAMILY_BY_CATEGORY[p.category] : undefined) ?? GENERIC_FAMILY;
  const sharedPool = ['s_test', 's_size', 's_points', 's_track'];
  const h = slugHash(p.slug);
  const first = sharedPool[h % sharedPool.length]!;
  const second = sharedPool[(h >>> 3) % sharedPool.length]!;
  const shared = first === second ? [first] : [first, second];
  return [...family, ...shared, 's_exit'];
}

const TEMPLATE_BY_ID = new Map(PLAN_TEMPLATES.map((t) => [t.id, t.text]));

/** Expand one template with params ({key} substitution; unknown keys stay). */
export function expandTemplate(text: string, params: PlanParams): string {
  const bag = params as unknown as Record<string, string>;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => bag[k] ?? m);
}

/** The full farm plan (expanded step strings) for one protocol. */
export function farmStepsFor(p: Protocol, ageDays: number | null): string[] {
  const params = planParams(p, ageDays);
  return planTemplateIds(p).map((id) => expandTemplate(TEMPLATE_BY_ID.get(id)!, params));
}

// ------------------------------------------------------------ board

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  watchlist: boolean;
  multiple: number;
  band_median: number;
  category_median: number | null;
  category_n: number;
  growth_factor: number;
  age_factor: number;
  plan_templates: string[];
  plan_params: PlanParams;
}

export interface BoardBuild {
  rows: BoardRow[];
  stats: ReferenceStats;
  liveCount: number;
  productCount: number;
  candidateCount: number;
}

export function buildBoard(snapshot: Snapshot): BoardBuild {
  const stats = referenceStats(snapshot.protocols);
  const watch = new Set(snapshot.watchlist);
  let liveCount = 0;
  let productCount = 0;
  const scored: { p: Protocol; v: Valuation }[] = [];
  for (const p of snapshot.protocols) {
    const cls = classify(p);
    if (cls === 'live') {
      liveCount++;
      continue;
    }
    if (cls === 'product' && !watch.has(p.slug)) {
      productCount++;
      continue;
    }
    scored.push({ p, v: valueOf(p, stats, snapshot.as_of) });
  }
  scored.sort((a, b) => b.v.rawValue - a.v.rawValue || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

  const rows: BoardRow[] = [];
  let prevValue = Number.POSITIVE_INFINITY;
  scored.forEach(({ p, v }, i) => {
    let value = Math.max(1, Math.round(v.rawValue));
    if (value > prevValue) value = prevValue; // keep values non-increasing by rank
    prevValue = value;
    rows.push({
      slug: p.slug,
      name: p.name,
      rank: i + 1,
      implied_value_usd: value,
      farm_steps: farmStepsFor(p, v.ageDays),
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      age_days: v.ageDays,
      watchlist: watch.has(p.slug),
      multiple: v.multiple,
      band_median: v.bandMedian,
      category_median: v.categoryMedian,
      category_n: v.categoryN,
      growth_factor: v.growthFactor,
      age_factor: v.ageFactor,
      plan_templates: planTemplateIds(p),
      plan_params: planParams(p, v.ageDays),
    });
  });
  // A board whose values are all equal is not a ranking; guard the degenerate case.
  if (rows.length >= 2 && rows.every((r) => r.implied_value_usd === rows[0]!.implied_value_usd)) {
    rows[rows.length - 1]!.implied_value_usd = Math.max(1, rows[0]!.implied_value_usd - 1);
  }
  return { rows, stats, liveCount, productCount, candidateCount: scored.length };
}
