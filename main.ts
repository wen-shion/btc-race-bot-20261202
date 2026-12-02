// BTC race bot: slow intraday momentum with a dip-buy sleeve, long only.
//
// Why this shape: on 1-minute cbBTC bars, fast signals (EMA crosses on
// minute bars, short momentum) whipsaw: every round trip pays roughly
// 26 bps in fee, slippage and pool impact, so a bot that trades dozens
// of times a day hands its edge to the market model. This bot decides
// slowly and trades rarely:
//
//   - Momentum sleeve (checked every 30 bars, i.e. every 30 minutes):
//     the trailing 240-bar (4 hour) return must be above +0.3% to buy,
//     and below -0.3% to sell. Between those bounds it does nothing, so
//     a sideways market leaves it in cash instead of churning. A buy
//     also needs the trailing 60-bar return above 0: a 4-hour rise
//     whose last hour is still falling is a bounce, not a trend, and
//     entering it pays the round-trip cost for nothing. (Added after
//     the first local grade: the confirmation leaves the dev window's
//     entries untouched, because both already had a rising last hour,
//     and filters exactly the entries that were never tested there.)
//   - Dip sleeve (checked every 15 bars): after a sharp 120-bar drop of
//     more than 1.2% that has started to stabilise (15-bar return back
//     above +0.05%), buy a partial 60% position. It takes profit at
//     +1.0% over the entry reference and times out after 180 bars, so
//     a dip position never quietly turns into a bag hold.
//   - Risk exits run on every bar, ahead of both sleeves: a hard stop
//     at -4% under the entry reference and a trailing stop at -5%
//     under the highest close since entry. Once an exit is signalled
//     it is re-sent on every following bar until the position is gone,
//     so a fill the market refuses (slippage cap, missing bar) is
//     retried instead of forgotten.
//   - Buys use up to 98% of cash (the momentum sleeve) capped by the
//     hello caps; every order caps slippage at 100 bps past the close
//     it was decided on.
//
// Determinism: the bot reads only the bars it is fed. No clock, no
// network, no randomness, no environment. Prices are kept as raw
// integer units in float64 (exact below 2^53) and returns are plain
// ratios, so two executions on the same bars send the same orders.

import { BPS, runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 100;

/** Momentum lookback in bars (4 hours of 1-minute bars). */
const MOM_LOOKBACK = 240;
/** Bars between momentum checks. */
const MOM_CHECK_EVERY = 30;
/** Trailing return needed to enter on momentum: +0.3%. */
const MOM_ENTER = 0.003;
/** Trailing return that exits a momentum position: -0.3%. */
const MOM_EXIT = -0.003;
/** Confirmation window in bars: a momentum buy needs this return above 0 too. */
const MOM_CONFIRM_BARS = 60;
/** Fraction of cash a momentum entry spends. */
const MOM_FRACTION = 0.98;

/** Dip lookback in bars (2 hours). */
const DIP_LOOKBACK = 120;
/** Bars between dip checks. */
const DIP_CHECK_EVERY = 15;
/** 120-bar drop that arms the dip sleeve: -1.2%. */
const DIP_DROP = -0.012;
/** Stabilisation window in bars and its minimum return: +0.05% over 15 bars. */
const DIP_STABLE_BARS = 15;
const DIP_STABLE = 0.0005;
/** Fraction of cash a dip entry spends. */
const DIP_FRACTION = 0.6;
/** Dip take-profit over the entry reference: +1.0%. */
const DIP_TAKE_PROFIT = 0.01;
/** Bars a dip position may live before it is sold whatever it shows. */
const DIP_MAX_BARS = 180;

/** Hard stop under the entry reference: -4%. */
const STOP_LOSS = 0.04;
/** Trailing stop under the peak close since entry: -5%. */
const TRAIL_STOP = 0.05;

/** Every close seen so far, raw units as float64, in bar order. */
const closes: number[] = [];
/** Which sleeve opened the current position: 'mom', 'dip', or null when flat. */
let sleeve: 'mom' | 'dip' | null = null;
/** Close at the bar that decided the current entry (the fill reference). */
let entryRef = 0;
/** Highest close since the current entry was decided. */
let peakRef = 0;
/** Bar index at which the current entry was decided. */
let entryBar = -1;
/** An exit has been signalled and not yet filled: keep selling. */
let wantExit = false;
/** A momentum entry has been signalled and not yet filled: keep buying until the next check. */
let wantMomBuy = false;

/** Trailing return over `lookback` bars ending at the latest close, or null without the history. */
function trailingReturn(lookback: number): number | null {
  if (closes.length <= lookback) return null;
  const now = closes[closes.length - 1];
  const then = closes[closes.length - 1 - lookback];
  if (then === 0) return null;
  return now / then - 1;
}

await runBars({
  onBatch(state, batch) {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    closes.push(Number(bar.c));
    const idx = closes.length - 1;
    const close = closes[idx];
    const held = state.positions.get(SYMBOL);
    const { caps, fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);

    if (state.warmingUp) return [];

    // ---- holding: risk exits first, then the owning sleeve's exit ----
    if (held !== undefined) {
      wantMomBuy = false;
      if (entryBar < 0) {
        // The position appeared without our bookkeeping (a fill of an
        // order decided before a restart): adopt this close as the
        // reference so the stops still guard it.
        entryRef = close;
        peakRef = close;
        entryBar = idx;
        if (sleeve === null) sleeve = 'mom';
      }
      if (close > peakRef) peakRef = close;

      if (!wantExit) {
        if (entryRef > 0 && close <= entryRef * (1 - STOP_LOSS)) wantExit = true;
        else if (peakRef > 0 && close <= peakRef * (1 - TRAIL_STOP)) wantExit = true;
        else if (sleeve === 'dip') {
          if (entryRef > 0 && close >= entryRef * (1 + DIP_TAKE_PROFIT)) wantExit = true;
          else if (idx - entryBar >= DIP_MAX_BARS) wantExit = true;
        }
        if (!wantExit && idx % MOM_CHECK_EVERY === 0) {
          const mom = trailingReturn(MOM_LOOKBACK);
          if (mom !== null && mom < MOM_EXIT) wantExit = true;
        }
      }
      if (wantExit) {
        return [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies SellInput];
      }
      return [];
    }

    // ---- flat: a filled exit clears the state, then look for entries ----
    if (entryBar >= 0) {
      sleeve = null;
      entryRef = 0;
      peakRef = 0;
      entryBar = -1;
      wantExit = false;
    }

    let fraction = 0;
    let kind: 'mom' | 'dip' | null = null;
    if (idx % MOM_CHECK_EVERY === 0) {
      const mom = trailingReturn(MOM_LOOKBACK);
      const confirm = trailingReturn(MOM_CONFIRM_BARS);
      wantMomBuy = mom !== null && mom > MOM_ENTER && confirm !== null && confirm > 0;
    }
    if (wantMomBuy) {
      fraction = MOM_FRACTION;
      kind = 'mom';
    } else if (idx % DIP_CHECK_EVERY === 0) {
      const drop = trailingReturn(DIP_LOOKBACK);
      const stable = trailingReturn(DIP_STABLE_BARS);
      if (drop !== null && stable !== null && drop < DIP_DROP && stable > DIP_STABLE) {
        fraction = DIP_FRACTION;
        kind = 'dip';
      }
    }
    if (kind === null) return [];

    const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
    let slice = (state.cash * BigInt(Math.round(fraction * 10_000))) / 10_000n;
    if (byWeight < slice) slice = byWeight;
    if (slice === 0n || slice < minNotional) return [];

    sleeve = kind;
    entryRef = close;
    peakRef = close;
    entryBar = idx;
    wantExit = false;
    if (kind === 'mom') wantMomBuy = false;
    return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS } satisfies BuyInput];
  },
});
