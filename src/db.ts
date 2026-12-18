import { DatabaseSync } from 'node:sqlite';

export interface ActionRow {
  id: string;
  kind: string;
  request_id: string;
  payload: string;
  status: string;
  attempts: number;
  checks: number;
  note: string;
}

export const db = new DatabaseSync(process.env.LEDGER || 'ledger.db');
// busy_timeout must be set before journal_mode: server and worker open the
// ledger at the same time, and the WAL switch needs the schema lock.
db.exec('PRAGMA busy_timeout=3000;');
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS actions(id TEXT PRIMARY KEY, kind TEXT, request_id TEXT, payload TEXT,
 status TEXT DEFAULT 'pending', attempts INT DEFAULT 0, checks INT DEFAULT 0, note TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);`);

export const get = <T>(k: string, d: T): T => {
  const r = db.prepare('SELECT v FROM kv WHERE k=?').get(k) as { v: string } | undefined;
  return r ? (JSON.parse(r.v) as T) : d;
};
export const set = (k: string, v: unknown) =>
  db.prepare('INSERT OR REPLACE INTO kv VALUES(?,?)').run(k, JSON.stringify(v));
export const actions = (sid = ''): ActionRow[] =>
  db.prepare('SELECT * FROM actions WHERE id LIKE ? ORDER BY rowid')
    .all(sid ? sid + ':%' : '%') as unknown as ActionRow[];
export const add = (id: string, kind: string, payload: unknown) =>
  db.prepare('INSERT OR IGNORE INTO actions(id,kind,request_id,payload) VALUES(?,?,?,?)')
    .run(id, kind, id.split(':')[0] + '_' + crypto.randomUUID(), JSON.stringify(payload));
