export type FetchJson = <T>(url: string, timeoutMs?: number) => Promise<T>;
export type Row = Record<string, unknown>;

import { Unzip, UnzipInflate, strFromU8, unzipSync } from 'fflate';

export interface Point { lat: number; lon: number; label?: string }

export async function locate(place: { address?: string; lat?: number; lon?: number }, fetchJson: FetchJson): Promise<Point> {
  if (place.lat !== undefined && place.lon !== undefined) return { lat: place.lat, lon: place.lon };
  if (!place.address) throw new Error('Give an address, or both lat and lon.');
  const url = new URL('https://data.geopf.fr/geocodage/search');
  url.searchParams.set('q', place.address);
  url.searchParams.set('limit', '1');
  const { features } = await fetchJson<{ features?: Array<{ geometry: { coordinates: [number, number] }; properties: Row }> }>(url.toString());
  const best = features?.[0];
  if (!best) throw new Error(`Address not found: ${place.address}`);
  return { lon: best.geometry.coordinates[0], lat: best.geometry.coordinates[1], label: String(best.properties.label ?? '') };
}

const TRANSPORT = 'https://transport.data.gouv.fr';

export function distanceM(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.sqrt(h)));
}

interface StopFeature {
  properties: { resource_id: number; dataset_title: string; stop_id: string; stop_name: string; location_type: number | null };
  geometry: { coordinates: [number, number] };
}

export async function stopsNearby(search: { address?: string; lat?: number; lon?: number; radius_m: number; limit: number }, fetchJson: FetchJson) {
  const point = await locate(search, fetchJson);
  const dLat = search.radius_m / 111_000;
  const dLon = dLat / Math.cos((point.lat * Math.PI) / 180);
  const url = new URL(`${TRANSPORT}/api/gtfs-stops`);
  for (const [key, value] of Object.entries({ south: point.lat - dLat, north: point.lat + dLat, west: point.lon - dLon, east: point.lon + dLon })) {
    url.searchParams.set(key, value.toFixed(6));
  }
  const { features } = await fetchJson<{ features?: StopFeature[] }>(url.toString());
  // Platforms of one stop share a name: show them together.
  const groups = new Map<string, { name: string; network: string; resource_id: number; distance_m: number; stop_ids: string[] }>();
  for (const { properties: p, geometry } of features ?? []) {
    if (p.location_type && p.location_type !== 1) continue; // entrances and pathways
    const distance = distanceM(point, { lon: geometry.coordinates[0], lat: geometry.coordinates[1] });
    if (distance > search.radius_m) continue;
    const key = `${p.resource_id}|${p.stop_name}`;
    const group = groups.get(key) ?? { name: p.stop_name, network: p.dataset_title, resource_id: p.resource_id, distance_m: distance, stop_ids: [] };
    group.distance_m = Math.min(group.distance_m, distance);
    if (!group.stop_ids.includes(p.stop_id)) group.stop_ids.push(p.stop_id);
    groups.set(key, group);
  }
  const stops = [...groups.values()].sort((a, b) => a.distance_m - b.distance_m);
  return {
    searched_from: point, total_count: stops.length, stops: stops.slice(0, search.limit),
    note: 'Pass resource_id and stop_ids to french_transport_data_stop_timetable to get departures. The same stop can appear in several networks.',
    source: `${TRANSPORT}/`,
  };
}

// --- GTFS

/** One CSV line into cells, with quoted cells. */
export function cells(line: string): string[] {
  if (!line.includes('"')) return line.split(',').map((c) => c.trim());
  const out: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cell.trim()); cell = ''; } else cell += ch;
  }
  out.push(cell.trim());
  return out;
}

type Cells = Record<string, string>;

/** Feeds text chunk by chunk and calls back once per row. `keep` skips lines cheaply before they are split. */
class Table {
  private rest = '';
  private header?: string[];
  constructor(private readonly onRow: (row: Cells) => void, private readonly keep?: (line: string) => boolean) {}
  push(text: string, final = false) {
    const lines = (this.rest + text).split('\n');
    this.rest = final ? '' : lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (!line) continue;
      if (!this.header) { this.header = cells(line.replace(/^\uFEFF/, '')); continue; }
      if (this.keep && !this.keep(line)) continue;
      const values = cells(line);
      this.onRow(Object.fromEntries(this.header.map((name, i) => [name, values[i] ?? ''])));
    }
  }
}

const base = (path: string) => path.split('/').pop() ?? path;

/** Reads one file of the archive as a stream: stop_times.txt can be far bigger than memory allows. */
function scan(zip: Uint8Array, file: string, table: Table): boolean {
  let found = false;
  const decoder = new TextDecoder();
  const unzip = new Unzip((entry) => {
    if (base(entry.name) !== file) return;
    found = true;
    entry.ondata = (error, chunk, final) => {
      if (error) throw error;
      table.push(decoder.decode(chunk, { stream: !final }), final);
    };
    entry.start();
  });
  unzip.register(UnzipInflate);
  const step = 1 << 16;
  for (let i = 0; i < zip.length; i += step) unzip.push(zip.subarray(i, i + step), i + step >= zip.length);
  return found;
}

const seconds = (time: string): number | null => {
  const m = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/.exec(time);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0) : null;
};
const clock = (s: number) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
const compact = (date: string) => date.replace(/-/g, '');
const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function activeServices(calendar: Cells[], exceptions: Cells[], date: string): Set<string> {
  const day = compact(date);
  const weekday = WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
  const active = new Set(calendar.filter((c) => c[weekday] === '1' && c.start_date <= day && day <= c.end_date).map((c) => c.service_id));
  for (const e of exceptions) {
    if (e.date !== day) continue;
    if (e.exception_type === '1') active.add(e.service_id);
    if (e.exception_type === '2') active.delete(e.service_id);
  }
  return active;
}

export function readTimetable(zip: Uint8Array, request: { stop_ids: string[]; date?: string; from_time?: string; limit: number }, now = new Date()) {
  const small = ['agency.txt', 'stops.txt', 'routes.txt', 'calendar.txt', 'calendar_dates.txt', 'frequencies.txt'];
  const files = new Map(Object.entries(unzipSync(zip, { filter: (f) => small.includes(base(f.name)) })).map(([name, data]) => [base(name), data]));
  const rows = (file: string) => {
    const list: Cells[] = [];
    const data = files.get(file);
    if (data) new Table((r) => list.push(r)).push(strFromU8(data), true);
    return list;
  };
  const timezone = rows('agency.txt')[0]?.agency_timezone || 'Europe/Paris';
  const local = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map((p) => [p.type, p.value]));
  const today = `${local.year}-${local.month}-${local.day}`;
  const date = request.date ?? today;
  const from = seconds(request.from_time ?? (date === today ? `${local.hour}:${local.minute}` : '00:00')) ?? 0;

  const stops = rows('stops.txt');
  const asked = new Set(request.stop_ids);
  const wanted = new Map(stops.filter((s) => asked.has(s.stop_id) || asked.has(s.parent_station)).map((s) => [s.stop_id, s.stop_name]));
  if (!wanted.size) throw new Error('These stops are not in this network. Use stop_ids and resource_id from the same result of french_transport_data_stops_nearby.');

  const calendar = rows('calendar.txt');
  const exceptions = rows('calendar_dates.txt');
  const services = activeServices(calendar, exceptions, date);
  // A trip that started yesterday evening can pass after midnight, written 24:10 or 25:30.
  const yesterday = activeServices(calendar, exceptions, dayBefore(date));

  const calls = new Map<string, Array<{ stop: string; time: number; pickup: boolean }>>();
  const ids = [...wanted.keys()];
  scan(zip, 'stop_times.txt', new Table((r) => {
    if (!wanted.has(r.stop_id)) return;
    const time = seconds(r.departure_time || r.arrival_time);
    if (time === null) return;
    const list = calls.get(r.trip_id) ?? [];
    list.push({ stop: r.stop_id, time, pickup: r.pickup_type !== '1' });
    calls.set(r.trip_id, list);
  }, (line) => ids.some((id) => line.includes(id))));

  const routes = new Map(rows('routes.txt').map((r) => [r.route_id, r]));
  const departures: Array<{ at: number; time: string; line: string; direction: string | null; stop: string | undefined }> = [];
  scan(zip, 'trips.txt', new Table((t) => {
    for (const call of calls.get(t.trip_id) ?? []) {
      if (!call.pickup) continue; // end of the line, or set-down only
      const times = [services.has(t.service_id) && call.time, yesterday.has(t.service_id) && call.time >= 86_400 && call.time - 86_400];
      for (const at of times) {
        if (at === false || at < from) continue;
        const route = routes.get(t.route_id);
        departures.push({ at, time: at >= 86_400 ? `${clock(at - 86_400)} (next day)` : clock(at), line: route?.route_short_name || route?.route_long_name || t.route_id, direction: t.trip_headsign || null, stop: wanted.get(call.stop) });
      }
    }
  }));
  departures.sort((a, b) => a.at - b.at);
  const days = [...calendar.map((c) => c.end_date), ...exceptions.map((e) => e.date)].filter(Boolean).sort();
  const last = days[days.length - 1];
  return {
    date, from: clock(from), timezone, total_departures: departures.length,
    departures: departures.slice(0, request.limit).map(({ at: _at, ...d }) => d),
    ...(last && last < compact(date) && { warning: `This timetable ended on ${last}: the network has not published a newer one here.` }),
    ...(files.has('frequencies.txt') && { frequency_note: 'Some lines of this network are described by frequency; their extra departures may be missing.' }),
    note: 'Planned times: delays, strikes and works are not included. Some departures can be terminus arrivals.',
  };
}

const MAX_ZIP_BYTES = 80_000_000;
const WAIT_MS = 45_000;
const downloads = new Map<number, { zip: Promise<Uint8Array>; expiresAt: number }>();

async function download(id: number): Promise<Uint8Array> {
  const response = await fetch(`${TRANSPORT}/resources/${id}/download`, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} while downloading the timetable of this network`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_ZIP_BYTES) throw new Error('The timetable file of this network is too large to read here (over 80 MB). Use the operator\'s journey planner.');
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export async function stopTimetable(request: { resource_id: number; stop_ids: string[]; date?: string; from_time?: string; limit: number }, waitMs = WAIT_MS) {
  const id = request.resource_id;
  let entry = downloads.get(id);
  if (!entry || entry.expiresAt <= Date.now()) {
    // Keep two networks at most: each file can take tens of megabytes.
    downloads.delete(id);
    while (downloads.size >= 2) downloads.delete(downloads.keys().next().value as number);
    const zip = download(id);
    entry = { zip, expiresAt: Date.now() + 3_600_000 };
    downloads.set(id, entry);
    zip.catch(() => { if (downloads.get(id)?.zip === zip) downloads.delete(id); });
  }
  // Answer before common client timeouts; the download goes on, so a later call finds it ready.
  let timer: NodeJS.Timeout | undefined;
  const waited = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The timetable of this network is still downloading. Try again in a minute.')), waitMs);
  });
  try {
    return { resource_id: id, ...readTimetable(await Promise.race([entry.zip, waited]), request), source: `${TRANSPORT}/resources/${id}` };
  } finally { clearTimeout(timer); }
}
