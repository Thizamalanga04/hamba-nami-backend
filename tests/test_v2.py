import copy, json, random
from datetime import date, datetime
from pathlib import Path
import pytest
from fastapi.testclient import TestClient
from hamba_nami import ads, db, engine, learning, loader
from hamba_nami.api import create_app

PACK = json.loads((Path(__file__).parent.parent / "data/regions/durban-south-demo.json").read_text())
RID = PACK["region"]["id"]

@pytest.fixture()
def conn():
    c = db.connect(":memory:"); loader.load_pack(c, PACK); return c
@pytest.fixture()
def g(conn): return engine.RegionGraph(conn, RID)
@pytest.fixture()
def client(conn): return TestClient(create_app(conn))

def rides(j): return [l for l in j["legs"] if l["type"] == "ride"]

# ---- transfer points ----------------------------------------------------
def test_transfer_points_are_where_routes_meet(g):
    assert {"montclair", "stop-b", "stop-c", "cbd-rank", "woodlands"} <= g.transfer_ids
    assert "stop-a" not in g.transfer_ids and "yellowwood" not in g.transfer_ids

def test_changes_only_happen_at_transfer_points(g):
    for dest in ("cbd-rank", "woodlands", "yellowwood"):
        for start in ("yellowwood", "cbd-rank", "woodlands", "woodhaven"):
            if start == dest: continue
            s = g.stops[start]
            for j in engine.plan_journey(g, (s.lat, s.lon), dest_stop_id=dest):
                rs = rides(j)
                for a in rs[:-1]:
                    assert a["alight"]["is_transfer"], (start, dest, a["alight"])

# ---- nearest road, not nearest rank, not door to door ------------------------
def test_origin_two_roads_away_gets_the_road_the_taxi_drives(g):
    a, b = g.stops["stop-a"], g.stops["stop-b"]
    mid_lat, mid_lon = (a.lat + b.lat) / 2, (a.lon + b.lon) / 2
    home = (mid_lat + 0.0018, mid_lon - 0.0018)          # a few hundred metres off the line
    j = engine.plan_journey(g, home, dest_stop_id="cbd-rank")[0]
    walk, ride = j["legs"][0], rides(j)[0]
    assert walk["purpose"] == "get-to-the-road" and 100 < walk["metres"] < 700
    assert ride["board"]["kind"] == "road" and ride["board"]["id"] is None
    # the boarding point really lies on the route line, not at a rank
    from hamba_nami.geo import project_to_polyline
    rg = g.geo["mtc-cbd"]
    d, *_ = project_to_polyline(ride["board"]["lat"], ride["board"]["lon"], rg.coords, rg.cum)
    assert d < 5
    assert any("Taxis on this route can stop anywhere" in s for s in j["steps"])

def test_standing_at_a_rank_boards_the_rank_without_a_walk(g):
    m = g.stops["montclair"]
    j = engine.plan_journey(g, (m.lat, m.lon), dest_stop_id="cbd-rank")[0]
    assert rides(j)[0]["board"]["id"] == "montclair" and not any("Walk" in s for s in j["steps"])

def test_destination_off_route_alights_on_the_road_and_walks(g):
    dest = (-29.8590, 31.0300)                                    # beyond the CBD rank
    j = engine.plan_journey(g, (g.stops["montclair"].lat, g.stops["montclair"].lon), dest_point=dest)[0]
    assert j["legs"][-1]["purpose"] == "to-destination"

def test_nearest_road_endpoint(client):
    r = client.get("/v1/access/nearest-road", params={"lat": -29.9005, "lon": 30.9590}).json()
    first = r["roads"][0]
    assert first["route_id"] == "mtc-cbd" and first["stop_before"] and first["stop_after"]
    assert client.get("/v1/access/nearest-road", params={"lat": -33.9, "lon": 18.4}).status_code == 404

# ---- layers: primary strong, alternatives faint --------------------------------
def test_map_layers(client):
    body = client.get("/v1/journeys", params={"from_lat": -29.9290, "from_lon": 30.9560, "to_stop": "cbd-rank"}).json()
    feats = body["map"]["features"]
    lines = [f for f in feats if f["geometry"]["type"] == "LineString" and f["properties"]["kind"] == "ride"]
    layers = {f["properties"]["layer"] for f in lines}
    assert layers == {"primary", "alternative"}
    assert all(f["properties"]["strength"] == "faint" for f in lines if f["properties"]["layer"] == "alternative")
    assert [f["properties"]["layer"] for f in feats if f["properties"]["kind"] == "ride"][-1] == "primary"  # drawn last = on top
    kinds = {f["properties"]["kind"] for f in feats}
    assert {"get-on", "get-off", "you-are-here"} <= kinds
    assert body["journeys"][0]["role"] == "primary" and body["journeys"][1]["role"] == "alternative"

def test_change_here_marker_on_multi_leg_primary(client):
    feats = client.get("/v1/journeys", params={"from_lat": -29.94, "from_lon": 30.935, "to_stop": "cbd-rank"}).json()["map"]["features"]
    assert any(f["properties"]["kind"] == "change-here" and f["properties"]["name"] == "Montclair Rank" for f in feats)

def test_ride_geometry_is_only_the_stretch_you_ride(g):
    sa = g.stops["stop-a"]
    j = engine.plan_journey(g, (sa.lat, sa.lon), dest_stop_id="stop-c")[0]
    geom = rides(j)[0]["geometry"]
    assert geom[0] == [sa.lon, sa.lat] or abs(geom[0][0] - sa.lon) < 1e-6
    lons = [p[0] for p in geom]
    assert min(lons) >= g.stops["stop-a"].lon - 1e-6 and max(lons) <= g.stops["stop-c"].lon + 1e-6

def test_no_prices_anywhere_by_default(client):
    body = client.get("/v1/journeys", params={"from_lat": -29.94, "from_lon": 30.935, "to_stop": "cbd-rank"})
    assert "fare" not in body.text.lower() and "R12" not in body.text
    assert "fare_zar_max" in client.get("/v1/journeys", params={"from_lat": -29.94, "from_lon": 30.935, "to_stop": "cbd-rank", "include_fares": True}).text

def test_region_geojson_marks_transfers(client):
    feats = client.get(f"/v1/regions/{RID}/geojson").json()["features"]
    m = next(f for f in feats if f["properties"].get("id") == "montclair")
    assert m["properties"]["is_transfer"] and len(m["properties"]["routes_here"]) == 3

# ---- popularity nudge only with real data -----------------------------------------
def test_popularity_is_empty_until_enough_data(conn):
    assert learning.popularity(conn, RID) == {}
    for _ in range(learning.MIN_JOURNEYS_FOR_POPULARITY):
        learning.record_journey_choice(conn, RID, ["wl-mtc", "mtc-cbd"], ["montclair"], (-29.93, 30.95), consent=True)
    pop = learning.popularity(conn, RID)
    assert pop["wl-mtc"] == 1.0 and "wl-cbd" not in pop

def test_popularity_never_overrides_big_time_differences(g):
    s = g.stops["woodlands"]
    base = engine.plan_journey(g, (s.lat, s.lon), dest_stop_id="cbd-rank")
    pushed = engine.plan_journey(g, (s.lat, s.lon), dest_stop_id="cbd-rank", popularity={"wl-mtc": 1.0, "mtc-cbd": 1.0})
    assert base[0]["summary"]["total_minutes"] <= pushed[0]["summary"]["total_minutes"] * 1.12   # nudge is capped at 10%

# ---- learning: consent, privacy, drift ---------------------------------------------
def test_consent_is_required(client):
    r = client.post("/v1/events/journey-chosen", json={"region": RID, "route_ids": ["mtc-cbd"], "origin_lat": -29.9, "origin_lon": 30.95, "consent": False})
    assert r.status_code == 422
    r = client.post("/v1/events/ride-trace", json={"region": RID, "route_id": "mtc-cbd", "points": [[-29.9, 30.95]] * 3, "consent": False})
    assert r.status_code == 422

def test_events_store_no_identifiers_and_coarse_locations(client, conn):
    r = client.post("/v1/events/journey-chosen", json={"region": RID, "route_ids": ["mtc-cbd"], "origin_lat": -29.91234, "origin_lon": 30.94567, "consent": True})
    assert r.status_code == 204
    row = conn.execute("SELECT * FROM usage_journeys").fetchone()
    assert set(row.keys()) == {"region_id", "route_sig", "change_sig", "origin_cell", "hour", "dow", "day"}
    assert "30.94567" not in json.dumps(dict(row))                   # exact location is not kept

def test_events_reject_bad_input(client):
    base = {"region": RID, "route_ids": ["nope"], "origin_lat": -29.9, "origin_lon": 30.95, "consent": True}
    assert client.post("/v1/events/journey-chosen", json=base).status_code == 422
    out = [[-10.0, 10.0]] * 5                                          # outside the region
    assert client.post("/v1/events/ride-trace", json={"region": RID, "route_id": "mtc-cbd", "points": out, "consent": True}).status_code == 422
    assert client.post("/v1/events/ride-trace", json={"region": RID, "route_id": "mtc-cbd", "points": [[-29.9, 30.95]] * 300, "consent": True}).status_code == 422

def test_trace_counts_each_cell_once_per_ride_and_drift_is_found(conn, g):
    # a ride that follows the line, with the phone pinging many times at one spot (stuck in traffic)
    line = g.geo["mtc-cbd"]
    from hamba_nami.geo import point_at
    on_line = [tuple(reversed(point_at(line.coords, line.cum, d))) for d in range(0, int(line.length), 200)]
    ride = on_line + [on_line[3]] * 20
    for _ in range(12):
        learning.record_trace(conn, RID, "mtc-cbd", ride, consent=True)
    assert max(r["trips"] for r in conn.execute("SELECT trips FROM usage_trace_cells")) == 12   # not 12*21
    assert learning.drift_report(conn, g, "mtc-cbd") == []                                  # taxis follow the line
    detour = [(-29.9000 + 0.002, 30.9620 + 0.0015 + i * 0.0001) for i in range(10)]          # ~250 m off the line
    for _ in range(12):
        learning.record_trace(conn, RID, "mtc-cbd", detour, consent=True)
    rep = learning.drift_report(conn, g, "mtc-cbd")
    assert rep and rep[0]["trips"] == 12 and rep[0]["distance_m"] > 80

def test_prune_removes_old_rows(conn):
    learning.record_journey_choice(conn, RID, ["mtc-cbd"], [], (-29.9, 30.95), consent=True, now=datetime(2026, 1, 1, 12, 0))
    learning.record_journey_choice(conn, RID, ["mtc-cbd"], [], (-29.9, 30.95), consent=True, now=datetime(2026, 12, 1, 12, 0))
    assert learning.prune(conn, today=date(2026, 12, 21)) == 1

# ---- ads ----------------------------------------------------------------------------
def camp(conn, **kw):
    base = dict(id="demo-one", advertiser="Demo", headline="Specials this week", click_url="https://example.com",
                start_date="2026-12-01", end_date="2026-12-31", is_demo=True)
    ads.add_campaign(conn, **{**base, **kw})

def test_ads_only_while_riding(conn):
    camp(conn)
    d = date(2026, 12, 21)
    assert ads.choose_ad(conn, RID, "riding", d)["display_seconds"] == 3
    for moment in ("planning", "waiting", "approaching_stop", "changing_taxi", ""):
        assert ads.choose_ad(conn, RID, moment, d) is None

def test_ad_is_labelled_dismissible_and_dated(conn):
    camp(conn)
    ad = ads.choose_ad(conn, RID, "riding", date(2026, 12, 21))
    assert ad["label"] == "Sponsored" and ad["dismissible"] and ad["max_per_ride"] <= 3
    assert ads.choose_ad(conn, RID, "riding", date(2027, 1, 5)) is None      # campaign ended

def test_ad_region_targeting_and_weights(conn):
    camp(conn, id="other-region", region_id="za-somewhere-else")
    camp(conn, id="heavy", weight=9); camp(conn, id="light", weight=1)
    rng = random.Random(1)
    picks = [ads.choose_ad(conn, RID, "riding", date(2026, 12, 21), rng)["campaign_id"] for _ in range(400)]
    assert "other-region" not in picks and picks.count("heavy") > picks.count("light") * 4

def test_ad_validation(conn):
    for bad in (dict(click_url="http://x.co"), dict(headline="x"), dict(end_date="2026-11-01"), dict(id="Bad Id"), dict(weight=99)):
        with pytest.raises(ValueError): camp(conn, **bad)

def test_ad_stats_and_api(client, conn):
    camp(conn)
    for _ in range(4): assert client.post("/v1/ads/demo-one/impression").status_code == 204
    assert client.post("/v1/ads/demo-one/click").status_code == 204
    assert ads.report(conn, "demo-one") == {"impressions": 4, "clicks": 1, "ctr": 0.25}
    assert client.post("/v1/ads/nope/click").status_code == 404 and client.post("/v1/ads/demo-one/hack").status_code == 422
    assert client.get("/v1/ads/next", params={"region": RID, "moment": "planning"}).json() == {"ad": None}

# ---- data quality: surveyed shapes must pass through their stops --------------------------
def test_validator_rejects_surveyed_shape_far_from_stops():
    bad = copy.deepcopy(PACK)
    bad["routes"][0]["shape"] = [[30.80, -29.99], [31.09, -29.81]]            # nowhere near the stops
    assert any("metres from the route line" in e for e in loader.validate_pack(bad))
