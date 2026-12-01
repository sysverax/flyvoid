import {
  FactorWeights,
  MIN_COST_DISTANCE_WEIGHT,
  PayAtPropertyMode,
  SITUATION_TRIGGERS,
  SituationKey,
} from "../../common/constants/hotel-selection.constants";
import { TravelClass } from "../entities/enums";
import { HotelSelectionConfig } from "./config";

export type SituationFlags = Record<SituationKey, boolean>;

export const NO_SITUATIONS: SituationFlags = {
  lateNight: false,
  multiNight: false,
  largeGroup: false,
};

const FACTORS: Array<keyof FactorWeights> = [
  "cost",
  "distance",
  "stars",
  "capacity",
  "noFee",
];

const add = (a: FactorWeights, b: FactorWeights): FactorWeights => ({
  cost: a.cost + b.cost,
  distance: a.distance + b.distance,
  stars: a.stars + b.stars,
  capacity: a.capacity + b.capacity,
  noFee: a.noFee + b.noFee,
});

/**
 * A cabin's final weights: its standard row, plus the fee adjustment in
 * Airline pays and Passenger pays mode, plus every situation that applies.
 *
 * Safety rule: cost and distance never go below 10 points; stars, capacity and
 * no-fee never go below 0. Whatever that adds on top of 100 is taken from stars
 * first, then from capacity, so the total stays 100.
 */
export function computeWeights(
  cabin: TravelClass,
  mode: PayAtPropertyMode,
  situations: SituationFlags,
  config: HotelSelectionConfig,
): FactorWeights {
  let weights = { ...config.standardWeights[cabin] };
  if (mode !== PayAtPropertyMode.EXCLUDE) {
    weights = add(weights, config.feeAdjustment);
  }
  for (const key of Object.keys(situations) as SituationKey[]) {
    if (situations[key]) {
      weights = add(weights, config.situationAdjustments[key]);
    }
  }

  weights.cost = Math.max(weights.cost, MIN_COST_DISTANCE_WEIGHT);
  weights.distance = Math.max(weights.distance, MIN_COST_DISTANCE_WEIGHT);
  weights.stars = Math.max(weights.stars, 0);
  weights.capacity = Math.max(weights.capacity, 0);
  weights.noFee = Math.max(weights.noFee, 0);

  let excess = FACTORS.reduce((sum, factor) => sum + weights[factor], 0) - 100;
  for (const factor of ["stars", "capacity"] as const) {
    if (excess <= 0) break;
    const taken = Math.min(weights[factor], excess);
    weights[factor] -= taken;
    excess -= taken;
  }
  if (Math.abs(excess) > 1e-9) {
    throw new Error(
      `Weights for ${cabin} cannot be balanced to 100 (off by ${excess})`,
    );
  }
  return weights;
}

/** Local hour (0-23) of a moment in an IANA time zone. */
function localHour(at: Date, timeZone: string): number {
  const hour = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    hourCycle: "h23",
    timeZone,
  }).format(at);
  return Number(hour);
}

/** Late-night: allocation time in the airport's local time is 22:00 up to 05:00. */
export function isLateNight(at: Date, airportTimeZone: string): boolean {
  const hour = localHour(at, airportTimeZone);
  return (
    hour >= SITUATION_TRIGGERS.lateNightFromHour ||
    hour < SITUATION_TRIGGERS.lateNightUntilHour
  );
}

/** Which situations hold for the flight. */
export function detectFlightSituations(input: {
  now: Date;
  airportTimeZone: string;
  nights: number;
  pnrCount: number;
}): SituationFlags {
  return {
    lateNight: isLateNight(input.now, input.airportTimeZone),
    multiNight: input.nights >= SITUATION_TRIGGERS.multiNightMinNights,
    largeGroup: input.pnrCount >= SITUATION_TRIGGERS.largeGroupMinPnrs,
  };
}
