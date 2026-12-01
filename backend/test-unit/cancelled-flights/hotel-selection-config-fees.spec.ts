import { describe, expect, it } from "@jest/globals";
import { PayAtPropertyMode } from "../../src/common/constants/hotel-selection.constants";
import { TravelClass } from "../../src/cancelled-flights/entities/enums";
import {
  HotelSelectionConfigError,
  resolveHotelSelectionConfig,
} from "../../src/cancelled-flights/hotel-selection/config";
import {
  mergeFees,
  summarizePayAtProperty,
} from "../../src/cancelled-flights/hotel-selection/fees";
import { sanitizeHotels } from "../../src/cancelled-flights/hotel-selection/sanitize";

describe("hotel selection config", () => {
  it("uses the defaults when the airline overrides nothing", () => {
    const config = resolveHotelSelectionConfig();
    expect(config.radiusPreferencesKm).toEqual([10, 30, 70]);
    expect(config.minStars).toEqual({
      [TravelClass.FIRST_CLASS]: 4,
      [TravelClass.BUSINESS]: 4,
      [TravelClass.PREMIUM_ECONOMY]: 3,
      [TravelClass.ECONOMY]: 3,
    });
    expect(config.payAtPropertyMode).toBe(PayAtPropertyMode.EXCLUDE);
  });

  it("treats null overrides as the default", () => {
    const config = resolveHotelSelectionConfig({
      radiusPreferencesKm: null,
      minStars: { [TravelClass.FIRST_CLASS]: null },
      payAtPropertyMode: null,
    });
    expect(config.radiusPreferencesKm).toEqual([10, 30, 70]);
    expect(config.minStars[TravelClass.FIRST_CLASS]).toBe(4);
    expect(config.payAtPropertyMode).toBe(PayAtPropertyMode.EXCLUDE);
  });

  it("applies an airline's overrides over the defaults", () => {
    const config = resolveHotelSelectionConfig({
      radiusPreferencesKm: [5, 15],
      minStars: { [TravelClass.ECONOMY]: 2, [TravelClass.FIRST_CLASS]: 5 },
      payAtPropertyMode: PayAtPropertyMode.AIRLINE_PAYS,
    });
    expect(config.radiusPreferencesKm).toEqual([5, 15]);
    expect(config.minStars[TravelClass.ECONOMY]).toBe(2);
    expect(config.minStars[TravelClass.FIRST_CLASS]).toBe(5);
    expect(config.minStars[TravelClass.BUSINESS]).toBe(4);
    expect(config.payAtPropertyMode).toBe(PayAtPropertyMode.AIRLINE_PAYS);
  });

  it("keeps the weights and adjustments platform-wide", () => {
    const config = resolveHotelSelectionConfig({ radiusPreferencesKm: [5] });
    expect(config.standardWeights[TravelClass.ECONOMY]).toEqual({
      cost: 40,
      distance: 35,
      stars: 15,
      capacity: 10,
      noFee: 0,
    });
    expect(config.feeAdjustment).toEqual({ cost: -5, distance: 0, stars: -5, capacity: 0, noFee: 10 });
    for (const row of Object.values(config.situationAdjustments)) {
      expect(row.cost + row.distance + row.stars + row.capacity + row.noFee).toBe(0);
    }
    for (const row of Object.values(config.standardWeights)) {
      expect(row.cost + row.distance + row.stars + row.capacity + row.noFee).toBe(100);
    }
  });

  it.each([
    ["not ascending", [30, 10]],
    ["equal values", [10, 10]],
    ["more than 70 km", [10, 71]],
    ["more than 3 values", [5, 10, 20, 30]],
    ["empty", []],
    ["zero", [0, 10]],
    ["not whole kilometres", [7.5, 20]],
  ])("rejects radius preferences that are %s", (_name, radius) => {
    expect(() =>
      resolveHotelSelectionConfig({ radiusPreferencesKm: radius as number[] }),
    ).toThrow(HotelSelectionConfigError);
  });

  it("accepts 1 to 3 ascending values up to 70 km", () => {
    expect(resolveHotelSelectionConfig({ radiusPreferencesKm: [70] }).radiusPreferencesKm).toEqual([70]);
    expect(
      resolveHotelSelectionConfig({ radiusPreferencesKm: [5, 15, 30] }).radiusPreferencesKm,
    ).toEqual([5, 15, 30]);
  });

  it("rejects min stars outside 1-5 and an unknown mode", () => {
    expect(() =>
      resolveHotelSelectionConfig({ minStars: { [TravelClass.ECONOMY]: 6 } }),
    ).toThrow(/minStars/);
    expect(() =>
      resolveHotelSelectionConfig({ minStars: { [TravelClass.ECONOMY]: 0 } }),
    ).toThrow(/minStars/);
    expect(() =>
      resolveHotelSelectionConfig({ payAtPropertyMode: "SOMEONE_PAYS" as PayAtPropertyMode }),
    ).toThrow(/payAtPropertyMode/);
  });

  it("lists every problem at once", () => {
    try {
      resolveHotelSelectionConfig({
        radiusPreferencesKm: [30, 10],
        minStars: { [TravelClass.ECONOMY]: 9 },
      });
      throw new Error("expected a config error");
    } catch (error) {
      expect(error).toBeInstanceOf(HotelSelectionConfigError);
      expect((error as HotelSelectionConfigError).errors).toHaveLength(2);
    }
  });
});

describe("pay-at-property fees (kept in the supplier's currency)", () => {
  it("totals a rate's fees per currency without converting anything", () => {
    expect(
      summarizePayAtProperty([
        { name: "Resort fee", amount: 22.59, currencyCode: "CAD" },
        { name: "City tax", amount: 5, currencyCode: "cad" },
        { name: "Tourism", amount: 40, currencyCode: "AED" },
        { name: "Zero", amount: 0, currencyCode: "USD" },
      ]),
    ).toEqual([
      { currency: "CAD", amount: 27.59 },
      { currency: "AED", amount: 40 },
    ]);
  });

  it("returns no fees for no taxes", () => {
    expect(summarizePayAtProperty(undefined)).toEqual([]);
    expect(summarizePayAtProperty([])).toEqual([]);
  });

  it("adds fee lists per currency and never across currencies", () => {
    expect(
      mergeFees(
        [{ currency: "CAD", amount: 10 }],
        [
          { currency: "CAD", amount: 5.5 },
          { currency: "AED", amount: 7 },
        ],
      ),
    ).toEqual([
      { currency: "CAD", amount: 15.5 },
      { currency: "AED", amount: 7 },
    ]);
  });
});

describe("sanitizeHotels", () => {
  const rate = (rateKey: string, netPrice: number, allotment: number | null) =>
    ({ rateKey, netPrice, allotment }) as any;
  const hotel = (hotelCode: string, stars: number, rates: any[]) =>
    ({ hotelCode, hotelName: hotelCode, stars, rates }) as any;

  it("drops hotels with no star rating", () => {
    const result = sanitizeHotels([
      hotel("a", 0, [rate("r1", 100, 5)]),
      hotel("b", 3, [rate("r2", 100, 5)]),
    ]);
    expect(result.hotels.map((h) => h.hotelCode)).toEqual(["b"]);
    expect(result.dropped).toEqual([
      { hotelCode: "a", hotelName: "a", reason: "no_star_rating" },
    ]);
  });

  it("caps an implausible allotment instead of trusting it", () => {
    const result = sanitizeHotels([hotel("a", 3, [rate("r1", 100, 131103)])]);
    expect(result.hotels[0].rates[0].allotment).toBe(500);
    expect(result.cappedAllotments).toEqual([
      { hotelCode: "a", rateKey: "r1", from: 131103 },
    ]);
  });

  it("drops rates without a price and hotels left with none", () => {
    const result = sanitizeHotels([
      hotel("a", 3, [rate("r1", 0, 5), rate("r2", NaN, 5)]),
      hotel("b", 3, [rate("r3", 0, 5), rate("r4", 90, 5)]),
    ]);
    expect(result.dropped.map((d) => d.reason)).toEqual(["no_valid_rates"]);
    expect(result.hotels[0].rates.map((r) => r.rateKey)).toEqual(["r4"]);
  });

  it("does not change its input", () => {
    const input = [hotel("a", 3, [rate("r1", 100, 131103)])];
    sanitizeHotels(input);
    expect(input[0].rates[0].allotment).toBe(131103);
  });
});
