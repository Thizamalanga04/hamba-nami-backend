"""Permit (operating licence) text -> DRAFT routes, for a human to confirm.

What the research says a permit holds (National Land Transport Regulations, reg 22;
Act s54): a detailed route description by street/road names, and the points where
passengers are picked up and dropped off. KZN gazette notices show the same text style:
"FROM <rank> ... TO <rank> ... ROUTE: D1620,MR25,P63 ...", sometimes with rank codes.

What a permit does NOT hold: GPS coordinates, intermediate rank/stop positions, fares.
And researchers found real taxis deviate from the licensed route description (UCT
Stellenbosch study). So a permit gives us a *claim* about a route, never a verified one.
Therefore: parse -> match to known stops -> DRAFT -> human confirms -> then it can load.

Privacy: permits carry the holder's name, SA ID number and phone. We redact those BEFORE
anything is returned, stored or logged. The image itself is never kept.
"""
from __future__ import annotations

import hashlib
import re
from datetime import date
from difflib import SequenceMatcher

from .loader import name_key, validate_pack

SA_ID = re.compile(r"\b\d{13}\b")
PHONE = re.compile(r"(?<!\d)(?:\+27|0)[1-9]\d[ -]?\d{3}[ -]?\d{4}(?!\d)")
ID_LINE = re.compile(r"(?im)^.*\bID\s*(?:NO|NUMBER)\b.*$")
LICENCE = re.compile(r"\b([A-Z]{2,6}KZN\d{5,}|[A-Z]{2,6}\d{6,})(?:/\d+)?\b")
ASSOC = re.compile(r"(?im)^\s*([A-Z0-9&' .\-]{3,60}?\bTAXI\s+(?:OWNERS\s+)?(?:ASSOCIATION|ASSOC\.?))\b")
CAPACITY = re.compile(r"\b(\d{1,2})\s*[xX]\s*(\d{1,2})\b")
RANK_CODE = re.compile(r"\(([A-Z]{3}\d{4})\)")
ROAD_CODE = re.compile(r"\b(?:MR|ZM|D|P|N|R)\s?\d{1,4}\b")
DATE_ANY = re.compile(r"\b(\d{4})[/-](\d{2})[/-](\d{2})\b|\b(\d{2})[/-](\d{2})[/-](\d{4})\b")
ROUTE_HEAD = re.compile(r"(?im)^\s*ROUTE\s*(\d+)\b[:.\-\s]*")

FROM_TO = [
    re.compile(r"(?is)\bFROM\s*\(?ORIGIN\)?\s*:?\s*(?P<a>.+?)\s*\bTO\s*:?\s*\(?DESTINATION\)?\s*:?\s*(?P<b>[^\n(]+)"),
    re.compile(r"(?is)\bFROM\s+(?P<a>[^\n,;:]{3,60}?)\s+TO\s+(?P<b>[^\n,;:(]{3,60})"),
    re.compile(r"(?im)^\s*(?:ROUTE\s*\d+\s*)?(?P<a>[A-Z][A-Za-z' .]{2,40}?)\s+(?:TO|-|–)\s+(?P<b>[A-Z][A-Za-z' .]{2,40})\s*$"),
]
NOISE = re.compile(r"(?i)\b(taxi|rank|terminus|no\.?\s*\d+|off\s*road|approved)\b")


def redact(text: str) -> str:
    text = ID_LINE.sub("[ID LINE REMOVED]", text)
    text = SA_ID.sub("[ID REDACTED]", text)
    return PHONE.sub("[PHONE REDACTED]", text)


def licence_ref(number: str) -> str:
    """One-way fingerprint so the same permit is not loaded twice; cannot be reversed."""
    return hashlib.sha256(("hamba-nami|" + number.upper().strip()).encode()).hexdigest()[:16]


def _clean_place(s: str) -> str:
    s = re.sub(r"\s+", " ", s).strip(" .,:;-")
    return RANK_CODE.sub("", s).strip()


def _find_dates(line: str) -> list[date]:
    out = []
    for m in DATE_ANY.finditer(line):
        try:
            if m.group(1):
                out.append(date(int(m.group(1)), int(m.group(2)), int(m.group(3))))
            else:
                out.append(date(int(m.group(6)), int(m.group(5)), int(m.group(4))))
        except ValueError:
            pass
    return out


def parse_permit_text(raw_text: str) -> dict:
    """Extract only what the app needs. Personal data is redacted first."""
    text = redact(raw_text)
    out: dict = {"redacted_text": text, "licence_number": None, "association": None,
                 "vehicles": None, "seats": None, "valid_to": None, "routes": [], "notes": []}

    m = LICENCE.search(text)
    if m:
        out["licence_number"] = m.group(0)
    m = ASSOC.search(text)
    if m:
        out["association"] = re.sub(r"\s+", " ", m.group(1)).strip()
    m = CAPACITY.search(text)
    if m:
        out["vehicles"], out["seats"] = int(m.group(1)), int(m.group(2))
    for line in text.splitlines():
        if re.search(r"(?i)valid\s*to|expir|until", line):
            ds = _find_dates(line)
            if ds:
                out["valid_to"] = max(ds).isoformat()
                break

    heads = list(ROUTE_HEAD.finditer(text))
    blocks: list[tuple[str, str]] = []
    if heads:
        for i, h in enumerate(heads):
            end = heads[i + 1].start() if i + 1 < len(heads) else len(text)
            blocks.append((f"Route {h.group(1)}", text[h.end():end]))
    else:
        blocks.append(("Route 1", text))

    for label, body in blocks:
        origin = dest = None
        for pat in FROM_TO:
            fm = pat.search(body)
            if fm:
                origin, dest = _clean_place(fm.group("a")), _clean_place(fm.group("b"))
                break
        via = [_clean_place(v) for v in re.findall(r"(?i)\bVIA\s+([A-Za-z' .]{3,40}?)(?=[,.;\n]|\bTO\b|$)", body)]
        out["routes"].append({
            "label": label, "origin_text": origin, "destination_text": dest,
            "via_text": via, "road_codes": sorted(set(c.replace(" ", "") for c in ROAD_CODE.findall(body))),
            "rank_codes": RANK_CODE.findall(body),
            "description": re.sub(r"\s+", " ", body).strip()[:600],
            "confidence": "medium" if origin and dest else "low",
        })
    if not any(r["origin_text"] for r in out["routes"]):
        out["notes"].append("No origin/destination found: photo may be unreadable or the layout is new. "
                            "Fill the route in by hand.")
    return out


def match_stop(text: str | None, stops: list[dict], accept: float = 0.88, suggest: float = 0.6) -> dict:
    """Match a place name from a permit to a known stop. Never invents a stop."""
    if not text:
        return {"status": "missing", "stop_id": None, "candidates": []}
    key = name_key(NOISE.sub(" ", text)).strip()
    scored = []
    for s in stops:
        sk = name_key(NOISE.sub(" ", s["name"])).strip()
        score = max(SequenceMatcher(None, key, sk).ratio(),
                    0.9 if key and (key in sk or sk in key) and min(len(key), len(sk)) >= 4 else 0)
        scored.append((score, s["id"], s["name"]))
    scored.sort(reverse=True)
    cands = [{"stop_id": i, "name": n, "score": round(sc, 2)} for sc, i, n in scored[:3] if sc >= suggest]
    if cands and cands[0]["score"] >= accept and (len(cands) == 1 or cands[0]["score"] - cands[1]["score"] >= 0.05):
        return {"status": "matched", "stop_id": cands[0]["stop_id"], "candidates": cands}
    return {"status": "needs_review" if cands else "unknown", "stop_id": None, "candidates": cands}


def build_draft(parsed: dict, stops: list[dict]) -> dict:
    """Turn parsed permit text into a draft that states, honestly, what is still unknown."""
    routes = []
    for r in parsed["routes"]:
        a, b = match_stop(r["origin_text"], stops), match_stop(r["destination_text"], stops)
        issues = []
        for side, m, txt in (("origin", a, r["origin_text"]), ("destination", b, r["destination_text"])):
            if m["status"] == "missing":
                issues.append(f"{side}: not found on the permit text")
            elif m["status"] != "matched":
                issues.append(f"{side} '{txt}': {'pick the right stop' if m['candidates'] else 'no such stop yet: add it with a GPS point taken at the rank'}")
        issues += ["fare: not on a permit, get it from the association",
                   "stops between origin and destination: not on a permit, get them from the association or ride the route"]
        routes.append({**{k: r[k] for k in ("label", "origin_text", "destination_text", "via_text",
                                            "road_codes", "rank_codes", "description")},
                       "origin": a, "destination": b, "issues": issues,
                       "status": "needs_review", "parse_confidence": r["confidence"]})
    return {
        "source": "operating-licence",
        "licence_ref": licence_ref(parsed["licence_number"]) if parsed["licence_number"] else None,
        "association": parsed["association"], "vehicles": parsed["vehicles"], "seats": parsed["seats"],
        "valid_to": parsed["valid_to"], "routes": routes, "notes": parsed["notes"],
        "disclaimer": "A permit describes the LICENSED route. Real taxis can differ (ranks move, routes drift). "
                      "Nothing here is verified until a person confirms it.",
    }


def confirm_draft(draft: dict, decisions: dict[int, dict], *, verified_on: str, verified_by: str,
                  existing_pack: dict) -> dict:
    """Merge human-confirmed routes into a region pack. Raises if anything is unresolved.

    decisions[i] = {"from": stop_id, "to": stop_id, "via_stops": [stop_id,...], "fare_zar": 12.0,
                    "hand_signal": optional}
    """
    pack = {**existing_pack, "routes": list(existing_pack.get("routes", []))}
    for i, r in enumerate(draft["routes"]):
        d = decisions.get(i)
        if d is None:
            continue                                   # not confirmed: left out, stays a draft
        missing = [k for k in ("from", "to", "fare_zar") if d.get(k) is None]
        if missing:
            raise ValueError(f"route {i}: still missing {', '.join(missing)}")
        seq = [d["from"], *d.get("via_stops", []), d["to"]]
        rid = re.sub(r"[^a-z0-9]+", "-", f"{d['from']}-{d['to']}".lower()).strip("-")
        if any(x["id"] == rid for x in pack["routes"]):
            raise ValueError(f"route {rid!r} already exists; edit it instead of loading it twice")
        pack["routes"].append({
            "id": rid, "name": f"{r['origin_text'] or d['from']} - {r['destination_text'] or d['to']}",
            "association": draft.get("association"), "fare_zar": d["fare_zar"],
            "last_verified": verified_on, "hand_signal": d.get("hand_signal"), "stops": seq,
            "source": "operating-licence", "licence_ref": draft.get("licence_ref"),
            "verified_by": verified_by,
        })
    errs = validate_pack(pack)
    if errs:
        raise ValueError("Pack would be invalid:\n- " + "\n- ".join(errs))
    return pack
