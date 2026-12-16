// SIMULATED train and payment provider. Say so in the demo.
import http from 'node:http';

interface Booking {
  id: string;
  kind: string;
  [key: string]: unknown;
}

interface Train {
  code: string;
  depart: string;
  fare: number;
  soldOut?: boolean;
}

const debitsOnly = new Set<string>(); // money taken, no ticket
let bookings: Record<string, Booking> = {};
let faults: Record<string, Record<string, number>> = {};

const trains: Train[] = [
  { code: '12958 SJ Rajdhani (mock)', depart: '2027-01-10T19:55:00+05:30', fare: 1450 },
  { code: '12916 Ashram Exp (mock)', depart: '2027-01-10T22:10:00+05:30', fare: 900 },
  { code: '12986 Double Decker (mock)', depart: '2027-01-10T23:30:00+05:30', fare: 700, soldOut: true },
];

http.createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  const d = (body ? JSON.parse(body) : {}) as Record<string, any>;
  const url = new URL(req.url ?? '/', 'http://x');
  const sid = String(d.sid || d.id || url.searchParams.get('id') || url.searchParams.get('sid')).split('_')[0];
  const f = (faults[sid] ??= {});
  const send = (x: unknown, code = 200) => {
    res.writeHead(code);
    res.end(JSON.stringify(x));
  };
  if (url.pathname === '/trains') return send(trains);
  if (url.pathname === '/bookings')
    return send(Object.values(bookings).filter(b => b.id.startsWith(sid + '_')));
  if (url.pathname === '/fault') {
    f[d.type] = ({ lookupDown: 3, listDown: 3, lateEmail: 1 } as Record<string, number>)[d.type] ?? 1;
    return send({});
  }
  if (url.pathname === '/reset') {
    for (const id in bookings) if (id.startsWith(sid + '_')) delete bookings[id];
    for (const id of debitsOnly) if (id.startsWith(sid + '_')) debitsOnly.delete(id);
    delete faults[sid];
    return send({});
  }
  if (url.pathname === '/evidence') {
    const source = url.searchParams.get('source');
    const down = source === 'listing' ? 'listDown' : source === 'inbox' ? 'lateEmail' : '';
    if ((f[down] ?? 0) > 0) { f[down]!--; return send({ error: 'Unavailable' }, 503); }
    const ids = Object.keys(bookings).filter(k => k.startsWith(sid + '_'));
    return send(source === 'statement'
      ? [...ids, ...[...debitsOnly].filter(k => k.startsWith(sid + '_'))]
      : ids);
  }
  if (url.pathname === '/lookup') {
    if (f.lookupDown > 0) {
      f.lookupDown--;
      return send({}, 503);
    }
    return send({ found: bookings[url.searchParams.get('id') ?? ''] ?? null });
  }
  if (trains.find(t => t.code === d.payload?.code)?.soldOut && d.kind === 'book')
    return send({ error: 'Sold out' }, 409);
  if (f.debitOnly) {
    f.debitOnly = 0;
    debitsOnly.add(d.id);
    return req.socket.destroy();
  }
  bookings[d.id] ??= { id: d.id, kind: d.kind, ...d.payload };
  if (f.timeout) {
    f.timeout = 0;
    return req.socket.destroy(); // booked, reply lost
  }
  const crash = f.crash;
  f.crash = 0;
  send({ crash });
}).listen(4001, '127.0.0.1');
