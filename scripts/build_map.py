"""Build everything the web app's map needs, from open data, for one area.

    pip install -r requirements-map.txt        # pyarrow, shapely
    # tippecanoe 2.x must be on PATH (brew install tippecanoe / build from github.com/felt/tippecanoe)
    python scripts/build_map.py                # writes web/tiles, web/data/network.json, web/data/places.json, web/data/walk/, web/data/roads.json

Data: Overture Maps (https://overturemaps.org, built largely from OpenStreetMap, ODbL; keep the credit).
Downloads are cached in build/overture/ so re-runs are fast.

Taxi routes: minibus-taxi routes in Durban south are NOT in OpenStreetMap or Overture (checked Dec 2026:
only road numbers like R102/N2/N3). So, like ride-hailing apps do, each corridor is ESTIMATED by routing
along the road network between a suburb pick-up area and a real rank, preferring main roads (taxis stay on
main roads to collect passengers) and obeying one-way streets. Every estimated line is marked
status="estimated" and the app says so. Riders' GPS traces (the app's ride recorder) are how lines get
confirmed or corrected.
"""
import heapq, json, math, os, re, shutil, subprocess, sys, time
from collections import Counter, defaultdict
from pathlib import Path

import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.fs as pf
import pyarrow.parquet as pq
import shapely.wkb as wkb
from shapely.geometry import LineString, mapping

from stamp_walk import stamp_walk  # scripts/ is on the path: this file is run as scripts/build_map.py

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / 'build' / 'overture'
WEB = ROOT / 'web'
RELEASE = os.environ.get('OVERTURE_RELEASE', '2026-12-16.0')
W, S, E, N = 30.84, -30.00, 31.07, -29.82          # Montwood (Montclair, Woodlands, Yellowwood Park, Woodhaven) to the CBD

# --- what to estimate -------------------------------------------------------------------------------
PICKUPS = {   # suburb centres (Overture divisions); snapped to the nearest main road
    'montclair': ('Montclair', -29.91972, 30.96528),
    'woodlands': ('Woodlands', -29.92634, 30.95707),
    'yellowwood': ('Yellowwood Park', -29.92000, 30.93694),
    'woodhaven': ('Woodhaven', -29.92389, 30.94556),
}
HUBS = {      # real ranks from Overture places
    'cbd': ('Durban CBD (Warwick ranks)', -29.85890, 31.01050),        # cluster: Clermont & Folweni, Chesterville, Ixopo ranks
    'chatsworth': ('Chatsworth Centre Taxi Rank', -29.91256, 30.88249),
}
CORRIDORS = [(p, h) for p in PICKUPS for h in HUBS]

# --- helpers -------------------------------------------------------------------------------------------
def metres(a, b):
    k = math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot((b[0] - a[0]) * 111320 * k, (b[1] - a[1]) * 110540)

def fetch(theme, typ):
    out = CACHE / f'{typ}.parquet'
    if out.exists():
        return pq.read_table(out)
    CACHE.mkdir(parents=True, exist_ok=True)
    kw = {'proxy_options': os.environ['HTTPS_PROXY']} if os.environ.get('HTTPS_PROXY') else {}
    fs = pf.S3FileSystem(anonymous=True, region='us-west-2', **kw)
    d = ds.dataset(f'overturemaps-us-west-2/release/{RELEASE}/theme={theme}/type={typ}/', filesystem=fs, format='parquet')
    f = (pc.field('bbox', 'xmin') < E) & (pc.field('bbox', 'xmax') > W) & (pc.field('bbox', 'ymin') < N) & (pc.field('bbox', 'ymax') > S)
    t0 = time.time(); tb = d.to_table(filter=f); pq.write_table(tb, out)
    print(f'  fetched {typ}: {tb.num_rows} rows in {time.time() - t0:.0f}s')
    return tb

def name_of(r):
    return ((r.get('names') or {}).get('primary') or '').strip()

def r5(c):
    return [round(c[0], 5), round(c[1], 5)]

# --- 1. roads -> graph -------------------------------------------------------------------------------
CAR = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'unknown'}
ALIASES = {'cbd': ['Warwick Junction taxi ranks', 'Durban CBD taxi ranks', 'Town (Durban CBD)']}
NO_STOP = {'motorway'}            # taxis cannot pick up or drop off on a freeway (or its ramps)
FACTOR = {'motorway': .85, 'trunk': .85, 'primary': .9, 'secondary': 1.0, 'tertiary': 1.1, 'unclassified': 1.6,
          'residential': 2.2, 'living_street': 4, 'service': 6, 'unknown': 3}
MAIN = {'trunk', 'primary', 'secondary', 'tertiary'}
VEH = {'motor_vehicle', 'vehicle', 'car', 'motorcar', 'bus', 'psv', 'hgv'}

def directions(restr):
    """(forward_ok, backward_ok, private) for a car, from Overture access_restrictions."""
    fwd = bwd = True; private = False
    for r in restr or []:
        w = r.get('when') or {}
        if r.get('access_type') == 'allowed' and 'as_private' in (w.get('recognized') or []):
            private = True
        if r.get('access_type') != 'denied':
            continue
        modes = set(w.get('mode') or [])
        if modes and not modes & VEH:
            continue                               # a foot/bicycle-only rule
        if w.get('during') or w.get('using') or w.get('recognized'):
            continue                               # time windows etc.: ignore (stay usable)
        h = w.get('heading')
        if h == 'backward': bwd = False
        elif h == 'forward': fwd = False
        else: fwd = bwd = False
    return fwd, bwd, private

def build_graph(seg):
    nodes = {}                                     # connector id -> (lon, lat)
    adj = defaultdict(list)                        # node -> [(cost, nbr, edge index, reversed)]
    edges = []                                     # (coords, name, class, length)
    cls_at = defaultdict(set)
    for r in seg.select(['subtype', 'class', 'subclass', 'names', 'routes', 'connectors', 'access_restrictions', 'geometry']).to_pylist():
        if r['subtype'] != 'road' or r['class'] not in CAR or not r['connectors']:
            continue
        g = list(wkb.loads(r['geometry']).coords)
        cum = [0.0]
        for i in range(1, len(g)): cum.append(cum[-1] + metres(g[i - 1], g[i]))
        tot = cum[-1] or 1e-9
        fwd, bwd, private = directions(r['access_restrictions'])
        if not (fwd or bwd): continue
        ref = next((x.get('ref') for x in (r['routes'] or []) if x.get('ref')), None)
        nm = name_of(r) or ref or ''
        cons = sorted(r['connectors'], key=lambda c: c['at'])
        for a, b in zip(cons, cons[1:]):
            s0, s1 = a['at'] * tot, b['at'] * tot
            pts = [interp(g, cum, s0)] + [g[i] for i in range(len(g)) if s0 < cum[i] < s1] + [interp(g, cum, s1)]
            L = s1 - s0
            if L <= 0: continue
            nodes[a['connector_id']] = pts[0]; nodes[b['connector_id']] = pts[-1]
            cls = r['class']; cls_at[a['connector_id']].add(cls); cls_at[b['connector_id']].add(cls)
            if r['subclass'] == 'link': cls_key = 'secondary'
            else: cls_key = cls
            cost = L * FACTOR[cls_key] * (8 if private else 1)
            ei = len(edges); edges.append((pts, nm, cls, L))
            if fwd: adj[a['connector_id']].append((cost, b['connector_id'], ei, False))
            if bwd: adj[b['connector_id']].append((cost, a['connector_id'], ei, True))
    return nodes, adj, edges, cls_at

def interp(g, cum, s):
    for i in range(1, len(g)):
        if cum[i] >= s:
            t = (s - cum[i - 1]) / ((cum[i] - cum[i - 1]) or 1e-9)
            return (g[i - 1][0] + (g[i][0] - g[i - 1][0]) * t, g[i - 1][1] + (g[i][1] - g[i - 1][1]) * t)
    return g[-1]

def snap(nodes, cls_at, adj, lat, lon):
    """Nearest node on a main road that has a way out and a way in."""
    has_in = {n for lst in adj.values() for _, n, _, _ in lst}
    best = min((metres((lon, lat), p), n) for n, p in nodes.items() if cls_at[n] & MAIN and adj.get(n) and n in has_in)
    return best[1], best[0]

def dijkstra(adj, src, dst):
    dist, prev, pq_ = {src: 0}, {}, [(0, src)]
    while pq_:
        d, u = heapq.heappop(pq_)
        if u == dst: break
        if d > dist.get(u, 1e18): continue
        for c, v, ei, rev in adj.get(u, ()):
            nd = d + c
            if nd < dist.get(v, 1e18):
                dist[v] = nd; prev[v] = (u, ei, rev); heapq.heappush(pq_, (nd, v))
    if dst not in prev: return None
    path, v = [], dst
    while v != src:
        u, ei, rev = prev[v]; path.append((ei, rev)); v = u
    return path[::-1]

def line_from(path, edges):
    coords, names, roads, nostop = [], [], [], []
    for ei, rev in path:
        pts, nm, cls, L = edges[ei]
        pts = pts[::-1] if rev else pts
        simp = list(LineString(pts).simplify(0.00002).coords) if len(pts) > 2 else pts
        for j, p in enumerate(simp):
            if coords and j == 0: continue                      # shared joint
            if coords: nostop.append(cls in NO_STOP)            # the piece of road leading to this point
            coords.append(r5(p)); names.append(nm)
        if nm and (not roads or roads[-1][0] != nm): roads.append([nm, L])
        elif nm: roads[-1][1] += L
    via = []
    for nm, L in roads:                                        # main roads you'd recognise, in order
        if L >= 400 and nm not in via: via.append(nm)
    table = sorted(set(names)); idx = {n: i for i, n in enumerate(table)}
    ranges, start = [], None                                   # freeway stretches as [first piece, end) ranges
    for i, f in enumerate(nostop + [False]):
        if f and start is None: start = i
        elif not f and start is not None: ranges.append([start, i]); start = None
    return coords, [idx[n] for n in names], table, via, ranges

def build_network(seg, places):
    print('2/5 Estimating taxi corridors on the road network')
    nodes, adj, edges, cls_at = build_graph(seg)
    print(f'  graph: {len(nodes)} junctions, {len(edges)} road pieces')
    ends = {}
    for k, (nm, la, lo) in {**PICKUPS, **HUBS}.items():
        n, d = snap(nodes, cls_at, adj, la, lo); ends[k] = n
        print(f'  {nm}: snapped {d:.0f} m to a main road')
    lines = []
    for p, h in CORRIDORS:
        for a, b in ((p, h), (h, p)):
            path = dijkstra(adj, ends[a], ends[b])
            if not path: print('  no road path', a, b); continue
            coords, ni, table, via, nostop = line_from(path, edges)
            A = (PICKUPS.get(a) or HUBS.get(a))[0]; B = (PICKUPS.get(b) or HUBS.get(b))[0]
            length = sum(metres(coords[i - 1], coords[i]) for i in range(1, len(coords)))
            lines.append({'id': f'{a}-{b}', 'corridor': f'{p}-{h}', 'from': a, 'to': b, 'name': f'{A} \u2192 {B}',
                          'toward': B, 'via': via[:6], 'status': 'estimated', 'length_m': round(length),
                          'coords': coords, 'names': ni, 'roads': table, 'nostop': nostop})
            print(f'  {A} -> {B}: {length / 1000:.1f} km via {", ".join(via[:5])}')
    stops = []
    for k, (nm, la, lo) in PICKUPS.items():
        q = nodes[ends[k]]
        stops.append({'id': k, 'name': nm + ' pick-up', 'kind': 'pickup', 'lat': round(q[1], 6), 'lon': round(q[0], 6), 'status': 'estimated'})
    for k, (nm, la, lo) in HUBS.items():
        q = nodes[ends[k]]
        stops.append({'id': k, 'name': nm, 'kind': 'hub', 'lat': round(q[1], 6), 'lon': round(q[0], 6), 'status': 'rank-in-overture'})
    ranks = []
    for r in places:
        nm = name_of(r)
        if re.search(r'\brank\b', nm, re.I) and not re.search(r'supermarket|liquor|metrics|shoprite|rank market', nm, re.I):
            g = wkb.loads(r['geometry'])
            ranks.append({'name': nm, 'lat': round(g.y, 6), 'lon': round(g.x, 6), 'confidence': round(r.get('confidence') or 0, 2)})
    return {'version': 1, 'built': time.strftime('%Y-%m-%d'), 'source': f'Overture Maps {RELEASE} (OpenStreetMap contributors, ODbL)',
            'bbox': [W, S, E, N], 'status_note': 'Taxi lines are ESTIMATED from the road network. Ranks come from Overture places and are unverified.',
            'stops': stops, 'ranks': ranks, 'lines': lines}

# --- 2. search index --------------------------------------------------------------------------------
def build_places(seg, places, divs, infra, network):
    print('3/5 Search index')
    areas = []
    for r in divs:
        if r['subtype'] in ('locality', 'macrohood', 'neighborhood', 'microhood') and not name_of(r).startswith('eThekwini Ward'):
            g = wkb.loads(r['geometry']); areas.append((name_of(r), g.x, g.y, r['subtype']))
    def area(lon, lat):
        return min(areas, key=lambda a: (a[1] - lon) ** 2 + (a[2] - lat) ** 2)[0] if areas else ''
    out, seen = [], set()
    def add(name, kind, lon, lat, sub, cat=''):
        if not name or not (W <= lon <= E and S <= lat <= N): return
        k = (name.lower(), kind, round(lat, 3), round(lon, 3))
        near = (name.lower(), round(lat, 2), round(lon, 2))      # a business pin that repeats a rank, station or suburb nearby
        if k in seen or (kind == 'p' and near in seen): return
        seen.add(k); seen.add(near); out.append([name, kind, round(lat, 6), round(lon, 6), sub, cat])
    for nm, lon, lat, st in areas: add(nm, 's', lon, lat, '', 'Suburb' if st != 'locality' else 'Area')
    for st in network['stops']:                    # the taxi hubs our routes end at, with the names people use for them
        if st['kind'] != 'hub': continue
        for nm in [st['name']] + ALIASES.get(st['id'], []): add(nm, 'r', st['lon'], st['lat'], area(st['lon'], st['lat']), 'Taxi rank')
    for r in network['ranks']: add(r['name'], 'r', r['lon'], r['lat'], area(r['lon'], r['lat']), 'Taxi rank')
    streets = defaultdict(list)
    for r in seg.select(['subtype', 'class', 'names', 'geometry']).to_pylist():
        nm = name_of(r)
        if r['subtype'] != 'road' or not nm or r['class'] in ('service', 'footway', 'path', 'steps', 'track', 'bridleway'): continue
        g = wkb.loads(r['geometry']); m = g.interpolate(0.5, normalized=True)
        streets[(nm, area(m.x, m.y))].append((g.length, m.x, m.y))
    for (nm, ar), lst in streets.items():
        _, x, y = max(lst); add(nm, 't', x, y, ar, 'Street')
    for r in infra:
        if r['class'] in ('railway_station', 'bus_station') and name_of(r):
            g = wkb.loads(r['geometry']).centroid; add(name_of(r), 'b', g.x, g.y, area(g.x, g.y), 'Station' if r['class'] == 'railway_station' else 'Bus station')
    for r in places:
        if (r.get('confidence') or 0) < 0.5 or not name_of(r): continue
        g = wkb.loads(r['geometry'])
        cat = (r.get('basic_category') or '').replace('_', ' ')
        add(name_of(r), 'p', g.x, g.y, area(g.x, g.y), cat)
    print(f'  {len(out)} searchable names ({Counter(o[1] for o in out)})')
    return {'version': 1, 'fields': ['name', 'kind', 'lat', 'lon', 'area', 'category'], 'kinds': {'s': 'suburb', 'r': 'rank', 't': 'street', 'b': 'station', 'p': 'place'}, 'rows': out}

# --- 2a. named road map for the owner's permit tool ----------------------------------------------------------
# Every road a taxi can drive, with its name, route number (M7, N2, R102...) and one-way rules, so the owner page
# (web/owner.html) can draw a permit's route along the real roads. Only the owner page downloads it.
def build_roads(seg):
    print('2a/5 Named road map (owner permit tool)')
    names, refs, classes = {'': 0}, {'': 0}, {}
    def idx(d, k):
        if k not in d: d[k] = len(d)
        return d[k]
    nodes, edges = {}, []
    for r in seg.select(['subtype', 'class', 'subclass', 'names', 'routes', 'connectors', 'access_restrictions', 'geometry']).to_pylist():
        if r['subtype'] != 'road' or r['class'] not in CAR or not r['connectors']: continue
        if r['subclass'] in ('parking_aisle', 'driveway'): continue
        fwd, bwd, private = directions(r['access_restrictions'])
        if not (fwd or bwd) or private: continue
        g = list(wkb.loads(r['geometry']).coords)
        cum = [0.0]
        for i in range(1, len(g)): cum.append(cum[-1] + metres(g[i - 1], g[i]))
        tot = cum[-1] or 1e-9
        ref = next((x.get('ref') for x in (r['routes'] or []) if x.get('ref')), '') or ''
        nm, rf = idx(names, name_of(r)), idx(refs, ref)
        cl = idx(classes, r['class'] + ('_link' if r['subclass'] == 'link' else ''))
        cons = sorted(r['connectors'], key=lambda c: c['at'])
        for a, b in zip(cons, cons[1:]):
            s0, s1 = a['at'] * tot, b['at'] * tot
            if s1 - s0 <= 0.3: continue
            pts = [interp(g, cum, s0)] + [g[i] for i in range(len(g)) if s0 < cum[i] < s1] + [interp(g, cum, s1)]
            A, B = a['connector_id'], b['connector_id']
            nodes.setdefault(A, pts[0]); nodes.setdefault(B, pts[-1])
            edges.append([A, B, 0 if fwd and bwd else 1 if fwd else 2, nm, rf, cl, pts])
    ids = {}
    flat_nodes = []
    def nid(c):
        if c not in ids:
            ids[c] = len(ids); p = nodes[c]; flat_nodes.extend([int(round(p[0] * 1e5)), int(round(p[1] * 1e5))])
        return ids[c]
    out_e = []
    for A, B, d, nm, rf, cl, pts in edges:
        a, b = nid(A), nid(B)
        simp = list(LineString(pts).simplify(0.00002).coords) if len(pts) > 2 else pts
        x0, y0 = flat_nodes[2 * a], flat_nodes[2 * a + 1]; flat = []
        for p in simp[1:-1]:
            x, y = int(round(p[0] * 1e5)), int(round(p[1] * 1e5)); flat += [x - x0, y - y0]; x0, y0 = x, y
        out_e.append([a, b, d, nm, rf, cl] + ([flat] if flat else []))
    inv = lambda d: [k for k, _ in sorted(d.items(), key=lambda kv: kv[1])]
    data = {'version': 1, 'scale': 1e5, 'source': f'Overture Maps {RELEASE} (OpenStreetMap contributors, ODbL)',
            'note': 'n = [lon*1e5, lat*1e5, ...] per junction; e = [a, b, oneway (0 both ways, 1 only a->b, 2 only b->a), name, ref, class, [bends as steps from a]]',
            'names': inv(names), 'refs': inv(refs), 'classes': inv(classes), 'n': flat_nodes, 'e': out_e}
    txt = json.dumps(data, separators=(',', ':'))
    (WEB / 'data' / 'roads.json').write_text(txt)
    print(f'  {len(ids)} junctions, {len(out_e)} road pieces, {len(names)} road names, {len(refs)} route numbers, {len(txt) / 1e6:.1f} MB')

# --- 2b. walking network ---------------------------------------------------------------------------------
# Every street and footpath you can walk (no freeways), so walks on the map follow real roads, not straight lines.
# Split into square cells so a phone downloads only the few cells around a trip.
WALK_COST = {'footway': .95, 'path': .95, 'pedestrian': .95, 'steps': 1.3, 'track': 1.2, 'bridleway': 1.2, 'living_street': 1,
             'residential': 1, 'service': 1.1, 'unclassified': 1, 'tertiary': 1.05, 'secondary': 1.1, 'primary': 1.15,
             'trunk': 1.3, 'unknown': 1.1}
CELL = 0.02                                        # about 2 km

def walkable(restr):
    """(walkable, private) for a person on foot."""
    deny = allow_foot = private = False
    for r in restr or []:
        w = r.get('when') or {}; modes = set(w.get('mode') or [])
        if r.get('access_type') == 'allowed' and 'as_private' in (w.get('recognized') or []): private = True
        if r.get('access_type') == 'allowed' and 'foot' in modes: allow_foot = True
        if r.get('access_type') == 'denied' and not w.get('heading') and not w.get('during') and (not modes or 'foot' in modes):
            deny = True
    return (allow_foot or not deny), private

def build_walk(seg):
    print('2b/5 Walking network (streets and footpaths)')
    pts, edges, deg = {}, [], Counter()              # node -> (lon, lat); edges: [a, b, factor, coords]
    for r in seg.select(['subtype', 'class', 'connectors', 'access_restrictions', 'geometry']).to_pylist():
        if r['subtype'] != 'road' or r['class'] not in WALK_COST or not r['connectors']: continue
        ok, private = walkable(r['access_restrictions'])
        if not ok: continue
        g = list(wkb.loads(r['geometry']).coords)
        cum = [0.0]
        for i in range(1, len(g)): cum.append(cum[-1] + metres(g[i - 1], g[i]))
        tot = cum[-1] or 1e-9
        f = WALK_COST[r['class']] * (4 if private else 1)
        cons = sorted(r['connectors'], key=lambda c: c['at'])
        for a, b in zip(cons, cons[1:]):
            s0, s1 = a['at'] * tot, b['at'] * tot
            if s1 - s0 <= 0.5: continue
            line = [interp(g, cum, s0)] + [g[i] for i in range(len(g)) if s0 < cum[i] < s1] + [interp(g, cum, s1)]
            A, B = a['connector_id'], b['connector_id']
            pts[A] = line[0]; pts[B] = line[-1]; deg[A] += 1; deg[B] += 1
            edges.append([A, B, f, line])
    # join chains through plain bends (nodes with exactly two pieces of the same kind) into one piece
    inc = defaultdict(list)
    for i, e in enumerate(edges): inc[e[0]].append(i); inc[e[1]].append(i)
    used, chains = set(), []
    def walk_from(i, at):
        e = edges[i]; line = e[3] if e[0] == at else e[3][::-1]; other = e[1] if e[0] == at else e[0]
        return line, other
    for i, e in enumerate(edges):
        if i in used: continue
        used.add(i); line = list(e[3]); a, b, f = e[0], e[1], e[2]
        for end in (1, 0):                         # grow forwards from b, then backwards from a
            node = b if end else a
            while deg[node] == 2 and node != (a if end else b):
                nxt = [j for j in inc[node] if j not in used and edges[j][2] == f]
                if not nxt: break
                j = nxt[0]; used.add(j); seg_line, other = walk_from(j, node)
                if end: line += seg_line[1:]; b = other
                else: line = seg_line[::-1][:-1] + line; a = other
                node = other
        chains.append((a, b, f, line))
    # drop little islands of path that join nothing (a footpath inside a mall, a cut-off driveway): a walk could start there and go nowhere
    root = {}
    def find(x):
        root.setdefault(x, x)
        while root[x] != x: root[x] = root[root[x]]; x = root[x]
        return x
    for a, b, f, line in chains: root[find(a)] = find(b)
    size = Counter()
    for a, b, f, line in chains: size[find(a)] += sum(metres(line[k - 1], line[k]) for k in range(1, len(line)))
    before = len(chains)
    chains = [c for c in chains if size[find(c[0])] >= 1500]
    print(f'  dropped {before - len(chains)} pieces in {sum(1 for r in size if size[r] < 1500)} islands under 1.5 km')
    ids = {}
    def nid(c):
        if c not in ids: ids[c] = len(ids)
        return ids[c]
    q = lambda v: int(round(v * 1e5))
    cells = defaultdict(lambda: {'n': {}, 'e': []})
    total_len = 0
    for a, b, f, line in chains:
        simp = list(LineString(line).simplify(0.00003).coords) if len(line) > 2 else line
        mid = simp[len(simp) // 2]
        key = f'{math.floor(mid[0] / CELL)}_{math.floor(mid[1] / CELL)}'
        c = cells[key]; A, B = nid(a), nid(b)
        c['n'][A] = (q(pts[a][0]), q(pts[a][1])); c['n'][B] = (q(pts[b][0]), q(pts[b][1]))
        x0, y0 = c['n'][A]; flat = []
        for p in simp[1:-1]:
            x, y = q(p[0]), q(p[1]); flat += [x - x0, y - y0]; x0, y0 = x, y
        c['e'].append([A, B, int(round(f * 100)), flat])
        total_len += sum(metres(line[k - 1], line[k]) for k in range(1, len(line)))
    out = WEB / 'data' / 'walk'
    if out.exists(): shutil.rmtree(out)
    out.mkdir(parents=True)
    size = 0
    for key, c in cells.items():
        nodes = []
        for i, (x, y) in sorted(c['n'].items()): nodes += [i, x, y]
        txt = json.dumps({'n': nodes, 'e': c['e']}, separators=(',', ':'))
        (out / f'{key}.json').write_text(txt); size += len(txt)
    (out / 'index.json').write_text(json.dumps({'version': 1, 'cell': CELL, 'scale': 1e5, 'cells': sorted(cells),
        'note': 'n = [id, lon*1e5, lat*1e5, ...]; e = [a, b, cost*100, [dx, dy, ...] bends from a (1e-5 deg steps)]'}, separators=(',', ':')))
    stamp_walk(out)  # every square says which build it belongs to (see scripts/stamp_walk.py)
    print(f'  {len(ids)} junctions, {len(chains)} walkable pieces ({total_len / 1000:.0f} km) in {len(cells)} cells, {size / 1e6:.1f} MB')

# --- 3. vector tiles ----------------------------------------------------------------------------------
ROAD_KIND = {'motorway': ('highway', 9), 'trunk': ('highway', 9), 'primary': ('major', 10), 'secondary': ('major', 11),
             'tertiary': ('minor', 12), 'unclassified': ('street', 13), 'residential': ('street', 13), 'living_street': ('street', 14),
             'unknown': ('street', 14), 'service': ('service', 14), 'pedestrian': ('path', 15), 'footway': ('path', 15),
             'path': ('path', 15), 'steps': ('path', 15), 'track': ('path', 15), 'bridleway': ('path', 15)}
GREEN = {'park', 'recreation', 'golf', 'cemetery', 'managed', 'horticulture', 'protected', 'agriculture'}

def feat(geom, props, minzoom):
    return json.dumps({'type': 'Feature', 'geometry': mapping(geom), 'properties': props, 'tippecanoe': {'minzoom': minzoom}}, separators=(',', ':'))

def build_tiles(tabs, divs, infra, places):
    print('4/5 Map tiles')
    tmp = ROOT / 'build' / 'geo'; tmp.mkdir(parents=True, exist_ok=True)
    files = {k: open(tmp / f'{k}.geojsonl', 'w') for k in ('water', 'landuse', 'landcover', 'buildings', 'roads', 'rail', 'places', 'pois')}
    for r in tabs['water'].to_pylist():
        if r['class'] in ('swimming_pool', 'wastewater'): continue
        g = wkb.loads(r['geometry']); line = g.geom_type.endswith('LineString')
        if g.geom_type == 'Point': continue
        z = 9 if r['subtype'] in ('ocean', 'physical', 'lake', 'reservoir') or (not line and g.area > 1e-6) else 12 if r['subtype'] == 'river' else 13
        files['water'].write(feat(g, {'kind': r['subtype'], 'line': int(line), 'name': name_of(r) if r['subtype'] in ('river', 'lake', 'reservoir', 'physical') else ''}, z) + '\n')
    for r in tabs['land_use'].to_pylist():
        g = wkb.loads(r['geometry'])
        if g.geom_type not in ('Polygon', 'MultiPolygon'): continue
        st = r['subtype']
        kind = 'green' if st in GREEN else 'industrial' if r['class'] in ('industrial',) else 'retail' if r['class'] == 'retail' else 'school' if st == 'education' else 'hospital' if st == 'medical' else None
        if kind: files['landuse'].write(feat(g, {'kind': kind}, 11 if g.area > 2e-6 else 13) + '\n')
    for r in tabs['land'].to_pylist():
        g = wkb.loads(r['geometry'])
        if g.geom_type not in ('Polygon', 'MultiPolygon'): continue
        kind = 'wood' if r['subtype'] in ('forest', 'tree') else 'scrub' if r['subtype'] in ('shrub', 'grass') else 'sand' if r['subtype'] == 'sand' else None
        if kind: files['landcover'].write(feat(g, {'kind': kind}, 10 if g.area > 2e-6 else 13) + '\n')
    for r in tabs['land_cover'].to_pylist():
        g = wkb.loads(r['geometry'])
        if r['subtype'] in ('forest', 'shrub', 'grass', 'mangrove', 'wetland'):
            files['landcover'].write(feat(g, {'kind': 'wood' if r['subtype'] in ('forest', 'mangrove') else 'scrub'}, 9) + '\n')
    n = 0
    for r in tabs['building'].select(['geometry', 'height', 'num_floors']).to_pylist():
        h = r['height'] or ((r['num_floors'] or 0) * 3.2) or 6
        files['buildings'].write(feat(wkb.loads(r['geometry']), {'h': round(min(h, 200), 1)}, 15) + '\n'); n += 1
    for r in tabs['segment'].select(['subtype', 'class', 'subclass', 'names', 'routes', 'geometry']).to_pylist():
        g = wkb.loads(r['geometry'])
        if r['subtype'] == 'rail':
            files['rail'].write(feat(g, {}, 11) + '\n'); continue
        if r['subtype'] != 'road' or r['class'] not in ROAD_KIND: continue
        kind, z = ROAD_KIND[r['class']]
        if r['subclass'] in ('parking_aisle', 'driveway', 'sidewalk', 'crosswalk'): z = max(z, 15)
        ref = next((x.get('ref') for x in (r['routes'] or []) if x.get('ref')), '')
        files['roads'].write(feat(g, {'kind': kind, 'cls': r['class'], 'link': int(r['subclass'] == 'link'), 'name': name_of(r), 'ref': ref or ''}, z) + '\n')
    for r in divs:
        st = r['subtype']
        if st in ('locality', 'macrohood', 'neighborhood') and not name_of(r).startswith('eThekwini Ward'):
            files['places'].write(feat(wkb.loads(r['geometry']), {'name': name_of(r), 'kind': 'city' if st == 'locality' else 'suburb'}, 10 if st == 'locality' else 12) + '\n')
    for r in infra:
        if r['class'] == 'railway_station' and name_of(r):
            files['pois'].write(feat(wkb.loads(r['geometry']).centroid, {'name': name_of(r), 'kind': 'rail'}, 13) + '\n')
    POI = {'shopping_mall': 'shop', 'shopping_center': 'shop', 'shopping': 'shop', 'hospital': 'health', 'outpatient_care_facility': 'health',
           'place_of_learning': 'school', 'college_university': 'school', 'gas_station': 'fuel', 'supermarket': 'shop', 'food_and_beverage_store': 'shop',
           'police_station': 'civic', 'government_office': 'civic', 'park': 'park', 'christian_place_of_worship': 'worship', 'fast_food_restaurant': 'food', 'restaurant': 'food'}
    for r in places:
        c = r.get('basic_category'); conf = r.get('confidence') or 0
        if c in POI and conf >= 0.75 and name_of(r):
            files['pois'].write(feat(wkb.loads(r['geometry']), {'name': name_of(r), 'kind': POI[c]}, 16 if POI[c] in ('food', 'worship', 'shop') else 15) + '\n')
    for f in files.values(): f.close()
    out = WEB / 'tiles'
    if out.exists(): shutil.rmtree(out)
    cmd = ['tippecanoe', '-e', str(out), '-Z9', '-z15', '--no-tile-compression', '--force', '-q',
           f'--clip-bounding-box={W},{S},{E},{N}', '--drop-densest-as-needed', '--extend-zooms-if-still-dropping',
           '--detect-shared-borders', '--simplification=4', '-n', 'Hamba nami Durban south',
           '-A', '<a href="https://overturemaps.org">Overture Maps</a> &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>']
    for k in files: cmd += ['-L', f'{k}:{tmp / (k + ".geojsonl")}']
    subprocess.run(cmd, check=True)
    tiles = list(out.rglob('*.pbf'))
    print(f'  {n} buildings; {len(tiles)} tiles, {sum(t.stat().st_size for t in tiles) / 1e6:.1f} MB')

def main():
    t0 = time.time()
    print('1/5 Download (cached in build/overture)')
    tabs = {typ: fetch(th, typ) for th, typ in [('transportation', 'segment'), ('places', 'place'), ('divisions', 'division'),
                                                 ('base', 'water'), ('base', 'land_use'), ('base', 'land'), ('base', 'land_cover'),
                                                 ('base', 'infrastructure'), ('buildings', 'building')]}
    places = tabs['place'].to_pylist(); divs = tabs['division'].to_pylist()
    infra = tabs['infrastructure'].select(['class', 'names', 'geometry']).to_pylist()
    net = build_network(tabs['segment'], places)
    srch = build_places(tabs['segment'], places, divs, infra, net)
    build_roads(tabs['segment'])
    build_walk(tabs['segment'])
    (WEB / 'data').mkdir(exist_ok=True)
    (WEB / 'data' / 'network.json').write_text(json.dumps(net, separators=(',', ':'), ensure_ascii=False))
    (WEB / 'data' / 'places.json').write_text(json.dumps(srch, separators=(',', ':'), ensure_ascii=False))
    if '--no-tiles' not in sys.argv: build_tiles(tabs, divs, infra, places)
    print(f'5/5 Done in {time.time() - t0:.0f}s')

if __name__ == '__main__':
    main()
