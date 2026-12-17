import test from 'node:test';
import assert from 'node:assert/strict';
import { trainRefund, flightDelayRights } from './rules.js';

const DEP = '2027-01-10T17:30:00+05:30';
const at = (hoursBefore: number) => new Date(Date.parse(DEP) - hoursBefore * 3600000).toISOString();

test('train: inside 8 hours of departure refunds nothing', () => {
  const r = trainRefund({ fare: 1000, departure: DEP, cancelAt: at(4), travelClass: 'SL' });
  assert.equal(r.amount, 0);
  assert.match(r.note!, /8-hour/);
  assert.ok(r.source && r.asOf);
});

test('train: 8-24h before departure refunds half', () => {
  assert.equal(trainRefund({ fare: 1000, departure: DEP, cancelAt: at(8) }).amount, 500);
  assert.equal(trainRefund({ fare: 1000, departure: DEP, cancelAt: at(23.9) }).amount, 500);
});

test('train: 24-72h before departure refunds three quarters', () => {
  assert.equal(trainRefund({ fare: 1000, departure: DEP, cancelAt: at(24) }).amount, 750);
  assert.equal(trainRefund({ fare: 1000, departure: DEP, cancelAt: at(72) }).amount, 750);
});

test('train: over 72h refunds fare minus flat class charge', () => {
  assert.equal(trainRefund({ fare: 1000, departure: DEP, cancelAt: at(73), travelClass: 'SL' }).amount, 880);
  assert.equal(trainRefund({ fare: 1000, departure: DEP, cancelAt: at(100), travelClass: '3A' }).amount, 820);
  assert.equal(trainRefund({ fare: 100, departure: DEP, cancelAt: at(100), travelClass: '2S' }).amount, 40);
  // Flat charge never exceeds the fare.
  assert.equal(trainRefund({ fare: 50, departure: DEP, cancelAt: at(100), travelClass: 'SL' }).amount, 0);
});

test('train: waitlisted and cancelled tickets', () => {
  assert.equal(trainRefund({ fare: 1000, departure: DEP, cancelAt: at(1), status: 'waitlisted' }).amount, 1000);
  assert.equal(trainRefund({ fare: 1000, departure: DEP, cancelAt: at(100), status: 'cancelled' }).amount, 0);
});

test('train: bad departure gives zero, not a guess', () => {
  assert.equal(trainRefund({ fare: 1000, departure: 'not-a-date' }).amount, 0);
});

test('flight: under 6h delay earns meals only after the block-time threshold', () => {
  // A 3h block time puts the meals threshold at a 3h expected delay.
  const r = flightDelayRights({ expectedDelayMin: 200, blockTimeMin: 180, departure: '2027-01-10T09:00:00+05:30' });
  assert.deepEqual(r.map(x => x.kind), ['meals']);
  assert.equal(flightDelayRights({ expectedDelayMin: 150, blockTimeMin: 180 }).length, 0);
  assert.equal(flightDelayRights({ expectedDelayMin: 60, blockTimeMin: 180 }).length, 0);
});

test('flight: over 6h delay earns alternate-or-refund plus hotel rules', () => {
  const day = flightDelayRights({ expectedDelayMin: 400, fare: 5000, departure: '2027-01-10T09:00:00+05:30' });
  assert.deepEqual(day.map(x => x.kind), ['meals', 'alternate-or-refund']);
  const alt = day.find(x => x.kind === 'alternate-or-refund')!;
  assert.equal(alt.amount, 5000);
  // 09:00 IST departure is not in the 20:00-03:00 window, and 6.7h < 24h: no hotel.
  const night = flightDelayRights({ expectedDelayMin: 400, fare: 5000, departure: '2027-01-10T22:00:00+05:30' });
  assert.ok(night.some(x => x.kind === 'hotel'));
  const long = flightDelayRights({ expectedDelayMin: 1500, fare: 5000, departure: '2027-01-10T09:00:00+05:30' });
  assert.ok(long.some(x => x.kind === 'hotel'));
});
