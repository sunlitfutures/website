# sunlitfutures.com

The company website. Everything in `public/` is served as is at https://sunlitfutures.com. There is no build step: `public/index.html` is the whole homepage, with its styles and scripts inside it. Edit it directly.

## What is here

- `public/index.html`: the homepage.
- `public/og.png`: the picture shown when someone shares the link (1200 × 630). The share tags are at the top of `index.html`.
- `public/brand/`: the favicon and app icons.
- `public/fonts/spec/`: EB Garamond (headings) and Source Sans 3 (body text). Both are under the SIL Open Font License.
- `api/server.mjs`: the contact form service. It takes `POST /api/contact` and sends the message to hello@sunlitfutures.com through Resend. It runs on the app server. You don't need it to preview the page.

## Preview it on your computer

```sh
git clone git@github.com:sunlitfutures/website.git
cd website
python3 -m http.server 8000 --directory public
```

Then open http://localhost:8000. The contact form only sends from sunlitfutures.com. Locally it opens your email app instead.

## How index.html is laid out

From top to bottom:

1. `<head>`: the title, the description and share tags, and the font preloads.
2. `<style>`: colours (`--accent`), type, layout, and the load-in animation. The headline and the graphic are sized to fill the first screen exactly on every device. The graphic script finishes that fit.
3. The markup: the nav, the headline, the Contact us button, and the figure (`canvas#bands`).
4. The contact dialog and its script.
5. The graphic script, the last `<script>` on the page.

## The graphic

The graphic is a picture of how Tycho works, with no words. It runs left to right in four parts:

1. Sources: small pages, each wired to the call it informs.
2. The calls: one bar per turning point, split by the odds of each way.
3. The map: the question, the turning points, and ribbons as wide as each path is likely, ending in three outcomes.
4. The long run: each outcome opens into a fan of uncertainty over time.

Every few seconds news comes in. A page lights up, its wire carries the news to a call, the odds move, and the ribbons trade width. Hover over a ribbon to light its path.

It is drawn on a canvas with plain JavaScript. The odds are in `NODES` and `T` near the top of the script.

The script reads a few options from the URL hash, so you can try another look without editing code. The defaults are what is live.

- `#src=`: `pages` (default), `headlines`, `dots` or `timeline`.
- `#call=`: `bars` (default), `rings` or `dots`.
- `#map=`: `ribbons` (default), `straight`, `lines` or `nodes`.
- `#end=`: `fan` (default), `spread`, `streams`, `runs`, `threads`, `bars`, `ripples` or `contours`.
- `#pal=`: the colour palette. `sunrise` is the default.

Combine them with `&`, like `http://localhost:8000/#call=rings&end=streams`. Reload after you change the hash. Add `?t=7` to freeze the animation at 7 seconds, which helps with screenshots.

## Suggesting a change

`main` is what is live. Only admins can push to it. To suggest a change:

1. Fork this repo (the Fork button on GitHub).
2. Make a branch in your fork and commit your change.
3. Open a pull request against `main` here. Add a screenshot at desktop width and at phone width.

Before you open it, check the page on a desktop and a phone. The headline and the graphic should fill the first screen with no scrolling, and the browser console should show no errors.

## Going live

Once a change is merged into `main`, run `./deploy-website.sh` from the ops repo (github.com/sunlitfutures/ops). It copies `public/` to the Sunlit app server.
