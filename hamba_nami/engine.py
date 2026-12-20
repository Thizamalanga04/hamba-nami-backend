"""Journey planner v2 for minibus-taxi networks (Waze-style: directions, not prices).

Rules this engine follows (all from the product owner):
1. No door-to-door pickup. We show the NEAREST ROAD THE TAXI DRIVES (a point on the
   route line), because taxis can be flagged down anywhere along it.
2. You change taxis only at TRANSFER POINTS: stops where 2+ routes meet (or where
   another route has a stop within walking distance).
3. The best journey is "primary"; other ways to get there are "alternative" (drawn faint).
4. Fares stay in the data but are hidden unless asked for (include_fares=True).
5. Ranking = time and number of changes. No made-up probabilities. A learned
   popularity nudge (see learning.py) is only applied once there is real usage data.

How it works (analogy): the route line is a train track. You may step onto it at any
point near you; you may only change trains at interchange stations.
"""
from __future__ import annotations

import heapq
import json
import sqlite3
from dataclasses import dataclass, field
from datetime import date
from typing import Optional

from .geo import (haversine_m, point_at, polyline_cum, project_to_polyline,
                  slice_polyline)

DEFAULTS = {
    "avg_speed_kmh": 25.0,          # PLACEHOLDER until timed in the field
    "ride_detour_factor": 1.25,     # applied only to straight-line (unsurveyed) shapes
    "walk_kmh": 4.5,
    "walk_detour_factor": 1.3,
    "wait_rank_min": 8.0,           # PLACEHOLDER
    "wait_stop_min": 5.0,           # PLACEHOLDER (roadside hailing)
    "transfer_penalty_min": 3.0,
    "fare_weight_min_per_zar": 0.0,  # fares do not influence routing for now
    "max_access_walk_m": 1500.0,
    "hard_access_limit_m": 5000.0,
    "transfer_walk_m": 400.0,
    "snap_to_stop_m": 25.0,         # a road point this close to a stop IS the stop
    "max_access_routes": 6,
    "stale_after_days": 180,
    "popularity_max_nudge": 0.10,   # learned usage can move a journey's score by at most 10%
}


class NoServiceNear(Exception):
    """No route line close enough to the given point."""


class NoJourneyFound(Exception):
    """Points are covered, but the network does not connect them."""


@dataclass(frozen=True)
class Stop:
    id: str
    name: str
    kind: str                     # 'rank' | 'stop' | 'road' (virtual roadside point)
    lat: float
    lon: float


@dataclass(frozen=True)
class Route:
    id: str
    name: str
    association: Optional[str]
    fare_zar: Optional[float]
    last_verified: Optional[str]
    hand_signal: Optional[str]
    oneway: bool
    avg_speed_kmh: Optional[float]
    stops: tuple[str, ...]


@dataclass
class RouteGeo:
    coords: list[list[float]]
    cum: list[float]
    source: str
    stop_pos: dict[str, float]          # stop id -> metres along the line

    @property
    def length(self) -> float:
        return self.cum[-1]


@dataclass
class Line:
    """One direction of one route as seen by ONE query (may include virtual road points)."""
    route: Route
    direction: int
    ids: tuple[str, ...]
    pos: tuple[float, ...]              # metres along the route line, in travel order
    index: dict[str, int] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.index = {s: i for i, s in enumerate(self.ids)}


class RegionGraph:
    def __init__(self, conn: sqlite3.Connection, region_id: str):
        r = conn.execute("SELECT * FROM regions WHERE id = ?", (region_id,)).fetchone()
        if r is None:
            raise KeyError(region_id)
        self.region_id = region_id
        self.name = r["name"]
        self.data_status = r["data_status"]
        self.bbox = (r["min_lon"], r["min_lat"], r["max_lon"], r["max_lat"])
        self.p = {**DEFAULTS, **json.loads(r["defaults_json"])}

        self.stops: dict[str, Stop] = {
            row["id"]: Stop(row["id"], row["name"], row["kind"], row["lat"], row["lon"])
            for row in conn.execute("SELECT * FROM stops WHERE region_id = ?", (region_id,))
        }
        seqs: dict[str, list[str]] = {}
        for row in conn.execute(
            "SELECT route_id, stop_id FROM route_stops WHERE region_id = ? ORDER BY route_id, seq",
            (region_id,),
        ):
            seqs.setdefault(row["route_id"], []).append(row["stop_id"])

        self.routes: dict[str, Route] = {}
        self.geo: dict[str, RouteGeo] = {}
        self.sources: dict[str, str] = {}
        self.quality: list[str] = []
        for row in conn.execute("SELECT * FROM routes WHERE region_id = ?", (region_id,)):
            route = Route(row["id"], row["name"], row["association"], row["fare_zar"],
                          row["last_verified"], row["hand_signal"], bool(row["oneway"]),
                          row["avg_speed_kmh"], tuple(seqs[row["id"]]))
            self.routes[route.id] = route
            self.sources[route.id] = row["source"]
            coords = json.loads(row["shape_json"])
            cum = polyline_cum(coords)
            pos: dict[str, float] = {}
            prev = 0.0
            for sid in route.stops:
                s = self.stops[sid]
                off, along, _, _ = project_to_polyline(s.lat, s.lon, coords, cum)
                if off > 150:
                    self.quality.append(f"{route.id}: stop {sid} is {off:.0f} m from the route line")
                prev = max(prev, along)          # stops must run in order along the line
                pos[sid] = prev
            self.geo[route.id] = RouteGeo(coords, cum, row["shape_source"], pos)

        # which routes serve each stop, and which stops are transfer points
        self.routes_at: dict[str, set[str]] = {sid: set() for sid in self.stops}
        for route in self.routes.values():
            for sid in route.stops:
                self.routes_at[sid].add(route.id)

        self._grid: dict[tuple[int, int], list[str]] = {}
        for s in self.stops.values():
            self._grid.setdefault(self._cell(s.lat, s.lon), []).append(s.id)

        self.transfer_ids: set[str] = set()
        for sid, rs in self.routes_at.items():
            if not rs:
                continue
            if len(rs) >= 2:
                self.transfer_ids.add(sid)
                continue
            st = self.stops[sid]
            for other, _ in self.nearby(st.lat, st.lon, self.p["transfer_walk_m"]):
                if other.id != sid and (self.routes_at[other.id] - rs):
                    self.transfer_ids.add(sid)
                    break

    # ---- spatial helpers -------------------------------------------------
    @staticmethod
    def _cell(lat: float, lon: float) -> tuple[int, int]:
        return (int(lat // 0.005), int(lon // 0.005))   # ~550 m cells

    def nearby(self, lat: float, lon: float, radius_m: float, limit: int = 50) -> list[tuple[Stop, float]]:
        reach = int(radius_m // 500) + 1
        cy, cx = self._cell(lat, lon)
        found = []
        for dy in range(-reach, reach + 1):
            for dx in range(-reach, reach + 1):
                for sid in self._grid.get((cy + dy, cx + dx), ()):
                    s = self.stops[sid]
                    d = haversine_m(lat, lon, s.lat, s.lon)
                    if d <= radius_m:
                        found.append((s, d))
        found.sort(key=lambda t: t[1])
        return found[:limit]

    def nearest_roads(self, lat: float, lon: float, radius_m: float, limit: int) -> list[dict]:
        """Closest point on each route line (the road taxis drive), nearest first."""
        out = []
        for rid, g in self.geo.items():
            d, along, plat, plon = project_to_polyline(lat, lon, g.coords, g.cum)
            if d <= radius_m:
                out.append({"route_id": rid, "route_name": self.routes[rid].name, "distance_m": round(d),
                            "along_m": along, "lat": plat, "lon": plon})
        out.sort(key=lambda r: r["distance_m"])
        return out[:limit]

    # ---- cost helpers ----------------------------------------------------
    def walk_min(self, metres: float) -> float:
        return metres * self.p["walk_detour_factor"] / (self.p["walk_kmh"] * 1000 / 60)

    def ride_min(self, metres: float, route: Route) -> float:
        factor = 1.0 if self.geo[route.id].source == "surveyed" else self.p["ride_detour_factor"]
        speed = route.avg_speed_kmh or self.p["avg_speed_kmh"]
        return metres * factor / (speed * 1000 / 60)


# ---------------------------------------------------------------------------
# Per-query network: real stops + virtual "roadside" points for this origin/destination
# ---------------------------------------------------------------------------
@dataclass
class Net:
    stops: dict[str, Stop]
    lines: list[Line]
    lines_at: dict[str, list[int]]
    pos: dict[tuple[str, str], float]    # (route_id, point id) -> metres along route


def _road_points(g: RegionGraph, lat: float, lon: float, tag: str, radius: float) -> list[dict]:
    pts = g.nearest_roads(lat, lon, radius, g.p["max_access_routes"])
    if not pts:
        pts = g.nearest_roads(lat, lon, g.p["hard_access_limit_m"], 3)
    out = []
    for k, p in enumerate(pts):
        rg = g.geo[p["route_id"]]
        near = min(rg.stop_pos.items(), key=lambda kv: abs(kv[1] - p["along_m"]))
        if abs(near[1] - p["along_m"]) <= g.p["snap_to_stop_m"]:
            pid = near[0]                                   # close enough: it IS that stop
        else:
            pid = f"@{tag}{k}:{p['route_id']}"
        out.append({**p, "id": pid})
    return out


def _build_net(g: RegionGraph, virtual: list[dict]) -> Net:
    stops = dict(g.stops)
    pos: dict[tuple[str, str], float] = {}
    extra: dict[str, list[dict]] = {}
    for v in virtual:
        if v["id"].startswith("@"):
            stops[v["id"]] = Stop(v["id"], "Roadside", "road", v["lat"], v["lon"])
            extra.setdefault(v["route_id"], []).append(v)
    lines: list[Line] = []
    lines_at: dict[str, list[int]] = {}
    for route in g.routes.values():
        rg = g.geo[route.id]
        items = [(rg.stop_pos[s], 0, s) for s in route.stops]
        items += [(v["along_m"], 1, v["id"]) for v in extra.get(route.id, [])]
        items.sort()
        for p_, _, i in items:
            pos[(route.id, i)] = p_
        dirs = [(+1, items)]
        if not route.oneway:
            dirs.append((-1, items[::-1]))
        for d, seq in dirs:
            li = len(lines)
            lines.append(Line(route, d, tuple(i for _, _, i in seq), tuple(p for p, _, _ in seq)))
            for i in [x for _, _, x in seq][:-1]:
                lines_at.setdefault(i, []).append(li)
    return Net(stops, lines, lines_at, pos)


FOOT = -1


def _search(g: RegionGraph, net: Net, access: dict[str, float], egress: dict[str, float],
            banned_routes: frozenset[str], banned_changes: frozenset[str]):
    """Dijkstra over states (point_id, line_index_or_FOOT, has_ridden)."""
    heap: list[tuple[float, int, tuple]] = []
    best: dict[tuple, float] = {}
    parents: dict[tuple, tuple[tuple, dict]] = {}
    tie = 0

    def push(cost: float, state: tuple, prev: tuple, action: dict) -> None:
        nonlocal tie
        if cost < best.get(state, float("inf")) - 1e-9:
            best[state] = cost
            parents[state] = (prev, action)
            tie += 1
            heapq.heappush(heap, (cost, tie, state))

    for sid, mins in access.items():
        push(mins, (sid, FOOT, False), ("ORIGIN",), {"type": "access", "to": sid, "min": mins})

    END = ("END", FOOT, False)
    while heap:
        cost, _, state = heapq.heappop(heap)
        if cost > best.get(state, float("inf")) + 1e-9:
            continue
        if state == END:
            return parents, END
        sid, li, rode = state
        stop = net.stops[sid]

        if li == FOOT:
            if sid in egress:
                push(cost + egress[sid], END, state, {"type": "egress", "from": sid, "min": egress[sid]})
            is_change = rode and sid in g.transfer_ids and sid not in banned_changes
            if is_change:       # walk between nearby interchange stops (e.g. two ranks side by side)
                for other, dist in g.nearby(stop.lat, stop.lon, g.p["transfer_walk_m"]):
                    if other.id != sid and other.id in g.transfer_ids and other.id not in banned_changes:
                        m = g.walk_min(dist)
                        push(cost + m, (other.id, FOOT, True), state,
                             {"type": "walk", "from": sid, "to": other.id, "m": dist, "min": m})
            if (not rode and sid in access) or is_change:
                for lidx in net.lines_at.get(sid, ()):
                    line = net.lines[lidx]
                    if line.route.id in banned_routes:
                        continue
                    wait = g.p["wait_rank_min"] if stop.kind == "rank" else g.p["wait_stop_min"]
                    extra = g.p["transfer_penalty_min"] if rode else 0.0
                    push(cost + wait + extra, (sid, lidx, rode), state,
                         {"type": "board", "line": lidx, "stop": sid, "wait": wait})
        else:
            line = net.lines[li]
            i = line.index[sid]
            if i + 1 < len(line.ids):
                nxt = line.ids[i + 1]
                m = g.ride_min(abs(line.pos[i + 1] - line.pos[i]), line.route)
                push(cost + m, (nxt, li, True), state,
                     {"type": "ride", "line": li, "from": sid, "to": nxt, "min": m})
            can_alight = sid in egress or (sid in g.transfer_ids and sid not in banned_changes)
            if can_alight:
                push(cost, (sid, FOOT, True), state, {"type": "alight", "line": li, "stop": sid})
    return None


# ---------------------------------------------------------------------------
# Building the answer
# ---------------------------------------------------------------------------
def _pt(net: Net, pid: str, g: RegionGraph) -> dict:
    s = net.stops[pid]
    return {"id": s.id if not pid.startswith("@") else None, "name": s.name, "kind": s.kind,
            "lat": s.lat, "lon": s.lon, "is_transfer": pid in g.transfer_ids}


def _stop_dict(s: Stop) -> dict:          # used by the API for real stops
    return {"id": s.id, "name": s.name, "kind": s.kind, "lat": s.lat, "lon": s.lon}


def _build_journey(g: RegionGraph, net: Net, parents, end, origin, dest_point) -> dict:
    actions: list[dict] = []
    state = end
    while state in parents:
        prev, action = parents[state]
        actions.append(action)
        state = prev
    actions.reverse()

    legs: list[dict] = []
    cur: dict | None = None
    for a in actions:
        t = a["type"]
        if t == "access":
            p = _pt(net, a["to"], g)
            legs.append(_walk_leg(origin, (p["lat"], p["lon"]), p, "get-to-the-road", g))
        elif t == "walk":
            p = _pt(net, a["to"], g)
            s = net.stops[a["from"]]
            legs.append(_walk_leg((s.lat, s.lon), (p["lat"], p["lon"]), p, "change-taxi", g))
        elif t == "board":
            line = net.lines[a["line"]]
            cur = {"type": "ride", "route_id": line.route.id, "route_name": line.route.name,
                   "association": line.route.association, "hand_signal": line.route.hand_signal,
                   "toward": g.stops[next(i for i in reversed(line.ids) if i in g.stops)].name,
                   "board": _pt(net, a["stop"], g), "wait_minutes": a["wait"],
                   "via_stops": [], "minutes": 0.0, "_line": line, "_b": a["stop"]}
        elif t == "ride":
            cur["minutes"] += a["min"]
            if a["to"] in g.stops:
                cur["via_stops"].append(_pt(net, a["to"], g))
        elif t == "alight":
            line = cur.pop("_line")
            b = cur.pop("_b")
            cur["alight"] = _pt(net, a["stop"], g)
            if cur["via_stops"] and cur["via_stops"][-1]["id"] == cur["alight"]["id"]:
                cur["via_stops"].pop()
            rid = line.route.id
            rg = g.geo[rid]
            d0, d1 = net.pos[(rid, b)], net.pos[(rid, a["stop"])]
            cur["geometry"] = slice_polyline(rg.coords, rg.cum, d0, d1)
            cur["metres"] = round(abs(d1 - d0))
            cur["_route"] = line.route
            cur["_full"] = (d0, d1, line.direction)
            legs.append(cur)
            cur = None
        elif t == "egress":
            if dest_point is not None:
                s = net.stops[a["from"]]
                d = haversine_m(s.lat, s.lon, dest_point[0], dest_point[1])
                if d > 30:
                    legs.append({"type": "walk", "purpose": "to-destination", "metres": round(d),
                                 "minutes": a["min"], "approximate": True,
                                 "from": {"lat": s.lat, "lon": s.lon},
                                 "to": {"name": "your destination", "kind": "destination",
                                        "lat": dest_point[0], "lon": dest_point[1]},
                                 "geometry": [[s.lon, s.lat], [dest_point[1], dest_point[0]]]})
    return _finish(g, legs)


def _walk_leg(frm, to, point, purpose, g) -> dict:
    d = haversine_m(frm[0], frm[1], to[0], to[1])
    return {"type": "walk", "purpose": purpose, "metres": round(d), "minutes": g.walk_min(d),
            "approximate": True, "from": {"lat": frm[0], "lon": frm[1]}, "to": point,
            "geometry": [[frm[1], frm[0]], [to[1], to[0]]]}


def _finish(g: RegionGraph, legs: list[dict], today: date | None = None) -> dict:
    rides = [l for l in legs if l["type"] == "ride"]
    walk_min = sum(l["minutes"] for l in legs if l["type"] == "walk")
    ride_min = sum(l["minutes"] for l in rides)
    wait_min = sum(l["wait_minutes"] for l in rides)
    transfer_min = g.p["transfer_penalty_min"] * max(0, len(rides) - 1)

    warnings: list[str] = []
    if g.data_status != "field-verified":
        warnings.append(f"DATA STATUS '{g.data_status}': routes and stops are not yet confirmed in the field. "
                        "Do not rely on them for a real trip.")
    today = today or date.today()
    for l in rides:
        lv = g.routes[l["route_id"]].last_verified
        if not lv:
            warnings.append(f"{l['route_name']}: never verified in the field.")
        elif (today - date.fromisoformat(lv)).days > g.p["stale_after_days"]:
            warnings.append(f"{l['route_name']}: last verified {(today - date.fromisoformat(lv)).days} days ago; routes change.")

    for l in legs:
        l["minutes"] = round(l["minutes"], 1)
    return {
        "summary": {"total_minutes": round(walk_min + ride_min + wait_min + transfer_min),
                    "walk_minutes": round(walk_min), "ride_minutes": round(ride_min),
                    "wait_minutes": round(wait_min), "transfers": max(0, len(rides) - 1),
                    "estimate": True},
        "legs": legs, "steps": _steps(legs), "warnings": warnings,
        "_score": walk_min + ride_min + wait_min + transfer_min,
    }


def _steps(legs: list[dict]) -> list[str]:
    """Plain-language directions, written so nobody has to ask anybody."""
    out: list[str] = []
    ride_ix = [i for i, l in enumerate(legs) if l["type"] == "ride"]
    last_ride = ride_ix[-1] if ride_ix else -1
    for i, l in enumerate(legs):
        if l["type"] == "walk":
            if l["metres"] < 30:
                continue
            if l["purpose"] == "get-to-the-road":
                nxt = legs[i + 1] if i + 1 < len(legs) else None
                what = "the road" if nxt is None else f"the {nxt['route_name']} road"
                out.append(f"Walk about {l['metres']} m to {what}.")
            elif l["purpose"] == "change-taxi":
                out.append(f"Walk about {l['metres']} m to {l['to']['name']} to change taxis.")
            else:
                out.append(f"Walk about {l['metres']} m to your destination.")
            continue
        b, a = l["board"], l["alight"]
        if b["kind"] == "rank":
            out.append(f"At {b['name']}, join the queue for the taxi going towards {l['toward']}.")
        elif b["kind"] == "road":
            out.append(f"Wait here at the roadside for a taxi going towards {l['toward']}. "
                       "Taxis on this route can stop anywhere along the road.")
        else:
            out.append(f"At {b['name']}, wait for a taxi going towards {l['toward']}.")
        if l.get("hand_signal"):
            out.append(f"Hail it with this sign: {l['hand_signal']}.")
        n = len(l["via_stops"]) + 1
        if a["kind"] == "road":
            out.append("Get off at the roadside closest to your destination.")
        elif i != last_ride:
            out.append(f"Get off at {a['name']} and change taxis here ({n} stop{'s' if n != 1 else ''} after you board).")
        else:
            out.append(f"Get off at {a['name']} ({n} stop{'s' if n != 1 else ''} after you board).")
    return out


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------
def nearest_roads(g: RegionGraph, lat: float, lon: float, radius_m: float = 1500, limit: int = 5) -> list[dict]:
    out = []
    for p in g.nearest_roads(lat, lon, radius_m, limit):
        rg = g.geo[p["route_id"]]
        ordered = sorted(g.routes[p["route_id"]].stops, key=lambda s: rg.stop_pos[s])
        before = [s for s in ordered if rg.stop_pos[s] <= p["along_m"]]
        after = [s for s in ordered if rg.stop_pos[s] > p["along_m"]]
        out.append({"route_id": p["route_id"], "route_name": p["route_name"], "distance_m": p["distance_m"],
                    "point": {"lat": p["lat"], "lon": p["lon"]},
                    "stop_before": g.stops[before[-1]].name if before else None,
                    "stop_after": g.stops[after[0]].name if after else None})
    return out


def plan_journey(g: RegionGraph, origin: tuple[float, float], *,
                 dest_stop_id: str | None = None, dest_point: tuple[float, float] | None = None,
                 max_alternatives: int = 3, include_fares: bool = False,
                 popularity: dict[str, float] | None = None) -> list[dict]:
    """Up to `max_alternatives` journeys, best first. Index 0 has role 'primary', the rest 'alternative'."""
    if (dest_stop_id is None) == (dest_point is None):
        raise ValueError("give exactly one of dest_stop_id or dest_point")

    acc = _road_points(g, origin[0], origin[1], "o", g.p["max_access_walk_m"])
    if not acc:
        raise NoServiceNear("No taxi route within 5 km of your location.")
    virtual = list(acc)
    if dest_stop_id is not None:
        if dest_stop_id not in g.stops:
            raise KeyError(dest_stop_id)
        egress = {dest_stop_id: 0.0}
    else:
        eg = _road_points(g, dest_point[0], dest_point[1], "d", g.p["max_access_walk_m"])
        if not eg:
            raise NoServiceNear("No taxi route within 5 km of your destination.")
        virtual += eg
        egress = {}
        for e in eg:
            m = g.walk_min(e["distance_m"])
            egress[e["id"]] = min(m, egress.get(e["id"], 1e9))
    access: dict[str, float] = {}
    for a in acc:
        m = g.walk_min(a["distance_m"])
        access[a["id"]] = min(m, access.get(a["id"], 1e9))

    net = _build_net(g, virtual)
    results: list[dict] = []
    seen: set[tuple] = set()
    queue: list[tuple[frozenset[str], frozenset[str]]] = [(frozenset(), frozenset())]
    tried: set = set()
    attempts = 0
    while queue and len(results) < max_alternatives + 2 and attempts < 40:
        attempts += 1
        br, bc = queue.pop(0)
        if (br, bc) in tried:
            continue
        tried.add((br, bc))
        found = _search(g, net, access, egress, br, bc)
        if not found:
            continue
        parents, end = found
        j = _build_journey(g, net, parents, end, origin, dest_point)
        rides = [l for l in j["legs"] if l["type"] == "ride"]
        sig = tuple((l["route_id"], l["alight"]["id"]) for l in rides)
        if sig and sig not in seen:
            seen.add(sig)
            j["_routes"] = [l["route_id"] for l in rides]
            results.append(j)
        for l in rides:                                 # next-best: forbid a route, or a place to change
            queue.append((br | {l["route_id"]}, bc))
        for l in rides[:-1]:
            if l["alight"]["id"]:
                queue.append((br, bc | {l["alight"]["id"]}))
    if not results:
        raise NoJourneyFound("The known taxi routes do not connect these two places yet.")

    nudge = g.p["popularity_max_nudge"]

    def key(j: dict) -> tuple:
        s = j["_score"]
        if popularity:
            share = sum(popularity.get(r, 0.0) for r in j["_routes"]) / len(j["_routes"])
            s *= 1 - nudge * min(1.0, share)
        return (round(s, 3), j["summary"]["transfers"])

    results.sort(key=key)
    results = results[:max_alternatives]
    for idx, j in enumerate(results):
        j["role"] = "primary" if idx == 0 else "alternative"
        j.pop("_score", None)
        j.pop("_routes", None)
        _tidy(g, j, include_fares)
    tags = {"fastest": min(results, key=lambda j: j["summary"]["total_minutes"]),
            "fewest-changes": min(results, key=lambda j: j["summary"]["transfers"])}
    for tag, j in tags.items():
        j.setdefault("tags", []).append(tag)
    return results


def _tidy(g: RegionGraph, j: dict, include_fares: bool) -> None:
    """Remove private working fields; add fares only if asked."""
    total = 0.0
    known = True
    for l in j["legs"]:
        if l["type"] != "ride":
            continue
        route: Route = l.pop("_route")
        d0, d1, direction = l.pop("_full")
        if include_fares:
            l["fare_zar"] = route.fare_zar
            full = g.geo[route.id].length
            l["fare_is_upper_bound"] = bool(route.fare_zar is not None and abs(d1 - d0) < full - 50)
            known &= route.fare_zar is not None
            total += route.fare_zar or 0
    if include_fares:
        j["summary"]["fare_zar_max"] = round(total, 2) if known else None


def journeys_geojson(journeys: list[dict], origin: tuple[float, float],
                     dest_point: tuple[float, float] | None = None) -> dict:
    """Layers for the map: primary = strong, alternatives = faint. The front end styles by `layer`."""
    feats: list[dict] = []

    def line(coords, props):
        feats.append({"type": "Feature", "properties": props, "geometry": {"type": "LineString", "coordinates": coords}})

    def point(lat, lon, props):
        feats.append({"type": "Feature", "properties": props, "geometry": {"type": "Point", "coordinates": [lon, lat]}})

    for idx in range(len(journeys) - 1, -1, -1):       # draw alternatives first so primary sits on top
        j = journeys[idx]
        layer = "primary" if idx == 0 else "alternative"
        strength = "strong" if idx == 0 else "faint"
        rides = [x for x in j["legs"] if x["type"] == "ride"]
        for l in j["legs"]:
            if l["type"] == "ride":
                line(l["geometry"], {"layer": layer, "strength": strength, "kind": "ride", "journey": idx,
                                     "route_id": l["route_id"], "route_name": l["route_name"]})
                if idx == 0:
                    b, a = l["board"], l["alight"]
                    is_last = l is rides[-1]
                    point(b["lat"], b["lon"], {"layer": layer, "kind": "get-on", "name": b["name"]})
                    point(a["lat"], a["lon"], {"layer": layer, "kind": "get-off" if is_last else "change-here",
                                               "name": a["name"]})
            elif idx == 0:
                line(l["geometry"], {"layer": "primary", "strength": "dashed", "kind": "walk", "journey": 0,
                                     "approximate": True})
    point(origin[0], origin[1], {"layer": "primary", "kind": "you-are-here"})
    if dest_point:
        point(dest_point[0], dest_point[1], {"layer": "primary", "kind": "destination"})
    return {"type": "FeatureCollection", "features": feats}
