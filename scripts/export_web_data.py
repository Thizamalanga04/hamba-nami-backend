"""Run the real planner for a set of demo trips and write web/data.json for the front end.
Usage: python scripts/export_web_data.py data/regions/durban-south-demo.json web/data.json
Re-run whenever the region pack changes. Nothing here is invented: every journey comes from engine.plan_journey."""
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from hamba_nami import db, loader, engine
from hamba_nami.geo import project_to_polyline

pack_path, out_path = sys.argv[1], sys.argv[2]
P = json.load(open(pack_path))
c = db.connect(":memory:"); loader.load_pack(c, P)
g = engine.RegionGraph(c, P["region"]["id"]); S = g.stops

def off_road(route_id, frac, east_m, north_m):
    """A point `frac` of the way along a route's straight line, shifted by metres (to mimic a home off the road)."""
    r = next(x for x in P["routes"] if x["id"] == route_id)
    a, b = S[r["stops"][0]["stop_id"] if isinstance(r["stops"][0], dict) else r["stops"][0]], S[r["stops"][1]["stop_id"] if isinstance(r["stops"][1], dict) else r["stops"][1]]
    lat, lon = a.lat + (b.lat - a.lat) * frac, a.lon + (b.lon - a.lon) * frac
    return (lat + north_m / 111_000, lon + east_m / 96_000)

origins = {
    "home-yp": ("Home \u00b7 Yellowwood", off_road("yp-mtc", 0.55, -260, 120)),
    "home-wl": ("Home \u00b7 Woodlands", off_road("wl-cbd", 0.12, 220, -160)),
    "yellowwood": ("Yellowwood Park Rank", (S["yellowwood"].lat, S["yellowwood"].lon)),
    "woodhaven": ("Woodhaven Rank", (S["woodhaven"].lat, S["woodhaven"].lon)),
    "montclair": ("Montclair Rank", (S["montclair"].lat, S["montclair"].lon)),
    "woodlands": ("Woodlands Rank", (S["woodlands"].lat, S["woodlands"].lon)),
    "cbd-rank": ("Durban CBD Rank", (S["cbd-rank"].lat, S["cbd-rank"].lon)),
}
dests = {k: (S[k].name, (S[k].lat, S[k].lon)) for k in ["cbd-rank", "montclair", "woodlands", "woodhaven", "yellowwood"]}
P1 = lambda p: {"id": p.get("id"), "lat": round(p["lat"], 6), "lon": round(p["lon"], 6), "name": p["name"], "kind": p.get("kind")}

def slim(j):
    legs = []
    for l in j["legs"]:
        if l["type"] == "walk":
            legs.append({"t": "walk", "m": l["metres"], "min": round(l["minutes"]), "geom": l["geometry"], "to": P1(l["to"])})
        else:
            legs.append({"t": "ride", "route": l["route_id"], "toward": l["toward"], "min": round(l["minutes"]), "wait": round(l["wait_minutes"]),
                         "stops": len(l["via_stops"]) + 1, "geom": l["geometry"], "board": P1(l["board"]), "alight": P1(l["alight"])})
    s = j["summary"]
    return {"total": round(s["total_minutes"]), "changes": s["transfers"], "legs": legs}

out = {"region": P["region"], "stops": [{"id": s.id, "name": s.name, "kind": s.kind, "lat": s.lat, "lon": s.lon, "transfer": s.id in g.transfer_ids} for s in S.values()],
       "routes": [{"id": r["id"], "name": r["name"], "coords": g.geo[r["id"]].coords} for r in P["routes"]],
       "origins": {k: {"label": v[0], "lat": v[1][0], "lon": v[1][1]} for k, v in origins.items()},
       "dests": {k: {"label": v[0], "lat": v[1][0], "lon": v[1][1]} for k, v in dests.items()}, "plans": {}}
for ok, (_, op) in origins.items():
    for dk, (_, dp) in dests.items():
        try:
            js = engine.plan_journey(g, op, dest_stop_id=dk, max_alternatives=3)
        except Exception:
            continue
        if js: out["plans"][f"{ok}|{dk}"] = [slim(j) for j in js]
Path(out_path).write_text(json.dumps(out, separators=(",", ":")))
print("wrote", out_path, len(out["plans"]), "trips")
