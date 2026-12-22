// Holt Preise, verschlüsselt sie und legt sie in cockpit/daten.json ab.
import { webcrypto as c } from 'node:crypto';
import fs from 'node:fs';
const { SERPAPI_KEY, COCKPIT_CODE, REISE, MOCK, START_TOKEN, W_HIN, W_RUECK, W_ART } = process.env;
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
const clean = ({ token, ...f }) => f;
const list = (j) => [...(j?.best_flights ?? []), ...(j?.other_flights ?? [])].filter((o) => o.price > 0 && o.flights?.length);
const row = (o) => ({ via: o.layovers?.[0]?.id ?? null, air: [...new Set(o.flights.map((f) => f.airline))].join(' und '), no: o.flights.map((f) => f.flight_number).join(', '),
  dep: o.flights[0].departure_airport.time, arr: o.flights.at(-1).arrival_airport.time, seg: o.flights.map((f) => ({ n: f.flight_number, a: f.departure_airport.id, b: f.arrival_airport.id, d: f.departure_airport.time, e: f.arrival_airport.time, m: f.duration, spaet: f.often_delayed_by_over_30_min || undefined })), dur: o.total_duration, lay: o.layovers?.[0]?.duration ?? 0, price: o.price });
const viaOk = (o) => o.layovers?.length === 1 && ['DEN', 'LAX'].includes(o.layovers[0].id);
const best = (a, n) => a.sort((x, y) => x.price - y.price).slice(0, n);
let url = old?.url;
const ins = (j) => { const i = j?.price_insights; return i ? { stufe: i.price_level, von: i.typical_price_range?.[0], bis: i.typical_price_range?.[1] } : undefined; };
let insMain = old?.ins;
const ziel = async (p) => { const j = await search({ deep_search: 'true', exclude_conns: NO, ...p }); if (!j) return null; if (!p.travel_class) { url = j.search_metadata?.google_flights_url ?? url; if (p.layover_duration && !p.include_airlines) insMain = ins(j) ?? insMain; } return best(list(j).filter(viaOk).map((o) => ({ ...row(o), token: o.departure_token })), 8); };
// Kofferpreis: Hinflug -> Rückflug -> Tarife. Liefert günstigsten Tarif und günstigsten Tarif mit Aufgabegepäck.
async function koffer(f, p, ok) {
  const back = list(await search({ ...p, departure_token: f.token })).filter((o) => o.booking_token), by = (x, y) => x.price - y.price, pick = back.filter(ok).sort(by)[0] ?? back.sort(by)[0]; if (!pick) return null;
  const j = await search({ ...p, booking_token: pick.booking_token, hl: 'en' });
  const opt = (j?.booking_options ?? []).filter((o) => !o.separate_tickets && o.together?.price > 0).map((o) => ({ who: o.together.book_with, line: !!o.together.airline, name: o.together.option_title ?? '', price: o.together.price, bags: o.together.baggage_prices ?? [] })).sort(by);
  if (!opt.length) return null;
  const frei = opt.filter((o) => o.bags.some((b) => /checked bag.*free|free checked bag/i.test(b)));
  console.log('Tarife:', opt.length, 'mit Koffer:', frei.length);
  const fee = Math.max(0, ...opt.filter((o) => o.line).flatMap((o) => o.bags).map((b) => +(/^1st checked bag: (\d+)/.exec(b)?.[1] ?? 0)));
  return { no: f.no, fee, base: opt[0], mit: frei.find((o) => o.line) ?? frei[0] ?? null, back: row(pick) };
}
const nonstop = async (to) => { const p = { arrival_id: to, stops: '1' }, j = await search({ ...p, deep_search: 'true' }); if (!j) return null; const f = best(list(j).map((o) => ({ ...row(o), to, token: o.departure_token })), 3); if (!f.length) return null; return { f: f.map(clean), bag: f[0].token ? await koffer(f[0], p, (o) => !o.layovers?.length) : null }; };
const JOBS = {
  main: () => ziel({ layover_duration: '120,420' }),
  kurz: () => ziel({}),
  lax: () => ziel({ layover_duration: '120,420', include_airlines: 'STAR_ALLIANCE', exclude_conns: NO + ',DEN,YYZ,YUL,YVR,IAH,FRA,ZRH,VIE' }),
  direktDEN: () => nonstop('DEN'),
  direktLAX: () => nonstop('LAX'),
  prem: () => ziel({ travel_class: '2', layover_duration: '90,480' }),
  // Anderer Abflughafen: fester Termin und der bisher günstigste Tag.
  fra: async () => {
    const low = Object.entries(old?.alt ?? {}).filter(([k, a]) => k.startsWith('phx_') && a.scan && a.f?.length).sort((x, y) => x[1].f[0].price - y[1].f[0].price || (x[0] < y[0] ? 1 : -1))[0]?.[0].split('_');
    const out = [];
    for (const [hin, rueck] of [[trip.out, trip.back], ...(low ? [[low[1], low[2]]] : [])]) {
      const alle = list(await search({ departure_id: 'FRA', outbound_date: hin, return_date: rueck, deep_search: 'true', exclude_conns: NO.replace('FRA', '') }));
      console.log('Treffer:', alle.length, 'über', [...new Set(alle.map((o) => o.layovers?.map((l) => l.id).join('+') || 'direkt'))].join(' '));
      out.push(...best(alle.filter((o) => !o.layovers?.length || viaOk(o)).map(row).filter((r) => r.price < 3000 * trip.adults), 4).map((r) => ({ ...r, from: 'FRA', out: hin, back: rueck })));
    }
    return out.length ? out : null;
  },
  // Dieselbe Strecke, aber wie aus den USA gebucht, in Dollar.
  us: async () => {
    const p = { gl: 'us', hl: 'en', currency: 'USD' }, j = await search({ ...p, deep_search: 'true', exclude_conns: NO, layover_duration: '120,420' });
    const f = best(list(j).filter(viaOk).map((o) => ({ ...row(o), token: o.departure_token })), 4), d = f.find((x) => x.via === 'DEN') ?? f[0]; if (!d) return null;
    const kurs = await fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR').then((r) => r.json()).then((r) => r.rates.EUR).catch(() => null);
    return { de: jobs.main?.f?.find((x) => x.no === d.no)?.price, f: f.map(clean), kurs: kurs ?? 0.9354, kursEcht: !!kurs, bag: d.token ? await koffer(d, p, (o) => viaOk(o) && o.layovers[0].duration >= 60) : null };
  },
  koffer: async () => {
    const f = jobs.main?.f?.find((x) => x.via === 'DEN' && x.token) ?? jobs.main?.f?.find((x) => x.token); if (!f) return null;
    return koffer(f, {}, (o) => viaOk(o) && o.layovers[0].duration >= 60);
  }
};
async function save(data) {
  const s = c.getRandomValues(new Uint8Array(16)), v = c.getRandomValues(new Uint8Array(12));
  fs.writeFileSync(FILE, JSON.stringify({ t: now, s: b64(s), v: b64(v), c: b64(await c.subtle.encrypt({ name: 'AES-GCM', iv: v }, await key(s, 'encrypt'), enc.encode(JSON.stringify(data)))) }) + '\n');
  console.log('Neuer Stand gespeichert.');
}
// Andere Reisedaten: eigene kleine Abfrage, der normale Stand bleibt unberührt.
if (W_HIN || W_RUECK) {
  const day = (x) => /^\d{4}-\d\d-\d\d$/.test(x ?? '') && !isNaN(Date.parse(x));
  if (!old || !day(W_HIN) || !day(W_RUECK) || W_RUECK <= W_HIN || Date.parse(W_HIN) < now) { console.log('Datum ungültig.'); process.exit(0); }
  const road = W_ART === 'road', id = `${road ? 'road' : 'phx'}_${W_HIN}_${W_RUECK}`, sane = (x) => x.price < 3000 * trip.adults, alt = Object.fromEntries(Object.entries(old.alt ?? {}).filter(([, a]) => a.f.every(sane))), days = { outbound_date: W_HIN, return_date: W_RUECK };
  if (!MOCK && alt[id]?.f?.length && now - alt[id].t < 6 * 36e5) { console.log('Noch frisch, keine Abfrage.'); process.exit(0); }
  if ((old.used ?? 0) >= 26) alt[id] = { t: now, f: [], full: true };
  else {
    let f;
    if (road) { f = []; for (const to of ['DEN', 'LAX']) f.push(...best(list(await search({ ...days, arrival_id: to, stops: '1', deep_search: 'true' })).map((o) => ({ ...row(o), to })).filter(sane), 2)); }
    else {
      f = [];
      // erst wie beim festen Termin, dann ohne Umstiegsfilter
      for (const p of [{ layover_duration: '120,420' }, {}]) {
        const all = list(await search({ ...days, deep_search: 'true', exclude_conns: NO, ...p }));
        console.log('Treffer:', all.length, 'über', [...new Set(all.map((o) => o.layovers?.map((l) => l.id).join('+')))].join(' '));
        f = best(all.filter(viaOk).map(row).filter(sane), 6); if (f.length) break;
      }
      f = f.filter((x) => x.price <= f[0].price * 2);
    }
    alt[id] = { t: now, f };
  }
  const keep = Object.entries(alt).sort((x, y) => y[1].t - x[1].t).slice(0, 26);
  console.log('Abfragen:', count, 'Verbindungen:', alt[id].f.length);
  await save({ ...old, alt: Object.fromEntries(keep), used: (old.used ?? 0) + count, start: START_TOKEN || undefined });
  process.exit(0);
}
const jobs = Object.fromEntries(Object.entries(old?.jobs ?? {}).filter(([n]) => JOBS[n]));
const run = async (n) => { const f = await JOBS[n](); if (f) jobs[n] = { t: now, f }; else if (jobs[n]) jobs[n] = { ...jobs[n], miss: now }; else jobs[n] = { t: 0, f: null, miss: now }; };
await run('main');
const rest = Object.keys(JOBS).filter((n) => n !== 'main'), fresh = rest.filter((n) => !jobs[n]);
// Kontingent schonen: pro Lauf ein großer oder zwei kleine Aufträge, und nur wenn sie alt genug sind.
const BIG = ['us', 'fra', 'direktDEN', 'direktLAX', 'koffer'], when = (n) => jobs[n].miss ?? jobs[n].t, due = rest.filter((n) => jobs[n] && now - when(n) > (BIG.includes(n) ? 92 : 46) * 36e5).sort((x, y) => when(x) - when(y));
const todo = fresh.length ? fresh : BIG.includes(due[0]) ? due.slice(0, 1) : due.filter((n) => !BIG.includes(n)).slice(0, 2);
for (const n of todo) await run(n);

// Tagesvergleich: gleiche Reisedauer, drei Tage früher bis drei Tage später.
const alt = { ...(old?.alt ?? {}) }, shift = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const tage = [-3, -2, -1, 1, 2, 3].map((n) => ({ hin: shift(trip.out, n), rueck: shift(trip.back, n) })).filter((x) => Date.parse(x.hin) > now + 864e5).map((x) => ({ ...x, id: `phx_${x.hin}_${x.rueck}` }));
const neu = tage.filter((x) => !alt[x.id]?.scan), faellig = tage.filter((x) => alt[x.id]?.scan && now - alt[x.id].t > 56 * 36e5).sort((x, y) => alt[x.id].t - alt[y.id].t).slice(0, 3);
for (const x of neu.length ? neu : faellig) {
  const j = await search({ outbound_date: x.hin, return_date: x.rueck, deep_search: 'true', exclude_conns: NO, layover_duration: '120,420' });
  if (!j && alt[x.id]?.scan) { alt[x.id].t += 12 * 36e5; continue; }
  let f = best(list(j).filter(viaOk).map(row).filter((r) => r.price < 3000 * trip.adults), 6);
  f = f.filter((r) => r.price <= f[0].price * 2);
  alt[x.id] = { t: now, f, scan: true, ins: ins(j) };
}

const young = (n, h) => (jobs[n]?.f && now - jobs[n].t < h * 36e5 ? jobs[n].f : null);
const seen = new Map();
for (const n of ['main', 'kurz', 'lax']) for (const f of young(n, 48) ?? []) if (!seen.has(f.no + f.dep)) seen.set(f.no + f.dep, f);
const all = [...seen.values()].map(clean).sort((x, y) => x.price - y.price), flights = all.filter((f) => f.price <= all[0].price * 2);
console.log('Abfragen:', count, 'Verbindungen:', flights.length, 'Aufträge:', todo.join(' '));
if (!flights.length) { console.log('Keine passende Verbindung gefunden, alter Stand bleibt.'); process.exit(0); }
const bags = { PHX: jobs.koffer?.f ?? null, DEN: young('direktDEN', 120)?.bag ?? null, LAX: young('direktLAX', 120)?.bag ?? null }, extra = bags.PHX?.mit ? Math.max(0, bags.PHX.mit.price - bags.PHX.base.price) : null;
// Die Grenze gilt für den Preis mit Koffer und mindestens zwei Stunden Umstieg.
const hit = extra != null && Math.min(...flights.filter((f) => f.lay >= 120).map((f) => f.price)) + extra <= trip.alarm;
const history = [...(old?.history ?? []), [now, flights[0].price]].slice(-400);
const data = { t: now, trip, flights, road: [...(young('direktDEN', 120)?.f ?? []), ...(young('direktLAX', 120)?.f ?? [])], up: { prem: young('prem', 96)?.map(clean)[0] ?? null }, bags, fra: young('fra', 130) ?? [], us: jobs.us?.f ? { t: jobs.us.t, ...jobs.us.f } : null, history, url, hit, jobs, alt, ins: insMain, tage: tage.map((x) => x.id), used: old?.used, start: START_TOKEN || undefined };
await save(data);
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `alarm=${hit && !old?.hit}\n`);
