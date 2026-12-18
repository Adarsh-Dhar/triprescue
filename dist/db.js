import { DatabaseSync } from 'node:sqlite';
export const db = new DatabaseSync(process.env.LEDGER || 'ledger.db');
// busy_timeout must be set before journal_mode: server and worker open the
// ledger at the same time, and the WAL switch needs the schema lock.
db.exec('PRAGMA busy_timeout=3000;');
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS actions(id TEXT PRIMARY KEY, kind TEXT, request_id TEXT, payload TEXT,
 status TEXT DEFAULT 'pending', attempts INT DEFAULT 0, checks INT DEFAULT 0, note TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);`);
export const get = (k, d) => {
    const r = db.prepare('SELECT v FROM kv WHERE k=?').get(k);
    return r ? JSON.parse(r.v) : d;
};
export const set = (k, v) => db.prepare('INSERT OR REPLACE INTO kv VALUES(?,?)').run(k, JSON.stringify(v));
export const actions = (sid = '') => db.prepare('SELECT * FROM actions WHERE id LIKE ? ORDER BY rowid')
    .all(sid ? sid + ':%' : '%');
export const add = (id, kind, payload) => db.prepare('INSERT OR IGNORE INTO actions(id,kind,request_id,payload) VALUES(?,?,?,?)')
    .run(id, kind, id.split(':')[0] + '_' + crypto.randomUUID(), JSON.stringify(payload));
