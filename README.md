# Clouds over Israel in 3D

A static web page that shows how clouds move over Israel and the surrounding region, in 3D, from live weather-satellite images. A second view shows the Galilee as 3D terrain, and a third lets you stand at a window of a building in Nof HaGalil and look around over the Jezreel Valley (terrain plus extruded building footprints; building heights are estimated).

Nothing is stored or updated here: every time the page opens, the browser fetches the latest satellite frames directly from their source.

## What is real and what is estimated

- Real: where clouds are and how high their tops are (Cloud Top Height product of the Meteosat satellite over the Indian Ocean, one image every 15 minutes, about 4-5 km per pixel).
- Estimated: cloud thickness, the puffy shape, and the smooth blending between frames (this is not motion tracking). Heights are exaggerated.
- A satellite only sees the topmost layer, so a cloud under another cloud is not shown.

## Data sources

- Cloud top height: EUMETSAT, Meteosat (EUMETView WMS), (c) EUMETSAT.
- Ground imagery: Esri World Imagery (Esri, Maxar, Earthstar Geographics), requested live from Esri by each visitor's browser and not stored in this repository. Subject to Esri's terms of use.
- Building footprints around the Nof HaGalil view: (c) OpenStreetMap contributors, ODbL, stored here as `buildings-data.js`. Heights are guessed from building area unless OSM has a height or level tag.
- Terrain heights (Galilee and the Nof HaGalil view): Mapzen Terrain Tiles (open data), stored here as `galil-heights.txt` and `nof-data.js`.

Open `index.html` through any web server, or use the GitHub Pages address of this repository.
