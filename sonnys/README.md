# Sonny's website

The home page is a real 3D dining table (Three.js) that turns with drag, touch, arrows or keyboard.

- `sonnys-standalone.html`: the whole site in one file. Double-click to open.
- `index.html`, `style.css`, `main.js`, `assets/`: the version to put on a web host.
  To preview it locally: `python3 -m http.server` in this folder, then open http://localhost:8000

**Change dishes, prices or colours:** top of `main.js`. `DISHES` is the table, `MENU` is every pie, sandwich and drink, `EXTRAS` is the pie add-ons. Put `out: true` on anything sold out. Then run `python3 tools/build_standalone.py`.

**Ordering:** visitors build an order on the page, then finish and pay on Sonny's own Toast page (pickup) or Uber Eats (delivery, with a link to each item). Neither service accepts a pre-filled cart from another website, so items are picked again there. Taking payment on this site needs Sonny's own Toast, Square or Stripe account.

**Replace a food picture:** `tools/prepare_assets.py <folder>` turns a top-down pie photo with a transparent background (`pepperoni.png`, `vodka.png`, ...) into web assets. The folder also needs `table.png`, `bg.jpg` and `logo.png`.

## Where things came from
- Logo: Sonny's own artwork on their Apple Maps listing.
- Food, table, room and ingredients: generated with Higgsfield from Sonny's menu descriptions. They are not photos of Sonny's actual food.
- Drinks: product photos from Sonny's own Uber Eats/Postmates listing, cut out with `tools/cut_drinks.py`. Brand owners' artwork; get Sonny's OK or replace with their own photos.
- Menu and prices: sonnyslosangeles.com/menu as shown in web search, cross-checked against the live Uber/Postmates listing (every item is exactly 14% more there), December 2026. Extras and the Vodka price: Toast listing. Hours and rating: Apple Maps.
- Phone: their Toast and Cash App pages. Catering email: sonnyslosangeles.com/contact. Glendale shop (The Americana at Brand, winter 2026): their TikTok post of 24 October 2026, which the storefront photo is from, and americanaatbrand.com. Teased sandwiches: their TikTok, September and October 2026.
- `cutlet.webp`, `vodkaparm.webp`: generated from the ingredients Sonny's named on TikTok, not photos of the real sandwiches.
- Slices view: each pie picture cut to one wedge in CSS. Only pepperoni jalapeño is teased by Sonny's; set flavors and prices when they announce them.
- `ig-*.webp`: Sonny's own Instagram photos (29 Dec, 27 Nov and 28 Aug 2026), cropped from screenshots. Replace with originals from Sonny's.
- Fonts: Grenze Gotisch and Archivo (SIL Open Font License). Three.js: MIT.
