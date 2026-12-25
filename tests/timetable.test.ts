import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { activeServices, cells, readTimetable, stopsNearby, type FetchJson } from '../src/timetable.js';

const zip = zipSync(Object.fromEntries(Object.entries({
  // stop_times comes first on purpose: real files are in any order.
  'gtfs/stop_times.txt': '\uFEFFtrip_id,departure_time,stop_id,pickup_type\r\nT1,08:05:00,P1,0\r\nT2,07:00:00,P1,0\r\nT1,08:20:00,P9,0\r\nNIGHT,24:10:00,P1,0\r\nT3,08:30:00,P1,1\r\nSUN,08:06:00,P1,0\r\n',
  'gtfs/agency.txt': 'agency_id,agency_timezone\nA,Europe/Paris\n',
  'gtfs/stops.txt': 'stop_id,stop_name,parent_station\nS,"Gare, centre",\nP1,"Gare, centre",S\nP9,Other,\n',
  'gtfs/routes.txt': 'route_id,route_short_name,route_long_name\nR,5,Line five\n',
  'gtfs/trips.txt': 'route_id,service_id,trip_id,trip_headsign\nR,WEEK,T1,"Lac, plage"\nR,WEEK,T2,X\nR,WEEK,NIGHT,Depot\nR,WEEK,T3,X\nR,SUNDAY,SUN,X\n',
  'gtfs/calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWEEK,1,1,1,1,1,0,0,20260101,20261231\nSUNDAY,0,0,0,0,0,0,1,20260101,20261231\n',
}).map(([name, text]) => [name, strToU8(text)])));

describe('readTimetable', () => {
  it('lists departures of a station through its platforms', () => {
    const result = readTimetable(zip, { stop_ids: ['S'], date: '2026-12-28', from_time: '08:00', limit: 10 });
    expect(result.departures).toEqual([
      { time: '08:05', line: '5', direction: 'Lac, plage', stop: 'Gare, centre' },
      { time: '00:10 (next day)', line: '5', direction: 'Depot', stop: 'Gare, centre' },
    ]);
  });

  it('includes last night\'s trips after midnight', () => {
    const result = readTimetable(zip, { stop_ids: ['P1'], date: '2026-12-29', limit: 1 });
    expect(result.departures[0]).toMatchObject({ time: '00:10', direction: 'Depot' });
  });

  it('starts from the current local time today', () => {
    const result = readTimetable(zip, { stop_ids: ['P1'], limit: 10 }, new Date('2026-12-28T06:30:00Z'));
    expect(result).toMatchObject({ date: '2026-12-28', from: '07:30' });
    expect(result.departures[0].time).toBe('08:05');
  });

  it('warns when the timetable has expired and rejects foreign stops', () => {
    expect(readTimetable(zip, { stop_ids: ['P1'], date: '2027-02-01', limit: 5 })).toMatchObject({ total_departures: 0, warning: expect.stringContaining('20261231') });
    expect(() => readTimetable(zip, { stop_ids: ['nope'], limit: 5 })).toThrow(/not in this network/);
  });
});

describe('helpers', () => {
  it('reads quoted cells', () => expect(cells('a,"b, ""c""",d')).toEqual(['a', 'b, "c"', 'd']));

  it('applies calendar exceptions', () => {
    const calendar = [{ service_id: 'W', friday: '1', start_date: '20260101', end_date: '20261231' }];
    const exceptions = [{ service_id: 'W', date: '20261225', exception_type: '2' }, { service_id: 'H', date: '20261225', exception_type: '1' }];
    expect([...activeServices(calendar, exceptions, '2026-12-25')]).toEqual(['H']);
  });

  it('groups platforms and drops stops outside the circle', async () => {
    const stop = (id: string, lon: number) => ({ properties: { resource_id: 1, dataset_title: 'N', stop_id: id, stop_name: 'Gare', location_type: 0 }, geometry: { coordinates: [lon, 45.9] } });
    const fetchJson: FetchJson = async <T>() => ({ features: [stop('A', 6.1), stop('B', 6.1001), stop('C', 6.2)] }) as T;
    const { stops } = await stopsNearby({ lat: 45.9, lon: 6.1, radius_m: 100, limit: 5 }, fetchJson);
    expect(stops).toEqual([{ name: 'Gare', network: 'N', resource_id: 1, distance_m: 0, stop_ids: ['A', 'B'] }]);
  });
});
