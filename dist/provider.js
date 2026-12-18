// SIMULATED train and payment provider. Say so in the demo.
import http from 'node:http';
const sold = new Set(); // sid|train code
const reversed = new Set();
const charges = []; // every time money is taken for a train booking
const charge = (id, kind) => {
    if (kind === 'book' && (process.env.NO_DEDUPE || !charges.includes(id)))
        charges.push(id);
};
const debitsOnly = new Map(); // money taken, no ticket
let bookings = {};
let faults = {};
const trains = [
    { code: '12958 SJ Rajdhani (mock)', depart: '2027-01-10T19:55:00+05:30', fare: 1450, arrive: '2027-01-11T00:20:00+05:30', seats: 6, cls: '3AC' },
    { code: '12916 Ashram Exp (mock)', depart: '2027-01-10T22:10:00+05:30', fare: 900, arrive: '2027-01-11T03:05:00+05:30', seats: 2, cls: 'SL' },
    { code: '12986 Double Decker (mock)', depart: '2027-01-10T23:30:00+05:30', fare: 700, arrive: '2027-01-11T05:15:00+05:30', seats: 0, cls: 'CC', soldOut: true },
];
export const handler = (async (req, res) => {
    let body = '';
    for await (const c of req)
        body += c;
    const d = (body ? JSON.parse(body) : {});
    const url = new URL(req.url ?? '/', 'http://x');
    const sid = String(d.sid || d.id || url.searchParams.get('id') || url.searchParams.get('sid')).split('_')[0];
    const f = (faults[sid] ??= {});
    const send = (x, code = 200) => {
        res.writeHead(code);
        res.end(JSON.stringify(x));
    };
    if (url.pathname === '/trains')
        return send(trains.map(t => ({ ...t, soldOut: t.soldOut || sold.has(`${sid}|${t.code}`) })));
    if (url.pathname === '/bookings')
        return send(Object.values(bookings).filter(b => b.id?.startsWith(sid + '_')));
    if (url.pathname === '/fault') {
        f[d.type] = { lookupDown: 3, listDown: 3, lateEmail: 1 }[d.type] ?? 1;
        return send({});
    }
    if (url.pathname === '/event') {
        for (const [id, b] of debitsOnly)
            if (id.startsWith(sid + '_') && !reversed.has(id)) { // assumption: no ticket after money is returned
                if (d.type === 'ticket')
                    bookings[id] = { ...b, boughtAt: new Date().toISOString() };
                else
                    reversed.add(id);
            }
        return send({});
    }
    if (url.pathname === '/reset') {
        for (const id of reversed)
            if (id.startsWith(sid + '_'))
                reversed.delete(id);
        for (const id in bookings)
            if (id.startsWith(sid + '_'))
                delete bookings[id];
        for (const id of debitsOnly.keys())
            if (id.startsWith(sid + '_'))
                debitsOnly.delete(id);
        delete faults[sid];
        for (const k of sold)
            if (k.startsWith(sid + '|'))
                sold.delete(k);
        for (let i = charges.length - 1; i >= 0; i--)
            if (charges[i].startsWith(sid + '_'))
                charges.splice(i, 1);
        return send({});
    }
    if (url.pathname === '/evidence') {
        const source = url.searchParams.get('source');
        const down = source === 'listing' ? 'listDown' : '';
        if ((f[down] ?? 0) > 0) {
            f[down]--;
            return send({ error: 'Unavailable' }, 503);
        }
        const ids = Object.keys(bookings).filter(k => k.startsWith(sid + '_'));
        if (source === 'inbox') { // messages like a real ticket email: no request ID
            if ((f.lateEmail ?? 0) > 0) {
                f.lateEmail--;
                return send([]);
            }
            return send(ids.filter(k => bookings[k].kind === 'book').map(k => {
                const b = bookings[k];
                const pnr = '8' + String(parseInt(k.slice(-8), 16)).padStart(9, '0').slice(-9);
                const pax = b.passengers ?? (b.passenger ? [b.passenger] : ['TEST TRAVELLER']);
                const text = `IRCTC e-ticket CONFIRMED. PNR ${pnr}, train ${b.code.split(' ')[0]}, journey ${b.date}, passenger ${pax.join(' & ')}, fare Rs ${b.fare}, booked ${b.boughtAt}`;
                return { sender: 'IRCTC-mock', receivedAt: b.boughtAt, text };
            }));
        }
        return send(source === 'statement'
            ? [...ids, ...[...debitsOnly.keys()].filter(k => k.startsWith(sid + '_')),
                ...[...reversed].filter(k => k.startsWith(sid + '_')).map(k => 'reversed:' + k)]
            : ids);
    }
    if (url.pathname === '/lookup') {
        if (f.lookupDown > 0) {
            f.lookupDown--;
            return send({}, 503);
        }
        return send({ found: bookings[url.searchParams.get('id') ?? ''] ?? null });
    }
    if (url.pathname !== '/act')
        return send({ error: 'Not found' }, 404);
    if (!d.id)
        return send({ error: 'Missing request id' }, 400);
    if (trains.find(t => t.code === d.payload?.code)?.soldOut && d.kind === 'book')
        return send({ error: 'Sold out' }, 409);
    if (f.sellOut && d.kind === 'book') {
        f.sellOut = 0;
        sold.add(`${sid}|${d.payload.code}`);
        return send({ error: 'Sold out' }, 409);
    }
    // Debit-only is per request: once money is taken without a ticket, every retry
    // for that ID drops too, so the ledger exhausts attempts and asks a human.
    if (f.debitOnly || debitsOnly.has(d.id)) {
        f.debitOnly = 0;
        charge(d.id, d.kind);
        debitsOnly.set(d.id, { id: d.id, kind: d.kind, ...d.payload });
        return req.socket.destroy();
    }
    charge(d.id, d.kind);
    const key = process.env.NO_DEDUPE && bookings[d.id] ? `${d.id}#${charges.length}` : d.id;
    bookings[key] ??= { id: d.id, kind: d.kind, ...d.payload, boughtAt: new Date().toISOString() };
    if (f.timeout) {
        f.timeout = 0;
        return req.socket.destroy(); // booked, reply lost
    }
    const crash = f.crash;
    f.crash = 0;
    send({ crash });
});
export const snapshot = (sid) => ({
    bookings: Object.entries(bookings).filter(([k]) => k.startsWith(sid + '_')).map(([, b]) => b),
    charges: charges.filter(k => k.startsWith(sid + '_') && !reversed.has(k)), // money still held
});
if (!process.env.CHAOS)
    http.createServer(handler).listen(4001, '127.0.0.1');
