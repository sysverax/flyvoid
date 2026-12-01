import { TravelClass } from "../../cancelled-flights/entities/enums";

/**
 * Settings of the hotel selection algorithm. Per airline (airline_hotel_selection_settings,
 * with these as the defaults): radius preferences, minimum stars per cabin and the
 * pay-at-property mode. Everything else is platform-wide and lives here.
 */

export enum PayAtPropertyMode {
  /** Hotels with a pay-at-property fee are removed. */
  EXCLUDE = "EXCLUDE",
  /** The fee is scored with the no-fee factor; the airline owes it (reported per currency). */
  AIRLINE_PAYS = "AIRLINE_PAYS",
  /** The fee is scored with the no-fee factor; the passenger pays it at the hotel. */
  PASSENGER_PAYS = "PASSENGER_PAYS",
}

/** Weight points of the five scoring factors; a full set sums to 100. */
export interface FactorWeights {
  cost: number;
  distance: number;
  stars: number;
  capacity: number;
  noFee: number;
}

/** Cabins in allocation order: the highest cabin is placed first. */
export const CABIN_ALLOCATION_ORDER: readonly TravelClass[] = [
  TravelClass.FIRST_CLASS,
  TravelClass.BUSINESS,
  TravelClass.PREMIUM_ECONOMY,
  TravelClass.ECONOMY,
];

/** What an airline may save as radius preferences; the default below is only the starting value. */
export const RADIUS_PREFERENCE_LIMITS = { maxCount: 3, maxKm: 70 } as const;
export const DEFAULT_RADIUS_PREFERENCES_KM: readonly number[] = [10, 30, 70];

export const MIN_STARS_LIMITS = { min: 1, max: 5 } as const;
export const DEFAULT_MIN_STARS: Readonly<Record<TravelClass, number>> = {
  [TravelClass.FIRST_CLASS]: 4,
  [TravelClass.BUSINESS]: 4,
  [TravelClass.PREMIUM_ECONOMY]: 3,
  [TravelClass.ECONOMY]: 3,
};

export const DEFAULT_PAY_AT_PROPERTY_MODE = PayAtPropertyMode.EXCLUDE;

/** Standard weights per cabin (the row used with Exclude). */
export const STANDARD_WEIGHTS: Readonly<Record<TravelClass, FactorWeights>> = {
  [TravelClass.ECONOMY]: { cost: 40, distance: 35, stars: 15, capacity: 10, noFee: 0 },
  [TravelClass.PREMIUM_ECONOMY]: { cost: 35, distance: 35, stars: 20, capacity: 10, noFee: 0 },
  [TravelClass.BUSINESS]: { cost: 20, distance: 40, stars: 30, capacity: 10, noFee: 0 },
  [TravelClass.FIRST_CLASS]: { cost: 10, distance: 40, stars: 40, capacity: 10, noFee: 0 },
};

/** Added to a cabin's weights when the airline's mode is Airline pays or Passenger pays. */
export const PAY_AT_PROPERTY_FEE_ADJUSTMENT: Readonly<FactorWeights> = {
  cost: -5,
  distance: 0,
  stars: -5,
  capacity: 0,
  noFee: 10,
};

export type SituationKey = "lateNight" | "multiNight" | "largeGroup";

/** Points added to the weights when the situation applies. Every row sums to 0. */
export const SITUATION_ADJUSTMENTS: Readonly<Record<SituationKey, FactorWeights>> = {
  lateNight: { cost: -10, distance: 15, stars: -5, capacity: 0, noFee: 0 },
  multiNight: { cost: 10, distance: -10, stars: 0, capacity: 0, noFee: 0 },
  largeGroup: { cost: -5, distance: -5, stars: -5, capacity: 15, noFee: 0 },
};

export const SITUATION_TRIGGERS = {
  /** Allocation time in the departure airport's local time, from this hour... */
  lateNightFromHour: 22,
  /** ...until this hour the next morning. */
  lateNightUntilHour: 5,
  /** Stay of 2 or more nights. */
  multiNightMinNights: 2,
  /** At least this many PNRs on the flight. */
  largeGroupMinPnrs: 100,
} as const;

/** Cost and distance never go below this many weight points. */
export const MIN_COST_DISTANCE_WEIGHT = 10;

/** Capacity counts only rooms priced within this multiple of the hotel's cheapest rate. */
export const CAPACITY_PRICE_BAND = 1.5;

/** A rate's allotment above this is a supplier data error and is capped. */
export const MAX_PLAUSIBLE_ALLOTMENT = 500;
