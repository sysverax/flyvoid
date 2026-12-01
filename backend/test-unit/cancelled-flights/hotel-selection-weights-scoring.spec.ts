import { describe, expect, it } from "@jest/globals";
import { PayAtPropertyMode } from "../../src/common/constants/hotel-selection.constants";
import { TravelClass } from "../../src/cancelled-flights/entities/enums";
import { resolveHotelSelectionConfig } from "../../src/cancelled-flights/hotel-selection/config";
import {
  capacityScore,
  costScore,
  distanceScore,
  noFeeScore,
  noFeeYesNo,
  starScore,
} from "../../src/cancelled-flights/hotel-selection/scoring";
import {
  computeWeights,
  detectFlightSituations,
  isLateNight,
  NO_SITUATIONS,
} from "../../src/cancelled-flights/hotel-selection/weights";

const config = resolveHotelSelectionConfig();
const { EXCLUDE, AIRLINE_PAYS, PASSENGER_PAYS } = PayAtPropertyMode;
const w = (cost: number, distance: number, stars: number, capacity: number, noFee = 0) => ({
  cost,
  distance,
  stars,
  capacity,
  noFee,
});
const total = (weights: ReturnType<typeof w>) =>
  weights.cost + weights.distance + weights.stars + weights.capacity + weights.noFee;

describe("factor scores (Hotel Selection Algorithm, Step 2)", () => {
  it("scores Sandman Signature Mississauga as in the worked example", () => {
    expect(costScore(103, 77, 206)).toBeCloseTo(0.798, 3);
    expect(distanceScore(4.5, 1.8, 6.6)).toBeCloseTo(0.4375, 4); // 0.438 in the PDF
    expect(starScore(4, 3, 4)).toBe(1);
    expect(capacityScore(9, 30)).toBeCloseTo(0.3, 3);
  });

  it("cheapest scores 1, dearest 0, and a dearer room never goes below 0", () => {
    expect(costScore(77, 77, 206)).toBe(1);
    expect(costScore(206, 77, 206)).toBe(0);
    expect(costScore(354, 77, 206)).toBe(0);
  });

  it("closest scores 1, farthest 0", () => {
    expect(distanceScore(1.8, 1.8, 6.6)).toBe(1);
    expect(distanceScore(6.6, 1.8, 6.6)).toBe(0);
  });

  it("scores stars 0 for every hotel when all have the same stars", () => {
    expect(starScore(4, 4, 4)).toBe(0);
    expect(starScore(3, 3, 3)).toBe(0);
  });

  it("caps capacity at 1", () => {
    expect(capacityScore(37, 28)).toBe(1);
    expect(capacityScore(25, 28)).toBeCloseTo(0.893, 3);
  });

  it("scores the fee against the highest fee on the flight", () => {
    // H1-H4 example: fees 0, 10, 20, 40 in the same currency.
    expect(noFeeScore(0, 40)).toBe(1);
    expect(noFeeScore(10, 40)).toBeCloseTo(0.75, 5);
    expect(noFeeScore(20, 40)).toBeCloseTo(0.5, 5);
    expect(noFeeScore(40, 40)).toBe(0);
  });

  it("scores every hotel 1 when nobody has a fee", () => {
    expect(noFeeScore(0, 0)).toBe(1);
  });

  it("falls back to yes/no for fees in different currencies", () => {
    expect(noFeeYesNo(0)).toBe(1);
    expect(noFeeYesNo(0.01)).toBe(0);
  });
});

describe("weights (Step 3)", () => {
  const eco = TravelClass.ECONOMY;

  it("uses the standard rows per cabin", () => {
    expect(computeWeights(eco, EXCLUDE, NO_SITUATIONS, config)).toEqual(w(40, 35, 15, 10));
    expect(computeWeights(TravelClass.PREMIUM_ECONOMY, EXCLUDE, NO_SITUATIONS, config)).toEqual(w(35, 35, 20, 10));
    expect(computeWeights(TravelClass.BUSINESS, EXCLUDE, NO_SITUATIONS, config)).toEqual(w(20, 40, 30, 10));
    expect(computeWeights(TravelClass.FIRST_CLASS, EXCLUDE, NO_SITUATIONS, config)).toEqual(w(10, 40, 40, 10));
  });

  it("applies single situations", () => {
    const flags = (key: keyof typeof NO_SITUATIONS) => ({ ...NO_SITUATIONS, [key]: true });
    expect(computeWeights(eco, EXCLUDE, flags("lateNight"), config)).toEqual(w(30, 50, 10, 10));
    expect(computeWeights(eco, EXCLUDE, flags("multiNight"), config)).toEqual(w(50, 25, 15, 10));
    expect(computeWeights(eco, EXCLUDE, flags("largeGroup"), config)).toEqual(w(35, 30, 10, 25));
  });

  it("combines situations: large group + late night = 25 / 45 / 5 / 25", () => {
    expect(
      computeWeights(eco, EXCLUDE, { ...NO_SITUATIONS, largeGroup: true, lateNight: true }, config),
    ).toEqual(w(25, 45, 5, 25));
    expect(
      computeWeights(eco, EXCLUDE, { ...NO_SITUATIONS, lateNight: true, multiNight: true }, config),
    ).toEqual(w(40, 40, 10, 10));
  });

  it("holds cost at 10 and takes the shortfall from stars", () => {
    expect(
      computeWeights(TravelClass.FIRST_CLASS, EXCLUDE, { ...NO_SITUATIONS, lateNight: true }, config),
    ).toEqual(w(10, 55, 25, 10));
    expect(
      computeWeights(TravelClass.BUSINESS, EXCLUDE, { ...NO_SITUATIONS, lateNight: true }, config),
    ).toEqual(w(10, 55, 25, 10));
  });

  it("adds the no-fee weight in Airline pays and Passenger pays mode alike", () => {
    for (const mode of [AIRLINE_PAYS, PASSENGER_PAYS]) {
      expect(computeWeights(eco, mode, NO_SITUATIONS, config)).toEqual(w(35, 35, 10, 10, 10));
      expect(computeWeights(TravelClass.PREMIUM_ECONOMY, mode, NO_SITUATIONS, config)).toEqual(w(30, 35, 15, 10, 10));
      expect(computeWeights(TravelClass.BUSINESS, mode, NO_SITUATIONS, config)).toEqual(w(15, 40, 25, 10, 10));
      expect(computeWeights(TravelClass.FIRST_CLASS, mode, NO_SITUATIONS, config)).toEqual(w(10, 40, 30, 10, 10));
    }
    expect(
      computeWeights(eco, PASSENGER_PAYS, { ...NO_SITUATIONS, largeGroup: true, lateNight: true }, config),
    ).toEqual(w(20, 45, 0, 25, 10));
  });

  it("always adds up to 100 with cost and distance at least 10", () => {
    const keys = ["lateNight", "multiNight", "largeGroup"] as const;
    for (const cabin of Object.values(TravelClass)) {
      for (const mode of Object.values(PayAtPropertyMode)) {
        for (let mask = 0; mask < 8; mask++) {
          const flags = { lateNight: false, multiNight: false, largeGroup: false };
          keys.forEach((key, index) => {
            flags[key] = Boolean(mask & (1 << index));
          });
          const weights = computeWeights(cabin, mode, flags, config);
          expect(total(weights)).toBeCloseTo(100, 9);
          expect(weights.cost).toBeGreaterThanOrEqual(10);
          expect(weights.distance).toBeGreaterThanOrEqual(10);
          expect(weights.stars).toBeGreaterThanOrEqual(0);
          expect(weights.capacity).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });
});

describe("situations", () => {
  it("has no families adjustment", () => {
    expect(Object.keys(config.situationAdjustments).sort()).toEqual([
      "largeGroup",
      "lateNight",
      "multiNight",
    ]);
  });

  it("decides late-night from the airport's local time", () => {
    // 03:30 UTC on 30 Nov is 22:30 the evening before in Toronto (UTC-5).
    expect(isLateNight(new Date("2026-11-30T03:30:00Z"), "America/Toronto")).toBe(true);
    expect(isLateNight(new Date("2026-11-30T15:00:00Z"), "America/Toronto")).toBe(false);
    expect(isLateNight(new Date("2026-11-30T08:00:00Z"), "America/Toronto")).toBe(true); // 03:00 local
    expect(isLateNight(new Date("2026-11-30T12:00:00Z"), "America/Toronto")).toBe(false); // 07:00 local
  });

  it("detects multi-night and large group flights", () => {
    const base = { now: new Date("2026-11-30T15:00:00Z"), airportTimeZone: "America/Toronto" };
    expect(detectFlightSituations({ ...base, nights: 1, pnrCount: 30 })).toEqual({
      lateNight: false,
      multiNight: false,
      largeGroup: false,
    });
    expect(detectFlightSituations({ ...base, nights: 2, pnrCount: 100 })).toEqual({
      lateNight: false,
      multiNight: true,
      largeGroup: true,
    });
  });
});
