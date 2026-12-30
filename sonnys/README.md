# Sonny's website

The home page is a real 3D dining table (Three.js) that turns with drag, touch, arrows or keyboard.

- `sonnys-standalone.html`: the whole site in one file. Double-click to open.
- `index.html`, `style.css`, `main.js`, `assets/`: the version to put on a web host.
  To preview it locally: `python3 -m http.server` in this folder, then open http://localhost:8000

**Change dishes, prices or colours:** top of `main.js` (`DISHES` is the table, `PIES` is the menu). Sandwich text sits just below. Then run `python3 tools/build_standalone.py`.

**Replace a food picture:** `tools/prepare_assets.py <folder>` turns a top-down pie photo with a transparent background (`pepperoni.png`, `vodka.png`, ...) into web assets. The folder also needs `table.png`, `bg.jpg` and `logo.png`.

## Where things came from
- Logo: Sonny's own artwork on their Apple Maps listing.
- Food, table, room and ingredients: generated with Higgsfield from Sonny's menu descriptions. They are not photos of Sonny's actual food.
- Menu and prices: Toast listing as shown in web search, December 2026. Hours and rating: Apple Maps.
- Fonts: Grenze Gotisch and Archivo (SIL Open Font License). Three.js: MIT.
