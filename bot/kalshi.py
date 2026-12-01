"""Kalshi bot: weather markets and arbitrage, starting in practice mode (pretend money). Settings: kalshi.yaml.

Kalshi sells YES/NO contracts that pay $1 if they come true; the price is the crowd's probability. This bot only buys
when its own estimate beats the price by more than the fee plus `min_edge`:

- Weather (daily high temperature in US cities): Kalshi settles on the official climate report for one station (e.g.
  Chicago Midway). The bot reads the National Weather Service's forecast and the station's live readings. Later in the
  day part of the answer is already known (the high can't be lower than what was already recorded), so its estimate
  gets sharper as the day goes on, sometimes faster than the market.
- Arbitrage: in a set of brackets where exactly one comes true, if buying YES on all of them costs less than $1 (or NO
  on all of them less than n-1 dollars) after fees, buying the whole set wins no matter what.

Practice mode keeps a pretend account (real prices, real fees, settled by Kalshi's real results) and sends every
practice trade and result to your phone. Live mode needs a Kalshi API key (KALSHI_KEY_ID, KALSHI_PRIVATE_KEY secrets).
"""
from __future__ import annotations

import base64
import json
import logging
import math
import os
import re
import time
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import yaml

log = logging.getLogger("kalshi")
BASE = "https://api.elections.kalshi.com"
API = "/trade-api/v2"
NWS = "https://api.weather.gov"
NWS_HEADERS = {"User-Agent": "trading-bot (github.com/yunuhkei/trading-bot)", "Accept": "application/geo+json"}
MONTHS = {m: i + 1 for i, m in enumerate("JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split())}


# ---- Kalshi API ----

def save_json(path: Path, data) -> None:
    """Write a state file all at once: a job stopped mid-save leaves the old file whole, never half of a new one."""
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(json.dumps(data, indent=1, default=str))
    os.replace(tmp, path)


def kget(path: str, params: dict | None = None) -> dict:
    """Public market data (no key needed)."""
    import requests

    for attempt in range(5):
        r = requests.get(BASE + API + path, params=params, timeout=30)
        if r.status_code != 429:
            break
        time.sleep(3 * 2 ** attempt)      # rate limited: wait 3, 6, 12, 24 s
    r.raise_for_status()
    return r.json()


def clean_pem(text: str) -> str:
    """The private key as a proper PEM, however it was pasted: line breaks lost or turned into spaces or literal "\\n"
    (common copying it on a phone), quotes around it, or only the middle part without the BEGIN/END lines. Raises a
    ValueError (never showing the key) if it's the PUBLIC key or not a key at all."""
    import re

    t = text.strip().strip('"').strip("'").replace("\\n", "\n").replace("\r", "")
    if "PUBLIC KEY" in t:
        raise ValueError("KALSHI_PRIVATE_KEY holds the PUBLIC key; it needs the private one")
    d = "[-\u2010-\u2015\u2212]+"                       # dashes, or the long ones a phone turns "--" into
    m = re.search(rf"{d}\s*BEGIN ([A-Z ]+?)\s*{d}(.*?)(?:{d}\s*END\b|$)", t, re.S)
    kind, body = (m.group(1).strip(), m.group(2)) if m else ("PRIVATE KEY", t)
    body = re.sub(r"\s+", "", body)
    if not body or not re.fullmatch(r"[A-Za-z0-9+/=]+", body):
        raise ValueError("KALSHI_PRIVATE_KEY doesn't look like a private key")
    return f"-----BEGIN {kind}-----\n" + "\n".join(body[i:i + 64] for i in range(0, len(body), 64)) + f"\n-----END {kind}-----\n"


class Kalshi:
    """Signed requests with your API key (only for live mode)."""

    def __init__(self, key_id: str, private_key_pem: str):
        from cryptography.hazmat.primitives import serialization

        self.key_id = key_id
        pem = clean_pem(private_key_pem)
        try:
            self.key = serialization.load_pem_private_key(pem.encode(), password=None)
        except ValueError:
            if "BEGIN" in private_key_pem:
                raise
            # pasted without its BEGIN/END lines: it was read as the usual kind; an RSA key has its own lines
            self.key = serialization.load_pem_private_key(pem.replace("PRIVATE KEY", "RSA PRIVATE KEY").encode(), password=None)

    @classmethod
    def from_env(cls) -> "Kalshi | None":
        kid, pem = os.environ.get("KALSHI_KEY_ID", "").strip(), os.environ.get("KALSHI_PRIVATE_KEY", "").strip()
        return cls(kid, pem) if kid and pem else None

    def _sign(self, method: str, path: str) -> dict:
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import ed25519, padding

        ts = str(int(time.time() * 1000))
        msg = (ts + method + API + path.split("?")[0]).encode()
        if isinstance(self.key, ed25519.Ed25519PrivateKey):
            sig = self.key.sign(msg)
        else:
            sig = self.key.sign(msg, padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=padding.PSS.DIGEST_LENGTH),
                                hashes.SHA256())
        return {"KALSHI-ACCESS-KEY": self.key_id, "KALSHI-ACCESS-TIMESTAMP": ts,
                "KALSHI-ACCESS-SIGNATURE": base64.b64encode(sig).decode()}

    def call(self, method: str, path: str, body: dict | None = None, params: dict | None = None) -> dict:
        import requests

        r = requests.request(method, BASE + API + path, json=body, params=params, headers=self._sign(method, path), timeout=30)
        r.raise_for_status()
        return r.json() if r.content else {}

    def balance(self) -> float:
        return self.call("GET", "/portfolio/balance").get("balance", 0) / 100

    def buy(self, ticker: str, side: str, count: int, price: float) -> dict:
        """A limit buy at `price` dollars (never pays more), capped by buy_max_cost."""
        cents = int(round(price * 100))
        body = {"ticker": ticker, "action": "buy", "side": side, "count": int(count), "type": "limit",
                f"{side}_price": cents, "client_order_id": str(uuid.uuid4()), "buy_max_cost": cents * int(count)}
        return self.call("POST", "/portfolio/orders", body).get("order", {})

    def cancel_resting(self):
        for o in self.call("GET", "/portfolio/orders", params={"status": "resting"}).get("orders", []):
            try:
                self.call("DELETE", f"/portfolio/orders/{o['order_id']}")
            except Exception as e:
                log.warning("cancel %s failed: %s", o.get("order_id"), e)


def fee(price: float, count: int = 1, rate: float = 0.07) -> float:
    """Kalshi's trading fee in dollars: rate x contracts x P x (1-P), rounded up to the cent."""
    return math.ceil(rate * count * price * (1 - price) * 100 - 1e-9) / 100


def money(x: float) -> str:
    return f"-${-x:,.2f}" if x < 0 else f"${x:,.2f}"


# ---- Weather: what the bot thinks the high will be ----

def _ncdf(x: float) -> float:
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def bracket_prob(m: dict, mu: float, sigma: float, floor_f: float | None = None) -> float:
    """Chance the official high (a whole °F) lands in this market's bracket. The high is modeled as max(floor, R) with
    R ~ Normal(mu, sigma): it can't end below what was already recorded (`floor_f`), and R is what the rest of the
    day brings."""
    st, lo, hi = m.get("strike_type"), m.get("floor_strike"), m.get("cap_strike")
    if st == "less":
        a, b = -math.inf, hi - 0.5             # "70 or below" (cap 71): high < 71
    elif st == "greater":
        a, b = lo + 0.5, math.inf              # "79 or above" (floor 78): high > 78
    elif st == "between":
        a, b = lo - 0.5, hi + 0.5              # "71 to 72": 71 or 72
    else:
        return math.nan

    def below(x: float) -> float:              # P(high <= x)
        if not math.isfinite(x):
            return 0.0 if x < 0 else 1.0
        if floor_f is not None and x < floor_f:
            return 0.0
        return _ncdf((x - mu) / sigma)
    return max(0.0, below(b) - below(a))


def event_day(event_ticker: str) -> date | None:
    """KXHIGHCHI-26NOV03 -> 2026-11-03."""
    m = re.search(r"-(\d{2})([A-Z]{3})(\d{2})(?:$|-)", event_ticker)
    return date(2000 + int(m.group(1)), MONTHS[m.group(2)], int(m.group(3))) if m and m.group(2) in MONTHS else None


def station_of(rules: str) -> str | None:
    """'...recorded at Chicago (CLIMDW)...' -> 'KMDW' (US stations only)."""
    m = re.search(r"\(CLI([A-Z]{3})\)", rules or "")
    return "K" + m.group(1) if m else None


def nws_get(url: str, params: dict | None = None) -> dict:
    import requests

    r = requests.get(url, params=params, headers=NWS_HEADERS, timeout=30)
    r.raise_for_status()
    return r.json()


def station_info(st: str, cache: dict) -> dict:
    if st not in cache or "state" not in cache[st]:
        s = nws_get(f"{NWS}/stations/{st}")
        lon, lat = s["geometry"]["coordinates"]
        pt = nws_get(f"{NWS}/points/{lat:.4f},{lon:.4f}")["properties"]
        cache[st] = {"tz": s["properties"]["timeZone"], "forecast": pt["forecast"], "lat": lat, "lon": lon,
                     "state": ((pt.get("relativeLocation") or {}).get("properties") or {}).get("state", "")}
    return cache[st]


def forecast_highs(info: dict) -> dict[str, int]:
    """Date -> forecast high (°F) from the NWS daytime forecast periods."""
    out = {}
    for p in nws_get(info["forecast"])["properties"]["periods"]:
        if p.get("isDaytime") and p.get("temperatureUnit") == "F":
            out.setdefault(p["startTime"][:10], int(p["temperature"]))
    return out


# Weather models from Open-Meteo (free, no key): European, American (GFS, HRRR, National Blend), German, Canadian.
OPEN_METEO = "https://api.open-meteo.com/v1/forecast"
MODELS = ["ecmwf_ifs025", "gfs_seamless", "gfs_hrrr", "ncep_nbm_conus", "icon_seamless", "gem_seamless"]
SAFE_MODELS = ["ecmwf_ifs025", "gfs_seamless", "icon_seamless", "gem_seamless"]


def model_forecasts(info: dict) -> dict:
    """{"daily": {date: {model: high °F}}, "hourly": [[unix time, {model: °F}], ...]} from several weather models."""
    import requests
    from zoneinfo import ZoneInfo

    for models in (MODELS, SAFE_MODELS):
        r = requests.get(OPEN_METEO, params={"latitude": info["lat"], "longitude": info["lon"], "daily": "temperature_2m_max",
                                             "hourly": "temperature_2m", "temperature_unit": "fahrenheit", "timezone": info["tz"],
                                             "timeformat": "unixtime", "forecast_days": 3, "models": ",".join(models)}, timeout=30)
        if r.status_code != 400:                       # 400 = a model it doesn't offer: try the safe list
            break
    r.raise_for_status()
    d, tz = r.json(), ZoneInfo(info["tz"])

    def by_model(block: dict, var: str) -> dict:
        return {(k[len(var) + 1:] or "best_match") if k != var else "best_match": v for k, v in block.items() if k.startswith(var)}
    daily = {}
    for model, vals in by_model(d.get("daily", {}), "temperature_2m_max").items():
        for t, v in zip(d["daily"]["time"], vals):
            if v is not None:
                daily.setdefault(datetime.fromtimestamp(t, tz).date().isoformat(), {})[model] = v
    hourly = {}
    for model, vals in by_model(d.get("hourly", {}), "temperature_2m").items():
        for t, v in zip(d["hourly"]["time"], vals):
            if v is not None:
                hourly.setdefault(t, {})[model] = v
    return {"daily": daily, "hourly": sorted([t, v] for t, v in hourly.items())}


IEM = "https://mesonet.agron.iastate.edu/api/1"


def iem_today_max(st: str, info: dict) -> tuple[float, str] | None:
    """(the station's high so far today in °F, its local date) from the Iowa Environmental Mesonet: whole °F like the
    official climate report, from every reading including the 6-hour highs."""
    import requests

    r = requests.get(f"{IEM}/currents.json", params={"station": st[1:], "network": f"{info['state']}_ASOS"}, timeout=20)
    r.raise_for_status()
    row = (r.json().get("data") or [{}])[0]
    return (float(row["max_tmpf"]), str(row.get("local_date") or row.get("local_valid", ""))[:10]) if row.get("max_tmpf") is not None else None


def iem_day_max(st: str, info: dict, day: str) -> float | None:
    """The station's high for a finished day (to grade the forecasts)."""
    import requests

    r = requests.get(f"{IEM}/daily.json", params={"station": st[1:], "network": f"{info['state']}_ASOS", "date": day}, timeout=20)
    r.raise_for_status()
    row = (r.json().get("data") or [{}])[0]
    return float(row["max_tmpf"]) if row.get("max_tmpf") is not None else None


def metar_temp_f(raw: str) -> float | None:
    """The temperature in a raw METAR report, °F: from the precise T-group (tenths of °C) if it's there."""
    m = re.search(r" T([01])(\d{3})[01]\d{3}", raw or "")
    if m:
        return round((-1 if m.group(1) == "1" else 1) * int(m.group(2)) / 10 * 9 / 5 + 32, 1)
    m = re.search(r" (M?\d{2})/(M?\d{2})? ", raw or "")
    return round(int(m.group(1).replace("M", "-")) * 9 / 5 + 32, 1) if m else None


def iem_readings(st: str, info: dict, local_day: str) -> list[list]:
    """[unix time, °F, kind] for every report the station sent on that local date (Iowa Environmental Mesonet):
    "ob" for each temperature reading (hourly, special and 5-minute), "max6" for the 6-hour highs (sent at 00, 06, 12
    and 18 UTC, covering the 6 hours before, measured from the 1-minute data the official climate report uses)."""
    import requests

    r = requests.get(f"{IEM}/obhistory.json", params={"station": st[1:], "network": f"{info['state']}_ASOS",
                                                     "date": local_day, "full": 1}, timeout=60)
    r.raise_for_status()
    out = []
    for row in r.json().get("data") or []:
        t = datetime.strptime(row["utc_valid"], "%Y-%m-%dT%H:%MZ").replace(tzinfo=timezone.utc).timestamp()
        temp = row.get("tmpf") if row.get("tmpf") is not None else metar_temp_f(row.get("raw", ""))
        if temp is not None:
            out.append([t, float(temp), "ob"])
        if row.get("max_tmpf_6hr") is not None:
            out.append([t, float(row["max_tmpf_6hr"]), "max6"])
    return out


def recorded_high(readings: list[list], start: datetime, end: datetime, now: float | None = None) -> float | None:
    """The climate day's high so far from the readings (whole °F): every reading in the day, and every 6-hour high
    whose 6 hours are all inside it. `now`: only what had been sent by then (the backtest).
    Most 5-minute readings are whole °C (31°C = "87.8°F" could be 86.9 to 88.6), so those count as the lowest they
    could be."""
    s, e = start.timestamp(), end.timestamp()
    vals = [lowest_f(v) if kind == "ob" else v for t, v, kind in readings if (now is None or t <= now) and (
        s <= t < e if kind == "ob" else s <= t - 6 * 3600 and t <= e)]
    return float(math.floor(max(vals) + 0.5)) if vals else None


def lowest_f(f: float) -> float:
    """A reading in °F at its lowest: a whole-°C reading could have been up to 0.5°C (0.9°F) cooler."""
    c = (f - 32) * 5 / 9
    return f - 0.9 if abs(c - round(c)) < 0.03 else f


def todays_high(st: str, info: dict, start: datetime, end: datetime, now: datetime) -> tuple[float, bool] | None:
    """(the climate day's high so far, whether it's exact to the degree) for the station: the higher of what every
    report and 6-hour high say (recorded_high) and IEM's running high. By the end of the day that was exactly
    Kalshi's official high on all 480 city-days of the backtest (each alone: 97-98%). Else the NWS readings."""
    from zoneinfo import ZoneInfo

    tz = ZoneInfo(info["tz"])
    found = []
    try:
        readings = []
        for d in sorted({start.astimezone(tz).date().isoformat(), min(now, end - timedelta(seconds=1)).astimezone(tz).date().isoformat()}):
            readings += iem_readings(st, info, d)
        high = recorded_high(readings, start, end, now.timestamp())
        if high is not None:
            found.append(high)
    except Exception as ex:
        log.warning("IEM readings for %s failed: %s", st, ex)
    try:
        iem = iem_today_max(st, info)
        if iem and iem[1] == now.astimezone(tz).date().isoformat():
            found.append(float(math.floor(iem[0] + 0.5)))
    except Exception as ex:
        log.warning("IEM for %s failed: %s", st, ex)
    return (max(found), True) if found else observed_max_f(st, start, end)


def climate_day(day: date, tz: str) -> tuple[datetime, datetime]:
    """The climate report's day: midnight to midnight local STANDARD time (no daylight saving), in UTC."""
    from zoneinfo import ZoneInfo

    std = ZoneInfo(tz).utcoffset(datetime(day.year, 1, 15))
    start = datetime(day.year, day.month, day.day, tzinfo=timezone.utc) - std
    return start, start + timedelta(days=1)


def observed_max_f(st: str, start: datetime, end: datetime) -> tuple[float, bool] | None:
    """(highest NWS reading so far in °F, whether readings are precise to 0.1°C) for the climate day (backup source)."""
    feats = nws_get(f"{NWS}/stations/{st}/observations", {"start": start.isoformat(), "end": min(end, datetime.now(timezone.utc)).isoformat()})
    vals = [f["properties"]["temperature"]["value"] for f in feats.get("features", [])
            if (f["properties"].get("temperature") or {}).get("value") is not None]
    return (max(vals) * 9 / 5 + 32, any(abs(v - round(v)) > 1e-6 for v in vals)) if vals else None


PRIOR = {"d1": 2.0, "d0": 1.8}     # typical forecast error (°F) before the bot has graded any: tomorrow, this morning


_PRIORS: dict | None = None


def city_prior(st: str | None, horizon: str) -> tuple[float, float, int]:
    """(bias, typical error, days) measured by the backtest for this station (models/kalshi_priors.json), for
    day-ahead forecasts; else no bias and the default error."""
    global _PRIORS
    if _PRIORS is None:
        try:
            _PRIORS = json.loads(Path("models/kalshi_priors.json").read_text())
        except (OSError, ValueError):
            _PRIORS = {}
    p = _PRIORS.get(st or "", {})
    if horizon == "d1" and p.get("n", 0) >= 5:
        return float(p["bias"]), max(1.0, float(p["err"])), int(p["n"])
    return 0.0, PRIOR[horizon], 0


def learned(calib: dict, horizon: str, st: str | None = None) -> tuple[float, float, int]:
    """(bias, typical error, graded days) for a station: what its forecasts got wrong before, blended with the prior
    (the backtest's measurement for this city if there is one) until there are enough graded days."""
    pb, pe, pn = city_prior(st, horizon)
    w = min(pn, 10) if pn else 5                          # how much the prior counts, in days
    errs = calib.get(horizon, [])
    n = len(errs)
    if not n:
        return pb, pe, pn
    bias = sum(errs) / n
    rmse = math.sqrt(sum(e * e for e in errs) / n)
    return (n * bias + w * pb) / (n + w), math.sqrt((n * rmse ** 2 + w * pe ** 2) / (n + w)), n + pn


def weather_view(day: date, info: dict, st: str, now: datetime, fc: dict, obs_cache: dict,
                 models: dict | None = None, calib: dict | None = None) -> dict | None:
    """(mu, sigma, floor, why) for the day's official high: max(already recorded, rest of the day), or None."""
    from statistics import mean, pstdev
    from zoneinfo import ZoneInfo

    start, end = climate_day(day, info["tz"])
    if now >= end:
        return None                                   # the day is over: waiting for the official report
    d, models, calib = day.isoformat(), models or {}, calib or {}
    nws = fc.get(d)
    daily = [v for v in [nws, *models.get("daily", {}).get(d, {}).values()] if v is not None]
    if now < start:                                    # tomorrow: the forecasts are all there is
        if not daily:
            return None
        bias, err, n = learned(calib, "d1", st)
        avg, spread = mean(daily), pstdev(daily) if len(daily) > 1 else 0.0
        return {"mu": avg + bias, "sigma": max(err, spread), "floor": None, "avg": avg,
                "why": f"{len(daily)} forecast{'s' if len(daily) > 1 else ''} average {avg:.0f}°" + (f" (spread {spread:.1f}°)" if spread else "")
                       + (f", corrected {bias:+.1f}° from {n} graded days" if n and abs(bias) >= 0.3 else "")}
    m, precise = obs_cache.get(st) or (None, False)
    floor = (m if precise else m - 0.9) if m is not None else None
    local = now.astimezone(ZoneInfo(info["tz"]))
    hour = local.hour + local.minute / 60
    # The rest of the day: the warmest hour each model still expects before midnight (standard time).
    rest = {}
    for t, temps in models.get("hourly", []):
        if now.timestamp() <= t < end.timestamp():
            for model, v in temps.items():
                rest[model] = max(rest.get(model, -999), v)
    bias, err, n = learned(calib, "d0")
    if rest:
        vals = list(rest.values())
        mu, spread, src = mean(vals) + bias, pstdev(vals) if len(vals) > 1 else 0.0, f"{len(vals)} models"
    elif daily and hour < 15:
        mu, spread, src = mean(daily) + bias, pstdev(daily) if len(daily) > 1 else 0.0, f"{len(daily)} forecast{'s' if len(daily) > 1 else ''}"
    elif m is not None:
        mu, spread, src = m - 2.0, 0.0, "late in the day"   # no forecast left: it shouldn't get warmer
    else:
        return None
    left = max(0.0, 17 - hour) / 9                    # how much of the warm part of the day is left (1 = all of it)
    sigma = max(0.8, err * left, spread)
    why = f"{src}: warmest still to come {mu:.0f}°" if rest or (daily and hour < 15) else src
    if m is not None:
        why += f", {m:.0f}° already recorded"
    return {"mu": mu, "sigma": sigma, "floor": floor, "avg": mean(daily) if daily else None, "why": why}


def _f(x) -> float:
    try:
        return float(x)
    except (TypeError, ValueError):
        return 0.0


def grade_forecasts(state: dict, now: datetime, limit: int = 10):
    """Self-learning: for finished days, compare the logged forecasts with the station's real high (IEM) and keep
    each station's errors, so `learned` can correct its bias and how sure it is."""
    logs, stations, done = state.setdefault("fc_log", {}), state.get("stations", {}), 0
    for st, days in logs.items():
        info = stations.get(st)
        for d in list(days):
            if done >= limit or not info:
                return
            _, end = climate_day(date.fromisoformat(d), info["tz"])
            if now < end + timedelta(hours=3):
                continue
            try:
                actual = iem_day_max(st, info, d)
            except Exception as e:
                log.warning("grading %s %s failed: %s", st, d, e)
                continue
            done += 1
            if actual is not None:
                cal = state.setdefault("calib", {}).setdefault(st, {})
                for horizon, forecast in days[d].items():
                    cal.setdefault(horizon, []).append(round(actual - forecast, 2))
                    cal[horizon] = cal[horizon][-40:]
            days.pop(d)


def weather_views(events: list[dict], now: datetime, state: dict) -> list[tuple[dict, dict]]:
    """(event, the bot's view of its high) for every weather event it can read. Gathers the forecasts, models and
    station readings once, for every strategy to use."""
    from zoneinfo import ZoneInfo

    out, obs_cache, fc_cache = [], {}, {}
    stations, mcache = state.setdefault("stations", {}), state.setdefault("models", {})
    for e in events:
        day, markets = event_day(e["event_ticker"]), e.get("markets") or []
        st = station_of((markets[0] if markets else {}).get("rules_primary", ""))
        if not day or not st:
            continue
        try:
            info = station_info(st, stations)
            if st not in fc_cache:
                fc_cache[st] = forecast_highs(info)
            if now.timestamp() - mcache.get(st, {}).get("t", 0) > 3600:      # models update hourly at most
                try:
                    mcache[st] = {"t": now.timestamp(), "data": model_forecasts(info)}
                except Exception as ex:
                    log.warning("weather models for %s failed (using NWS only): %s", st, ex)
                    old = mcache.get(st, {}).get("data") or {}
                    mcache[st] = {"t": now.timestamp() - 3000, "data": old}          # try again in 10 minutes
            start, end = climate_day(day, info["tz"])
            if start <= now < end and st not in obs_cache:
                obs_cache[st] = todays_high(st, info, start, end, now)
            view = weather_view(day, info, st, now, fc_cache[st], obs_cache, mcache.get(st, {}).get("data"),
                                state.get("calib", {}).get(st))
        except Exception as ex:
            log.warning("weather data for %s failed: %s", st, ex)
            continue
        if not view or view["mu"] is None:
            continue
        # Log the forecast once per horizon (tomorrow / this morning) so the day can be graded when it's over.
        local_hour = now.astimezone(ZoneInfo(info["tz"])).hour
        horizon = "d1" if now < start else "d0" if local_hour < 10 else None
        if horizon and view.get("avg") is not None:
            state.setdefault("fc_log", {}).setdefault(st, {}).setdefault(day.isoformat(), {}).setdefault(horizon, round(view["avg"], 2))
        view["late"] = start <= now and local_hour >= 15 and view.get("floor") is not None   # today, the high mostly in
        view["tomorrow"] = now < start
        view["start"] = start.timestamp()                 # when the measurement day starts (maker bids end then)
        out.append((e, view))
    return out


# The strategies tested side by side (each with its own practice account); kalshi.yaml can change them.
# The 21-day backtest (483 settled city-days): the market's own odds beat the weather models, so the main strategy (A)
# follows the market's favorite where favorites were underpriced; the model-based ones practice quietly.
STRATEGIES = {
    "A": {"label": "Market favorites", "rules": {"pick": "favorite", "when": "tomorrow", "min_price": 0.60, "max_price": 0.80,
                                                 "hit_rate": 0.75}},
    "B": {"label": "Weather models", "rules": {}},          # kalshi.yaml's min_edge, min/max_price, max_disagree
    "C": {"label": "Model favorites", "rules": {"min_price": 0.60, "max_price": 0.95, "min_edge": 0.05}},
    "D": {"label": "Late-day sure things", "rules": {"when": "late", "min_price": 0.50, "min_edge": 0.04}},
    "E": {"label": "Fade long shots", "rules": {"side": "no", "min_price": 0.80, "min_edge": 0.04}},
    # From the walk-forward test (bot/kalshi_walkforward.py, 1,423 city-days Sep 7 - Nov 5, settings picked on earlier
    # days only): A made +0% on 539 held-out trades; buying the favorite only when the weather models pick the same
    # bracket made +5% on 347 (the favorites the models disagree with won 59% at ~63c: -$73), and only 60-65c +1%.
    # Rechecked with the models' two-day-ahead forecasts (surely known before every buy): F about -1%, A -2%; most of
    # F's edge came from forecasts a few hours newer than a morning buy. It practices with the newest real forecasts.
    "F": {"label": "Favorites the models agree with", "rules": {"pick": "favorite", "when": "tomorrow", "agree": True,
                                                               "min_price": 0.60, "max_price": 0.80, "hit_rate": 0.68}},
    "G": {"label": "Cheaper favorites (60-65c)", "rules": {"pick": "favorite", "when": "tomorrow", "min_price": 0.60,
                                                         "max_price": 0.65, "hit_rate": 0.65}},
    # Nov 20 checks of G (scratch backtest on the saved Sep 7 - Nov 5 hourly prices, 1,423 city-days; and G's live
    # practice bets). By the hour it buys (Central, the day before): 9 pm - midnight made +4.8% on 312 (up in both
    # halves), 3-6 pm -3.7%; live, 9 pm - midnight +11% on 24 bets. H tests buying only then.
    "H": {"label": "Cheaper favorites, 9 pm - midnight only", "rules": {"pick": "favorite", "when": "tomorrow",
                                                                       "min_price": 0.60, "max_price": 0.65,
                                                                       "hit_rate": 0.67, "hours": [21, 24]}},
    # Nov 24 (scratch backtest, Jun 15 - Nov 5, about 2,100 city-days): G's favorites with the buy/sell gap at 2c or
    # less won 77% at noon (+20% a bet on 113, up in both halves) and 69% at 9 pm (+8% on 291, both halves); with a
    # wider gap about even. K tests G with that filter.
    "K": {"label": "Cheaper favorites, tight buy/sell gap (2c max)", "rules": {"pick": "favorite", "when": "tomorrow",
                                                                             "min_price": 0.60, "max_price": 0.65,
                                                                             "hit_rate": 0.70, "max_gap": 0.02}},
    # Favorites at 55-60c: +0.8% on 750 (first half -2.5%, second +3.3%). Daily lows' favorites lost at every price
    # (60-65c: -14% on 567, both halves), so they're not traded.
    "J": {"label": "Favorites at 55-60c", "rules": {"pick": "favorite", "when": "tomorrow", "min_price": 0.55,
                                                   "max_price": 0.60, "hit_rate": 0.59}},
    # Sure-profit sets anywhere on Kalshi (arb_scan), not just weather: rare, so it has its own account to show it.
    "R": {"label": "Arbitrage anywhere on Kalshi", "rules": {"family": "arb"}},
    # Be the house (the research's #1, reports/What profitable day traders know.md): instead of paying the ask, rest a
    # bid at the best bid on tomorrow's favorite bracket. On 1,412 settled city-days (Sep 7 - Nov 5, real trade prints:
    # a bid counted as filled only if someone sold below it) it made +7.2% (+6.4% with Kalshi's maker fee) on 374
    # bids, in both halves, vs +5.3% paying the ask on the same rule. Bets against long shots lost as a maker (-2.8%).
    "M": {"label": "Maker bids on the favorite", "rules": {"maker": True, "min_bid": 0.60, "max_bid": 0.95,
                                                          "max_spread": 0.20}},
}
LINEUP = 2          # bump when the lineup changes: the practice accounts start over so old bets don't count


def favorite_idea(e: dict, rules: dict, view: dict | None = None) -> list[dict]:
    """YES on the bracket the market likes most (highest mid price), if it costs between min and max price: in the
    backtest, favorites at 60-80c won 75% of the time (90 of 120), more than their price. With `agree`, only when the
    weather models' most likely bracket (from `view`) is the same one."""
    ms = [m for m in e.get("markets") or [] if 0 < _f(m.get("yes_ask_dollars")) < 1 and 0 < _f(m.get("no_ask_dollars")) < 1]
    if not ms:
        return []
    f = max(ms, key=lambda m: _f(m["yes_ask_dollars"]) + 1 - _f(m["no_ask_dollars"]))
    price, size, hit = _f(f["yes_ask_dollars"]), _f(f.get("yes_ask_size_fp")), float(rules.get("hit_rate", 0.75))
    if not (float(rules.get("min_price", 0.60)) <= price <= float(rules.get("max_price", 0.80))) or size < 1:
        return []
    gap = price + _f(f["no_ask_dollars"]) - 1                # the YES ask minus the YES bid (= 1 - the NO ask)
    if rules.get("max_gap") is not None and gap > float(rules["max_gap"]) + 1e-9:
        return []
    lo, hi = float(rules.get("min_price", 0.60)), float(rules.get("max_price", 0.80))
    why = f"the market's favorite; in the backtest favorites at {lo * 100:.0f}-{hi * 100:.0f}¢ won {hit:.0%} of the time"
    if rules.get("agree"):
        if not view:
            return []
        chance = {m["ticker"]: bracket_prob(m, view["mu"], view["sigma"], view.get("floor")) for m in e.get("markets") or []}
        chance = {t: p for t, p in chance.items() if not math.isnan(p)}
        if not chance or max(chance, key=chance.get) != f["ticker"]:
            return []
        why = (f"the market's favorite, and the weather models pick it too ({chance[f['ticker']]:.0%}, {view['why']}); "
               f"in the walk-forward test those won {hit:.0%}")
    return [{"kind": "weather", "event": e["event_ticker"], "ticker": f["ticker"], "side": "yes", "price": price,
             "size": size, "fair": hit, "edge": hit - price - fee(price),
             "title": f"{e.get('title', '').replace('?', '')}: {f.get('yes_sub_title')}", "why": why}]


def in_hours(rules: dict, now: float | None = None) -> bool:
    """Whether it's inside the strategy's buying hours (`hours`: [from, to) o'clock Central), if it has any."""
    from zoneinfo import ZoneInfo

    hrs = rules.get("hours")
    if not hrs:
        return True
    h = datetime.fromtimestamp(time.time() if now is None else now, ZoneInfo("America/Chicago")).hour
    return int(hrs[0]) <= h < int(hrs[1])


def ideas_from_views(views: list[tuple[dict, dict]], rules: dict, now: float | None = None) -> list[dict]:
    """The trades one strategy would make: its chance beats the price by `min_edge` after fees, within its rules."""
    if not in_hours(rules, now):
        return []
    min_edge, max_gap = float(rules.get("min_edge", 0.10)), float(rules.get("max_disagree", 0.30))
    lo_p, hi_p = float(rules.get("min_price", 0.10)), float(rules.get("max_price", 0.97))
    mult, only_side = float(rules.get("sigma_mult", 1.0)), rules.get("side")
    ideas = []
    for e, view in views:
        when = rules.get("when")
        if (when == "late" and not view.get("late")) or (when == "tomorrow" and not view.get("tomorrow")):
            continue
        if rules.get("pick") == "favorite":
            ideas += favorite_idea(e, rules, view)
            continue
        for m in e.get("markets") or []:
            p = bracket_prob(m, view["mu"], view["sigma"] * mult, view["floor"])
            if math.isnan(p):
                continue
            for side, price, size, fair in (("yes", _f(m.get("yes_ask_dollars")), _f(m.get("yes_ask_size_fp")), p),
                                            ("no", _f(m.get("no_ask_dollars")), _f(m.get("no_ask_size_fp")), 1 - p)):
                if (only_side and side != only_side) or not (lo_p <= price <= hi_p) or size < 1:
                    continue
                edge = fair - price - fee(price)
                if edge >= min_edge and fair - price <= max_gap:   # disagreeing by more: the market knows something
                    ideas.append({"kind": "weather", "event": e["event_ticker"], "ticker": m["ticker"], "side": side,
                                  "price": price, "size": size, "fair": fair, "edge": edge,
                                  "title": f"{e.get('title', '').replace('?', '')}: {m.get('yes_sub_title')}",
                                  "why": view["why"]})
    return sorted(ideas, key=lambda i: -i["edge"])


def weather_ideas(events: list[dict], now: datetime, settings: dict, state: dict) -> list[dict]:
    """The main strategy's weather trades (see ideas_from_views)."""
    return ideas_from_views(weather_views(events, now, state), settings)


def arb_ideas(events: list[dict], settings: dict) -> list[dict]:
    """Whole sets of brackets that pay more than they cost after fees, whatever happens."""
    out, margin = [], float(settings.get("arb_margin", 0.02))
    for e in events:
        ms = e.get("markets") or []
        if not e.get("mutually_exclusive") or len(ms) < 2:
            continue
        kinds = {m.get("strike_type") for m in ms}
        exhaustive = "less" in kinds and "greater" in kinds          # temperature brackets cover every outcome
        for side, payout in (("yes", 1.0), ("no", len(ms) - 1.0)):
            if side == "yes" and not exhaustive:
                continue
            prices = [_f(m.get(f"{side}_ask_dollars")) for m in ms]
            sizes = [_f(m.get(f"{side}_ask_size_fp")) for m in ms]
            if min(prices) <= 0 or min(sizes) < 1:
                continue
            cost = sum(prices) + sum(fee(p) for p in prices)
            if payout - cost >= margin:
                out.append({"kind": "arbitrage", "event": e["event_ticker"], "side": side, "legs": [m["ticker"] for m in ms],
                            "prices": prices, "cost": cost, "payout": payout, "edge": payout - cost,
                            "count": int(min(sizes)), "title": e.get("title", "").replace("?", "")})
    return sorted(out, key=lambda i: -i["edge"])


def no_subset_arb(markets: list[dict], margin: float, need_size: bool = True) -> dict | None:
    """In an event where at most one market can come true, NO on any m of its markets pays at least m-1 dollars a
    set. The cheapest NOs first: the m that pays the most over its cost (after fees), if that's at least `margin`."""
    legs = sorted(((_f(m.get("no_ask_dollars")), _f(m.get("no_ask_size_fp")), m["ticker"]) for m in markets
                   if 0 < _f(m.get("no_ask_dollars")) < 1 and (_f(m.get("no_ask_size_fp")) >= 1 or not need_size)))
    best, cost = None, 0.0
    for n, (price, _, _) in enumerate(legs, 1):
        cost += price + fee(price)
        if n >= 2 and (best is None or (n - 1) - cost > best[0]):
            best = ((n - 1) - cost, n, cost)
    if not best or best[0] < margin:
        return None
    _, n, cost = best
    use = legs[:n]
    return {"side": "no", "legs": [t for _, _, t in use], "prices": [p for p, _, _ in use], "cost": cost,
            "payout": n - 1.0, "edge": (n - 1) - cost, "count": int(min(sz for _, sz, _ in use))}


def arb_scan(state: dict, now: float, settings: dict, budget_s: float = 60) -> list[dict]:
    """Sure-profit sets anywhere on Kalshi (not just weather), a slice of the open markets per check (where it stopped
    is remembered): NO on several markets of an event where at most one can come true, or YES on every bracket of an
    event whose brackets cover every outcome, for less than they must pay after fees. Only markets that settle within
    `arb_days` (default 14), so the money isn't tied up for months."""
    t0, margin = time.time(), float(settings.get("arb_margin", 0.02))
    horizon = int(now + float(settings.get("arb_days", 14)) * 86400)
    cursor, seen = state.get("arb_cursor"), {}
    while time.time() - t0 < budget_s:
        params = {"status": "open", "limit": 1000, "max_close_ts": horizon, "mve_filter": "exclude"}   # no parlays
        if cursor:
            params["cursor"] = cursor
        try:
            page = kget("/markets", params)
        except Exception as e:
            log.warning("arbitrage scan: %s", e)
            cursor = None                                  # a stale place to resume: start over next check
            break
        for m in page.get("markets", []):
            seen.setdefault(m.get("event_ticker"), []).append(m)
        cursor = page.get("cursor") or None
        if not cursor:
            break                                          # swept everything: start over next check
        time.sleep(0.5)
    state["arb_cursor"] = cursor
    mutex = state.setdefault("arb_mutex", {})              # event -> mutually exclusive? (asked once)
    out = []
    for et, ms in seen.items():
        yes_sum = sum(_f(m.get("yes_ask_dollars")) + fee(_f(m.get("yes_ask_dollars"))) for m in ms)
        if not (no_subset_arb(ms, margin, need_size=False) or (len(ms) >= 2 and all(0 < _f(m.get("yes_ask_dollars")) < 1 for m in ms)
                                              and yes_sum <= 1 - margin)):
            continue
        try:                                               # a candidate: read the whole event to be sure
            full = kget(f"/events/{et}", {"with_nested_markets": "true"})
            e = {**(full.get("event") or {}), "markets": full.get("markets") or (full.get("event") or {}).get("markets") or []}
        except Exception as ex:
            log.warning("arbitrage check %s: %s", et, ex)
            continue
        mutex[et] = bool(e.get("mutually_exclusive"))
        if not mutex[et]:
            continue
        found = [i for i in arb_ideas([e], settings) if i["side"] == "yes"]    # all brackets, if they cover everything
        sub = no_subset_arb(e.get("markets") or [], margin)
        if sub:
            found.append({"kind": "arbitrage", "event": et, **sub, "title": e.get("title", et).replace("?", "")})
        out += found
        time.sleep(0.3)
    if len(mutex) > 5000:
        state["arb_mutex"] = dict(list(mutex.items())[-2000:])
    return sorted(out, key=lambda i: -i["edge"])


# ---- The account (practice or live) and one check ----

def load_settings(path: str = "kalshi.yaml") -> dict:
    return yaml.safe_load(Path(path).read_text()) or {}


def weather_events(state: dict, now: float, budget_s: float = 240) -> list[dict]:
    """Open US daily-high events with their markets. Which series are US cities is learned a few at a time and
    remembered (Kalshi rate-limits hard), and each run stops after `budget_s` seconds with what it has."""
    t0 = time.time()
    if now - state.get("series_t", 0) > 86400 or not state.get("series"):
        ser = kget("/series", {"category": "Climate and Weather"}).get("series", [])
        state["series"] = sorted(s["ticker"] for s in ser if "HIGH" in s["ticker"].upper())
        state["series_t"] = now
    kind = state.setdefault("series_kind", {})               # ticker -> "us" / "other" (and when it was checked)
    unknown = [t for t in state["series"] if t not in kind or (kind[t]["k"] != "us" and now - kind[t]["t"] > 7 * 86400)]
    todo = [t for t in state["series"] if kind.get(t, {}).get("k") == "us"] + unknown[:15]
    events = []
    for t in todo:
        if time.time() - t0 > budget_s:
            log.warning("Kalshi scan stopped after %.0f s (rate limits); the rest next time", budget_s)
            break
        try:
            evs = kget("/events", {"series_ticker": t, "status": "open", "with_nested_markets": "true"}).get("events", [])
        except Exception as e:
            log.warning("events for %s failed: %s", t, e)
            continue
        us = [e for e in evs if station_of(((e.get("markets") or [{}])[0]).get("rules_primary", ""))]
        if us or evs:
            kind[t] = {"k": "us" if us else "other", "t": now}
        elif t not in kind:
            kind[t] = {"k": "other", "t": now - 6 * 86400}     # nothing open: look again tomorrow
        events += us
        time.sleep(1.0)                                         # stay under Kalshi's rate limit
    return events


def strategies(settings: dict) -> dict:
    out = {k: {"label": v["label"], "rules": dict(v["rules"])} for k, v in STRATEGIES.items()}
    for k, v in (settings.get("strategies") or {}).items():
        out[k] = {"label": v.get("label", k), "rules": dict(v.get("rules") or {})}
    base = {k: settings[k] for k in ("min_edge", "min_price", "max_price", "max_disagree") if k in settings}
    for k, v in out.items():
        v["rules"] = {**base, **v["rules"]} if k == "B" else {**{kk: vv for kk, vv in base.items() if kk == "max_disagree"}, **v["rules"]}
    return out


def settle(acct: dict, tell, tag: str, now: float, cache: dict, label: str = "") -> None:
    """Pay out finished positions with Kalshi's real result."""
    positions = acct.setdefault("positions", {})
    for ticker in list(positions):
        p = positions[ticker]
        if ticker not in cache:
            try:
                cache[ticker] = kget(f"/markets/{ticker}").get("market", {})
            except Exception as e:
                log.warning("market %s: %s", ticker, e)
                continue
        m = cache[ticker]
        if m.get("result") in ("yes", "no") and m.get("status") in ("finalized", "settled", "determined"):
            won = m["result"] == p["side"]
            paid = p["count"] * 1.0 if won else 0.0
            acct["cash"] += paid
            profit = paid - p["cost"]
            positions.pop(ticker)
            acct.setdefault("results", []).append({"t": now, "title": p["title"], "kind": p["kind"], "won": won,
                                                   "profit": profit, "fair": p.get("fair"), "price": p["price"],
                                                   "ticker": ticker, "side": p["side"], "event": p.get("event"),
                                                   "opened": p.get("opened"), "count": p["count"], "cost": p["cost"],
                                                   **({"fill": p["fill"]} if "fill" in p else {})})
            tell(f"{'✅' if won else '❌'} {tag}Kalshi {'WON' if won else 'LOST'}: {profit:+,.2f}",
                 f"{label}{p['title']} ({p['count']} {p['side'].upper()} at {p['price'] * 100:.0f}¢): settled "
                 f"{m['result'].upper()}. Account {money(acct['cash'] + sum(q['cost'] for q in positions.values()))}.")


def trade(acct: dict, ideas: list[dict], settings: dict, tell, tag: str, now: float, live: bool = False, client=None) -> int:
    """Buy the best ideas within the limits; returns how many trades it made."""
    positions = acct.setdefault("positions", {})
    day = time.strftime("%Y-%m-%d", time.gmtime(now))
    if acct.get("day") != day:
        acct.update(day=day, trades_today=0)
    held_events, bought = {p["event"] for p in positions.values()}, 0
    for i in ideas:
        if acct["trades_today"] >= int(settings.get("max_trades_per_day", 10)) or bought >= int(settings.get("max_trades_per_check", 3)):
            break
        if i["event"] in held_events:
            continue
        budget = min(float(settings.get("max_per_trade", 5)), acct["cash"])
        if i["kind"] == "arbitrage":
            count = min(i["count"], int(budget // i["cost"]))
            legs = list(zip(i["legs"], i["prices"]))
        else:
            count = min(int(i["size"]), int(budget // (i["price"] + fee(i["price"]))))
            legs = [(i["ticker"], i["price"])]
        if count < 1:
            continue
        spent = 0.0
        for ticker, price in legs:
            if live:
                order = client.buy(ticker, i["side"], count, price)
                filled = int(order.get("fill_count") or order.get("filled_count") or 0)
                if filled < 1:
                    continue
            else:
                filled = count
            cost = filled * price + fee(price, filled)
            spent += cost
            positions[ticker] = {"event": i["event"], "side": i["side"], "count": filled, "price": price, "cost": cost,
                                 "kind": i["kind"], "fair": i.get("fair"), "opened": now,
                                 "title": i["title"] if i["kind"] == "weather" else f"{i['title']} ({ticker.split('-')[-1]})"}
        if live:
            client.cancel_resting()
        if spent <= 0:
            continue
        acct["cash"] -= spent
        acct["trades_today"] += 1
        bought += 1
        held_events.add(i["event"])
        if i["kind"] == "arbitrage":
            tell(f"🔁 {tag}Kalshi arbitrage: {money(spent)} for a sure {money(count * i['payout'])}",
                 f"{i['title']}: bought {count} {i['side'].upper()} on all {len(legs)} brackets. Whatever happens it pays "
                 f"{money(count * i['payout'])} (profit about {money(count * i['payout'] - spent)} after fees).")
        else:
            tell(f"🎯 {tag}Kalshi: bought {count} {i['side'].upper()} at {i['price'] * 100:.0f}¢ ({money(spent)})",
                 f"{i['title']}. The bot thinks {i['side'].upper()} has a {i['fair']:.0%} chance ({i['why']}); "
                 f"the market says {i['price']:.0%}. Pays {money(count)} if right.")
    return bought


def _ts(iso) -> float:
    """An ISO time like 2026-11-12T13:22:00.817325Z as unix seconds (0 if unreadable: counts as before)."""
    try:
        return datetime.fromisoformat(str(iso).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def maker_fee(price: float, count: int = 1, rate: float = 0.0175) -> float:
    """Kalshi's fee for a resting (maker) order on the series that charge one, rounded up to the cent."""
    return math.ceil(rate * count * price * (1 - price) * 100 - 1e-9) / 100


def maker_step(acct: dict, views: list[tuple[dict, dict]], rules: dict, settings: dict, tell, now: float,
               trades_of=None) -> int:
    """Practice maker bids: a resting bid at the best bid on tomorrow's favorite YES bracket (bid in min-max, spread at
    most max_spread), re-priced each check. It counts as FILLED only if someone traded that market BELOW our price
    since the bid was placed (so the queue at our price was used up), at our price, paying the maker fee to be safe.
    Bids end when the measurement day starts: a trade after that never fills them (a real bid would have been
    cancelled; until Nov 12 such trades counted, 5 of M's first 41 fills). Returns how many bids filled."""
    trades_of = trades_of or (lambda t, since: kget("/markets/trades", {"ticker": t, "min_ts": int(since), "limit": 1000})
                              .get("trades", []))
    resting, positions = acct.setdefault("resting", {}), acct.setdefault("positions", {})
    tomorrow = {e["event_ticker"]: e for e, v in views if v.get("tomorrow")}
    starts = {e["event_ticker"]: v.get("start") for e, v in views if v.get("tomorrow")}
    filled = 0
    for ticker, b in list(resting.items()):
        try:
            prints = trades_of(ticker, b["placed"])
        except Exception as e:
            log.warning("maker check %s: %s", ticker, e)
            continue
        until = b.get("until")
        if until is not None:                            # only trades before the measurement day started
            prints = [t for t in prints if _ts(t.get("created_time")) < until]
        if any(_f(t.get("yes_price_dollars")) < b["price"] for t in prints):
            count = int(min(float(settings.get("max_per_trade", 5)), acct["cash"]) // (b["price"] * 1.02))
            if count >= 1:
                cost = count * b["price"] + maker_fee(b["price"], count)
                acct["cash"] -= cost
                positions[ticker] = {"event": b["event"], "side": "yes", "count": count, "price": b["price"], "cost": cost,
                                     "kind": "weather", "fair": None, "opened": now, "title": b["title"]}
                filled += 1
                tell(f"🎯 PRACTICE Kalshi maker bid filled: {count} YES at {b['price'] * 100:.0f}¢", b["title"])
            resting.pop(ticker)
        elif b["event"] not in tomorrow or (until is not None and now >= until):
            resting.pop(ticker)                          # the measurement day began: cancel
    held = {p["event"] for p in positions.values()} | {b["event"] for b in resting.values()}
    for et, e in tomorrow.items():
        best = None
        for m in e.get("markets") or []:
            bid, ask = _f(m.get("yes_bid_dollars")), _f(m.get("yes_ask_dollars"))
            if 0 < bid < ask < 1 and bid >= 0.5 and ask - bid <= float(rules.get("max_spread", 0.20)) and \
                    float(rules.get("min_bid", 0.60)) <= bid <= float(rules.get("max_bid", 0.95)):
                best = (bid, m)
        if not best:
            continue
        bid, m = best
        title = f"{e.get('title', '').replace('?', '')}: {m.get('yes_sub_title')}"
        if et in held:
            r = resting.get(m["ticker"])
            if r and r["price"] != bid:                  # re-price to the new best bid
                resting[m["ticker"]] = {**r, "price": bid, "placed": now}
            continue
        if acct["cash"] >= bid * 1.02:
            resting[m["ticker"]] = {"event": et, "price": bid, "placed": now, "title": title, "until": starts.get(et)}
    return filled


def marks(acct: dict, cache: dict) -> list[dict]:
    """Each open bet with what it would sell for right now (the best bid for its side, after the selling fee)."""
    out = []
    for ticker, p in (acct.get("positions") or {}).items():
        m = cache.get(ticker)
        if not m:
            continue                                     # couldn't read its market this time
        bid = _f(m.get(f"{p['side']}_bid_dollars"))
        now = p["count"] * bid - fee(bid, p["count"]) if bid > 0 else 0.0
        out.append({"title": p["title"], "side": p["side"], "price": p["price"], "bid": bid, "cost": p["cost"], "now": now,
                    "change": now / p["cost"] - 1 if p["cost"] else 0.0})
    return sorted(out, key=lambda x: -x["change"])


def scoreboard(state: dict, strats: dict) -> tuple[str, str]:
    """Each strategy's record: settled trades, wins, profit, and open bets."""
    lines, best = [], None
    for k, v in strats.items():
        acct = state if k == "A" else state.get("variants", {}).get(k, {})
        res = acct.get("results", [])
        start = acct.get("start", 100.0)
        value = acct.get("cash", start) + sum(p["cost"] for p in acct.get("positions", {}).values())
        wins = sum(r["won"] for r in res)
        lines.append(f"{k}. {v['label']}: {len(res)} settled, {wins}-{len(res) - wins}, "
                     f"{sum(r['profit'] for r in res):+,.2f} | {len(acct.get('positions', {}))} open | account {money(value)}")
        if res and (best is None or value > best[1]):
            best = (f"{k}. {v['label']}", value)
    return ("📊 Kalshi scoreboard" + (f": {best[0]} leads" if best else ""),
            "Practice accounts, $100 each, same markets, different rules:\n" + "\n".join(lines))


def step(settings: dict, tell=print, now: float | None = None, events: list[dict] | None = None, client=None) -> str:
    """One check: settle finished trades, then let every strategy look for trades with its own account. The main
    strategy (A) pings your phone; the others trade quietly and show up in the Thursday scoreboard."""
    now = now or time.time()
    mode = settings.get("mode", "practice")
    if mode not in ("practice", "live"):
        return "Off."
    live = mode == "live"
    tag = "" if live else "PRACTICE "
    path = Path(f"kalshi_state_{mode}.json")
    state = json.loads(path.read_text()) if path.exists() else {}
    if live and client is None:
        client = Kalshi.from_env()
        if client is None:
            return "No Kalshi API key yet (KALSHI_KEY_ID and KALSHI_PRIVATE_KEY secrets)."
    cash0 = float(settings.get("practice_cash", 100))
    if state.get("lineup") != LINEUP:              # new strategy lineup: fresh practice accounts (real money is kept)
        state["variants"] = {}
        if not live:
            for key in ("cash", "start", "positions", "results", "day", "trades_today", "report_day"):
                state.pop(key, None)
        state["lineup"] = LINEUP
    if "cash" not in state:
        state["cash"] = client.balance() if live else cash0
        state["start"] = state["cash"]
    strats = strategies(settings)
    if state.get("announced") != LINEUP:          # first run, or a new lineup: say what it does
        state["announced"] = LINEUP
        main = strats["A"]
        tell(f"{tag}Kalshi bot connected", f"{'Account' if live else 'Pretend account'}: {money(state['cash'])}, up to "
             f"{money(float(settings.get('max_per_trade', 5)))} a trade. Main strategy (pings you): A. {main['label']}"
             + (" (YES on tomorrow's favorite bracket when it costs "
                f"{float(main['rules'].get('min_price', 0.6)) * 100:.0f}-{float(main['rules'].get('max_price', 0.8)) * 100:.0f}¢: "
                f"in the backtest they won {float(main['rules'].get('hit_rate', 0.75)):.0%})" if main["rules"].get("pick") == "favorite" else "")
             + ", plus sure-profit arbitrage. Practicing quietly with their own accounts: "
             + ", ".join(f"{key}. {v['label']}" for key, v in strats.items() if key != "A") + ". Scoreboard on Thursdays.")
    quiet = lambda t, m: log.warning("KALSHI (quiet) %s: %s", t, m)
    try:
        cache: dict = {}
        settle(state, tell, tag, now, cache)
        for k in strats:
            if k != "A":
                acct = state.setdefault("variants", {}).setdefault(k, {"cash": cash0, "start": cash0, "positions": {}})
                settle(acct, quiet, "PRACTICE ", now, cache, f"[{k}] ")
        scan_all = events is None                         # a real check (tests hand it their own events)
        if events is None:
            events = weather_events(state, now)
        nowdt = datetime.fromtimestamp(now, timezone.utc)
        try:
            grade_forecasts(state, nowdt)
        except Exception as e:
            log.warning("grading failed: %s", e)
        views = weather_views(events, nowdt, state)
        extra: dict[str, list[dict]] = {}                 # other markets' ideas, gathered once for the strategies using them
        if scan_all and any(v["rules"].get("family") == "arb" for v in strats.values()):
            try:
                extra["arb"] = arb_scan(state, now, settings, float(settings.get("arb_scan_seconds", 60)))
            except Exception as e:
                log.warning("arbitrage scan failed: %s", e)
        bought, summary = 0, []
        for k, v in strats.items():
            fam = v["rules"].get("family")
            if v["rules"].get("maker"):
                acct = state["variants"][k]
                try:
                    n = maker_step(acct, views, v["rules"], settings, lambda t, m, k=k: quiet(f"[{k}] {t}", m), now,
                                   None if scan_all else (lambda t, since: []))
                except Exception as e:
                    log.warning("maker bids failed: %s", e)
                    n = 0
                summary.append(f"{k}:{n}")
                continue
            ideas = extra.get(fam, []) if fam else ideas_from_views(views, v["rules"], now)
            if k == "A":
                ideas = arb_ideas(events, settings) + ideas
                bought = trade(state, ideas, settings, tell, tag, now, live, client)
            else:
                n = trade(state["variants"][k], ideas, settings, lambda t, m, k=k: quiet(f"[{k}] {t}", m), "PRACTICE ", now)
                summary.append(f"{k}:{n}")
        try:                                              # the $1,000 accounts: same ideas, real order-book fills
            from .kalshi_big import big_step

            big_step(settings, views, strats, cache, now, quiet, None if scan_all else (lambda t: {}), tell=tell)
        except Exception as e:
            log.warning("$1,000 accounts failed: %s", e)
        real_line = None
        try:                                              # REAL money, only if kalshi.yaml `real: enabled: true`
            from .kalshi_real import real_step

            real_line = real_step(settings, views, strats, cache, now, tell)
        except Exception as e:
            log.warning("REAL Kalshi failed: %s", e)
        try:                                              # yesterday's results, once each morning
            from .kalshi_report import morning

            morning(settings, now, tell)
        except Exception as e:
            log.warning("morning report failed: %s", e)
        due = None
        try:
            from .solbot import report_due
            due = report_due(now, settings.get("report_at", "15:00"), settings.get("timezone", "America/Chicago"),
                             state.get("report_day"), settings.get("report_days", ["Thursday"]))
        except Exception as e:
            log.warning("report check failed: %s", e)
        if due:
            state["report_day"] = due
            tell(*scoreboard(state, strats))
        held = sum(p["cost"] for p in state.get("positions", {}).values())
        open_now = marks(state, cache)
        for x in open_now:
            log.warning("open bet: %s %s at %.0fc, bid now %.0fc: $%.2f -> $%.2f if sold now (%+.0f%%)", x["title"],
                        x["side"].upper(), x["price"] * 100, x["bid"] * 100, x["cost"], x["now"], x["change"] * 100)
        worth = sum(x["now"] for x in open_now)
        mc = state.get("models", {})
        with_models = sum(1 for v in mc.values() if (v.get("data") or {}).get("daily"))
        graded = sum(len(v.get("d1", [])) + len(v.get("d0", [])) for v in state.get("calib", {}).values())
        return ((real_line + " " if real_line else "") + f"{tag}Kalshi: cash {money(state['cash'])}, {len(state.get('positions', {}))} open ({money(held)}"
                + (f", worth {money(worth)} if sold now" if open_now else "") + "), "
                f"bought {bought}; other strategies bought {' '.join(summary)}. Weather models for {with_models}/{len(mc)} "
                f"cities; {graded} forecasts graded so far.")
    finally:
        state["results"] = state.get("results", [])[-500:]
        for v in state.get("variants", {}).values():
            v["results"] = v.get("results", [])[-500:]
        save_json(path, state)


def status_text(settings: dict) -> str:
    """Every strategy's record from the saved practice accounts (reads only): the scoreboard, then one RESULT line per
    settled trade and one OPEN line per open bet (JSON), for the breakdowns."""
    path = Path(f"kalshi_state_{settings.get('mode', 'practice')}.json")
    if not path.exists():
        return "No saved Kalshi accounts yet."
    state = json.loads(path.read_text())
    strats = strategies(settings)
    lines = ["\n".join(scoreboard(state, strats))]
    for key in strats:
        acct = state if key == "A" else state.get("variants", {}).get(key, {})
        lines += ["RESULT " + json.dumps({"strategy": key, **r}, default=str) for r in acct.get("results", [])]
        lines += ["OPEN " + json.dumps({"strategy": key, "ticker": t, **p}, default=str)
                  for t, p in (acct.get("positions") or {}).items()]
    try:
        from .kalshi_big import status_rows

        lines += status_rows(settings)
    except Exception as e:
        lines.append(f"($1,000 accounts unreadable: {e})")
    try:
        from .kalshi_real import status_rows as real_rows

        lines += real_rows()
    except Exception as e:
        lines.append(f"(REAL Kalshi unreadable: {e})")
    graded = {st: {h: v for h, v in c.items()} for st, c in (state.get("calib") or {}).items()}
    lines.append("GRADED " + json.dumps(graded))
    return "\n".join(lines)


def run_loop(settings_path: str = "kalshi.yaml", minutes: float = 60, every: float = 10, sleep=time.sleep, clock=time.time):
    """A check every `every` minutes for `minutes`: one long GitHub job instead of a 10-minute schedule (GitHub skips
    scheduled runs when it's busy; from Nov 29 it ran this bot only 1-5 times a day). kalshi.yaml is re-read at every
    check, so a change (like turning real money off) applies at the next one; a failed check doesn't end the loop."""
    end = clock() + minutes * 60
    n = 0
    while True:
        t0 = clock()
        try:
            run(settings_path)
            n += 1
        except Exception as e:
            log.warning("Kalshi check failed (the next one runs on time): %s", e)
        nxt = t0 + every * 60
        if nxt >= end:
            return n
        sleep(max(0.0, nxt - clock()))


def run(settings_path: str = "kalshi.yaml"):
    from .signals import alert_target, notify

    def tell(title, msg):
        log.warning("KALSHI %s: %s", title, msg)
        target = alert_target()
        if target:
            notify(target, title, msg, buy="LOST" not in title)

    print(time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime()), step(load_settings(settings_path), tell), flush=True)
