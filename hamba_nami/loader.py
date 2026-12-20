"""Region packs: how data for ANY South African region gets into the backend.

A region pack is one JSON file (see data/regions/*.json). Adding a new town or
metro = writing a new pack; no code changes. Packs are validated before loading
so a typo in a rank name or a swapped lat/lon is caught at load time, not by a
commuter standing at the wrong rank.
"""
from __future__ import annotations

import json
import sqlite3
import unicodedata
from pathlib import Path

from .geo import ZA_BBOX, haversine_m, in_bbox, polyline_cum, project_to_polyline


def name_key(text: str) -> str:
    """Lower-case, accent-free search key: 'Yellowwood Párk' -> 'yellowwood park'."""
    nfkd = unicodedata.normalize("NFKD", text)
    return "".join(c for c in nfkd if not unicodedata.combining(c)).lower().strip()


def validate_pack(pack: dict) -> list[str]:
    """Return a list of human-readable problems; empty list means the pack is OK."""
    errs: list[str] = []
    region = pack.get("region") or {}
    for field in ("id", "name", "bbox", "data_status"):
        if field not in region:
            errs.append(f"region.{field} is missing")
    bbox = region.get("bbox")
    if not (isinstance(bbox, list) and len(bbox) == 4):
        errs.append("region.bbox must be [min_lon, min_lat, max_lon, max_lat]")
        return errs
    bbox = tuple(bbox)  # type: ignore[assignment]
    if not (bbox[0] < bbox[2] and bbox[1] < bbox[3]):
        errs.append("region.bbox min values must be smaller than max values")
    if not (in_bbox(bbox[1], bbox[0], ZA_BBOX) and in_bbox(bbox[3], bbox[2], ZA_BBOX)):
        errs.append("region.bbox is outside South Africa (lat/lon swapped?)")

    stops = pack.get("stops") or []
    if not stops:
        errs.append("pack has no stops")
    stop_ids: set[str] = set()
    for s in stops:
        sid = s.get("id", "?")
        if sid in stop_ids:
            errs.append(f"duplicate stop id {sid!r}")
        stop_ids.add(sid)
        if s.get("kind") not in ("rank", "stop"):
            errs.append(f"stop {sid!r}: kind must be 'rank' or 'stop'")
        lat, lon = s.get("lat"), s.get("lon")
        if not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)):
            errs.append(f"stop {sid!r}: lat/lon must be numbers")
        elif not in_bbox(lat, lon, bbox):
            errs.append(f"stop {sid!r} ({lat}, {lon}) lies outside the region bbox")

    by_id = {s["id"]: s for s in stops if "id" in s}
    route_ids: set[str] = set()
    for r in pack.get("routes") or []:
        rid = r.get("id", "?")
        if rid in route_ids:
            errs.append(f"duplicate route id {rid!r}")
        route_ids.add(rid)
        seq = r.get("stops") or []
        if len(seq) < 2:
            errs.append(f"route {rid!r}: needs at least 2 stops")
        for sid in seq:
            if sid not in stop_ids:
                errs.append(f"route {rid!r}: unknown stop {sid!r}")
        if len(seq) != len(set(seq)):
            errs.append(f"route {rid!r}: a stop appears twice (loop routes: split into two routes)")
        shape = r.get("shape")
        if shape:
            if len(shape) < 2 or any(not (isinstance(v, list) and len(v) == 2) for v in shape):
                errs.append(f"route {rid!r}: shape must be a list of [lon, lat] points")
            else:
                cum = polyline_cum(shape)
                for sid in seq:
                    s = by_id.get(sid)
                    if s and isinstance(s.get("lat"), (int, float)) and isinstance(s.get("lon"), (int, float)):
                        off = project_to_polyline(s["lat"], s["lon"], shape, cum)[0]
                        if off > 150:
                            errs.append(f"route {rid!r}: stop {sid!r} is {off:.0f} metres from the route line")
        fare = r.get("fare_zar")
        if fare is not None and (not isinstance(fare, (int, float)) or fare < 0):
            errs.append(f"route {rid!r}: fare_zar must be a number >= 0 or null")
        # A 'stop' 30 km from its neighbour is nearly always a typo.
        for a, b in zip(seq, seq[1:]):
            if a in by_id and b in by_id and all(
                    isinstance(by_id[x].get(k), (int, float)) for x in (a, b) for k in ("lat", "lon")):
                d = haversine_m(by_id[a]["lat"], by_id[a]["lon"], by_id[b]["lat"], by_id[b]["lon"])
                if d > 30_000:
                    errs.append(f"route {rid!r}: {a}->{b} is {d/1000:.0f} km apart (typo?)")
    if not (pack.get("routes") or []):
        errs.append("pack has no routes")
    return errs


def load_pack(conn: sqlite3.Connection, pack: dict) -> None:
    """Validate then (re)load one region atomically. Re-loading replaces the region."""
    errs = validate_pack(pack)
    if errs:
        raise ValueError("Invalid region pack:\n- " + "\n- ".join(errs))

    region = pack["region"]
    stops = {s["id"]: s for s in pack["stops"]}
    min_lon, min_lat, max_lon, max_lat = region["bbox"]

    with conn:  # one transaction: all-or-nothing
        conn.execute("DELETE FROM regions WHERE id = ?", (region["id"],))
        conn.execute(
            "INSERT INTO regions VALUES (?,?,?,?,?,?,?,?)",
            (region["id"], region["name"], min_lon, min_lat, max_lon, max_lat,
             region["data_status"], json.dumps(pack.get("defaults", {}))),
        )
        conn.executemany(
            "INSERT INTO stops VALUES (?,?,?,?,?,?,?)",
            [(region["id"], s["id"], s["name"], name_key(s["name"]), s["kind"], s["lat"], s["lon"])
             for s in pack["stops"]],
        )
        for r in pack["routes"]:
            if r.get("shape"):
                shape, source = r["shape"], "surveyed"
            else:
                shape = [[stops[sid]["lon"], stops[sid]["lat"]] for sid in r["stops"]]
                source = "straight-lines-between-stops"
            conn.execute(
                "INSERT INTO routes VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (region["id"], r["id"], r["name"], r.get("association"), r.get("fare_zar"),
                 r.get("last_verified"), r.get("hand_signal"), int(r.get("oneway", False)),
                 r.get("avg_speed_kmh"), json.dumps(shape), source,
                 r.get("source", "manual"), r.get("licence_ref")),
            )
            conn.executemany(
                "INSERT INTO route_stops VALUES (?,?,?,?)",
                [(region["id"], r["id"], i, sid) for i, sid in enumerate(r["stops"])],
            )


def load_pack_file(conn: sqlite3.Connection, path: str | Path) -> str:
    pack = json.loads(Path(path).read_text(encoding="utf-8"))
    load_pack(conn, pack)
    return pack["region"]["id"]


def load_all_packs(conn: sqlite3.Connection, folder: str | Path) -> list[str]:
    return [load_pack_file(conn, p) for p in sorted(Path(folder).glob("*.json"))]
