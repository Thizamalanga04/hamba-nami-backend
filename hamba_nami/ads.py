"""Ad slot: one small, labelled, skippable banner while a commuter is RIDING.

Principles
- Never in the way: only `moment == "riding"`. Never while planning, waiting, approaching a stop
  or changing taxis (the moments where a distraction could make someone miss their stop).
- Always labelled "Sponsored". Shown ~3 seconds, dismissible, at most a few per ride.
- No profiling: the only targeting is region + date window. No personal data is used or stored.
- Money side: per-campaign daily impression and click counts, so shops can be invoiced.
- The advertiser dashboard / onboarding is not built yet. Campaigns are added with add_campaign().
"""
from __future__ import annotations

import random
import re
import sqlite3
from datetime import date

ALLOWED_MOMENTS = {"riding"}
DISPLAY_SECONDS = 3
MAX_PER_RIDE = 3
MIN_GAP_SECONDS = 300


def add_campaign(conn: sqlite3.Connection, *, id: str, advertiser: str, headline: str, click_url: str,
                 start_date: str, end_date: str, body: str | None = None, image_url: str | None = None,
                 region_id: str | None = None, weight: int = 1, is_demo: bool = False) -> None:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{2,40}", id):
        raise ValueError("id: 3-41 chars, lowercase letters, digits and dashes")
    if not (3 <= len(headline) <= 60) or (body and len(body) > 120):
        raise ValueError("headline must be 3-60 characters and body at most 120 (it is a small banner)")
    for u in (click_url, image_url):
        if u and not u.startswith("https://"):
            raise ValueError("urls must be https")
    if date.fromisoformat(end_date) < date.fromisoformat(start_date):
        raise ValueError("end_date is before start_date")
    if not 1 <= weight <= 10:
        raise ValueError("weight must be 1-10")
    with conn:
        conn.execute("INSERT INTO ad_campaigns VALUES (?,?,?,?,?,?,?,?,?,?,'active',?)",
                     (id, advertiser, headline, body, image_url, click_url, region_id, start_date, end_date,
                      weight, int(is_demo)))


def choose_ad(conn: sqlite3.Connection, region_id: str, moment: str, today: date | None = None,
              rng: random.Random | None = None) -> dict | None:
    if moment not in ALLOWED_MOMENTS:
        return None
    day = (today or date.today()).isoformat()
    rows = conn.execute(
        "SELECT * FROM ad_campaigns WHERE status='active' AND start_date<=? AND end_date>=? "
        "AND (region_id IS NULL OR region_id=?)", (day, day, region_id)).fetchall()
    if not rows:
        return None
    pick = (rng or random).choices(rows, weights=[r["weight"] for r in rows], k=1)[0]
    return {"campaign_id": pick["id"], "label": "Sponsored", "advertiser": pick["advertiser"],
            "headline": pick["headline"], "body": pick["body"], "image_url": pick["image_url"],
            "click_url": pick["click_url"], "placement": "ride-banner", "display_seconds": DISPLAY_SECONDS,
            "dismissible": True, "max_per_ride": MAX_PER_RIDE, "min_gap_seconds": MIN_GAP_SECONDS,
            "is_demo": bool(pick["is_demo"])}


def record_event(conn: sqlite3.Connection, campaign_id: str, kind: str, today: date | None = None) -> None:
    if kind not in ("impression", "click"):
        raise ValueError("kind must be impression or click")
    if conn.execute("SELECT 1 FROM ad_campaigns WHERE id=?", (campaign_id,)).fetchone() is None:
        raise KeyError(campaign_id)
    col = "impressions" if kind == "impression" else "clicks"
    day = (today or date.today()).isoformat()
    with conn:
        conn.execute(f"INSERT INTO ad_stats(campaign_id, day, {col}) VALUES (?,?,1) "
                     f"ON CONFLICT(campaign_id, day) DO UPDATE SET {col} = {col} + 1", (campaign_id, day))


def report(conn: sqlite3.Connection, campaign_id: str) -> dict:
    r = conn.execute("SELECT COALESCE(SUM(impressions),0) i, COALESCE(SUM(clicks),0) c FROM ad_stats WHERE campaign_id=?",
                     (campaign_id,)).fetchone()
    return {"impressions": r["i"], "clicks": r["c"], "ctr": round(r["c"] / r["i"], 4) if r["i"] else None}
