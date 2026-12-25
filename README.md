# mcp-french-transport-data

MCP server for transport.data.gouv.fr: datasets, GTFS resources, regions, networks, and data-quality discovery.

## What you can ask

- "Which buses stop near the station in Annecy?"
- "When is the next bus from this stop, and tomorrow at 8 am?"

## Tools

| Tool | What it does |
|---|---|
| `french_transport_data_stops_nearby` | Stops around an address, with their network |
| `french_transport_data_stop_timetable` | Planned departures of a stop on a given day |
| `french_transport_data_search_datasets`, `french_transport_data_get_dataset`, `french_transport_data_list_dataset_resources` | GTFS, NeTEx and SIRI datasets of transport.data.gouv.fr |
| `french_transport_data_search_data_gouv` | Mobility datasets on data.gouv.fr |

No API key is needed. Times are planned times, without delays. The first request for a network downloads its timetable, which can take a minute; files over 80 MB are refused.

## Install

Requires Node.js 20+.

```bash
claude mcp add french-transport-data -- npx -y mcp-french-transport-data
```

From source:

```bash
npm install
npm run build
npm test
npm run dev
```

## Claude Desktop

```json
{
  "mcpServers": {
    "french-transport-data": {
      "command": "npx",
      "args": ["-y", "mcp-french-transport-data"]
    }
  }
}
```

## Sources

- transport.data.gouv.fr: https://transport.data.gouv.fr/
- transport.data.gouv.fr API docs: https://doc.transport.data.gouv.fr/outils/outils-disponibles-sur-le-pan/api
- transport API Swagger: https://transport.data.gouv.fr/swaggerui
- National stops dataset: https://transport.data.gouv.fr/datasets/arrets-de-transport-en-france
- Géoplateforme geocoding: https://data.geopf.fr/geocodage/

## Publishing

See [docs/publishing.md](docs/publishing.md).

## Glama / Docker

The repo includes `Dockerfile` and `glama.json`.

Build steps:

```json
["npm install", "npm run build"]
```

CMD arguments:

```json
["node", "dist/index.js"]
```

## Safety

This MCP helps agents discover and summarize public sources. It is not an official authority. Verify decisions against the competent public service or original data producer.

## License

MIT
