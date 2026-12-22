#!/usr/bin/env node

const sources = [
  [
    "transport.data.gouv.fr",
    "https://transport.data.gouv.fr/"
  ],
  [
    "transport.data.gouv.fr API docs",
    "https://doc.transport.data.gouv.fr/outils/outils-disponibles-sur-le-pan/api"
  ],
  [
    "transport API Swagger",
    "https://transport.data.gouv.fr/swaggerui"
  ],
  [
    "National stops dataset",
    "https://transport.data.gouv.fr/datasets/arrets-de-transport-en-france"
  ]
];
const ATTEMPTS = 3;
const TIMEOUT_MS = 15_000;

// Public sites fail now and then: retry network errors, timeouts, 429 and 5xx.
// Any other status is returned at once, and a lasting outage still fails.
async function fetchText(url, options = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const last = attempt === ATTEMPTS;
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const body = await response.text();
      const transient = response.status === 429 || response.status >= 500;
      if (!transient || last) return { response, body };
      console.log(`RETRY ${response.status} ${url}`);
    } catch (error) {
      if (last) throw error;
      console.log(`RETRY ${url} ${error.message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 3_000));
  }
}

let failures = 0;

for (const [title, url] of sources) {
  try {
    const { response, body } = await fetchText(url, { headers: { Accept: 'text/html,application/json,*/*', 'User-Agent': 'mcp-french-transport-data-smoke/0.1' } });
    const ok = response.ok && body.length > 50;
    console.log(`${ok ? 'OK' : 'FAIL'} ${response.status} ${title} ${url}`);
    if (!ok) failures += 1;
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${title} ${url} ${error.message}`);
  }
}

process.exitCode = failures === 0 ? 0 : 1;
