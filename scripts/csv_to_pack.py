"""Build a validated region pack from two spreadsheets (ranks.csv, routes.csv).

    python scripts/csv_to_pack.py --ranks data/templates/ranks.csv --routes data/templates/routes.csv \
        --id za-kzn-durban-yellowwood-montclair --name "Yellowwood Park & Montclair" \
        --bbox 30.90,-29.98,31.05,-29.85 --status association-supplied --out data/regions/yw-mc.json

Blank latitude/longitude/fare cells are REFUSED on purpose: the pack only loads once real
values are in. Fill the sheets in Excel or Google Sheets and save as CSV.
"""
import argparse, csv, json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from hamba_nami.loader import validate_pack


def num(v):
    v = (v or "").strip().replace(",", ".")
    return float(v) if v else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ranks", required=True); ap.add_argument("--routes", required=True)
    ap.add_argument("--id", required=True); ap.add_argument("--name", required=True)
    ap.add_argument("--bbox", required=True, help="min_lon,min_lat,max_lon,max_lat")
    ap.add_argument("--status", default="association-supplied")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    stops = []
    for r in csv.DictReader(open(a.ranks, encoding="utf-8-sig")):
        if not r["id"].strip():
            continue
        stops.append({"id": r["id"].strip(), "name": r["name"].strip(), "kind": (r["kind"] or "rank").strip(),
                      "lat": num(r["lat"]), "lon": num(r["lon"])})
    routes = []
    for r in csv.DictReader(open(a.routes, encoding="utf-8-sig")):
        if not r["id"].strip():
            continue
        routes.append({"id": r["id"].strip(), "name": r["name"].strip(),
                       "association": r.get("association", "").strip() or None,
                       "fare_zar": num(r.get("fare_zar")), "last_verified": r.get("last_verified", "").strip() or None,
                       "hand_signal": r.get("hand_signal", "").strip() or None,
                       "oneway": r.get("oneway", "").strip().lower() in ("1", "yes", "true"),
                       "stops": [s.strip() for s in r["stops"].split("|") if s.strip()]})
    pack = {"region": {"id": a.id, "name": a.name, "bbox": [float(x) for x in a.bbox.split(",")],
                       "data_status": a.status}, "stops": stops, "routes": routes}
    errs = validate_pack(pack)
    errs += [f"route {r['id']!r}: fare is blank (ask the association)" for r in routes if r["fare_zar"] is None]
    if errs:
        print("NOT WRITTEN. Fix these first:\n- " + "\n- ".join(errs)); sys.exit(1)
    Path(a.out).write_text(json.dumps(pack, indent=2), encoding="utf-8")
    print(f"Wrote {a.out}: {len(stops)} stops, {len(routes)} routes")

main()
