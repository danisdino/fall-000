// Holt Preise, verschlüsselt sie und legt sie in cockpit/daten.json ab.
import { webcrypto as c } from 'node:crypto';
import fs from 'node:fs';
const { SERPAPI_KEY, COCKPIT_CODE, REISE, MOCK } = process.env;
const FILE = 'cockpit/daten.json', enc = new TextEncoder(), b64 = (u) => Buffer.from(u).toString('base64'), un = (s) => Buffer.from(s, 'base64');
if (!COCKPIT_CODE || !REISE || !(SERPAPI_KEY || MOCK)) { console.error('Es fehlt ein Secret: SERPAPI_KEY, COCKPIT_CODE oder REISE.'); process.exit(1); }
let trip; try { trip = JSON.parse(REISE); } catch { console.error('REISE ist kein gültiges JSON.'); process.exit(1); }
if (Date.now() > Date.parse(trip.out + 'T12:00Z')) { console.log('Reise hat begonnen, keine Abfragen mehr.'); process.exit(0); }
const key = async (salt, use) => c.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, await c.subtle.importKey('raw', enc.encode(COCKPIT_CODE.trim()), 'PBKDF2', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, [use]);
let old = null;
try { const e = JSON.parse(fs.readFileSync(FILE, 'utf8')); old = JSON.parse(new TextDecoder().decode(await c.subtle.decrypt({ name: 'AES-GCM', iv: un(e.v) }, await key(un(e.s), 'decrypt'), un(e.c)))); } catch { console.log('Kein lesbarer alter Stand, fange neu an.'); }

const now = Date.now(), NO = 'ORD,IAD,EWR,SFO,CLT,CDG,LHR,AMS,JFK,PHL,DFW,ATL';
let count = 0;
async function search(p) {
  count++;
  if (MOCK) { const m = JSON.parse(fs.readFileSync(MOCK, 'utf8')); return m[p.booking_token ? 'book' : p.departure_token ? 'back' : (p.arrival_id ?? 'PHX') + (p.travel_class ?? '1')] ?? null; }
  const q = new URLSearchParams({ engine: 'google_flights', type: '1', departure_id: 'MUC', arrival_id: 'PHX', outbound_date: trip.out, return_date: trip.back, adults: String(trip.adults), travel_class: '1', stops: '2', currency: 'EUR', hl: 'de', gl: 'de', api_key: SERPAPI_KEY, ...p });
  const r = await fetch('https://serpapi.com/search.json?' + q), j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { console.log('Abfrage ohne Ergebnis, Status', r.status); return null; }
  return j;
}
const list = (j) => [...(j?.best_flights ?? []), ...(j?.other_flights ?? [])].filter((o) => o.price > 0 && o.flights?.length);
const row = (o) => ({ via: o.layovers?.[0]?.id ?? null, air: [...new Set(o.flights.map((f) => f.airline))].join(' und '), no: o.flights.map((f) => f.flight_number).join(', '),
  dep: o.flights[0].departure_airport.time, arr: o.flights.at(-1).arrival_airport.time, dur: o.total_duration, lay: o.layovers?.[0]?.duration ?? 0, price: o.price });
const viaOk = (o) => o.layovers?.length === 1 && ['DEN', 'LAX'].includes(o.layovers[0].id);
const best = (a, n) => a.sort((x, y) => x.price - y.price).slice(0, n);
let url = old?.url;
const ziel = async (p) => { const j = await search({ deep_search: 'true', exclude_conns: NO, ...p }); if (!j) return null; if (!p.travel_class) url = j.search_metadata?.google_flights_url ?? url; return best(list(j).filter(viaOk).map((o) => ({ ...row(o), token: o.departure_token })), 8); };
const nonstop = async (to) => { const j = await search({ arrival_id: to, stops: '1', deep_search: 'true' }); return j && best(list(j).map((o) => ({ ...row(o), to })), 3); };
const JOBS = {
  main: () => ziel({ layover_duration: '120,420' }),
  kurz: () => ziel({}),
  lax: () => ziel({ layover_duration: '120,420', include_airlines: 'STAR_ALLIANCE', exclude_conns: NO + ',DEN,YYZ,YUL,YVR,IAH,FRA,ZRH,VIE' }),
  den0: () => nonstop('DEN'),
  lax0: () => nonstop('LAX'),
  prem: () => ziel({ travel_class: '2', layover_duration: '90,480' }),
  biz: () => ziel({ travel_class: '3', layover_duration: '90,480' }),
  koffer: async () => {
    const f = jobs.main?.f?.find((x) => x.via === 'DEN' && x.token) ?? jobs.main?.f?.find((x) => x.token); if (!f) return null;
    const back = list(await search({ departure_token: f.token })).filter((o) => o.booking_token), pick = back.filter(viaOk).filter((o) => o.layovers[0].duration >= 60).sort((x, y) => x.price - y.price)[0] ?? back.sort((x, y) => x.price - y.price)[0]; if (!pick) return null;
    const j = await search({ booking_token: pick.booking_token, hl: 'en' });
    const opt = (j?.booking_options ?? []).filter((o) => !o.separate_tickets && o.together?.price > 0).map((o) => ({ who: o.together.book_with, line: !!o.together.airline, name: o.together.option_title ?? '', price: o.together.price, bags: o.together.baggage_prices ?? [] }));
    if (!opt.length) return null; opt.sort((x, y) => x.price - y.price);
    const frei = opt.filter((o) => o.bags.some((b) => /1st checked bag.*free|1 free checked bag|free checked bag/i.test(b)));
    console.log('Tarife:', opt.length, 'mit Koffer:', frei.length);
    return { no: f.no, base: opt[0], mit: frei.find((o) => o.line) ?? frei[0] ?? null, back: row(pick), bags: [...new Set(opt.flatMap((o) => o.bags))].slice(0, 8) };
  }
};
const jobs = { ...(old?.jobs ?? {}) };
const run = async (n) => { const f = await JOBS[n](); if (f) jobs[n] = { t: now, f }; else if (jobs[n]) jobs[n] = { ...jobs[n], t: jobs[n].t + 36e5 }; else jobs[n] = { t: 0, f: null, miss: now }; };
await run('main');
const rest = Object.keys(JOBS).filter((n) => n !== 'main'), fresh = rest.filter((n) => !jobs[n]);
const todo = fresh.length ? fresh : rest.sort((x, y) => (jobs[x].miss ?? jobs[x].t) - (jobs[y].miss ?? jobs[y].t)).slice(0, 2);
for (const n of todo) await run(n);

const young = (n, h) => (jobs[n]?.f && now - jobs[n].t < h * 36e5 ? jobs[n].f : null);
const seen = new Map();
for (const n of ['main', 'kurz', 'lax']) for (const f of young(n, 48) ?? []) if (!seen.has(f.no + f.dep)) seen.set(f.no + f.dep, f);
const clean = ({ token, ...f }) => f, all = [...seen.values()].map(clean).sort((x, y) => x.price - y.price), flights = all.filter((f) => f.price <= all[0].price * 2);
console.log('Abfragen:', count, 'Verbindungen:', flights.length, 'Aufträge:', todo.join(' '));
if (!flights.length) { console.log('Keine passende Verbindung gefunden, alter Stand bleibt.'); process.exit(0); }
const bag = young('koffer', 96), extra = bag?.mit ? Math.max(0, bag.mit.price - bag.base.price) : null;
const bestLong = Math.min(...flights.filter((f) => f.lay >= 120).map((f) => f.price)) + (extra ?? 0), hit = bestLong <= trip.alarm;
const history = [...(old?.history ?? []), [now, flights[0].price]].slice(-400);
const data = { t: now, trip, flights, road: best([...(young('den0', 96) ?? []), ...(young('lax0', 96) ?? [])], 6), up: { prem: young('prem', 96)?.map(clean)[0] ?? null, biz: young('biz', 96)?.map(clean)[0] ?? null }, bag, extra, history, url, hit, jobs };
const s = c.getRandomValues(new Uint8Array(16)), v = c.getRandomValues(new Uint8Array(12));
fs.writeFileSync(FILE, JSON.stringify({ t: now, s: b64(s), v: b64(v), c: b64(await c.subtle.encrypt({ name: 'AES-GCM', iv: v }, await key(s, 'encrypt'), enc.encode(JSON.stringify(data)))) }) + '\n');
console.log('Neuer Stand gespeichert.');
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `alarm=${hit && !old?.hit}\n`);
