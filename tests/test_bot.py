import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from bot.backtest import run_backtest
from bot.broker import PaperBroker
from bot.config import Config, RiskConfig
from bot.data import synthetic
from bot.risk import protective_exit
from bot.runner import Runner, replay
from bot.strategies import (Bollinger, Breakout, LateDayMomentum, Momentum, OpeningRange, RSIMeanReversion, SMACross,
                            TrendFilter, VWAP, build_strategy, targets)


def frame(closes):
    c = np.asarray(closes, float)
    o = np.concatenate([[c[0]], c[:-1]])
    idx = pd.date_range("2024-01-01", periods=len(c), freq="h", tz="UTC")
    return pd.DataFrame({"open": o, "high": np.maximum(o, c), "low": np.minimum(o, c),
                         "close": c, "volume": 1.0}, index=idx)


def cfg(allow_short=False, **risk):
    return Config(fee_pct=0, slippage_pct=0, allow_short=allow_short,
                  risk=RiskConfig(**{"position_pct": 1.0, "stop_loss_pct": 0, "max_drawdown_pct": 0, **risk}))


STRATS = [SMACross(5, 20), SMACross(5, 20, rsi_max=70, rsi_min=30), RSIMeanReversion(), Breakout(20, 10, 50),
          TrendFilter(50, 0.02), Momentum(30), OpeningRange(2), VWAP("revert", 0.002), VWAP("trend", 0.0),
          Bollinger(20, 2.0)]


@pytest.mark.parametrize("strat", STRATS)
def test_no_lookahead(strat):
    df = synthetic(500)
    full = strat.signals(df)
    for t in (100, 250, 499):
        assert strat.signals(df.iloc[: t + 1]).iloc[-1] == full.iloc[t]


@pytest.mark.parametrize("strat", STRATS)
def test_shorts_removed_when_disabled(strat):
    df = synthetic(500)
    assert (targets(strat, df, allow_short=True) == -1).any()
    assert (targets(strat, df, allow_short=False) >= 0).all()


def test_uptrend_captured_and_costs_reduce_return():
    df = frame(np.linspace(100, 200, 200))
    free = run_backtest(df, SMACross(3, 10), cfg())
    assert free.stats["total_return_pct"] > 50
    costly = run_backtest(df, SMACross(3, 10), Config(fee_pct=0.01, slippage_pct=0.01, risk=cfg().risk))
    assert costly.stats["total_return_pct"] < free.stats["total_return_pct"]


def test_short_profits_in_downtrend_only_when_enabled():
    df = frame(np.linspace(200, 100, 200))
    long_only = run_backtest(df, SMACross(3, 10), cfg())
    short = run_backtest(df, SMACross(3, 10), cfg(allow_short=True))
    assert long_only.stats["total_return_pct"] == pytest.approx(0)
    assert short.stats["short_trades"] >= 1
    assert short.stats["total_return_pct"] > 40  # 1x short from ~195 to 100


def test_short_carry_costs_money():
    df = frame(np.linspace(200, 100, 200))
    base = run_backtest(df, SMACross(3, 10), cfg(allow_short=True))
    c = cfg(allow_short=True)
    c.short_carry_pct_per_day = 0.01
    assert run_backtest(df, SMACross(3, 10), c).stats["final_equity"] < base.stats["final_equity"]


def test_protective_exits_both_sides():
    r = RiskConfig(stop_loss_pct=0.05, take_profit_pct=0.10)
    assert protective_exit(1, 100, 99, 99, 94, r) == pytest.approx(95)
    assert protective_exit(1, 100, 90, 91, 89, r) == pytest.approx(90)      # gapped through
    assert protective_exit(1, 100, 105, 111, 104, r) == pytest.approx(110)
    assert protective_exit(-1, 100, 101, 106, 100, r) == pytest.approx(105)
    assert protective_exit(-1, 100, 110, 111, 109, r) == pytest.approx(110)  # gapped through
    assert protective_exit(-1, 100, 95, 96, 89, r) == pytest.approx(90)
    assert protective_exit(-1, 100, 101, 104, 96, r) is None


def test_stop_loss_limits_loss_in_crash():
    closes = [100] * 20 + list(np.linspace(100, 108, 8)) + [90, 85]  # crash soon after entry
    res = run_backtest(frame(closes), SMACross(3, 10), cfg(stop_loss_pct=0.05))
    assert any(t.reason == "stop_loss" for t in res.trades)
    assert all(t.pnl_pct > -0.08 for t in res.trades)


def test_short_stop_loss_limits_loss_in_squeeze():
    closes = [100] * 20 + list(np.linspace(100, 92, 8)) + [110, 115]  # squeeze soon after short entry
    res = run_backtest(frame(closes), SMACross(3, 10), cfg(allow_short=True, stop_loss_pct=0.05))
    stopped = [t for t in res.trades if t.reason == "stop_loss"]
    assert stopped and stopped[0].side == -1
    assert all(t.pnl_pct > -0.08 for t in res.trades)


def test_max_drawdown_halts():
    closes = list(np.linspace(100, 150, 60)) + [120] + list(np.linspace(120, 200, 60))
    res = run_backtest(frame(closes), SMACross(3, 10), cfg(max_drawdown_pct=0.1))
    assert res.halted_at is not None
    assert res.equity.iloc[-1] == res.equity.loc[res.halted_at]  # no trading after the halt


def test_breakout_goes_long_and_short():
    up = frame(list(np.full(60, 100.0)) + list(np.linspace(100, 150, 60)))
    dn = frame(list(np.full(60, 100.0)) + list(np.linspace(100, 60, 60)))
    s = Breakout(20, 10, trend=50)
    assert s.signals(up).iloc[-1] == 1
    assert s.signals(dn).iloc[-1] == -1


def test_paper_broker_long_and_short(tmp_path):
    b = PaperBroker(1000, fee_pct=0.001, slippage_pct=0)
    b.order(5, 100)
    b.order(-5, 110)
    assert b.qty == 0 and b.cash == pytest.approx(1000 + 50 - 0.001 * (500 + 550))
    b.order(-5, 100)          # short
    assert b.equity(80) == pytest.approx(b.cash - 400)
    b.order(5, 80)            # cover at a profit
    assert b.qty == 0 and b.cash > 1040


@pytest.mark.parametrize("name,params", [("sma_cross", {"fast": 10, "slow": 30}),
                                         ("breakout", {"entry": 20, "exit": 10, "trend": 50})])
def test_replay_matches_backtest(tmp_path, name, params):
    df = synthetic(800, seed=3)
    c = Config(fee_pct=0.001, slippage_pct=0, allow_short=True, trade_log="",
               state_file=str(tmp_path / "state.json"), risk=RiskConfig(stop_loss_pct=0, max_drawdown_pct=0))
    strat = build_strategy(name, params)
    bt = run_backtest(df, strat, c)
    runner = Runner(c, strat, PaperBroker(c.starting_cash, c.fee_pct, 0))
    replay(c, runner, df)
    assert runner.broker.equity(df["close"].iloc[-1]) == pytest.approx(bt.equity.iloc[-1], rel=0.02)


def test_runner_resumes_from_state_and_logs_trades(tmp_path):
    c = Config(state_file=str(tmp_path / "state.json"), trade_log=str(tmp_path / "trades.csv"))
    df = frame(np.linspace(100, 200, 80))
    r1 = Runner(c, SMACross(3, 10), PaperBroker(c.starting_cash, 0, 0, c.state_file))
    r1.step(df, 200)
    assert r1.entry is not None
    r2 = Runner(c, SMACross(3, 10), PaperBroker(c.starting_cash, 0, 0, c.state_file))
    assert r2.entry == r1.entry and r2.broker.qty == r1.broker.qty
    assert r2.step(df, 200) is None  # same bar: no duplicate order
    assert "BUY" in (tmp_path / "trades.csv").read_text()


def test_live_broker_requires_confirmation(monkeypatch):
    from bot.broker import CCXTBroker
    monkeypatch.delenv("BOT_LIVE_CONFIRM", raising=False)
    with pytest.raises(RuntimeError, match="BOT_LIVE_CONFIRM"):
        CCXTBroker("coinbase", "BTC/USD")


def test_load_csv_with_date_strings(tmp_path):
    from bot.data import load_csv
    p = tmp_path / "d.csv"
    p.write_text("ts,open,high,low,close,volume\n2026-01-01,1,2,0.5,1.5,10\n2026-01-02,1.5,2,1,1.8,11\n")
    df = load_csv(str(p))
    assert len(df) == 2 and df.index[0].year == 2026 and df["close"].iloc[-1] == 1.8


def test_backtest_start_uses_history_for_warmup():
    df = frame(np.linspace(100, 200, 300))
    late = run_backtest(df, TrendFilter(50), cfg(), start=df.index[200])
    assert late.equity.index[0] == df.index[200]
    assert late.trades and late.trades[0].entry_time == df.index[200]  # already warmed up, trades immediately


def test_recurring_buy_invests_everything_once():
    from bot.backtest import recurring_buy
    df = frame(np.full(70, 100.0))
    eq = recurring_buy(df, cfg(), every=7)
    assert eq.iloc[-1] == pytest.approx(10_000)  # flat price, no fees: no gain or loss
    up = recurring_buy(frame(np.linspace(100, 200, 70)), cfg(), every=7)
    assert 10_000 < up.iloc[-1] < 20_000  # averaged in, so less than a lump sum would make


def test_optimizer_ranks_on_training_only():
    from bot.optimize import search
    df = synthetic(900, seed=1, freq="1d")
    c = Config(timeframe="1d", fee_pct=0.001, state_file="", trade_log="")
    res = search(df, str(df.index[600].date()), c, strategies=["momentum"], workers=1)
    assert len(res) == 9 * 8 * 2
    assert res["train_score"].is_monotonic_decreasing


def test_short_cannot_lose_more_than_the_account():
    df = frame([100] * 30 + list(np.linspace(100, 90, 5)) + list(np.linspace(90, 400, 20)))
    res = run_backtest(df, SMACross(3, 10), cfg(allow_short=True))  # no stop, no kill switch
    assert res.equity.min() >= 0
    assert res.stats["total_return_pct"] >= -100


def test_clean_repairs_bad_ticks():
    from bot.data import clean
    df = frame([100, 101, 102])
    df.loc[df.index[1], "low"] = 0.06
    out = clean(df)
    assert out["low"].iloc[1] == pytest.approx(50.0)
    assert out["low"].iloc[0] == df["low"].iloc[0]


def test_cagr_uses_calendar_time_for_weekday_markets():
    from bot.backtest import compute_stats
    idx = pd.bdate_range("2020-01-01", "2021-12-31", tz="UTC")  # weekdays only, ~2 years
    eq = pd.Series(np.linspace(10_000, 12_100, len(idx)), index=idx)
    stats = compute_stats(eq, [], eq, 365, 1.0)
    assert stats["cagr_pct"] == pytest.approx(10, abs=0.3)


def test_late_day_momentum_no_lookahead_at_day_boundaries():
    # Uses the session length, which is known in advance, so cut the data only at day boundaries.
    df = synthetic(24 * 20, freq="1h")
    full = LateDayMomentum(2).signals(df)
    days = df.index.normalize()
    for d in days.unique()[5:8]:
        cut = df.loc[days <= d]
        assert (LateDayMomentum(2).signals(cut) == full.loc[cut.index]).all()


def test_day_trade_closes_every_position_by_end_of_day():
    df = synthetic(24 * 30, freq="1h")
    c = cfg(allow_short=True)
    c.day_trade = True
    res = run_backtest(df, SMACross(3, 10), c)
    assert res.trades
    for t in res.trades:
        assert t.exit_time.normalize() == t.entry_time.normalize()


def test_opening_range_waits_for_the_range_to_finish():
    df = synthetic(24 * 10, freq="1h")
    sig = OpeningRange(4).signals(df)
    first_bars = df.groupby(df.index.normalize()).cumcount() < 4
    assert (sig[first_bars] == 0).all()
    assert (sig != 0).any()


def test_runner_day_trade_closes_on_new_day(tmp_path):
    c = Config(state_file=str(tmp_path / "s.json"), trade_log="", day_trade=True)
    df = frame(np.linspace(100, 200, 80))  # hourly bars spanning several days
    r = Runner(c, SMACross(3, 10), PaperBroker(c.starting_cash, 0, 0))
    r.step(df.iloc[:30], 150)
    assert r.broker.qty > 0
    assert r.step(df.iloc[:60], 160) in ("end_of_day", "long")  # next day: yesterday's position is closed first


def _universe():
    idx = pd.date_range("2020-01-01", periods=200, freq="D", tz="UTC")
    return pd.DataFrame({"BTC": np.linspace(100, 150, 200), "UP": np.linspace(10, 40, 200), "DOWN": np.linspace(50, 20, 200)}, index=idx)


def test_rotation_holds_the_leader():
    from bot.rotation import backtest_rotation
    res = backtest_rotation(_universe(), top_n=1, lookback=30, fee_pct=0, slippage_pct=0)
    assert res.holdings[0][1] == []  # first month: no coin has 30 days of history yet
    assert all(h == ["UP"] for _, h in res.holdings[1:])
    assert res.equity.iloc[-1] > 10_000


def test_rotation_self_filter_skips_falling_coins():
    from bot.rotation import backtest_rotation
    u = _universe()[["DOWN"]].assign(BTC=_universe()["BTC"])
    res = backtest_rotation(u[["DOWN"]], top_n=1, lookback=30, cash_filter="self", fee_pct=0, slippage_pct=0)
    assert all(h == [] for _, h in res.holdings)
    assert res.equity.iloc[-1] == pytest.approx(10_000)


def test_rotation_costs_reduce_returns():
    from bot.rotation import backtest_rotation
    free = backtest_rotation(_universe(), top_n=2, lookback=7, fee_pct=0, slippage_pct=0)
    paid = backtest_rotation(_universe(), top_n=2, lookback=7, fee_pct=0.01, slippage_pct=0)
    assert paid.equity.iloc[-1] < free.equity.iloc[-1]


def test_launch_report_counts_vanished_coins_as_total_loss(tmp_path):
    from bot.launch_watch import connect, outcomes
    path = str(tmp_path / "l.db"); db = connect(path)
    for tok, later, missing in (("A", 2.0, 0), ("B", 0.5, 0), ("C", None, 1)):
        db.execute("insert into coins values (?,?,?,?,?,?,?,?,?)", (tok, "p", tok, "pump-fun", 0, 60, 1000, 1, 0))
        db.execute("insert into checks values (?,?,?,?,?,?,?,?)", (tok, "0m", 60, 61, 1.0, 1000, 0, 0))
        db.execute("insert into checks values (?,?,?,?,?,?,?,?)", (tok, "1h", 3660, 3661, later, None, None, missing))
    db.commit()
    df = outcomes(path, round_trip_cost=0.0).set_index("token")
    assert df.loc["A", "ret"] == pytest.approx(1.0)
    assert df.loc["B", "ret"] == pytest.approx(-0.5)
    assert df.loc["C", "ret"] == -1.0


def test_news_topics_need_names_not_everyday_words():
    from bot.news import coin_matches, news_topics
    rows = [("google_news_top", "Fans cheer as Lorenzo Musetti stuns Alcaraz"),
            ("google_news_sports", "Why Musetti and Alcaraz played the match of the year"),
            ("google_news_top", "Investors follow the money into the House race"),
            ("google_trends_us", "gsv vs atl")]
    topics = news_topics(rows)
    assert {"musetti", "alcaraz"} <= set(topics)
    assert "money" not in topics and "house" not in topics  # everyday words, mentioned once
    assert coin_matches("Musetti", "MUSETTI", topics) == "musetti"
    assert coin_matches("Lorenzo Musetti", "LM", topics) in {"musetti", "lorenzomusetti"}
    assert coin_matches("Musetti Moon Rocket Pump", "MMRP", topics) == "musetti"  # moon/pump are filler
    assert coin_matches("Tennis Legends Rocket Club", "TLRC", topics) is None
    assert coin_matches("Golden State", "GSVATL", topics) is None


def test_news_match_ignores_headlines_published_after_the_coin(tmp_path):
    from bot.launch_watch import connect
    from bot.news import SCHEMA, match_coins
    db = connect(str(tmp_path / "l.db")); db.executescript(SCHEMA)
    db.execute("insert into coins values ('T','p','GOAT / SOL','pump-fun',0,1000,0,0,0)")
    db.execute("insert into coin_names values ('T','Goat','GOAT')")
    db.execute("insert into news values ('late','google_trends_us','goat',2000,2000)")
    assert match_coins(db) == []
    db.execute("insert into news values ('early','google_trends_us','goat',900,900)")
    assert len(match_coins(db)) == 1


def test_launch_report_counts_pulled_liquidity_as_total_loss(tmp_path):
    from bot.launch_watch import connect, outcomes
    path = str(tmp_path / "l.db"); db = connect(path)
    db.execute("insert into coins values ('R','p','RUG','pumpswap',0,60,1000,1,0)")
    db.execute("insert into checks values ('R','0m',60,61,1.0,1000,26000,0)")
    db.execute("insert into checks values ('R','15m',960,961,23000.0,1e9,70,0)")  # price 'up' 23,000x, $70 left in the pool
    db.commit()
    assert outcomes(path, round_trip_cost=0.0).ret.iloc[0] == -1.0


def test_signals_alert_only_when_the_signal_changes(tmp_path, monkeypatch):
    import bot.signals as sg
    up = frame(np.linspace(100, 200, 260))
    down = frame(list(np.linspace(100, 200, 230)) + list(np.linspace(200, 120, 30)))
    sent = []
    monkeypatch.setattr(sg, "notify", lambda topic, title, msg, buy: sent.append((title, buy)))
    cfg = Config(strategy="trend", strategy_params={"period": 200, "band": 0.02}, timeframe="1h")
    state = str(tmp_path / "s.json")
    monkeypatch.setattr(sg, "fetch_candles", lambda m, tf: up)
    first = sg.check(cfg, ["TEST"], state, topic="t")
    assert first[0]["stance"] == "IN" and not first[0]["changed"] and sent == []  # first look: no alert
    assert sg.check(cfg, ["TEST"], state, topic="t")[0]["changed"] is False
    monkeypatch.setattr(sg, "fetch_candles", lambda m, tf: down)
    flipped = sg.check(cfg, ["TEST"], state, topic="t")[0]
    assert flipped["stance"] == "OUT" and flipped["changed"]
    assert sent == [("SELL all of TEST (stock) at $120.00", False)]


def test_practice_alerts_are_labeled_and_keep_a_score_after_fees(tmp_path, monkeypatch):
    import bot.signals as sg
    up = frame(np.linspace(100, 200, 260))
    down = frame(list(np.linspace(100, 200, 230)) + list(np.linspace(200, 120, 30)))
    sent = []
    monkeypatch.setattr(sg, "notify", lambda topic, title, msg, buy: sent.append((title, msg)))
    cfg = Config(strategy="trend", strategy_params={"period": 200, "band": 0.02}, timeframe="1h")
    state = str(tmp_path / "s.json")
    for df in (down, up, down):
        monkeypatch.setattr(sg, "fetch_candles", lambda m, tf, df=df: df)
        sg.check(cfg, ["TEST"], state, topic="t", stake=30, practice=True)
    (buy_title, _), (sell_title, sell_msg) = sent
    assert buy_title == "PRACTICE BUY $30 of TEST (stock) at $200.00" and sell_title.startswith("PRACTICE SELL")
    assert "This trade: -40.7% after fees" in sell_msg and "1 trades, 0 wins" in sell_msg


def test_practice_account_trades_alerts_by_itself_with_fixed_amounts(tmp_path):
    from bot.signals import PracticeAccount
    path = str(tmp_path / "acct.json")
    acct = PracticeAccount(path, cash=15, per_trade=10, fee=0.0)
    assert "bought $10" in acct.buy("BTC-USD", 100.0)
    assert "skipped" in acct.buy("ETH-USD", 50.0)  # only $5 left
    acct.save()
    acct = PracticeAccount(path, fee=0.0)  # picks up where it left off
    acct.mark("BTC-USD", 120.0)
    assert round(acct.value(), 2) == 17.0
    assert "+20.0%" in acct.sell("BTC-USD", 120.0) and acct.cash == 17.0 and acct.sell("BTC-USD", 1.0) == ""


def test_alerts_say_what_kind_of_asset_it_is():
    from bot.signals import asset_type
    assert asset_type("PEPE-USD") == "meme coin, Coinbase" and asset_type("BTC-USD") == "crypto, Coinbase"
    assert asset_type("sol:abc") == "meme coin on Solana, Fomo" and asset_type("bsc:0x1") == "meme coin on BNB chain, Fomo"
    assert asset_type("SPY") == "stock fund/ETF" and asset_type("NVDA") == "stock"


def test_prices_paste_as_plain_decimals_and_copy_line():
    from bot.signals import alert_text, money, plain
    assert plain(0.00000437) == "0.000004370" or plain(0.00000437) == "0.00000437"
    assert "e" not in plain(4.97e-06) and money(4.97e-06).startswith("$0.00000")
    assert plain(81249.31) == "81249.31"
    cfg = Config(strategy="breakout", strategy_params={"entry": 20, "exit": 10, "trend": 0}, timeframe="1d")
    df = frame(list(np.full(40, 0.000004)) + [0.0000052])
    _, msg = alert_text(cfg, df, "sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", "BUY", 30)
    assert msg.splitlines()[-1] == "Copy: DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 | buy $30 | price 0.0000052 | stop 0.000004"


def test_buy_alert_spells_out_amount_and_stop_loss():
    from bot.signals import alert_text
    cfg = Config(strategy="breakout", strategy_params={"entry": 20, "exit": 10, "trend": 0}, timeframe="1d")
    df = frame(list(np.full(40, 100.0)) + [130])
    title, msg = alert_text(cfg, df, "PEPE-USD", "BUY", 30)
    assert title == "BUY $30 of PEPE-USD (meme coin, Coinbase) at $130.00"
    assert "Amount: $30" in msg and "Stop-loss: $100.00 (-23.1%)" in msg and "Hold until the SELL alert" in msg


def test_meme_alerts_stay_off_when_the_model_has_not_passed(tmp_path, capsys):
    import pickle
    from bot.meme_model import alert
    path = tmp_path / "m.pkl"
    with open(path, "wb") as fh:
        pickle.dump({"model": None, "meta": {"passed": False}}, fh)
    import bot.meme_model as mm
    old = mm.MODEL_PATH
    try:
        mm.load.__defaults__ = (str(path),)
        alert(str(tmp_path / "l.db"), target=None, hours=0.01)
    finally:
        mm.load.__defaults__ = (old,)
    assert "Alerts are OFF" in capsys.readouterr().out


def test_survivor_scan_buys_only_live_believable_coins(tmp_path, monkeypatch):
    import time as _t
    import bot.survivors as sv
    from bot.launch_watch import connect
    db = connect(str(tmp_path / "l.db"))
    now = _t.time()
    for tok in ("LIVE", "DEAD", "FAKE"):
        db.execute("insert into coins values (?,?,?,?,?,?,?,?,?)", (tok, "p", tok, "pump-fun", now - 7200, now - 7000, 0, 0, 0))
    pair = lambda tok, vol, mcap: {"baseToken": {"address": tok}, "priceUsd": "1", "liquidity": {"usd": 20000}, "marketCap": mcap,
                                   "volume": {"h1": vol}, "priceChange": {"h1": 5, "h6": 10}, "txns": {"h1": {"buys": 9, "sells": 3}}}
    monkeypatch.setattr(sv, "_pairs", lambda toks: {"LIVE": pair("LIVE", 5000, 100000), "DEAD": pair("DEAD", 10, 100000),
                                                    "FAKE": pair("FAKE", 5000, 9e9)})
    assert sv.scan(db) == 1
    row = db.execute("select token, uptrend from survivor_buys").fetchall()
    assert row == [("LIVE", 1)]


def test_launch_report_counts_rigged_billion_dollar_prices_as_total_loss(tmp_path):
    from bot.launch_watch import connect, outcomes
    path = str(tmp_path / "l.db"); db = connect(path)
    db.execute("insert into coins values ('N','p','NEX','pumpswap',0,60,13000,1,0)")
    db.execute("insert into checks values ('N','0m',60,61,0.00001,13000,25000,0)")
    db.execute("insert into checks values ('N','1h',3660,3661,22.7,2.27e10,156000,0)")  # 'worth' $22.7 billion an hour later
    db.commit()
    assert outcomes(path, round_trip_cost=0.0).ret.iloc[0] == -1.0


def test_overnight_holds_only_between_evening_and_morning():
    from bot.strategies import Overnight
    df = frame(np.linspace(100, 110, 72))  # 3 days of hourly candles from midnight UTC
    sig = Overnight(buy_hour=1, sell_hour=13).signals(df)
    held_hours = sorted(set((df.index[sig.to_numpy() == 1] + pd.Timedelta(hours=1)).hour))
    assert held_hours == list(range(1, 13))
    res = run_backtest(df, Overnight(1, 13), cfg())
    assert all(t.exit_time.hour == 13 for t in res.trades if t.reason == "signal")


def test_overnight_trend_filter_skips_falling_nights():
    from bot.strategies import Overnight
    falling = frame(np.linspace(200, 100, 24 * 6))
    assert Overnight(1, 13, trend=24).signals(falling).iloc[48:].sum() == 0


def test_onchain_market_names_are_recognised():
    from bot.signals import display_name, is_crypto, is_onchain
    assert is_onchain("sol:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263")
    assert is_onchain("base:0xabc") and is_onchain("bsc:0xabc")
    assert not is_onchain("BTC-USD") and not is_onchain("SPY") and is_crypto("BTC-USD")
    assert display_name("sol:DezXAZ8z7Pnrn").startswith("sol:DezXAZ")


def test_alerts_runs_every_saved_list_with_its_own_strategy(tmp_path, monkeypatch):
    import bot.signals as sg
    (tmp_path / "w1.txt").write_text("AAA  # comment\n# skip\n")
    (tmp_path / "w2.txt").write_text("BBB\n")
    (tmp_path / "t.yaml").write_text("timeframe: 1d\nstrategy: trend\nstrategy_params: {period: 50, band: 0.0}\n")
    (tmp_path / "m.yaml").write_text("timeframe: 1d\nstrategy: breakout\nstrategy_params: {entry: 20, exit: 10, trend: 0}\n")
    (tmp_path / "alerts.yaml").write_text(
        f"notify: ntfy:x\nlists:\n  - {{name: Main, config: {tmp_path}/t.yaml, watchlist: {tmp_path}/w1.txt}}\n"
        f"  - {{name: Memes, config: {tmp_path}/m.yaml, watchlist: {tmp_path}/w2.txt, stake: 30}}\n"
        f"  - {{name: Off, config: {tmp_path}/m.yaml, watchlist: {tmp_path}/w2.txt, enabled: false}}\n")
    seen = []
    monkeypatch.setattr(sg, "check", lambda cfg, markets, state, topic, stake, practice=False, account=None, quiet=False: seen.append((cfg.strategy, markets, stake)) or [])
    monkeypatch.chdir(tmp_path)
    sg.run_alerts(str(tmp_path / "alerts.yaml"), once=True)
    assert seen == [("trend", ["AAA"], None), ("breakout", ["BBB"], 30)]


def test_news_ideas_filter_match_and_never_repeat(tmp_path, monkeypatch):
    import bot.news_ideas as ni
    good = {"chain": "solana", "address": "AAA", "symbol": "MUSETTI", "name": "Musetti", "age_h": 10, "liq": 50_000,
            "vol24": 200_000, "mcap": 500_000, "url": ""}
    thin = {**good, "address": "BBB", "liq": 1_000}               # almost no money in the pool
    old = {**good, "address": "CCC", "age_h": 2000}                # not riding today's news
    unrelated = {**good, "address": "DDD", "symbol": "FROGZ", "name": "Frogz"}
    copy = {**good, "address": "EEE", "symbol": "MUSETTI", "name": "Musetti Inc."}
    monkeypatch.setattr(ni, "candidates", lambda: [good, thin, old, unrelated, copy])
    monkeypatch.setattr(ni, "current_topics", lambda: {"musetti": "Musetti stuns Alcaraz in Paris"})
    sent = []
    monkeypatch.setattr("bot.signals.notify", lambda t, title, msg, buy: sent.append((title, msg)))
    state = str(tmp_path / "s.json")
    ideas = ni.run("ntfy:x", state)
    assert [i["address"] for i in ideas] == ["AAA"]                 # the company copycat is left out
    assert len(sent) == 1 and "sol:AAA" in sent[0][1] and "Not a buy signal" in sent[0][1]
    assert ni.run("ntfy:x", state) and len(sent) == 1               # same coin again: no repeat alert


def test_news_ideas_leave_out_big_coin_impostors(monkeypatch):
    import bot.news_ideas as ni
    fake = {"chain": "solana", "address": "F", "symbol": "Bitcoin", "name": "Bitcoin", "age_h": 45, "liq": 30_000,
            "vol24": 700_000, "mcap": 84_000, "url": ""}
    assert ni.find_ideas([fake], {"bitcoin": "bitcoin price"}) == []


def _chart_settings():
    return {"lists": [{"name": "Main", "config": "config.trend.yaml", "watchlist": "w"},
                      {"name": "Memes", "config": "config.memes.yaml", "watchlist": "w", "stake": 30}]}


def test_chart_check_verdicts(monkeypatch):
    import bot.chart_check as cc
    rising = frame(list(np.full(40, 100.0)) + [130, 131])            # fresh 20-day breakout today
    falling = frame(np.linspace(100, 60, 60))
    young = frame(np.linspace(1, 2, 8))
    old_coin = {"market": "sol:AAA", "kind": "meme_coin", "liquidity": 90_000, "age_days": 60}
    monkeypatch.setattr(cc, "fetch_candles", lambda m, tf: rising)
    v = cc.verdict(old_coin, _chart_settings())
    assert v["decision"] == "BUY" and v["stake"] == 30 and v["stop"] < v["price"]
    monkeypatch.setattr(cc, "fetch_candles", lambda m, tf: falling)
    w = cc.verdict(old_coin, _chart_settings())
    assert w["decision"] == "WAIT" and w["trigger"] > w["price"]
    monkeypatch.setattr(cc, "fetch_candles", lambda m, tf: young)
    short = cc.verdict(old_coin, _chart_settings())                                  # too little daily history:
    assert short["young"] and short["decision"] == "WAIT"                           # 5-minute rule, needs more candles
    monkeypatch.setattr(cc, "fetch_candles", lambda m, tf: rising)
    thin = {**old_coin, "liquidity": 3_000}
    assert cc.verdict(thin, _chart_settings())["decision"] == "AVOID"                # red flag: tiny pool


def test_chart_check_uses_the_live_price_not_just_yesterdays_close(monkeypatch):
    import bot.chart_check as cc
    rising = frame(list(np.full(40, 100.0)) + [130, 131])            # fresh breakout, stop near 100
    coin = {"market": "sol:AAA", "kind": "meme_coin", "liquidity": 90_000, "age_days": 60}
    monkeypatch.setattr(cc, "fetch_candles", lambda m, tf: rising if tf == "1d" else frame([90.0]))
    v = cc.verdict(coin, _chart_settings())
    assert v["decision"] == "WAIT" and v["price"] == 90.0 and "trend is breaking today" in v["why"]


def test_chart_check_waits_on_a_coin_with_no_full_day_of_history(monkeypatch):
    import bot.chart_check as cc
    monkeypatch.setattr(cc, "fetch_candles", lambda m, tf: frame([1.0]).iloc[:0])
    settings = {"lists": [{"config": "config.memes.yaml", "stake": 30}]}
    v = cc.verdict({"market": "bsc:0xabc", "kind": "meme_coin", "liquidity": 100_000, "age_days": 0.1}, settings)
    assert v["decision"] == "WAIT" and v["young"] and "five-minute candles" in v["why"]


def test_chart_check_uses_the_dip_bounce_rule_for_hours_old_coins(monkeypatch):
    import bot.chart_check as cc
    settings = {"lists": [{"config": "config.memes.yaml", "stake": 30}]}
    coin = {"market": "sol:abc", "kind": "meme_coin", "liquidity": 100_000, "age_days": 0.3}
    calm = list(1 + 0.01 * np.sin(np.arange(40)))
    monkeypatch.setattr(cc, "fetch_candles", lambda m, tf: frame(calm + [0.8]))  # a sharp dip on the last candle
    v = cc.verdict(coin, settings)
    assert v["decision"] == "BUY" and v["young"] and v["stake"] == 30
    assert abs(v["stop"] - 0.8 * 0.8) < 1e-9 and v["target"] > 0.8  # 20% stop, sells back at the average
    monkeypatch.setattr(cc, "fetch_candles", lambda m, tf: frame(calm))
    assert cc.verdict(coin, settings)["decision"] == "WAIT"
    assert cc.verdict({**coin, "liquidity": 5_000}, settings)["decision"] == "AVOID"
    assert cc.verdict({**coin, "age_days": 0.01}, settings)["decision"] == "AVOID"  # under an hour old


def test_chart_check_picks_the_coin_matching_the_screenshot_value(monkeypatch):
    import bot.chart_check as cc
    pair = lambda addr, cap, liq: {"chainId": "bsc", "baseToken": {"address": addr, "symbol": "GANG", "name": "Gang"},
                                   "marketCap": cap, "liquidity": {"usd": liq}, "pairCreatedAt": 0, "url": ""}
    monkeypatch.setattr(cc, "_dex_pairs", lambda q: [pair("0xBIG", 90_000_000, 5_000_000), pair("0xREAL", 2_100_000, 200_000),
                                                     pair("0xTINY", 4_000, 900)])
    info = {"kind": "meme_coin", "name": "Gang", "ticker": "", "chain": "bsc", "market_cap_usd": 2_080_000, "contract_address": ""}
    coin = cc.resolve(info)
    assert coin["market"] == "bsc:0xREAL" and not coin["uncertain"]


def test_learning_replays_trades_with_features_and_results():
    from bot import learn
    cfg = Config(strategy="breakout", strategy_params={"entry": 20, "exit": 10, "trend": 0}, timeframe="1d", fee_pct=0.006)
    prices = np.concatenate([np.linspace(100, 160, 80), np.linspace(160, 110, 40), np.linspace(110, 190, 80)])
    rows = learn.replay(frame(prices), cfg, "test")
    assert rows and all(set(learn.FEATURES) <= set(r) for r in rows)
    assert all(abs(r["ret"]) < 1 for r in rows)


def test_learning_model_filters_alerts_only_when_switched_on(tmp_path, monkeypatch):
    import json
    import bot.learn as learn
    import bot.signals as sg
    monkeypatch.setattr(learn, "MODELS", tmp_path)
    n = len(learn.FEATURES)
    report = {"exam_trades": 500, "every_signal": {"trades": 500, "win_rate": 0.3, "avg": 0.01},
              "approved": {"trades": 150, "win_rate": 0.4, "avg": 0.03, "sure": 0.9}, "learned": []}
    model = {"strategy": "trend", "features": learn.FEATURES, "enabled": True, "threshold": 0.99, "report": report,
             "model": {"mean": [0.0] * n, "scale": [1.0] * n, "coef": [0.0] * n, "intercept": 0.0}}
    (tmp_path / "trend.json").write_text(json.dumps(model))
    up = frame(np.linspace(100, 200, 260))
    down = frame(list(np.linspace(100, 200, 230)) + list(np.linspace(200, 120, 30)))
    a = learn.assess("trend", up)
    assert a["p"] == 0.5 and not a["approve"] and "SKIP" in learn.describe(a)
    sent = []
    monkeypatch.setattr(sg, "notify", lambda topic, title, msg, buy: sent.append((title, msg)))
    cfg = Config(strategy="trend", strategy_params={"period": 200, "band": 0.02}, timeframe="1h")
    acct = sg.PracticeAccount(str(tmp_path / "acct.json"), cash=80, per_trade=10, fee=0.0)
    for df in (down, up):
        monkeypatch.setattr(sg, "fetch_candles", lambda m, tf, df=df: df)
        sg.check(cfg, ["TEST"], str(tmp_path / "s.json"), topic="t", account=acct)
    title, msg = sent[-1]
    assert title.startswith("LOW ODDS BUY") and "skipped it" in msg and not acct.positions
    model["enabled"] = False
    (tmp_path / "trend.json").write_text(json.dumps(model))
    assert learn.assess("trend", up)["approve"] and "still studying" in learn.describe(learn.assess("trend", up))


def test_tuning_adopts_new_settings_only_when_they_win_the_exam(tmp_path, monkeypatch):
    import json
    import bot.learn as learn
    monkeypatch.setattr(learn, "MODELS", tmp_path)
    monkeypatch.setattr(learn, "GRIDS", {"breakout": {"entry": [20, 30], "exit": [10]}})
    rng = np.random.default_rng(1)
    hist = [(f"m{i}", frame(100 * np.exp(np.cumsum(rng.normal(0.001, 0.03, 900))))) for i in range(12)]
    t = learn.tune("breakout", hist)
    saved = json.loads((tmp_path / "breakout.params.json").read_text())
    assert saved["params"]["entry"] in (20, 30) and saved["params"]["exit"] == 10 and "reason" in saved
    if not t["changed"]:
        assert saved["params"]["entry"] == 20      # kept the config's own settings
    # Whatever it adopted is what the live alerts use.
    saved["params"] = {"entry": 30, "exit": 10}
    (tmp_path / "breakout.params.json").write_text(json.dumps(saved))
    cfg = Config(strategy="breakout", strategy_params={"entry": 20, "exit": 10, "trend": 0})
    assert learn.apply(cfg).strategy_params == {"entry": 30, "exit": 10, "trend": 0}


class FakeCoinbase:
    """A pretend Coinbase account for the auto-trader tests."""

    def __init__(self, usd=200.0, coins=None, can_transfer=False):
        self.prices = {"BTC/USD": 100.0, "ETH/USD": 10.0}
        self.free = {"USD": usd, **(coins or {})}
        self.can_transfer, self.orders = can_transfer, {}

    def v3PrivateGetBrokerageKeyPermissions(self):
        return {"can_view": True, "can_trade": True, "can_transfer": self.can_transfer}

    def fetch_ticker(self, symbol):
        return {"last": self.prices[symbol]}

    def fetch_balance(self):
        return {"free": dict(self.free)}

    def amount_to_precision(self, symbol, amount):
        return f"{amount:.8f}"

    def create_market_buy_order_with_cost(self, symbol, cost):
        units = cost * 0.99 / self.prices[symbol]
        self.free["USD"] -= cost
        self.free[symbol.split("/")[0]] = self.free.get(symbol.split("/")[0], 0) + units
        return self._order(units, cost * 0.99, cost * 0.01)

    def create_market_sell_order(self, symbol, amount):
        coin = symbol.split("/")[0]
        self.free[coin] -= amount
        got = amount * self.prices[symbol]
        self.free["USD"] += got * 0.99
        return self._order(amount, got, got * 0.01)

    def _order(self, filled, cost, fee):
        oid = str(len(self.orders))
        self.orders[oid] = {"id": oid, "status": "closed", "filled": filled, "cost": cost, "fee": {"cost": fee}}
        return self.orders[oid]

    def fetch_order(self, oid, symbol):
        return self.orders[oid]


def _autotrade_setup(tmp_path, monkeypatch, mode="dry_run", **extra):
    from pathlib import Path
    import yaml
    import bot.autotrade as at
    monkeypatch.chdir(tmp_path)
    Path("config.trend.yaml").write_text(Path(__file__).parent.parent.joinpath("config.trend.yaml").read_text())
    Path("autotrade.yaml").write_text(yaml.safe_dump({"mode": mode, "strategy_config": "config.trend.yaml",
                                                      "markets": ["BTC-USD", "ETH-USD"], "budget": 100, "max_loss": 30, **extra}))
    monkeypatch.setattr(at.time, "sleep", lambda s: None)
    holds = {"BTC-USD": True, "ETH-USD": True}
    monkeypatch.setattr(at, "rule_says_hold", lambda cfg, m: holds[m])
    sent = []
    return at, holds, sent, (lambda title, msg, buy: sent.append(title))


def test_autotrade_follows_the_rule_within_budget_and_never_sells_your_own_coins(tmp_path, monkeypatch):
    at, holds, sent, tell = _autotrade_setup(tmp_path, monkeypatch, mode="live")
    ex = FakeCoinbase(usd=200.0, coins={"BTC": 5.0})        # you already own 5 BTC
    at.run(exchange=ex, tell=tell)
    assert ex.free["USD"] == 100.0                          # spent exactly the $100 budget, $50 per coin
    assert any(t.startswith("BOUGHT $50.00 of BTC-USD") for t in sent)
    at.run(exchange=ex, tell=tell)
    assert ex.free["USD"] == 100.0                          # already holding: no second buy
    holds["BTC-USD"] = False
    at.run(exchange=ex, tell=tell)
    assert abs(ex.free["BTC"] - 5.0) < 1e-9                 # sold only what the bot bought; your 5 BTC untouched
    assert any(t.startswith("SOLD BTC-USD") for t in sent)


def test_autotrade_kill_switch_sells_and_stops(tmp_path, monkeypatch):
    at, holds, sent, tell = _autotrade_setup(tmp_path, monkeypatch, mode="live")
    ex = FakeCoinbase()
    at.run(exchange=ex, tell=tell)
    ex.prices = {"BTC/USD": 40.0, "ETH/USD": 4.0}             # both down 60%: a $60 loss, over the $30 limit
    assert at.run(exchange=ex, tell=tell) == "Kill switch."
    assert ex.free.get("BTC", 0) < 1e-9 and ex.free.get("ETH", 0) < 1e-9
    assert "kill switch" in at.run(exchange=ex, tell=tell)


def test_autotrade_refuses_a_key_that_can_withdraw_and_stops_without_its_notes(tmp_path, monkeypatch):
    at, holds, sent, tell = _autotrade_setup(tmp_path, monkeypatch, mode="live")
    ex = FakeCoinbase(can_transfer=True)
    assert at.run(exchange=ex, tell=tell) == "Refused: key can transfer." and ex.free["USD"] == 200.0
    at, holds, sent, tell = _autotrade_setup(tmp_path, monkeypatch, mode="live", live_since="2026-11-06")
    ex = FakeCoinbase()
    assert at.run(exchange=ex, tell=tell) == "Stopped: ledger missing." and ex.free["USD"] == 200.0


def test_autotrade_dry_run_places_no_orders(tmp_path, monkeypatch):
    at, holds, sent, tell = _autotrade_setup(tmp_path, monkeypatch)
    ex = FakeCoinbase()
    status = at.run(exchange=ex, tell=tell)
    assert not ex.orders and ex.free["USD"] == 200.0
    assert sent[0].startswith("DRY RUN: Auto-trader connected") and any(t.startswith("DRY RUN: BOUGHT") for t in sent)
    assert status.startswith("DRY RUN:")


def _rss(*titles, outlet="Outlet"):
    return "<rss><channel>" + "".join(
        f"<item><title>{t} - {outlet}</title><source>{outlet}</source><pubDate>Fri, 15 Jan 2027 08:00:00 GMT</pubDate></item>"
        for t in titles) + "</channel></rss>"


def test_news_digest_sends_only_the_worst_headlines_worst_first():
    from bot import headlines
    now = 1_800_000_000.0
    feeds = {"Top": headlines.parse(_rss("Storm hits Florida coast overnight", "Senate passes budget bill",
                                         "Earthquake kills dozens in Turkey", "Stocks plunge as recession fears grow")),
             "World": headlines.parse(_rss("Russia launches missile attack on Kyiv, 12 killed")),
             "Tech": headlines.parse(_rss("Column | Missile attack on my ladder", "Apple unveils new chip")),
             "Crypto": headlines.parse(_rss("Turkey earthquake kills dozens, rescuers search rubble"))}
    for items in feeds.values():
        for i in items:
            i["published"] = now - 3600
    assert feeds["Top"][0]["title"] == "Storm hits Florida coast overnight" and feeds["Top"][0]["outlet"] == "Outlet"
    assert len(feeds["Tech"]) == 1                                   # the advice column is dropped
    chosen = headlines.pick(feeds, sent=[], most=5, now=now)
    titles = [c["title"] for c in chosen]
    assert titles == ["Russia launches missile attack on Kyiv, 12 killed", "Earthquake kills dozens in Turkey"]
    assert headlines.pick(feeds, sent=titles, most=5, now=now) == []                        # nothing sent twice


def test_red_alert_only_for_a_nuclear_weapon_actually_used():
    from bot import headlines
    for t in ["Russia launches nuclear strike on Ukraine", "Nuclear bomb dropped on city, officials say",
              "Nuclear explosion reported near Kyiv", "Nuke dropped from plane over port city"]:
        assert headlines.nuclear_used(t), t
    for t in ["Putin threatens nuclear strike", "Fears of nuclear war grow", "Could a nuclear attack happen?",
              "Iran nuclear talks resume", "North Korea conducts nuclear test", "US strikes Iran nuclear sites",
              "Drone hits Zaporizhzhia nuclear plant", "Hiroshima marks anniversary of atomic bomb",
              "Kremlin denies plans for nuclear strike",
              # the Nov 2026 false alarm (a commentator's claim, repeated by a dozen sites)
              "Tucker Carlson: Donald Trump pressured by Benjamin Netanyahu to launch nuclear strike on Iran",
              "Iran to be hit by nuclear bomb soon? US commentator makes big claim",
              "Trump is 'considering nuclear strike on Iran', former CIA agent claims",
              "Tucker Carlson Claims 'Desperate' Netanyahu Pushing US Toward Nuke Strike On Iran, Trump Hesitant",
              "\u201cWas That a Nuclear Bomb?\u201d russians React to Massive Explosion at Warehouse (Video)",
              "Kyiv, Moscow Citizens Receive Imminent Nuclear Strike Alerts After \u2018Hackers\u2019 Hit Civil Defence Apps"]:
        assert not headlines.nuclear_used(t), t
    assert headlines.nuclear_used("Ukraine says Russia struck Kyiv with nuclear missile")


def test_nuclear_alert_escalates_in_stages_by_outlets_and_major_services():
    from bot import headlines as h
    now = 1_800_000_000.0
    state = {}

    def feeds(*outlets):
        return {"Top": [{"title": "Russia launches nuclear strike on Kyiv", "outlet": o, "published": now - 60} for o in outlets]}
    stage = lambda alert: alert[0][0] if alert else None
    assert stage(h.nuke_alert(feeds("Daily Blog"), state, now)) == 1                 # 1 outlet: WARNING (unconfirmed)
    assert h.nuke_alert(feeds("Daily Blog"), state, now + 60) is None               # same stage: not sent twice
    assert stage(h.nuke_alert(feeds("Other Blog"), state, now + 120)) == 2          # 2 outlets: RED ALERT
    assert h.nuke_alert(feeds(*[f"Blog {i}" for i in range(6)]), state, now + 180) is None   # 8 small sites: stays RED
    assert stage(h.nuke_alert(feeds("Reuters", "BBC News"), state, now + 240)) == 3          # + 2 major: CONFIRMED
    alert = h.nuke_alert(feeds("AP News"), state, now + 300)                       # 3 major: BLACKOUT WARNING
    assert stage(alert) == 4
    title, msg = h.nuke_message(*alert)
    assert title == "⬛ BLACKOUT WARNING" and "charge your phone" in msg and "Reported by 11 outlets" in msg
    assert msg.index("(Reuters)") < msg.index("(Blog")                              # major services listed first
    later = now + 2 * 86400                                                          # a quiet day: stages reset
    again = {"Top": [{"title": "Russia launches nuclear strike on Kyiv", "outlet": "Daily Blog", "published": later - 60}]}
    assert stage(h.nuke_alert(again, state, later)) == 1



def _frame5(closes):
    df = frame(closes)
    df.index = pd.date_range("2026-01-05", periods=len(df), freq="5min", tz="UTC")
    return df


def test_rsi_scalp_sells_at_rsi_take_profit_or_stop():
    lead = [100.0, 100.3] * 15 + [99.0, 97.0]                 # wiggles, then a sharp dip (bought at 97)

    def entry(params, after):
        sig = build_strategy("rsi_scalp", params).signals(_frame5(lead + after))
        i = int(np.argmax(sig.to_numpy() == 1))
        return sig, i, (lead + after)[i]

    tp = {"period": 7, "low": 30, "high": 99, "tp": 0.02, "sl": 0.0}
    sig, i, px = entry(tp, [])
    assert i == len(lead) - 1 and px == 97.0
    sig, _, _ = entry(tp, [px * 1.01, px * 1.025])
    assert sig.iloc[-2] == 1 and sig.iloc[-1] == 0             # sold once it was up 2%+
    sl = {"period": 7, "low": 30, "high": 99, "tp": 0.0, "sl": 0.015}
    sig, i, px = entry(sl, [])
    sig, _, _ = entry(sl, [px * 0.98])
    assert sig.iloc[-1] == 0                                   # stop loss: down 1.5%+ from the buy
    sig, _, _ = entry({"period": 7, "low": 30, "high": 60}, list(np.linspace(97, 101, 8)))
    assert sig.iloc[-1] == 0                                   # RSI back above 60


def test_scalp_replay_charges_fees_and_closes_before_a_market_break():
    from bot import scalp_learn as sl
    p = {"period": 7, "low": 30, "high": 60, "tp": 0, "sl": 0}
    closes = [100.0, 100.3] * 15 + [99.0, 97.0, 94.0, 92.0] + list(np.linspace(92, 100, 8))
    trades = sl.replay(_frame5(closes), p, "5m", 0.006)
    no_fee = sl.replay(_frame5(closes), p, "5m", 0.0)
    assert len(trades) == 1 and no_fee[0][1] > 0
    assert abs((1 + trades[0][1]) - (1 + no_fee[0][1]) * 0.994 ** 2) < 1e-9   # fee on the buy and the sell
    df = _frame5([100.0, 100.3] * 15 + [99.0, 97.0, 94.0, 92.0] + [92.0] * 10)
    df.index = df.index[:34].append(df.index[34:] + pd.Timedelta(hours=17))   # overnight gap after the dip
    held = sl.replay(df, {**p, "high": 99}, "5m", 0.0)
    assert len(held) == 1 and held[0][0] < df.index[34]        # closed before the break, not held overnight


def test_scalp_learning_picks_settings_that_trade_often_enough(monkeypatch, tmp_path):
    from bot import scalp_learn as sl
    from bot.config import Config
    monkeypatch.setattr(sl, "GRID", {"period": [7], "low": [10, 35], "high": [55], "tp": [0.0], "sl": [0.0]})
    rng = np.random.default_rng(3)
    hist = {f"m{i}": _frame5(100 * np.exp(np.cumsum(rng.normal(0, 0.004, 7 * 288)))) for i in range(4)}
    slow = {"period": 7, "low": 10, "high": 55, "tp": 0.0, "sl": 0.0}
    r = sl.tune(list(hist), slow, "5m", 0.006, min_per_hour=1, hist=hist)
    assert r["timeframe"] == "5m" and r["history_days"] == 7 and r["exam_days"] == 2
    assert r["params"]["low"] == 35 and r["changed"] and "times a day" in r["reason"]
    assert "CHANGED to" in sl.learned_text(r)
    # maybe_learn saves it and uses it until it's time to learn again
    monkeypatch.setattr(sl, "tune", lambda *a, **k: {**r, "learned_at": 1e9})
    cfg = Config(strategy="rsi_scalp", timeframe="5m", strategy_params=slow)
    opts = {"file": str(tmp_path / "learned.json"), "every_hours": 3, "min_trades_per_hour": 1}
    params, just = sl.maybe_learn(cfg, list(hist), opts, 0.006, now=1e9)
    assert params["low"] == 35 and just
    params, just = sl.maybe_learn(cfg, list(hist), opts, 0.006, now=1e9 + 3600)
    assert params["low"] == 35 and just is None                  # not due yet: keeps what it learned
    calls = []
    monkeypatch.setattr(sl, "tune", lambda *a, **k: calls.append(a[2]) or {**r, "timeframe": "1h", "learned_at": 1e9})
    hourly = Config(strategy="rsi_scalp", timeframe="1h", strategy_params=slow)
    params, just = sl.maybe_learn(hourly, list(hist), opts, 0.006, now=1e9 + 3600)
    assert calls == ["1h"] and just                              # learned on 5m candles: relearns for 1h right away


def test_scalp_practice_is_quiet_per_trade_and_reports_hourly(tmp_path, monkeypatch):
    import bot.signals as sg
    from bot.config import Config
    sent = []
    monkeypatch.setattr(sg, "notify", lambda target, title, msg, buy, tag=None, priority=None: sent.append((title, msg, tag)))
    cfg = Config(strategy="rsi_scalp", timeframe="5m", strategy_params={"period": 7, "low": 30, "high": 60})
    acct = sg.PracticeAccount(str(tmp_path / "acct.json"), cash=8000, per_trade=800, fee=0.006)
    today = pd.Timestamp.now(tz="UTC").floor("5min")
    base = list(np.linspace(100, 101, 30))
    for closes in (base, base + list(np.linspace(100, 90, 12)), base + list(np.linspace(100, 90, 12)) + list(np.linspace(90, 99, 8))):
        df = _frame5(closes)
        df.index = pd.date_range(end=today, periods=len(df), freq="5min")
        monkeypatch.setattr(sg, "fetch_candles", lambda m, tf, df=df: df)
        sg.check(cfg, ["SOL-USD"], str(tmp_path / "s.json"), topic="t", practice=True, account=acct, quiet=True)
    assert not sent and [e["action"] for e in acct.events] == ["BUY", "SELL"]
    assert sg.send_report(acct, 60, "t", "my rule", None, 800, now=1e10) is None   # first time: just starts the clock
    acct.reported_at = acct.events[0]["t"] - 1
    title, msg = sg.send_report(acct, 60, "t", "my rule", None, 800, now=acct.events[0]["t"] + 3600)
    assert title.startswith("Scalp report") and "BUY SOL-USD $800" in msg and "SELL SOL-USD" in msg
    assert "Rule now: my rule" in msg and sent[-1][2] == "bar_chart"
    acct.save()
    again = sg.PracticeAccount(str(tmp_path / "acct.json"))
    assert len(again.events) == 2 and again.reported_at == acct.reported_at
    assert sg.send_report(again, 60, "t", "my rule", None, 800, now=again.reported_at + 7200) is None   # nothing new


def _solbot_fakes(monkeypatch, tmp_path, price):
    """A pretend market for the Solana bot: one coin, a price we control, Jupiter quotes at that price minus 1%."""
    from bot import solbot as sb
    monkeypatch.chdir(tmp_path)
    mint = "COIN111"
    (tmp_path / "young.txt").write_text(f"sol:{mint}   # COIN\n")
    sig = {"in": False, "fresh_buy": None, "name": "COIN", "candle_price": price[0]}
    monkeypatch.setattr(sb, "signal", lambda market, cfg, *a: dict(sig))
    monkeypatch.setattr(sb, "prices", lambda mints: {m: {"usdPrice": price[0], "decimals": 6} for m in mints})
    monkeypatch.setattr(sb, "dex_info", lambda mints: {m: {"liq": 1e6, "vol24": 1e6, "h6": 1, "h24": 1, "mcap": 1e6,
                                                           "name": m, "symbol": m, "age_h": 50} for m in mints})
    monkeypatch.setattr(sb, "find_coins", lambda settings, exclude, n: [])
    monkeypatch.setattr(sb, "safety_check", lambda mint, *a: (True, "passed the rug check"))
    import bot.solbot_learn as sl_

    def no_history(market):
        raise ValueError("no network in tests")
    monkeypatch.setattr(sl_, "coin_history", no_history)

    def order(i, o, raw, taker=None):
        usd_in = raw / 1e6 * (1 if i == sb.USDC else price[0])
        out = usd_in * 0.99 / (1 if o == sb.USDC else price[0])
        return {"inAmount": str(raw), "outAmount": str(int(out * 1e6)), "inUsdValue": usd_in, "outUsdValue": usd_in * 0.99,
                "requestId": "r", "transaction": None}
    monkeypatch.setattr(sb, "order", order)
    sent = []
    root = Path(__file__).parent.parent
    settings = {"mode": "dry_run", "tiers": [{"below": 100, "per_trade": 30}, {"below": 200, "per_trade": 50}, {"per_trade": 100}],
                "pause_at": [100, 200], "stop_loss": 0.2, "stop_below": 10, "stop_drawdown": 0.5, "max_cost": 0.03,
                "start_cash": 30, "watchlist": str(tmp_path / "young.txt"), "strategy_config": str(root / "config.young.yaml"),
                "stock_strategy_config": str(root / "config.stockdip.yaml"), "learn": False}
    return sb, mint, sig, settings, (lambda t, m: sent.append((t, m))), sent


def test_solbot_dry_run_buys_fresh_dips_sells_at_the_average_and_never_rebuys_the_same_signal(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    sb.step(settings, tell)
    assert sent[0][0].startswith("DRY RUN: Solana bot connected")
    sig.update({"in": True, "fresh_buy": "2026-11-03 10:00"})
    sb.step(settings, tell)
    assert sent[-1][0] == "DRY RUN: BOUGHT $30.00 of COIN"
    state = json.loads(Path("solbot_state_dry_run.json").read_text())
    assert state["paper_cash"] == 0 and abs(state["positions"][mint]["cost"] - 30) < 1e-9
    n = len(sent)
    sb.step(settings, tell)                                     # same signal: no second buy
    assert len(sent) == n
    price[0] = 1.10
    sig.update({"in": False, "fresh_buy": None})
    status = sb.step(settings, tell)
    assert sent[-1][0].startswith("DRY RUN: SOLD COIN for $32.") and "holding nothing" in status
    state = json.loads(Path("solbot_state_dry_run.json").read_text())
    assert 32 < state["paper_cash"] < 33 and not state["positions"]


def test_solbot_trade_size_grows_with_the_account():
    from bot import solbot as sb
    tiers = {"tiers": [{"below": 100, "per_trade": 30}, {"below": 200, "per_trade": 50}, {"below": 250, "per_trade": 75},
                       {"per_trade": 100}]}
    assert [sb.trade_size(tiers, v) for v in (30, 99.9, 100, 199, 200, 249, 250, 900)] == [30, 30, 50, 50, 75, 75, 100, 100]
    assert sb.trade_size({"per_trade": 20}, 500) == 20


def test_solbot_stop_loss_loss_limit_and_drawdown(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    sig.update({"in": True, "fresh_buy": "t1"})
    sb.step(settings, tell)
    price[0] = 0.75                                             # down 25%: the 20% stop-loss sells it
    sb.step(settings, tell)
    assert any(t.startswith("DRY RUN: SOLD") and "Stop-loss" in m for t, m in sent)
    sig.update({"fresh_buy": "t2"})                             # a new dip: buys again with what's left
    sb.step(settings, tell)
    price[0] = 0.30                                             # account falls below $10: sell all and stop
    status = sb.step(settings, tell)
    assert status.startswith("Stopped") and sent[-1][0] == "DRY RUN: Solana bot STOPPED: loss limit"
    assert sb.step(settings, tell).startswith("Dry run stopped")
    # Big drop from its best: stops even above $10
    Path("solbot_state_dry_run.json").unlink()
    price[0] = 1.0
    sig.update({"fresh_buy": "t3"})
    sb.step({**settings, "start_cash": 60}, tell)              # $30 in COIN + $30 cash
    price[0] = 1.25
    sb.step({**settings, "start_cash": 60}, tell)              # best: about $67
    price[0] = 0.85
    sig.update({"in": True, "fresh_buy": "t3"})
    sb.step({**settings, "start_cash": 60, "stop_loss": 0.9, "stop_drawdown": 0.1}, tell)
    assert sent[-1][0] == "DRY RUN: Solana bot STOPPED: big drop"


def test_solbot_pauses_at_each_checkpoint_once_then_trades_bigger(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    sb.step({**settings, "start_cash": 90}, tell)
    sig.update({"in": True, "fresh_buy": "t1"})
    sb.step({**settings, "start_cash": 90}, tell)              # $30 in COIN, $60 cash
    price[0] = 1.5                                              # account about $104: first checkpoint
    status = sb.step({**settings, "start_cash": 90}, tell)
    assert status.startswith("Stopped") and sent[-1][0].startswith("DRY RUN: Solana bot PAUSED at $100")
    assert "Next: $50.00 a trade" in sent[-1][1]
    state = json.loads(Path("solbot_state_dry_run.json").read_text())
    assert not state["positions"] and state["paper_cash"] > 100
    state.pop("stopped")                                        # you say "continue"
    Path("solbot_state_dry_run.json").write_text(json.dumps(state))
    sig.update({"in": True, "fresh_buy": "t2"})
    status = sb.step({**settings, "start_cash": 90}, tell)     # no second pause at $100; trades $50 now
    assert not status.startswith("Stopped") and any(t == "DRY RUN: BOUGHT $50.00 of COIN" for t, _ in sent)


def test_solbot_drops_dying_coins_and_adds_new_ones_like_nio(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    (tmp_path / "young.txt").write_text(f"# my list\nsol:{mint}   # COIN\nsol:DEAD222   # Halloween\n")
    monkeypatch.setattr(sb, "dex_info", lambda mints: {m: {"liq": 2000 if m == "DEAD222" else 1e6, "vol24": 1e6, "h6": 1,
                                                           "h24": 1, "mcap": 1e6, "name": m, "symbol": m, "age_h": 50} for m in mints})
    found = {"address": "NEW333", "name": "Newcoin", "symbol": "NEW", "age_h": 72, "liq": 90_000, "vol24": 600_000, "h24": 40}
    monkeypatch.setattr(sb, "find_coins", lambda settings, exclude, n: [found] if "NEW333" not in exclude and n > 0 else [])
    sb.step(settings, tell)
    lines = (tmp_path / "young.txt").read_text()
    assert "DEAD222" not in lines and f"sol:{mint}" in lines and "sol:NEW333   # Newcoin (NEW), found by the Solana bot" in lines
    assert "# my list" in lines
    assert any("dropped" in t for t, _ in sent) and any("now watching Newcoin" in t for t, _ in sent)
    n = len(sent)
    sb.step(settings, tell)                                     # not time to scan again yet
    assert len(sent) == n


def test_solbot_trades_xstocks_only_in_market_hours_and_at_a_fair_price(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    (tmp_path / "young.txt").write_text("")
    now = 1_800_000_000.0
    monkeypatch.setattr(sb, "xstocks", lambda state, t: [("NVDA", "XsNVDA")])
    quote = {"price": 1.0, "start": now - 3600, "end": now + 3600}
    monkeypatch.setattr(sb, "stock_quote", lambda t: dict(quote))
    monkeypatch.setattr(sb, "stock_signal", lambda t, cfg: {"in": True, "fresh_buy": "2026-11-02", "name": "NVDA (xStock)", "day": "2026-11-02"})
    st = {**settings, "stocks": True}
    quote["price"] = 1.05                                       # xStock 5% below the real stock: wait
    sb.step(st, tell, now=now)
    assert not any(t.startswith("DRY RUN: BOUGHT") for t, _ in sent)
    quote.update({"price": 1.0, "start": now + 600})            # market not open yet
    sb.step(st, tell, now=now + 1)
    assert not any(t.startswith("DRY RUN: BOUGHT") for t, _ in sent)
    quote["start"] = now - 3600
    sb.step(st, tell, now=now + 2)
    assert any(t == "DRY RUN: BOUGHT $30.00 of NVDA (xStock)" for t, _ in sent)


def test_solbot_skips_expensive_swaps_and_live_stop_writes_the_stop_file(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    sig.update({"in": True, "fresh_buy": "t1"})
    sb.step({**settings, "max_cost": 0.005}, tell)              # 1% cost > 0.5% limit
    assert sent[-1][0] == "DRY RUN: Solana bot: didn't buy COIN" and "skipped" in sent[-1][1]

    class FakeLive:
        live, address = True, "WALLET"
        def __init__(self): self.usdc, self.coin = 5.0, 0
        def refresh(self): pass
        def cash(self): return self.usdc
        def sol(self): return 0.05
        def held_raw(self, m): return self.coin
        def swap(self, i, o, raw, max_cost=None): raise AssertionError("nothing to trade")
    status = sb.step({**settings, "mode": "live"}, tell, wallet=FakeLive())
    assert status.startswith("Stopped") and json.loads(Path(sb.STOP_FILE).read_text())["account"] == 5.0
    assert sb.step({**settings, "mode": "live"}, tell, wallet=FakeLive()).startswith("Stopped")
    assert sb.step({**settings, "mode": "off"}, tell).startswith("Off")


def test_solbot_signs_only_its_own_slot_and_refuses_someone_elses_swap():
    import base64
    from solders.hash import Hash
    from solders.keypair import Keypair
    from solders.message import MessageV0
    from solders.signature import Signature
    from solders.transaction import VersionedTransaction
    from bot import solbot as sb
    kp = Keypair()
    msg = MessageV0.try_compile(kp.pubkey(), [], [], Hash.default())
    unsigned = base64.b64encode(bytes(VersionedTransaction.populate(msg, [Signature.default()]))).decode()
    signed = VersionedTransaction.from_bytes(base64.b64decode(sb.sign(unsigned, kp)))
    assert signed.verify_with_results() == [True]
    with pytest.raises(sb.TradeError):
        sb.sign(unsigned, Keypair())


def test_solbot_notices_when_the_price_feed_hasnt_got_the_newest_candle(tmp_path, monkeypatch):
    import pandas as pd
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    now = 1_800_000_130.0                                       # 2:10 into a 5-minute candle
    closed = pd.Timestamp(now - now % 300 - 300, unit="s", tz="UTC")
    sig["last"] = closed - pd.Timedelta(minutes=5)              # the feed still ends one candle early
    sb.step(settings, tell, now=now)
    assert sb.stale == [f"sol:{mint}"]
    sig["last"] = closed                                        # now it has it
    sb.step(settings, tell, now=now + 30)
    assert sb.stale == []
    sig["last"] = closed - pd.Timedelta(hours=20)               # a coin nobody trades anymore: don't keep waiting
    sb.step(settings, tell, now=now + 60)
    assert sb.stale == []


def _fake_trades(monkeypatch, by_width):
    """Make the learner's replay return set trades per setting: width -> (study results, exam results)."""
    from bot import solbot_learn as sl
    t0 = pd.Timestamp("2026-10-01", tz="UTC")

    def replay(df, params, fee, stop_loss=0.2):
        study, exam = by_width[params["width"]]
        return [(t0 + pd.Timedelta(hours=i), r) for i, r in enumerate(study)] + \
               [(t0 + pd.Timedelta(days=30, hours=i), r) for i, r in enumerate(exam)]
    monkeypatch.setattr(sl, "replay", replay)
    monkeypatch.setattr(sl, "GRIDS", {"coin": {"period": [20], "width": [2.0, 3.0]}})
    monkeypatch.setattr(sl, "MIN_EXAM_TRADES", {"coin": 10})
    return sl


def test_solbot_learning_adopts_a_setting_only_if_it_wins_on_unseen_trades(monkeypatch):
    rng = np.random.default_rng(0)
    sl = _fake_trades(monkeypatch, {2.0: (list(rng.normal(-0.01, 0.02, 70)), list(rng.normal(-0.01, 0.02, 30))),
                                    3.0: (list(rng.normal(0.02, 0.02, 70)), list(rng.normal(0.02, 0.02, 30)))})
    r = sl.tune("coin", {"m": None}, {"period": 20, "width": 2.0})
    assert r["changed"] and r["params"] == {"period": 20, "width": 3.0} and r["exam_best"]["avg"] > 0
    # studied better, but worse on the newest trades: keeps the current setting
    sl = _fake_trades(monkeypatch, {2.0: (list(rng.normal(-0.01, 0.02, 70)), list(rng.normal(0.02, 0.02, 30))),
                                    3.0: (list(rng.normal(0.02, 0.02, 70)), list(rng.normal(-0.01, 0.02, 30)))})
    r = sl.tune("coin", {"m": None}, {"period": 20, "width": 2.0})
    assert not r["changed"] and r["params"]["width"] == 2.0 and "did not beat" in r["reason"]


def test_solbot_learning_saves_tells_you_and_waits_a_day(tmp_path, monkeypatch):
    rng = np.random.default_rng(1)
    sl = _fake_trades(monkeypatch, {2.0: (list(rng.normal(-0.01, 0.02, 70)), list(rng.normal(-0.01, 0.02, 30))),
                                    3.0: (list(rng.normal(0.02, 0.02, 70)), list(rng.normal(0.02, 0.02, 30)))})
    monkeypatch.setattr(sl, "MODELS", tmp_path)
    told = []
    hist = lambda m: pd.DataFrame({"close": np.ones(100), "low": np.ones(100)})
    r = sl.maybe_learn("coin", ["sol:A"], 24, 0.2, lambda t, m: told.append((t, m)), now=1e9, history=hist)
    assert r["changed"] and sl.current("coin") == {"period": 20, "width": 3.0}
    assert told and "new settings for young coins" in told[0][0] and "was: buy when the price drops 2x" in told[0][1]
    assert sl.maybe_learn("coin", ["sol:A"], 24, 0.2, lambda t, m: told.append((t, m)), now=1e9 + 3600, history=hist) is None
    from bot import learn
    from bot.config import Config
    cfg = learn.apply(Config(strategy="bollinger", timeframe="5m", strategy_params={"period": 20, "width": 2.0}))
    assert cfg.strategy_params["width"] == 3.0                  # the young-coin alerts follow what it learned


def test_solbot_benches_a_coin_after_three_losses_in_a_row(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    for k in range(3):
        price[0] = 1.0
        sig.update({"in": True, "fresh_buy": f"t{k}"})
        sb.step(settings, tell)
        price[0] = 0.98                                         # small loss, back at the average
        sig.update({"in": False, "fresh_buy": None})
        sb.step(settings, tell)
    assert f"sol:{mint}" not in (tmp_path / "young.txt").read_text()
    assert any(t == "DRY RUN: Solana bot: benched COIN111" or t.startswith("DRY RUN: Solana bot: benched") for t, _ in sent)


def test_solbot_checks_the_wallet_key_and_says_what_is_wrong_without_showing_it(tmp_path, monkeypatch):
    from solders.keypair import Keypair
    from bot import solbot as sb
    kp = Keypair()
    told, state = [], {}
    monkeypatch.setattr(sb, "balances", lambda a: {sb.USDC: {"uiAmount": 30.0}, "SOL": {"uiAmount": 0.03}})
    tell = lambda t, m: told.append((t, m))
    monkeypatch.setenv("SOLANA_BOT_KEY", f"  '{str(kp)}'\n")    # quotes and spaces around it are fine
    assert sb.check_key(state, 1e9, tell) == str(kp.pubkey())
    assert told[-1][0] == "✅ Solana bot: wallet key works" and str(kp.pubkey()) in told[-1][1] and "Ready" in told[-1][1]
    assert str(kp) not in told[-1][1]                           # never shows the key itself
    for bad, says in (("abandon " * 12, "12-word recovery phrase"), (str(kp.pubkey()), "wallet's address"),
                      ("x" * 88, "isn't a Solana private key")):
        monkeypatch.setenv("SOLANA_BOT_KEY", bad)
        sb.check_key(state, 2e9, tell)
        assert told[-1][0] == "❌ Solana bot: the wallet key didn't work" and says in told[-1][1]
    monkeypatch.delenv("SOLANA_BOT_KEY")
    assert sb.check_key(state, 3e9, tell) is None


def test_solbot_still_sells_a_coin_taken_off_the_list_but_never_buys_it_again(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    sig.update({"in": True, "fresh_buy": "t1"})
    sb.step(settings, tell)
    assert sent[-1][0] == "DRY RUN: BOUGHT $30.00 of COIN"
    (tmp_path / "young.txt").write_text("")                    # taken off the list while holding it
    sig.update({"in": True, "fresh_buy": "t2"})
    sb.step(settings, tell)
    assert sum(t.startswith("DRY RUN: BOUGHT") for t, _ in sent) == 1   # off the list: no new buys
    sig.update({"in": False, "fresh_buy": None})
    sb.step(settings, tell)
    assert sent[-1][0].startswith("DRY RUN: SOLD COIN")


def test_solbot_live_waits_for_the_deposit_and_only_trades_its_budget(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)

    class Wallet:
        live, address = True, "WALLET"
        def __init__(self, usdc): self.usdc, self.coin = usdc, 0
        def refresh(self): pass
        def cash(self): return self.usdc
        def sol(self): return 0.05
        def held_raw(self, m): return self.coin
        def swap(self, i, o, raw, max_cost=None):
            usd = raw / 1e6 if i == sb.USDC else raw / 1e6 * price[0]
            if i == sb.USDC:
                self.usdc -= usd
                self.coin += int(usd / price[0] * 1e6)
                return {"in": raw, "out": int(usd / price[0] * 1e6), "quoted_out": 0, "tx": "TX"}
            self.coin -= raw
            self.usdc += usd
            return {"in": raw, "out": int(usd * 1e6), "quoted_out": 0, "tx": "TX"}
    live = {**settings, "mode": "live", "budget": 30}
    status = sb.step(live, tell, wallet=Wallet(0.0))           # no deposit yet: waits, doesn't stop
    assert status.startswith("Waiting for USDC") and not Path(sb.STOP_FILE).exists()
    assert sent[-1][0] == "Solana bot is LIVE: waiting for your deposit"
    w = Wallet(500.0)                                           # a wallet with more money than the budget
    sig.update({"in": True, "fresh_buy": "t1"})
    sb.step(live, tell, wallet=w)
    assert "Its budget: $30.00 USDC" in next(m for t, m in sent if t == "Solana bot connected")
    assert any(t == "BOUGHT $30.00 of COIN" for t, _ in sent) and w.usdc == 470.0
    state = json.loads(Path("solbot_state_live.json").read_text())
    assert state["cash"] == 0.0                                 # its own $30 is in the trade; your other $470 is untouched
    sig.update({"in": True, "fresh_buy": "t2"})
    price[0] = 1.0
    n = sum(t.startswith("BOUGHT") for t, _ in sent)
    sb.step(live, tell, wallet=w)
    assert sum(t.startswith("BOUGHT") for t, _ in sent) == n    # no budget left: no second buy with your money


def test_strategy_review_keeps_a_working_strategy_switches_a_failing_one_or_sits_out(monkeypatch):
    from bot import solbot_strats as ss
    t0 = pd.Timestamp("2026-11-01", tz="UTC")
    df = pd.DataFrame({"close": np.ones(400), "low": np.ones(400)},
                      index=pd.date_range(t0, periods=400, freq="30min"))
    results = {}

    def replay(d, strategy, params, fee=0.01, stop_loss=0.2, max_drop=None):
        return results.get((strategy, params.get("width"), params.get("low")), [])
    monkeypatch.setattr(ss, "replay", replay)
    monkeypatch.setattr(ss, "CANDIDATES", [("dip bounce", "bollinger", {"period": [20], "width": [2.0, 1.5], "exit": [0.0]}),
                                           ("RSI dip", "rsi_scalp", {"period": [7], "low": [25], "high": [65], "tp": [0.0], "sl": [0.0]})])
    late = lambda n, r: [(df.index[-1] - pd.Timedelta(hours=i + 1), r) for i in range(n)]
    early = lambda n, r: [(df.index[0] + pd.Timedelta(hours=i), r) for i in range(n)]
    current = {"label": "dip bounce", "strategy": "bollinger", "params": {"period": 20, "width": 2.0, "exit": 0.0}}
    results[("bollinger", 2.0, None)] = early(8, 0.02) + late(10, 0.03)          # still winning lately
    assert ss.review(df, current, [])[0] == "keep"
    assert ss.review(df, current, [-0.05, -0.05, 0.02, -0.03, 0.01])[0] != "keep"   # but its own last trades lost: re-check
    results[("bollinger", 2.0, None)] = early(8, 0.02) + late(5, 0.03) + late(5, -0.04)   # 50% lately: stopped working
    results[("rsi_scalp", None, 25)] = early(8, 0.03) + late(6, 0.04)          # another strategy wins on both halves
    d, c, why = ss.review(df, current, [])
    assert d == "switch" and c["label"] == "RSI dip" and "stopped working" in why
    results[("rsi_scalp", None, 25)] = early(8, 0.03) + late(6, -0.04)
    d, c, why = ss.review(df, current, [])
    assert d == "sit out" and c is None and "81%+" in why


def test_solbot_trades_each_coin_with_its_strategy_and_sits_out_when_none_wins(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    import bot.solbot_learn as sl_
    import bot.solbot_strats as ss
    monkeypatch.setattr(sl_, "coin_history", lambda market: pd.DataFrame())
    used = []
    monkeypatch.setattr(sb, "signal", lambda market, cfg, *a: used.append((cfg.strategy, dict(cfg.strategy_params))) or dict(sig))
    rsi = {"label": "RSI dip", "strategy": "rsi_scalp", "params": {"period": 7, "low": 25, "high": 65, "tp": 0.0, "sl": 0.0},
           "exam": {"trades": 6, "won": 0.83, "avg": 0.04}}
    monkeypatch.setattr(ss, "review", lambda df, current, live, mwr=0.81, sl=0.2, **kw: ("switch", rsi, "dip bounce stopped working"))
    sig.update({"in": True, "fresh_buy": "t1"})
    sb.step(settings, tell)
    assert any(t == "DRY RUN: Solana bot: COIN111 switched to RSI dip" or "switched to RSI dip" in t for t, _ in sent)
    assert used[-1][0] == "rsi_scalp" and any(t.startswith("DRY RUN: BOUGHT") for t, _ in sent)
    state = json.loads(Path("solbot_state_dry_run.json").read_text())
    assert state["positions"][mint]["strategy"] == "rsi_scalp"                # its exit follows the strategy it was bought with
    # Nothing wins 81%+: sits out (no new buys), but still sells what it holds by its own rule
    monkeypatch.setattr(ss, "review", lambda df, current, live, mwr=0.81, sl=0.2, **kw: ("sit out", None, "nothing wins"))
    state["strats"][mint]["reviewed_at"] = 0
    Path("solbot_state_dry_run.json").write_text(json.dumps(state))
    sig.update({"in": False, "fresh_buy": None})
    sb.step(settings, tell)
    assert any("sitting out" in t for t, _ in sent) and any(t.startswith("DRY RUN: SOLD") for t, _ in sent)
    n = len(used)
    sig.update({"in": True, "fresh_buy": "t2"})
    sb.step(settings, tell)
    assert len(used) == n and sum(t.startswith("DRY RUN: BOUGHT") for t, _ in sent) == 1   # sitting out: not even checked


def test_solbot_never_benches_a_pinned_coin(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    for k in range(3):
        price[0] = 1.0
        sig.update({"in": True, "fresh_buy": f"t{k}"})
        sb.step({**settings, "bench_after_losses": 3, "pinned": [f"sol:{mint}"]}, tell)
        price[0] = 0.98
        sig.update({"in": False, "fresh_buy": None})
        sb.step({**settings, "bench_after_losses": 3, "pinned": [f"sol:{mint}"]}, tell)
    assert f"sol:{mint}" in (tmp_path / "young.txt").read_text() and not any("benched" in t for t, _ in sent)


def test_practice_account_takes_every_signal_with_the_live_strategies_and_reports_daily(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    live = {**settings, "mode": "live", "practice": {"enabled": True, "cash": 300, "per_trade": 30}}
    ps = sb.practice_settings(live)
    assert ps["mode"] == "practice" and ps["tiers"] == [{"per_trade": 30.0}] and not ps["pause_at"]
    assert sb.practice_settings({**live, "mode": "dry_run"}) is None
    rsi = {"label": "RSI dip", "strategy": "rsi_scalp", "params": {"period": 7, "low": 25, "high": 65, "tp": 0.0, "sl": 0.0}}
    Path("solbot_state_live.json").write_text(json.dumps({"strats": {mint: rsi}}))
    used = []
    monkeypatch.setattr(sb, "signal", lambda market, cfg, *a: used.append(cfg.strategy) or dict(sig))
    called = []
    monkeypatch.setattr(sb, "find_coins", lambda *a: called.append(1) or [])
    sig.update({"in": True, "fresh_buy": "t1"})
    sb.step(ps, tell)
    assert used == ["rsi_scalp"] and not called                        # live bot's strategy; never searches or edits the list
    price[0] = 1.05
    sig.update({"in": False, "fresh_buy": None})
    sb.step(ps, tell)
    state = json.loads(Path("solbot_state_practice.json").read_text())
    assert [t["action"] for t in state["trades"]] == ["BUY", "SELL"] and state["trades"][0]["usd"] == 30.0
    title, msg = sb.practice_report(state, state["trades"][-1]["t"] + 60, 24, {"cash": 26.73, "trades": []})
    assert title.startswith("📊 Daily report: practice 1-0") and "COIN: 1-0" in msg
    assert msg.startswith("REAL bot: 0 trades") and "$26.73" in msg
    # 3 pm in New York, once a day
    from datetime import datetime
    from zoneinfo import ZoneInfo
    mke = lambda d, h, m: datetime(2026, 11, d, h, m, tzinfo=ZoneInfo("America/Chicago")).timestamp()
    assert sb.report_due(mke(5, 14, 59), "15:00") is None                         # Thursday Nov 5, before 3 pm
    assert sb.report_due(mke(5, 15, 0), "15:00", days=["Thursday"]) == "2026-11-05"
    assert sb.report_due(mke(5, 18, 0), "15:00", last_day="2026-11-05", days=["Thursday"]) is None   # once
    assert sb.report_due(mke(4, 15, 30), "15:00", days=["Thursday"]) is None        # Wednesday: no report


def test_rug_check_blocks_printable_freezable_flagged_and_whale_coins(monkeypatch):
    from bot import solbot as sb
    report = {}

    class R:
        def json(self): return report
    monkeypatch.setattr("requests.get", lambda *a, **k: R())
    good = {"rugged": False, "mintAuthority": None, "freezeAuthority": None, "transferFee": {"pct": 0}, "risks": [],
            "knownAccounts": {"POOL": {"type": "AMM"}},
            "topHolders": [{"address": "POOL", "owner": "x", "pct": 60}, {"address": "a", "owner": "a", "pct": 5}]}
    report.update(good)
    assert sb.safety_check("M") == (True, "passed the rug check")              # the 60% is the trading pool: fine
    for change, says in (({"mintAuthority": "abc"}, "print more"), ({"freezeAuthority": "abc"}, "freeze"),
                         ({"rugged": True}, "rugged"), ({"transferFee": {"pct": 5}}, "fee on every transfer"),
                         ({"risks": [{"name": "Copycat token", "level": "danger"}]}, "Copycat"),
                         ({"topHolders": [{"address": "w", "owner": "w", "pct": 35}]}, "one wallet owns 35%")):
        report.clear(); report.update({**good, **change})
        ok, why = sb.safety_check("M")
        assert not ok and says in why, (change, why)


def test_solbot_wont_buy_an_unsafe_coin_or_a_falling_knife_or_while_sol_crashes(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    monkeypatch.setattr(sb, "safety_check", lambda mint, *a: (False, "one wallet owns 40% of it"))
    sig.update({"in": True, "fresh_buy": "t1"})
    sb.step(settings, tell)
    assert not any(t.startswith("DRY RUN: BOUGHT") for t, _ in sent) and any("won't buy COIN" in t for t, _ in sent)
    # falling knife: down 10%+ in 6 hours
    idx = pd.date_range("2026-11-01", periods=100, freq="5min", tz="UTC")
    knife = pd.DataFrame({"close": np.r_[np.ones(28), np.linspace(1, 0.85, 72)]}, index=idx)
    assert sb.falling(knife, 0.10) and not sb.falling(knife, 0.20) and not sb.falling(knife, None)
    # SOL down 3%+ in the last hour: no coin buys
    monkeypatch.setattr(sb, "safety_check", lambda mint, *a: (True, "ok"))
    import bot.signals as sg
    sol = pd.DataFrame({"close": np.r_[np.ones(20) * 100, np.linspace(100, 95, 13)]})
    monkeypatch.setattr(sg, "fetch_candles", lambda m, tf: sol)
    sig.update({"in": True, "fresh_buy": "t2"})
    sb.step({**settings, "market_drop_1h": 0.03}, tell)
    assert not any(t.startswith("DRY RUN: BOUGHT") for t, _ in sent)


def test_solbot_guard_sells_at_the_stop_within_seconds_and_on_a_pool_money_drop(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    assert sb.step(settings, tell, guard=True) == "guard: nothing held"
    sig.update({"in": True, "fresh_buy": "t1"})
    sb.step(settings, tell)
    assert any(t.startswith("DRY RUN: BOUGHT") for t, _ in sent)
    price[0] = 0.78                                                  # a crash between the 5-minute checks
    status = sb.step(settings, tell, guard=True)
    assert "sold 1" in status and any(t.startswith("DRY RUN: SOLD") and "Stop-loss" in m for t, m in sent)
    # the pool loses 40% of its money while holding: sold at once
    price[0] = 1.0
    sig.update({"in": True, "fresh_buy": "t2"})
    sb.step(settings, tell)
    liq = [1e6]
    monkeypatch.setattr(sb, "dex_info", lambda mints: {m: {"liq": liq[0], "vol24": 1e6, "h6": 1, "h24": 1, "mcap": 1e6,
                                                           "name": m, "symbol": m, "age_h": 50} for m in mints})
    sb.step(settings, tell, guard=True)
    liq[0] = 6e5
    sb.step(settings, tell, guard=True)
    assert "possible rug pull" in sent[-1][1] and sent[-1][0].startswith("DRY RUN: SOLD")


def test_each_coin_gets_the_falling_knife_filter_only_if_it_helps_on_that_coin(monkeypatch):
    from bot import solbot_strats as ss
    df = pd.DataFrame({"close": np.ones(400), "low": np.ones(400)},
                      index=pd.date_range("2026-11-01", periods=400, freq="30min", tz="UTC"))
    late = lambda n, r: [(df.index[-1] - pd.Timedelta(hours=i + 1), r) for i in range(n)]
    with_filter, without = late(4, 0.02), late(10, 0.03)           # NIO-like: skipping falling dips throws away winners
    monkeypatch.setattr(ss, "replay", lambda d, st, p, fee=0.01, stop_loss=0.2, max_drop=None: with_filter if max_drop else without)
    current = {"label": "dip bounce", "strategy": "bollinger", "params": {"period": 20, "width": 2.0}}
    d, c, why = ss.review(df, current, [], max_drop=0.10)
    assert d == "keep" and c["max_drop"] is None and "10 trades" in why
    with_filter, without = late(8, 0.03), late(10, 0.03) + late(6, -0.05)   # FLOAT-like: the filter skips the losers
    d, c, why = ss.review(df, current, [], max_drop=0.10)
    assert d == "keep" and c["max_drop"] == 0.10
    # once it chose "off", later reviews still re-test "on": a crash the filter would have skipped flips it back
    current = {**current, "max_drop": None}
    with_filter, without = late(5, 0.06), late(9, 0.04) + [(df.index[-1] - pd.Timedelta(hours=2), -0.216)]   # NIO, Nov 3
    d, c, why = ss.review(df, current, [], max_drop=0.10)
    assert d == "keep" and c["max_drop"] == 0.10 and "filter off: 10 trades" in why
    with_filter, without = late(5, 0.03), late(5, 0.03)                    # a tie keeps what it uses now
    d, c, why = ss.review(df, current, [], max_drop=0.10)
    assert c["max_drop"] is None and "filter on:" not in why


def test_kalshi_bracket_odds_fees_and_dates():
    from bot import kalshi as k
    assert k.fee(0.50) == 0.02 and k.fee(0.50, 10) == 0.18 and k.fee(0.95) == 0.01
    assert k.event_day("KXHIGHCHI-26NOV03") == __import__("datetime").date(2026, 11, 3)
    assert k.station_of("recorded at Chicago (CLIMDW) for Nov 3") == "KMDW" and k.station_of("Toronto") is None
    between = {"strike_type": "between", "floor_strike": 73, "cap_strike": 74}
    less = {"strike_type": "less", "cap_strike": 71}
    more = {"strike_type": "greater", "floor_strike": 78}
    assert abs(k.bracket_prob(between, 73.5, 1.0) - 0.68) < 0.01                    # 72.5-74.5 around 73.5
    total = sum(k.bracket_prob({"strike_type": "between", "floor_strike": a, "cap_strike": a + 1}, 74, 2.0) for a in range(71, 78, 2))
    assert abs(total + k.bracket_prob(less, 74, 2.0) + k.bracket_prob(more, 74, 2.0) - 1) < 1e-9   # brackets add up to 100%
    assert k.bracket_prob(less, 74, 1.0, floor_f=72.0) == 0.0                     # 72°+ already recorded: "70 or below" is dead


def test_kalshi_weather_view_uses_what_was_recorded_the_models_and_the_rest_of_the_day(monkeypatch):
    from datetime import date, datetime, timezone
    from bot import kalshi as k
    monkeypatch.setattr(k, "_PRIORS", {})                 # no backtest measurements for the station here
    info = {"tz": "America/Chicago"}
    b = lambda lo, hi: {"strike_type": "between", "floor_strike": lo, "cap_strike": hi}
    # 3 pm, the high came overnight (66°) and the forecast is only 59°: the answer is basically in
    afternoon = datetime(2026, 11, 3, 21, 0, tzinfo=timezone.utc)
    v = k.weather_view(date(2026, 11, 3), info, "KMDW", afternoon, {"2026-11-03": 59}, {"KMDW": (66.0, True)})
    assert k.bracket_prob(b(65, 66), v["mu"], v["sigma"], v["floor"]) > 0.95 and "66° already recorded" in v["why"]
    # 8 am: forecast-driven, wide, can't end below what's recorded (whole-°C readings: ~1°F looser)
    morning = datetime(2026, 11, 3, 14, 0, tzinfo=timezone.utc)
    v = k.weather_view(date(2026, 11, 3), info, "KMDW", morning, {"2026-11-03": 73}, {"KMDW": (60.0, False)})
    assert v["mu"] == 73 and v["sigma"] > 1.5 and abs(v["floor"] - 59.1) < 1e-9
    # the rest of the day from the models' hourly forecasts
    hourly = [[afternoon.timestamp() + 3600, {"ecmwf_ifs025": 70.0, "gfs_seamless": 72.0}],
              [afternoon.timestamp() - 7200, {"ecmwf_ifs025": 99.0}]]          # earlier hours don't count
    v = k.weather_view(date(2026, 11, 3), info, "KMDW", afternoon, {}, {"KMDW": (66.0, True)}, {"hourly": hourly})
    assert v["mu"] == 71 and "2 models" in v["why"]
    # tomorrow: the average of every forecast, as sure as the models agree (or the usual error, if wider)
    models = {"daily": {"2026-11-04": {"ecmwf_ifs025": 62.0, "gfs_seamless": 66.0}}}
    v = k.weather_view(date(2026, 11, 4), info, "KMDW", morning, {"2026-11-04": 64}, {}, models)
    assert v["mu"] == 64 and v["sigma"] == 2.0 and v["floor"] is None and "3 forecasts" in v["why"]
    # it learned this station runs 2° cold: shifts the forecast up (blended with the prior: 10 days -> 2/3 of it)
    v = k.weather_view(date(2026, 11, 4), info, "KMDW", morning, {"2026-11-04": 64}, {}, models, {"d1": [2.0] * 10})
    assert abs(v["mu"] - (64 + 2 * 10 / 15)) < 1e-9 and "corrected" in v["why"]


def test_kalshi_reads_the_station_reports_like_the_official_high():
    from datetime import datetime, timezone
    from bot import kalshi as k
    assert k.metar_temp_f("KAUS 011925Z AUTO 13008KT 10SM CLR 29/14 A3001 RMK T02890144 MADISHF") == 84.0
    assert k.metar_temp_f("KMSP 031253Z 00000KT 10SM CLR M02/M05 A3012 RMK AO2") == 28.4      # no T-group: whole °C
    start, end = datetime(2026, 11, 1, 6, tzinfo=timezone.utc), datetime(2026, 11, 2, 6, tzinfo=timezone.utc)
    t = start.timestamp()
    readings = [[t + 13 * 3600, 84.02, "ob"], [t + 18 * 3600, 86.0, "max6"],     # 6-hour high sent at 6 pm: 86
                [t - 600, 90.0, "ob"],                                           # before the day: doesn't count
                [t + 3 * 3600, 95.0, "max6"]]                                    # its 6 hours started the day before
    assert k.recorded_high(readings, start, end) == 86.0
    assert k.recorded_high(readings, start, end, now=t + 17 * 3600) == 84.0      # before the 6 pm report
    assert k.recorded_high([], start, end) is None
    assert k.recorded_high([[t + 3600, 87.8, "ob"]], start, end) == 87.0           # 31°C: could be 86.9-88.6°F


def test_kalshi_grades_its_forecasts_and_reads_the_models(monkeypatch):
    from datetime import datetime, timezone
    from bot import kalshi as k
    state = {"stations": {"KMDW": {"tz": "America/Chicago", "state": "IL"}},
             "fc_log": {"KMDW": {"2026-11-03": {"d1": 70.0, "d0": 72.5}, "2026-11-05": {"d1": 60.0}}}}
    monkeypatch.setattr(k, "iem_day_max", lambda st, info, day: 73.0)
    k.grade_forecasts(state, datetime(2026, 11, 4, 12, 0, tzinfo=timezone.utc))
    assert state["calib"]["KMDW"] == {"d1": [3.0], "d0": [0.5]} and list(state["fc_log"]["KMDW"]) == ["2026-11-05"]
    bias, err, n = k.learned({"d1": [3.0] * 5}, "d1")
    assert n == 5 and bias == 1.5 and err > 2.0

    class R:
        status_code = 200
        def raise_for_status(self): pass
        def json(self):
            return {"daily": {"time": [1793685600], "temperature_2m_max_ecmwf_ifs025": [73.4], "temperature_2m_max_gfs_seamless": [None]},
                    "hourly": {"time": [1793700000], "temperature_2m_ecmwf_ifs025": [71.0], "temperature_2m_gfs_seamless": [72.0]}}
    monkeypatch.setattr("requests.get", lambda *a, **kw: R())
    got = k.model_forecasts({"lat": 41.8, "lon": -87.8, "tz": "America/Chicago"})
    assert got["daily"] == {"2026-11-03": {"ecmwf_ifs025": 73.4}}
    assert got["hourly"] == [[1793700000, {"ecmwf_ifs025": 71.0, "gfs_seamless": 72.0}]]


def test_kalshi_practice_buys_an_edge_settles_it_and_finds_arbitrage(tmp_path, monkeypatch):
    from bot import kalshi as k
    monkeypatch.chdir(tmp_path)
    ev = {"event_ticker": "KXHIGHCHI-26NOV03", "title": "Highest temperature in Chicago on Nov 3, 2026?", "mutually_exclusive": True,
          "markets": [{"ticker": "T1", "strike_type": "less", "cap_strike": 73, "yes_sub_title": "72° or below",
                       "yes_ask_dollars": "0.30", "yes_ask_size_fp": "50", "no_ask_dollars": "0.72", "no_ask_size_fp": "50",
                       "rules_primary": "(CLIMDW)"},
                      {"ticker": "T2", "strike_type": "greater", "floor_strike": 72, "yes_sub_title": "73° or above",
                       "yes_ask_dollars": "0.60", "yes_ask_size_fp": "50", "no_ask_dollars": "0.42", "no_ask_size_fp": "50"}]}
    arbs = k.arb_ideas([ev], {"arb_margin": 0.02})
    assert arbs and arbs[0]["side"] == "yes" and abs(arbs[0]["cost"] - 0.94) < 1e-9   # 30 + 60 + fees 4 = 94¢ for a sure $1
    monkeypatch.setattr(k, "weather_views", lambda *a, **kw: [])
    told = []
    status = k.step({"mode": "practice", "practice_cash": 100, "max_per_trade": 5}, lambda t, m: told.append((t, m)), events=[ev])
    assert "bought 1" in status and any("arbitrage" in t for t, _ in told)
    state = json.loads(Path("kalshi_state_practice.json").read_text())
    assert set(state["positions"]) == {"T1", "T2"} and state["positions"]["T1"]["count"] == 5
    monkeypatch.setattr(k, "kget", lambda path, params=None: {"market": {"status": "finalized", "result": "yes" if path.endswith("T2") else "no"}})
    k.step({"mode": "practice"}, lambda t, m: told.append((t, m)), events=[])
    state = json.loads(Path("kalshi_state_practice.json").read_text())
    cost = 5 * 0.90 + k.fee(0.30, 5) + k.fee(0.60, 5)                                     # fees round once per order
    assert not state["positions"] and abs(state["cash"] - (100 - cost + 5)) < 1e-6 and cost < 4.70   # paid $5 for $4.67
    assert sum("WON" in t for t, _ in told) == 1 and sum("LOST" in t for t, _ in told) == 1


def test_kalshi_strategies_follow_their_own_rules_and_keep_their_own_accounts(tmp_path, monkeypatch):
    from bot import kalshi as k
    monkeypatch.chdir(tmp_path)
    mk = lambda t, kind, lo, hi, ya, na: {"ticker": t, "strike_type": kind, "floor_strike": lo, "cap_strike": hi,
                                          "yes_sub_title": t, "yes_ask_dollars": str(ya), "yes_ask_size_fp": "100",
                                          "no_ask_dollars": str(na), "no_ask_size_fp": "100"}
    ev = {"event_ticker": "KXHIGHCHI-26NOV04", "title": "Chicago high Nov 4?", "markets": [
        mk("LOW", "less", None, 70, 0.15, 0.86),         # bot: ~5%: a long shot the crowd overpays for
        mk("MID", "between", 70, 71, 0.62, 0.40),         # bot: ~79%: a favorite it likes even more
        mk("HIGH", "greater", 71, None, 0.30, 0.72)]}     # bot: ~15%
    view = {"mu": 71.0, "sigma": 0.6, "floor": None, "late": False, "tomorrow": True, "why": "test"}
    rules = {key: v["rules"] for key, v in k.strategies({}).items()}
    pick = lambda key, late=False: [(i["ticker"], i["side"]) for i in k.ideas_from_views([(ev, {**view, "late": late})], rules[key])]
    assert pick("A") == [("MID", "yes")]                                            # the market's favorite, at 62c
    assert k.ideas_from_views([(ev, {**view, "tomorrow": False})], rules["A"]) == []  # tomorrow's markets only
    cheap = {**ev, "markets": [{**ev["markets"][1], "yes_ask_dollars": "0.55", "no_ask_dollars": "0.47"}, ev["markets"][2]]}
    assert k.ideas_from_views([(cheap, view)], rules["A"]) == []                    # a 55c favorite: outside 60-80c
    assert ("MID", "yes") in pick("B")                                              # the weather models like it too
    fav = k.ideas_from_views([(ev, view)], rules["C"])
    assert ("MID", "yes") in pick("C") and all(i["price"] >= 0.60 for i in fav)       # favorites: 60c+ sides only
    assert pick("D") == [] and pick("D", late=True)                                  # late-day only after 3 pm today
    assert pick("E") and all(side == "no" for _, side in pick("E"))                  # fade: NO only
    assert pick("F") == [("MID", "yes")] and pick("G") == [("MID", "yes")]           # the models agree; 62c is in 60-65c
    warm = {**view, "mu": 73.5}                                                      # the models now favor HIGH
    assert k.ideas_from_views([(ev, warm)], rules["A"]) and not k.ideas_from_views([(ev, warm)], rules["F"])
    pricey = {**ev, "markets": [ev["markets"][0], {**ev["markets"][1], "yes_ask_dollars": "0.70", "no_ask_dollars": "0.32"},
                                ev["markets"][2]]}
    assert k.ideas_from_views([(pricey, view)], rules["A"]) and not k.ideas_from_views([(pricey, view)], rules["G"])
    monkeypatch.setattr(k, "weather_views", lambda events, now, state: [(ev, view)])
    told = []
    k.step({"mode": "practice", "practice_cash": 100}, lambda t, m: told.append(t), events=[ev])
    state = json.loads(Path("kalshi_state_practice.json").read_text())
    assert state["positions"] and set(state["variants"]) == {"B", "C", "D", "E", "F", "G", "H", "J", "K", "R", "M"}
    assert state["variants"]["E"]["positions"] and all(p["side"] == "no" for p in state["variants"]["E"]["positions"].values())
    assert sum("Kalshi: bought" in t for t in told) == len(state["positions"])        # only A pings per trade
    title, msg = k.scoreboard(state, k.strategies({}))
    assert title.startswith("📊 Kalshi scoreboard") and "E. Fade long shots" in msg and "0 settled" in msg


def test_kalshi_backtest_reads_history_and_scores_strategies(monkeypatch):
    from datetime import datetime, timezone
    from bot import kalshi as k, kalshi_backtest as kb
    at = datetime(2026, 11, 2, 18, tzinfo=timezone.utc)
    candles = lambda ya, yb: [{"end_period_ts": int(at.timestamp()) - 3600, "yes_ask": {"close_dollars": str(ya)}, "yes_bid": {"close_dollars": str(yb)}},
                              {"end_period_ts": int(at.timestamp()) + 3600, "yes_ask": {"close_dollars": "0.99"}, "yes_bid": {"close_dollars": "0.98"}}]
    monkeypatch.setattr(k, "kget", lambda path, params=None: {"market_tickers": ["LOW", "MID"],
                                                               "market_candlesticks": [candles(0.20, 0.18), candles(0.55, 0.50)]})
    assert kb.prices_at("KXHIGHCHI", "KXHIGHCHI-26NOV03", at) == {"LOW": (0.20, 0.82), "MID": (0.55, 0.50)}   # no later candles

    class R:
        status_code = 200
        def raise_for_status(self): pass
        def json(self):
            t = int(datetime(2026, 11, 3, 18, tzinfo=timezone.utc).timestamp())
            return {"hourly": {"time": [t, t + 3600], "temperature_2m_previous_day1_ecmwf_ifs025": [70.0, 72.0],
                               "temperature_2m_previous_day1_gfs_seamless": [71.0, None]}}
    monkeypatch.setattr("requests.get", lambda *a, **kw: R())
    got = kb.past_day_ahead({"lat": 1, "lon": 1, "tz": "America/Chicago"}, at.date(), at.date())
    assert sorted(got["2026-11-03"]) == [71.0, 72.0]                                 # each model's high for the day
    mk = lambda t, kind, lo, hi, ya, na, res: {"ticker": t, "strike_type": kind, "floor_strike": lo, "cap_strike": hi,
                                               "yes_sub_title": t, "yes_ask_dollars": ya, "no_ask_dollars": na,
                                               "yes_ask_size_fp": 100, "no_ask_size_fp": 100, "result": res}
    rows = [{"event": {"event_ticker": f"KXHIGHCHI-26NOV{d:02d}", "title": "x", "markets": [
                mk("LOW", "less", None, 70, 0.15, 0.86, "no"), mk("MID", "between", 70, 71, 0.55, 0.47, "yes"),
                mk("HIGH", "greater", 71, None, 0.30, 0.72, "no")]},
             "station": "KMDW", "day": f"2026-11-{d:02d}", "mu": 71.0, "spread": 0.0, "models": 6, "actual": 71.0} for d in (1, 2, 3)]
    out = kb.simulate(rows, k.strategies({}), sigma=0.8)
    assert out["B"]["trades"] == 3 and out["B"]["wins"] == 3 and out["B"]["profit"] > 0
    assert out["A"]["trades"] == 0                                    # the favorite costs 55c: under A's 60c
    table, ll = kb.calibration(rows, 0.8)
    assert table and ll > 0
    text = kb.report(rows, k.strategies({}))
    assert "3 settled city-days" in text and "best sigma" in text and "WITH the bias correction" in text and "E. Fade long shots" in text


def test_kalshi_backtest_bias_correction_only_uses_earlier_days_and_seeds_city_priors(tmp_path, monkeypatch):
    from bot import kalshi as k, kalshi_backtest as kb
    rows = [{"station": "KMDW", "day": f"2026-10-{d:02d}", "mu": 70.0, "actual": 72.0, "spread": 0.0, "models": 6,
             "event": {"event_ticker": "x", "markets": []}} for d in range(1, 11)]
    c = kb.corrected(rows)
    assert c[0]["bias"] == 0.0                                    # day 1: nothing known yet
    assert 1.5 < c[-1]["bias"] <= 2.0                              # later: learned the +2° from earlier days only
    pri = kb.city_priors(rows)
    assert pri == {"KMDW": {"bias": 2.0, "err": 2.0, "n": 10}}
    monkeypatch.chdir(tmp_path)
    Path("models").mkdir()
    Path("models/kalshi_priors.json").write_text(json.dumps(pri))
    monkeypatch.setattr(k, "_PRIORS", None)
    bias, err, n = k.learned({}, "d1", "KMDW")
    assert (bias, err, n) == (2.0, 2.0, 10)                        # the live bot starts from the backtest's measurement
    assert k.learned({}, "d1", "KDEN") == (0.0, k.PRIOR["d1"], 0)  # unknown city: the default


def test_kalshi_sameday_learns_where_the_official_high_ends_and_trades_it():
    from datetime import date, timedelta
    from bot import kalshi_sameday as sd
    data = {"readings": {"KXXX": {}}, "days": {}}
    for i in range(40):                                   # 40 days: readings top out at 80 by 3 pm, official is 81
        day = (date(2026, 10, 1) + timedelta(days=i)).isoformat()
        start = 1790000000 + i * 86400
        obs = [[start + h * 3600, 60.0 + 4 * h if h <= 5 else 80.0 - (h - 15) * 1.5 if h >= 15 else 80.0, "ob"]
               for h in range(0, 24)]
        data["readings"]["KXXX"][day] = obs
        markets = [{"ticker": f"E{i}-B79.5", "strike_type": "between", "floor_strike": 79, "cap_strike": 80, "result": "no", "value": "81.00"},
                   {"ticker": f"E{i}-B81.5", "strike_type": "between", "floor_strike": 81, "cap_strike": 82, "result": "yes", "value": "81.00"}]
        candles = {f"E{i}-B79.5": [[start + h * 3600, 0.60, 0.58] for h in range(24)],      # the market thinks 80 is it
                   f"E{i}-B81.5": [[start + h * 3600, 0.35, 0.33] for h in range(24)]}
        data["days"][f"E{i}"] = {"station": "KXXX", "day": day, "tz": "UTC", "start": start, "end": start + 86400,
                                 "markets": markets, "candles": candles}
    snaps = sd.snapshots(data)
    late = [s for s in snaps if s["hour"] == 17]
    assert len(late) == 40 and late[0]["floor"] == 80 and late[0]["drop"] == 3.0 and late[0]["official"] == 81
    model = sd.fit(snaps)
    m = data["days"]["E0"]["markets"][1]
    assert sd.chance(model, 17, 3.0, 80.0, m) > 0.9                    # learned: it ends 1° above what's recorded
    assert sd.chance(model, 17, 3.0, 80.0, m, min_n=50) is None        # not enough days for this hour: no opinion
    o = sd.simulate(snaps)
    assert o["trades"] >= 40 and o["profit"] > 0
    bought = {(t["ticker"].split("-")[1], t["side"]) for t in o["list"]}
    assert bought == {("B81.5", "yes"), ("B79.5", "no")}               # buys the real bracket and fades the market's pick
    assert "same-day backtest" in sd.report(data)


def test_kalshi_new_strategy_lineup_restarts_practice_accounts_and_says_so(tmp_path, monkeypatch):
    import json
    from pathlib import Path
    from bot import kalshi as k
    monkeypatch.chdir(tmp_path)
    Path("kalshi_state_practice.json").write_text(json.dumps({"cash": 42.0, "start": 100.0, "positions": {"OLD": {}},
                                                              "variants": {"B": {"cash": 1.0}}, "series": ["KXHIGHCHI"]}))
    monkeypatch.setattr(k, "weather_views", lambda events, now, state: [])
    monkeypatch.setattr("bot.solbot.report_due", lambda *a, **kw: None)   # not during the real Thursday report time
    told = []
    k.step({"mode": "practice", "practice_cash": 100}, lambda t, m: told.append((t, m)), events=[])
    state = json.loads(Path("kalshi_state_practice.json").read_text())
    assert state["cash"] == 100 and not state["positions"] and state["variants"]["B"]["cash"] == 100
    assert state["series"] == ["KXHIGHCHI"] and state["lineup"] == k.LINEUP           # what it learned is kept
    assert len(told) == 1 and "Market favorites" in told[0][1] and "E. Fade long shots" in told[0][1]
    k.step({"mode": "practice", "practice_cash": 100}, lambda t, m: told.append((t, m)), events=[])
    assert len(told) == 1                                                              # said once


def test_sharp_drop_rule_buys_the_flush_and_sells_on_the_bounce_or_after_its_time():
    from bot.strategies import build_strategy
    close = [1.0] * 10 + [0.95, 0.90, 0.85, 0.79, 0.78] + [0.80] * 3 + [0.90]
    high = list(close)
    df = pd.DataFrame({"close": close, "high": high, "low": close}, index=pd.date_range("2026-11-03", periods=len(close), freq="5min"))
    s = build_strategy("flush", {"n": 6, "drop": 0.20, "tp": 0.12, "hold": 72}).signals(df).tolist()
    assert s[13] == 1 and sum(s[:13]) == 0                    # -21% within 6 candles: in at 0.79
    assert s[17] == 1 and s[18] == 0                          # back to 0.90 (+14%): out
    flat = pd.DataFrame({"close": [1.0] * 10 + [0.79] + [0.80] * 6, "high": [1.0] * 10 + [0.79] + [0.80] * 6,
                         "low": [0.79] * 17}, index=pd.date_range("2026-11-03", periods=17, freq="5min"))
    t = build_strategy("flush", {"n": 6, "drop": 0.20, "tp": 0.12, "hold": 4}).signals(flat).tolist()
    assert t[10:14] == [1, 1, 1, 1] and t[14] == 0            # no bounce: out after its 4 candles


def test_sharp_drop_account_trades_the_same_coins_with_its_own_rule_and_never_touches_the_list(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    live = {**settings, "mode": "live", "flush": {"enabled": True, "cash": 300, "per_trade": 30, "drop": 0.2, "minutes": 30,
                                                 "take_profit": 0.12, "hours": 6}, "max_drop_6h": 0.10, "market_drop_1h": 0.03,
            "bench_after_losses": 1}
    fs = sb.flush_settings(live)
    assert fs["mode"] == "flush" and fs["tiers"] == [{"per_trade": 30.0}] and fs["bench_after_losses"] == 0 and not fs["market_drop_1h"]
    assert sb.flush_settings({**live, "mode": "dry_run"}) is None and sb.flush_settings({**live, "flush": {}}) is None
    assert sb.practice_settings({**live, "practice": {"enabled": True}})["bench_after_losses"] == 0
    Path("solbot_state_live.json").write_text(json.dumps({"strats": {mint: {"label": "dip bounce", "strategy": "bollinger",
                                                                           "params": {"period": 20, "width": 2.0}}}}))
    used = []
    monkeypatch.setattr(sb, "signal", lambda market, cfg, max_drop=None: used.append((cfg.strategy, cfg.strategy_params, max_drop)) or dict(sig))
    sig.update({"in": True, "fresh_buy": "t1"})
    sb.step(fs, tell)
    assert used[0] == ("flush", {"n": 6, "drop": 0.2, "tp": 0.12, "hold": 72}, None)    # its own rule, no falling-knife filter
    assert any(t.startswith("SHARP-DROP PRACTICE: BOUGHT $30.00 of COIN") for t, _ in sent)
    price[0] = 0.9
    sig.update({"in": False, "fresh_buy": None})
    sb.step(fs, tell)                                         # a loss, and bench_after_losses was 1 in the live settings...
    state = json.loads(Path("solbot_state_flush.json").read_text())
    assert [t["action"] for t in state["trades"]] == ["BUY", "SELL"] and state["trades"][1]["result"] < 0
    assert mint in Path(settings["watchlist"]).read_text()    # ...but a pretend account never removes a coin
    assert not Path("solbot_state_practice.json").exists()    # its own account
    title, msg = sb.practice_report({"trades": []}, state["trades"][-1]["t"] + 60, 24, {"cash": 20, "trades": []}, state)
    assert "SHARP-DROP PRACTICE" in msg and "1 trades, 0-1" in msg and "0% won" in msg


def test_live_bot_only_buys_dips_in_coins_up_20_percent_over_24h_and_practice_still_takes_every_signal(tmp_path, monkeypatch):
    price = [1.0]
    sb, mint, sig, settings, tell, sent = _solbot_fakes(monkeypatch, tmp_path, price)
    settings = {**settings, "min_up_24h": 0.20}
    sb.step(settings, tell)
    sig.update({"in": True, "fresh_buy": "t1", "up_24h": -0.41})          # NIO on Nov 4: still crashing
    sb.step(settings, tell)
    assert not any("BOUGHT" in t for t, _ in sent)
    sig.update({"fresh_buy": "t2", "up_24h": None})                       # not 24 h of candles yet: can't tell, skip
    sb.step(settings, tell)
    assert not any("BOUGHT" in t for t, _ in sent)
    sig.update({"fresh_buy": "t3", "up_24h": 0.35})                       # a strong uptrend: buys
    sb.step(settings, tell)
    assert any(t.startswith("DRY RUN: BOUGHT") for t, _ in sent)
    live = {**settings, "mode": "live", "practice": {"enabled": True}, "flush": {"enabled": True}}
    assert sb.practice_settings(live)["min_up_24h"] == 0 and sb.flush_settings(live)["min_up_24h"] == 0


def test_signal_reports_how_much_the_coin_moved_over_24h(monkeypatch):
    from bot import solbot as sb
    from bot.config import Config
    df = pd.DataFrame({"close": np.r_[np.ones(11), np.linspace(1, 1.5, 289)]}, index=pd.date_range("2026-11-03", periods=300, freq="5min"))
    df = df.assign(open=df.close, high=df.close, low=df.close, volume=1.0)
    monkeypatch.setattr("bot.signals.fetch_onchain_candles", lambda market, tf: df)
    cfg = Config.load(str(Path(__file__).parent.parent / "config.young.yaml"))
    s = sb.signal("sol:COIN111", cfg)
    assert abs(s["up_24h"] - 0.5) < 1e-9                                  # 1.00 -> 1.50 over the last 288 candles
    monkeypatch.setattr("bot.signals.fetch_onchain_candles", lambda market, tf: df.iloc[-100:])
    assert sb.signal("sol:COIN111", cfg)["up_24h"] is None                # under 24 h of candles


def _tx(signer, changes, err=None, other_signer=None):
    """A minimal parsed Solana transaction: `changes` = [(owner, mint, before, after)]."""
    keys = [{"pubkey": other_signer or signer, "signer": True}, {"pubkey": "POOL", "signer": False}]
    pre = [{"accountIndex": i, "mint": m, "owner": o, "uiTokenAmount": {"uiAmount": a}} for i, (o, m, a, _) in enumerate(changes)]
    post = [{"accountIndex": i, "mint": m, "owner": o, "uiTokenAmount": {"uiAmount": b}} for i, (o, m, _, b) in enumerate(changes)]
    return {"transaction": {"message": {"accountKeys": keys}}, "meta": {"err": err, "preTokenBalances": pre, "postTokenBalances": post}}


def test_smart_wallets_read_who_bought_and_sold_and_find_bottom_buyers_who_sold_the_top():
    from bot import smart_wallets as sw
    from bot import copytrade as ct
    usdc = sw.USDC
    buy = _tx("ALICE", [("ALICE", "COIN", 0, 1000), ("POOL", "COIN", 5000, 4000), ("ALICE", usdc, 50, 40)])
    assert sw.swap_of(buy, "COIN") == ("ALICE", 1000)
    assert sw.swap_of(_tx("RELAY", [("BOB", "COIN", 0, 10)]), "COIN") is None                  # signed by someone else
    assert sw.swap_of(_tx("ALICE", [("ALICE", "COIN", 0, 10)], err={"x": 1}), "COIN") is None   # failed
    assert ct.wallet_swaps(buy, "ALICE") == [("COIN", 1000)]                                  # what it paid with doesn't count
    assert ct.wallet_swaps(_tx("RELAY", [("ALICE", "COIN", 0, 10)]), "ALICE") == []
    # a pump: 1.0 for a day, down to 0.5, then up to 2.0
    idx = pd.date_range("2026-11-01", periods=600, freq="5min", tz="UTC")
    close = np.r_[np.ones(200), np.full(50, 0.5), np.linspace(0.5, 2.0, 200), np.full(150, 1.8)]
    df = pd.DataFrame({"open": close, "high": close, "low": close, "close": close, "volume": 1.0}, index=idx)
    ps = sw.pumps(df)
    assert len(ps) == 1 and abs(ps[0]["gain"] - 3.0) < 1e-9 and ps[0]["low"] == 0.5 and ps[0]["high"] == 2.0
    p = ps[0]
    lo, hi = p["low_t"], p["high_t"]
    trades = [(lo + 600, "SMART", 100.0), (hi - 600, "SMART", -80.0),           # bought $50 at 0.5, sold 80 at ~2.0
              (lo + 600, "LATE", 100.0), (hi + 6 * 3600, "LATE", -100.0),       # sold outside the top window: unknown
              (hi - 600, "TOPBUYER", 100.0), (hi - 300, "TOPBUYER", -100.0),    # bought near the top: not a bottom buy
              (lo + 60, "TINY", 1.0), (hi - 60, "TINY", -1.0)]                  # $0.50: too small to count
    trades += [(lo + i, "BOT", 10.0 if i % 2 else -10.0) for i in range(1, 60)] + [(lo + 61, "BOT", 100.0), (hi, "BOT", -100.0)]
    smart = sw.smart_on_pump(trades, df, p)
    assert set(smart) == {"SMART"} and smart["SMART"]["x"] >= 3.5 and smart["SMART"]["profit"] > 100


def test_smart_wallet_list_keeps_wallets_that_won_on_several_coins(monkeypatch):
    from bot import smart_wallets as sw
    idx = pd.date_range(pd.Timestamp.now(tz="UTC").floor("5min") - pd.Timedelta(hours=40), periods=480, freq="5min")
    close = np.r_[np.full(100, 0.5), np.linspace(0.5, 2.0, 200), np.full(180, 1.9)]
    df = pd.DataFrame({"open": close, "high": close, "low": close, "close": close, "volume": 1.0}, index=idx)
    monkeypatch.setattr(sw, "main_pool", lambda mint: "POOL" + mint)
    wins = {"A": ["W1", "W2"], "B": ["W1", "W3"], "C": ["W1", "W2"]}

    def fake_trades(mint, pool, p, df):
        if mint == "BUSY":
            return []
        out = []
        for w in wins.get(mint, []):
            out += [(p["low_t"] + 300, w, 100.0), (p["high_t"] - 300, w, -100.0)]
        return out
    monkeypatch.setattr(sw, "pump_trades", fake_trades)
    res = sw.find([("A", "A"), ("B", "B"), ("C", "C"), ("BUSY", "BUSY")], history=lambda mint: df)
    assert list(res["wallets"]) == ["W1", "W2", "W3"]                     # 3 coins, 2 coins, 1 coin
    assert res["level"].startswith("the biggest winners")                  # under 5 repeat winners: the top earners too
    assert res["wallets"]["W1"]["coins"] == ["A", "B", "C"] and res["wallets"]["W1"]["profit"] > 400
    strict = sw.find([("A", "A"), ("B", "B"), ("C", "C")], history=lambda mint: df, min_coins=3)
    assert strict["level"].startswith("the biggest winners") and list(strict["wallets"])[0] == "W1"
    assert any(p.get("skipped") == "no swaps read" for p in res["pumps"])


def test_copytrader_copies_a_smart_buy_alerts_on_two_wallets_and_sells_when_the_wallet_sells(tmp_path, monkeypatch):
    import json
    import time
    from bot import copytrade as ct
    from bot import solbot as sb
    monkeypatch.chdir(tmp_path)
    (tmp_path / "models").mkdir()
    (tmp_path / "models" / "smart_wallets.json").write_text(json.dumps({"wallets": {"W1": {}, "W2": {}}}))
    price = [1.0]
    monkeypatch.setattr(sb, "dex_info", lambda mints: {m: {"liq": 50_000, "vol24": 1e5, "symbol": "COIN"} for m in mints})
    monkeypatch.setattr(sb, "safety_check", lambda mint, *a: (True, "ok"))
    monkeypatch.setattr(sb, "prices", lambda mints: {m: {"usdPrice": price[0], "decimals": 6} for m in mints})

    def order(i, o, raw, taker=None):
        usd = raw / 1e6 * (1 if i == sb.USDC else price[0])
        return {"inAmount": str(raw), "outAmount": str(int(usd * 0.99 / (1 if o == sb.USDC else price[0]) * 1e6)),
                "inUsdValue": usd, "outUsdValue": usd * 0.99}
    monkeypatch.setattr(sb, "order", order)
    loud, quiet = [], []
    c = ct.Copier({"copytrade": {"cash": 300, "per_trade": 30}}, lambda t, m: loud.append(t), lambda t, m: quiet.append(t))
    assert c.wallets == ["W1", "W2"]
    c.on_swap("W1", "COIN", 1000)
    assert "COIN" in c.positions and quiet[-1].startswith("COPY PRACTICE: BOUGHT $30.00 of COIN") and not loud
    c.on_swap("W2", "COIN", 500)                                   # a 2nd smart wallet buys the same coin
    assert loud and loud[0].startswith("🧠 2 smart wallets just bought COIN") and len(c.positions) == 1
    price[0] = 1.5
    c.on_swap("W1", "COIN", -1000)                                 # the wallet it copied sells: so does the bot
    assert "COIN" not in c.positions and "SOLD COIN" in quiet[-1] and "(+" in quiet[-1]
    c.on_swap("W1", "DUD", 10)
    price[0] = 0.7
    c.check_positions()                                            # -30%: the stop-loss
    assert "DUD" not in c.positions and c.state["trades"][-1]["action"] == "SELL" and c.state["trades"][-1]["result"] < -0.4
    c.save()
    lines = ct.report_lines(json.loads((tmp_path / "copytrade_state.json").read_text()), time.time() + 60, 24)
    assert "COPY PRACTICE" in lines[0] and "2 trades" in lines[0]
    for _ in range(int(c.cfg["max_reads_per_wallet_hour"])):
        assert c.can_read("W1")
    assert not c.can_read("W1") and c.can_read("W2")              # the free plan's credit guard


def test_copytrader_listens_live_and_hands_each_smart_wallet_transaction_over(tmp_path, monkeypatch):
    import asyncio
    import json
    from aiohttp import web
    from bot import copytrade as ct
    monkeypatch.chdir(tmp_path)
    (tmp_path / "models").mkdir()
    (tmp_path / "models" / "smart_wallets.json").write_text(json.dumps({"wallets": {"W1": {}, "W2": {}}}))
    subscribed = []

    async def ws_handler(request):                                  # a pretend Helius
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        async for msg in ws:
            j = json.loads(msg.data)
            subscribed.append(j["params"][0]["mentions"][0])
            await ws.send_json({"jsonrpc": "2.0", "id": j["id"], "result": 100 + j["id"]})
            if len(subscribed) == 2:
                await ws.send_json({"jsonrpc": "2.0", "method": "logsNotification", "params": {"subscription": 102,
                                    "result": {"value": {"signature": "SIG2", "err": None, "logs": []}}}})
                await ws.send_json({"jsonrpc": "2.0", "method": "logsNotification", "params": {"subscription": 101,
                                    "result": {"value": {"signature": "BAD", "err": {"x": 1}, "logs": []}}}})
        return ws

    async def main():
        app = web.Application()
        app.router.add_get("/", ws_handler)
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]
        monkeypatch.setattr(ct, "ws_url", lambda: f"http://127.0.0.1:{port}/")
        c = ct.Copier({}, lambda t, m: None)
        seen = []
        c.handle = lambda w, sig: seen.append((w, sig))
        await c.listen(1.5)
        await runner.cleanup()
        return seen
    seen = asyncio.run(main())
    assert subscribed == ["W1", "W2"] and seen == [("W2", "SIG2")]         # failed transactions are ignored


def test_smart_wallet_search_reads_the_bottom_then_each_big_buyers_own_history(monkeypatch):
    from bot import smart_wallets as sw
    idx = pd.date_range("2026-11-01", periods=600, freq="5min", tz="UTC")
    close = np.r_[np.ones(200), np.full(50, 0.5), np.linspace(0.5, 2.0, 200), np.full(150, 1.8)]
    df = pd.DataFrame({"open": close, "high": close, "low": close, "close": close, "volume": 1.0}, index=idx)
    p = sw.pumps(df)[0]
    lo, hi = p["low_t"], p["high_t"]
    txs = {"B1": _tx("SMART", [("SMART", "COIN", 0, 100)]), "B2": _tx("BOT", [("BOT", "COIN", 0, 500)]),
           "B3": _tx("SMALL", [("SMALL", "COIN", 0, 10)]), "S1": _tx("SMART", [("SMART", "COIN", 100, 20)])}
    hist = {"POOL": [("B1", lo + 60), ("B2", lo + 120), ("B3", lo + 180), ("OLD", lo - 7200)],
            "SMART": [("S1", hi - 600)], "BOT": [(f"X{i}", hi) for i in range(3000)], "SMALL": []}
    looked_up = []

    def fake_sigs(address, since, max_pages=300):
        looked_up.append(address)
        return [(s, t) for s, t in hist.get(address, []) if t >= since]
    monkeypatch.setattr(sw, "signatures", fake_sigs)
    monkeypatch.setattr(sw, "rpc_batch", lambda calls, url=None: [txs.get(c[1][0]) for c in calls])
    trades = sw.pump_trades("COIN", "POOL", p, df)
    assert "SMALL" not in looked_up                                       # a $5 buy isn't worth a lookup
    assert ("SMART" in looked_up and "BOT" in looked_up) and not any(w == "BOT" and d < 0 for _, w, d in trades)
    smart = sw.smart_on_pump(trades, df, p)
    assert set(smart) == {"SMART"} and smart["SMART"]["x"] > 3


def test_kalshi_walk_forward_picks_settings_on_earlier_days_only_and_can_take_profit():
    from datetime import date, timedelta

    from bot import kalshi_walkforward as w

    def day_row(d, fav_wins, models_agree):
        mk = lambda t, lo, res: {"ticker": t, "strike_type": "between", "floor_strike": lo, "cap_strike": lo + 1,
                                 "result": res}
        ev = {"event_ticker": f"KXHIGHX-{d}", "markets": [mk(f"{d}-A", 70, "yes" if fav_wins else "no"),
                                                          mk(f"{d}-B", 72, "no" if fav_wins else "yes")]}
        return {"event": ev, "station": "KXXX", "day": d, "mu": 70.5 if models_agree else 72.5, "spread": 0.0,
                "bias": 0.0, "err": 1.0}

    start = date(2026, 10, 1)
    rows, paths = [], {}
    for n in range(20):
        d = (start + timedelta(days=n)).isoformat()
        agree = n % 2 == 0                      # the favorite wins exactly when the models agree with it
        rows.append(day_row(d, agree, agree))
        at = w.entry_time(d, 12)
        paths[f"KXHIGHX-{d}"] = {f"{d}-A": [[at - 60, 0.65, 0.63], [at + 3600 * 20, 0.66, 0.92]],
                                 f"{d}-B": [[at - 60, 0.30, 0.28]]}
    cds = [w.city_day(r, paths, 12) for r in rows]
    assert cds[0]["fav"].endswith("-A") and cds[0]["price"] == 0.65 and cds[0]["model_top"] == cds[0]["fav"]
    assert cds[1]["model_top"] != cds[1]["fav"]
    cost, back, won = w.outcome(cds[0], take=0.90)                   # sold at the 92c bid, not held to $1
    assert won and abs(back - (7 * 0.92 - w.k.fee(0.92, 7))) < 1e-9 and cost > 4
    assert w.outcome(cds[1])[1] == 0                                 # held: lost
    cdhs = [{12: c} for c in cds]
    assert w.pick(cdhs[0], {"hours": (13, 23)}) is None and w.pick(cdhs[0], {})["hour"] == 12
    wf = w.walk_forward(cdhs)
    held_days = {t[0] for t in wf["A"]["trades"]}
    assert min(held_days) == cds[w.WARMUP_DAYS]["day"]               # the warm-up days are never judged
    a, agree = w.summary(wf["A"]["trades"]), w.summary(wf["agree"]["trades"])
    assert a["n"] == 13 and agree["n"] == 6 and agree["won"] == 6 and agree["profit"] > a["profit"]
    picked = w.walk_forward(cdhs, {"take": w.IDEAS["take"]})["take"]
    assert picked["setting"] in ({"take": 0.85}, {"take": 0.9})       # every bid spiked to 92c: selling there paid


def test_kalshi_arbitrage_anywhere_finds_sure_no_sets_and_checks_the_event_first(monkeypatch):
    from bot import kalshi as k
    m = lambda t, yes, no, size="50": {"ticker": t, "event_ticker": "EV", "yes_ask_dollars": str(yes),
                                       "no_ask_dollars": str(no), "no_ask_size_fp": size}
    # at most one of these can come true: NO on A and B (45c + 47c) pays at least $1, and adding C's 96c NO makes it
    # at least $2 for $1.93 with fees, the best set
    ms = [m("A", 0.56, 0.45), m("B", 0.54, 0.47), m("C", 0.05, 0.96)]
    sub = k.no_subset_arb(ms, 0.02)
    assert sub and sub["legs"] == ["A", "B", "C"] and sub["payout"] == 2.0 and abs(sub["edge"] - 0.07) < 1e-9
    assert k.no_subset_arb(ms[:2], 0.02)["edge"] == k.no_subset_arb(ms[:2], 0.02)["payout"] - k.no_subset_arb(ms[:2], 0.02)["cost"]
    assert k.no_subset_arb([m("A", 0.56, 0.52), m("B", 0.54, 0.50)], 0.02) is None          # costs more than it pays
    assert k.no_subset_arb([m("A", 0.5, 0.45, None), m("B", 0.5, 0.47, None)], 0.02) is None  # no size to buy
    calls = []

    def kget(path, params=None):
        calls.append(path)
        if path == "/markets":
            return {"markets": [{**x, "no_ask_size_fp": None} for x in ms] + [m("Z", 0.5, 0.5)], "cursor": ""}
        if path == "/events/EV":
            return {"event": {"event_ticker": "EV", "title": "Who wins?", "mutually_exclusive": calls.count(path) == 1,
                              "markets": ms}}
        raise AssertionError(path)
    monkeypatch.setattr(k, "kget", kget)
    state = {}
    ideas = k.arb_scan(state, 0.0, {"arb_margin": 0.02}, budget_s=5)
    assert len(ideas) == 1 and ideas[0]["side"] == "no" and ideas[0]["event"] == "EV" and state["arb_mutex"]["EV"]
    assert state["arb_cursor"] is None                                          # swept it all: start over next time
    assert k.arb_scan({}, 0.0, {"arb_margin": 0.02}, budget_s=5) == []         # not mutually exclusive: no trade
    acct = {"cash": 100.0, "positions": {}}
    assert k.trade(acct, ideas, {"max_per_trade": 5}, lambda *a: None, "PRACTICE ", 0.0) == 1
    assert set(acct["positions"]) == {"A", "B", "C"} and all(p["side"] == "no" for p in acct["positions"].values())


def test_kalshi_shows_what_each_open_bet_would_sell_for_now():
    from bot import kalshi as k
    acct = {"positions": {"T1": {"title": "NYC 70-71", "side": "yes", "price": 0.60, "count": 8, "cost": 4.94},
                          "T2": {"title": "Houston 77-78", "side": "yes", "price": 0.61, "count": 7, "cost": 4.39}}}
    cache = {"T1": {"yes_bid_dollars": "0.75"}, "T2": {"yes_bid_dollars": "0.40"}}
    m = k.marks(acct, cache)
    assert m[0]["title"] == "NYC 70-71" and abs(m[0]["now"] - (8 * 0.75 - k.fee(0.75, 8))) < 1e-9 and m[0]["change"] > 0.15
    assert m[1]["change"] < -0.35
    assert k.marks({"positions": {"T3": {"title": "x", "side": "no", "price": 0.9, "count": 5, "cost": 4.6}}}, {}) == []


def test_imagine_picks_the_next_script_writes_timed_captions_and_a_caption_to_post(tmp_path, monkeypatch):
    from bot import imagine as im
    data = {"style": "3D", "character": "a guy in a red hoodie",
            "episodes": [{"id": "a", "title": "Imagine A", "tags": "#x", "scenes": [{"say": "One. Would you? Comment.", "image": "{char} waving"}]},
                         {"id": "b", "title": "Imagine B", "scenes": []}]}
    assert im.next_episode(data, {"done": ["a"]})["id"] == "b" and im.next_episode(data, {"done": ["a", "b"]}) is None
    assert im.image_prompt(data, data["episodes"][0]["scenes"][0]) == "3D: a guy in a red hoodie waving"
    spoken = [(0.0, 0.3, "Imagine"), (0.4, 0.2, "you"), (0.7, 0.3, "wake"), (1.1, 0.2, "up"), (1.4, 0.5, "tomorrow"),
              (2.0, 0.2, "and"), (2.3, 0.2, "the"), (2.6, 0.3, "sun"), (3.0, 0.3, "never"), (3.4, 0.3, "rises")]
    words = im.mark_pauses(spoken, "Imagine you wake up tomorrow, and the sun never rises.")
    assert words[4][3] and not words[3][3]                                   # a comma after "tomorrow"
    groups = [" ".join(w[2] for w in g) for g in im.chunks(words)]
    assert groups == ["Imagine you", "wake up tomorrow", "and the sun", "never rises"]     # breaks at the comma
    jump = im.mark_pauses([(i, 0.2, w) for i, w in enumerate("You jump into the hole".split())], "You jump into the hole")
    assert [" ".join(w[2] for w in g) for g in im.chunks(jump)] == ["You jump", "into the hole"]   # never ends on "into"
    im.captions(words, tmp_path / "s.ass")
    ass = (tmp_path / "s.ass").read_text()
    cues = [l for l in ass.splitlines() if l.startswith("Dialogue: 0,")]
    assert cues[0].endswith("IMAGINE YOU") and cues[0].startswith("Dialogue: 0,0:00:00.00,0:00:00.70")
    assert cues[1].endswith("WAKE UP TOMORROW") and "AI animated" in ass
    assert len(im.mark_pauses(spoken, "too few words")[0]) == 4            # words that don't line up: no pauses known
    assert im.post_caption(data["episodes"][0]).startswith("Imagine A... One. Would you?") and "#aianimated" in im.post_caption(data["episodes"][0])


def test_imagine_renders_a_vertical_video_even_without_pictures(tmp_path, monkeypatch):
    import shutil
    import subprocess
    from bot import imagine as im
    if not shutil.which("ffmpeg"):
        pytest.skip("needs ffmpeg")
    monkeypatch.chdir(tmp_path)

    def fake_say(text, out, voice=im.VOICE):                      # 1 s of silence instead of the voice service
        subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", "1",
                        "-c:a", "libmp3lame", str(out)], check=True)
        return [(0.1, 0.3, w) for w in text.split()[:2]]
    monkeypatch.setattr(im, "say", fake_say)
    data = {"style": "3D", "character": "x", "episodes": [{"id": "t", "title": "Imagine T", "scenes": [
        {"say": "Imagine this.", "image": "a"}, {"say": "Then that.", "image": "b"}]}]}
    out = im.render(data, data["episodes"][0], tmp_path / "w", images=lambda p, o, s: False)
    info = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height", "-of", "csv=p=0",
                           str(out)], capture_output=True, text=True).stdout
    assert "video,1080,1920" in info and "audio" in info and 2.0 < im.duration(out) < 3.5


def test_imagine_publishes_the_video_and_pings_the_phone_with_the_link(tmp_path, monkeypatch):
    from bot import imagine as im
    calls = []

    class R:
        def __init__(self, code=200, body=None):
            self.status_code, self._b, self.ok, self.text = code, body or {}, code < 400, ""
        def json(self):
            return self._b
    def fake(method):
        def f(url, **kw):
            calls.append((method, url, kw))
            if method == "get":
                return R(404)
            if "uploads" in url:
                return R(201, {"browser_download_url": "https://github.com/o/r/releases/download/videos/x.mp4"})
            if url.endswith("/releases"):
                return R(201, {"upload_url": "https://uploads.github.com/repos/o/r/releases/1/assets{?name,label}", "assets": []})
            return R(200)
        return f
    for m in ("get", "post", "delete"):
        monkeypatch.setattr("requests." + m, fake(m))
    video = tmp_path / "x.mp4"
    video.write_bytes(b"fake")
    assert im.publish(video) is None                                    # no token: nothing uploaded
    monkeypatch.setenv("GITHUB_TOKEN", "t")
    monkeypatch.setenv("GITHUB_REPOSITORY", "o/r")
    link = im.publish(video)
    assert link.endswith("/videos/x.mp4") and any("uploads.github.com" in c[1] and c[2]["params"] == {"name": "x.mp4"} for c in calls)
    monkeypatch.setenv("ALERT_TARGET", "ntfy:topic123")
    ep = {"id": "x", "title": "Imagine X", "tags": "#a", "scenes": [{"say": "Would you? Comment.", "image": ""}]}
    assert im.send(link, ep)
    ping = calls[-1]
    assert ping[1] == "https://ntfy.sh/topic123" and ping[2]["headers"]["Click"] == link and b"Caption to paste" in ping[2]["data"]
    assert not im.send(None, ep)


def _swap_tx(wallet, t, mint, tokens, sol, before=0.0):
    """A wallet's own swap of SOL for `tokens` of `mint` (+ bought, - sold), as getTransaction returns it."""
    return {"blockTime": t, "transaction": {"message": {"accountKeys": [{"pubkey": wallet, "signer": True},
                                                                         {"pubkey": "POOL", "signer": False}]}},
            "meta": {"err": None, "fee": 5000, "preBalances": [10_000_000_000, 0],
                     "postBalances": [10_000_000_000 + int(sol * 1e9) - 5000, 0],
                     "preTokenBalances": [{"mint": mint, "owner": wallet, "uiTokenAmount": {"uiAmount": before}}],
                     "postTokenBalances": [{"mint": mint, "owner": wallet, "uiTokenAmount": {"uiAmount": before + tokens}}]}}


def test_wallet_records_are_scored_as_if_copied_and_only_good_ones_are_approved():
    from bot import smart_wallets as sw
    x = sw.wallet_trade(_swap_tx("W", 0, "COIN", 1000, -1.0), "W")
    assert x["mint"] == "COIN" and x["tokens"] == 1000 and abs(x["sol"] + 1.0) < 1e-9     # the fee doesn't count
    assert sw.wallet_trade(_swap_tx("W", 0, "COIN", 1000, -1.0), "SOMEONE_ELSE") is None     # not its own swap
    trades = [sw.wallet_trade(_swap_tx("W", t, "COIN", n, s, b), "W")
              for t, n, s, b in [(0, 1000, -1.0, 0), (100, 1000, -2.0, 1000), (200, -1500, 3.0, 2000), (300, -500, 0.5, 500)]]
    trips = sw.round_trips(trades)                         # first in, first out
    assert [(a, b, round(r, 6)) for a, b, r, _ in trips] == [(0, 200, 1.0), (100, 200, 0.0), (100, 300, -0.5)]
    s = sw.score(trips, cost=0.02)
    assert s["trades"] == 3 and abs(s["won"] - 1 / 3) < 1e-9 and abs(s["profit_factor"] - 0.98 / 0.54) < 1e-9
    ok, why = sw.passes(s)
    assert not ok and "only 3 finished trades" in why and "only 1 coins" in why
    good = {"trades": 30, "coins": 6, "avg": 0.02, "profit_factor": 1.5, "hold_min": 10, "weeks": 4, "good_weeks": 0.75}
    assert sw.passes(good) == (True, "passes")
    assert not sw.passes({**good, "hold_min": 0.5})[0]                                   # too fast to copy
    approved, stats = sw.approve(["A", "B", "C"], record=lambda w: {**good, "avg": 0.05} if w == "B" else good if w == "A" else s)
    assert approved == ["B", "A"] and not stats["C"]["approved"]


class _FakeLiveWallet:
    live, address = True, "BOTWALLET1111111111"

    def __init__(self, usd, price):
        self.usd, self.price, self.held, self.fail_sell, self.refreshed = usd, price, {}, False, 0

    def refresh(self):
        self.refreshed += 1

    def cash(self):
        return self.usd

    def held_raw(self, mint):
        return self.held.get(mint, 0)

    def swap(self, i, o, raw, max_cost=None):
        from bot.solbot import USDC, TradeError
        if i == USDC:
            self.usd -= raw / 1e6
            self.held[o] = int(raw / self.price[0])
            return {"in": raw, "out": self.held[o], "tx": "BUYTX"}
        if self.fail_sell:
            raise TradeError("network")
        got = self.held.pop(i) * self.price[0]
        self.usd += got / 1e6
        return {"in": raw, "out": int(got), "tx": "SELLTX"}


def test_real_money_copier_follows_only_approved_wallets_with_small_trades_and_drops_losers(tmp_path, monkeypatch):
    import json
    import time
    from bot import copytrade as ct
    from bot import solbot as sb
    monkeypatch.chdir(tmp_path)
    (tmp_path / "models").mkdir()
    (tmp_path / "models" / "smart_wallets.json").write_text(json.dumps({"wallets": {"W1": {}, "W2": {}, "W3": {}},
                                                                        "approved": ["W1", "W2"]}))
    price = [1.0]
    monkeypatch.setattr(sb, "dex_info", lambda mints: {m: {"liq": 50_000, "vol24": 1e5, "symbol": m} for m in mints})
    monkeypatch.setattr(sb, "safety_check", lambda mint, *a: (True, "ok"))
    monkeypatch.setattr(sb, "prices", lambda mints: {m: {"usdPrice": price[0], "decimals": 6} for m in mints})
    w = _FakeLiveWallet(13.64, price)
    loud = []
    c = ct.Copier({"copytrade": {"live": {"drop_after_losses": 2}}}, lambda t, m: loud.append(t), live=True, wallet=w)
    assert c.wallets == ["W1", "W2"] and c.path == ct.STATE_LIVE
    c.on_swap("W1", "AAA", 100)
    c.on_swap("W2", "BBB", 100)
    c.on_swap("W1", "CCC", 100)                                       # 2 open already: skipped
    assert set(c.positions) == {"AAA", "BBB"} and loud[0] == "COPY LIVE: BOUGHT $6.00 of AAA" and w.refreshed >= 2
    assert abs(w.usd - 1.64) < 1e-9
    price[0] = 0.5
    w.fail_sell = True
    c.on_swap("W1", "AAA", -100)                                      # the sell fails: kept and tried again
    assert c.positions["AAA"]["pending"] and not any("SOLD" in t for t in loud)
    w.fail_sell = False
    c.check_positions()                                               # AAA's retry, and BBB's -50% stop-loss
    assert not c.positions and sum("COPY LIVE: SOLD" in t for t in loud) == 2
    assert c.state["by_wallet"] == {"W1": [-0.5], "W2": [-0.5]} and not c.state.get("dropped")
    price[0] = 1.0
    c.on_swap("W1", "DDD", 100)
    price[0] = 0.5
    c.on_swap("W1", "DDD", -100)                                      # W1's 2nd loss in a row: dropped
    assert "W1" in c.state["dropped"] and loud[-1].startswith("COPY LIVE: stopped copying W1")
    price[0] = 1.0
    c.on_swap("W1", "EEE", 100)
    assert not c.positions                                            # dropped wallets aren't copied
    w.usd = 2.0
    c.on_swap("W2", "FFF", 100)                                       # under $3: stops buying, one ping
    c.on_swap("W2", "GGG", 100)
    assert not c.positions and sum("paused" in t for t in loud) == 1
    c.save()
    state = json.loads((tmp_path / "copytrade_state_live.json").read_text())
    lines = ct.report_lines(state, time.time() + 60, 24, c.value(), live=True)
    assert lines[0].startswith("COPY LIVE") and "3 trades" in lines[0] and "$2.00" in lines[0]
    assert not (tmp_path / "copytrade_state.json").exists()           # the practice account's file is separate


def test_one_listener_feeds_the_practice_and_the_real_money_copier(tmp_path, monkeypatch):
    import json
    from bot import copytrade as ct
    from bot import smart_wallets as sw
    monkeypatch.chdir(tmp_path)
    (tmp_path / "models").mkdir()
    (tmp_path / "models" / "smart_wallets.json").write_text(json.dumps({"wallets": {"W1": {}, "W2": {}}, "approved": ["W1", "W9"]}))
    practice = ct.Copier({}, lambda t, m: None)
    real = ct.Copier({}, lambda t, m: None, live=True, wallet=_FakeLiveWallet(10, [1.0]))
    practice.others.append(real)
    assert practice.watched() == ["W1", "W2", "W9"]
    monkeypatch.setattr(sw, "rpc", lambda method, params: {"tx": params[0]})
    monkeypatch.setattr(ct, "wallet_swaps", lambda tx, w: [("COIN", 5.0)])
    got = []
    practice.on_swap = lambda w, m, ch, sig: got.append(("practice", w))

    def boom(w, m, ch, sig):
        got.append(("real", w))
        raise RuntimeError("one account's problem doesn't stop the other")
    real.on_swap = boom
    for wallet in ("W1", "W2", "W9"):
        practice.handle(wallet, "SIG")
    assert got == [("practice", "W1"), ("real", "W1"), ("practice", "W2"), ("real", "W9")]
    practice.save()
    assert (tmp_path / "copytrade_state.json").exists() and (tmp_path / "copytrade_state_live.json").exists()


def test_empty_token_accounts_are_closed_to_get_the_deposit_back():
    import base64
    from solders.keypair import Keypair
    from solders.transaction import Transaction
    from bot import solbot as sb
    kp = Keypair()
    ids = {k: str(Keypair().pubkey()) for k in ("usdc", "coin", "full", "ice", "t22")}

    def acct(key, mint, amount, state="initialized"):
        return {"pubkey": ids[key], "account": {"data": {"parsed": {"info": {
            "mint": mint, "state": state, "tokenAmount": {"amount": amount}}}}}}
    accounts = {sb.TOKEN_PROGRAMS[0]: [acct("usdc", sb.USDC, "0"), acct("coin", "COIN", "0"), acct("full", "FULL", "5"),
                                       acct("ice", "ICE", "0", "frozen")],
                sb.TOKEN_PROGRAMS[1]: [acct("t22", "T22", "0")]}
    sent = []

    def rpc(method, params):
        if method == "getTokenAccountsByOwner":
            assert params[0] == str(kp.pubkey())
            return {"value": accounts[params[1]["programId"]]}
        if method == "getLatestBlockhash":
            return {"value": {"blockhash": "11111111111111111111111111111111"}}
        assert method == "sendTransaction"
        sent.append(Transaction.from_bytes(base64.b64decode(params[0])))
        return "SIG"
    assert sb.close_empty_accounts(kp, rpc=rpc) == 2                   # never USDC, a coin it still holds, or a frozen one
    assert len(sent) == 2
    for tx, key in zip(sent, ("coin", "t22")):
        keys = [str(k) for k in tx.message.account_keys]
        ix = tx.message.instructions[0]
        assert len(tx.message.instructions) == 1 and bytes(ix.data) == bytes([9])
        assert keys[ix.accounts[0]] == ids[key] and keys[0] == str(kp.pubkey())   # deposit goes back to the wallet
    sent[0].verify()                                                  # signed by the bot's wallet


def test_copytrade_forgive_puts_a_dropped_wallet_back_once(tmp_path, monkeypatch):
    import json
    import bot.copytrade as ct
    monkeypatch.chdir(tmp_path)
    w = "71pAfN1nJhcLaezSRYvwdsNFE9PnY9hNfcxB4nZ1gdAp"
    ct.WALLETS.parent.mkdir(parents=True, exist_ok=True)
    ct.WALLETS.write_text(json.dumps({"wallets": {w: {}}, "approved": [w]}))
    ct.STATE_LIVE.write_text(json.dumps({"dropped": {w: 1.0}, "by_wallet": {w: [-0.01, -0.02, -0.03, -0.04]}}))

    class Wallet:
        def cash(self):
            return 20.0

    told = []
    settings = {"copytrade": {"live": {"enabled": True, "forgive": [w]}}}
    c = ct.Copier(settings, lambda t, m, *a: told.append(t), live=True, wallet=Wallet())
    assert w not in c.state["dropped"] and c.state["by_wallet"][w] == [] and any("again" in t for t in told)
    c.state["dropped"][w] = 2.0                       # dropped again later: stays dropped
    c.save()
    c2 = ct.Copier(settings, lambda t, m, *a: told.append(t), live=True, wallet=Wallet())
    assert w in c2.state["dropped"]


def test_copytrade_live_budget_is_its_own_money_and_stops_under_the_limit(tmp_path, monkeypatch):
    import json
    import bot.copytrade as ct
    monkeypatch.chdir(tmp_path)
    w = "71pAfN1nJhcLaezSRYvwdsNFE9PnY9hNfcxB4nZ1gdAp"
    ct.WALLETS.parent.mkdir(parents=True, exist_ok=True)
    ct.WALLETS.write_text(json.dumps({"wallets": {w: {}}, "approved": [w]}))

    class Wallet:                                     # the shared wallet holds $113.64 (another bot's $13.64 too)
        address = "Bot1111111111111111111111111111111111111111"

        def cash(self):
            return 113.64

    told = []
    settings = {"copytrade": {"live": {"enabled": True, "budget": 100, "stop_below": 70}}}
    c = ct.Copier(settings, lambda t, m, *a: told.append(t), live=True, wallet=Wallet())
    assert c.wallet.cash() == 100 and c.value() == 100 and any("budget set to $100" in t for t in told)
    c.state["cash"] = 65.0                            # lost $35 of it
    assert c.value() < float(c.cfg["stop_below"])
    c.save()
    told.clear()
    c2 = ct.Copier(settings, lambda t, m, *a: told.append(t), live=True, wallet=Wallet())
    assert c2.wallet.cash() == 65.0 and not told      # same budget: the ledger carries on, no reset


def test_autotrade_practice_needs_no_key_and_trades_pretend_money(tmp_path, monkeypatch):
    at, holds, sent, tell = _autotrade_setup(tmp_path, monkeypatch, mode="practice")
    monkeypatch.delenv("COINBASE_API_KEY", raising=False)
    ex = FakeCoinbase()
    status = at.run(exchange=ex, tell=tell)
    assert not ex.orders and status.startswith("PRACTICE:")
    assert sent[0] == "PRACTICE: Auto-trader started with pretend money"
    assert any(t.startswith("PRACTICE: BOUGHT $50.00 of BTC-USD") for t in sent)
    holds["BTC-USD"] = False
    at.run(exchange=ex, tell=tell)
    assert any(t.startswith("PRACTICE: SOLD BTC-USD") for t in sent) and not ex.orders


def test_copytrade_live_stops_at_market_value_and_ignores_drops_when_off(tmp_path, monkeypatch):
    import json
    import bot.copytrade as ct
    import bot.solbot as sb
    monkeypatch.chdir(tmp_path)
    w = "71pAfN1nJhcLaezSRYvwdsNFE9PnY9hNfcxB4nZ1gdAp"
    ct.WALLETS.parent.mkdir(parents=True, exist_ok=True)
    ct.WALLETS.write_text(json.dumps({"wallets": {w: {}}, "approved": [w]}))

    class Wallet:
        address = "Bot1111111111111111111111111111111111111111"

        def cash(self):
            return 500.0

    told = []
    settings = {"copytrade": {"live": {"enabled": True, "budget": 100, "stop_below": 70, "drop_after_losses": 0,
                                       "trade_hours": [11, 17]}}}
    c = ct.Copier(settings, lambda t, m, *a: told.append(t), live=True, wallet=Wallet(), now=lambda: 1_800_000_000.0)
    c.state["dropped"] = {w: 1.0}
    assert not int(c.cfg["drop_after_losses"])                       # drops are ignored while the rule is off
    c.state["cash"] = 40.0                                           # $40 cash + a coin bought for $40, now worth $20
    c.positions["MINT"] = {"name": "X", "raw": 10_000_000, "decimals": 6, "cost": 40.0, "entry": 4.0, "t": 1_800_000_000.0,
                           "wallets": [w]}
    sold = []
    monkeypatch.setattr(sb, "prices", lambda mints: {"MINT": {"usdPrice": 2.0}})
    monkeypatch.setattr(ct.Copier, "sell", lambda self, mint, why: sold.append((mint, why)) or self.positions.pop(mint) or True)
    c.check_positions()                                              # $40 + $20 = $60, under the $70 stop
    assert c.state["halted"] and sold and any("STOPPED at $60.00" in t for t in told)
    hour = __import__("datetime").datetime.fromtimestamp(1_800_000_000.0, __import__("zoneinfo").ZoneInfo("America/Chicago")).hour
    assert c.in_trade_hours() == (11 <= hour < 17)


def test_copytrade_live_can_follow_every_practice_wallet(tmp_path, monkeypatch):
    import json
    import bot.copytrade as ct
    monkeypatch.chdir(tmp_path)
    ct.WALLETS.parent.mkdir(parents=True, exist_ok=True)
    ct.WALLETS.write_text(json.dumps({"wallets": {"A": {}, "B": {}, "C": {}}, "approved": ["C"]}))

    class Wallet:
        address = "Bot1111111111111111111111111111111111111111"

        def cash(self):
            return 100.0

    base = {"enabled": True, "budget": 100}
    only = ct.Copier({"copytrade": {"live": base}}, lambda *a: None, live=True, wallet=Wallet())
    every = ct.Copier({"copytrade": {"live": {**base, "follow_all": True}}}, lambda *a: None, live=True, wallet=Wallet())
    practice = ct.Copier({"copytrade": {}}, lambda *a: None)
    assert only.wallets == ["C"] and every.wallets == practice.wallets == ["A", "B", "C"]


def test_wallet_styles_label_each_buy_and_grade_style_by_time_of_day():
    import datetime
    import numpy as np
    import pandas as pd
    from bot import wallet_styles as ws

    assert ws.entry_style(0.5, 0.0, 0.0) == "launch sniper" and ws.entry_style(-3, 0.5, 0.0) == "launch sniper"
    assert ws.entry_style(30, -0.2, 0.0) == "dip buyer" and ws.entry_style(30, 0.0, -0.4) == "dip buyer"
    assert ws.entry_style(30, 0.3, 0.0) == "pump chaser" and ws.entry_style(30, 0.05, 0.1) == "quiet buyer"
    assert ws.style_from_dex({"age_h": 50, "h1": -20, "h6": 0}) == "dip buyer" and ws.style_from_dex(None) is None
    assert ws.hold_style(5) == ws.HOLDS[0] and ws.hold_style(60) == "holds hours" and ws.hold_style(900) == "holds days"
    ct_ = datetime.timezone(datetime.timedelta(hours=-6))                  # Milwaukee in November
    noon = datetime.datetime(2026, 11, 2, 12, 0, tzinfo=ct_).timestamp()   # a Monday
    assert ws.slot_of(noon) == "midday" and ws.slot_of(noon - 13 * 3600) == "overnight" and ws.day_of(noon) == "Mon"

    # Wallet D buys 25 coins at midday right after a 30% drop and sells +30%; wallet P buys 25 in the morning
    # after a 40% run-up and sells -20%.
    buys = {}
    def trades_of(w):
        out = []
        for i in range(25):
            t = noon + i * 86400 - (4 * 3600 if w == "P" else 0)
            m = f"{w}{i}"
            buys[m] = (t, w)
            out += [{"t": t, "mint": m, "tokens": 100.0, "sol": -1.0, "usdc": 0.0},
                    {"t": t + 3 * 3600, "mint": m, "tokens": -100.0, "sol": 1.3 if w == "D" else 0.8, "usdc": 0.0}]
        return out
    coins = lambda mints: {m: {"pool": "pool_" + m, "created": buys[m][0] - 10 * 86400, "mcap": 2e6, "price": 1.0,
                               "symbol": m} for m in mints}
    reads = []
    def read_chart(pool, before):
        reads.append(pool)
        t, w = buys[pool[5:]]
        idx = np.arange(t - 86400, t + 86400, 300.0)
        before_px = 1.0 if w == "D" else 0.6
        close = np.where(idx < t - 1800, before_px, 0.7 if w == "D" else 0.84)
        return pd.DataFrame({"close": close, "high": close}, index=idx)
    sol = pd.Series(np.linspace(100, 200, 24 * 40), index=noon - 3 * 86400 + 3600.0 * np.arange(24 * 40))   # rising
    res = ws.build(["D", "P"], trades_of=trades_of, coin_info=coins, read_chart=read_chart, practice={}, sol=sol)
    d, p = res["wallets"]["D"], res["wallets"]["P"]
    assert d["main_style"] == "dip buyer" and d["mix"]["dip buyer"] == 1.0 and d["hold"] == "holds hours"
    assert p["main_style"] == "pump chaser" and abs(d["avg"] - 0.28) < 1e-9 and abs(p["avg"] + 0.22) < 1e-9
    assert abs(res["rows"][0]["mcap"] - 2e6 * 0.7) < 1 and len(reads) == 50 and res["charts_read"] == 50
    book = res["playbook"]
    assert book["by_style_slot"]["dip buyer|midday"]["verdict"] == "GO"
    assert book["by_style_slot"]["pump chaser|morning"]["verdict"] == "AVOID"
    assert book["by_style_slot"]["dip buyer|evening"] == {"n": 0}
    assert ws.verdict("pump chaser", noon - 4 * 3600, book) == "AVOID" and ws.verdict("dip buyer", noon, book) == "GO"
    assert ws.verdict("quiet buyer", noon, book) == "not sure yet" and ws.verdict(None, noon, book) == "not sure yet"
    # each wallet's own record: a wallet with one is judged only by it; a wallet without one by everyone's
    assert book["by_wallet"]["D"]["dip buyer|midday"]["verdict"] == "GO" and "pump chaser|morning" not in book["by_wallet"]["D"]
    assert ws.verdict("pump chaser", noon - 4 * 3600, book, "D") == "not sure yet"
    assert ws.verdict("pump chaser", noon - 4 * 3600, book, "P") == "AVOID"
    assert ws.verdict("pump chaser", noon - 4 * 3600, book, "nobody") == "AVOID"
    text = ws.report_text(res)
    assert "D…D: mostly DIP BUYER (100%)" in text
    assert "GO dip buyer midday" in text and "AVOID pump chaser morning" in text and "does NOT use it yet" in text
    small = ws.grade([0.5] * 19)
    assert small["verdict"] == "not sure yet" and small["n"] == 19          # 19 trades: too few to call
    assert book["by_mood"]["SOL up"]["n"] == 50 and book["by_mood"]["SOL down"] == {"n": 0}
    assert len(book["by_date"]) == 25 and "trades on 25 different days" in text and "DAYS: 0 of 0" not in text
    assert res["rows"][0]["sol24"] > 0 and res["rows"][0]["date"]
    one_day = ws.grade([0.5] * 30, [f"C{i}" for i in range(30)], days=["2026-11-03"] * 15 + ["2026-11-04"] * 15)
    assert one_day["verdict"] == "not sure yet" and one_day["days"] == 2       # 2 good days: not enough to call
    trips = [(noon + d * 86400 + k * 60, noon + d * 86400 + k * 60 + 600, 0.1, "M") for d in range(3) for k in range(10)]
    picked = ws.spread(trips, 6)
    assert len(picked) == 6 and len({ws.date_of(x[0]) for x in picked}) == 3     # spread over all 3 days
    assert abs(ws.sol_change(sol, noon) - (sol[sol.index <= noon].iloc[-1] / sol[sol.index <= noon - 86400].iloc[-1] - 1)) < 1e-12
    one_coin = ws.grade([0.5] * 30, ["PEAK"] * 30)
    assert one_coin["verdict"] == "not sure yet" and one_coin["coins"] == 1  # one coin's big run: can't be sure
    lucky = ws.grade([2.0] * 3 + [-0.1] * 27, [f"C{i}" for i in range(30)])
    assert lucky["avg"] > 0 and lucky["verdict"] == "not sure yet"          # 3 big wins, 27 losers: not sure


def test_copier_tags_each_buy_with_its_style_and_live_can_skip_what_the_playbook_avoids(tmp_path, monkeypatch):
    import datetime
    import json
    from bot import copytrade as ct
    from bot import solbot as sb
    from bot import wallet_styles as ws
    monkeypatch.chdir(tmp_path)
    (tmp_path / "models").mkdir()
    (tmp_path / "models" / "smart_wallets.json").write_text(json.dumps({"wallets": {"W1": {}}, "approved": ["W1"]}))
    (tmp_path / "models" / "wallet_styles.json").write_text(json.dumps({"playbook": {"by_style_slot": {
        "pump chaser|midday": {"n": 30, "verdict": "AVOID"}, "dip buyer|midday": {"n": 30, "verdict": "GO"}}}}))
    noon = datetime.datetime(2026, 11, 2, 12, 0, tzinfo=datetime.timezone(datetime.timedelta(hours=-6))).timestamp()
    price = [1.0]
    moves = {"PUMP": 40, "DIP": -25}
    monkeypatch.setattr(sb, "dex_info", lambda mints: {m: {"liq": 50_000, "vol24": 1e5, "symbol": m, "age_h": 30,
                                                           "h1": moves[m], "h6": 0} for m in mints})
    monkeypatch.setattr(sb, "safety_check", lambda mint, *a: (True, "ok"))
    monkeypatch.setattr(sb, "prices", lambda mints: {m: {"usdPrice": price[0], "decimals": 6} for m in mints})
    off = ct.Copier({"copytrade": {}}, lambda *a: None, live=True, wallet=_FakeLiveWallet(50, price), now=lambda: noon)
    off.on_swap("W1", "PUMP", 100)                                   # playbook off: copied, tagged
    assert off.positions["PUMP"]["style"] == "pump chaser"
    buy = off.state["trades"][-1]
    assert buy["style"] == "pump chaser" and buy["playbook"] == "AVOID" and buy["mint"] == "PUMP"
    on = ct.Copier({"copytrade": {"live": {"playbook": True}}}, lambda *a: None, live=True,
                   wallet=_FakeLiveWallet(50, price), now=lambda: noon)
    on.state["positions"] = on.positions = {}
    on.on_swap("W1", "PUMP", 100)                                    # playbook on: AVOID cell skipped
    on.on_swap("W1", "DIP", 100)                                     # GO cell copied
    assert set(on.positions) == {"DIP"}
    price[0] = 1.2
    on.on_swap("W1", "DIP", -100)
    rows = ws.practice_rows(on.state)
    assert rows and rows[0]["style"] == "dip buyer" and rows[0]["slot"] == "midday" and rows[0]["ret"] > 0.15
    lines = ct.style_lines(on.state)
    assert any(l.startswith("  style dip buyer: 1 trades, 1 won") for l in lines)
    assert any(l.startswith("  playbook said GO: 1 trades") for l in lines)


def test_copy_live_can_follow_only_chosen_wallets_judged_by_their_own_record(tmp_path, monkeypatch):
    import datetime
    import json
    from bot import copytrade as ct
    from bot import solbot as sb
    monkeypatch.chdir(tmp_path)
    (tmp_path / "models").mkdir()
    (tmp_path / "models" / "smart_wallets.json").write_text(json.dumps({"wallets": {"W1": {}, "W2": {}},
                                                                        "approved": ["W1"]}))
    (tmp_path / "models" / "wallet_styles.json").write_text(json.dumps({"playbook": {
        "by_style_slot": {"dip buyer|overnight": {"n": 60, "verdict": "AVOID"}},          # everyone's overnight dips lose
        "by_wallet": {"HD": {"quiet buyer|overnight": {"n": 30, "verdict": "AVOID"}}}}}))  # HD's own record differs
    night = datetime.datetime(2026, 11, 2, 23, 51, tzinfo=datetime.timezone(datetime.timedelta(hours=-6))).timestamp()
    price = [1.0]
    moves = {"DIP": (-17, 47), "CALM": (0, 0)}
    monkeypatch.setattr(sb, "dex_info", lambda mints: {m: {"liq": 50_000, "vol24": 1e5, "symbol": m, "age_h": 15,
                                                           "h1": moves[m][0], "h6": moves[m][1]} for m in mints})
    monkeypatch.setattr(sb, "safety_check", lambda mint, *a: (True, "ok"))
    monkeypatch.setattr(sb, "prices", lambda mints: {m: {"usdPrice": price[0], "decimals": 6} for m in mints})
    cfg = {"copytrade": {"live": {"only": ["HD"], "follow_all": True, "playbook": True}}}
    c = ct.Copier(cfg, lambda *a: None, live=True, wallet=_FakeLiveWallet(50, price), now=lambda: night)
    assert c.wallets == ["HD"]                                       # only HD, even though it isn't in the finder's list
    practice = ct.Copier({"copytrade": {}}, lambda *a: None, now=lambda: night)
    practice.others.append(c)
    assert "HD" in practice.watched()                                # still listened to
    c.on_swap("HD", "DIP", 100)                                      # its 11:51 pm dip buy: copied (its own record)
    c.on_swap("HD", "CALM", 100)                                     # its own record says skip quiet overnight buys
    assert set(c.positions) == {"DIP"} and c.state["trades"][-1]["playbook"] == "not sure yet"
    assert ct.Copier({"copytrade": {"live": {}}}, lambda *a: None, live=True, wallet=_FakeLiveWallet(50, price),
                     now=lambda: night).wallets == ["W1"]            # without `only`: the approved ones, as before
    # switching to `only` while holding a coin another wallet bought: still copies that wallet's SELL, never its buys
    c.state["positions"]["OLD"] = {"wallets": ["W2"], "tokens": 1.0, "cost": 1.0, "entry": 1.0, "t": night}
    c.save()
    c2 = ct.Copier(cfg, lambda *a: None, live=True, wallet=_FakeLiveWallet(50, price), now=lambda: night)
    assert c2.wallets == ["HD", "W2"] and c2.buy_from == {"HD"}
    c2.on_swap("W2", "NEWCOIN", 100)
    assert "NEWCOIN" not in c2.positions
    # anytime: HD at every hour, the other wallets only in trade_hours
    cfg = {"copytrade": {"live": {"follow_all": True, "trade_hours": [11, 17], "anytime": ["HD"], "playbook": True}}}
    clock = [night]
    m = ct.Copier(cfg, lambda *a: None, live=True, wallet=_FakeLiveWallet(50, price), now=lambda: clock[0])
    m.state["positions"] = m.positions = {}
    assert m.wallets == ["W1", "W2", "HD"]
    m.on_swap("W1", "CALM", 100)                                     # 11:51 pm: not W1's hours
    m.on_swap("HD", "DIP", 100)                                      # HD: any hour
    assert set(m.positions) == {"DIP"}
    clock[0] = night - 11 * 3600 - 51 * 60 + 60 * 60                 # 1 pm
    m.on_swap("W1", "CALM", 100)
    assert set(m.positions) == {"DIP", "CALM"}


def test_copy_live_bad_day_brake_stops_buying_after_the_days_limit(tmp_path, monkeypatch):
    import datetime
    import json
    from bot import copytrade as ct
    from bot import solbot as sb
    monkeypatch.chdir(tmp_path)
    (tmp_path / "models").mkdir()
    (tmp_path / "models" / "smart_wallets.json").write_text(json.dumps({"wallets": {"W1": {}}, "approved": ["W1"]}))
    noon = datetime.datetime(2026, 11, 2, 12, 0, tzinfo=datetime.timezone(datetime.timedelta(hours=-6))).timestamp()
    clock = [noon]
    price = [1.0]
    monkeypatch.setattr(sb, "dex_info", lambda mints: {m: {"liq": 50_000, "vol24": 1e5, "symbol": m} for m in mints})
    monkeypatch.setattr(sb, "safety_check", lambda mint, *a: (True, "ok"))
    monkeypatch.setattr(sb, "prices", lambda mints: {m: {"usdPrice": price[0], "decimals": 6} for m in mints})
    told = []
    c = ct.Copier({"copytrade": {"live": {"max_daily_loss": 5, "anytime": ["HD"]}}}, lambda t, m: told.append(t), live=True,
                  wallet=_FakeLiveWallet(50, price), now=lambda: clock[0])
    for coin in ("A", "B"):                                          # two $6 trades that halve: -$6 today
        price[0] = 1.0
        c.on_swap("W1", coin, 100)
        price[0] = 0.5
        c.on_swap("W1", coin, -100)
    assert abs(c.lost_today() - 6) < 0.01
    price[0] = 1.0
    c.on_swap("W1", "C", 100)
    c.on_swap("W1", "D", 100)
    assert not c.positions and sum("bad-day brake" in t for t in told) == 1  # no buys, one ping
    assert "except HD…HD" in told[-1]
    c.on_swap("HD", "H", 100)                                        # an anytime wallet keeps being copied
    assert set(c.positions) == {"H"}
    clock[0] += 86400                                                # tomorrow: buying again
    c.on_swap("W1", "E", 100)
    assert "E" in c.positions and c.lost_today() == 0


def test_callouts_record_each_callout_score_sources_and_ping_coins_called_by_two():
    from bot import callouts as co

    st = {}
    info = {"A": {"price": 1.0, "liq": 50_000, "mcap": 1e6, "age_h": 3, "symbol": "AAA", "name": "Alpha"},
            "B": {"price": 2.0, "liq": 5_000, "mcap": 1e5, "age_h": 1, "symbol": "BBB", "name": "Beta"}}
    px = {"now": info}
    price_of = lambda mints: {m: px["now"][m] for m in mints if m in px["now"]}
    told = []
    cfg = co.load_settings("nope.yaml")
    co.check(st, cfg, 0.0, lambda t, m: told.append(t), [("A", "boost", ""), ("B", "boost", ""), ("X", "tg:c", "")],
             price_of, safe=lambda m: {"red": [], "green": ["an X account"], "score": 1, "desc": ""})
    assert set(st["seen"]) == {"A", "B"} and not told                       # X has no pool; one source each: no ping
    co.check(st, cfg, 600.0, lambda t, m: told.append(t), [("A", "trending", ""), ("B", "trending", "")],
             price_of, safe=lambda m: {"red": [], "green": ["an X account"], "score": 1, "desc": ""})
    assert told == ["📣 Callout: AAA (2 sources)"]                          # B's pool is too small to ping
    co.check(st, cfg, 900.0, lambda t, m: told.append(t), [("A", "tg:c", "")], price_of, safe=lambda m: {"red": [], "green": ["an X account"], "score": 1, "desc": ""})
    assert len(told) == 1                                                   # each coin once
    px["now"] = {"A": {**info["A"], "price": 3.0}, "B": {**info["B"], "liq": 100}}
    co.check(st, cfg, 3600.0 + 60, None, [], price_of)
    assert st["seen"]["A"]["later"]["1h"][1] == 3.0 and st["seen"]["B"]["later"]["1h"][1] == 0.0   # B's pool died
    board = co.scoreboard(st)
    assert abs(board["boost"]["1h"]["avg"] - ((3 * 0.98 - 1) + (0 - 1)) / 2) < 1e-9
    assert board["2+ sources"]["1h"]["doubled"] == 0.5 and board["trending"]["n"] == 2
    co.check(st, cfg, 25 * 3600.0, None, [], price_of)
    assert not st["seen"] and len(st["record"]) == 2                        # finished coins move to the record
    assert "6h later" not in co.report_text(st) or "boost" in co.report_text(st)
    page = ('<div class="tgme_widget_message x"><time datetime="2026-11-06T20:00:00+00:00"></time>'
            '<div>CA: 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU send it</div></div>')

    class R:
        text = page
    import requests
    orig = requests.get
    requests.get = lambda *a, **k: R()
    try:
        assert co.telegram("calls", 0)[0][:2] == ("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", "tg:calls")
        assert co.telegram("calls", 2e9) == []                              # older than the last check: skipped
    finally:
        requests.get = orig


def test_callout_purpose_check_flags_dump_setups_and_lists_a_real_projects_footprint():
    from bot import callouts as co

    clean_rug = {"token": {"supply": 1_000_000}, "creatorBalance": 0, "graphInsidersDetected": 0, "totalHolders": 2400,
                 "markets": [{"lp": {"lpLockedPct": 100}}], "topHolders": [{"pct": 4.0, "address": "w1"}], "risks": []}
    day = 86_400_000
    pair = {"priceChange": {"h1": 12, "h6": 40}, "txns": {"h1": {"buys": 80, "sells": 60}}, "liquidity": {"usd": 150_000},
            "marketCap": 2_000_000, "volume": {"h24": 500_000}, "pairCreatedAt": __import__("time").time() * 1000 - 5 * day,
            "info": {"websites": [{"url": "https://realproject.example"}, {"url": "https://github.com/x/y"}],
                     "socials": [{"type": "twitter", "url": "https://x.com/p"}, {"type": "telegram", "url": "https://t.me/p"}],
                     "description": "A game where you stake memes"}}
    v = co.vet("M", clean_rug, pair, loads=lambda u: "realproject" in u)
    assert v["red"] == [] and v["score"] == 6 and "code or docs" in v["green"] and "2,400 holders" in v["green"]
    assert "Purpose check 6/6" in co.vet_line(v) and "stake memes" in co.vet_line(v)
    dumpy = {**clean_rug, "creatorBalance": 120_000, "graphInsidersDetected": 8, "totalHolders": 150,
             "markets": [{"lp": {"lpLockedPct": 20}}]}
    late = {**pair, "priceChange": {"h1": 250, "h6": 900}, "txns": {"h1": {"buys": 10, "sells": 45}},
            "liquidity": {"usd": 30_000}, "marketCap": 3_000_000, "info": {}}     # a 1% pool
    r = co.vet("M", dumpy, late, loads=lambda u: False)
    text = " | ".join(r["red"])
    for bit in ("insider wallets", "creator still holds 12%", "isn't locked", "already pumped", "sold off",
                "only 150 holders", "thin pool"):
        assert bit in text, bit
    assert r["score"] <= 1 and "pure speculation" in co.vet_line(r)
    assert not co.site_loads("https://x.com/someone")                      # a social profile isn't a website
    big = {**clean_rug, "graphInsidersDetected": 5000, "totalHolders": 1_000_000}
    assert co.vet("M", big, {**pair, "marketCap": 400_000_000}, loads=lambda u: True)["red"] == []   # a sliver: fine


def test_kalshi_maker_bids_rest_at_the_bid_and_fill_only_when_someone_sells_below():
    from bot import kalshi as k

    mk = lambda t, bid, ask: {"ticker": t, "yes_sub_title": t, "yes_bid_dollars": str(bid), "yes_ask_dollars": str(ask)}
    ev = {"event_ticker": "EV", "title": "Chicago high Nov 9?",
          "markets": [mk("FAV", 0.66, 0.69), mk("MID", 0.20, 0.23), mk("LOW", 0.03, 0.05)]}
    views = [(ev, {"tomorrow": True})]
    acct = {"cash": 100.0, "positions": {}}
    prints = {"FAV": []}
    told = []
    trades_of = lambda t, since: [p for p in prints.get(t, []) if p["t"] > since]
    assert k.maker_step(acct, views, k.STRATEGIES["M"]["rules"], {"max_per_trade": 5}, lambda *a: told.append(a), 100.0,
                        trades_of) == 0
    assert acct["resting"]["FAV"]["price"] == 0.66 and not acct["positions"]            # resting, not bought
    prints["FAV"] = [{"t": 150.0, "yes_price_dollars": "0.66"}]                           # a trade AT our price: not enough
    ev["markets"][0] = mk("FAV", 0.67, 0.70)
    assert k.maker_step(acct, views, k.STRATEGIES["M"]["rules"], {"max_per_trade": 5}, lambda *a: told.append(a), 200.0,
                        trades_of) == 0
    assert acct["resting"]["FAV"]["price"] == 0.67                                     # re-priced to the new best bid
    prints["FAV"].append({"t": 250.0, "yes_price_dollars": "0.65"})                       # someone sold below us: filled
    assert k.maker_step(acct, views, k.STRATEGIES["M"]["rules"], {"max_per_trade": 5}, lambda *a: told.append(a), 300.0,
                        trades_of) == 1
    p = acct["positions"]["FAV"]
    assert p["count"] == 7 and p["price"] == 0.67 and abs(p["cost"] - (7 * 0.67 + k.maker_fee(0.67, 7))) < 1e-9
    assert not acct["resting"] and told
    acct2 = {"cash": 100.0, "positions": {}}
    k.maker_step(acct2, views, k.STRATEGIES["M"]["rules"], {}, lambda *a: None, 100.0, lambda t, s: [])
    k.maker_step(acct2, [(ev, {"tomorrow": False})], k.STRATEGIES["M"]["rules"], {}, lambda *a: None, 200.0,
                 lambda t, s: [])
    assert not acct2["resting"] and not acct2["positions"]                              # the day began: cancelled
    wide = {**ev, "markets": [mk("FAV", 0.62, 0.90)]}
    acct3 = {"cash": 100.0, "positions": {}}
    k.maker_step(acct3, [(wide, {"tomorrow": True})], k.STRATEGIES["M"]["rules"], {}, lambda *a: None, 1.0, lambda t, s: [])
    assert not acct3.get("resting")                                                    # a 28c spread: no bid


def _pump_trade(mint_b, sol, tok, buy, user_b, ts, vs, vt, rs, fee_bps=95, creator_bps=5):
    import hashlib
    import struct
    raw = hashlib.sha256(b"event:TradeEvent").digest()[:8] + mint_b + struct.pack("<QQ", int(sol * 1e9), int(tok * 1e6))
    raw += bytes([1 if buy else 0]) + user_b + struct.pack("<qQQQQ", ts, int(vs * 1e9), int(vt * 1e6), int(rs * 1e9), 0)
    raw += b"\x00" * 32 + struct.pack("<QQ", fee_bps, 0) + b"\x00" * 32 + struct.pack("<QQ", creator_bps, 0)
    import base64
    return "Program data: " + base64.b64encode(raw).decode()


def test_launch_lab_decodes_pump_trades_and_prices_fills_on_the_curve_with_delays_and_fees():
    from bot import launch_lab as ll

    line = _pump_trade(b"\x01" * 32, 1.0, 34_000_000, True, b"\x02" * 32, 1_800_000_000, 31.0, 1_039_000_000, 1.0)
    e = ll.decode(line)
    assert e["kind"] == "trade" and e["buy"] and abs(e["sol"] - 1.0) < 1e-9 and abs(e["vsol"] - 31.0) < 1e-6
    assert abs(e["fee"] - 0.01) < 1e-12 and e["mint"] == ll.b58(b"\x01" * 32)
    tok = ll.buy_tokens(31.0, 1_039_000_000, 1.0, 0.01)
    back = ll.sell_sol(31.0 + 0.99, 1_039_000_000 - tok, tok, 0.01)
    assert 0.97 < back < 0.99                                              # a round trip costs the two fees
    lab = ll.Lab(sol_usd=200.0)
    ev = lambda vs, vt, rs, sol=0.5, buy=True, user=b"\x03" * 32: ll.decode(
        _pump_trade(b"\x09" * 32, sol, 1e6, buy, user, 1, vs, vt, rs))
    lab.event(100.0, ev(31.0, 1_039_000_000, 1.0, sol=1.0))                 # launch (the dev's buy)
    a = lab.accts["snipe"]
    assert len(a.pending) == 1 and a.cash == 750.0 and not a.positions         # ordered, not yet filled
    lab.event(101.0, ev(32.0, 1_006_000_000, 2.0))                          # too soon: still waiting
    assert not a.positions
    lab.event(101.6, ev(33.0, 975_000_000, 3.0))                            # 1.6 s after the signal: filled here
    p = a.positions[ll.b58(b"\x09" * 32)]
    assert abs(p["entry"] - 33.0 / 975_000_000) < 1e-15 and p["lag"] == 1.6
    lab.event(110.0, ev(70.0, 460_000_000, 40.0, sol=5.0))                  # price way up: take profit (+100%+)
    assert a.positions[ll.b58(b"\x09" * 32)].get("selling")
    lab.event(111.2, ev(71.0, 453_000_000, 41.0))
    assert a.n == 1 and a.wins == 1 and a.pnl > 200 and not a.positions
    assert "Snipe every new coin: last 1 h 1 trades, 1-0" in lab.board(112.0) and "Since it started: 1 trades, 100% won" in lab.board(112.0)
    lab.event(112.0, ev(80.0, 400_000_000, 85.0))                           # the curve completes: graduated
    for acct in lab.accts.values():
        assert not acct.positions and not acct.pending                     # everything sold or refunded
    snap = lab.snapshot()
    assert snap["accounts"]["snipe"]["n"] == 1 and snap["accounts"]["snipe"]["cash"] > 1000
    st = lab.to_state(200.0)
    assert st["accounts"]["snipe"]["n"] == 1 and all(v["cash"] > 0 for v in st["accounts"].values())


def test_launch_lab_follows_whales_and_momentum_only_with_enough_buyers():
    from bot import launch_lab as ll

    lab = ll.Lab(sol_usd=200.0)
    mint = b"\x07" * 32
    ev = lambda vs, vt, rs, sol=0.3, buy=True, u=0: ll.decode(_pump_trade(mint, sol, 1e6, buy, bytes([u]) * 32, 1, vs, vt, rs))
    lab.event(0.0, ev(31.0, 1_039_000_000, 1.0, sol=1.0, u=200))
    for i in range(20):                                                     # 20 different buyers, price climbing
        lab.event(3.0 * i + 1, ev(31.0 + i * 1.5, 1_039_000_000 - i * 30_000_000, 1.0 + i * 1.5, u=i + 1))
    lab.event(62.0, ev(70.0, 460_000_000, 40.0, u=50))
    assert lab.accts["momentum_60s"].pending or lab.accts["momentum_60s"].positions
    lab.event(63.0, ev(72.0, 450_000_000, 42.0, sol=6.0, u=60))             # a 6 SOL buy
    assert lab.accts["whale_follow"].pending


def test_launch_lab_splits_results_by_time_of_day_and_keeps_old_trades_counted():
    import datetime
    from zoneinfo import ZoneInfo

    from bot import launch_lab as ll

    at = lambda h: datetime.datetime(2026, 11, 7, h, 30, tzinfo=ZoneInfo("America/Chicago")).timestamp()
    # an account saved before the tally: 5 trades in all, but only the last 3 were kept (all midday)
    old = {"cash": 1100.0, "n": 5, "wins": 3, "pnl": 100.0,
           "trades": [{"t": at(15), "s": 30, "profit": 50.0}, {"t": at(15), "s": 30, "profit": -20.0},
                      {"t": at(16), "s": 30, "profit": 40.0}]}
    lab = ll.Lab(state={"accounts": {"volume_spike": old}, "clean_since": ll.CLEAN_SINCE})    # already clean
    a, g = lab.accts["volume_spike"], lab.ghosts["volume_spike"]
    assert a.slot(11, 17) == (5, 3, 100.0)              # the 2 trades it no longer has count in the oldest kept hour
    assert g.slot(11, 17) == (5, 3, 100.0)              # the ghost starts from the same record
    assert list(g.days) == ["2026-11-07"]               # and the first day's hours become that day
    for b in (a, g):
        b.tally(at(20), -30.0)                          # 8:30 pm: evening
        b.tally(at(2), 10.0)                            # 2:30 am: overnight
    assert a.slot(17, 23) == (1, 0, -30.0) and a.slot(23, 5) == (1, 1, 10.0)
    again = ll.Lab(state={"accounts": {"volume_spike": a.to_dict()}}).accts["volume_spike"]
    assert again.by_hour == a.by_hour
    lab.accts["snipe"].cash = 197.0                      # busted: in the one "staying dead" line
    board = lab.board(now=at(21))
    assert "• Busted, staying dead (1): Snipe every new coin +0" in board
    assert "• Volume spike: mid +100/5 (60%) | eve -30/1 (0%) | night +10/1 (100%)" in board
    assert "• All 57 strategies together (not random): mid +100/5 (60%) | eve -30/1 (0%)" in board
    assert "| win " not in board                       # nothing inside 11a-3:40p yet
    g.tally(at(15) - 20 * 60, 25.0)                     # 3:10 pm: inside the window
    g.tally(at(15) + 15 * 60, -5.0)                     # 3:45 pm: just after it
    assert g.window == {"in": [1, 1, 25.0], "out": [3, 1, -25.0]}
    assert "| win +25/1 (100%)" in lab.board(now=at(21))
    assert ll.Lab(state=lab.snapshot()).ghosts["volume_spike"].window == g.window


def test_launch_lab_ghost_keeps_trading_after_the_real_account_busts():
    from bot import launch_lab as ll

    lab = ll.Lab(sol_usd=200.0)
    lab.accts["whale_follow"].cash = 100.0               # busted for real
    lab.ghosts["whale_follow"].cash = 100.0
    mint = "G" * 32
    e = {"kind": "trade", "mint": mint, "sol": 1.0, "tokens": 1e6, "buy": True, "user": "u1", "ts": 0,
         "vsol": 31.0, "vtok": 1.0e9, "real_sol": 1.0, "fee": 0.0}
    lab.event(1000.0, e)
    lab.order("whale_follow", mint, 1000.0, "buy", "a 6.0 SOL buy")
    assert mint not in lab.accts["whale_follow"].pending      # the dead account stays dead
    assert mint in lab.ghosts["whale_follow"].pending          # the ghost tops itself up and keeps score
    lab.event(1002.0, dict(e, user="u2"))
    lab.event(1003.0, dict(e, user="u3", vsol=60.0, vtok=0.52e9))
    lab.event(1004.5, dict(e, user="u4", vsol=60.0, vtok=0.52e9))
    g = lab.ghosts["whale_follow"]
    assert g.n == 1 and g.pnl > 0 and lab.accts["whale_follow"].n == 0


def test_launch_lab_measures_how_busy_pump_fun_is_by_the_hour():
    import datetime
    from zoneinfo import ZoneInfo

    from bot import launch_lab as ll

    t0 = datetime.datetime(2026, 11, 8, 15, 0, tzinfo=ZoneInfo("America/Chicago")).timestamp()
    lab = ll.Lab()
    assert lab.busy_lines() == []                       # under 10 minutes watched: nothing to say yet
    for i in range(1200):                               # 20 minutes at 3 pm: a trade every second, a new coin a minute
        lab.watch(t0 + i, {"kind": "trade", "buy": True, "sol": 0.5})
        if i % 60 == 0:
            lab.watch(t0 + i, {"kind": "create"})
    lab.watch(t0 + 5000, {"kind": "trade", "buy": False, "sol": 1.0})    # after a gap: the gap isn't counted
    lines = lab.busy_lines()
    assert lines[0] == "• How busy pump.fun is, a minute: mid 60 trades, 1 new coins"
    assert lines[1] == "• Busiest hours so far: 3p (60 trades)"
    saved = ll.Lab(state=lab.snapshot())
    assert saved.activity[15][1] == 1200 and saved.busy_lines() == lines


def test_launch_lab_super_bot_copies_a_strategy_only_in_hours_it_won_on_earlier_days():
    import datetime
    from zoneinfo import ZoneInfo

    from bot import launch_lab as ll

    tz = ZoneInfo("America/Chicago")
    at = lambda d, h, m=0: datetime.datetime(2026, 11, d, h, m, tzinfo=tz).timestamp()
    lab = ll.Lab()
    whale, spike = lab.ghosts["whale_follow"], lab.ghosts["volume_spike"]     # judged on the ghost records
    for day in (8, 9):                                   # whale: won at 3 pm on both earlier days
        for _ in range(12):
            whale.tally(at(day, 15, 5), 20.0)
        for _ in range(12):
            whale.tally(at(day, 20, 5), -20.0)           # and lost at 8 pm
    for _ in range(40):
        spike.tally(at(10, 15, 1), 50.0)                 # spike: a great 3 pm, but only today (Nov 10) -> not yet
    for _ in range(30):
        lab.ghosts["random"].tally(at(8, 15), 9.0); lab.ghosts["random"].tally(at(9, 15), 9.0)    # luck: never
    assert lab.timing_on(at(10, 15, 30)) == ["whale_follow"]
    assert lab.timing_on(at(10, 20, 30)) == []
    assert lab.timing_on(at(9, 15, 30)) == []           # on Nov 9 only one earlier day: not enough

    lab.order("whale_follow", "MINT", at(10, 15, 30), "buy", "a 6.0 SOL buy")
    lab.order("volume_spike", "MINT2", at(10, 15, 30), "buy", "5 SOL in 10 s")
    sup = lab.accts["timing"]
    assert set(sup.pending) == {"MINT"} and sup.pending["MINT"]["via"] == "whale_follow"
    assert sup.pending["MINT"]["why"].startswith("Follow a 5+ SOL buy:") and sup.cash == 750.0
    lab.order("whale_follow", "MINT3", at(10, 20, 30), "buy", "a 7.0 SOL buy")    # 8 pm: whale isn't on
    assert "MINT3" not in sup.pending

    board = lab.board(now=at(10, 15, 40))
    assert "Super bot this hour (3p): copying Follow a 5+ SOL buy" in board
    assert "Super bot this hour (8p): sitting out" in lab.board(now=at(10, 20, 40))
    again = ll.Lab(state=lab.snapshot())
    assert again.ghosts["whale_follow"].days == whale.days and "trades" not in lab.snapshot()["shadow"]["whale_follow"]


def test_launch_lab_super_bot_sells_with_the_copied_strategys_rules():
    from bot import launch_lab as ll

    lab = ll.Lab(sol_usd=200.0)
    lab._timing = (None, [])
    lab.timing_on = lambda now: ["whale_follow"]          # pretend whale is on this hour
    mint = "M" * 32
    e = {"kind": "trade", "mint": mint, "sol": 1.0, "tokens": 1e6, "buy": True, "user": "u1", "ts": 0,
         "vsol": 31.0, "vtok": 1.0e9, "real_sol": 1.0, "fee": 0.0}
    lab.event(1000.0, e)
    lab.order("whale_follow", mint, 1000.0, "buy", "a 6.0 SOL buy")
    lab.event(1002.0, dict(e, user="u2"))                # filled 1.5 s later
    p = lab.accts["timing"].positions[mint]
    assert p["via"] == "whale_follow"
    lab.event(1003.0, dict(e, user="u3", vsol=60.0, vtok=0.52e9))    # price up ~+86%: whale's +50% take profit
    assert lab.accts["timing"].positions[mint].get("selling", {}).get("why", "").startswith("take profit")


def test_launch_lab_simple_ping_says_it_in_plain_words():
    import datetime
    from zoneinfo import ZoneInfo

    from bot import launch_lab as ll
    from bot.fast_buyer import FastBuyer
    from bot.pump_direct import DirectBuyer

    at = lambda h, m=0: datetime.datetime(2026, 11, 9, h, m, tzinfo=ZoneInfo("America/Chicago")).timestamp()
    now = at(10)
    lab = ll.Lab(sol_usd=100.0)
    snipe = lab.ghosts["snipe"]
    snipe.trades += [{"t": now - 1800, "s": 60, "profit": 90.0, "name": "a"}, {"t": now - 900, "s": 60, "profit": -10.0, "name": "b"}]
    for h in (7, 8, 9):
        snipe.tally(at(h, 5), 50.0 if h != 8 else -20.0)               # up 2 of the last 3 hours
    lab.ghosts["breakout"].trades += [{"t": now - 600, "s": 60, "profit": -40.0, "name": "c"}]
    lab.direct, lab.fast = DirectBuyer(sol_usd=100.0), FastBuyer(sol_usd=100.0)
    lab.direct.attempts.extend([(now - 100, True)] * 9 + [(now - 100, False)])
    lab.direct.trades += [{"mint": "m", "in": 500_000_000, "out": 560_000_000, "sell_ok": True, "sold": now - 60, "lab_ret": 0.10}]
    lab.fast.attempts.extend([(now - 100, True)] * 4 + [(now - 100, False)] * 6)
    msg = lab.simple(now=now)
    assert msg.splitlines()[0] == "The last hour (9:00 am - 10:00 am):"
    assert "• Snipes (buy every new coin): +80 on 2 trades. Up in 2 of the last 3 hours." in msg
    assert ("• Real-world check, straight on pump.fun: 9 of 10 snipes would have gone through. The 1 that sold made "
            "+12.0% a bet (the lab said +10.0%), about +6 at $50 a trade.") in msg
    assert "• Through Jupiter only 4 of 10 could be bought in time." in msg
    assert "• Super bot: no trades yet; it starts once a strategy wins the same hour on 2 days. This hour it's sitting out." in msg
    assert "• 1 of 2 strategies made money. Best: Snipe every new coin +80. Worst: Breakout to new highs -40." in msg
    assert msg.splitlines()[-1] == "Bottom line: snipes are still winning, and real prices are keeping up."
    lab.direct.trades[-1]["out"] = 450_000_000
    assert lab.simple(now=now).splitlines()[-1] == "Bottom line: snipes won in the lab, but real prices didn't keep up this hour."

def test_launch_lab_versions_get_their_familys_signals_as_ghosts_only():
    from bot import launch_lab as ll

    lab = ll.Lab(sol_usd=200.0)
    assert "wh10_quick" in lab.ghosts and "wh10_quick" not in lab.accts      # ghost-only: a record, no account
    mint = "W" * 32
    e = {"kind": "trade", "mint": mint, "sol": 1.0, "tokens": 1e6, "buy": True, "user": "u1", "ts": 0,
         "vsol": 31.0, "vtok": 1.0e9, "real_sol": 1.0, "fee": 0.0}
    lab.event(1000.0, e)
    lab.event(1001.0, dict(e, user="u2", sol=6.0))                          # a 6 SOL buy
    pend = {k for k, g in lab.ghosts.items() if mint in g.pending}
    assert {"whale_follow", "wh5_quick", "wh5_flip", "wh5_trail", "wh2_quick", "wh2_base", "wh2_trail"} <= pend
    assert not {"wh10_quick", "wh10_base", "wh10_trail"} & pend             # under 10 SOL: the 10+ versions wait
    assert mint in lab.accts["whale_follow"].pending                         # the original still trades for real


def test_launch_lab_super_bot_follows_the_owners_money_plan():
    import datetime
    from zoneinfo import ZoneInfo

    from bot import launch_lab as ll

    told = []
    at = lambda d, h: datetime.datetime(2026, 11, d, h, 0, tzinfo=ZoneInfo("America/Chicago")).timestamp()
    lab = ll.Lab(tell=lambda t, m: told.append((t, m)))
    sup, ghost = lab.accts["timing"], lab.ghosts["timing"]
    tick = lambda t: lab.watch(t, {"kind": "trade", "buy": True, "sol": 0.1})
    tick(at(9, 10))                                     # the plan starts on Nov 9

    def day(profit, trades=10):                         # the super bot's day: some trades, a result
        sup.n += trades
        sup.cash += profit
        ghost.pnl += profit

    day(+340.0)
    tick(at(10, 0) + 30)                                # midnight: Nov 9 settles
    assert lab.plan["banked"] == 340.0 and sup.cash == 1000.0     # everything over $1,000 taken out
    assert told[-1][0] == "🧪 Super bot, 2026-11-09" and "+340 on 10 trades. Took out $340" in told[-1][1]
    day(-150.0)
    tick(at(11, 0) + 30)                                # a losing day: not topped up, 1 of 2
    assert sup.cash == 850.0 and lab.plan["streak"] == 1 and lab.plan["mode"] == "plan"
    assert "Losing day 1 of 2" in told[-1][1]
    tick(at(11, 9) + 30)                                # a day with no trades doesn't count either way
    day(-100.0)
    tick(at(12, 0) + 30)                                # a second losing day in a row: practice mode
    assert lab.plan["mode"] == "practice" and told[-1][0] == "🧪 Super bot: practice mode"
    assert "2026-11-10 -150, 2026-11-11 -100" in told[-1][1] and "net +90" in told[-1][1]    # +340 -150 -100

    lab.timing_on = lambda now: ["whale_follow"]          # a pick comes in: paper only
    lab.order("whale_follow", "MINT", at(12, 15), "buy", "a 6.0 SOL buy")
    assert "MINT" not in sup.pending and "MINT" in ghost.pending
    ghost.pnl += 75.0
    msg = lab.simple(now=at(12, 16))
    assert "• Super bot: in PRACTICE MODE since 2026-11-11 after 2 losing days in a row" in msg
    assert "taken out $340, account $750, net +90" in msg

    ghost.pending.clear()
    sup.cash = 750.0
    assert lab.resume_super() == 250.0                  # the check said go: back to $1,000, counted as put in
    assert lab.plan["mode"] == "plan" and lab.plan["put_in"] == 1250.0 and sup.cash == 1000.0
    lab.order("whale_follow", "MINT2", at(12, 20), "buy", "a 7.0 SOL buy")
    assert "MINT2" in sup.pending
    again = ll.Lab(state=lab.snapshot())
    assert again.plan["banked"] == 340.0 and again.plan["put_in"] == 1250.0


def test_launch_lab_ghost_bets_on_coins_that_go_quiet_still_close_and_count():
    from bot import launch_lab as ll

    lab = ll.Lab(sol_usd=200.0)
    lab.accts["whale_follow"].cash = 100.0               # busted: only the ghost trades
    mint = "Q" * 32
    e = {"kind": "trade", "mint": mint, "sol": 1.0, "tokens": 1e6, "buy": True, "user": "u1", "ts": 0,
         "vsol": 31.0, "vtok": 1.0e9, "real_sol": 1.0, "fee": 0.0}
    lab.event(1000.0, e)
    lab.order("whale_follow", mint, 1000.0, "buy", "a 6.0 SOL buy")
    lab.event(1002.0, dict(e, user="u2"))                # filled; then the coin goes quiet for good
    g = lab.ghosts["whale_follow"]
    assert mint in g.positions
    for t in range(1003, 1400):                          # the lab's once-a-second check
        lab.tick(float(t))
    assert mint not in g.positions and g.n == 1          # the 180 s limit ran out: sold at the last price, counted
    for t in range(1400, 2400):                          # snipe versions bought it too; the longest limit is 20 min
        lab.tick(float(t))
    assert not any(mint in b.positions or mint in b.pending for b in lab.books())


def test_launch_lab_super_bot_2_copies_what_won_in_the_last_30_minutes():
    from bot import launch_lab as ll

    lab = ll.Lab()
    now = 100_000.0
    hot, cold = lab.ghosts["vs3_quick"], lab.ghosts["breakout"]
    hot.trades += [{"t": now - 900 + i, "s": 30, "profit": 40.0 if i % 2 else -10.0, "name": "x"} for i in range(6)]
    cold.trades += [{"t": now - 900 + i, "s": 30, "profit": -40.0, "name": "y"} for i in range(6)]
    lab.ghosts["dip_quick"].trades += [{"t": now - 4000, "s": 30, "profit": 99.0, "name": "z"} for _ in range(6)]  # old
    lab.ghosts["random"].trades += [{"t": now - 900, "s": 30, "profit": 99.0, "name": "r"} for _ in range(6)]   # luck
    assert lab.streak_on(now) == ["vs3_quick"]
    lab.ghosts["vs4_quick"].trades += [{"t": now - 900 + i, "s": 30, "profit": p, "name": "c"}       # up overall,
                                       for i, p in enumerate([90.0, 90.0, -10.0, -10.0, -10.0])]  # but cooling off
    lab._streak = (-1e18, [])
    assert lab.streak_on(now) == ["vs3_quick"]
    lab.timing_on = lambda t: []
    lab.order("vs3_quick", "MINT", now, "buy", "5 SOL in 10 s")
    lab.order("breakout", "MINT2", now, "buy", "new 3-min high")
    s2 = lab.accts["streak"]
    assert set(s2.pending) == {"MINT"} and s2.pending["MINT"]["via"] == "vs3_quick"
    assert "MINT" not in lab.accts["timing"].pending        # the hour-based super bot didn't pick it


def test_launch_lab_logs_market_signs_every_5_minutes():
    from bot import launch_lab as ll

    lab = ll.Lab(sol_usd=200.0)
    t0 = 1_800_000_000.0
    for i in range(600):                                   # 10 minutes: a trade a second, a new coin a minute
        lab.watch(t0 + i, {"kind": "trade", "buy": i % 3 != 0, "sol": 0.6, "user": f"u{i % 40}"})
        if i % 60 == 0:
            lab.watch(t0 + i, {"kind": "create"})
        lab.tick(t0 + i)
    lab.watch(t0 + 300, {"kind": "complete"})
    lab._win["fam"]["whale"] = [3, 120.0]
    lab.tick(t0 + 601)
    assert len(lab.signs) == 2
    row = lab.signs[0]
    assert row["trades_min"] == 60 and row["new_min"] == 1.2 and row["buyers_min"] == 8     # 0:00-5:00, both ends
    assert row["buy_sol_min"] == 24.0 and row["sell_sol_min"] == 12.1
    assert lab.signs[1]["grads"] == 1 and lab.signs[1]["fam"] == {"whale": [3, 120.0]}
    assert ll.Lab(state=lab.snapshot()).signs == lab.signs


def test_launch_lab_market_health_counts_the_share_of_coins_going_up():
    from bot import launch_lab as ll

    lab = ll.Lab()
    base = {"kind": "trade", "sol": 1.0, "tokens": 1e6, "buy": True, "user": "u", "ts": 0, "real_sol": 1.0, "fee": 0.0}
    for i in range(4):
        lab.event(1000.0, dict(base, mint=f"C{i}" * 16, vsol=40.0, vtok=1.0e9))
    lab._win = {"start": 1001.0, "trades": 0, "new": 0, "buy": 0.0, "sell": 0.0, "grad": 0, "buyers": set(), "fam": {},
                "px0": {m: c.price for m, c in lab.coins.items()}}
    lab.event(1100.0, dict(base, mint="C0" * 16, vsol=50.0, vtok=0.8e9))           # up
    lab.event(1100.0, dict(base, mint="C1" * 16, vsol=45.0, vtok=0.9e9))           # up
    lab.event(1100.0, dict(base, mint="C2" * 16, vsol=35.0, vtok=1.1e9, buy=False))  # down; C3 didn't trade
    assert lab.up_share(lab._win) == round(2 / 3, 3)


def test_launch_lab_reads_only_pump_funs_own_events():
    import base64
    import struct

    from bot import launch_lab as ll

    def trade_line(sol, vsol=40.0):
        raw = bytearray(250)
        raw[:8] = next(k for k, v in ll.DISC.items() if v == "TradeEvent")
        struct.pack_into("<Q", raw, 161, 125)                      # a 1.25% fee
        raw[8:40] = b"\x05" * 32
        struct.pack_into("<Q", raw, 40, int(sol * 1e9)); struct.pack_into("<Q", raw, 48, int(1e12))
        raw[56] = 1
        struct.pack_into("<Q", raw, 97, int(vsol * 1e9)); struct.pack_into("<Q", raw, 105, int(8e14))
        struct.pack_into("<Q", raw, 113, int(10 * 1e9))
        return "Program data: " + base64.b64encode(bytes(raw)).decode()

    other = "OtherProg1111111111111111111111111111111111"
    logs = [f"Program {ll.PUMP} invoke [1]", trade_line(1.5), f"Program {other} invoke [2]",
            trade_line(4_000_000.0, vsol=9e6),                       # another program's "TradeEvent": nonsense
            f"Program {other} success", trade_line(2.0), f"Program {ll.PUMP} success",
            f"Program {other} invoke [1]", trade_line(3.0), f"Program {other} success"]
    got = list(ll.pump_events(logs))
    assert [round(e["sol"], 1) for e in got] == [1.5, 2.0]
    ok = {"kind": "trade", "sol": 1.0, "vsol": 40.0, "vtok": 8e8, "real_sol": 10.0, "fee": 0.0125}
    assert ll.sane(ok)
    assert not ll.sane(dict(ok, sol=5e5))                   # a nonsense size
    assert ll.sane(dict(ok, fee=0.0, vsol=2.65))            # a mayhem coin: no fee rate, a shallow curve, but real


def test_fast_buyer_shadows_the_snipes_with_real_quotes_and_never_sends():
    import asyncio

    from bot import fast_buyer as fb
    from bot import launch_lab as ll

    class Resp:
        def __init__(self, d): self.d = d
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def json(self, content_type=None): return self.d

    asked = []

    class Session:                                    # a stand-in for Jupiter: buys get 1M tokens, sells get 110%
        def get(self, url, headers=None, timeout=None, params=None):
            asked.append((url, params["inputMint"]))
            assert "/swap/v1/quote" in url             # only ever asks for prices
            if params["inputMint"] == fb.SOL_MINT:
                return Resp({"outAmount": "1000000000000", "routePlan": [{"swapInfo": {"label": "Pump.fun"}}]})  # 1M tokens
            if params["outputMint"] == "M2":
                return Resp({"error": "The token M2 is not tradable"})
            return Resp({"outAmount": str(int(int(fb.USD / 100 * 1e9) * 1.10))})

    lab = ll.Lab(sol_usd=100.0)
    f = fb.FastBuyer(sol_usd=100.0)
    f.curve = lambda mint, lam: 1_010_000.0
    lab.fast = f
    fb.BUY_AFTER = fb.SELL_AFTER = fb.MIN_GAP = 0.0
    lab._buy(lab.ghosts["snipe"], "M1", 0.0, "new coin")           # the lab's snipe ghost buys: the shadow follows
    lab._buy(lab.ghosts["breakout"], "M3", 0.0, "new high")        # other strategies: not shadowed
    assert [q[1] for q in f.queue] == ["M1"]
    f.lab_sell("M1", 0.0, "take profit")

    async def go():
        await f._handle(Session(), f.queue.popleft())
        await f._handle(Session(), f.queue.popleft())
    asyncio.run(go())
    f.lab_result("M1", 0.08)
    s = f.summary()
    assert s["signals"] == 1 and s["bought"] == 1 and s["finished"] == 1
    assert s["vs_lab"] == round(1_000_000 / 1_010_000 - 1, 4)
    assert s["real_ret"] == 0.1 and s["lab_ret"] == 0.08
    assert s["pnl"][0.001] == round(5.0 - 2 * 0.001 * 100, 2)      # +10% of $50, minus two network fees
    assert "real prices +10.0% a bet vs the lab's +8.0%" in f.line() and "Nothing is ever sent" in f.line()
    assert all("/swap/v1/quote" in u for u, _ in asked)              # nothing but price questions
    f.missed["M9"] = 0.0                                          # a coin Jupiter couldn't buy in time
    f.lab_result("M9", 0.30)
    assert f.summary()["missed_lab_ret"] == 0.30 and "on the 1 it couldn't buy: +30.0% a bet" in f.line()
    g = fb.FastBuyer(f.to_state(), sol_usd=100.0)
    assert g.summary() == f.summary()


def test_fast_buyer_retries_a_refused_sale_and_counts_our_own_buy():
    import asyncio

    from bot import fast_buyer as fb
    from bot import launch_lab as ll

    lab = ll.Lab(sol_usd=100.0)
    e = {"kind": "trade", "mint": "F" * 32, "sol": 1.0, "tokens": 1e6, "buy": True, "user": "u", "ts": 0,
         "vsol": 35.0, "vtok": 30 * 1.073e9 / 35.0, "real_sol": 5.0, "fee": 0.0125}
    lab.event(1.0, e)
    lam = int(50 / 100 * 1e9)
    tok = lab.curve_tokens("F" * 32, lam)
    factor = lab.own_buy_factor("F" * 32, tok, lam)
    assert 1.02 < factor < 1.04                          # $50 into a 35 SOL curve: our buy lifts the sale ~3%

    class Resp:
        def __init__(self, d): self.d = d
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def json(self, content_type=None): return self.d

    calls = []

    class Session:
        def get(self, url, headers=None, timeout=None, params=None):
            calls.append(params["inputMint"])
            if len(calls) == 1:
                return Resp({"code": 429, "message": "[API Gateway] Too many requests"})   # refused once
            return Resp({"outAmount": str(lam)})

    f = fb.FastBuyer(sol_usd=100.0)
    f.own_buy = lab.own_buy_factor
    f.open["F" * 32] = {"mint": "F" * 32, "t": 0, "in": lam, "tok": int(tok * 1e6), "route": "Pump.fun", "vs_lab": 0.0}
    fb.SELL_AFTER = fb.MIN_GAP = 0.0
    real_sleep = asyncio.sleep

    async def no_wait(s):
        await real_sleep(0)
    asyncio.sleep = no_wait
    try:
        asyncio.run(f._handle(Session(), ("sell", "F" * 32, 0.0, "time's up")))
    finally:
        asyncio.sleep = real_sleep
    t = f.trades[-1]
    assert len(calls) == 2 and t["sell_ok"] and t["out"] == int(lam * factor)


def test_pump_direct_builds_v3_trades_from_pump_funs_layout():
    import struct

    from solders.pubkey import Pubkey

    from bot import pump_direct as pd

    mint, user = Pubkey.from_string("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), pd.SIM_PAYER
    ix = pd.buy_ix(mint, user, pd.TOKEN_2022, 575_000_000, 10)
    assert ix.program_id == pd.PUMP and ix.data[:8] == pd.BUY_EXACT_QUOTE_IN_V3
    assert struct.unpack("<QQ", ix.data[8:24]) == (575_000_000, 10)
    acc = ix.accounts
    assert len(acc) == 17 and acc[0].pubkey == pd.GLOBAL and acc[-1].pubkey == pd.PUMP
    assert acc[5].pubkey == pd.pda(b"bonding-curve", bytes(mint)) and acc[5].is_writable
    assert acc[8].pubkey == user and acc[8].is_signer and acc[3].pubkey == pd.TOKEN_2022
    assert acc[12].pubkey == pd.FEE_CONFIG and acc[13].pubkey == pd.BUYBACK
    sell = pd.sell_ix(mint, user, pd.TOKEN, 1000, 0)
    assert sell.data[:8] == pd.SELL_V3 and [a.pubkey for a in sell.accounts][:3] == [pd.GLOBAL, mint, pd.WSOL]
    tx = pd.buy_tx(str(mint), str(pd.TOKEN_2022), 1_000_000)
    params = pd.simulate_params(tx, [user])
    assert params[1]["sigVerify"] is False and params[1]["replaceRecentBlockhash"] is True    # a test-run, never sent


def test_direct_buyer_test_runs_the_snipes_and_reads_the_live_curve():
    import asyncio
    import base64
    import struct

    from bot import pump_direct as pd

    curve = bytearray(160)
    struct.pack_into("<QQ", curve, 8, int(800_000_000 * 1e6), int(40 * 1e9))     # 800M tokens, 40 SOL virtual
    curve_b64 = base64.b64encode(bytes(curve)).decode()
    token_acc = bytearray(165)
    struct.pack_into("<Q", token_acc, 64, int(14_000_000 * 1e6))                  # the buy gets 14M tokens
    calls = []

    class Resp:
        def __init__(self, d): self.d = d
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def json(self, content_type=None): return self.d

    class Session:
        def post(self, url, json=None, timeout=None):
            calls.append(json["method"])
            if json["method"] == "getAccountInfo":
                if json["params"][0] == "MINT1111111111111111111111111111111111111111"[:44]:
                    return Resp({"result": {"value": {"owner": str(pd.TOKEN_2022)}}})
                return Resp({"result": {"value": {"data": [curve_b64, "base64"]}}})
            return Resp({"result": {"value": {"err": None, "unitsConsumed": 75000,
                                               "accounts": [{"data": [base64.b64encode(bytes(token_acc)).decode(), "base64"]}]}}})

    mint = "So11111111111111111111111111111111111111112"
    d = pd.DirectBuyer(sol_usd=100.0)
    d.programs[mint] = str(pd.TOKEN_2022)
    d.fee = lambda m: 0.0125
    pd.BUY_AFTER = pd.SELL_AFTER = 0.0
    asyncio.run(d._handle(Session(), ("buy", mint, 0.0, None)))
    assert d.open[mint]["tok"] == int(14_000_000 * 1e6) and calls == ["simulateTransaction"]
    asyncio.run(d._handle(Session(), ("sell", mint, 0.0, "time's up")))
    t = d.trades[-1]
    assert t["sell_ok"] and 0 < t["out"] and calls[1:] == ["getAccountInfo", "simulateTransaction"]
    d.lab_result(mint, -0.02)
    s = d.summary()
    assert s["signals"] == 1 and s["bought"] == 1 and s["finished"] == 1 and s["lab_ret"] == -0.02
    assert "Direct buyer (pump.fun test-runs, no money): 1 snipes, 1 would have gone through" in d.line()
    assert "Nothing is ever sent" in d.line()


def _fake_chain(owner, mint, sol_change, token_change, fail_first_sends=0, balance=(5_000_000_000,), held=(1000,)):
    """A stand-in for the network: sends confirm, and the transaction shows the wallet's SOL and token change."""
    import base64
    import struct

    calls = []
    sends = [0]
    curve = bytearray(160)
    struct.pack_into("<QQ", curve, 8, int(800_000_000 * 1e6), int(40 * 1e9))

    class Resp:
        def __init__(self, d): self.d = d
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def json(self, content_type=None): return self.d

    class Session:
        def post(self, url, json=None, timeout=None):
            m = json["method"]
            calls.append(m)
            if m == "getLatestBlockhash":
                return Resp({"result": {"value": {"blockhash": "11111111111111111111111111111111"}}})
            if m == "getBalance":
                return Resp({"result": {"value": balance[0]}})
            if m == "getTokenAccountBalance":
                if held[0] is None:
                    return Resp({"error": {"message": "Invalid param: could not find account"}})
                return Resp({"result": {"value": {"amount": str(held[0])}}})
            if m == "sendTransaction":
                sends[0] += 1
                return Resp({"result": f"SIG{sends[0]}"})
            if m == "getSignatureStatuses":
                bad = fail_first_sends > 0 and sends[0] <= fail_first_sends
                return Resp({"result": {"value": [{"confirmationStatus": "confirmed", "err": {"x": 1} if bad else None}]}})
            if m == "getTransaction":
                tok_pre = [] if token_change[0] > 0 else [{"owner": owner, "mint": mint, "uiTokenAmount": {"amount": str(-token_change[0])}}]
                tok_post = [{"owner": owner, "mint": mint, "uiTokenAmount": {"amount": str(token_change[0])}}] if token_change[0] > 0 else []
                tx = {"meta": {"preBalances": [10_000_000_000], "postBalances": [10_000_000_000 + sol_change[0]],
                               "preTokenBalances": tok_pre, "postTokenBalances": tok_post},
                      "transaction": {"message": {"accountKeys": [{"pubkey": owner}]}}}
                return Resp({"result": tx})
            if m == "getAccountInfo":
                return Resp({"result": {"value": {"data": [base64.b64encode(bytes(curve)).decode(), "base64"],
                                                  "owner": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"}}})
            raise AssertionError(m)
    return Session(), calls


def test_sniper_stays_off_and_keeps_to_its_limits():
    from solders.keypair import Keypair

    from bot import sniper as sn

    kp = Keypair()
    s = sn.Sniper(kp, cfg={**sn.DEFAULTS, "live": False})
    assert s.can_buy("M1") == "off"
    s.cfg["live"] = True
    assert s.can_buy("M1") is None
    s.open = {f"M{i}": {"spent": int(0.25e9)} for i in range(3)}                  # 3 held: full
    assert s.can_buy("M9") == "full"
    s.open = {"M1": {"spent": int(0.5e9)}}                                       # $75 of $95 in coins at $150/SOL
    assert s.can_buy("M9") == "not enough left in its budget"
    s.open = {}
    s.plan["paused"] = "2026-11-10"
    assert s.can_buy("M9") == "paused after 2 losing days"
    s.plan["paused"], s.plan["stopped"] = None, 1
    assert s.can_buy("M9") == "stopped at the floor"
    assert sn.Sniper(None, cfg={**sn.DEFAULTS, "live": True}).can_buy("M9") == "off"   # no wallet key: never trades
    c = sn.config()                      # sniper.yaml: either off, or on only in set hours with the owner's condition
    assert c.get("live") is False or (c.get("live_hours") and c["gate_min_sold"] >= 30 and c["gate_min_ret"] >= 0
                                      and c["floor"] >= 15)


def test_sniper_follows_the_owners_plan_at_midnight():
    from bot import sniper as sn

    told = []
    s = sn.Sniper(None, tell=lambda t, m: told.append((t, m)), cfg=dict(sn.DEFAULTS))
    s.settle_day("2026-11-10")
    s.plan["pnl"] = s.plan["day_pnl"] = 30.0
    s.settle_day("2026-11-11")                                    # a winning day: the $30 above the budget is set aside
    assert s.plan["set_aside"] == 30.0 and s.money() == 95.0 and "Set aside $30.00" in told[-1][1]
    s.plan["pnl"] += -10; s.plan["day_pnl"] = -10.0
    s.settle_day("2026-11-12")                                    # losing day 1 of 2: not topped up
    assert s.money() == 85.0 and s.plan["streak"] == 1 and not s.plan["paused"]
    s.plan["pnl"] += -5; s.plan["day_pnl"] = -5.0
    s.settle_day("2026-11-13")                                    # 2 in a row: paused until the owner's check
    assert s.plan["paused"] == "2026-11-12" and told[-1][0] == "🎯 Sniper paused"


def test_sniper_buys_and_sells_for_real_on_a_stand_in_network():
    import asyncio

    from solders.keypair import Keypair

    from bot import sniper as sn

    kp = Keypair()
    owner, mint = str(kp.pubkey()), "So11111111111111111111111111111111111111112"
    told = []
    s = sn.Sniper(kp, sol_usd=100.0, tell=lambda t, m: told.append((t, m)), cfg={**sn.DEFAULTS, "live": True, "floor": 94.5})
    s.program_of = lambda m: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
    s.curve = lambda m, lam: 6_000_000.0
    sol, tok = [-252_000_000], [5_900_000_000_000]               # the buy: 0.252 SOL out (incl. fees, rent), 5.9M tokens in
    session, calls = _fake_chain(owner, mint, sol, tok)
    s.lab_buy(mint, 0.0)
    assert s.queue and mint in s.busy
    real_sleep = asyncio.sleep

    async def quick(t):
        await real_sleep(0)
    asyncio.sleep = quick
    try:
        asyncio.run(s.buy(session, mint, 0.0))
        assert s.open[mint]["tokens"] == 5_900_000_000_000 and s.open[mint]["spent"] == 252_000_000
        assert calls[:3] == ["getBalance", "getLatestBlockhash", "sendTransaction"] and mint not in s.busy
        sol[0], tok[0] = 240_000_000, -5_900_000_000_000         # the sale: 0.24 SOL back (incl. the account's rent)
        asyncio.run(s.sell(session, mint, 0.0, "time's up"))
    finally:
        asyncio.sleep = real_sleep
    t = s.trades[-1]
    assert mint not in s.open and round(t["pnl"], 2) == -1.20 and s.plan["day_pnl"] == t["pnl"]
    assert s.plan["stopped"] and told[-1][0] == "🎯 Sniper stopped at its floor"        # $93.80 is under the $94.50 floor
    assert "Sniper (REAL money, STOPPED at its floor)" in s.line()


def test_sniper_retries_a_failed_sale_and_reports_a_stuck_coin():
    import asyncio

    from solders.keypair import Keypair

    from bot import sniper as sn

    kp = Keypair()
    owner, mint = str(kp.pubkey()), "So11111111111111111111111111111111111111112"
    told = []
    s = sn.Sniper(kp, sol_usd=100.0, tell=lambda t, m: told.append((t, m)), cfg={**sn.DEFAULTS, "live": True})
    s.open[mint] = {"mint": mint, "tokens": 1000, "spent": 250_000_000, "prog": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"}
    session, calls = _fake_chain(owner, mint, [240_000_000], [-1000], fail_first_sends=99)     # every send fails
    real_sleep = asyncio.sleep

    async def quick(t):
        await real_sleep(0)
    asyncio.sleep = quick
    try:
        asyncio.run(s.sell(session, mint, 0.0, "stop"))
    finally:
        asyncio.sleep = real_sleep
    assert calls.count("sendTransaction") == 3 and mint in s.open and s.open[mint]["stuck"] == 1
    assert told[-1][0] == "🎯 Sniper: couldn't sell a coin"


def test_sniper_never_tries_a_buy_the_wallet_cant_cover():
    import asyncio

    from solders.keypair import Keypair

    from bot import sniper as sn

    kp = Keypair()
    s = sn.Sniper(kp, sol_usd=100.0, cfg={**sn.DEFAULTS, "live": True})
    s.program_of = lambda m: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
    session, calls = _fake_chain(str(kp.pubkey()), "M", [0], [0], balance=(200_000_000,))    # 0.2 SOL: under $25 + reserve
    asyncio.run(s.buy(session, "M", 0.0))
    assert "sendTransaction" not in calls and s.stats == {"buy skipped: not enough SOL in the wallet": 1}


def test_launch_lab_reads_mayhem_coins_and_never_buys_them():
    import base64
    import struct

    from bot import launch_lab as ll

    def trade(mint, sol, mayhem, real_sol=0.2, vsol=30.5):
        raw = bytearray(300)
        raw[:8] = next(k for k, v in ll.DISC.items() if v == "TradeEvent")
        raw[8:40] = mint
        struct.pack_into("<QQ", raw, 40, int(sol * 1e9), int(1e12)); raw[56] = 1
        struct.pack_into("<QQQ", raw, 97, int(vsol * 1e9), int(1.05e15), int(real_sol * 1e9))
        struct.pack_into("<I", raw, 258, 6); raw[262:268] = b"buy_v3"; raw[268] = 1 if mayhem else 0
        return "Program data: " + base64.b64encode(bytes(raw)).decode()

    m_ev = ll.decode(trade(b"\x01" * 32, 0.3, True))
    n_ev = ll.decode(trade(b"\x02" * 32, 0.3, False))
    assert m_ev["mayhem"] is True and n_ev["mayhem"] is False
    lab = ll.Lab(sol_usd=100.0)
    lab.event(1000.0, m_ev)
    lab.event(1000.0, n_ev)
    assert m_ev["mint"] in lab.mayhem and m_ev["mint"] in lab.coins     # watched...
    assert not lab.ghosts["snipe"].pending.get(m_ev["mint"])             # ...never bought
    assert n_ev["mint"] in lab.ghosts["snipe"].pending                  # a normal new coin still gets sniped


def test_sniper_only_goes_live_in_its_hours_when_the_owners_condition_is_met():
    import datetime
    from zoneinfo import ZoneInfo

    from bot import sniper as sn

    at = lambda d, h, m=0: datetime.datetime(2026, 11, d, h, m, tzinfo=ZoneInfo("America/Chicago")).timestamp()
    told = []
    cfg = {**sn.DEFAULTS, "live": True, "live_hours": [2, 3]}
    s = sn.Sniper(None, tell=lambda t, m: told.append((t, m)), cfg=cfg)
    results = {"sold": 45, "ret": -0.04}
    s.gate = lambda hours, fixed=0.0: (results["sold"], results["ret"])
    assert s.window(at(10, 1, 59)) == "outside its hours"
    assert s.window(at(10, 2, 0)) == "the condition wasn't met"           # real prices were losing: stays off
    assert told[-1][0] == "🎯 Sniper stays off tonight" and "-4.0% a bet on 45 sold snipes" in told[-1][1]
    n = len(told)
    assert s.window(at(10, 2, 30)) == "the condition wasn't met" and len(told) == n    # checked once a night
    assert s.window(at(10, 3, 0)) == "outside its hours"
    results["ret"] = 0.03
    assert s.window(at(11, 2, 1)) is None and told[-1][0] == "🎯 Sniper is live"     # the next night: met
    assert "Trading real money 2-3 am" in told[-1][1]
    results["sold"] = 12
    s.plan["gate"] = None
    assert s.window(at(12, 2, 0)) == "the condition wasn't met"                      # too few snipes to judge


def test_sniper_never_tries_to_sell_a_coin_the_wallet_no_longer_holds():
    import asyncio

    from solders.keypair import Keypair

    from bot import sniper as sn

    kp = Keypair()
    mint = "So11111111111111111111111111111111111111112"
    s = sn.Sniper(kp, sol_usd=100.0, cfg={**sn.DEFAULTS, "live": True})
    s.open[mint] = {"mint": mint, "tokens": 1000, "spent": 250_000_000, "prog": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"}
    session, calls = _fake_chain(str(kp.pubkey()), mint, [0], [0], held=(None,))    # its token account is gone
    asyncio.run(s.sell(session, mint, 0.0, "left from the last run"))
    assert "sendTransaction" not in calls and mint not in s.open
    t = s.trades[-1]                                      # no sale found: booked as a total loss, never just dropped
    assert t["pnl"] == -25.0 and "booked as a total loss" in t["why"] and s.plan["pnl"] == -25.0


def test_launch_lab_starts_the_learning_over_from_the_mayhem_fix():
    from bot import launch_lab as ll

    lab = ll.Lab()
    g = lab.ghosts["snipe"]
    g.tally(ll.CLEAN_SINCE - 3600, 500.0)                  # a fake win from the blind-spot days
    g.n, g.pnl = 1, 500.0
    old = lab.snapshot()
    old.pop("clean_since")
    old["signs"] = [{"t": ll.CLEAN_SINCE - 60, "fam": {}}, {"t": ll.CLEAN_SINCE + 60, "fam": {}}]
    fresh = ll.Lab(state=old)                              # a save from before the fix: its records start over
    f = fresh.ghosts["snipe"]
    assert f.n == 0 and f.pnl == 0 and f.days == {} and sum(b[0] for b in f.by_hour) == 0
    assert [r["t"] for r in fresh.signs] == [ll.CLEAN_SINCE + 60]
    kept = ll.Lab(state=fresh.snapshot())                  # from then on, records carry over as usual
    assert kept.clean_since == ll.CLEAN_SINCE and kept.ghosts["snipe"].n == 0
    f.tally(ll.CLEAN_SINCE + 600, 10.0); f.n = 1
    assert ll.Lab(state=fresh.snapshot()).ghosts["snipe"].n == 1


def _quick_sleep():
    import asyncio

    real = asyncio.sleep

    async def quick(t):
        await real(0)
    return real, quick


def test_sniper_sells_right_after_a_buy_lands_if_the_lab_already_sold():
    import asyncio

    from solders.keypair import Keypair

    from bot import sniper as sn

    kp = Keypair()
    owner, mint = str(kp.pubkey()), "So11111111111111111111111111111111111111112"
    s = sn.Sniper(kp, sol_usd=100.0, cfg={**sn.DEFAULTS, "live": True})
    s.program_of = lambda m: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
    s.curve = lambda m, lam: 6_000_000.0
    session, calls = _fake_chain(owner, mint, [-252_000_000], [5_900_000_000_000])
    s.lab_buy(mint, 0.0)
    s.queue.clear()
    s.lab_sell(mint, 1.0, "stop -40%")                    # the lab sells while our buy is still landing
    assert mint in s.sell_later and not s.queue
    real, quick = _quick_sleep()
    asyncio.sleep = quick
    try:
        asyncio.run(s.buy(session, mint, 0.0))
    finally:
        asyncio.sleep = real
    assert mint in s.open and s.queue == [("sell", mint, 1.0, "stop -40%")] and mint not in s.sell_later


def test_sniper_tracks_a_buy_that_lands_late():
    import asyncio

    from solders.keypair import Keypair

    from bot import sniper as sn

    kp = Keypair()
    owner, mint = str(kp.pubkey()), "So11111111111111111111111111111111111111112"
    s = sn.Sniper(kp, sol_usd=100.0, cfg={**sn.DEFAULTS, "live": True})
    session, calls = _fake_chain(owner, mint, [-252_000_000], [5_900_000_000_000])
    import time as _t
    s.unconfirmed[mint] = {"sig": "SIGX", "lamports": 250_000_000, "prog": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
                           "t": 0.0, "sent": _t.time() - 60}           # sent a minute ago
    s.sell_later[mint] = (5.0, "time's up")
    asyncio.run(s.check_unconfirmed(session))             # it landed after all: tracked, and sold since the lab sold
    assert mint not in s.unconfirmed and s.open[mint]["note"] == "landed late" and s.open[mint]["spent"] == 252_000_000
    assert s.queue == [("sell", mint, 5.0, "time's up")]
    assert s.can_buy("Other") is None or s.can_buy("Other") != "already holding it"


def test_sniper_sells_everything_at_the_floor_and_frees_a_cut_off_sale():
    import asyncio

    from solders.keypair import Keypair

    from bot import sniper as sn

    kp = Keypair()
    s = sn.Sniper(kp, sol_usd=100.0, cfg={**sn.DEFAULTS, "live": True, "budget": 40.0, "floor": 15.0})
    for m in ("A", "B", "C"):
        s.open[m] = {"mint": m, "tokens": 1, "spent": 250_000_000, "prog": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"}
    s._closed("A", 0, "rug", None, 0.0)                   # -$25: $40 -> $15, the floor
    assert s.plan["stopped"] and sorted(q[1] for q in s.queue) == ["B", "C"]
    s.open["B"]["selling"] = True                          # a sale cut off when the run was stopped...
    assert "selling" not in s.to_state()["open"]["B"]      # ...isn't saved as still selling
    again = sn.Sniper(kp, s.to_state(), sol_usd=100.0, cfg=s.cfg)
    assert "selling" not in again.open["B"]                # and the next run can sell it

    class Hang:                                            # a sale that's cancelled mid-way frees the coin too
        def post(self, *a, **k):
            raise asyncio.CancelledError
    try:
        asyncio.run(again.sell(Hang(), "C", 0.0, "x"))
    except BaseException:
        pass
    assert "selling" not in again.open["C"]


def test_sniper_gives_up_on_a_coin_after_ten_rounds_without_blocking_new_trades():
    import asyncio

    from solders.keypair import Keypair

    from bot import sniper as sn

    kp = Keypair()
    owner, mint = str(kp.pubkey()), "So11111111111111111111111111111111111111112"
    told = []
    s = sn.Sniper(kp, sol_usd=100.0, tell=lambda t, m: told.append(t), cfg={**sn.DEFAULTS, "live": True})
    s.open[mint] = {"mint": mint, "tokens": 1000, "spent": 250_000_000, "prog": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
                    "stuck": 9}
    session, calls = _fake_chain(owner, mint, [0], [0], fail_first_sends=99)
    real, quick = _quick_sleep()
    asyncio.sleep = quick
    try:
        asyncio.run(s.sell(session, mint, 0.0, "retry"))
    finally:
        asyncio.sleep = real
    assert mint not in s.open and mint in s.stuck and s.trades[-1]["pnl"] == -25.0
    assert "🎯 Sniper: gave up on a coin" in told and s.can_buy("New") is None


def test_direct_buyer_gate_is_strict_and_sells_that_arrive_mid_buy_still_happen():
    import asyncio

    from bot import pump_direct as pd

    d = pd.DirectBuyer(sol_usd=100.0)
    d.trades = [{"mint": "a", "in": 100, "out": 110, "sell_ok": True, "sold": 1000},    # +10%
                {"mint": "b", "in": 100, "out": 0, "sell_ok": False, "sold": 1000}]     # couldn't sell: a total loss
    n, ret = d.recent(3, fixed_cost=0.005, now=1000)
    assert n == 2 and round(ret, 4) == round((0.10 - 1.0) / 2 - 0.005, 4)
    d.lab_buy("M", 0.0)
    d.lab_sell("M", 1.0, "stop")                       # the lab sells while the test buy is still being checked
    assert d.sell_later["M"] == (1.0, "stop")

    async def fake(session, item):                      # the buy check finishes: it went through
        d.open["M"] = {"mint": "M", "in": 100, "tok": 5, "prog": "x"}
    d._handle_one = fake
    d.queue.clear()
    asyncio.run(d._handle(None, ("buy", "M", 0.0, None)))
    assert list(d.queue) == [("sell", "M", 1.0, "stop")] and "M" not in d.buying
    d.trades = [{"mint": "g", "in": 100, "out": 180, "sell_ok": True, "done_curve": True, "sold": 1000}]
    n, ret = d.recent(3, now=1000)                      # graduated: counted at its real Jupiter price
    assert n == 1 and ret == 0.8


def test_launch_lab_ignores_coins_priced_in_something_other_than_sol():
    import base64
    import struct

    from bot import launch_lab as ll

    def trade(quote: bytes, vsol: float = 40.0):
        raw = bytearray(400)
        raw[:8] = next(k for k, v in ll.DISC.items() if v == "TradeEvent")
        raw[8:40] = b"\x03" * 32
        struct.pack_into("<QQ", raw, 40, int(0.5e9), int(1e12)); raw[56] = 1
        struct.pack_into("<QQQ", raw, 97, int(vsol * 1e9), int(8e14), int(5e9))
        struct.pack_into("<I", raw, 258, 6); raw[262:268] = b"buy_v3"
        q = 268 + 1 + 32
        struct.pack_into("<I", raw, q, 1)                 # one shareholder entry (34 bytes)
        raw[q + 4 + 34:q + 4 + 34 + 32] = quote
        return ll.decode("Program data: " + base64.b64encode(bytes(raw)).decode())

    sol = trade(bytes(32))                               # the zero key: priced in SOL
    other = trade(b"\x09" * 32, vsol=0.0)                # priced in another coin
    assert sol["quote_sol"] is True and other["quote_sol"] is False
    assert ll.sane(sol) and not ll.sane(other)            # dropped by the shared filter everything uses
    for _ in range(600):                                  # if most trades suddenly look non-SOL, the layout probably
        ll._note_quote(True)                               # changed: they're still dropped, and the reports warn
    assert ll.QUOTE_ALARM[0] is True
    lab = ll.Lab()
    assert "WARNING: most trades look priced in something other than SOL" in lab.simple()
    for _ in range(2000):
        ll._note_quote(False)
    assert ll.QUOTE_ALARM[0] is False

def test_launch_lab_clean_start_resets_the_super_bots_paper_marks():
    from bot import launch_lab as ll

    lab = ll.Lab()
    old = lab.snapshot()
    old.pop("clean_since")
    old["plan"]["ghost_start"], old["plan"]["ghost_at"] = 4000.0, 3500.0
    fresh = ll.Lab(state=old)
    assert fresh.plan["ghost_start"] == 0.0 and fresh.plan["ghost_at"] == 0.0


def test_sniper_follows_up_a_buy_even_if_the_network_errors_while_it_waits():
    import asyncio

    from solders.keypair import Keypair

    from bot import sniper as sn

    kp = Keypair()
    s = sn.Sniper(kp, sol_usd=100.0, cfg={**sn.DEFAULTS, "live": True})
    s.program_of = lambda m: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
    s.curve = lambda m, lam: 6_000_000.0

    class Resp:
        def __init__(self, d): self.d = d
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def json(self, content_type=None): return self.d

    class Flaky:                                          # the buy is sent, then the network errors while it waits
        def post(self, url, json=None, timeout=None):
            m = json["method"]
            if m == "getBalance":
                return Resp({"result": {"value": 5_000_000_000}})
            if m == "getLatestBlockhash":
                return Resp({"result": {"value": {"blockhash": "11111111111111111111111111111111"}}})
            if m == "sendTransaction":
                return Resp({"result": "ignored"})
            raise TimeoutError("the node didn't answer")
    real, quick = _quick_sleep()
    asyncio.sleep = quick
    try:
        asyncio.run(s.buy(Flaky(), "So11111111111111111111111111111111111111112", 0.0))
    finally:
        asyncio.sleep = real
    u = s.unconfirmed.get("So11111111111111111111111111111111111111112")
    assert u and len(u["sig"]) > 60                       # its signature (known before sending) is kept to follow up


def test_sniper_needs_two_readings_before_calling_a_coin_gone():
    import asyncio

    from solders.keypair import Keypair

    from bot import sniper as sn

    s = sn.Sniper(Keypair(), cfg={**sn.DEFAULTS, "live": True})
    answers = [0, 1000]                                   # a lagging node says "gone", the next reading says it's there
    async def held(session, mint, prog):
        return answers.pop(0)
    s._held = held
    real, quick = _quick_sleep()
    asyncio.sleep = quick
    try:
        assert asyncio.run(s._gone(None, "M", "P")) is False
    finally:
        asyncio.sleep = real


def _resp(d):
    class Resp:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def json(self, content_type=None): return d
    return Resp()


def test_sniper_checks_the_chain_before_giving_up_on_an_old_buy():
    import asyncio
    import time as _t

    from solders.keypair import Keypair

    from bot import sniper as sn

    kp = Keypair()
    owner, mint = str(kp.pubkey()), "So11111111111111111111111111111111111111112"
    told = []
    s = sn.Sniper(kp, sol_usd=100.0, cfg={**sn.DEFAULTS, "live": True}, tell=lambda t, b: told.append(t))
    session, calls = _fake_chain(owner, mint, [-252_000_000], [5_900_000_000_000])
    s.unconfirmed[mint] = {"sig": "SIGX", "lamports": 250_000_000, "prog": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
                           "t": 0.0, "sent": _t.time() - 3600}         # from a run an hour ago: it did land
    asyncio.run(s.check_unconfirmed(session))
    assert mint in s.open and s.open[mint]["spent"] == 252_000_000 and not told


def test_sniper_counts_an_old_buy_it_cant_settle_as_spent():
    import asyncio
    import time as _t

    from solders.keypair import Keypair

    from bot import sniper as sn

    told = []
    s = sn.Sniper(Keypair(), sol_usd=100.0, cfg={**sn.DEFAULTS, "live": True}, tell=lambda t, b: told.append(t))

    class Down:                                           # the network doesn't answer at all
        def post(self, url, json=None, timeout=None):
            raise TimeoutError("no answer")
    s.unconfirmed["M"] = {"sig": "SIGX", "lamports": 250_000_000, "prog": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
                          "t": 0.0, "sent": _t.time() - 3600}
    before = s.money()
    asyncio.run(s.check_unconfirmed(Down()))              # a network outage is not an answer: it keeps checking
    assert "M" in s.unconfirmed and s.money() == before and told == ["🎯 Sniper: can't check a buy"]
    s.unconfirmed["M"]["checked"] = 0
    asyncio.run(s.check_unconfirmed(Down()))              # and says so only once
    assert told == ["🎯 Sniper: can't check a buy"]

    async def unclear(session, mint, u, age):             # the network answered, and it's still unclear
        return False
    s._settle_buy = unclear
    s.unconfirmed["M"]["checked"] = 0
    asyncio.run(s.check_unconfirmed(Down()))
    assert "M" not in s.unconfirmed and told[-1] == "🎯 Sniper: a buy it couldn't settle"
    assert round(before - s.money(), 2) == 25.4 and s.trades[-1]["ret"] == -1.0     # $25 + the account rent, to be safe
    s._checking = True                                    # a pass already running: a second one does nothing
    s.unconfirmed["N"] = {**s.trades[-1], "lamports": 1, "sent": 0.0, "prog": "x"}
    asyncio.run(s.check_unconfirmed(Down()))
    assert "N" in s.unconfirmed


def test_sniper_never_sends_a_sale_without_a_price_to_protect_it():
    import asyncio

    from solders.keypair import Keypair

    from bot import sniper as sn

    kp = Keypair()
    owner, mint = str(kp.pubkey()), "So11111111111111111111111111111111111111112"
    s = sn.Sniper(kp, sol_usd=100.0, cfg={**sn.DEFAULTS, "live": True}, tell=lambda t, b: None)
    inner, calls = _fake_chain(owner, mint, [240_000_000], [-1000])

    class NoCurve:                                        # the curve can't be read right now
        def post(self, url, json=None, timeout=None):
            if json["method"] == "getAccountInfo":
                calls.append("getAccountInfo")
                return _resp({"result": {"value": None}})
            return inner.post(url, json=json, timeout=timeout)
    s.open[mint] = {"mint": mint, "spent": 250_000_000, "tokens": 1000, "prog": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
                    "t": 0.0}
    real, quick = _quick_sleep()
    asyncio.sleep = quick
    try:
        asyncio.run(s.sell(NoCurve(), mint, 0.0, "time's up"))
    finally:
        asyncio.sleep = real
    assert "sendTransaction" not in calls and s.open[mint]["stuck"] == 1
    assert s.stats["sell: couldn't read the curve"] == 3


def test_sniper_books_a_sale_it_cant_read_at_its_guaranteed_minimum():
    import asyncio

    from solders.keypair import Keypair

    from bot import sniper as sn

    told = []
    s = sn.Sniper(Keypair(), sol_usd=100.0, cfg={**sn.DEFAULTS, "live": True}, tell=lambda t, b: told.append(t))
    s.open["M"] = o = {"mint": "M", "spent": 250_000_000, "tokens": 1000, "prog": "x", "t": 0.0,
                       "sell_sigs": ["S1"], "sell_expect": {"S1": 270_000_000}}

    async def status(session, sig): return {"confirmationStatus": "confirmed", "err": None}
    async def tx(session, sig): return None                 # landed, but the node can't hand it over
    s._status, s._tx = status, tx
    real, quick = _quick_sleep()
    asyncio.sleep = quick
    try:
        asyncio.run(s._find_sale(None, "M", o, "time's up", 0.0))
    finally:
        asyncio.sleep = real
    assert s.trades[-1]["received"] == 270_000_000 and round(s.trades[-1]["pnl"], 2) == 2.0
    assert told == ["🎯 Sniper: a sale it couldn't read"]


def test_sniper_stops_buying_and_gets_out_when_the_lab_feed_looks_wrong():
    import asyncio
    import time as _t

    from solders.keypair import Keypair

    from bot import sniper as sn

    s = sn.Sniper(Keypair(), sol_usd=100.0, cfg={**sn.DEFAULTS, "live": True}, tell=lambda t, b: None)
    assert s.can_buy("A") is None
    s.feed_ok = lambda: False
    assert s.can_buy("A") == "the lab's feed looks wrong"
    s.open["M"] = {"mint": "M", "spent": 1, "tokens": 1, "prog": "x", "t": _t.time()}
    sold = []

    async def sell(session, mint, decided, why=""):
        sold.append(why)
        s.open.pop(mint, None)
    s.sell = sell
    asyncio.run(s.run(None, _t.time() + 0.2))
    assert sold == ["the lab's feed looks wrong"]


def test_direct_buyer_counts_a_graduated_coin_with_no_price_as_a_loss_and_finishes_sales_at_the_end():
    import asyncio
    import base64
    import struct
    import time as _t

    from bot import pump_direct as pd

    d = pd.DirectBuyer(sol_usd=100.0)
    mint = "So11111111111111111111111111111111111111112"
    d.open[mint] = {"mint": mint, "in": 500_000_000, "tok": 1000, "prog": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"}
    raw = bytearray(160)
    struct.pack_into("<QQ", raw, 8, int(800_000_000 * 1e6), int(40 * 1e9)); raw[48] = 1     # its curve finished

    async def rpc(session, method, params):
        return {"value": {"data": [base64.b64encode(bytes(raw)).decode(), "base64"]}}, None
    async def no_price(session, mint, tokens):
        await asyncio.sleep(0.3)                          # slow: still pricing when the run ends
        return None
    d._rpc, d._jupiter_quote = rpc, no_price
    d.lab_sell(mint, _t.time() - 5, "time's up")
    d.lab_sell(mint, _t.time() - 5, "time's up")           # a second sell for the same bet is ignored
    assert len(d.queue) == 1
    asyncio.run(d.run(None, _t.time() + 0.05))
    assert mint not in d.open and len(d.trades) == 1 and d.trades[0]["sell_ok"] is False
    assert d.recent(1) == (1, -1.0)                        # the strict check counts it as a total loss


def test_launch_lab_never_snipes_a_new_coin_priced_in_something_other_than_sol():
    import base64
    import struct

    from solders.pubkey import Pubkey

    from bot import launch_lab as ll

    def create(mint: bytes, quote: bytes):
        raw = bytearray(8)
        raw[:8] = next(k for k, v in ll.DISC.items() if v == "CreateEvent")
        for txt in (b"Coin", b"CN", b"https://x"):
            raw += struct.pack("<I", len(txt)) + txt
        raw += mint + b"\x05" * 96 + bytes(40)              # bonding curve, user, creator; timestamp + 4 numbers
        raw += bytes(Pubkey.from_string("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb")) + b"\x00\x00" + quote + bytes(30)
        return ll.decode("Program data: " + base64.b64encode(bytes(raw)).decode())

    sol = create(b"\x01" * 32, bytes(Pubkey.from_string(ll.WSOL_MINT)))
    usdc = create(b"\x02" * 32, b"\x09" * 32)
    assert sol["quote_sol"] is True and usdc["quote_sol"] is False
    assert sol["token_program"] == "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" and sol["mayhem"] is False
    assert ll.sane(sol) and not ll.sane(usdc)            # a SOL buy of it can't go through: it's never seen


def test_sniper_last_sale_try_keeps_a_floor_and_practice_skips_network_failures():
    import asyncio
    import inspect

    from bot import launch_lab as ll
    from bot import pump_direct as pd
    from bot import sniper as sn

    assert "0.25, 0.10]" in inspect.getsource(sn.Sniper.sell)     # never a sale with no minimum at all
    d = pd.DirectBuyer(sol_usd=100.0)
    mint = "So11111111111111111111111111111111111111112"
    d.open[mint] = {"mint": mint, "in": 500_000_000, "tok": 1000, "prog": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"}

    async def down(session, method, params):
        return None, "TimeoutError"
    d._rpc = down
    real, quick = _quick_sleep()
    asyncio.sleep = quick
    try:
        asyncio.run(d._handle_one(None, ("sell", mint, 0.0, "time's up")))
    finally:
        asyncio.sleep = real
    assert mint not in d.open and d.trades == []          # a network failure says nothing about the coin: left out
    d.lab_buy("X", 0.0)
    d.lab_buy("X", 1.0)                                   # one bet per coin
    assert len(d.queue) == 1
    usdc = {"kind": "create", "mint": "Q1", "quote_sol": False}
    assert not ll.sane(usdc)
    later = {"kind": "trade", "mint": "Q1", "sol": 0.1, "vsol": 30.0, "vtok": 1e9, "real_sol": 0.1}
    assert not ll.sane(later)                             # a later trade of it that can't be read the same way


def test_sniper_skips_a_buy_with_no_price_to_protect_it():
    import asyncio

    from solders.keypair import Keypair

    from bot import sniper as sn

    kp = Keypair()
    s = sn.Sniper(kp, sol_usd=100.0, cfg={**sn.DEFAULTS, "live": True})
    s.program_of = lambda m: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
    s.curve = lambda m, lam: None                         # the lab has no price for this coin
    session, calls = _fake_chain(str(kp.pubkey()), "M", [0], [0])
    asyncio.run(s.buy(session, "M", 0.0))
    assert "sendTransaction" not in calls and s.stats == {"buy skipped: no price to protect it": 1}
    assert "M" not in s.unconfirmed and not s.busy


def _coin_events(mint="MINT", creator="CREATOR"):
    """A launch at t=1000, then trades: (time, vsol, vtok in tokens, sol, buy, user)."""
    return {"kind": "create", "mint": mint, "creator": creator, "user": creator, "symbol": "X", "name": "X"}


def test_research_log_snapshots_know_only_the_past_and_outcomes_are_measured_right(tmp_path):
    from bot import coin_log as cl

    lg = cl.CoinLog(data_dir=tmp_path)
    lg.on_event(1000.0, _coin_events())

    def tr(t, vsol, sol, buy, user):
        lg.on_event(t, {"kind": "trade", "mint": "MINT", "vsol": vsol, "vtok": 1e9, "sol": sol, "buy": buy, "user": user})
    tr(1000.5, 30.0, 0.5, True, "CREATOR")                # the dev buy: price 30/1e9 is e0
    for i, t in enumerate((1002, 1003, 1004, 1005, 1006)):
        tr(t, 30.0 + i + 1, 1.0, True, f"W{i}")            # 5 other buyers in 6 s
    tr(1011, 45.0, 2.0, True, "W9")                        # after the 10-s snapshot: not in it
    tr(1030, 30.0 * 1.3, 1.0, False, "CREATOR")            # the creator sells
    lg.tick(1061)                                          # the 60-s snapshot, taken with no trade after 60 s
    tr(1100, 30.0 * 1.3 * 1.6, 3.0, True, "W10")           # +60% from the 60-s price: crosses +25 and +50 (not +100)
    tr(1400, 30.0 * 0.5, 2.0, False, "W10")
    tr(2000, 30.0 * 0.7, 0.1, True, "W11")
    lg.tick(3000)                                          # quiet 1000 s after its last trade: finished early
    assert "MINT" not in lg.tracks
    r = lg.buf["c"][0]
    assert r["s10"]["n"] == 6 and r["s10"]["u"] == 5 and r["s10"]["t5"] == 6.0 and r["s10"]["dv"] == 0.5
    assert "cs" not in r["s10"] and r["s60"]["cs"] == 1 and r["s60"]["u"] == 6     # the 11-s buyer shows up at 60 s
    assert r["e60"] == 1.3 and r["x60"] == {"+25": [40.0, 1.6], "+50": [40.0, 1.6], "-20": [340.0, 0.3846],
                                            "-35": [340.0, 0.3846]}           # the drop gapped to -62%
    assert r["f0"] == 0.5
    assert r["mk"]["5"] == [2.08, 2.08, 2.08]                        # at 5 min: high, low, last (vs e0); the
    assert r["mk"]["30"] == [2.08, 0.5, 0.7]                         # drop at 6m40s isn't in the 5-min mark
    assert r["mk"]["60"] == [2.08, 0.5, 0.7]                         # nothing after it went quiet
    assert r["cs"] == 30.0 and r["N"] == 11 and "cut" not in r
    assert lg.creators[cl.tag("CREATOR")] == [1, 0, 0]               # its record: 1 finished coin (ended at 0.7x)
    lg.on_event(4000.0, _coin_events("MINT2"))
    assert lg.tracks["MINT2"].ctx["cp"] == 1                          # the creator's next launch knows its past


def test_research_log_files_round_trip_and_old_ones_are_pruned(tmp_path):
    import time as _t

    from bot import coin_log as cl

    lg = cl.CoinLog(data_dir=tmp_path)
    old = tmp_path / "b-2000-01-01.jsonl.gz"
    tmp_path.mkdir(exist_ok=True)
    import gzip
    with gzip.open(old, "wt") as f:
        f.write('{"t": 1}\n')
    lg.bet({"k": "snipe", "t": 1_800_000_000, "r": -0.03})
    lg.flush(1_800_000_000)
    lg.bet({"k": "snipe", "t": 1_800_000_100, "r": 0.10})
    lg.flush(1_800_000_100)                               # appended to the same day's file
    assert not old.exists()
    rows = cl.read("b", tmp_path)
    assert [r["r"] for r in rows] == [-0.03, 0.10] and lg.buf["b"] == []
    lg.on_event(_t.time(), _coin_events("M3"))
    lg.close()                                            # a run ends: a coin still followed is written, marked cut
    c = cl.read("c", tmp_path)
    assert c[0]["m"] == "M3" and "cut" in c[0]


def test_lab_logs_every_ghost_bet_with_the_market_at_its_signal(tmp_path):
    from bot import coin_log as cl
    from bot import launch_lab as ll

    lab = ll.Lab(sol_usd=100.0)
    lab.clog = cl.CoinLog(data_dir=tmp_path)
    t = {"kind": "trade", "mint": "M", "vsol": 30.0, "vtok": 1.07e9, "real_sol": 0.0, "sol": 0.5, "buy": True,
         "user": "u0", "fee": 0.0125, "tok": 1e7}
    lab.event(1000.0, {**_coin_events("M")})
    lab.event(1000.2, t)
    g = lab.ghosts["snipe"]
    assert "M" in g.pending and g.pending["M"]["ctx"]["lr"] == 0.1     # the snipe signal, with its context
    lab.event(1002.0, {**t, "vsol": 31.0, "user": "u1"})                # filled
    assert "M" in g.positions
    c = lab.coins["M"]
    lab.close(g, c, 1010.0, "test exit")
    rows = [r for r in lab.clog.buf["b"] if r["k"] == "snipe"]
    assert rows and rows[0]["m"] == "M" and rows[0]["x"] == "test exit" and "hr" in rows[0] and "mi" in rows[0]
    assert rows[0]["ag"] == 0.0 and rows[0]["nb"] == 1 and isinstance(rows[0]["r"], float)


def test_research_log_errors_never_stop_the_lab(tmp_path):
    from bot import coin_log as cl
    from bot import launch_lab as ll

    lab = ll.Lab(sol_usd=100.0)
    lab.clog = cl.CoinLog(data_dir=tmp_path)
    lab.clog.tracks = None                                # broken on purpose: every log call now fails
    t = {"kind": "trade", "mint": "M", "vsol": 30.0, "vtok": 1.07e9, "real_sol": 0.0, "sol": 0.5, "buy": True,
         "user": "u0", "fee": 0.0125, "tok": 1e7}
    lab.event(1000.0, {**_coin_events("M")})
    lab.event(1000.2, t)
    lab.tick(1001.0)
    assert "M" in lab.ghosts["snipe"].pending             # the lab still trades
    assert lab.clog.stats["error in on_event"] == 2


def test_brain_base_rates_count_gains_after_real_costs():
    from bot import brain

    rows = [{"N": 1, "t": 1},                                                        # never traded after launch
            {"N": 9, "h1": [1.3, 1.0], "mk": {"5": [1.1, 0.9, 1.0]}, "e60": 1.0},   # +30% high: +25% after 3.5%
            {"N": 9, "h1": [1.2, 1.0], "mk": {"5": [2.2, 1.0, 2.1]}, "e60": 1.1},   # +120% at 5 min; +100% from 1 min
            {"N": 9, "h1": [1.0, 0.5], "mk": {"5": [0.6, 0.4, 0.5]}, "e60": 0.5, "my": 1}]
    b = brain.base_rates(rows, cost=0.035)
    n = b["normal"]["5"]
    assert b["coins"] == 4 and b["dead"] == 1 and b["n_mayhem"] == 1 and n["n"] == 2
    assert n["launch +25%"] == 1.0 and n["launch +100%"] == 0.5 and n["1 min +100%"] == 0.0 and n["1 min +50%"] == 0.5
    assert n["launch, held: ended up"] == 0.5
    assert any("normal, within 5 min" in line for line in brain.base_rates_lines(b))


def _synthetic_bets(edge_mean=None, noise_mean=-0.05, days=8, strategies=8, seed=1):
    """Bets for `strategies` noise strategies over `days` days (6 an hour each); if edge_mean is set, strategy "edge"
    makes that much a trade in minutes :20-:29 only (and the noise elsewhere)."""
    import datetime
    import random
    from zoneinfo import ZoneInfo

    rng = random.Random(seed)
    base = datetime.datetime(2026, 11, 12, tzinfo=ZoneInfo("America/Chicago")).timestamp()

    def ret(mean):                                         # rare big wins, common small losses, like the lab's
        win_p = (mean + 0.07) / 0.45                       # win +38%, lose -7%: mean = p*0.38 - (1-p)*0.07
        return 0.38 if rng.random() < win_p else -0.07
    keys = [f"s{i}" for i in range(strategies)] + (["edge"] if edge_mean is not None else [])
    out = []
    for d in range(days):
        for hr in range(24):
            for k in keys:
                for _ in range(6):
                    mi = rng.randrange(60)
                    m = edge_mean if (k == "edge" and 20 <= mi < 30) else noise_mean
                    out.append({"k": k, "t": base + d * 86400 + hr * 3600 + mi * 60 + rng.random() * 59,
                                "mi": mi, "hr": hr, "r": round(ret(m), 4)})
    return out


def test_brain_finds_the_one_real_edge_and_approves_no_noise():
    from bot import brain

    cfg = dict(brain.DEFAULTS)
    tm = brain.timing_map(_synthetic_bets(edge_mean=0.12), cfg)
    assert tm["approved"] == ["edge|slot2"]                 # found, and nothing else
    w = tm["windows"]["edge|slot2"]
    assert w["lb"] > cfg["target"] and w["oos_n"] >= cfg["min_oos_trades"] and w["oos_mean"] > 0
    assert not tm["windows"]["edge|all"]["ok"]              # the strategy overall still loses
    assert any("Approved: Edge" in line or "Approved: edge" in line for line in brain.timing_lines(tm, cfg))


def test_brain_rejects_noise_right_at_the_target_and_shuffled_time_kills_the_edge():
    import random

    from bot import brain

    cfg = dict(brain.DEFAULTS)
    flat = brain.timing_map(_synthetic_bets(noise_mean=0.02, days=10, seed=2), cfg)
    assert flat["approved"] == []                          # +2% true edge everywhere: never "beats" +2%
    bets = _synthetic_bets(edge_mean=0.12, seed=3)
    rng = random.Random(4)
    minutes = [b["mi"] for b in bets]
    rng.shuffle(minutes)                                   # a lookahead check: with the times scrambled, a timing
    for b, m in zip(bets, minutes):                        # edge must vanish
        b["mi"] = m
    assert brain.timing_map(bets, cfg)["approved"] == []
    assert any("Approved: none" in line for line in brain.timing_lines(flat, cfg))


def test_brain_takes_real_fees_off_and_ignores_run_end_and_super_bot_bets():
    from bot import brain

    cfg = dict(brain.DEFAULTS)
    rows = brain.usable_bets([{"k": "snipe", "t": 1_794_500_000, "mi": 5, "hr": 3, "r": 0.023},
                              {"k": "snipe", "t": 1_794_500_000, "mi": 5, "hr": 3, "r": 0.5, "e": 1},
                              {"k": "brain", "t": 1_794_500_000, "mi": 5, "hr": 3, "r": 0.5}], cfg)
    assert len(rows) == 1 and round(rows[0]["ret"], 4) == 0.018 and rows[0]["day"]


def _synthetic_coins(signal=True, days=8, per_day=600, seed=5):
    import datetime
    import random
    from zoneinfo import ZoneInfo

    rng = random.Random(seed)
    base = datetime.datetime(2026, 11, 12, tzinfo=ZoneInfo("America/Chicago")).timestamp()
    out = []
    for d in range(days):
        for i in range(per_day):
            buyers = rng.randrange(1, 40)
            top = rng.random()
            p_win = (0.75 if buyers >= 30 else 0.08) if signal else 0.15
            win = rng.random() < p_win
            crash = (not win) and rng.random() < (0.8 if (signal and top > 0.7) else 0.3)
            lo30 = 0.3 if crash else 0.7
            hr = rng.randrange(24)
            out.append({"m": f"C{d}-{i}", "t": base + d * 86400 + hr * 3600 + rng.random() * 3500, "hr": hr, "N": 20,
                        "e60": 1.0, "s60": {"n": buyers + 3, "u": buyers, "top": round(top, 3), "bs": buyers * 0.3},
                        "s10": {"n": 2, "u": 1}, "x60": ({"+50": [120.0, 1.5]} if win else {"-35": [200.0, lo30]}),
                        "mk": {"5": [1.1, 0.8, 0.9], "30": [1.5 if win else 1.0, lo30, 1.2 if win else lo30]},
                        "h1": [1.0, 0.9 if not crash else 0.45]})
    return out


def test_brain_coin_model_finds_a_real_first_minute_signal_and_rejects_noise():
    from bot import brain

    cfg = dict(brain.DEFAULTS)
    m = brain.coin_model(_synthetic_coins(signal=True), cfg)
    assert m["ok"] and m["lift"] > 2.5 and m["mean"] > 0.05 and m["picked"] >= 100
    assert m["calibration"] and m["calibration"][-1][2] > 0.4      # high predictions really won more often
    n = brain.coin_model(_synthetic_coins(signal=False, seed=6), cfg)
    assert not n["ok"] and (n.get("lift") or 1.0) < 1.6             # nothing to find: nothing approved


def test_brain_rug_filter_reports_what_it_catches_and_what_it_costs():
    from bot import brain

    cfg = dict(brain.DEFAULTS)
    coins = _synthetic_coins(signal=True)
    rf = brain.rug_filter(coins, [], cfg)
    o = rf["one_minute"]
    assert o["rugs_caught"] > o["winners_lost"] and o["flagged"] > 0
    lines = brain.model_lines(brain.coin_model(coins, cfg), rf)
    assert any(line.startswith("Coin model (tested only on days it never saw)") for line in lines)
    assert any(line.startswith("Rug filter at 1 minute") for line in lines)
    assert brain.trade_60({"e60": 1.0, "x60": {"-35": [50.0, 0.1]}}, 0.035) < -0.89      # a gap down counts in full


def test_brain_super_bot_sits_out_unless_a_window_is_approved(tmp_path):
    from bot import launch_lab as ll

    def fresh_coin(lab, mint, t0):
        lab.event(t0, {"kind": "trade", "mint": mint, "vsol": 30.0, "vtok": 1.07e9, "real_sol": 0.0, "sol": 0.5,
                       "buy": True, "user": "u0", "fee": 0.0125, "tok": 1e7})
    lab = ll.Lab(sol_usd=100.0)
    fresh_coin(lab, "A", 1000.0)
    assert "A" in lab.ghosts["snipe"].pending                         # the paper bots trade everything
    assert "A" not in lab.accts["brain"].pending and "A" not in lab.ghosts["brain"].pending
    assert len(lab.brain_sat) > 0 and "sat out" in lab.brain_line(1001.0)
    lab.brain["approved"] = {"snipe|all"}                             # once a window passes the strict test
    fresh_coin(lab, "B", 1002.0)
    assert lab.accts["brain"].pending["B"]["via"] == "snipe" and "B" in lab.ghosts["brain"].pending
    lab.brain["approved"] = {"snipe|slot5"}                           # approved only in minutes :50-:59
    import datetime
    from zoneinfo import ZoneInfo
    t = datetime.datetime(2026, 11, 12, 3, 15, tzinfo=ZoneInfo("America/Chicago")).timestamp()
    fresh_coin(lab, "C", t)
    assert "C" not in lab.accts["brain"].pending


def test_brain_buys_the_coin_models_pick_only_once_the_model_passed(tmp_path):
    from bot import coin_log as cl
    from bot import launch_lab as ll

    class Sure:                                                        # a stand-in model: always 90%
        def predict_proba(self, X):
            import numpy as np
            return np.array([[0.1, 0.9] for _ in X])
    lab = ll.Lab(sol_usd=100.0)
    lab.clog = cl.CoinLog(data_dir=tmp_path)
    lab.clog.on_snap = lab.brain_coin
    t = {"kind": "trade", "mint": "M", "vsol": 30.0, "vtok": 1.07e9, "real_sol": 0.0, "sol": 0.5, "buy": True,
         "user": "u0", "fee": 0.0125, "tok": 1e7}
    lab.event(1000.0, _coin_events("M"))
    lab.event(1000.2, t)
    lab.tick(1061.0)                                                   # the first minute is in: model not passed
    assert "M" not in lab.accts["brain"].pending
    lab.brain.update(model=Sure(), cut=0.5, model_ok=True)
    lab.event(1100.0, _coin_events("N"))
    lab.event(1100.2, {**t, "mint": "N"})
    lab.tick(1161.0)
    assert lab.accts["brain"].pending["N"]["via"] == "model"
    lab.event(1163.0, {**t, "mint": "N", "vsol": 31.0})                 # filled (1.5 s after the signal)
    pos = lab.accts["brain"].positions["N"]
    lab.event(1170.0, {**t, "mint": "N", "vsol": 31.0 * 1.6})           # +60%: the model trade's +50% exit
    assert pos.get("selling") and "take profit" in pos["selling"]["why"]


def test_brain_live_approvals_reach_the_lab(tmp_path):
    import gzip
    import json

    from bot import brain
    from bot import launch_lab as ll

    with gzip.open(tmp_path / "b-2026-11-12.jsonl.gz", "wt") as f:
        for r in _synthetic_bets(edge_mean=0.12):
            f.write(json.dumps(r) + "\n")
    out = tmp_path / "live.pkl"
    brain.main(data_dir=tmp_path, live_path=out)
    lab = ll.Lab(sol_usd=100.0)
    assert ll.load_brain(lab, out) and lab.brain["approved"] == {"edge|slot2"} and not lab.brain["model_ok"]
    assert ll.load_brain(lab, tmp_path / "missing.pkl") is False and "couldn't load" in lab.brain["note"]


def test_brain_reports_side_by_side_with_break_even_and_sit_outs(tmp_path):
    import gzip
    import json
    import time as _t

    from bot import brain

    cfg = dict(brain.DEFAULTS)
    now = _t.time()
    rows = ([{"k": "snipe", "t": now - 3600, "mi": 1, "hr": 2, "r": 0.385} for _ in range(2)]
            + [{"k": "snipe", "t": now - 3600, "mi": 1, "hr": 2, "r": -0.065} for _ in range(8)]
            + [{"k": "random", "t": now - 3600, "mi": 1, "hr": 2, "r": -0.045}]
            + [{"k": "_sat", "t": now - 3600, "n": 40}])
    with gzip.open(tmp_path / f"b-{_t.strftime('%Y-%m-%d', _t.gmtime(now))}.jsonl.gz", "wt") as f:
        f.write("".join(json.dumps(r) + "\n" for r in rows))
    bb = brain.BetBlocks(cfg)
    for r in rows:
        bb.add(r)
    rec = brain.record(bb.raw["snipe"])
    assert rec["win_rate"] == 0.2 and round(rec["avg_win"], 3) == 0.38 and round(rec["avg_loss"], 3) == -0.07
    assert round(rec["break_even"], 3) == round(0.07 / 0.45, 3)          # needs 15.6% to break even at this payoff
    lines = brain.side_by_side_lines(bb.raw, bb.sat)
    assert "The brain (super bot 3): no trades (sat out 40 signals: nothing qualified)." in lines[1]
    assert lines[2].startswith("• Took every signal: 11 trades, won 18.2%")
    text = brain.weekly(tmp_path, cfg)
    assert "sat out 40 signals" in text and "Approved windows: 0" in text and len(text) < 3000


def test_lab_logs_what_the_brain_sat_out(tmp_path):
    from bot import coin_log as cl
    from bot import launch_lab as ll

    lab = ll.Lab(sol_usd=100.0)
    lab.clog = cl.CoinLog(data_dir=tmp_path)
    lab.event(1000.0, {"kind": "trade", "mint": "A", "vsol": 30.0, "vtok": 1.07e9, "real_sol": 0.0, "sol": 0.5,
                       "buy": True, "user": "u0", "fee": 0.0125, "tok": 1e7})
    lab.tick(1001.0)
    lab.tick(1001.0 + ll.SIGN_EVERY)                                    # the 5-minute signs row
    sat = [r for r in lab.clog.buf["b"] if r["k"] == "_sat"]
    assert sat and sat[0]["n"] >= 1 and lab._sat_n == 0


def test_brain_go_live_gate_only_reports_and_needs_all_its_numbers():
    from bot import brain

    cfg = dict(brain.DEFAULTS)
    assert "0 of 300 practice trades" in brain.gate_line({}, {}, cfg)
    short = brain.gate_line({"brain": [320, 320 * 0.031, 90, 64.0]}, {"brain": 0}, cfg, now=20 * 86400)
    assert "2.9 of 4 weeks" in short and "numbers are met" not in short          # not 4 weeks yet
    met = brain.gate_line({"brain": [320, 320 * 0.031, 90, 64.0]}, {"brain": 0}, cfg, now=30 * 86400)
    assert "numbers are met; real money still only if you say so" in met


def test_super_bots_trades_get_a_real_price_check_next_to_the_lab():
    from bot import launch_lab as ll
    from bot import pump_direct as pd

    class Rec:
        def __init__(self):
            self.calls = []
        def lab_buy(self, mint, now, lab_tokens=None): self.calls.append(("buy", mint))
        def lab_sell(self, mint, now, why=""): self.calls.append(("sell", mint))
        def lab_result(self, mint, r): self.calls.append(("result", mint, round(r, 3)))
    lab = ll.Lab(sol_usd=100.0)
    rec = lab.checks["timing"] = Rec()
    lab.event(1000.0, {"kind": "trade", "mint": "A", "vsol": 30.0, "vtok": 1.07e9, "real_sol": 0.0, "sol": 0.5,
                       "buy": True, "user": "u0", "fee": 0.0125, "tok": 1e7})
    assert rec.calls == []                                # a ghost's snipe: not the super bot's own trade
    lab._buy(lab.accts["timing"], "A", 1001.0, "test", via="snipe")
    lab._buy(lab.ghosts["timing"], "A", 1001.0, "test", via="snipe")
    assert rec.calls == [("buy", "A")]                     # the real account only, once
    lab.event(1003.0, {"kind": "trade", "mint": "A", "vsol": 31.0, "vtok": 1.06e9, "real_sol": 1.0, "sol": 0.5,
                       "buy": True, "user": "u1", "fee": 0.0125, "tok": 1e7})
    lab.close(lab.accts["timing"], lab.coins["A"], 1010.0, "test exit")
    assert rec.calls[-1][0] == "result" and rec.calls[-1][1] == "A"
    ck = lab.checks["timing"] = pd.DirectBuyer(sol_usd=100.0, usd=250.0)
    ck.stats["signals"] = 3
    ck.trades = [{"mint": "A", "in": 100, "out": 110, "sell_ok": True, "sold": 5000, "lab_ret": 0.2},
                 {"mint": "B", "in": 100, "out": 90, "sell_ok": True, "sold": 5000, "lab_ret": 0.0}]
    line = lab.check_lines(5100.0)[0]
    assert line.startswith("• Super bot at real prices") and "+0.0% a trade vs the lab's +10.0% on the same trades" in line


def test_kalshi_big_reads_the_order_book_and_walks_it_with_real_fees():
    from bot import kalshi as k
    from bot import kalshi_big as kb
    book = kb.parse_book({"orderbook_fp": {"yes_dollars": [["0.3000", "50"], ["0.3200", "10"]],
                                           "no_dollars": [["0.3500", "80"], ["0.3700", "40"], ["0.3800", "30.5"]]}})
    assert book["yes"] == [(0.62, 30.5), (0.63, 40), (0.65, 80)]                     # YES asks = 1 - NO bids, cheapest first
    assert book["no"] == [(0.68, 10), (0.70, 50)]
    old = kb.parse_book({"orderbook": {"yes": [[30, 5]], "no": [[38, 7]]}})          # the older cents format
    assert old == {"yes": [(0.62, 7)], "no": [(0.70, 5)]}
    f = kb.walk(book["yes"], 100, 0.65)
    assert f["levels"][0] == [0.62, 30] and f["levels"][1] == [0.63, 40] and f["levels"][2][0] == 0.65
    assert f["cost"] <= 100 and f["count"] == sum(n for _, n in f["levels"])
    assert abs(f["fees"] - sum(k.fee(p, n) for p, n in f["levels"])) < 1e-9          # Kalshi's fee at every level
    assert f["avg"] > 0.62                                                           # not the top price for everything
    thin = kb.walk(book["yes"], 100, 0.62)                                           # the limit stops it at the top level
    assert thin["count"] == 30 and thin["cost"] == round(30 * 0.62 + k.fee(0.62, 30), 2)
    taken = {}
    kb.walk(book["yes"], 15, 0.65, taken)                                            # someone else took 23 at 62c first
    assert taken == {0.62: 23} and kb.walk(book["yes"], 100, 0.62, taken)["count"] == 7
    fav = {"price": 0.62, "fair": 0.68}
    assert kb.limit_price(fav, {"pick": "favorite", "max_price": 0.80}, 0.03) == 0.65
    assert kb.limit_price(fav, {"pick": "favorite", "max_price": 0.63}, 0.03) == 0.63  # never past the strategy's limit
    edge = {"price": 0.62, "fair": 0.70}                                             # C: 5c+ edge after fees
    lim = kb.limit_price(edge, {"min_edge": 0.05, "max_price": 0.95}, 0.03)
    assert 0.62 <= lim < 0.65 and 0.70 - lim - k.fee(lim) >= 0.05 - 1e-9


def test_kalshi_big_accounts_trade_100_dollars_at_real_fills_next_to_the_old_accounts(tmp_path, monkeypatch):
    from bot import kalshi as k
    from bot import kalshi_big as kb
    monkeypatch.chdir(tmp_path)
    mk = lambda t, kind, lo, hi, ya, na: {"ticker": t, "strike_type": kind, "floor_strike": lo, "cap_strike": hi,
                                          "yes_sub_title": t, "yes_ask_dollars": str(ya), "yes_ask_size_fp": "100",
                                          "no_ask_dollars": str(na), "no_ask_size_fp": "100"}
    ev = {"event_ticker": "KXHIGHCHI-26NOV04", "title": "Chicago high Nov 4?", "markets": [
        mk("LOW", "less", None, 70, 0.15, 0.86), mk("MID", "between", 70, 71, 0.62, 0.40),
        mk("HIGH", "greater", 71, None, 0.30, 0.72)]}
    view = {"mu": 71.0, "sigma": 0.6, "floor": None, "late": False, "tomorrow": True, "why": "test"}
    asked = []
    books = {"MID": {"yes": [(0.62, 60), (0.63, 50), (0.64, 40), (0.65, 60), (0.70, 500)], "no": [(0.40, 500)]},
             "LOW": {"yes": [(0.15, 500)], "no": [(0.86, 200)]}}

    def book_of(ticker):
        asked.append(ticker)
        return books[ticker]
    settings = {"big_accounts": {"strategies": ["F", "G", "C"]}}
    strats = k.strategies({})
    st = kb.big_step(settings, [(ev, view)], strats, {}, 1_000.0, lambda t, m: None, book_of)
    f, g, c = st["F1000"], st["G1000"], st["C1000"]
    assert f["start"] == 1000 and "MID" in f["positions"] and asked.count("MID") == 1   # one book read, shared
    pf = f["positions"]["MID"]
    assert 95 < pf["cost"] <= 100 and pf["fill"]["top"] == 0.62 and pf["price"] > 0.62
    assert [p for p, _ in pf["fill"]["levels"]] == [0.62, 0.63, 0.64, 0.65]          # it walked the book
    assert abs(f["cash"] + pf["cost"] - 1000) < 1e-9
    pg = g["positions"]["MID"]                                                       # G gets what F left at 65c or less
    assert [p for p, _ in pg["fill"]["levels"]] == [0.65] and 10 < pg["cost"] < 100
    used = sum(n for p in (pf, pg) for _, n in p["fill"]["levels"])
    assert used == 60 + 50 + 40 + 60                                                 # all of it, never more
    assert "MID" not in c["positions"] and c["thin"] == 1                            # nothing left at C's limit: skipped
    assert c["positions"]["LOW"]["side"] == "no" and c["positions"]["LOW"]["fill"]["top"] == 0.86
    # settle: a win pays $1 a contract, the record keeps the fill
    cache = {"MID": {"result": "yes", "status": "finalized"}}
    st = kb.big_step(settings, [], strats, cache, 90_000.0, lambda t, m: None, book_of)
    r = st["F1000"]["results"][0]
    assert r["won"] and abs(r["profit"] - (pf["count"] - pf["cost"])) < 1e-9 and r["fill"]["top"] == 0.62
    assert kb.status_rows(settings)[0].startswith('RESULT {"strategy": "F1000"')
    # the old $100 accounts don't change: same check through step(), with the order book faked away
    monkeypatch.setattr(k, "weather_views", lambda events, now, state: [(ev, view)])
    k.step({"mode": "practice", "practice_cash": 100, **settings}, lambda t, m: None, events=[ev])
    old = json.loads(Path("kalshi_state_practice.json").read_text())
    assert old["variants"]["F"]["start"] == 100 and old["variants"]["F"]["cash"] > 90


def test_kalshi_real_money_gate_needs_enough_days_a_solid_low_end_and_a_good_last_week():
    from bot import kalshi_big as kb

    def results(days, per_day, gain, noise=0.30, bad_days=(), day_noise=0.05):
        out = []
        for d in range(days):
            for j in range(per_day):
                r = gain + (noise if j % 2 else -noise) + (day_noise if d % 2 else -day_noise) + (-0.6 if d in bad_days else 0.0)
                out.append({"event": f"KXHIGHCHI-26OCT{d + 1:02d}", "t": 0, "cost": 100.0, "profit": 100.0 * r,
                            "won": r > 0})
        return out
    good = results(20, 6, 0.08)                                     # 120 trades over 20 days, +8% a trade
    g = kb.gate(good, tests=3)
    assert g["passes"] and g["lcb"] > 0.01 and abs(g["rate"] - 0.08) < 1e-9
    assert not kb.gate(good[:60], 3)["passes"] and "60/100 trades" in kb.gate(good[:60], 3)["missing"][0]
    assert kb.gate(good, 50)["lcb"] < g["lcb"]                      # more things tested: a lower low end
    late = results(20, 6, 0.08, bad_days=(15, 16, 17, 18, 19))      # the last week lost
    assert not kb.gate(late, 3)["passes"] and not kb.gate(late, 3)["checks"]["last_week"][0]
    choppy = results(20, 6, 0.02, day_noise=0.5)                    # +2% a trade, but days swing too much to be sure
    assert not kb.gate(choppy, 3)["checks"]["lcb"][0]
    cfg = {**kb.DEFAULTS, "strategies": ["F", "G"]}
    state = {"F1000": {"cash": 1200.0, "positions": {}, "results": good}, "G1000": {"cash": 990.0, "positions": {}, "results": []}}
    title, msg, passing = kb.report(state, cfg, 3)
    assert passing == ["F1000"] and title.startswith("✅") and "F1000: $1,200.00" in msg and "none yet" in msg
    assert "Nothing is switched on" in msg


def test_kalshi_brain_uses_only_what_was_known_then_and_corrects_for_many_slices():
    from bot import kalshi_brain as kb
    rows = [{"day": d, "station": "KMDW", "mu2": 70.0, "spread2": 1.0, "actual": a, "event": {"markets": []}}
            for d, a in (("2026-10-01", 75.0), ("2026-10-02", 75.0), ("2026-10-03", 75.0), ("2026-10-04", 70.0))]
    h = {r["day"]: r for r in kb.honest(rows)}
    assert h["2026-10-01"]["bias"] == 0 and h["2026-10-02"]["bias"] == 0      # the day before isn't over at buy time
    assert h["2026-10-03"]["bias"] > 0                                         # Oct 1 (ended 2 days before) is known
    assert h["2026-10-03"]["mu"] == 70.0 + h["2026-10-03"]["bias"]             # the two-day-ahead forecast, corrected
    s = {"q": {"A": (0.62, 0.60), "B": (0.30, 0.28)}, "fav": "A", "chance": {"A": 0.55, "B": 0.40}, "top": "A",
         "result": {"A": "yes", "B": "no"}}
    assert kb.rule_pick(s, kb.STRATS["F"])["ticker"] == "A"                    # favorite, models agree, 60-80c
    assert kb.rule_pick({**s, "top": "B"}, kb.STRATS["F"]) is None
    assert kb.rule_pick(s, kb.STRATS["G"], band=(0.65, 0.70)) is None          # outside the slice's band
    c = kb.rule_pick({**s, "chance": {"A": 0.80, "B": 0.10}}, kb.STRATS["C"])
    assert c["ticker"] == "A" and c["side"] == "yes"                           # an edge after fees of 5c+
    assert kb.ret(0.62, True) > 0.5 and kb.ret(0.62, False) == -1.0

    def trades(n_days, per_day, r, name):
        return [{"day": f"2026-{9 + d // 30:02d}-{d % 30 + 1:02d}", "city": "X", "hour": 9, "ahead": 1, "price": 0.62,
                 "won": True, "r": r + (0.02 if (d + j) % 2 else -0.02), "src": "history"}
                for d in range(n_days) for j in range(per_day)]
    slices = {"F": trades(40, 5, 0.08, "F"), "G": trades(40, 5, 0.0, "G"), "C": trades(10, 3, 0.20, "C")}
    res = kb.judge(slices)
    assert res["tested"] == 3 and res["approved"] == ["F"] and res["slices"]["F"]["oos_n"] >= 30
    assert "only 30 trades" in res["slices"]["C"]["why"] and not res["slices"]["G"]["ok"]
    many = kb.judge({**slices, **{f"F|x{i}": slices["G"] for i in range(200)}})
    assert many["z"] > res["z"]                                                # more slices: a stricter bar
    assert kb.same_dropped({"G": slices["G"], "G|price 60-65c": list(slices["G"]), "G|city X": slices["G"][:5]}).keys() \
        == {"G", "G|city X"}
    big = {"event": "KXHIGHCHI-26NOV09", "opened": 1794600000, "t": 1794700000, "price": 0.63, "cost": 99.0,
           "profit": 58.0, "won": True}
    small = {**big, "cost": 4.9, "profit": 2.8}
    old = {"title": "Highest temperature in Chicago on Nov 9, 2026: 50° to 51°", "price": 0.62, "profit": 2.9, "won": True, "t": 0}
    live = kb.live_trades({"F": [small, old], "F1000": [big]}, {"KXHIGHCHI": "KMDW"}, "2026-11-05", {"Chicago": "KMDW"})
    assert len(live["F"]) == 1 and live["F"][0]["src"] == "live F1000" and live["F"][0]["city"] == "KMDW"
    only_old = kb.live_trades({"C": [old]}, {}, "2026-11-05", {"Chicago": "KMDW"})["C"][0]
    assert only_old["day"] == "2026-11-09" and only_old["hour"] is None and only_old["city"] == "KMDW"


def test_kalshi_blend_learns_each_citys_models_from_past_days_only_and_bets_past_fees_and_a_margin():
    from bot import kalshi_blend as bl
    days = [f"2026-10-{d:02d}" for d in range(1, 21)]
    rows = [{"day": d, "station": "KMDW", "actual": 70.0, "event": {"event_ticker": f"E{d}", "markets": []}} for d in days]
    highs = {"KMDW": {d: {"2": {"good": 70.5, "bad": 76.0}} for d in days}}
    fc = bl.forecasts(rows, highs)
    assert abs(fc["E2026-10-01"]["mu"] - 73.25) < 1e-9                  # nothing known yet: equal weights
    assert fc["E2026-10-02"]["mu"] == fc["E2026-10-01"]["mu"]            # the day before isn't over: still nothing
    assert abs(fc["E2026-10-20"]["mu"] - 70.0) < 0.6                     # learned: trust "good", correct "bad"'s +6
    late = bl.forecasts(rows[:-1] + [{**rows[-1], "actual": 99.0}], highs)
    assert late["E2026-10-20"]["mu"] == fc["E2026-10-20"]["mu"]          # a day's own result never changes its forecast
    m = bl.market_chances({"A": (0.62, 0.58), "B": (0.42, 0.38)})
    assert abs(sum(m.values()) - 1) < 1e-9 and m["A"] == 0.6
    snap = {9: {"q": {"A": (0.50, 0.48), "B": (0.52, 0.50)}, "model": {"A": 0.80, "B": 0.20},
                "market": {"A": 0.49, "B": 0.51}, "result": {"A": "yes", "B": "no"}}}
    t = bl.pick(snap, mix=1.0, margin=0.05)
    assert t and t["ticker"] == "A" and t["side"] == "yes" and t["won"]   # 80% vs 50c: past fee + slip + margin
    assert bl.pick(snap, mix=0.0, margin=0.05) is None                   # trusting only the market: no edge
    assert bl.pick(snap, mix=1.0, margin=0.40) is None                   # the margin isn't met


def test_kalshi_maker_bid_is_never_filled_by_a_trade_after_the_measurement_day_starts():
    from datetime import datetime, timezone
    from bot import kalshi as k
    ev = {"event_ticker": "EV", "title": "Chicago high Nov 9?",
          "markets": [{"ticker": "FAV", "yes_sub_title": "FAV", "yes_bid_dollars": "0.66", "yes_ask_dollars": "0.69"}]}
    start = 1000.0
    acct = {"cash": 100.0, "positions": {}}
    rules, iso = k.STRATEGIES["M"]["rules"], lambda t: datetime.fromtimestamp(t, timezone.utc).isoformat()
    k.maker_step(acct, [(ev, {"tomorrow": True, "start": start})], rules, {}, lambda *a: None, 900.0, lambda t, s: [])
    assert acct["resting"]["FAV"]["until"] == start
    late = [{"created_time": iso(1100.0), "yes_price_dollars": "0.40"}]           # someone sold below us, too late
    k.maker_step(acct, [(ev, {"tomorrow": False, "start": start})], rules, {}, lambda *a: None, 1200.0, lambda t, s: late)
    assert not acct["positions"] and not acct["resting"]                          # not filled; cancelled
    acct = {"cash": 100.0, "positions": {}}
    k.maker_step(acct, [(ev, {"tomorrow": True, "start": start})], rules, {}, lambda *a: None, 900.0, lambda t, s: [])
    early = [{"created_time": iso(950.0), "yes_price_dollars": "0.60"}]           # in time: filled
    assert k.maker_step(acct, [(ev, {"tomorrow": False, "start": start})], rules, {}, lambda *a: None, 1200.0,
                        lambda t, s: early) == 1 and "FAV" in acct["positions"]


def _stock_event(level_now=7600.0, close=1_000_000.0):
    """A pretend KXINX day: 25-point brackets around 7,600 plus the two tails."""
    ms = [{"ticker": "T-LO", "strike_type": "less", "floor_strike": None, "cap_strike": 7500, "yes_sub_title": "below 7,500"}]
    for lo in range(7500, 7700, 25):
        ms.append({"ticker": f"T-B{lo}", "strike_type": "between", "floor_strike": lo, "cap_strike": lo + 24.99,
                   "yes_sub_title": f"{lo:,} to {lo + 24.99:,.2f}"})
    ms.append({"ticker": "T-HI", "strike_type": "greater", "floor_strike": 7699.99, "cap_strike": None, "yes_sub_title": "7,700 or above"})
    return {"event_ticker": "KXINX-26NOV12H1600", "series": "KXINX", "markets": ms, "close": close}


def test_kalshi_stocks_model_odds_and_best_side():
    from bot import kalshi_stocks as ks
    e = _stock_event()
    total = sum(ks.chance(m, 7600, 0.18, 3.0) for m in e["markets"])
    assert abs(total - 1) < 0.01                                                     # the brackets cover every close
    near = next(m for m in e["markets"] if m["ticker"] == "T-B7600")
    assert ks.chance(near, 7610, 0.18, 0.5) > ks.chance(near, 7610, 0.18, 5.0)        # less time left: surer
    assert ks.chance(near, 7610, 0.18, 2.0, 0.6) > ks.chance(near, 7610, 0.18, 2.0)   # smaller swings: surer
    cfg = {**ks.DEFAULTS, "vol_mult": 0.6}
    quotes = {m["ticker"]: (0.30, 0.27) if m["ticker"] == "T-B7600" else (0.02, 0.01) for m in e["markets"]}
    p = ks.chance(near, 7612, 0.18, 1.0, 0.6)
    b = ks.best_side(e["markets"], 7612, 0.18, 1.0, cfg, quotes)
    assert b["ticker"] == "T-B7600" and b["side"] == "yes" and abs(b["fair"] - p) < 1e-12 and b["edge"] > 0.05
    assert ks.best_side(e["markets"], 7612, 0.18, 1.0, {**cfg, "margin": 0.9}, quotes) is None
    book = ks.parse_book({"orderbook_fp": {"yes_dollars": [], "no_dollars": [["0.7000", "40"], ["0.6900", "500"]]}})
    assert book["yes"] == [(0.3, 40), (0.31, 500)]
    lim = ks.limit_price(b, cfg)
    fill = ks.walk(book["yes"], 100, lim)
    assert fill["cost"] <= 100 and fill["levels"][0] == [0.3, 40] and lim <= 0.33
    g = ks.gate([{"day": f"2026-10-{d:02d}", "r": 0.1 + (0.02 if d % 2 else -0.02), "won": True}
                 for d in range(1, 21) for _ in range(6)], tests=12)
    assert g["passes"] and not ks.gate([], 12)["passes"]


def test_kalshi_stocks_practice_bets_in_market_hours_with_book_fills_and_settles(tmp_path, monkeypatch):
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from bot import kalshi as k
    from bot import kalshi_stocks as ks
    now = datetime(2026, 11, 12, 15, 0, tzinfo=ZoneInfo("America/New_York")).timestamp()    # an hour to the close
    close = datetime(2026, 11, 12, 16, 0, tzinfo=ZoneInfo("America/New_York")).timestamp()
    e = _stock_event(close=close)
    for m in e["markets"]:
        hot = m["ticker"] == "T-B7600"
        m.update(yes_ask_dollars="0.30" if hot else "0.03", yes_bid_dollars="0.27" if hot else "0.01")
    told = []
    books = {"T-B7600": {"yes": [(0.30, 100), (0.31, 400)], "no": [(0.73, 100)]}}
    cfg = {**ks.DEFAULTS, "vol_mult": 0.6}
    path = tmp_path / "s.json"
    levels = {"^GSPC": 7612.0, "^VIX": 18.0, "^NDX": 26000.0, "^VXN": 22.0}
    out = ks.step(cfg, lambda t, m: told.append(t), now, [e], levels, lambda t: books[t], path)
    acct = json.loads(path.read_text())["account"]
    p = acct["positions"]["T-B7600"]
    assert "bought 1" in out and p["side"] == "yes" and 95 < p["cost"] <= 100 and p["fill"]["levels"][0] == [0.30, 100]
    assert abs(acct["cash"] + p["cost"] - 1000) < 1e-9 and any("PRACTICE Kalshi stocks" in t for t in told)
    ks.step(cfg, lambda t, m: told.append(t), now + 600, [e], levels, lambda t: books[t], path)   # 3:10 pm
    assert len(json.loads(path.read_text())["account"]["positions"]) == 1             # one bet per event
    night = datetime(2026, 11, 12, 20, 0, tzinfo=ZoneInfo("America/New_York")).timestamp()
    monkeypatch.setattr(k, "kget", lambda p, params=None: {"market": {"result": "yes", "status": "finalized"}})
    ks.step(cfg, lambda t, m: told.append(t), night, [e], levels, lambda t: books[t], path)
    acct = json.loads(path.read_text())["account"]
    assert not acct["positions"] and acct["results"][0]["won"] and acct["results"][0]["fill"]["top"] == 0.30
    assert any(t.startswith("📊 Kalshi stocks") for t in told)                       # the daily report (after 3:30 pm CT)
    assert ks.status_text(path).count("RESULT ") == 1


def test_kalshi_stocks_backtest_uses_only_prices_known_at_each_buy():
    from bot import kalshi_stocks as ks
    close = 2_000_000_000.0
    e = _stock_event(close=close)
    for m in e["markets"]:
        m["result"] = "yes" if m["ticker"] == "T-B7600" else "no"
    candles = {m["ticker"]: [[close - 8 * 3600, 0.30 if m["ticker"] == "T-B7600" else 0.03,
                              0.27 if m["ticker"] == "T-B7600" else 0.01]] for m in e["markets"]}
    data = {"KXINX-26NOV12H1600": {"series": "KXINX", "close": close, "markets": e["markets"], "candles": candles}}
    prices = {"^GSPC": [(close - 5.5 * 3600, 7612.0), (close, 7999.0)], "^VIX": [(close - 6 * 3600, 18.0)],
              "^NDX": [], "^VXN": []}
    tr = ks.bt_trades(data, prices, ks.DEFAULTS, [{"vol_mult": 0.6, "margin": 0.05}])[0]
    assert len(tr) == 1 and tr[0]["side"] == "yes" and tr[0]["won"] and tr[0]["r"] > 1   # bought at 30c, won
    assert ks.last_before(prices["^GSPC"], close - 2 * 3600) == 7612.0                  # the close isn't known before it


def test_mayhem_research_ghosts_trade_mayhem_launches_and_get_a_real_price_check():
    from bot import brain
    from bot import launch_lab as ll

    class Rec:
        def __init__(self): self.calls = []
        def lab_buy(self, mint, now, lab_tokens=None): self.calls.append(("buy", mint))
        def lab_sell(self, mint, now, why=""): self.calls.append(("sell", mint))
        def lab_result(self, mint, r): self.calls.append(("result", mint))
    lab = ll.Lab(sol_usd=100.0)
    rec = lab.checks["mayhem_hold"] = Rec()
    ll.MAYHEM_SAMPLE, old = 1.0, ll.MAYHEM_SAMPLE
    try:
        t = {"kind": "trade", "mint": "MY", "vsol": 30.0, "vtok": 1.07e9, "real_sol": 0.0, "sol": 0.5, "buy": True,
             "user": "u0", "fee": 0.0, "tok": 1e7, "mayhem": True}
        sat = len(lab.brain_sat)
        lab.event(1000.0, t)
    finally:
        ll.MAYHEM_SAMPLE = old
    assert "MY" in lab.ghosts["mayhem_hold"].pending and "MY" in lab.ghosts["mayhem_flip"].pending
    assert "MY" not in lab.ghosts["snipe"].pending                   # the real strategies still never buy them
    assert rec.calls == [("buy", "MY")] and len(lab.brain_sat) == sat   # checked; not a brain candidate
    assert "mayhem_hold" not in lab.accts                             # research ghost only, no money
    assert not brain.usable({"k": "mayhem_hold", "t": 1, "mi": 1, "hr": 1, "r": 0.5})
    bb = brain.BetBlocks(dict(brain.DEFAULTS))
    bb.add({"k": "mayhem_hold", "t": 1_794_500_000, "mi": 1, "hr": 1, "r": 0.5})
    assert "every signal" not in bb.raw and "mayhem_hold" in bb.raw

def test_research_log_marks_naming_waves_news_names_and_paid_promotions(tmp_path):
    import asyncio

    from bot import coin_log as cl

    lg = cl.CoinLog(data_dir=tmp_path)
    for i, (t, name, sym) in enumerate(((1000, "Lobster Moon", "LMOON"), (1100, "Baby Lobster", "BLOB"),
                                        (1200, "Lobster Classic", "LOBC"), (1300, "Lobster Party", "LPARTY"))):
        lg.on_event(float(t), {"kind": "create", "mint": f"M{i}", "creator": "C", "name": name, "symbol": sym})
    assert [lg.tracks[f"M{i}"].ctx.get("wv", 0) for i in range(4)] == [0, 1, 2, 3]     # earlier launches only
    lg.on_event(2950.0, {"kind": "create", "mint": "M9", "creator": "C", "name": "Lobster Late", "symbol": "LLATE"})
    assert lg.tracks["M9"].ctx.get("wv", 0) == 2 and lg.tracks["M9"].ctx.get("wv5", 0) == 0   # the windows moved on
    lg.on_event(2990.0, {"kind": "create", "mint": "MP", "creator": "C", "name": "Pepe Moon", "symbol": "PEPE"})
    assert lg.tracks["MP"].ctx.get("wv", 0) == 0          # "pepe", "moon": in every meme name, not a story
    assert "tw" not in lg.tracks["M0"].ctx
    lg.topics = {"musetti": "Lorenzo Musetti wins in Turin"}                  # a headline fetched before the launch
    lg.on_event(4000.0, {"kind": "create", "mint": "MN", "creator": "C", "name": "Musetti", "symbol": "MUSETTI"})
    assert lg.tracks["MN"].ctx["tw"] == 1 and lg.tracks["MN"].ctx["tk"] == "musetti"
    assert lg.tags("MN")["tw"] == 1 and lg.tags("nope") == {}

    class Resp:
        def __init__(self, d): self.d = d
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def json(self, content_type=None): return self.d

    class Session:
        def get(self, url, timeout=None):
            return Resp([{"chainId": "solana", "tokenAddress": "MN"}, {"chainId": "base", "tokenAddress": "M0"}])
    import time as _t
    lg.tracks["MN"].t0 = _t.time() - 90
    asyncio.run(lg.poll_promos(Session(), _t.time() + 0.01, every=0.01))
    assert 85 <= lg.tracks["MN"].pf <= 120 and lg.tracks["M0"].pf is None
    assert lg.tracks["MN"].row().get("pf") is not None and lg.tracks["MN"].row()["tw"] == 1


def test_brain_finds_an_edge_that_exists_only_on_news_named_coins():
    import random

    from bot import brain

    rows = _synthetic_bets(noise_mean=-0.05, seed=7)
    rng = random.Random(8)
    for r in rows:
        r["tw"] = 1 if rng.random() < 0.3 else 0
        if r["k"] == "s1" and r["tw"]:                    # strategy s1 wins only on coins named after the news
            r["r"] = 0.38 if rng.random() < (0.12 + 0.07) / 0.45 else -0.07
    tm = brain.timing_map(rows, dict(brain.DEFAULTS))
    assert tm["approved"] == ["s1|news"]
    assert brain.window_label("news", brain.DEFAULTS).startswith("on coins named after")


def test_real_kalshi_is_off_by_default_and_needs_keys(tmp_path, monkeypatch):
    from bot import kalshi_real as kr

    assert kr.real_step({}, [], {}, {}, 1000.0, print, path=tmp_path / "r.json") is None
    monkeypatch.delenv("KALSHI_KEY_ID", raising=False)
    monkeypatch.delenv("KALSHI_PRIVATE_KEY", raising=False)
    out = kr.real_step({"real": {"enabled": True}}, [], {}, {}, 1000.0, print, path=tmp_path / "r.json")
    assert "no API key" in out


def test_real_kalshi_keeps_to_its_cushion_limits_and_stops(tmp_path, monkeypatch):
    from bot import kalshi as k
    from bot import kalshi_real as kr

    ideas = [{"kind": "weather", "event": f"E{i}", "ticker": f"T{i}", "side": "yes", "price": 0.63, "title": f"City {i}",
              "fair": None} for i in range(8)]
    monkeypatch.setattr(k, "ideas_from_views", lambda views, rules, now=None: ideas)

    class Client:                                         # a stand-in Kalshi account: $100 cash, positions it holds
        def __init__(self, cash=100.0, fill_at=0.62):
            self.orders, self.cancels, self.cash, self.pos, self.fills, self.fill_at = [], 0, cash, {}, {}, fill_at
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/balance":
                return {"balance": round(self.cash * 100)}
            if path == "/portfolio/positions":
                return {"market_positions": [{"ticker": t, "position_fp": str(n)} for t, n in self.pos.items() if n]}
            if path == "/portfolio/events/orders" and method == "POST":     # Kalshi's current order API
                assert body["time_in_force"] == "immediate_or_cancel" and body["side"] == "bid"
                assert body["self_trade_prevention_type"] == "taker_at_cross" and isinstance(body["count"], str)
                price = float(body["price"])
                assert len(body["price"].split(".")[1]) == 4 and round(price, 2) == price
                n, at = int(float(body["count"])), min(self.fill_at, price)   # fills at the ask, never above the limit
                self.orders.append((body["ticker"], n, price))
                self.pos[body["ticker"]] = self.pos.get(body["ticker"], 0) + n
                self.cash -= n * at + k.fee(at, n)
                self.fills[body["ticker"]] = [{"count_fp": f"{n}.00", "yes_price_dollars": f"{at:.4f}",
                                               "outcome_side": "yes", "book_side": "bid",
                                               "fee_cost": f"{k.fee(at, n):.4f}"},
                                              {"count_fp": "3.00", "yes_price_dollars": "0.9000",  # someone's sale:
                                               "outcome_side": "yes", "book_side": "ask"}]          # not its buy
                return {"order_id": body["ticker"], "fill_count": "0.00", "remaining_count": "0.00"}
            if method == "DELETE":
                self.cancels += 1
                return {}
            if path == "/portfolio/fills":
                return {"fills": self.fills.get(params["ticker"], [])}
            raise AssertionError(path)
    c = Client()
    told = []
    settings = {"real": {"enabled": True, "dry_run": False}}
    strats = {"G": {"rules": {"pick": "favorite", "max_price": 0.65}}}
    book = lambda t: {"yes": [(0.63, 500.0)]}
    p = tmp_path / "r.json"
    kr.real_step(settings, [], strats, {}, 1000.0, lambda t, m: told.append(t), client=c, book_of=book, path=p)
    import json
    a = json.loads(p.read_text())["acct"]
    assert len(a["positions"]) == 3 and kr.at_risk(a) <= 30.0 + 1e-9    # $100 - $70 floor = $30 at risk at most
    assert all(price <= 0.65 for _, _, price in c.orders) and c.cancels == 3
    assert all(p["est"] for p in a["positions"].values())    # counted at the worst case until confirmed
    kr.real_step(settings, [], strats, {}, 1000.0 + 400, lambda t, m: told.append(t), client=c, book_of=book, path=p)
    a = json.loads(p.read_text())["acct"]
    assert all(not p_["est"] and abs(p_["price"] - (0.62 * p_["count"] + k.fee(0.62, p_["count"])) / p_["count"]) < 1e-6
               for p_ in a["positions"].values())             # 5 minutes on: the real fills
    cache = {f"T{i}": {"result": "no", "status": "finalized"} for i in range(3)}     # all three lose
    kr.real_step(settings, [], strats, cache, 2000.0, lambda t, m: told.append(t), client=c, book_of=book, path=p)
    # (Kalshi still lists them for a while after settling: that's not "a bet it didn't record")
    assert not any("didn't record" in t for t in told)
    a = json.loads(p.read_text())["acct"]
    assert round(kr.money_now(a), 2) >= 70.0 - 0.01                      # all three lost: still not below the floor
    s_ = json.loads(p.read_text())
    s_["acct"]["pnl"] = -29.5                                               # under $3 of room left, nothing open:
    s_["acct"]["positions"] = {}
    p.write_text(json.dumps(s_))
    n_orders = len(c.orders)
    kr.real_step(settings, [], strats, {}, 3000.0, lambda t, m: told.append(t), client=c, book_of=book, path=p)
    assert json.loads(p.read_text())["acct"]["stopped"] and any("stopped at its floor" in t for t in told)
    assert len(c.orders) == n_orders                                        # it stops, and never buys again
    q = tmp_path / "r2.json"                              # the daily stop
    kr.real_step({"real": {"enabled": True, "dry_run": False, "floor": 0, "max_day_loss": 15}}, [], strats, {}, 1000.0,
                 lambda t, m: None, client=Client(), book_of=book, path=q)
    s = json.loads(q.read_text())
    s["acct"]["day_pnl"] = -16.0
    q.write_text(json.dumps(s))
    out = kr.real_step({"real": {"enabled": True, "dry_run": False, "floor": 0, "max_day_loss": 15}}, [], strats, {},
                       1000.0, lambda t, m: None, client=Client(), book_of=book, path=q)
    assert "daily stop" in out
    d = Client()                                          # the dry run: reads the real account, sends nothing
    r = tmp_path / "r3.json"
    out = kr.real_step({"real": {"enabled": True}}, [], strats, {}, 1000.0, lambda t, m: told.append(t), client=d,
                       book_of=book, path=r)
    assert d.orders == [] and "dry run" in out and any("would buy" in t for t in told)
    e = Client(cash=72.0)                                 # real cash near the floor: its own record says $100, Kalshi
    s2 = tmp_path / "r4.json"                             # says $72 -> it bets no more than the real $2 of room allows
    kr.real_step(settings, [], strats, {}, 1000.0, lambda t, m: None, client=e, book_of=book, path=s2)
    assert e.orders == []
    f = Client()                                          # a bet on Kalshi it never recorded: it stops
    f.pos["STRAY"] = 5
    out = kr.real_step(settings, [], strats, {}, 1000.0, lambda t, m: told.append(t), client=f, book_of=book,
                       path=tmp_path / "r5.json")
    assert "unrecorded" in out and f.orders == []
    g = Client()                                          # the older "mode: live" on: it doesn't run at all
    assert "not running" in kr.real_step({"mode": "live", **settings}, [], strats, {}, 1000.0, lambda t, m: None,
                                         client=g, book_of=book, path=tmp_path / "r6.json") and g.orders == []

    class Timeout(Client):                                # an order whose reply never comes
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/events/orders" and method == "POST":
                raise TimeoutError("no reply")
            return super().call(method, path, body, params)
    h = Timeout()
    hp = tmp_path / "r7.json"
    kr.real_step(settings, [], strats, {}, 1000.0, lambda t, m: None, client=h, book_of=book, path=hp)
    a = json.loads(hp.read_text())["acct"]
    assert a["positions"] and kr.at_risk(a) <= 30.0 + 1e-9 and all(p["est"] for p in a["positions"].values())
    cache = {t: {"result": "no", "status": "finalized"} for t in a["positions"]}
    kr.real_step(settings, [], strats, cache, 1000.0 + 3600, lambda t, m: None, client=h, book_of=book, path=hp)
    a = json.loads(hp.read_text())["acct"]
    assert a["results"] == [] and a["pnl"] == 0.0                     # never landed: no fake loss, and dropped


def test_real_kalshi_second_review_cases(tmp_path, monkeypatch):
    import json

    from bot import kalshi as k
    from bot import kalshi_real as kr

    assert kr.config({"real": {"enabled": True, "dry_run": None}})["dry_run"] is True     # blank = still a dry run
    assert kr.config({"real": {"enabled": "yes"}}) is None                                   # only `true` turns it on
    ideas = [{"kind": "weather", "event": f"E{i}", "ticker": f"T{i}", "side": "yes", "price": 0.63, "title": f"C{i}",
              "fair": None} for i in range(8)]
    monkeypatch.setattr(k, "ideas_from_views", lambda views, rules, now=None: ideas)
    strats = {"G": {"rules": {"pick": "favorite", "max_price": 0.65}}}
    book = lambda t: {"yes": [(0.63, 500.0)]}

    class Lagging:                                        # fills land, but neither fills nor positions show them yet
        def __init__(self): self.orders, self.cash = [], 100.0
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/balance":
                return {"balance": round(self.cash * 100)}
            if path == "/portfolio/positions":
                return {"market_positions": []}
            if path == "/portfolio/events/orders" and method == "POST":
                self.orders.append(body)
                assert body["price"] == "0.6500"                  # a whole cent, never above its limit
                body["count"] = int(float(body["count"]))
                return {"order_id": f"o{len(self.orders)}", "fill_count": "0.00", "remaining_count": "0.00"}
            if path == "/portfolio/fills":
                return {"fills": []}
            return {}
    c = Lagging()
    settings = {"real": {"enabled": True, "dry_run": False}}
    p = tmp_path / "a.json"
    kr.real_step(settings, [], strats, {}, 1000.0, lambda t, m: None, client=c, book_of=book, path=p)
    a = json.loads(p.read_text())["acct"]
    worst = sum(b["count"] * 0.65 + k.fee(0.65, b["count"]) for b in c.orders)
    assert worst <= 30.0 + 1e-9 and len(a["positions"]) == len(c.orders)     # still inside the cushion: all counted
    assert all(pos["est"] for pos in a["positions"].values())
    kr.real_step({"real": {"enabled": True, "dry_run": False, "bankroll": 80}}, [], strats, {}, 2000.0,
                 lambda t, m: None, client=c, book_of=book, path=p)
    assert json.loads(p.read_text())["acct"]["bankroll"] == 80.0              # follows kalshi.yaml

    class More(Lagging):                                  # Kalshi holds more than it recorded
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/positions":
                return {"market_positions": [{"ticker": "T0", "position_fp": "999"}]}
            return super().call(method, path, body, params)
    q = tmp_path / "b.json"
    state = {"acct": {"pnl": 0.0, "positions": {"T0": {"event": "E0", "side": "yes", "count": 10, "price": 0.65,
                                                       "cost": 6.6, "opened": 0.0, "title": "C0", "order": None,
                                                       "est": True}},
                      "results": [], "started": 0.0, "stopped": None, "day": None, "day_pnl": 0.0, "trades_today": 0,
                      "bankroll": 100.0}}
    q.write_text(json.dumps(state))
    out = kr.real_step(settings, [], strats, {}, 3000.0, lambda t, m: None, client=More(), book_of=book, path=q)
    assert "unrecorded" in out


def test_real_kalshi_never_loses_track_of_a_bet():
    from bot import kalshi_real as kr

    class Fills:                                          # fills come back empty, or unreadable
        def __init__(self, broken=False): self.broken = broken
        def call(self, method, path, body=None, params=None):
            if self.broken:
                raise RuntimeError("timeout")
            return {"fills": []}

    def bet(**kw):
        return {"positions": {"T0": {"event": "E0", "side": "yes", "count": 10, "price": 0.66, "cost": 6.6,
                                     "opened": 0.0, "est": True, **kw}}}
    a = bet()                                             # Kalshi holds it, its fills don't show: the position counts
    assert kr.reconcile(a, {"T0": 8}, Fills(), 400.0) == ([], [])
    assert a["positions"]["T0"]["count"] == 8 and not a["positions"]["T0"]["est"]
    assert abs(a["positions"]["T0"]["cost"] - 5.28) < 1e-9
    a = bet()                                             # nothing filled, nothing held: kept for 30 minutes...
    kr.reconcile(a, {}, Fills(), 400.0)
    assert "T0" in a["positions"]
    kr.reconcile(a, {}, Fills(), 2000.0)                  # ...then dropped as "no bet"
    assert "T0" not in a["positions"]
    a = bet()                                             # once Kalshi showed it, it's never dropped
    kr.reconcile(a, {"T0": 10}, Fills(broken=True), 100.0)
    kr.reconcile(a, {}, Fills(), 5000.0)
    assert "T0" in a["positions"]
    assert kr.reconcile(a, {}, Fills(), 8000.0) == ([], ["T0"])      # 2 hours unconfirmed: it stops
    a = bet()                                             # fills unreadable for 2 hours: it stops too
    assert kr.reconcile(a, {}, Fills(broken=True), 8000.0) == ([], ["T0"]) and "T0" in a["positions"]


def test_real_kalshi_stops_on_a_stuck_bet_and_sizes_fees_per_contract(tmp_path, monkeypatch):
    import json

    from bot import kalshi as k
    from bot import kalshi_real as kr

    for budget in (10.0, 7.3, 3.0):                       # a cent a contract kept for fees rounding up on every fill
        n = kr.affordable(budget, 0.66, 10_000)
        assert n * 0.66 + k.fee(0.65, n) <= budget + 1e-9

    class Quiet:
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/balance":
                return {"balance": 10000}
            if path == "/portfolio/positions":
                return {"market_positions": []}
            if path == "/portfolio/fills":
                raise RuntimeError("down")
            raise AssertionError(path)
    p = tmp_path / "s.json"
    p.write_text(json.dumps({"acct": {"pnl": 0.0, "positions": {"T0": {"event": "E0", "side": "yes", "count": 10,
                                                                       "price": 0.66, "cost": 6.6, "opened": 0.0,
                                                                       "title": "C0", "order": None, "est": True}},
                                      "results": [], "started": 0.0, "stopped": None, "day": None, "day_pnl": 0.0,
                                      "trades_today": 0, "bankroll": 100.0}}))
    told = []
    monkeypatch.setattr(k, "ideas_from_views", lambda views, rules, now=None: [])
    out = kr.real_step({"real": {"enabled": True, "dry_run": False}}, [], {"G": {"rules": {}}}, {}, 8000.0,
                       lambda t, m: told.append(t), client=Quiet(), book_of=lambda t: {}, path=p)
    assert "unconfirmed" in out and any("can't confirm" in t for t in told)
    assert json.loads(p.read_text())["acct"]["positions"]["T0"]["est"]          # kept, never dropped


def test_real_kalshi_says_when_the_key_works_or_doesnt(tmp_path, monkeypatch):
    from bot import kalshi as k
    from bot import kalshi_real as kr

    monkeypatch.setattr(k, "ideas_from_views", lambda views, rules, now=None: [])

    class Down:
        def call(self, method, path, body=None, params=None):
            raise RuntimeError("401 Unauthorized")

    class Up:
        def call(self, method, path, body=None, params=None):
            return {"balance": 10000} if path == "/portfolio/balance" else {"market_positions": []}
    told, p = [], tmp_path / "k.json"
    run = lambda c, t: kr.real_step({"real": {"enabled": True}}, [], {"G": {"rules": {}}}, {}, t,
                                    lambda a, b: told.append(a), client=c, book_of=lambda x: {}, path=p)
    for t in range(5):
        run(Down(), 1000.0 + t * 600)
    assert sum("can't read" in x for x in told) == 1          # once, after 30 minutes
    run(Up(), 5000.0)
    run(Up(), 5600.0)
    assert sum("connected" in x for x in told) == 1           # once, the first time the key works


def test_real_kalshi_twenty_dollar_setup_from_yaml_bets_small(tmp_path, monkeypatch):
    import json

    import yaml
    from bot import kalshi as k
    from bot import kalshi_real as kr

    settings = yaml.safe_load(open("kalshi.yaml"))
    settings["real"]["enabled"] = True                  # (real money is off in kalshi.yaml since Dec 9)
    settings["real"].update(enabled=True, dry_run=False, **dict(strategy="G", bankroll=20, per_trade=3, floor=10, max_day_loss=6, min_fill=1.5))          # the Nov 20 $20 setup
    ideas = [{"kind": "weather", "event": f"E{i}", "ticker": f"T{i}", "side": "yes", "price": 0.63, "title": f"C{i}",
              "fair": None} for i in range(8)]
    monkeypatch.setattr(k, "ideas_from_views", lambda views, rules, now=None: ideas)

    class Acct:
        def __init__(self): self.orders = []
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/balance":
                return {"balance": 2000}
            if path == "/portfolio/positions":
                return {"market_positions": []}
            if method == "POST":
                assert path == "/portfolio/events/orders"
                self.orders.append({**body, "count": int(float(body["count"]))})
                return {"order_id": f"o{len(self.orders)}"}
            return {"fills": []} if path == "/portfolio/fills" else {}
    c, p = Acct(), tmp_path / "t.json"
    kr.real_step(settings, [], {"G": {"rules": {"pick": "favorite", "max_price": 0.65}}}, {}, 1000.0,
                 lambda a, b: None, client=c, book_of=lambda t: {"yes": [(0.63, 500.0)]}, path=p)
    a = json.loads(p.read_text())["acct"]
    assert len(c.orders) == 3 and all(b["count"] == 4 for b in c.orders)       # 3 bets of ~$2.70: $10 at risk at most
    assert kr.at_risk(a) <= 10.0 + 1e-9


def test_real_kalshi_dry_run_plans_like_the_real_one(tmp_path, monkeypatch):
    import yaml
    from bot import kalshi as k
    from bot import kalshi_real as kr

    settings = yaml.safe_load(open("kalshi.yaml"))
    settings["real"]["enabled"] = True                  # (real money is off in kalshi.yaml since Dec 9)
    settings["real"].update(enabled=True, dry_run=True, **dict(strategy="G", bankroll=20, per_trade=3, floor=10, max_day_loss=6, min_fill=1.5))
    ideas = [{"kind": "weather", "event": f"E{i}", "ticker": f"T{i}", "side": "yes", "price": 0.68, "title": f"C{i}",
              "fair": None} for i in range(8)]
    monkeypatch.setattr(k, "ideas_from_views", lambda views, rules, now=None: ideas)

    class Acct:
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/balance":
                return {"balance": 2000}
            if path == "/portfolio/positions":
                return {"market_positions": []}
            raise AssertionError(f"a dry run sent {method} {path}")
    told, p = [], tmp_path / "d.json"
    msgs = []
    for t in (1000.0, 1600.0, 2200.0):                    # three checks, ten minutes apart
        kr.real_step(settings, [], {"G": {"rules": {"pick": "favorite", "max_price": 0.70}}}, {}, t,
                     lambda a, b: (told.append(a), msgs.append(b)), client=Acct(),
                     book_of=lambda x: {"yes": [(0.68, 500.0)]}, path=p)
    would = [m for a, m in zip(told, msgs) if "would buy" in a]
    assert len(would) == 3                                 # $10 of room / ~$2.90 a bet: 3, and never repeated
    assert len({m.split(" of ")[1].split(" at ")[0] for m in would}) == 3


def test_kalshi_private_key_survives_a_bad_paste(tmp_path):
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ed25519, rsa

    from bot import kalshi as k
    from bot import kalshi_real as kr

    for key in (ed25519.Ed25519PrivateKey.generate(), rsa.generate_private_key(public_exponent=65537, key_size=2048)):
        fmt = serialization.PrivateFormat.PKCS8 if isinstance(key, ed25519.Ed25519PrivateKey) else \
            serialization.PrivateFormat.TraditionalOpenSSL
        pem = key.private_bytes(serialization.Encoding.PEM, fmt, serialization.NoEncryption()).decode()
        lines = pem.strip().splitlines()
        for pasted in (pem, " ".join(lines), "".join(lines), "\\n".join(lines), f'"{pem}"', "".join(lines[1:-1]),
                       pem.replace("-----", "——-"), pem.replace("-----", "—–"), pem.replace("\n", "\r\n")):
            c = k.Kalshi("id", pasted)
            assert c._sign("GET", "/portfolio/balance")["KALSHI-ACCESS-SIGNATURE"]
        pub = key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
        try:
            k.Kalshi("id", pub.decode())
            raise AssertionError("took a public key")
        except ValueError as e:
            assert "PUBLIC" in str(e)
    told, p = [], tmp_path / "s.json"
    import os
    os.environ.update(KALSHI_KEY_ID="id", KALSHI_PRIVATE_KEY="not a key at all!")
    try:
        for t in (1000.0, 1600.0):
            out = kr.real_step({"real": {"enabled": True, "dry_run": False}}, [], {"G": {"rules": {}}}, {}, t,
                               lambda a, b: told.append(a + b), path=p)
    finally:
        del os.environ["KALSHI_KEY_ID"], os.environ["KALSHI_PRIVATE_KEY"]
    assert "can't read the private key" in out and len(told) == 1 and "not a key at all" not in told[0]


def test_real_kalshi_stops_when_orders_keep_getting_refused(tmp_path, monkeypatch):
    import json

    from bot import kalshi as k
    from bot import kalshi_real as kr

    ideas = [{"kind": "weather", "event": f"E{i}", "ticker": f"T{i}", "side": "yes", "price": 0.63, "title": f"C{i}",
              "fair": None} for i in range(6)]
    monkeypatch.setattr(k, "ideas_from_views", lambda views, rules, now=None: ideas)

    class Gone(Exception):
        response = type("R", (), {"status_code": 410})()

    class Refuses:
        posts = 0
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/balance":
                return {"balance": 2000}
            if path == "/portfolio/positions":
                return {"market_positions": []}
            if method == "POST":
                Refuses.posts += 1
                raise Gone("410 Client Error: Gone")
            return {}
    told, p = [], tmp_path / "x.json"
    out = kr.real_step({"real": {"enabled": True, "dry_run": False, "bankroll": 20, "per_trade": 3, "floor": 10,
                                 "min_fill": 1.5}}, [], {"G": {"rules": {"pick": "favorite", "max_price": 0.65}}}, {},
                       1000.0, lambda a, b: told.append(a), client=Refuses(), book_of=lambda t: {"yes": [(0.63, 500.0)]},
                       path=p)
    a = json.loads(p.read_text())["acct"]
    assert Refuses.posts == 3 and a["stopped"] and a["trades_today"] == 0 and not a["positions"]
    assert sum("refused" in t for t in told) == 3 and any("stopped" in t for t in told)
    kr.real_step({"real": {"enabled": True, "dry_run": False}}, [], {"G": {"rules": {}}}, {}, 1600.0,
                 lambda a, b: told.append(a), client=Refuses(), book_of=lambda t: {}, path=p)
    assert Refuses.posts == 3                             # stopped: no more tries


def test_kalshi_evening_and_cheaper_favorite_strategies():
    from datetime import datetime
    from zoneinfo import ZoneInfo

    from bot import kalshi as k

    rules = {key: v["rules"] for key, v in k.strategies({}).items()}
    ev = {"event_ticker": "KXHIGHCHI-26NOV21", "title": "Highest temperature in Chicago on Nov 21?",
          "markets": [{"ticker": "MID", "yes_ask_dollars": "0.62", "no_ask_dollars": "0.40", "yes_ask_size_fp": "50",
                       "yes_sub_title": "68-69"},
                      {"ticker": "LOW", "yes_ask_dollars": "0.20", "no_ask_dollars": "0.82", "yes_ask_size_fp": "50",
                       "yes_sub_title": "66-67"}]}
    view = {"mu": 68.5, "sigma": 2.0, "floor": None, "tomorrow": True, "late": False, "why": "test"}
    at = lambda h: datetime(2026, 11, 20, h, 30, tzinfo=ZoneInfo("America/Chicago")).timestamp()
    assert k.ideas_from_views([(ev, view)], rules["G"], at(15))                   # G buys any time
    assert not k.ideas_from_views([(ev, view)], rules["H"], at(15))               # H: not at 3:30 pm
    assert not k.ideas_from_views([(ev, view)], rules["H"], at(20))
    assert k.ideas_from_views([(ev, view)], rules["H"], at(21))                   # 9:30 pm: yes
    assert k.ideas_from_views([(ev, view)], rules["H"], at(23))
    assert not k.ideas_from_views([(ev, view)], rules["J"], at(21))               # 62c: outside 55-60c
    cheap = {**ev, "markets": [{**ev["markets"][0], "yes_ask_dollars": "0.57", "no_ask_dollars": "0.45"},
                               ev["markets"][1]]}
    assert k.ideas_from_views([(cheap, view)], rules["J"], at(10))
    assert not k.ideas_from_views([(cheap, view)], rules["G"], at(10))


def test_real_kalshi_reality_check_compares_prices_not_luck(tmp_path, monkeypatch):
    import json

    from bot import kalshi_big as kb
    from bot import kalshi_real as kr

    big = tmp_path / "big.json"
    monkeypatch.setattr(kb, "STATE", big)
    cfg = {**kr.DEFAULTS, "strategy": "G"}
    prac = {f"T{i}": {"count": 50, "cost": 50 * 0.64} for i in range(12)}
    big.write_text(json.dumps({"G1000": {"results": [], "positions": prac}}))

    def acct(per, n=12, won=False):
        return {"results": [{"ticker": f"T{i}", "count": 4, "cost": 4 * per, "won": won, "profit": -4 * per}
                            for i in range(n)], "positions": {}}
    assert kr.reality_gap(acct(0.65, n=9), cfg, {}) is None                  # under 10 shared markets: no verdict
    gap = kr.reality_gap(acct(0.655), cfg, {})                                # 1.5c more (small-order fee rounding)
    assert gap[1] == 12 and gap[0] < cfg["max_price_gap"]                     # all 12 lost: luck, not a reason to stop
    assert kr.reality_gap(acct(0.68), cfg, {})[0] > cfg["max_price_gap"]      # 4c more a contract: stop
    a = acct(0.68)
    a["results"][0]["est"] = True                                             # unconfirmed costs don't count
    assert kr.reality_gap(a, cfg, {})[1] == 11


def test_kalshi_morning_report(tmp_path, monkeypatch):
    import json
    from datetime import datetime
    from zoneinfo import ZoneInfo

    from bot import kalshi_report as kr

    monkeypatch.chdir(tmp_path)
    for name in ("PRACTICE", "BIG", "REAL", "SENT"):
        monkeypatch.setattr(kr, name, tmp_path / getattr(kr, name).name)
    res = lambda t, won, profit: {"ticker": t, "event": t.rsplit("-", 1)[0], "won": won, "profit": profit, "cost": 2.6}
    (tmp_path / "kalshi_state_real.json").write_text(json.dumps({"acct": {
        "bankroll": 20.0, "pnl": 1.39, "positions": {},
        "results": [res("KXHIGHTHOU-26NOV21-B77.5", True, 1.45), res("KXHIGHTNOLA-26NOV21-B73.5", True, 1.41),
                    res("KXHIGHTTTN-26NOV21-B65.5", True, 1.15), res("KXHIGHTPHX-26NOV21-B67.5", False, -2.62),
                    res("KXHIGHTPHX-26NOV20-B60.5", True, 9.0)]}}))
    (tmp_path / "kalshi_state_big.json").write_text(json.dumps({
        "G1000": {"cash": 1900.0, "start": 1000.0, "positions": {"X": {"event": "KXHIGHMIA-26NOV21", "cost": 88.38}},
                  "results": [res("KXHIGHTHOU-26NOV21-B77.5", True, 64.30)]}}))
    (tmp_path / "kalshi_state_practice.json").write_text(json.dumps({"variants": {
        "G": {"cash": 125.56, "positions": {}, "results": [res("KXHIGHTHOU-26NOV21-B77.5", True, 2.0)]}}}))
    settings = {"real": {"enabled": True}, "big_accounts": {"strategies": ["G"]}}
    told = []
    at = lambda d, h: datetime(2026, 11, d, h, 0, tzinfo=ZoneInfo("America/Chicago")).timestamp()
    assert not kr.morning(settings, at(22, 8), lambda t, m: told.append((t, m)))       # before 9:30: not yet
    assert kr.morning(settings, at(22, 10), lambda t, m: told.append((t, m)))
    assert not kr.morning(settings, at(22, 11), lambda t, m: told.append((t, m)))      # once a day
    (title, msg), = told
    assert title == "📊 Kalshi, Sat Nov 21: REAL +$1.39"
    assert "💵 REAL: 3/4 won, +$1.39 → $21.39" in msg
    assert "G1000: 1/1 won, +$64.30 → $1,988.38 (+99%)" in msg
    assert "G ($5 bets): 1/1 won, +$2.00 → $125.56" in msg
    assert "1 bet(s) from that day still waiting" in msg
    assert not kr.morning({**settings, "morning_report": False}, at(23, 10), lambda t, m: told.append((t, m)))


def test_real_kalshi_h_setup_from_yaml_buys_evenings_and_waits_for_the_deposit(tmp_path, monkeypatch):
    import json
    from datetime import datetime
    from zoneinfo import ZoneInfo

    import yaml
    from bot import kalshi as k
    from bot import kalshi_real as kr

    settings = yaml.safe_load(open("kalshi.yaml"))
    settings["real"]["enabled"] = True                  # (real money is off in kalshi.yaml since Dec 9)
    settings["real"].update(strategy="H", enabled=True, bankroll=120, per_trade=8, floor=60, max_trades_per_day=5, hours=None)
    # (the Nov 23 H setup; Nov 26 moved to bankroll: kalshi, $5 bets, a $50 cushion)
    strats = k.strategies(settings)
    ev = lambda i: {"event_ticker": f"KXHIGHCHI-26NOV2{i}", "title": f"Highest temperature in City{i}?",
                    "markets": [{"ticker": f"T{i}", "yes_ask_dollars": "0.63", "no_ask_dollars": "0.39",
                                 "yes_ask_size_fp": "500", "yes_sub_title": "68-69"},
                                {"ticker": f"L{i}", "yes_ask_dollars": "0.20", "no_ask_dollars": "0.82",
                                 "yes_ask_size_fp": "50", "yes_sub_title": "66-67"}]}
    view = {"mu": 68.5, "sigma": 2.0, "floor": None, "tomorrow": True, "late": False, "why": "test"}
    views = [(ev(i), view) for i in range(8)]

    class Acct:
        def __init__(self, cents): self.cents, self.orders = cents, []
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/balance":
                return {"balance": self.cents}
            if path == "/portfolio/positions":
                return {"market_positions": []}
            if method == "POST":
                self.orders.append(body)
                return {"order_id": f"o{len(self.orders)}"}
            return {"fills": []} if path == "/portfolio/fills" else {}
    at = lambda h: datetime(2026, 11, 23, h, 30, tzinfo=ZoneInfo("America/Chicago")).timestamp()
    book = lambda t: {"yes": [(0.63, 500.0)]}
    told, p = [], tmp_path / "h.json"
    c = Acct(2566)                                        # before the deposit: $25.66 on Kalshi
    kr.real_step(settings, views, strats, {}, at(21), lambda a, b: told.append(a), client=c, book_of=book, path=p)
    assert not c.orders and sum("waiting for your deposit" in t for t in told) == 1
    kr.real_step(settings, views, strats, {}, at(22), lambda a, b: told.append(a), client=c, book_of=book, path=p)
    assert sum("waiting for your deposit" in t for t in told) == 1 and not json.loads(p.read_text())["acct"]["stopped"]
    c = Acct(12566)                                       # the $100 landed
    kr.real_step(settings, views, strats, {}, at(15), lambda a, b: told.append(a), client=c, book_of=book, path=p)
    assert not c.orders                                   # 3:30 pm: H doesn't buy
    kr.real_step(settings, views, strats, {}, at(21), lambda a, b: told.append(a), client=c, book_of=book, path=p)
    a = json.loads(p.read_text())["acct"]
    assert len(c.orders) == 5 and all(int(float(b["count"])) == 11 for b in c.orders)   # 5 a day, 11 at up to 65c: under $8
    assert kr.at_risk(a) <= 60.0 + 1e-9


def test_kalshi_tight_gap_favorites():
    from bot import kalshi as k

    rules = k.strategies({})["K"]["rules"]
    mk = lambda ask, no_ask: {"event_ticker": "KXHIGHCHI-26NOV25", "title": "Chicago?", "markets": [
        {"ticker": "MID", "yes_ask_dollars": ask, "no_ask_dollars": no_ask, "yes_ask_size_fp": "50", "yes_sub_title": "a"},
        {"ticker": "LOW", "yes_ask_dollars": "0.20", "no_ask_dollars": "0.82", "yes_ask_size_fp": "50", "yes_sub_title": "b"}]}
    view = {"mu": 68.5, "sigma": 2.0, "floor": None, "tomorrow": True, "late": False, "why": "t"}
    assert k.ideas_from_views([(mk("0.62", "0.40"), view)], rules)                 # bid 60c: a 2c gap
    assert not k.ideas_from_views([(mk("0.62", "0.42"), view)], rules)             # bid 58c: a 4c gap
    assert k.ideas_from_views([(mk("0.62", "0.42"), view)], k.strategies({})["G"]["rules"])   # G doesn't care


def test_real_kalshi_off_switch_follows_the_strategys_recent_practice(tmp_path, monkeypatch):
    import json

    import yaml
    from bot import kalshi as k
    from bot import kalshi_big as kb
    from bot import kalshi_real as kr

    settings = yaml.safe_load(open("kalshi.yaml"))
    settings["real"]["enabled"] = True                  # (real money is off in kalshi.yaml since Dec 9)
    assert settings["real"]["strategy"] == "K"
    ideas = [{"kind": "weather", "event": f"E{i}", "ticker": f"T{i}", "side": "yes", "price": 0.62, "title": f"C{i}",
              "fair": None} for i in range(3)]
    monkeypatch.setattr(k, "ideas_from_views", lambda views, rules, now=None: ideas)
    big = tmp_path / "big.json"
    monkeypatch.setattr(kb, "STATE", big)
    now = 2_000_000_000.0
    res = lambda n, p, age: [{"t": now - age * 86400, "profit": p, "cost": 10.0, "count": 16, "ticker": f"X{i}"} for i in range(n)]

    class Acct:
        def __init__(self): self.orders = []
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/balance":
                return {"balance": 12000}
            if path == "/portfolio/positions":
                return {"market_positions": []}
            if method == "POST":
                self.orders.append(body)
                return {"order_id": f"o{len(self.orders)}"}
            return {"fills": []} if path == "/portfolio/fills" else {}
    told, p = [], tmp_path / "r.json"
    run = lambda c, t: kr.real_step(settings, [], k.strategies(settings), {}, t, lambda a, b: told.append(a), client=c,
                                    book_of=lambda x: {"yes": [(0.62, 500.0)]}, path=p)
    big.write_text(json.dumps({"K1000": {"results": res(20, -2.0, 5) + res(30, 9.0, 40)}}))   # lost lately, won long ago
    c = Acct(); out = run(c, now)
    assert not c.orders and "paused" in out and sum("paused" in t for t in told) == 1
    run(c, now + 600)
    assert not c.orders and sum("paused" in t for t in told) == 1                 # one ping, not every check
    big.write_text(json.dumps({"K1000": {"results": res(20, -2.0, 5) + res(10, 5.0, 3)}}))     # back above zero
    run(c, now + 1200)
    assert c.orders and any("back on" in t for t in told)
    big.write_text(json.dumps({"K1000": {"results": res(5, -9.0, 2)}}))           # too few bets to judge: keeps going
    c2 = Acct(); p.unlink(); run(c2, now + 99999)
    assert c2.orders


def test_real_kalshi_restart_and_hand_bought_contracts(tmp_path, monkeypatch):
    import json

    from bot import kalshi as k
    from bot import kalshi_real as kr

    monkeypatch.setattr(k, "ideas_from_views", lambda views, rules, now=None: [])
    p = tmp_path / "s.json"
    p.write_text(json.dumps({"acct": {"pnl": 3.09, "positions": {"KXHIGHCHI-26NOV25-B43.5": {
        "event": "KXHIGHCHI-26NOV25", "side": "yes", "count": 12, "price": 0.645, "cost": 7.74, "opened": 0.0,
        "title": "Chicago 43-44", "order": "o1", "est": False}}, "results": [], "started": 0.0,
        "stopped": 1.0, "stopped_why": "Kalshi shows bets it didn't record: KXHIGHCHI-26NOV25-B43.5", "day": None,
        "day_pnl": 0.0, "trades_today": 0, "bankroll": 120.0}}))

    class Acct:
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/balance":
                return {"balance": 9000}
            if path == "/portfolio/positions":
                return {"market_positions": [{"ticker": "KXHIGHCHI-26NOV25-B43.5", "position_fp": "20.00"}]}
            if path == "/portfolio/fills":
                return {"fills": [{"count_fp": "12.00", "yes_price_dollars": "0.6200", "outcome_side": "yes",
                                   "book_side": "bid", "fee_cost": "0.2100"},
                                  {"count_fp": "8.00", "yes_price_dollars": "0.6000", "outcome_side": "yes",
                                   "book_side": "bid", "fee_cost": "0.1400"}]}
            return {}
    told = []
    settings = {"real": {"enabled": True, "dry_run": False, "strategy": "K"}}
    open_market = {"KXHIGHCHI-26NOV25-B43.5": {"status": "active", "result": ""}}    # offline: not settled
    run = lambda cfg: kr.real_step({"real": {**settings["real"], **cfg}}, [], {"K": {"rules": {}}}, dict(open_market), 2_000_000_000.0,
                                   lambda a, b: told.append(a), client=Acct(), book_of=lambda t: {}, path=p)
    assert "STOPPED" in run({})                                          # stays stopped without a restart
    out = run({"restart": 1, "adopt_manual": False})
    assert "stopped" in out and any("restarted" in t for t in told)    # restarted, but the extra 8 stop it again
    out = run({"restart": 2, "adopt_manual": True})
    a = json.loads(p.read_text())["acct"]
    assert not a["stopped"] and a["positions"]["KXHIGHCHI-26NOV25-B43.5"]["count"] == 20
    assert abs(a["positions"]["KXHIGHCHI-26NOV25-B43.5"]["cost"] - (12 * 0.62 + 0.21 + 8 * 0.60 + 0.14)) < 1e-9
    assert any("added your own bet" in t for t in told)
    told.clear(); run({"restart": 2, "adopt_manual": True})
    assert not any("restarted" in t for t in told)                     # the same number doesn't restart again


def test_real_kalshi_adopts_from_kalshis_position_record_when_fills_mix_buys_and_sells(tmp_path, monkeypatch):
    import json

    from bot import kalshi as k
    from bot import kalshi_real as kr

    monkeypatch.setattr(k, "ideas_from_views", lambda views, rules, now=None: [])
    p = tmp_path / "s.json"
    p.write_text(json.dumps({"acct": {"pnl": 0.0, "positions": {"T": {"event": "E", "side": "yes", "count": 12,
        "price": 0.645, "cost": 7.74, "opened": 0.0, "title": "Chicago", "order": "o1", "est": False}}, "results": [],
        "started": 0.0, "stopped": 1.0, "stopped_why": "x", "day": None, "day_pnl": 0.0, "trades_today": 0,
        "bankroll": 120.0}}))

    class Acct:
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/balance":
                return {"balance": 9000}
            if path == "/portfolio/positions":
                return {"market_positions": [{"ticker": "T", "position_fp": "17.00", "market_exposure_dollars": "10.6000",
                                              "fees_paid_dollars": "0.4100"}]}
            if path == "/portfolio/fills":                # bought 12 + 10 by hand, then sold 5: the buys add to 22
                return {"fills": [{"count_fp": "12.00", "yes_price_dollars": "0.62", "outcome_side": "yes", "book_side": "bid"},
                                  {"count_fp": "10.00", "yes_price_dollars": "0.61", "outcome_side": "yes", "book_side": "bid"},
                                  {"count_fp": "5.00", "yes_price_dollars": "0.70", "outcome_side": "yes", "book_side": "ask"}]}
            return {}
    told = []
    kr.real_step({"real": {"enabled": True, "dry_run": False, "strategy": "K", "adopt_manual": True, "restart": 5}}, [],
                 {"K": {"rules": {}}}, {"T": {"status": "active", "result": ""}}, 2_000_000_000.0, lambda a, b: told.append(a), client=Acct(),
                 book_of=lambda t: {}, path=p)
    a = json.loads(p.read_text())["acct"]
    assert not a["stopped"] and a["positions"]["T"]["count"] == 17 and abs(a["positions"]["T"]["cost"] - 11.01) < 1e-9


def test_real_kalshi_bankroll_follows_the_kalshi_account(tmp_path, monkeypatch):
    import json

    import yaml
    from bot import kalshi as k
    from bot import kalshi_real as kr

    settings = yaml.safe_load(open("kalshi.yaml"))
    settings["real"]["enabled"] = True                  # (real money is off in kalshi.yaml since Dec 9)
    assert settings["real"]["bankroll"] == "kalshi"
    settings["real"].update(per_trade=5, floor=50)        # (the Nov 26 sizing; Dec 2 moved to $12 bets, no cushion)
    ideas = [{"kind": "weather", "event": f"E{i}", "ticker": f"T{i}", "side": "yes", "price": 0.62, "title": f"C{i}",
              "fair": None} for i in range(14)]
    monkeypatch.setattr(k, "ideas_from_views", lambda views, rules, now=None: ideas)
    p = tmp_path / "s.json"
    p.write_text(json.dumps({"acct": {"pnl": -17.98, "positions": {}, "results": [], "started": 0.0, "stopped": 1.0,
                                      "stopped_why": "x", "day": None, "day_pnl": 0.0, "trades_today": 0,
                                      "bankroll": 120.0, "restart_seen": 2}}))

    class Acct:
        def __init__(self): self.orders = []
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/balance":
                return {"balance": 10612}                 # $106.12 on Kalshi, nothing open
            if path == "/portfolio/positions":
                return {"market_positions": []}
            if method == "POST":
                self.orders.append(body)
                return {"order_id": f"o{len(self.orders)}"}
            return {"fills": []} if path == "/portfolio/fills" else {}
    told, c = [], Acct()
    kr.real_step(settings, [], k.strategies(settings), {}, 2_000_000_000.0, lambda a, b: told.append(a), client=c,
                 book_of=lambda t: {"yes": [(0.62, 500.0)]}, path=p)
    a = json.loads(p.read_text())["acct"]
    assert abs(kr.money_now(a) - 106.12) < 1e-9 and any("set to what's on your account" in t for t in told)
    assert len(c.orders) == 10 and kr.at_risk(a) <= 106.12 - 50 + 1e-9         # 10 bets a day, inside the cushion


def test_kalshi_loop_checks_every_10_minutes_for_an_hour_and_survives_a_failed_check(monkeypatch):
    from bot import kalshi as k
    clock = [1000.0]
    calls = []

    def fake_run(path):
        calls.append(clock[0])
        clock[0] += 120                                  # a check takes 2 minutes
        if len(calls) == 2:
            raise RuntimeError("Kalshi is down")
    monkeypatch.setattr(k, "run", fake_run)
    n = k.run_loop("kalshi.yaml", 60, 10, sleep=lambda s: clock.__setitem__(0, clock[0] + s), clock=lambda: clock[0])
    assert [round(c - 1000) for c in calls] == [0, 600, 1200, 1800, 2400, 3000]   # every 10 minutes, 6 in the hour
    assert n == 5                                                                  # the failed one didn't stop it


def test_kalshi_state_is_saved_all_at_once(tmp_path):
    from bot import kalshi as k
    p = tmp_path / "kalshi_state_x.json"
    k.save_json(p, {"cash": 5})
    assert json.loads(p.read_text()) == {"cash": 5} and not (tmp_path / "kalshi_state_x.json.tmp").exists()


def test_real_kalshi_buying_hours_and_no_false_deposit_wait(tmp_path):
    import json
    from datetime import datetime
    from zoneinfo import ZoneInfo

    import yaml
    from bot import kalshi as k
    from bot import kalshi_real as kr

    settings = yaml.safe_load(open("kalshi.yaml"))
    settings["real"]["enabled"] = True                  # (real money is off in kalshi.yaml since Dec 9)
    assert settings["real"]["hours"] == [15, 24] and settings["real"]["bankroll"] == "kalshi"
    ev = lambda i: {"event_ticker": f"KXHIGHCHI-26DEC0{i}", "title": "x", "markets": [
        {"ticker": f"T{i}", "yes_ask_dollars": "0.62", "no_ask_dollars": "0.40", "yes_ask_size_fp": "500", "yes_sub_title": "a"},
        {"ticker": f"L{i}", "yes_ask_dollars": "0.20", "no_ask_dollars": "0.82", "yes_ask_size_fp": "50", "yes_sub_title": "b"}]}
    view = {"mu": 68.5, "sigma": 2.0, "floor": None, "tomorrow": True, "late": False, "why": "t"}
    views = [(ev(i), view) for i in range(3)]
    p = tmp_path / "s.json"
    p.write_text(json.dumps({"acct": {"pnl": 0.0, "positions": {}, "results": [], "started": 0.0, "stopped": None,
                                      "day": None, "day_pnl": 0.0, "trades_today": 0, "bankroll": 100.0,
                                      "restart_seen": settings["real"]["restart"]}}))

    class Acct:
        def __init__(self, cents): self.cents, self.orders = cents, []
        def call(self, method, path, body=None, params=None):
            if path == "/portfolio/balance":
                return {"balance": self.cents}
            if path == "/portfolio/positions":
                return {"market_positions": []}
            if method == "POST":
                self.orders.append(body)
                return {"order_id": f"o{len(self.orders)}"}
            return {"fills": []} if path == "/portfolio/fills" else {}
    at = lambda h: datetime(2026, 12, 8, h, 30, tzinfo=ZoneInfo("America/Chicago")).timestamp()
    told = []
    run = lambda c, h: kr.real_step(settings, views, k.strategies(settings), {}, at(h), lambda a, b: told.append(a),
                                    client=c, book_of=lambda t: {"yes": [(0.62, 500.0)]}, path=p)
    c = Acct(9400)                                        # $94 on Kalshi, the record says $100: a payout still landing
    run(c, 10)
    assert not c.orders and not any("waiting for your deposit" in t for t in told)   # 10:30 am: not its hours
    run(c, 16)
    assert c.orders and not any("waiting for your deposit" in t for t in told)       # 4:30 pm: buys, no false pause
