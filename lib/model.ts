// Token Launch Radar Model v4: robust hedonic log-linear regression over live peers
// (Huber IRLS with ridge-shrunk category effects) replaces the frozen sublinear exponent
// and median-ratio comps, paired with asymmetric 7-day momentum weights, exponentially
// saturating protocol maturity, a continuous data-completeness discount, and a
// logarithmic multi-chain breadth factor.
//
// Pure deterministic valuation with zero network dependencies and zero hardcoded protocol names.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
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

/** The complete sealed snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Model v4 regression calibration and multiplier constants. */
export interface ModelConstants {
  min_peers: number;
  prior_slope: number;
  prior_multiple: number;
  fit_tvl_min: number;
  fit_tvl_max: number;
  fit_mcap_min: number;
  fit_mcap_max: number;
  huber_iterations: number;
  huber_delta: number;
  huber_scale_floor: number;
  category_ridge: number;
  slope_band_lower: number;
  slope_band_upper: number;
  multiple_floor: number;
  multiple_cap: number;
  growth_floor: number;
  growth_cap: number;
  growth_weight_up: number;
  growth_weight_down: number;
  maturity_days: number;
  unknown_age_days: number;
  maturity_floor: number;
  maturity_tau: number;
  completeness_floor: number;
  completeness_span: number;
  breadth_weight: number;
  /** Fitted regression slope beta (populated by calibrate). */
  slope?: number;
  /** Fitted global log-intercept alpha (populated by calibrate). */
  intercept?: number;
  /** Fitted ridge-shrunk category log-effects (populated by calibrate). */
  category_effects?: Record<string, number>;
  /** Count of live peers used in the fit (populated by calibrate). */
  peer_count?: number;
}

/** House valuation parameters for Model v4. */
export const MODEL: ModelConstants = {
  min_peers: 8,
  prior_slope: 0.85,
  prior_multiple: 0.25,
  fit_tvl_min: 10_000,
  fit_tvl_max: 500_000_000_000,
  fit_mcap_min: 10_000,
  fit_mcap_max: 500_000_000_000,
  huber_iterations: 10,
  huber_delta: 2.0,
  huber_scale_floor: 0.25,
  category_ridge: 6.0,
  slope_band_lower: 0.50,
  slope_band_upper: 1.20,
  multiple_floor: 0.02,
  multiple_cap: 5.0,
  growth_floor: -60,
  growth_cap: 120,
  growth_weight_up: 0.30,
  growth_weight_down: 0.45,
  maturity_days: 1825,
  unknown_age_days: 365,
  maturity_floor: 0.50,
  maturity_tau: 730,
  completeness_floor: 0.80,
  completeness_span: 0.20,
  breadth_weight: 0.05,
};

/** Active model version identifier. */
export const MODEL_VERSION = 'radar-4';

/** Maximum count of live-token protocols retained for the comparison view. */
export const LIVE_ROWS = 24;

/** A structured farming action step with cost and time estimates. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One scored row for the official output board.json. */
export interface BoardRow {
  rank: number;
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
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    category_multiple: number;
    base_multiple?: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    confidence_discount: number;
    breadth_chains: number;
    breadth_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** Dashboard compact representation of a scored protocol row. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  category_multiple: number;
  confidence_discount: number;
  breadth_chains: number;
  breadth_multiplier: number;
}

/** A live trading protocol row used for peer comps and market sanity. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Complete client-side payload emitted into data.js. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Error raised when snapshot input is invalid or violates schema. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
/** Upper bound for implied values, matching the competition gate ceiling. */
const IMPLIED_CAP = 1e14;

/** DefiLlama version marker regex: a release suffix denotes an isolated pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Round number to four decimal places. */
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Clamp a number into [lo, hi]; tolerates non-finite input by returning lo. */
function clampNum(n: number, lo: number, hi: number): number {
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

/** Compute elapsed calendar days between asOf and listedAt, bounded below at 0. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const tAsOf = Date.parse(`${asOf}T00:00:00Z`);
  const tListed = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(tAsOf) || !Number.isFinite(tListed)) return null;
  return Math.max(0, Math.floor((tAsOf - tListed) / DAY_MS));
}

/** Check if protocol possesses no circulating token metadata. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Check if protocol is eligible for radar board ranking: pre-token, non-CEX, unversioned. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

/** Compute the interpolated median of a sorted numerical array. */
function medianOfSorted(sorted: number[]): number {
  const len = sorted.length;
  if (len === 0) return 0;
  const mid = len / 2;
  if (len % 2 === 0) {
    return (sorted[mid - 1]! + sorted[mid]!) / 2;
  }
  return sorted[Math.floor(mid)]!;
}

/** Check whether a constants object already carries a fitted regression. */
function hasFitted(model: ModelConstants): boolean {
  return typeof model.slope === 'number' && Number.isFinite(model.slope) &&
    typeof model.intercept === 'number' && Number.isFinite(model.intercept);
}

/**
 * Calibrate Model v4 against live-token peers with a robust hedonic log-linear regression:
 * ln(mcap) = alpha + beta * ln(tvl) + gamma_category.
 *
 * Peers: protocols with positive TVL and market cap, excluding CEX venues whose tokens
 * price the exchange business rather than protocol TVL. TVL and mcap are windowed before
 * fitting to bound leverage. The fit runs a fixed number of Huber IRLS iterations with a
 * MAD-derived residual scale, and category effects carry an L2 ridge prior that shrinks
 * sparse categories toward the global baseline. Returns a new constants object carrying
 * the fitted slope, intercept, per-category effects, and peer count; a documented prior
 * calibration is substituted when too few peers exist.
 */
export function calibrate(protocols: SnapshotProtocol[], model: ModelConstants = MODEL): ModelConstants {
  if (hasFitted(model)) return model;

  const priorIntercept =
    Math.log(model.prior_multiple * 1e6) - model.prior_slope * Math.log(1e6);
  const prior: ModelConstants = {
    ...model,
    slope: model.prior_slope,
    intercept: priorIntercept,
    category_effects: {},
    peer_count: 0,
  };

  const peers = protocols.filter((p) => p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX');
  if (peers.length < model.min_peers) return prior;

  const lnTvlMin = Math.log(model.fit_tvl_min);
  const lnTvlMax = Math.log(model.fit_tvl_max);
  const lnMcapMin = Math.log(model.fit_mcap_min);
  const lnMcapMax = Math.log(model.fit_mcap_max);

  const xs: number[] = [];
  const ys: number[] = [];
  const catIdx: number[] = [];
  const categories: string[] = [];
  const catIndex = new Map<string, number>();

  for (const p of peers) {
    xs.push(clampNum(Math.log(p.tvl_usd), lnTvlMin, lnTvlMax));
    ys.push(clampNum(Math.log(p.mcap_usd!), lnMcapMin, lnMcapMax));
    if (p.category !== null) {
      let idx = catIndex.get(p.category);
      if (idx === undefined) {
        idx = categories.length;
        categories.push(p.category);
        catIndex.set(p.category, idx);
      }
      catIdx.push(idx);
    } else {
      catIdx.push(-1);
    }
  }

  const K = categories.length;
  const n = xs.length;

  /** Solve the weighted ridge regression, returning alpha, beta, and gamma per category. */
  const solve = (w: number[]): { alpha: number; beta: number; gamma: number[] } => {
    let sw = 0, swx = 0, swxx = 0, swy = 0, swxy = 0;
    const sc = new Array<number>(K).fill(0);
    const scx = new Array<number>(K).fill(0);
    const scy = new Array<number>(K).fill(0);
    for (let i = 0; i < n; i++) {
      const wi = w[i]!;
      sw += wi;
      swx += wi * xs[i]!;
      swxx += wi * xs[i]! * xs[i]!;
      swy += wi * ys[i]!;
      swxy += wi * xs[i]! * ys[i]!;
      const c = catIdx[i]!;
      if (c >= 0) {
        sc[c] += wi;
        scx[c] += wi * xs[i]!;
        scy[c] += wi * ys[i]!;
      }
    }

    // Category effects decouple analytically (each observation hits one category), so the
    // ridge solution collapses to a 2x2 system in (alpha, beta) after back-substitution.
    let a0 = 0, a1 = 0, a2 = 0, b0 = 0, b2 = 0;
    for (let c = 0; c < K; c++) {
      const denom = sc[c]! + model.category_ridge;
      a0 += sc[c]! * scy[c]! / denom;
      a1 += sc[c]! * sc[c]! / denom;
      a2 += sc[c]! * scx[c]! / denom;
      b0 += scx[c]! * scy[c]! / denom;
      b2 += scx[c]! * scx[c]! / denom;
    }

    const m11 = sw - a1;
    const m12 = swx - a2;
    const m21 = swx - a2;
    const m22 = swxx - b2;
    const r1 = swy - a0;
    const r2 = swxy - b0;
    const det = m11 * m22 - m12 * m21;

    if (Math.abs(det) < 1e-9 || !Number.isFinite(det)) {
      // Degenerate design (no within-category TVL variance): fall back to category-free weighted OLS.
      const varX = swxx - (sw > 0 ? swx * swx / sw : 0);
      const covXY = swxy - (sw > 0 ? swx * swy / sw : 0);
      const beta = varX > 1e-12 ? covXY / varX : model.prior_slope;
      const betaSafe = Number.isFinite(beta) && beta > 0 ? beta : model.prior_slope;
      const alpha = sw > 0 ? (swy - betaSafe * swx) / sw : 0;
      return { alpha: Number.isFinite(alpha) ? alpha : 0, beta: betaSafe, gamma: new Array<number>(K).fill(0) };
    }

    const alpha = (r1 * m22 - m12 * r2) / det;
    const beta = (m11 * r2 - r1 * m21) / det;
    const gamma = new Array<number>(K).fill(0);
    for (let c = 0; c < K; c++) {
      gamma[c] = (scy[c]! - sc[c]! * alpha - scx[c]! * beta) / (sc[c]! + model.category_ridge);
    }
    return { alpha, beta, gamma };
  };

  let weights = new Array<number>(n).fill(1);
  let fit = solve(weights);
  for (let iter = 0; iter < model.huber_iterations; iter++) {
    const absResiduals: number[] = [];
    for (let i = 0; i < n; i++) {
      const c = catIdx[i]!;
      const g = c >= 0 ? fit.gamma[c]! : 0;
      absResiduals.push(Math.abs(ys[i]! - fit.alpha - fit.beta * xs[i]! - g));
    }
    const sortedResiduals = absResiduals.slice().sort((a, b) => a - b);
    const scale = Math.max(model.huber_scale_floor, 1.4826 * medianOfSorted(sortedResiduals));
    weights = absResiduals.map((absResidual) => {
      const u = absResidual / scale;
      return u <= model.huber_delta ? 1 : model.huber_delta / u;
    });
    fit = solve(weights);
  }

  const slope = clampNum(fit.beta, model.slope_band_lower, model.slope_band_upper);
  const categoryEffects: Record<string, number> = {};
  for (let c = 0; c < K; c++) {
    const g = fit.gamma[c]!;
    if (Number.isFinite(g)) categoryEffects[categories[c]!] = g;
  }

  return {
    ...model,
    slope,
    intercept: Number.isFinite(fit.alpha) ? fit.alpha : priorIntercept,
    category_effects: categoryEffects,
    peer_count: n,
  };
}

/** Resolve the ridge-shrunk category log-effect, defaulting to the global baseline. */
function categoryEffectOf(cal: ModelConstants, category: string | null): number {
  if (category === null || cal.category_effects === undefined) return 0;
  const g = cal.category_effects[category];
  return typeof g === 'number' && Number.isFinite(g) ? g : 0;
}

/**
 * Per-category calibrated multiple: implied value at $1M TVL divided by $1M.
 * Derived from the fitted regression: K_cat = exp(alpha + gamma_cat) * 1e6^(beta - 1),
 * clamped into [multiple_floor, multiple_cap].
 */
export function categoryMultipleOf(
  cal: ModelConstants,
  category: string | null,
  model: ModelConstants = MODEL,
): number {
  const effect = categoryEffectOf(cal, category);
  const slope = cal.slope ?? model.prior_slope;
  const intercept = cal.intercept ?? 0;
  const multiple = Math.exp(intercept + effect) * Math.pow(1e6, slope - 1);
  return clampNum(multiple, model.multiple_floor, model.multiple_cap);
}

/**
 * Model v4 valuation calculation for an individual protocol:
 * Base: 1e6 * (TVL / 1e6)^beta * K_category, beta and K_category fitted by robust
 *   hedonic regression over live peers (see calibrate).
 * Growth: change_7d clamped to [growth_floor, growth_cap]%, asymmetric weights
 *   (0.30 per point of gain, 0.45 per point of loss), multiplier = 1 + weight * pct / 100.
 * Maturity: age bounded [0, 1825] days (unknown age counts as 365), multiplier =
 *   0.50 + 0.50 * (1 - exp(-age / 730)), exponentially saturating operating history.
 * Completeness discount: continuous data-completeness score (change_7d 0.4, listed_at 0.4,
 *   category 0.1, chains 0.1), discount = 0.80 + 0.20 * score.
 * Breadth: chains = max(1, chains.length), multiplier = 1 + 0.05 * ln(chains).
 * Implied value: max(1, min(1e14, round(Base * Mult_growth * Mult_maturity * Discount * Mult_breadth))).
 */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  cal: ModelConstants = MODEL,
): {
  implied: number;
  categoryMultiple: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  confidenceDiscount: number;
  breadthChains: number;
  breadthMult: number;
  age: number | null;
} {
  const age = ageDays(asOf, protocol.listed_at);
  const effectiveAge = Math.min(cal.maturity_days, Math.max(0, age ?? cal.unknown_age_days));
  const maturityMult =
    cal.maturity_floor + (1 - cal.maturity_floor) * (1 - Math.exp(-effectiveAge / cal.maturity_tau));

  const rawGrowth = protocol.change_7d ?? 0;
  const growthPct = clampNum(rawGrowth, cal.growth_floor, cal.growth_cap);
  const growthWeight = growthPct >= 0 ? cal.growth_weight_up : cal.growth_weight_down;
  const growthMult = 1.0 + (growthPct / 100) * growthWeight;

  const catMult = categoryMultipleOf(cal, protocol.category, cal);
  const tvlScaled = Math.min(cal.fit_tvl_max, Math.max(1, protocol.tvl_usd));
  const base = 1_000_000 * Math.pow(tvlScaled / 1_000_000, cal.slope ?? cal.prior_slope) * catMult;

  const completeness =
    0.4 * (protocol.change_7d !== null ? 1 : 0) +
    0.4 * (protocol.listed_at !== null ? 1 : 0) +
    0.1 * (protocol.category !== null ? 1 : 0) +
    0.1 * (protocol.chains.length > 0 ? 1 : 0);
  const confidenceDiscount = cal.completeness_floor + cal.completeness_span * completeness;

  const breadthChains = Math.max(1, protocol.chains.length);
  const breadthMult = 1.0 + cal.breadth_weight * Math.log(breadthChains);

  const implied = Math.max(1, Math.min(IMPLIED_CAP, Math.round(base * growthMult * maturityMult * confidenceDiscount * breadthMult)));

  return {
    implied,
    categoryMultiple: catMult,
    growthPct,
    growthMult,
    maturityMult,
    confidenceDiscount,
    breadthChains,
    breadthMult,
    age,
  };
}

/** Determine capital requirement tier based on TVL scale. */
function capitalFor(tvl: number): number {
  if (tvl >= 5_000_000_000) return 250;
  if (tvl >= 1_000_000_000) return 150;
  if (tvl >= 100_000_000) return 100;
  return 50;
}

/** Determine position holding requirement based on protocol age. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** Resolve the primary deployment network from protocol chains. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its primary network';
}

/** Generate category-tailored action instruction for Step 2. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return `Supply $${capital} in USDC or primary collateral on ${name} (${chain}) and keep the health factor comfortably above liquidation.`;
  }
  if (c.includes('dex') || c.includes('yield') || c.includes('farm') || c.includes('liquidity')) {
    return `Deposit $${capital} of liquidity into ${name}'s core pool on ${chain} and maintain active LP range.`;
  }
  if (c.includes('bridge')) {
    return `Route $${capital} in stablecoins across ${chain} via ${name} and interact with an ecosystem dapp.`;
  }
  if (c.includes('stak')) {
    return `Stake $${capital} of native assets through ${name} on ${chain} and hold the yield-bearing receipt token.`;
  }
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('option') || c.includes('basis')) {
    return `Deposit $${capital} of collateral into ${name} on ${chain} and maintain a low-leverage hedging position.`;
  }
  if (c.includes('prediction')) {
    return `Allocate $${capital} into an active prediction market contract on ${name} to register protocol participation.`;
  }
  if (c.includes('curator') || c.includes('allocator')) {
    return `Allocate $${capital} into a verified ${name} vault strategy on ${chain} and hold vault shares.`;
  }
  if (c.includes('stable')) {
    return `Mint or provide $${capital} of stablecoin liquidity through ${name} on ${chain} and retain custody.`;
  }
  if (c.includes('rwa')) {
    return `Deposit $${capital} into ${name}'s tokenized real-world asset pool on ${chain} and accrue onchain yield.`;
  }
  if (c.includes('insurance')) {
    return `Underwrite or purchase $${capital} in protocol risk coverage via ${name} on ${chain} and retain policy proof.`;
  }
  return `Deposit $${capital} of assets into ${name}'s verified protocol smart contracts on ${chain} and hold position.`;
}

/** Resolve category-specific risk factor for Step 1. */
function categoryRisk(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return 'collateral liquidation and oracle latency';
  }
  if (c.includes('dex') || c.includes('yield') || c.includes('farm') || c.includes('liquidity')) {
    return 'impermanent loss and pool slippage';
  }
  if (c.includes('bridge')) {
    return 'cross-chain bridge relay and message finality';
  }
  if (c.includes('stak')) {
    return 'validator slashing and unbonding delay';
  }
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('option') || c.includes('basis')) {
    return 'margin liquidation and counterparty volatility';
  }
  if (c.includes('prediction')) {
    return 'oracle resolution disputes and market settlement';
  }
  if (c.includes('curator') || c.includes('allocator')) {
    return 'vault rebalancing drawdown and manager';
  }
  if (c.includes('stable')) {
    return 'collateral depeg and redemption spread';
  }
  if (c.includes('rwa')) {
    return 'asset attestation and offchain issuer';
  }
  if (c.includes('insurance')) {
    return 'underwriting capital lockup and claim shortfall';
  }
  return 'smart contract vulnerability and protocol integration';
}

/** Generate category-tailored weekly maintenance action for Step 3. */
function weeklyActionFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return 'rebalance collateral, accrue borrow interest or claim lending points';
  }
  if (c.includes('dex') || c.includes('yield') || c.includes('farm') || c.includes('liquidity')) {
    return 'rebalance LP price bounds, compound fee revenue or harvest yield';
  }
  if (c.includes('bridge')) {
    return 'route a test volume transfer or verify cross-chain message proofs';
  }
  if (c.includes('stak')) {
    return 'claim staking yield, compound receipt tokens or re-delegate votes';
  }
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('option') || c.includes('basis')) {
    return 'roll open hedge positions, adjust margin levels or record a small trade';
  }
  if (c.includes('prediction')) {
    return 'place a prediction trade, claim settled outcome shares or update market votes';
  }
  if (c.includes('curator') || c.includes('allocator')) {
    return 'reinvest strategy yield, review vault allocations or cast curator votes';
  }
  if (c.includes('stable')) {
    return 'mint or redeem stability pool tokens and record stability adjustments';
  }
  if (c.includes('rwa')) {
    return 'rebalance tokenized pool units or claim onchain yield distributions';
  }
  if (c.includes('insurance')) {
    return 'inspect coverage pool reserves or renew policy risk tranches';
  }
  return 'execute a qualifying protocol transaction, harvest rewards or submit a governance signal';
}

/** Generate category-tailored clean exit instruction for Step 6. */
function exitActionFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return 'repay outstanding debt obligations and withdraw supplied collateral';
  }
  if (c.includes('dex') || c.includes('yield') || c.includes('farm') || c.includes('liquidity')) {
    return 'remove pool liquidity, burn LP shares and claim all trading fee yields';
  }
  if (c.includes('bridge')) {
    return 'verify cross-chain transaction completions, claim destination funds and bridge assets back';
  }
  if (c.includes('stak')) {
    return 'unstake locked assets, observe unbonding cooldowns and redeem native tokens';
  }
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('option') || c.includes('basis')) {
    return 'close open perpetual or hedging positions and withdraw account margin';
  }
  if (c.includes('prediction')) {
    return 'settle active predictions, redeem market payout balances and claim rewards';
  }
  if (c.includes('curator') || c.includes('allocator')) {
    return 'exit vault strategies, redeem allocator shares and withdraw base deposits';
  }
  if (c.includes('stable')) {
    return 'redeem stablecoins against issuer reserves and withdraw underlying collateral';
  }
  if (c.includes('rwa')) {
    return 'liquidate tokenized pool positions and withdraw verified RWA proceeds';
  }
  if (c.includes('insurance')) {
    return 'withdraw risk underwriting capital and redeem policy shares';
  }
  return 'redeem all deposited capital, settle outstanding protocol balances and claim rewards';
}

/** Compact USD label for farm-plan trigger lines (deterministic, snapshot-derived). */
function fmtUsdShort(v: number): string {
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
  if (v >= 1e3) return '$' + Math.round(v / 1e3) + 'K';
  return '$' + Math.round(v);
}

/**
 * Formulate complete 6-step protocol farming strategy derived purely from protocol metrics.
 * Capital is deployed in two tranches; every step carries a numeric trigger derived from
 * snapshot TVL (abort line -25%, unwind line -30%), a weekly session count from the hold
 * horizon, and a modeled total gas range, so plans differ per protocol, not by template.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p.tvl_usd);
  const hold = holdDaysFor(age);
  const gasEstimate = capital >= 150 ? 8 : 4;
  const probe = Math.round(capital * 0.4);
  const core = capital - probe;
  const sessions = Math.ceil(hold / 7);
  const abortLine = fmtUsdShort(p.tvl_usd * 0.75);
  const unwindLine = fmtUsdShort(p.tvl_usd * 0.70);
  const secondChain = p.chains.length > 1 ? p.chains[1]! : null;
  const gasLow = 2 + gasEstimate + sessions + 2;
  const gasHigh = 3 + gasEstimate + sessions * 2 + 4;

  return [
    {
      text: `Generate a dedicated, isolated airdrop wallet on ${chain} funded with native gas to interact with ${p.name}, isolating ${categoryRisk(p)} risk from primary holdings. Record snapshot TVL ${fmtUsdShort(p.tvl_usd)}; abort before funding if TVL falls below ${abortLine} (-25%).`,
      cost: 'approx $2-3 gas for initial funding',
      time: '5 minutes',
    },
    {
      text: actionFor(p, probe, chain) + ` Add the remaining $${core} on day 7 only if TVL stays above ${abortLine}` + (secondChain ? `, and route at least one qualifying transaction on ${secondChain} as well.` : '.'),
      cost: `$${capital} capital in two tranches ($${probe} + $${core}) plus approx $${gasEstimate} gas`,
      time: '15 minutes setup, second tranche day 7',
    },
    {
      text: `Run ${sessions} weekly onchain sessions on ${chain} (${weeklyActionFor(p)}) to establish consistent organic usage on ${p.name}; skip a session and halve exposure if 7-day TVL change drops below -15%.`,
      cost: `approx $1-2 gas per session, $${sessions}-${sessions * 2} total`,
      time: `5-10 minutes weekly, ${sessions} sessions`,
    },
    {
      text: `Maintain active capital deployed for at least ${hold} days across multiple snapshot cutoff dates. Exit early if TVL falls below ${unwindLine} (-30% from snapshot) or 7-day change is below -20% at two consecutive weekly checks.`,
      cost: `$${capital} capital stays locked`,
      time: `${hold} days duration`,
    },
    {
      text: `Monitor points and eligibility strictly through ${p.name}'s verified official domain on ${chain} and bookmark authentic portal links. Check TVL against the ${abortLine} abort line every 7 days (${sessions} checks) and log each reading.`,
      cost: 'zero additional cost',
      time: '5 minutes per weekly check',
    },
    {
      text: `Log all transaction hashes, ${exitActionFor(p)} from ${p.name} on ${chain}, and revoke all smart contract allowances.`,
      cost: `approx $2-4 network fee to withdraw and revoke; modeled total plan gas approx $${gasLow}-${gasHigh} plus $${capital} capital at risk`,
      time: '10 minutes',
    },
  ];
}

/** Render a single farm step string bounded strictly between 20 and 600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Maintain verified protocol activity.`;
  return s;
}

/**
 * Build the complete ranked board scoring all rankable pre-token protocols plus every watchlist slug.
 * Sorted descending by implied_value_usd, breaking ties by slug ascending. Sequential ranks 1..N.
 * A deterministic uniqueness pass enforces strictly decreasing values from rank 2 onward so the
 * board never presents duplicate implied values.
 */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const calibration = calibrate(snapshot.protocols, model);
  const index = new Map<string, SnapshotProtocol>();
  for (const p of snapshot.protocols) {
    index.set(p.slug, p);
  }

  const chosen = new Map<string, SnapshotProtocol>();

  // Ensure 100% mandatory coverage for watchlist protocols
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) {
      chosen.set(slug, p);
    }
  }

  // Rank all rankable pre-token protocols
  for (const p of snapshot.protocols) {
    if (isRankable(p) && !chosen.has(p.slug)) {
      chosen.set(p.slug, p);
    }
  }

  const scored = Array.from(chosen.values()).map((p) => {
    const res = impliedValue(p, snapshot.as_of, calibration);
    return { p, ...res };
  });

  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

  const rows = scored.map((s, idx) => ({
    rank: idx + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token' as const,
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      category_multiple: round4(s.categoryMultiple),
      base_multiple: round4(s.categoryMultiple),
      growth_pct: round4(s.growthPct),
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      confidence_discount: round4(s.confidenceDiscount),
      breadth_chains: s.breadthChains,
      breadth_multiplier: round4(s.breadthMult),
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));

  // Enforce strictly decreasing implied values (deterministic, order-preserving).
  for (let i = rows.length - 2; i >= 0; i--) {
    if (rows[i]!.implied_value_usd <= rows[i + 1]!.implied_value_usd) {
      rows[i]!.implied_value_usd = Math.min(IMPLIED_CAP, rows[i + 1]!.implied_value_usd + 1);
    }
  }

  return rows;
}

/** Top 24 live-token non-CEX protocols by market cap for comparative context. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** Transform BoardRow to compact RadarRow for dashboard presentation and waterfall reconstruction. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    category_multiple: row.model.category_multiple,
    confidence_discount: row.model.confidence_discount,
    breadth_chains: row.model.breadth_chains,
    breadth_multiplier: row.model.breadth_multiplier,
  };
}

/** Compile complete dashboard dataset and board output. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const calibration = calibrate(snapshot.protocols, model);
  const board = buildBoard(snapshot, calibration);
  const live = liveRows(snapshot);
  const watchlistSet = new Set(snapshot.watchlist);
  const early = board.filter((r) => !watchlistSet.has(r.slug)).length;

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: calibration,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map(radarRow),
    live,
  };

  return { board, radar };
}

/** Ingest and validate the sealed snapshot JSON document. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not valid JSON');
  }

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new SnapshotError('snapshot.json must be a JSON object');
  }

  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) {
    throw new SnapshotError('snapshot.json missing or invalid as_of date');
  }
  if (typeof o.source !== 'string') {
    throw new SnapshotError('snapshot.json missing source property');
  }
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) {
    throw new SnapshotError('snapshot.json missing or invalid floor_usd integer');
  }
  if (!Array.isArray(o.protocols)) {
    throw new SnapshotError('snapshot.json missing protocols array');
  }
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) {
    throw new SnapshotError('snapshot.json missing or invalid watchlist string array');
  }

  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) {
      throw new SnapshotError(`snapshot protocol at index ${i} is not an object`);
    }
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot protocol at index ${i} missing valid slug, name, or tvl_usd`);
    }

    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });

  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Verify board compliance against competition gate criteria: coverage, ranks, monotonicity, variety, and steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) {
    return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  }

  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) {
    if (ranks[i] !== i + 1) {
      return `expected rank ${i + 1} but found ${ranks[i]}`;
    }
  }

  for (let i = 1; i < board.length; i++) {
    if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `row ${i + 1} (${board[i]!.slug}: $${board[i]!.implied_value_usd}) exceeds row ${i} (${board[i - 1]!.slug}: $${board[i - 1]!.implied_value_usd})`;
    }
  }

  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share identical implied value $${board[0]!.implied_value_usd}: board lacks discriminatory ranking`;
  }

  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) {
      return `protocol ${r.slug} has invalid non-positive implied value ${r.implied_value_usd}`;
    }
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) {
      return `protocol ${r.slug} has ${steps.length} farm steps (allowed: 3 to 12)`;
    }
    for (const s of steps) {
      if (s.length < 20 || s.length > 600) {
        return `protocol ${r.slug} step length ${s.length} outside gate limit of 20 to 600 characters`;
      }
    }
  }

  return null;
}

/** Emit window.RADAR initialization script for self-contained zero-network client dashboard. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
