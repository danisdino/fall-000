// Holt Preise, verschlüsselt sie und legt sie in cockpit/daten.json ab.
import { webcrypto as c } from 'node:crypto';
import fs from 'node:fs';
const { SERPAPI_KEY, COCKPIT_CODE, REISE, MOCK } = process.env;
const FILE = 'cockpit/daten.json', enc = new TextEncoder(), b64 = (u) => Buffer.from(u).toString('base64'), un = (s) => Buffer.from(s, 'base64');
if (!COCKPIT_CODE || !REISE || !(SERPAPI_KEY || MOCK)) { console.error('Es fehlt ein Secret: SERPAPI_KEY, COCKPIT_CODE oder REISE.'); process.exit(1); }
let trip; try { trip = JSON.parse(REISE); } catch { console.error('REISE ist kein gültiges JSON.'); process.exit(1); }
const key = async (salt, use) => c.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, await c.subtle.importKey('raw', enc.encode(COCKPIT_CODE.trim()), 'PBKDF2', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, [use]);
let old = null;
try { const e = JSON.parse(fs.readFileSync(FILE, 'utf8')); old = JSON.parse(new TextDecoder().decode(await c.subtle.decrypt({ name: 'AES-GCM', iv: un(e.v) }, await key(un(e.s), 'decrypt'), un(e.c)))); } catch { console.log('Kein lesbarer alter Stand, fange neu an.'); }
if (Date.now() > Date.parse(trip.out + 'T12:00Z')) { console.log('Reise hat begonnen, keine Abfragen mehr.'); process.exit(0); }
const VIA = ['DEN', 'LAX'];
async function search(extra) {
  if (MOCK) return JSON.parse(fs.readFileSync(MOCK, 'utf8'));
  const q = new URLSearchParams({ engine: 'google_flights', type: '1', departure_id: 'MUC', arrival_id: 'PHX', outbound_date: trip.out, return_date: trip.back, adults: String(trip.adults), travel_class: '1', stops: '2', currency: 'EUR', hl: 'de', gl: 'de', deep_search: 'true', exclude_conns: 'ORD,IAD,EWR,SFO,CLT,CDG,LHR,AMS,JFK,PHL,DFW,ATL', api_key: SERPAPI_KEY, ...extra });
  const r = await fetch('https://serpapi.com/search.json?' + q), j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { console.error('Abfrage fehlgeschlagen, Status', r.status); return null; }
  return j;
}
const pick = (j) => [...(j?.best_flights ?? []), ...(j?.other_flights ?? [])].filter((o) => o.price > 0 && o.layovers?.length === 1 && VIA.includes(o.layovers[0].id)).map((o) => ({
  via: o.layovers[0].id, air: [...new Set(o.flights.map((f) => f.airline))].join(' und '), no: o.flights.map((f) => f.flight_number).join(', '),
  dep: o.flights[0].departure_airport.time, arr: o.flights.at(-1).arrival_airport.time, dur: o.total_duration, lay: o.layovers[0].duration, price: o.price }));
const a = await search({}), b = await search({ layover_duration: '120,420' });
const l = await search({ layover_duration: '120,420', include_airlines: 'STAR_ALLIANCE', exclude_conns: 'DEN,ORD,IAD,EWR,SFO,CLT,YYZ,YUL,YVR,IAH,FRA,ZRH,VIE' });
if (!a && !b && !l) process.exit(1);
const seen = new Map();
for (const f of [...pick(a), ...pick(b), ...pick(l)]) { const k = f.no + f.dep; if (!seen.has(k) || seen.get(k).price > f.price) seen.set(k, f); }
const all = [...seen.values()].sort((x, y) => x.price - y.price), flights = all.filter((f) => f.price <= all[0].price * 2);
if (!flights.length) { console.log('Keine passende Verbindung gefunden, alter Stand bleibt.'); process.exit(0); }
const now = Date.now(), best = flights[0].price, bestLong = Math.min(...flights.filter((f) => f.lay >= 120).map((f) => f.price));
const history = [...(old?.history ?? []), [now, best]].slice(-400);
const hit = bestLong <= trip.alarm, data = { t: now, trip, flights, history, url: a?.search_metadata?.google_flights_url ?? b?.search_metadata?.google_flights_url, hit };
const s = c.getRandomValues(new Uint8Array(16)), v = c.getRandomValues(new Uint8Array(12));
fs.writeFileSync(FILE, JSON.stringify({ t: now, s: b64(s), v: b64(v), c: b64(await c.subtle.encrypt({ name: 'AES-GCM', iv: v }, await key(s, 'encrypt'), enc.encode(JSON.stringify(data)))) }) + '\n');
console.log('Neuer Stand gespeichert.');
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `alarm=${hit && !old?.hit}\n`);
