import copy, json
from pathlib import Path
import pytest
from fastapi.testclient import TestClient
from hamba_nami import db, engine, loader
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

def S(g, sid): s = g.stops[sid]; return (s.lat, s.lon)

# ---- engine -------------------------------------------------------------
def test_direct_route_montclair_to_cbd(g):
    js = engine.plan_journey(g, S(g, "montclair"), dest_stop_id="cbd-rank")
    best = js[0]
    assert best["summary"]["transfers"] == 0
    assert "fare_zar_max" not in best["summary"]          # fares hidden by default
    rides = [l for l in best["legs"] if l["type"] == "ride"]
    assert [r["route_id"] for r in rides] == ["mtc-cbd"]
    assert rides[0]["alight"]["id"] == "cbd-rank" and len(rides[0]["via_stops"]) + 1 == 4

def test_one_transfer_yellowwood_to_cbd(g):
    best = engine.plan_journey(g, S(g, "yellowwood"), dest_stop_id="cbd-rank")[0]
    assert best["summary"]["transfers"] == 1
    assert [l["route_id"] for l in best["legs"] if l["type"] == "ride"] == ["yp-mtc", "mtc-cbd"]
    withfare = engine.plan_journey(g, S(g, "yellowwood"), dest_stop_id="cbd-rank", include_fares=True)[0]
    assert withfare["summary"]["fare_zar_max"] == 30      # data kept, shown only when asked: 12 + 18

def test_alternatives_are_distinct(g):
    js = engine.plan_journey(g, S(g, "woodlands"), dest_stop_id="cbd-rank")
    sigs = [tuple(l["route_id"] for l in j["legs"] if l["type"] == "ride") for j in js]
    assert len(sigs) == len(set(sigs)) >= 2
    assert sigs[0] == ("wl-cbd",)                          # direct beats changing taxi

def test_reverse_direction_works(g):
    best = engine.plan_journey(g, S(g, "cbd-rank"), dest_stop_id="yellowwood")[0]
    assert best["summary"]["transfers"] == 1

def test_midroute_fare_is_upper_bound_when_requested(g):
    sa = g.stops["stop-a"]
    best = engine.plan_journey(g, (sa.lat, sa.lon), dest_stop_id="cbd-rank", include_fares=True)[0]
    ride = [l for l in best["legs"] if l["type"] == "ride"][0]
    assert ride["board"]["id"] == "stop-a" and ride["fare_is_upper_bound"] is True
    assert not any("R18" in s for s in best["steps"])      # no prices in the directions

def test_cannot_board_at_final_stop_or_go_backwards_on_oneway():
    pack = copy.deepcopy(PACK)
    for r in pack["routes"]:
        if r["id"] == "wl-mtc": r["oneway"] = True
    c = db.connect(":memory:"); loader.load_pack(c, pack)
    g = engine.RegionGraph(c, RID)
    # montclair -> woodlands only possible via a different path now (no direct reverse)
    js = engine.plan_journey(g, S(g, "montclair"), dest_stop_id="woodlands")
    assert all(l["route_id"] != "wl-mtc" for j in js for l in j["legs"] if l["type"] == "ride")

def test_destination_by_point_adds_walk(g):
    cbd = g.stops["cbd-rank"]
    dest = (cbd.lat + 0.002, cbd.lon + 0.002)              # ~300 m away
    best = engine.plan_journey(g, S(g, "montclair"), dest_point=dest)[0]
    assert best["legs"][-1]["type"] == "walk"
    assert "your destination" in best["steps"][-1]

def test_far_from_any_stop_raises(g):
    with pytest.raises(engine.NoServiceNear):
        engine.plan_journey(g, (-29.5, 30.5), dest_stop_id="cbd-rank")

def test_disconnected_network_raises():
    pack = copy.deepcopy(PACK)
    pack["stops"].append({"id": "island", "name": "Island Rank", "kind": "rank", "lat": -29.95, "lon": 31.05})
    pack["stops"].append({"id": "island2", "name": "Island Two", "kind": "rank", "lat": -29.96, "lon": 31.06})
    pack["routes"].append({"id": "isl", "name": "Island", "fare_zar": 5, "stops": ["island", "island2"]})
    c = db.connect(":memory:"); loader.load_pack(c, pack)
    g = engine.RegionGraph(c, RID)
    with pytest.raises(engine.NoJourneyFound):
        engine.plan_journey(g, S(g, "montclair"), dest_stop_id="island2")

def test_warnings_flag_placeholder_data(g):
    best = engine.plan_journey(g, S(g, "montclair"), dest_stop_id="cbd-rank")[0]
    text = " ".join(best["warnings"])
    assert "not yet confirmed" in text and "never verified" in text

def test_stale_route_warning():
    pack = copy.deepcopy(PACK); pack["region"]["data_status"] = "field-verified"
    for r in pack["routes"]: r["last_verified"] = "2020-01-01"
    c = db.connect(":memory:"); loader.load_pack(c, pack)
    g = engine.RegionGraph(c, RID)
    w = engine.plan_journey(g, S(g, "montclair"), dest_stop_id="cbd-rank")[0]["warnings"]
    assert any("days ago" in x for x in w) and not any("not yet confirmed" in x for x in w)

# ---- loader validation --------------------------------------------------
def test_validator_catches_mistakes():
    bad = copy.deepcopy(PACK)
    bad["stops"][0]["lat"], bad["stops"][0]["lon"] = 31.02, -29.86     # swapped
    bad["routes"][0]["stops"].append("ghost")
    bad["routes"][1]["fare_zar"] = -5
    errs = loader.validate_pack(bad)
    assert any("outside the region bbox" in e for e in errs)
    assert any("unknown stop 'ghost'" in e for e in errs)
    assert any("fare_zar" in e for e in errs)
    with pytest.raises(ValueError):
        loader.load_pack(db.connect(":memory:"), bad)

def test_failed_reload_keeps_old_data(conn):
    bad = copy.deepcopy(PACK); bad["routes"][0]["stops"].append("ghost")
    with pytest.raises(ValueError): loader.load_pack(conn, bad)
    assert conn.execute("SELECT COUNT(*) FROM routes").fetchone()[0] == 4

def test_reload_replaces_region(conn):
    loader.load_pack(conn, PACK); loader.load_pack(conn, PACK)
    assert conn.execute("SELECT COUNT(*) FROM stops").fetchone()[0] == 8

def test_two_regions_coexist(conn):
    other = copy.deepcopy(PACK)
    other["region"].update(id="za-test-other", bbox=[28.0, -26.5, 28.2, -26.1])
    for s in other["stops"]: s["lat"] += 3.6; s["lon"] -= 2.9
    loader.load_pack(conn, other)
    assert conn.execute("SELECT COUNT(*) FROM regions").fetchone()[0] == 2

# ---- API ----------------------------------------------------------------
def test_api_health_and_regions(client):
    assert client.get("/health").json() == {"status": "ok"}
    assert client.get("/v1/regions").json()[0]["id"] == RID

def test_api_resolve_and_unknown_area(client):
    assert client.get("/v1/regions/resolve", params={"lat": -29.92, "lon": 30.95}).json()["region_id"] == RID
    assert client.get("/v1/regions/resolve", params={"lat": -33.9, "lon": 18.4}).status_code == 404  # Cape Town: no pack yet
    assert client.get("/v1/regions/resolve", params={"lat": 30.9, "lon": -29.9}).status_code == 422  # swapped

def test_api_search_is_accent_and_case_insensitive(client):
    r = client.get("/v1/stops/search", params={"q": "MONTCLAIR"}).json()
    assert r and r[0]["id"] == "montclair"
    assert client.get("/v1/stops/search", params={"q": "%%"}).json() == []   # wildcards are not a way to dump everything
    assert client.get("/v1/stops/search", params={"q": "m"}).status_code == 422

def test_api_journey_by_stop_and_by_point(client):
    r = client.get("/v1/journeys", params={"from_lat": -29.9170, "from_lon": 30.9440, "to_stop": "cbd-rank"})
    assert r.status_code == 200
    body = r.json()
    assert body["data_status"] == "demo-placeholder" and body["journeys"][0]["steps"]
    r2 = client.get("/v1/journeys", params={"from_lat": -29.94, "from_lon": 30.935, "to_lat": -29.86, "to_lon": 31.02})
    assert r2.status_code == 200 and r2.json()["journeys"][0]["summary"]["transfers"] >= 1

def test_api_journey_input_errors(client):
    base = {"from_lat": -29.92, "from_lon": 30.94}
    assert client.get("/v1/journeys", params=base).status_code == 422
    assert client.get("/v1/journeys", params={**base, "to_stop": "x", "to_lat": -29.8, "to_lon": 31.0}).status_code == 422
    assert client.get("/v1/journeys", params={**base, "to_stop": "nope"}).status_code == 404
    assert client.get("/v1/journeys", params={"from_lat": -29.5, "from_lon": 30.5, "to_stop": "cbd-rank", "region": RID}).status_code == 404

def test_api_geojson_and_route_detail(client):
    r = client.get(f"/v1/regions/{RID}/geojson")
    assert r.headers["cache-control"].startswith("public")
    kinds = {f["properties"]["kind"] for f in r.json()["features"]}
    assert kinds == {"rank", "stop", "route"}
    d = client.get(f"/v1/routes/{RID}/mtc-cbd").json()
    assert len(d["stops"]) == 5 and d["shape"]["source"] == "straight-lines-between-stops" and "fare_zar" not in d
    assert "fare_zar" in client.get(f"/v1/routes/{RID}/mtc-cbd", params={"include_fares": True}).json()

def test_api_nearby(client):
    r = client.get("/v1/stops/nearby", params={"lat": -29.9170, "lon": 30.9440, "radius_m": 500}).json()
    assert r["stops"][0]["id"] == "montclair" and r["stops"][0]["distance_m"] < 5
