# Builds one self-contained file (preview.html): no key, schematic map. Used for quick previews.
import json, pathlib
h = pathlib.Path('index.html').read_text()
css = pathlib.Path('style.css').read_text(); js = pathlib.Path('app.js').read_text()
bm = pathlib.Path('basemap.js').read_text()
data = pathlib.Path('data.json').read_text().replace('</', '<\\/')
h = h.replace('<link rel="stylesheet" href="style.css">', '<style>' + css + '</style>')
h = h.replace('<script id="inline-data" type="application/json"></script>', '<script id="inline-data" type="application/json">' + data + '</script>')
h = h.replace('<script src="basemap.js"></script>', '<script>' + bm + '</script>')
h = h.replace('<script src="app.js"></script>', '<script>' + js + '</script>')
pathlib.Path('preview.html').write_text(h)
