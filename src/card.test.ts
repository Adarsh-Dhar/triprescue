import test from 'node:test';
import assert from 'node:assert/strict';
import { actionCard } from './card.js';
const quote = { amount: 0, label: 'x', source: 's', asOf: 'd' };
const base = { risk: true, delay: 180, fare: 1000, quote, options: [{ depart: '2027-01-10T22:10:00+05:30' }] };
test('3h delay: meals only, full fare lost', () => {
  const c = actionCard(base)!;
  assert.equal(c.lose, 1000);
  assert.equal(c.rights.length, 1);
  assert.match(c.rights[0]!, /meals/i);
});
test('7h delay with no train: asks for another way, shows refund right', () => {
  const c = actionCard({ ...base, delay: 420, options: [] })!;
  assert.equal(c.by, null);
  assert.ok(c.rights.some(r => /refund/i.test(r)));
});
test('no risk, no card', () => assert.equal(actionCard({ ...base, risk: false }), null));
