import io, json, shutil, subprocess, sys
from pathlib import Path
import pytest
from fastapi.testclient import TestClient
from hamba_nami import db, loader, permits, ocr
from hamba_nami.api import create_app

ROOT = Path(__file__).parent.parent
PACK = json.loads((ROOT / "data/regions/durban-south-demo.json").read_text())
RID = PACK["region"]["id"]

# Synthetic text in the style of KZN gazette notices (research), with fake personal data
PERMIT = """OPERATING LICENCE
O.P. LKNKZN0146714
HOLDER: TEST PERSON  ID NO 7206125216081
TEL 031 555 1234
MONTCLAIR TAXI ASSOCIATION
1 x 14 SEATED
VALID TO 2027/03/31
ROUTE 1
FROM (ORIGIN): MONTCLAIR TAXI RANK TO (DESTINATION): DURBAN CBD RANK (KPX0052)
ROUTE: D1620,MR25,P63 VIA WOODHAVEN, RETURN ON SAME ROUTE
ROUTE 2
FROM YELLOWWOOD PARK RANK TO MONTCLAIR RANK AND RETURN
"""

@pytest.fixture()
def conn():
    c = db.connect(":memory:"); loader.load_pack(c, PACK); return c

def stops(conn):
    return [dict(r) for r in conn.execute("SELECT id,name,kind,lat,lon FROM stops")]

def test_pii_is_redacted_everywhere():
    p = permits.parse_permit_text(PERMIT)
    blob = json.dumps(p)
    assert "7206125216081" not in blob and "555 1234" not in blob and "TEST PERSON" not in blob

def test_parse_fields():
    p = permits.parse_permit_text(PERMIT)
    assert p["licence_number"] == "LKNKZN0146714"
    assert p["association"] == "MONTCLAIR TAXI ASSOCIATION"
    assert (p["vehicles"], p["seats"]) == (1, 14) and p["valid_to"] == "2027-03-31"
    assert len(p["routes"]) == 2
    r1, r2 = p["routes"]
    assert r1["origin_text"].upper().startswith("MONTCLAIR") and "DURBAN CBD" in r1["destination_text"].upper()
    assert r1["rank_codes"] == ["KPX0052"] and "MR25" in r1["road_codes"]
    assert any("WOODHAVEN" in v.upper() for v in r1["via_text"])
    assert r2["origin_text"].upper().startswith("YELLOWWOOD") and r2["destination_text"].upper().startswith("MONTCLAIR")

def test_draft_matches_known_stops_and_never_invents(conn):
    d = permits.build_draft(permits.parse_permit_text(PERMIT), stops(conn))
    r1, r2 = d["routes"]
    assert r1["origin"]["stop_id"] == "montclair" and r1["destination"]["stop_id"] == "cbd-rank"
    assert r2["origin"]["stop_id"] == "yellowwood" and r2["destination"]["stop_id"] == "montclair"
    assert all(r["status"] == "needs_review" for r in d["routes"])
    assert any("fare" in i for i in r1["issues"]) and d["licence_ref"] and "LKNKZN" not in json.dumps(d)

def test_unknown_place_is_flagged_not_guessed(conn):
    d = permits.build_draft(permits.parse_permit_text("ROUTE 1\nFROM Umlazi Rank TO Montclair Rank"), stops(conn))
    r = d["routes"][0]
    assert r["origin"]["status"] == "unknown" and r["origin"]["stop_id"] is None
    assert any("GPS" in i for i in r["issues"])

def test_unreadable_text_gives_note():
    p = permits.parse_permit_text("### smudged ### 12 ab")
    assert p["routes"][0]["confidence"] == "low" and p["notes"]

def test_confirm_requires_human_input_and_validates(conn):
    d = permits.build_draft(permits.parse_permit_text(PERMIT), stops(conn))
    with pytest.raises(ValueError, match="fare_zar"):
        permits.confirm_draft(d, {1: {"from": "yellowwood", "to": "montclair"}},
                              verified_on="2026-12-21", verified_by="owner", existing_pack=PACK)
    pack = permits.confirm_draft(
        {**d, "routes": d["routes"]}, {1: {"from": "yellowwood", "to": "montclair", "fare_zar": 11}},
        verified_on="2026-12-21", verified_by="owner", existing_pack={**PACK, "routes": []})
    new = pack["routes"][-1]
    assert new["source"] == "operating-licence" and new["last_verified"] == "2026-12-21"
    c = db.connect(":memory:"); loader.load_pack(c, pack)
    row = c.execute("SELECT source, licence_ref FROM routes").fetchone()
    assert row["source"] == "operating-licence" and len(row["licence_ref"]) == 16

def test_confirm_rejects_duplicates_and_unknown_stops(conn):
    d = permits.build_draft(permits.parse_permit_text(PERMIT), stops(conn))
    with pytest.raises(ValueError, match="already exists"):
        permits.confirm_draft(d, {0: {"from": "montclair", "to": "cbd-rank", "fare_zar": 1}}, verified_on="x",
                              verified_by="y", existing_pack={**PACK, "routes": [{"id": "montclair-cbd-rank", "name": "n", "stops": ["montclair", "cbd-rank"]}]})
    with pytest.raises(ValueError, match="unknown stop"):
        permits.confirm_draft(d, {0: {"from": "montclair", "to": "nowhere", "fare_zar": 1}}, verified_on="x",
                              verified_by="y", existing_pack=PACK)

# ---- API ----
@pytest.fixture()
def client(conn): return TestClient(create_app(conn))

def test_api_parse_text_returns_draft_without_pii(client):
    r = client.post("/v1/permits/parse", json={"text": PERMIT, "region": RID})
    assert r.status_code == 200 and "7206125216081" not in r.text
    assert r.json()["routes"][0]["origin"]["stop_id"] == "montclair"

def test_api_parse_does_not_change_database(client, conn):
    before = conn.execute("SELECT COUNT(*) FROM routes").fetchone()[0]
    client.post("/v1/permits/parse", json={"text": PERMIT, "region": RID})
    assert conn.execute("SELECT COUNT(*) FROM routes").fetchone()[0] == before

def test_api_rejects_non_images_and_bad_region(client):
    r = client.post(f"/v1/permits/parse-image?region={RID}", files={"image": ("x.txt", b"hello", "text/plain")})
    assert r.status_code == 415
    r = client.post(f"/v1/permits/parse-image?region={RID}", files={"image": ("x.png", b"not really png", "image/png")})
    assert r.status_code in (422, 503)
    assert client.post("/v1/permits/parse", json={"text": PERMIT, "region": "nope"}).status_code == 404

@pytest.mark.skipif(shutil.which("tesseract") is None, reason="tesseract not installed")
def test_ocr_reads_a_rendered_permit_photo(client):
    from PIL import Image, ImageDraw, ImageFont
    img = Image.new("RGB", (1400, 420), "white"); dr = ImageDraw.Draw(img)
    try: font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 40)
    except OSError: font = ImageFont.load_default()
    for i, line in enumerate(["ROUTE 1", "FROM MONTCLAIR RANK TO DURBAN CBD RANK", "ID NO 7206125216081"]):
        dr.text((40, 40 + i * 90), line, fill="black", font=font)
    buf = io.BytesIO(); img.save(buf, "PNG")
    r = client.post(f"/v1/permits/parse-image?region={RID}", files={"image": ("p.png", buf.getvalue(), "image/png")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert "7206125216081" not in r.text
    assert body["routes"][0]["origin"]["stop_id"] == "montclair"

def test_route_map_endpoint(client):
    r = client.get(f"/v1/routes/{RID}/mtc-cbd/map").json()
    kinds = [f["properties"]["kind"] for f in r["features"]]
    assert kinds[0] == "route" and kinds.count("rank") + kinds.count("stop") == 5
    assert [f["properties"]["order"] for f in r["features"][1:]] == [1, 2, 3, 4, 5]
    assert client.get(f"/v1/routes/{RID}/nope/map").status_code == 404

# ---- CSV -> pack ----
def run_csv(tmp_path, ranks, routes):
    (tmp_path / "r.csv").write_text(ranks); (tmp_path / "t.csv").write_text(routes)
    return subprocess.run([sys.executable, str(ROOT / "scripts/csv_to_pack.py"), "--ranks", str(tmp_path / "r.csv"),
        "--routes", str(tmp_path / "t.csv"), "--id", "za-x", "--name", "X", "--bbox", "30.9,-30.0,31.1,-29.8",
        "--out", str(tmp_path / "o.json")], capture_output=True, text=True)

def test_csv_blank_template_is_refused(tmp_path):
    res = run_csv(tmp_path, (ROOT / "data/templates/ranks.csv").read_text(), (ROOT / "data/templates/routes.csv").read_text())
    assert res.returncode == 1 and "NOT WRITTEN" in res.stdout and not (tmp_path / "o.json").exists()

def test_csv_filled_sheets_build_a_loadable_pack(tmp_path):
    ranks = "id,name,kind,lat,lon\na,A Rank,rank,-29.93,30.95\nb,B Rank,rank,-29.92,30.96\n"
    routes = "id,name,association,fare_zar,last_verified,hand_signal,oneway,stops\nab,A-B,Assoc,12,2026-12-21,,,a|b\n"
    res = run_csv(tmp_path, ranks, routes)
    assert res.returncode == 0, res.stdout
    c = db.connect(":memory:"); loader.load_pack(c, json.loads((tmp_path / "o.json").read_text()))
    assert c.execute("SELECT fare_zar FROM routes").fetchone()[0] == 12
