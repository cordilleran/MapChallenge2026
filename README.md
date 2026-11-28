# MapChallenge2026

Code and maps for the [30 Day Map Challenge](https://30daymapchallenge.com/) 2026. Every day or so, a map.

**Site:** https://cordilleran.github.io/MapChallenge2026/

| Day | Theme | Map |
|---|---|---|
| 1 | Points | [Every junction on the Kettle River](day-01/) |
| 2 | Lines | [How the Granby bends](day-02/) |
| 3 | Polygons | [Lines on a known world](day-03/) |
| 4 | Clusters | [One storm night, four scales](day-04/) |
| 5 | Senses: Sight | [Six views on a valley](day-05/) |
| 6 | Vintage | [Sheet No. 16, repeated](day-06/) |
| 7 | 10 minute map | [Ten Minutes in April, 1962](day-07/) |
| 9 | Urban-rural | [Written in cities, looking out](day-09/) |
| 10 | Prompting only | [A dryland hillslope, four thousand years of storms](day-10/) |
| 11 | Senses: Sound | [2424/461, mapped again](day-11/) |
| 14 | Borgesian map | [The Bath, Drained](day-14/) |
| 15 | Inside out | [The Underside of the World](day-15/) |
| 17 | Light and dark | [Mountain's Shadow](day-17/) |
| 25 | Is this a map? | [The thinning line](day-25/) |
| 27 | New tool | [Rivers rising](day-27/) |
| 28 | Senses: Feeling | [Superior Feeling](day-28/) |

Each day has its own folder (`day-NN/`) with a README on its data, method, limits and how to reproduce it. The shared look (colours, fonts, display projection, north arrow and scale bar) is in `shared/R/`. Large data stays outside the repo. The site is built from `site/`; after editing `site/days.yml`, run `Rscript site/calendar.R`.

## Methods

I develop each day's concept and direct Claude Code (Anthropic) to build it, and I review the work and revise the writing and code, if necessary, before publishing. Each day's README names the models and tools used.

## Licence

Code: MIT ([`LICENSE`](LICENSE)). Maps, images and derived data files: CC BY 4.0 ([`LICENSE-IMAGES.md`](LICENSE-IMAGES.md)), except the third-party photographs on Day 5 (`site/img/day05/photos/`, `site/img/day05/wedge_plate597.webp`), which are not covered by that licence. Third-party data, software and fonts: [`THIRD_PARTY.md`](THIRD_PARTY.md). To cite: [`CITATION.cff`](CITATION.cff).
