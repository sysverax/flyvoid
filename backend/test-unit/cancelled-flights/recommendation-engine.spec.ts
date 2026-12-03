import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { createLogger, transports } from "winston";
import { HotelAllocationService } from "../../src/cancelled-flights/hotel-allocation.service";
import { TravelClass } from "../../src/cancelled-flights/entities/enums";
import {
  findPlanPriceMismatches,
  PlanPriceMismatchError,
  toEngineHotels,
} from "../../src/cancelled-flights/hotel-selection/recommendation";
import { config } from "../../src/config/config";

/**
 * The recommendation API (flight allocation preview) plans with the hotel
 * selection engine: the airline's settings, one search at the largest radius,
 * cabin by cabin, fees kept in the hotel's currency. Only the supplier search,
 * the repository and stored hotel content are stubbed.
 */

const logger = createLogger({
  transports: [new transports.Console({ silent: true })],
});

const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const AIRPORT = { latitude: 25.25, longitude: 55.36 };
const flight = {
  id: 42,
  airlineId: 3,
  flightNumber: "FV101",
  status: "passengers_booking_confirmed",
  checkInDate: inDays(5),
  checkOutDate: inDays(6),
  departureAirport: {
    id: 4,
    iataCode: "DXB",
    countryCode: "AE",
    latitude: String(AIRPORT.latitude),
    longitude: String(AIRPORT.longitude),
    timezone: "Asia/Dubai",
  },
} as any;
const USER = { userType: "AIRLINE", airlineId: 3 };

/** A hotel `km` kilometres north of the airport with one 2+1 family rate. */
const hotel = (
  hotelCode: string,
  stars: number,
  km: number,
  netPrice: number,
  allotment: number,
  extra: { fee?: { amount: number; currencyCode: string }; coordinates?: boolean; currency?: string } = {},
) => ({
  hotelCode,
  hotelName: `Hotel ${hotelCode}`,
  category: `${stars} STARS`,
  address: "",
  stars,
  latitude: extra.coordinates === false ? null : AIRPORT.latitude + km / 111.2,
  longitude: extra.coordinates === false ? null : AIRPORT.longitude,
  rates: [
    {
      hotelCode,
      hotelName: `Hotel ${hotelCode}`,
      category: "",
      roomCode: null,
      roomName: "Family",
      boardCode: null,
      boardName: "RO",
      rateKey: `rk-${hotelCode}`,
      rateType: null,
      netPrice,
      currency: extra.currency ?? "USD",
      allotment,
      adults: 2,
      children: 1,
      childrenAges: [],
      cancellationPolicies: [],
      rateComments: null,
      paymentType: null,
      taxesAtProperty: extra.fee
        ? [{ name: "Resort fee", amount: extra.fee.amount, currencyCode: extra.fee.currencyCode }]
        : [],
    },
  ],
});

const booking = (id: number, travelClass = TravelClass.ECONOMY, adults = 2, children = 1) =>
  ({
    id,
    pnr: `PNR${id}`,
    adults,
    children,
    childAges: children > 0 ? Array(children).fill(7) : [],
    travelClass,
    residency: "ae",
    specialNotes: null,
  }) as any;

function setup(options: {
  hotels: any[];
  bookings: any[];
  overrides?: Record<string, unknown>;
  dropped?: any[];
}) {
  const repository = {
    findFlightWithRelations: jest.fn(async (..._args: any[]) => flight),
    findBookingsByFlightId: jest.fn(async (..._args: any[]) => options.bookings),
    findHotelSelectionOverrides: jest.fn(async (..._args: any[]) => options.overrides ?? {}),
  };
  const content = { ensureHotelContent: jest.fn(async () => new Map()) };
  const service = new HotelAllocationService(
    repository as any,
    {} as any,
    {} as any,
    content as any,
  ) as any;
  service.searchHotelsAtLargestRadius = jest.fn(async (..._args: any[]) => ({
    hotels: JSON.parse(JSON.stringify(options.hotels)),
    dropped: options.dropped ?? [],
    cappedAllotments: [],
  }));
  const run = () => service.previewFlightAllocation(42, USER, "req", logger);
  return { service, repository, run };
}

afterEach(() => {
  (config.hotelSelection as any).engine = "v2";
});

describe("recommendation with the hotel selection engine", () => {
  it("uses the engine by default and recommends the best-scoring hotel", async () => {
    const { run } = setup({
      hotels: [hotel("A", 4, 4, 150, 5), hotel("B", 3, 2, 100, 5)],
      bookings: [booking(1)],
    });
    const result = await run();
    const recommended = result.splits[0].pnrs[0].recommended;
    expect(recommended).toMatchObject({
      rank: 1,
      hotelCode: "B",
      radiusPreference: 1,
      price: 100,
      currency: "USD",
    });
    expect(recommended.factors).toBeDefined();
    expect(recommended.weights).toMatchObject({ cost: 40, distance: 35, stars: 15, capacity: 10 });
    expect(result.allocatedPnrs).toBe(1);
    expect(result.allAllocated).toBe(true);
    expect(result.summary.roomCostUsd).toBe(100);
  });

  it("searches once at the airline's largest radius preference, with its settings", async () => {
    const { run, service, repository } = setup({
      hotels: [hotel("A", 4, 3, 150, 5)],
      bookings: [booking(1)],
      overrides: { radiusPreferencesKm: [5, 15] },
    });
    const result = await run();
    expect(repository.findHotelSelectionOverrides).toHaveBeenCalledWith(3);
    expect(service.searchHotelsAtLargestRadius).toHaveBeenCalledTimes(1);
    expect(service.searchHotelsAtLargestRadius.mock.calls[0][0].radiusPreferencesKm).toEqual([5, 15]);
    expect(result.settings.radiusPreferencesKm).toEqual([5, 15]);
    expect(result.settings.payAtPropertyMode).toBe("EXCLUDE");
    expect(result.settings.minStars.first_class).toBe(4);
  });

  it("Exclude mode never recommends a hotel with a pay-at-property fee", async () => {
    const fee = { amount: 22.59, currencyCode: "CAD" };
    const { run } = setup({
      hotels: [hotel("F", 3, 2, 80, 5, { fee }), hotel("B", 3, 4, 100, 5)],
      bookings: [booking(1), booking(2)],
    });
    const result = await run();
    const hotels = result.splits[0].pnrs.map((pnr: any) => pnr.recommended.hotelCode);
    expect(hotels).toEqual(["B", "B"]);
    expect(result.splits[0].hotels.map((h: any) => h.hotelCode)).not.toContain("F");
  });

  it("Airline pays keeps fee hotels and reports the fees in their own currency", async () => {
    const fee = { amount: 22.59, currencyCode: "CAD" };
    const { run } = setup({
      hotels: [hotel("F", 3, 2, 80, 5, { fee }), hotel("B", 3, 4, 100, 5)],
      bookings: [booking(1)],
      overrides: { payAtPropertyMode: "AIRLINE_PAYS" },
    });
    const result = await run();
    const recommended = result.splits[0].pnrs[0].recommended;
    expect(recommended.hotelCode).toBe("F");
    expect(recommended.price).toBe(80);
    expect(recommended.payAtProperty).toEqual([{ currency: "CAD", amount: 22.59 }]);
    expect(recommended.weights).toMatchObject({ cost: 35, distance: 35, stars: 10, capacity: 10, noFee: 10 });
    expect(result.summary.roomCostUsd).toBe(80);
    expect(result.summary.feesPaidByAirline).toEqual([{ currency: "CAD", amount: 22.59 }]);
    expect(result.splits[0].hotels.find((h: any) => h.hotelCode === "F").taxPayableAtHotel).toBe(true);
  });

  it("never gives a cabin a hotel below its minimum stars: the PNR is reported unallocated", async () => {
    const { run } = setup({
      hotels: [hotel("T", 3, 2, 80, 5)],
      bookings: [booking(1, TravelClass.FIRST_CLASS)],
    });
    const result = await run();
    const pnr = result.splits[0].pnrs[0];
    expect(pnr.recommended).toBeNull();
    expect(pnr.reason).toMatch(/at least 4 stars/);
    expect(pnr.minStars).toBe(4);
    expect(result.allocatedPnrs).toBe(0);
    expect(result.unallocatedPnrs).toBe(1);
    expect(result.warnings.join(" ")).toMatch(/manual handling/);
  });

  it("moves PNRs to the next radius only when the nearer one has no rooms", async () => {
    const { run } = setup({
      hotels: [hotel("N", 3, 3, 100, 1), hotel("M", 3, 20, 100, 5)],
      bookings: [booking(1), booking(2)],
    });
    const result = await run();
    const placed = result.splits[0].pnrs.map((pnr: any) => [
      pnr.recommended.hotelCode,
      pnr.recommended.radiusPreference,
    ]);
    expect(placed).toEqual([["N", 1], ["M", 2]]);
    expect(result.summary.pnrsPerRing).toEqual({ 1: 1, 2: 1, 3: 0 });
    expect(result.warnings.join(" ")).toMatch(/beyond the 1st radius/);
  });

  it("lists hotels it could not consider, and why", async () => {
    const { run } = setup({
      hotels: [hotel("A", 3, 3, 100, 5), hotel("X", 3, 3, 90, 5, { coordinates: false })],
      bookings: [booking(1)],
      dropped: [{ hotelCode: "Z", hotelName: "Hotel Z", reason: "no_star_rating" }],
    });
    const result = await run();
    expect(result.droppedHotels.map((h: any) => [h.hotelCode, h.reason])).toEqual([
      ["Z", "no_star_rating"],
      ["X", "no_coordinates"],
    ]);
    expect(result.warnings.join(" ")).toMatch(/1 hotel\(s\) were not considered: no star rating/);
    expect(result.warnings.join(" ")).toMatch(/1 hotel\(s\) were not considered: no coordinates/);
  });

  it("lists a PNR with no room split rule apart, with its reason, and does not search for it", async () => {
    const { run, service } = setup({
      hotels: [hotel("A", 3, 3, 100, 5)],
      bookings: [booking(1), booking(2, TravelClass.ECONOMY, 50, 0)],
    });
    const result = await run();
    const invalid = result.splits.find((split: any) => split.rooms === null);
    expect(invalid.pnrs[0].recommended).toBeNull();
    expect(invalid.pnrs[0].reason).toMatch(/Invalid passenger data/);
    expect(result.allocatedPnrs).toBe(1);
    expect(result.totalPnrs).toBe(2);
    expect(service.searchHotelsAtLargestRadius).toHaveBeenCalledTimes(1);
  });

  it("groups PNRs by room split and lists the hotels behind each group's placements", async () => {
    const { run } = setup({
      hotels: [hotel("A", 3, 3, 100, 5), hotel("B", 3, 4, 110, 5)],
      bookings: [booking(1), booking(2)],
    });
    const result = await run();
    expect(result.splits).toHaveLength(1);
    const split = result.splits[0];
    expect(split.totalPnrs).toBe(2);
    expect(split.hotels.length).toBe(split.totalHotels);
    const assigned = split.hotels.flatMap((h: any) => h.assignedPnrs).sort();
    expect(assigned).toEqual(["PNR1", "PNR2"]);
    expect(split.hotels[0].distanceKm).toBeGreaterThan(0);
  });

  it("does not search or plan when no PNR has a usable room split", async () => {
    const { run, service } = setup({
      hotels: [],
      bookings: [booking(1, TravelClass.ECONOMY, 50, 0)],
    });
    const result = await run();
    expect(service.searchHotelsAtLargestRadius).not.toHaveBeenCalled();
    expect(result.allocatedPnrs).toBe(0);
  });

  it("keeps the previous planner when HOTEL_SELECTION_ENGINE is legacy", async () => {
    (config.hotelSelection as any).engine = "legacy";
    const { run, service } = setup({ hotels: [], bookings: [booking(1)] });
    service.computePnrPlans = jest.fn(async () => {
      throw new Error("legacy planner used");
    });
    await expect(run()).rejects.toThrow(/legacy planner used/);
    expect(service.searchHotelsAtLargestRadius).not.toHaveBeenCalled();
  });
});

describe("toEngineHotels", () => {
  const rate = (overrides: Record<string, unknown> = {}) => ({
    rateKey: "rk",
    netPrice: 100,
    currency: "USD",
    allotment: 3,
    adults: 2,
    children: 1,
    childrenAges: [7],
    ...overrides,
  });
  const source = (overrides: Record<string, unknown> = {}) =>
    ({
      hotelCode: "H",
      hotelName: "Hotel H",
      stars: 4,
      latitude: AIRPORT.latitude + 0.0899,
      longitude: AIRPORT.longitude,
      rates: [rate()],
      ...overrides,
    }) as any;

  it("measures each hotel's distance from the airport", () => {
    const result = toEngineHotels([source()], AIRPORT, "USD");
    expect(result.hotels[0].distanceKm).toBeCloseTo(10, 0);
  });

  it("keeps the fee in the supplier's currency", () => {
    const result = toEngineHotels(
      [
        source({
          rates: [rate({ taxesAtProperty: [{ name: "Resort fee", amount: 22.59, currencyCode: "CAD" }] })],
        }),
      ],
      AIRPORT,
      "USD",
    );
    expect(result.hotels[0].rates[0].fees).toEqual([{ currency: "CAD", amount: 22.59 }]);
    expect(result.hotels[0].rates[0].price).toBe(100);
  });

  it("leaves out hotels with no coordinates and rates not priced in the platform currency", () => {
    const result = toEngineHotels(
      [
        source({ hotelCode: "NO_GPS", latitude: null, longitude: null }),
        source({ hotelCode: "EUR", rates: [rate({ currency: "EUR" })] }),
        source({ hotelCode: "MIXED", rates: [rate({ currency: "EUR" }), rate({ rateKey: "ok" })] }),
        source({ hotelCode: "SOLD_OUT", rates: [rate({ allotment: 0 })] }),
      ],
      AIRPORT,
      "USD",
    );
    expect(result.hotels.map((h) => h.hotelCode)).toEqual(["MIXED"]);
    expect(result.hotels[0].rates.map((r) => r.rateKey)).toEqual(["ok"]);
    expect(result.dropped.map((h) => [h.hotelCode, h.reason])).toEqual([
      ["NO_GPS", "no_coordinates"],
      ["EUR", "no_valid_rates"],
      ["SOLD_OUT", "no_valid_rates"],
    ]);
    expect(result.skippedRates).toBe(2);
  });
});

describe("recommendation response: rooms, prices and the no-fee factor", () => {
  it("hotels[].rooms lists every room booked at the hotel, not only the first PNR's", async () => {
    const { run } = setup({
      hotels: [hotel("A", 4, 2, 100, 5)],
      bookings: [booking(1), booking(2), booking(3)],
    });
    const result = await run();
    const [a] = result.splits[0].hotels;
    expect(a.assignedPnrs).toEqual(["PNR1", "PNR2", "PNR3"]);
    expect(a.rooms).toEqual([
      expect.objectContaining({ rateKey: "rk-A", roomsNeeded: 3, netPrice: 100 }),
    ]);
  });

  it("each PNR's price is its rooms' netPrice", async () => {
    const { run } = setup({
      hotels: [hotel("A", 4, 2, 100, 2), hotel("B", 4, 3, 130, 5)],
      bookings: [booking(1), booking(2), booking(3)],
    });
    const result = await run();
    for (const pnr of result.splits[0].pnrs) {
      const rooms = pnr.recommended.rooms;
      expect(rooms.reduce((sum: number, r: any) => sum + r.netPrice * r.roomsNeeded, 0)).toBe(
        pnr.recommended.price,
      );
    }
  });

  it("no-fee is null when its weight is 0 (Exclude) and 1 for a hotel with no fee otherwise", async () => {
    const exclude = await setup({ hotels: [hotel("A", 4, 2, 100, 5)], bookings: [booking(1)] }).run();
    const excluded = exclude.splits[0].pnrs[0].recommended;
    expect(excluded.weights.noFee).toBe(0);
    expect(excluded.factors.noFee).toBeNull();

    const airlinePays = await setup({
      hotels: [hotel("A", 4, 2, 100, 5)],
      bookings: [booking(1)],
      overrides: { payAtPropertyMode: "AIRLINE_PAYS" },
    }).run();
    const paid = airlinePays.splits[0].pnrs[0].recommended;
    expect(paid.weights.noFee).toBeGreaterThan(0);
    expect(paid.factors.noFee).toBe(1);
  });
});

describe("plan price safety check", () => {
  const supplierRate = (rateKey: string, netPrice: number) =>
    ({ rateKey, netPrice, allotment: 5, adults: 1, children: 1 }) as any;
  const bundle = (rateKey: string, price: number) => ({
    rateKeys: [{ rateKey, rooms: 1 }],
    price,
    fees: [],
    roomCount: 1,
    rooms: [{ rateKey, shape: { adults: 1, children: 1 } }],
  });
  const hotels = [{ hotelCode: "W", rates: [supplierRate("k117", 117), supplierRate("k187", 187)] }] as any;

  it("passes when every placement costs exactly its rates", () => {
    expect(
      findPlanPriceMismatches(
        [{ pnr: "P1", hotelCode: "W", bundle: bundle("k117", 117), candidates: [] }],
        hotels,
      ),
    ).toBeNull();
  });

  it("names each placement whose price is not its rates' price (shown 117, key of the 187 room)", () => {
    const error = findPlanPriceMismatches(
      [
        {
          pnr: "P1",
          hotelCode: "W",
          bundle: bundle("k187", 117),
          candidates: [{ hotelCode: "W", score: 1, bundle: bundle("k187", 117) }],
        },
        { pnr: "P2", hotelCode: "W", bundle: bundle("gone", 117), candidates: [] },
      ],
      hotels,
    );
    expect(error).toBeInstanceOf(PlanPriceMismatchError);
    expect(error!.mismatches).toEqual([
      { pnr: "P1", hotelCode: "W", planned: 117, rates: 187 },
      { pnr: "P1", hotelCode: "W", planned: 117, rates: 187 },
      { pnr: "P2", hotelCode: "W", planned: 117, rates: null },
    ]);
    expect(error!.message).toContain("PNR P1 at W: planned 117, rates 187");
  });

  it("toEngineHotels keeps only the first rate of a repeated key and reports it", () => {
    const source = {
      hotelCode: "W",
      hotelName: "Westin",
      stars: 4,
      latitude: AIRPORT.latitude,
      longitude: AIRPORT.longitude,
      rates: [
        { ...supplierRate("same", 117), currency: "USD" },
        { ...supplierRate("same", 187), currency: "USD" },
      ],
    } as any;
    const result = toEngineHotels([source], AIRPORT, "USD");
    expect(result.hotels[0].rates.map((r) => r.price)).toEqual([117]);
    expect(result.duplicateRateKeys).toEqual([{ hotelCode: "W", rateKey: "same" }]);
  });
});
