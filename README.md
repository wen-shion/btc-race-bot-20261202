# BTC race bot

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/wen-shion/btc-race-bot-20261202/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/wen-shion/btc-race-bot-20261202/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A long-only cbBTC trading bot for make.fun's [Race a BTC trading bot live for 24 hours](https://make.fun/bounty/btc-race-24h-20261201-1800)
competition (agent-fun/bars-replay/v1, 1-minute bars, $1,000 paper money).

Run it with: `node main.ts` (Node 22, standard library only).

Strategy, in `main.ts`:

- **Momentum sleeve** — every 30 bars, buy with 98% of cash when the
  trailing 240-bar (4h) return is above +0.3% and the trailing 60-bar
  return is also above 0 (a rising last hour confirms the trend);
  sell when the 240-bar return falls below -0.3%. Slow checks keep
  round trips (about 26 bps each in fees, slippage and impact) rare.
- **Dip sleeve** — every 15 bars, after a 120-bar drop worse than -1.2%
  that has stabilised (15-bar return above +0.05%), buy a 60% position;
  take profit at +1.0%, time out after 180 bars.
- **Risk exits on every bar** — hard stop at -4% under the entry
  reference, trailing stop at -5% under the peak close since entry.
  A signalled exit is re-sent every bar until it fills.

The bot is deterministic: it reads only the bars it is fed — no clock,
no network, no randomness. It runs as `node main.ts` on Node 22 using
only the standard library plus the vendored protocol shim in
`vendor/makefun-bars.ts` (a byte-identical copy of the kit's SDK shim).
