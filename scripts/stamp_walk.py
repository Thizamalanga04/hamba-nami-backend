"""Stamp every walking square with the map build it belongs to.

Squares are downloaded one by one as trips need them. While a phone is between two versions of the app it could get
some squares from the old map build and some from the new one, and junction numbers from different builds do not
match: a walk could then be joined up along the wrong streets. With the stamp, web/js/walk.js leaves out any square
whose build differs from the index it loaded, and that trip's walks are drawn as straight lines instead.

The stamp is worked out from the squares' contents, so running this again on the same data changes nothing.
scripts/build_map.py runs it after writing web/data/walk/; run it by hand only on data written without it:
    python scripts/stamp_walk.py [folder]      (default: web/data/walk)
"""
import hashlib
import json
import sys
from pathlib import Path

COMPACT = (',', ':')


def stamp_walk(folder):
    folder = Path(folder)
    index_path = folder / 'index.json'
    index = json.loads(index_path.read_text())
    squares = {}
    for key in index['cells']:
        square = json.loads((folder / f'{key}.json').read_text())
        squares[key] = {'n': square['n'], 'e': square['e']}  # the contents, without any earlier stamp
    digest = hashlib.sha1()
    for key in sorted(squares):
        digest.update(key.encode())
        digest.update(json.dumps(squares[key], separators=COMPACT).encode())
    build = digest.hexdigest()[:10]
    for key, square in squares.items():
        (folder / f'{key}.json').write_text(json.dumps({**square, 'b': build}, separators=COMPACT))
    index['build'] = build
    index_path.write_text(json.dumps(index, separators=COMPACT))
    return build


if __name__ == '__main__':
    default = Path(__file__).resolve().parent.parent / 'web' / 'data' / 'walk'
    print('walking squares stamped with build', stamp_walk(sys.argv[1] if len(sys.argv) > 1 else default))
