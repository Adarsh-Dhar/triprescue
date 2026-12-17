// Plain-code money rules for India. AI never computes these numbers.
// Every result carries the rule's source and the date it was verified.
export interface Money {
  amount: number; // rupees recoverable (or owed, for flight rights with a fare)
  label: string;
  source: string;
  asOf: string;
  note?: string;
}

const TRAIN_SRC = 'Railway Passengers (Cancellation of Ticket and Refund of Fare) rules, MoR slabs notified 2026-03-24';
const FLIGHT_SRC = 'DGCA CAR M Part IV (rev. 4, eff. 15 Feb 2023)';
const AS_OF = '2026-12-17'; // date these rules were checked against the sources

export type TrainClass = '1A' | '2A' | '3A' | 'CC' | 'SL' | '2S';
export type TicketStatus = 'confirmed' | 'waitlisted' | 'rac' | 'cancelled' | 'unknown';

// Flat cancellation charges (per passenger, excl. GST) used only for the >72h slab.
const FLAT: Record<TrainClass, number> = { '1A': 240, '2A': 200, '3A': 180, CC: 180, SL: 120, '2S': 60 };

export interface TrainRefundInput {
  fare: number;
  departure: string; // ISO 8601 scheduled departure of the ticket being cancelled
  cancelAt?: string; // ISO 8601; defaults to now
  travelClass?: TrainClass;
  status?: TicketStatus;
  count?: number; // passengers; fare is the total for all of them
}

// What comes back if the traveller cancels this train ticket now.
export function trainRefund({ fare, departure, cancelAt, travelClass = 'SL', status = 'confirmed', count = 1 }: TrainRefundInput): Money {
  const base = { source: TRAIN_SRC, asOf: AS_OF };
  if (status === 'cancelled') return { ...base, amount: 0, label: 'already cancelled', note: 'Nothing left to recover' };
  if (status === 'waitlisted')
    return { ...base, amount: fare, label: 'waitlisted ticket', note: 'WL cancelled before charting normally refunds in full; confirm chart status' };
  const hours = (Date.parse(departure) - Date.parse(cancelAt ?? new Date().toISOString())) / 3600000;
  if (!Number.isFinite(hours)) return { ...base, amount: 0, label: 'unknown departure', note: 'Cannot compute a refund without a departure time' };
  // Slabs notified Mar 2026: <8h none, 8-24h half, 24-72h three-quarter, >72h flat charge only.
  if (hours < 8) return { ...base, amount: 0, label: 'cancelled under 8h before departure', note: 'No refund inside the 8-hour window' };
  if (hours < 24) return { ...base, amount: Math.round(fare * 0.5), label: 'cancelled 8-24h before departure', note: '50% of fare refunded' };
  if (hours <= 72) return { ...base, amount: Math.round(fare * 0.75), label: 'cancelled 24-72h before departure', note: '75% of fare refunded' };
  const flat = FLAT[travelClass] * count;
  return { ...base, amount: Math.max(0, fare - flat), label: 'cancelled over 72h before departure', note: `Fare minus ₹${flat} flat charge (excl. GST); Shatabdi/Rajdhani/dynamic fares may differ` };
}

export interface FlightRight {
  kind: 'meals' | 'alternate-or-refund' | 'hotel' | 'full-refund';
  amount: number; // rupees, when the right has a cash value
  label: string;
  source: string;
  asOf: string;
}

export interface FlightDelayInput {
  expectedDelayMin: number;
  fare?: number;
  departure?: string; // ISO 8601 scheduled departure, used for the 20:00-03:00 hotel rule
  blockTimeMin?: number; // scheduled block time; meals thresholds depend on it
}

// Rights a passenger holds when a domestic flight is delayed. Cash amounts only where the rule fixes one.
export function flightDelayRights({ expectedDelayMin, fare = 0, departure, blockTimeMin }: FlightDelayInput): FlightRight[] {
  const rights: FlightRight[] = [];
  const h = expectedDelayMin / 60;
  // Meals: expected delay past 2h (block <=2h), 3h (block <=5h), or 4h (longer block).
  const mealAt = blockTimeMin === undefined ? 2 : blockTimeMin <= 150 ? 2 : blockTimeMin <= 300 ? 3 : 4;
  if (h >= mealAt) rights.push({ kind: 'meals', amount: 0, label: `Free meals after ~${mealAt}h expected delay`, source: FLIGHT_SRC, asOf: AS_OF });
  if (h > 6) {
    rights.push({ kind: 'alternate-or-refund', amount: fare, label: 'Alternate flight within 6h or full refund of ticket', source: FLIGHT_SRC, asOf: AS_OF });
    const dep = departure ? Date.parse(departure) : NaN;
    // The 20:00-03:00 window is on the Indian departure clock, not the server's.
    const istHour = Number.isFinite(dep) ? new Date(dep + 5.5 * 3600000).getUTCHours() : NaN;
    const night = Number.isFinite(istHour) && (istHour >= 20 || istHour < 3);
    if (h > 24 || (night && h > 6))
      rights.push({ kind: 'hotel', amount: 0, label: 'Free hotel accommodation and transfers', source: FLIGHT_SRC, asOf: AS_OF });
  }
  return rights;
}
