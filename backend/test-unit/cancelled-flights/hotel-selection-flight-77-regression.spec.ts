import { describe, expect, it, jest } from "@jest/globals";
import { readFileSync } from "fs";
import * as path from "path";
import { PayAtPropertyMode } from "../../src/common/constants/hotel-selection.constants";
import { TravelClass } from "../../src/cancelled-flights/entities/enums";
import { AvailabilityHotel } from "../../src/cancelled-flights/hotel-providers/hotel-provider.interface";
import {
  assignUniqueRateKeys,
  RatehawkProvider,
  RatehawkRateKey,
} from "../../src/cancelled-flights/hotel-providers/ratehawk/ratehawk.provider";
import { resolveHotelSelectionConfig } from "../../src/cancelled-flights/hotel-selection/config";
import {
  EngineHotel,
  EnginePnr,
  runHotelSelection,
} from "../../src/cancelled-flights/hotel-selection/engine";
import {
  bundleRatePrice,
  dropDuplicateRateKeys,
  findPlanPriceMismatches,
  toEngineRate,
} from "../../src/cancelled-flights/hotel-selection/recommendation";
import { sanitizeHotels } from "../../src/cancelled-flights/hotel-selection/sanitize";
import { NO_SITUATIONS } from "../../src/cancelled-flights/hotel-selection/weights";

/**
 * Regression from real data: Flight 77 (YYZ, 30-31 Dec 2026, 50 Economy PNRs
 * of 1 adult + 1 child aged 6, residency AE). The fixture is the split
 * preview's every-hotel list for that stay, which still had room-only rh1
 * keys: 109 of its 146 hotels had offers sharing a key, and the engine counted
 * the Westin's capacity as 38 rooms and booked 117 USD rooms as 187 USD ones.
 */

const WESTIN = "7496856";

interface FixtureRate {
  roomName: string | null;
  meal: string | null;
  roomGroup: string | null;
  adults: number;
  childrenAges: number[];
  netPrice: number;
  currency: string;
  allotment: number | null;
  children: number;
  paymentType: string | null;
  boardName: string;
  taxesAtProperty: Array<{ name: string; amount: number; currencyCode: string | null }>;
}
interface Fixture {
  request: { checkInDate: string; checkOutDate: string };
  hotels: Array<{
    hotelCode: string;
    hotelName: string;
    stars: number;
    distanceKm: number;
    rates: FixtureRate[];
  }>;
}

const fixture: Fixture = JSON.parse(
  readFileSync(path.join(__dirname, "../fixtures/flight-77-all-hotels.json"), "utf8"),
);

const ratehawk = new RatehawkProvider({
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
} as any) as any;

const roomKey = (hotelCode: string, rate: FixtureRate): RatehawkRateKey => ({
  hid: Number(hotelCode),
  checkin: fixture.request.checkInDate,
  checkout: fixture.request.checkOutDate,
  adults: rate.adults,
  childrenAges: rate.childrenAges,
  roomName: rate.roomName,
  meal: rate.meal,
  roomGroup: rate.roomGroup,
});

/** The rh1 key the search gave the rate (room fields only), as in the fixture's source. */
const rh1Key = (hotelCode: string, rate: FixtureRate) =>
  "rh1." + Buffer.from(JSON.stringify(roomKey(hotelCode, rate))).toString("base64url");

/** The supplier search as the provider now returns it: one rh2 key per offer. */
function searchedHotels(): AvailabilityHotel[] {
  return fixture.hotels.map((hotel) => {
    const { rateKeys } = assignUniqueRateKeys(
      hotel.rates.map((rate) => ({
        ...roomKey(hotel.hotelCode, rate),
        netPrice: rate.netPrice,
        currency: rate.currency,
        paymentType: rate.paymentType,
        freeCancellationBefore: null,
        matchHash: null,
        bookHash: null,
      })),
      (key) => ratehawk.encodeRateKey(key),
    );
    return {
      hotelCode: hotel.hotelCode,
      hotelName: hotel.hotelName,
      category: `${hotel.stars} STARS`,
      address: "",
      stars: hotel.stars,
      rates: hotel.rates.map((rate, index) => ({
        hotelCode: hotel.hotelCode,
        hotelName: hotel.hotelName,
        category: "",
        roomCode: null,
        roomName: rate.roomName ?? "",
        boardCode: rate.meal,
        boardName: rate.boardName,
        rateKey: rateKeys[index],
        rateType: "RECHECK",
        netPrice: rate.netPrice,
        currency: rate.currency,
        allotment: rate.allotment,
        adults: rate.adults,
        children: rate.children,
        childrenAges: rate.childrenAges,
        cancellationPolicies: [],
        rateComments: null,
        paymentType: rate.paymentType,
        taxesAtProperty: rate.taxesAtProperty,
      })),
    };
  });
}

/** What toEngineHotels makes of the search, with the fixture's distances (it has no coordinates). */
function engineHotels(hotels: AvailabilityHotel[]): EngineHotel[] {
  const distance = new Map(fixture.hotels.map((h) => [h.hotelCode, h.distanceKm]));
  return sanitizeHotels(hotels).hotels.flatMap((hotel) => {
    const usable = hotel.rates.flatMap((rate) => {
      const mapped = toEngineRate(rate, "USD");
      return mapped && mapped !== "other_currency" ? [mapped] : [];
    });
    const { rates, duplicates } = dropDuplicateRateKeys(usable);
    expect(duplicates).toEqual([]);
    return rates.length
      ? [
          {
            hotelCode: hotel.hotelCode,
            hotelName: hotel.hotelName,
            stars: hotel.stars,
            distanceKm: distance.get(hotel.hotelCode)!,
            rates,
          },
        ]
      : [];
  });
}

const pnrs: EnginePnr[] = Array.from({ length: 50 }, (_, index) => ({
  id: index + 1,
  pnr: `TBA${String(index + 1).padStart(2, "0")}A`,
  cabin: TravelClass.ECONOMY,
  splits: [[{ adults: 1, children: 1, childrenAges: [6] }]],
  order: index + 1,
}));

const searched = searchedHotels();
const result = runHotelSelection({
  config: resolveHotelSelectionConfig({
    radiusPreferencesKm: [10, 30, 70],
    minStars: { [TravelClass.ECONOMY]: 3 },
    payAtPropertyMode: PayAtPropertyMode.EXCLUDE,
  }),
  hotels: engineHotels(searched),
  pnrs,
  nights: 1,
  fallbackSupplyRatio: 1.5,
  situations: NO_SITUATIONS,
});
const rateByKey = new Map(
  searched.flatMap((hotel) => hotel.rates.map((rate) => [rate.rateKey, rate] as const)),
);

describe("Flight 77 regression (real supplier data, rh2 keys)", () => {
  it("reproduces the bug's cause in the source data: room-only rh1 keys are shared between offers", () => {
    const sharing = fixture.hotels.filter((hotel) => {
      const keys = hotel.rates.map((rate) => rh1Key(hotel.hotelCode, rate));
      return new Set(keys).size < keys.length;
    });
    expect(sharing.length).toBe(109);
    const westin = fixture.hotels.find((hotel) => hotel.hotelCode === WESTIN)!;
    const at117 = westin.rates.filter((rate) => rate.netPrice === 117);
    const sameKeyAs117 = westin.rates.filter(
      (rate) =>
        rate.netPrice === 187 &&
        at117.some((cheap) => rh1Key(WESTIN, cheap) === rh1Key(WESTIN, rate)),
    );
    expect(sameKeyAs117.length).toBe(2);
  });

  it("gives every offer its own key", () => {
    for (const hotel of searched) {
      expect(new Set(hotel.rates.map((rate) => rate.rateKey)).size).toBe(hotel.rates.length);
    }
  });

  it("places all 50 PNRs in the 1st radius ring", () => {
    expect(result.unallocated).toEqual([]);
    expect(result.assignments).toHaveLength(50);
    expect(result.summary.pnrsPerRing).toEqual({ 1: 50, 2: 0, 3: 0 });
  });

  it("counts the Westin's capacity as 46 rooms at the first booking (within 1.5 x its 117 USD rate)", () => {
    const first = result.rankings[0];
    const westin = first.hotels.find((hotel) => hotel.hotelCode === WESTIN)!;
    // min(46 rooms, 50 PNRs left) / 50
    expect(westin.factors.capacity).toBeCloseTo(46 / 50, 10);
  });

  it("uses all 15 Westin rooms at 117 USD before any at 150", () => {
    const westinPrices = result.assignments
      .filter((assignment) => assignment.hotelCode === WESTIN)
      .map((assignment) => assignment.bundle.price);
    expect(westinPrices.filter((price) => price === 117)).toHaveLength(15);
    const first150 = westinPrices.indexOf(150);
    const last117 = westinPrices.lastIndexOf(117);
    if (first150 !== -1) expect(last117).toBeLessThan(first150);
    // Rooms of one price are booked in price order.
    expect([...westinPrices].sort((a, b) => a - b)).toEqual(westinPrices);
  });

  it("prices every PNR at exactly its rooms' netPrice", () => {
    expect(findPlanPriceMismatches(result.assignments, searched)).toBeNull();
    for (const assignment of result.assignments) {
      expect(bundleRatePrice(assignment.bundle, rateByKey)).toBe(assignment.bundle.price);
      for (const { rateKey } of assignment.bundle.rooms) {
        expect(rateByKey.get(rateKey)!.netPrice).toBe(assignment.bundle.price);
      }
    }
  });

  it("never books more rooms of a rate than it has", () => {
    const used = new Map<string, number>();
    for (const assignment of result.assignments) {
      for (const { rateKey, rooms } of assignment.bundle.rateKeys) {
        used.set(rateKey, (used.get(rateKey) ?? 0) + rooms);
      }
    }
    for (const [rateKey, rooms] of used) {
      expect(rooms).toBeLessThanOrEqual(rateByKey.get(rateKey)!.allotment!);
    }
  });

  it("costs within 1% of 5,374 USD in total", () => {
    expect(Math.abs(result.summary.roomCostUsd - 5374) / 5374).toBeLessThanOrEqual(0.01);
  });

  it("does not score the no-fee factor in Exclude mode (weight 0)", () => {
    for (const assignment of result.assignments) {
      expect(assignment.weights.noFee).toBe(0);
      expect(assignment.factors.noFee).toBeNull();
    }
  });
});
