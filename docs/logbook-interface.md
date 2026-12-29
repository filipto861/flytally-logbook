# Flight entry and overview

The pilot interface uses the system font and a shared screen-only scale in `app/logbook.css`. The app keeps the existing print and export paths. The responsive navigation provides the same destinations through the sidebar and the phone menu.

## Recording a flight

- **Add flight → Enter manually** opens `/flights/new?mode=guided`. The steps are Route, Aircraft & crew, Times & landings, Details and Review. A recent route copies only the two airport fields. The pilot can swap them or enter a local flight.
- **Full form** uses the original manual workspace at `/flights/new`. Existing links can still restore the last local draft. Switching between Guided and Manual entry retains the mounted form. Both submit through the same server action.
- **Import ADS-B flights** opens `/flights/inbox`. Choose My fleet or enter a registration under Other aircraft, then compare the recorded routes and altitude profiles for a UTC date. Review opens the selected track. A new aircraft requires a profile before saving. See [online import](ONLINE-IMPORT.md).
- **Import GPS track** opens `/flights/new?mode=gps`. GPX, KML and CSV use the existing import review, including the split-flight and missing-evidence controls. The GPS workspace has its own draft. Switching to it does not convert an unsaved manual entry.
- Selecting a step or opening Review does not submit a flight. A draft can lack evidence required for certification. The pilot still chooses how to save. Existing authority checks, signature history, correction rules and export logic remain in force.

## Reviewing the logbook

The overview uses the pilot's recorded evidence and existing recency calculations. The total and rolling chart cover different periods. The latest flight links to the original record. Category totals and comparison values remain available. On the Flights page the totals disclosure follows the active filters.

The small route illustration connects catalogued airports when both are covered by the local relief. A missing airport or a route outside the image extent leaves the text link available. The illustration has no navigation or evidentiary purpose. GPS review and recorded tracks remain separate.

## Administration

The existing administrator role controls access to `/admin`. Overview summarizes account activity and service checks. People filters the loaded list locally and opens actions for one account at a time. Invitations and System retain the existing actions. GPS integrity and stored backup checks refer to the current administrator's own logbook.

## Map attribution

`public/flight-relief.webp` is a custom hillshade derived from [Mapzen Terrain Tiles](https://registry.opendata.aws/terrain-tiles/). European terrain data produced using Copernicus data and information funded by the European Union – EU-DEM layers. Includes NASA SRTM. See [terrain source credits](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).

`data/overview-map.json` contains a regional extract of [Natural Earth 1:10m land boundaries](https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-admin-0-boundary-lines/) and [GeoNames cities15000](https://download.geonames.org/export/dump/cities15000.zip) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). The extract filters settlements by type, population and label length, orders them by population, rounds coordinates and clips borders to the region surrounding the relief. The server projects these features into the same viewport as the airports. No flight locations are sent to a map provider.

To refresh, download [the boundary GeoJSON](https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_boundary_lines_land.geojson), unpack the cities file, then run `node tooling/overview-map.mjs ne_10m_admin_0_boundary_lines_land.geojson cities15000.txt` from the repository root.
