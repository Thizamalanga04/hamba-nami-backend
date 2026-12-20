"""The app learns from use, by counting. No magic, no personal data.

What it learns
1. Which routes/changes commuters actually choose  -> a small "popularity" nudge to ranking
   (never shown as a percentage; only used once there is enough data to mean something).
2. Where taxis really drive  -> cells (~55 m) that many separate rides passed through.
   `drift_report` flags busy cells far from the stored route line, so the line can be corrected.

Privacy (POPIA: location is personal information)
- Only with explicit consent (the API refuses otherwise).
- No user/device id is stored. Journey origins are coarsened to ~550 m cells; GPS pings are
  reduced to ~55 m cells and counted once per ride. Timestamps are reduced to hour/weekday.
- Old rows are pruned (`prune`).

Honest limits
- Without accounts, one person could submit many fake rides. Thresholds (MIN_*) reduce the
  effect but do not remove it; add rate limits / app attestation before relying on this.
"""
from __future__ import annotations

import sqlite3
from datetime import date, datetime, timedelta, timezone

from .geo import project_to_polyline

SAST = timezone(timedelta(hours=2))        # South Africa has no daylight saving
JOURNEY_CELL = 0.005
TRACE_CELL = 0.0005
MIN_JOURNEYS_FOR_POPULARITY = 30           # below this we do not trust the counts
MIN_TRIPS_FOR_DRIFT = 10
KEEP_DAYS = 180


class ConsentRequired(ValueError):
    pass


def _now(now: datetime | None) -> datetime:
    return (now or datetime.now(SAST)).astimezone(SAST)


def record_journey_choice(conn: sqlite3.Connection, region_id: str, route_ids: list[str],
                          change_stop_ids: list[str], origin: tuple[float, float], *,
                          consent: bool, now: datetime | None = None) -> None:
    if not consent:
        raise ConsentRequired("Consent is required to record where you travel.")
    known = {r["id"] for r in conn.execute("SELECT id FROM routes WHERE region_id=?", (region_id,))}
    if not route_ids or len(route_ids) > 5 or any(r not in known for r in route_ids):
        raise ValueError("route_ids must be 1-5 routes that exist in this region")
    n = _now(now)
    cell = f"{int(origin[0] // JOURNEY_CELL)}:{int(origin[1] // JOURNEY_CELL)}"
    conn.execute("INSERT INTO usage_journeys VALUES (?,?,?,?,?,?,?)",
                 (region_id, ">".join(route_ids), ">".join(change_stop_ids[:5]), cell, n.hour, n.weekday(),
                  n.date().isoformat()))
    conn.commit()


def record_trace(conn: sqlite3.Connection, region_id: str, route_id: str, points: list[tuple[float, float]], *,
                 consent: bool, now: datetime | None = None) -> int:
    """Count the ~55 m cells one ride passed through. Each cell counts once per ride."""
    if not consent:
        raise ConsentRequired("Consent is required to record where you travel.")
    reg = conn.execute("SELECT * FROM regions WHERE id=?", (region_id,)).fetchone()
    if reg is None or conn.execute("SELECT 1 FROM routes WHERE region_id=? AND id=?", (region_id, route_id)).fetchone() is None:
        raise ValueError("unknown region or route")
    inside = [(la, lo) for la, lo in points[:200]
              if reg["min_lat"] <= la <= reg["max_lat"] and reg["min_lon"] <= lo <= reg["max_lon"]]
    cells = {(int(la // TRACE_CELL), int(lo // TRACE_CELL)) for la, lo in inside}
    if len(inside) < 3 or len(cells) < 2:
        raise ValueError("need at least 3 valid points that cover more than one spot")
    day = _now(now).date().isoformat()
    with conn:
        for cy, cx in cells:
            conn.execute(
                "INSERT INTO usage_trace_cells VALUES (?,?,?,?,1,?) ON CONFLICT(region_id,route_id,cell_lat,cell_lon) "
                "DO UPDATE SET trips = trips + 1, last_day = excluded.last_day", (region_id, route_id, cy, cx, day))
    return len(cells)


def popularity(conn: sqlite3.Connection, region_id: str) -> dict[str, float]:
    """route_id -> share (0..1) of recorded journeys that used it. Empty until there is enough data."""
    rows = conn.execute("SELECT route_sig FROM usage_journeys WHERE region_id=?", (region_id,)).fetchall()
    if len(rows) < MIN_JOURNEYS_FOR_POPULARITY:
        return {}
    counts: dict[str, int] = {}
    for r in rows:
        for rid in set(r["route_sig"].split(">")):
            counts[rid] = counts.get(rid, 0) + 1
    return {rid: c / len(rows) for rid, c in counts.items()}


def drift_report(conn: sqlite3.Connection, graph, route_id: str, *, min_trips: int = MIN_TRIPS_FOR_DRIFT,
                 off_route_m: float = 80.0) -> list[dict]:
    """Busy cells that sit far from the stored line: the taxis probably drive somewhere else."""
    rg = graph.geo[route_id]
    out = []
    for r in conn.execute("SELECT * FROM usage_trace_cells WHERE region_id=? AND route_id=? AND trips>=?",
                          (graph.region_id, route_id, min_trips)):
        lat, lon = (r["cell_lat"] + 0.5) * TRACE_CELL, (r["cell_lon"] + 0.5) * TRACE_CELL
        d, *_ = project_to_polyline(lat, lon, rg.coords, rg.cum)
        if d > off_route_m:
            out.append({"lat": round(lat, 5), "lon": round(lon, 5), "trips": r["trips"], "distance_m": round(d)})
    return sorted(out, key=lambda x: -x["trips"])


def prune(conn: sqlite3.Connection, today: date | None = None, keep_days: int = KEEP_DAYS) -> int:
    cutoff = ((today or datetime.now(SAST).date()) - timedelta(days=keep_days)).isoformat()
    with conn:
        a = conn.execute("DELETE FROM usage_journeys WHERE day < ?", (cutoff,)).rowcount
        b = conn.execute("DELETE FROM usage_trace_cells WHERE last_day < ?", (cutoff,)).rowcount
    return a + b
