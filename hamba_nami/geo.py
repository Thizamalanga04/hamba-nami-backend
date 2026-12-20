"""Small geography helpers. Pure Python, no dependencies."""
from __future__ import annotations

import math

EARTH_RADIUS_M = 6_371_008.8


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in metres between two WGS84 points."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = p2 - p1
    dlmb = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(a))


def in_bbox(lat: float, lon: float, bbox: tuple[float, float, float, float]) -> bool:
    """bbox = (min_lon, min_lat, max_lon, max_lat), the GeoJSON order."""
    min_lon, min_lat, max_lon, max_lat = bbox
    return min_lat <= lat <= max_lat and min_lon <= lon <= max_lon


# Rough outer limits of South Africa (incl. Lesotho/Eswatini); used only to reject
# obviously wrong coordinates (e.g. lat/lon swapped), never for routing.
ZA_BBOX = (16.3, -35.0, 33.1, -22.0)


# ---------------------------------------------------------------------------
# Polyline helpers: how we find "the nearest road the taxi actually drives".
# ---------------------------------------------------------------------------
def _xy(lat: float, lon: float, lat0: float) -> tuple[float, float]:
    """Flat local metres around lat0; accurate to well under 1% over a few km."""
    return lon * math.cos(math.radians(lat0)) * 111_320.0, lat * 110_540.0


def polyline_cum(coords: list[list[float]]) -> list[float]:
    """Cumulative metres along [[lon,lat],...]; cum[i] = distance from the start to vertex i."""
    cum = [0.0]
    for (lo1, la1), (lo2, la2) in zip(coords, coords[1:]):
        cum.append(cum[-1] + haversine_m(la1, lo1, la2, lo2))
    return cum


def project_to_polyline(lat: float, lon: float, coords: list[list[float]], cum: list[float]):
    """Nearest point on the line. Returns (distance_m, along_m, lat, lon)."""
    px, py = _xy(lat, lon, lat)
    best = None
    for i in range(len(coords) - 1):
        (lo1, la1), (lo2, la2) = coords[i], coords[i + 1]
        ax, ay = _xy(la1, lo1, lat)
        bx, by = _xy(la2, lo2, lat)
        dx, dy = bx - ax, by - ay
        seg2 = dx * dx + dy * dy
        t = 0.0 if seg2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / seg2))
        d = math.hypot(px - (ax + t * dx), py - (ay + t * dy))
        if best is None or d < best[0]:
            best = (d, i, t)
    d, i, t = best  # type: ignore[misc]
    along = cum[i] + t * (cum[i + 1] - cum[i])
    return (d, along, coords[i][1] + t * (coords[i + 1][1] - coords[i][1]),
            coords[i][0] + t * (coords[i + 1][0] - coords[i][0]))


def point_at(coords: list[list[float]], cum: list[float], dist: float) -> list[float]:
    """[lon, lat] at `dist` metres along the line."""
    dist = max(0.0, min(dist, cum[-1]))
    for i in range(len(coords) - 1):
        if dist <= cum[i + 1] or i == len(coords) - 2:
            seg = cum[i + 1] - cum[i]
            t = 0.0 if seg == 0 else (dist - cum[i]) / seg
            return [coords[i][0] + t * (coords[i + 1][0] - coords[i][0]),
                    coords[i][1] + t * (coords[i + 1][1] - coords[i][1])]
    return list(coords[-1])


def slice_polyline(coords: list[list[float]], cum: list[float], d0: float, d1: float) -> list[list[float]]:
    """The stretch of line between two distances, in travel order (handles d0 > d1)."""
    lo, hi = (d0, d1) if d0 <= d1 else (d1, d0)
    pts = [point_at(coords, cum, lo)]
    pts += [list(coords[k]) for k in range(len(coords)) if lo < cum[k] < hi]
    pts.append(point_at(coords, cum, hi))
    return pts if d0 <= d1 else pts[::-1]
