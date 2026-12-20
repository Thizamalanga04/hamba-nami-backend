"""HTTP API (FastAPI). Run:  uvicorn hamba_nami.api:app --reload

Design rules
- Versioned paths (/v1) so the app and the API can change at different speeds.
- Every journey response carries data_status + warnings: the backend never lets
  placeholder data look like verified data.
- Region graphs load lazily and are cached, so one small server can hold many
  regions and only pays memory for the ones actually used.
"""
from __future__ import annotations

import json
import os
import sqlite3
from functools import lru_cache
from pathlib import Path

from fastapi import FastAPI, File, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware

import random
from datetime import date

from . import ads, db, engine, learning, loader, ocr, permits
from .geo import ZA_BBOX, in_bbox

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = os.environ.get("HAMBA_DB", ":memory:")
PACKS = Path(os.environ.get("HAMBA_PACKS", ROOT / "data" / "regions"))


class JourneyChosen(BaseModel):
    region: str
    route_ids: list[str] = Field(min_length=1, max_length=5)
    change_stop_ids: list[str] = Field(default_factory=list, max_length=5)
    origin_lat: float
    origin_lon: float
    consent: bool


class RideTrace(BaseModel):
    region: str
    route_id: str
    points: list[tuple[float, float]] = Field(min_length=3, max_length=200)   # (lat, lon)
    consent: bool


class PermitText(BaseModel):
    text: str = Field(min_length=10, max_length=20_000)
    region: str


def create_app(conn: sqlite3.Connection | None = None) -> FastAPI:
    conn = conn or db.connect(DB_PATH)
    if conn.execute("SELECT COUNT(*) FROM regions").fetchone()[0] == 0:
        loader.load_all_packs(conn, PACKS)

    app = FastAPI(title="Hamba nami API", version="0.3.0")
    app.add_middleware(CORSMiddleware, allow_origins=os.environ.get("HAMBA_CORS", "*").split(","),
                       allow_methods=["GET", "POST"], allow_headers=["*"])

    @lru_cache(maxsize=8)  # at most 8 region graphs in memory at once
    def graph(region_id: str) -> engine.RegionGraph:
        try:
            return engine.RegionGraph(conn, region_id)
        except KeyError:
            raise HTTPException(404, f"Unknown region {region_id!r}")

    def resolve_region(lat: float, lon: float) -> str:
        rows = conn.execute(
            "SELECT id FROM regions WHERE ? BETWEEN min_lat AND max_lat "
            "AND ? BETWEEN min_lon AND max_lon ORDER BY (max_lat-min_lat)*(max_lon-min_lon) LIMIT 1",
            (lat, lon)).fetchone()
        if rows is None:
            raise HTTPException(404, "We do not have taxi data for this area yet.")
        return rows["id"]

    def check_point(lat: float, lon: float) -> None:
        if not in_bbox(lat, lon, ZA_BBOX):
            raise HTTPException(422, "Coordinates are outside South Africa (latitude/longitude swapped?)")

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.get("/v1/regions")
    def regions():
        return [dict(r) for r in conn.execute(
            "SELECT id, name, min_lon, min_lat, max_lon, max_lat, data_status FROM regions")]

    @app.get("/v1/regions/resolve")
    def regions_resolve(lat: float, lon: float):
        check_point(lat, lon)
        rid = resolve_region(lat, lon)
        g = graph(rid)
        return {"region_id": rid, "name": g.name, "data_status": g.data_status}

    @app.get("/v1/regions/{region_id}/geojson")
    def region_geojson(region_id: str, response: Response):
        g = graph(region_id)
        feats = [{"type": "Feature", "properties": {"kind": s.kind, "id": s.id, "name": s.name,
                                                    "is_transfer": s.id in g.transfer_ids,
                                                    "routes_here": sorted(g.routes_at[s.id])},
                  "geometry": {"type": "Point", "coordinates": [s.lon, s.lat]}} for s in g.stops.values()]
        for r in g.routes.values():
            feats.append({"type": "Feature",
                          "properties": {"kind": "route", "id": r.id, "name": r.name,
                                         "last_verified": r.last_verified,
                                         "shape_source": g.geo[r.id].source},
                          "geometry": {"type": "LineString", "coordinates": g.geo[r.id].coords}})
        response.headers["Cache-Control"] = "public, max-age=300"  # cheap: lets a CDN absorb traffic
        return {"type": "FeatureCollection", "features": feats,
                "properties": {"region_id": region_id, "data_status": g.data_status}}

    @app.get("/v1/stops/search")
    def stops_search(q: str = Query(min_length=2, max_length=60), region: str | None = None,
                     limit: int = Query(8, ge=1, le=25)):
        key = loader.name_key(q).replace("%", "").replace("_", "")
        if not key:
            return []
        sql = "SELECT region_id, id, name, kind, lat, lon FROM stops WHERE name_key LIKE ?"
        args: list = [f"%{key}%"]
        if region:
            sql += " AND region_id = ?"
            args.append(region)
        sql += " ORDER BY (name_key LIKE ?) DESC, kind = 'rank' DESC, name LIMIT ?"
        args += [f"{key}%", limit]
        return [dict(r) for r in conn.execute(sql, args)]

    @app.get("/v1/stops/nearby")
    def stops_nearby(lat: float, lon: float, radius_m: float = Query(1500, ge=50, le=5000),
                     limit: int = Query(10, ge=1, le=30)):
        check_point(lat, lon)
        g = graph(resolve_region(lat, lon))
        return {"region_id": g.region_id, "stops": [
            {**engine._stop_dict(s), "distance_m": round(d)} for s, d in g.nearby(lat, lon, radius_m, limit)]}

    @app.get("/v1/routes/{region_id}/{route_id}")
    def route_detail(region_id: str, route_id: str, include_fares: bool = False):
        g = graph(region_id)
        r = g.routes.get(route_id)
        if r is None:
            raise HTTPException(404, "Unknown route")
        out = {"id": r.id, "name": r.name, "association": r.association,
               "last_verified": r.last_verified, "hand_signal": r.hand_signal, "oneway": r.oneway,
               "stops": [{**engine._stop_dict(g.stops[s]), "is_transfer": s in g.transfer_ids} for s in r.stops],
               "shape": {"coordinates": g.geo[r.id].coords, "source": g.geo[r.id].source}}
        if include_fares:
            out["fare_zar"] = r.fare_zar
        return out

    @app.get("/v1/routes/{region_id}/{route_id}/map")
    def route_map(region_id: str, route_id: str):
        """Everything needed to draw ONE route's own map: its line, its stops, and trust info."""
        g = graph(region_id)
        r = g.routes.get(route_id)
        if r is None:
            raise HTTPException(404, "Unknown route")
        row = conn.execute("SELECT source FROM routes WHERE region_id=? AND id=?", (region_id, route_id)).fetchone()
        feats = [{"type": "Feature",
                  "properties": {"kind": "route", "id": r.id, "name": r.name,
                                 "last_verified": r.last_verified, "source": row["source"],
                                 "shape_source": g.geo[r.id].source, "hand_signal": r.hand_signal},
                  "geometry": {"type": "LineString", "coordinates": g.geo[r.id].coords}}]
        for i, sid in enumerate(r.stops):
            s = g.stops[sid]
            feats.append({"type": "Feature", "properties": {"kind": s.kind, "id": s.id, "name": s.name, "order": i + 1,
                                                            "is_transfer": s.id in g.transfer_ids,
                                                            "other_routes": sorted(g.routes_at[s.id] - {r.id})},
                          "geometry": {"type": "Point", "coordinates": [s.lon, s.lat]}})
        return {"type": "FeatureCollection", "features": feats, "properties": {"data_status": g.data_status}}

    def _draft_for(region_id: str, text: str) -> dict:
        g = graph(region_id)
        parsed = permits.parse_permit_text(text)
        stops = [engine._stop_dict(s) for s in g.stops.values()]
        draft = permits.build_draft(parsed, stops)
        draft["redacted_text"] = parsed["redacted_text"]   # personal data already removed
        return draft

    @app.post("/v1/permits/parse")
    def permits_parse(body: PermitText):
        """Text from a permit -> a DRAFT. Nothing is saved; a person must confirm before it loads."""
        return _draft_for(body.region, body.text)

    @app.post("/v1/permits/parse-image")
    async def permits_parse_image(region: str, image: UploadFile = File(...)):
        if (image.content_type or "") not in ("image/jpeg", "image/png", "image/webp"):
            raise HTTPException(415, "Upload a JPEG, PNG or WebP photo.")
        data = await image.read(ocr.MAX_BYTES + 1)
        try:
            text = await run_in_threadpool(ocr.image_bytes_to_text, data)   # keep the server responsive
        except ocr.BadImage as e:
            raise HTTPException(422, str(e))
        except ocr.OcrUnavailable as e:
            raise HTTPException(503, str(e))
        return _draft_for(region, text)

    @app.get("/v1/journeys")
    def journeys(from_lat: float, from_lon: float,
                 to_stop: str | None = None, to_lat: float | None = None, to_lon: float | None = None,
                 region: str | None = None, alternatives: int = Query(3, ge=1, le=5),
                 include_fares: bool = False):
        check_point(from_lat, from_lon)
        if to_stop is None and (to_lat is None or to_lon is None):
            raise HTTPException(422, "Give a destination: to_stop, or both to_lat and to_lon.")
        if to_stop is not None and (to_lat is not None or to_lon is not None):
            raise HTTPException(422, "Give either to_stop or to_lat/to_lon, not both.")
        if to_lat is not None:
            check_point(to_lat, to_lon)  # type: ignore[arg-type]
        g = graph(region or resolve_region(from_lat, from_lon))
        try:
            options = engine.plan_journey(
                g, (from_lat, from_lon), dest_stop_id=to_stop,
                dest_point=(to_lat, to_lon) if to_lat is not None else None,
                max_alternatives=alternatives, include_fares=include_fares,
                popularity=learning.popularity(conn, g.region_id))
        except KeyError:
            raise HTTPException(404, f"Unknown stop {to_stop!r} in region {g.region_id!r}")
        except engine.NoServiceNear as e:
            raise HTTPException(404, str(e))
        except engine.NoJourneyFound as e:
            raise HTTPException(404, str(e))
        dest = (to_lat, to_lon) if to_lat is not None else None
        return {"region_id": g.region_id, "data_status": g.data_status, "journeys": options,
                "map": engine.journeys_geojson(options, (from_lat, from_lon), dest)}

    @app.get("/v1/access/nearest-road")
    def nearest_road(lat: float, lon: float, radius_m: float = Query(1500, ge=50, le=5000),
                     limit: int = Query(5, ge=1, le=10)):
        """The closest point on each taxi route: where to stand, not where the nearest rank is."""
        check_point(lat, lon)
        g = graph(resolve_region(lat, lon))
        return {"region_id": g.region_id, "roads": engine.nearest_roads(g, lat, lon, radius_m, limit)}

    # ---- learning (anonymous, consent-based) --------------------------------
    @app.post("/v1/events/journey-chosen", status_code=204)
    def journey_chosen(body: JourneyChosen):
        check_point(body.origin_lat, body.origin_lon)
        try:
            learning.record_journey_choice(conn, body.region, body.route_ids, body.change_stop_ids,
                                           (body.origin_lat, body.origin_lon), consent=body.consent)
        except learning.ConsentRequired as e:
            raise HTTPException(422, str(e))
        except ValueError as e:
            raise HTTPException(422, str(e))

    @app.post("/v1/events/ride-trace", status_code=204)
    def ride_trace(body: RideTrace):
        try:
            learning.record_trace(conn, body.region, body.route_id, body.points, consent=body.consent)
        except (learning.ConsentRequired, ValueError) as e:
            raise HTTPException(422, str(e))

    # ---- ads -----------------------------------------------------------------
    @app.get("/v1/ads/next")
    def ads_next(region: str, moment: str = "riding"):
        ad = ads.choose_ad(conn, region, moment)
        return {"ad": ad}          # {"ad": null} is normal: most of the time there is nothing to show

    @app.post("/v1/ads/{campaign_id}/{kind}", status_code=204)
    def ads_event(campaign_id: str, kind: str):
        try:
            ads.record_event(conn, campaign_id, kind)
        except KeyError:
            raise HTTPException(404, "Unknown campaign")
        except ValueError as e:
            raise HTTPException(422, str(e))

    if os.environ.get("HAMBA_DEMO_ADS") == "1" and conn.execute("SELECT COUNT(*) FROM ad_campaigns").fetchone()[0] == 0:
        ads.add_campaign(conn, id="demo-advertiser", advertiser="Demo Advertiser", headline="Your shop's special here",
                         click_url="https://example.com", start_date="2026-01-01", end_date="2030-12-31", is_demo=True)

    return app


app = create_app()
