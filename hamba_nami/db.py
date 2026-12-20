"""SQLite storage.

SQLite is a single file: R0/month, no server, trivially backed up by copying it.
The schema deliberately mirrors GTFS (stops / routes / stop_times-ish) so that
data can later be imported from, or exported to, GTFS, and so that moving to
Postgres later is a find-and-replace job rather than a redesign.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

SCHEMA = """
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS regions (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    min_lon      REAL NOT NULL,
    min_lat      REAL NOT NULL,
    max_lon      REAL NOT NULL,
    max_lat      REAL NOT NULL,
    data_status  TEXT NOT NULL,           -- 'demo-placeholder' | 'field-verified' | ...
    defaults_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS stops (
    region_id TEXT NOT NULL REFERENCES regions(id) ON DELETE CASCADE,
    id        TEXT NOT NULL,
    name      TEXT NOT NULL,
    name_key  TEXT NOT NULL,              -- lower-case, accent-free, for search
    kind      TEXT NOT NULL CHECK (kind IN ('rank','stop')),
    lat       REAL NOT NULL,
    lon       REAL NOT NULL,
    PRIMARY KEY (region_id, id)
);
CREATE INDEX IF NOT EXISTS idx_stops_name ON stops(region_id, name_key);
CREATE INDEX IF NOT EXISTS idx_stops_geo  ON stops(region_id, lat, lon);

CREATE TABLE IF NOT EXISTS routes (
    region_id     TEXT NOT NULL REFERENCES regions(id) ON DELETE CASCADE,
    id            TEXT NOT NULL,
    name          TEXT NOT NULL,
    association   TEXT,
    fare_zar      REAL,                   -- flat fare for the whole route, NULL = unknown
    last_verified TEXT,                   -- ISO date; NULL = never verified
    hand_signal   TEXT,                   -- optional: how to hail it without speaking
    oneway        INTEGER NOT NULL DEFAULT 0,
    avg_speed_kmh REAL,
    shape_json    TEXT NOT NULL,          -- GeoJSON LineString coordinates [[lon,lat],...]
    shape_source  TEXT NOT NULL,          -- 'surveyed' | 'straight-lines-between-stops'
    source        TEXT NOT NULL DEFAULT 'manual',   -- 'manual' | 'operating-licence' | 'association' | 'field-survey'
    licence_ref   TEXT,                   -- one-way hash of a licence number (dedupe only, never reversible)
    PRIMARY KEY (region_id, id)
);

CREATE TABLE IF NOT EXISTS route_stops (
    region_id TEXT NOT NULL,
    route_id  TEXT NOT NULL,
    seq       INTEGER NOT NULL,
    stop_id   TEXT NOT NULL,
    PRIMARY KEY (region_id, route_id, seq),
    FOREIGN KEY (region_id, route_id) REFERENCES routes(region_id, id) ON DELETE CASCADE,
    FOREIGN KEY (region_id, stop_id)  REFERENCES stops(region_id, id)  ON DELETE CASCADE
);

-- Learning from real use. ANONYMOUS by design: no user id, no device id, coarse locations.
CREATE TABLE IF NOT EXISTS usage_journeys (
    region_id   TEXT NOT NULL,
    route_sig   TEXT NOT NULL,            -- 'route-a>route-b'
    change_sig  TEXT NOT NULL,            -- stops where the commuter changed taxis
    origin_cell TEXT NOT NULL,            -- ~550 m grid cell, not an address
    hour        INTEGER NOT NULL,
    dow         INTEGER NOT NULL,
    day         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_journeys ON usage_journeys(region_id, day);

CREATE TABLE IF NOT EXISTS usage_trace_cells (
    region_id TEXT NOT NULL,
    route_id  TEXT NOT NULL,
    cell_lat  INTEGER NOT NULL,           -- ~55 m grid
    cell_lon  INTEGER NOT NULL,
    trips     INTEGER NOT NULL DEFAULT 0, -- number of separate rides that passed through this cell
    last_day  TEXT NOT NULL,
    PRIMARY KEY (region_id, route_id, cell_lat, cell_lon)
);

-- Advertising slot (backend only for now; shops are onboarded by the owner).
CREATE TABLE IF NOT EXISTS ad_campaigns (
    id         TEXT PRIMARY KEY,
    advertiser TEXT NOT NULL,
    headline   TEXT NOT NULL,
    body       TEXT,
    image_url  TEXT,
    click_url  TEXT NOT NULL,
    region_id  TEXT,                      -- NULL = all regions
    start_date TEXT NOT NULL,
    end_date   TEXT NOT NULL,
    weight     INTEGER NOT NULL DEFAULT 1,
    status     TEXT NOT NULL DEFAULT 'active',
    is_demo    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ad_stats (
    campaign_id TEXT NOT NULL,
    day         TEXT NOT NULL,
    impressions INTEGER NOT NULL DEFAULT 0,
    clicks      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (campaign_id, day)
);
"""


def connect(path: str | Path = ":memory:") -> sqlite3.Connection:
    conn = sqlite3.connect(str(path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(SCHEMA)
    return conn
