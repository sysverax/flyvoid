import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { createLogger, transports } from "winston";
import { HotelAllocationService } from "../../src/cancelled-flights/hotel-allocation.service";
import {
  AllotmentLedger,
  combinationKey,
  selectCandidateRates,
} from "../../src/cancelled-flights/hotel-allocation.planner";
import {
  HotelBookingAttemptStatus,
  HotelBookingFailureCode,
  TravelClass,
} from "../../src/cancelled-flights/entities/enums";
import { resolveHotelSelectionConfig } from "../../src/cancelled-flights/hotel-selection/config";
import { config } from "../../src/config/config";
import { RateReplacementRejectedError } from "../../src/cancelled-flights/hotel-providers/hotel-provider.interface";

/**
 * The real allocation run plans with the hotel selection engine: the PNR's
 * chosen hotel is saved first, its fallbacks after it, all rooms of a PNR in
 * one hotel (a multi-room split as one order when the supplier offers it).
 * Only the supplier search and the repository are stubbed.
 */

const logger = createLogger({
  transports: [new transports.Console({ silent: true })],
});

const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const STAY = { checkIn: inDays(5), checkOut: inDays(6) };
const AIRPORT = { latitude: 25.25, longitude: 55.36 };

const newFlight = (extra: Record<string, unknown> = {}) =>
  ({
    id: 42,
    airlineId: 3,
    flightNumber: "FV101",
    departureAirport: {
      iataCode: "DXB",
      latitude: String(AIRPORT.latitude),
      longitude: String(AIRPORT.longitude),
      timezone: "Asia/Dubai",
    },
    ...extra,
  }) as any;

type RateOptions = {
  adults: number;
  children: number;
  rooms?: Array<{ adults: number; children: number }>;
  fee?: boolean;
};
const rate = (
  hotelCode: string,
  rateKey: string,
  netPrice: number,
  allotment: number,
  options: RateOptions,
) => ({
  hotelCode,
  hotelName: `Hotel ${hotelCode}`,
  category: "",
  roomCode: null,
  roomName: "Room",
  boardCode: null,
  boardName: "RO",
  rateKey,
  rateType: null,
  netPrice,
  currency: "USD",
  allotment,
  adults: options.adults,
  children: options.children,
  childrenAges: [],
  rooms: options.rooms,
  cancellationPolicies: [],
  rateComments: null,
  paymentType: null,
  taxesAtProperty: options.fee
    ? [{ name: "Resort fee", amount: 20, currencyCode: "CAD" }]
    : [],
});
const hotel = (hotelCode: string, stars: number, km: number, rates: any[]) => ({
  hotelCode,
  hotelName: `Hotel ${hotelCode}`,
  category: `${stars} STARS`,
  address: "",
  stars,
  latitude: AIRPORT.latitude + km / 111.2,
  longitude: AIRPORT.longitude,
  rates,
});
const family = (code: string, price: number, allotment: number, fee = false) =>
  rate(code, `rk-${code}`, price, allotment, { adults: 2, children: 1, fee });

const booking = (
  id: number,
  adults = 2,
  children = 1,
  travelClass = TravelClass.ECONOMY,
) =>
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

function setup(
  hotels: any[],
  options: { overrides?: Record<string, unknown>; flight?: any } = {},
) {
  const flight = options.flight ?? newFlight();
  const repository = {
    findFreshPlanBookingIds: jest.fn(async () => new Set<number>()),
    findBookingIdsWithLegacyRateKeys: jest.fn(async () => new Set<number>()),
    saveRateReplacement: jest.fn(async () => undefined),
    savePnrPlans: jest.fn(async (..._args: any[]) => undefined),
    markPnrFailed: jest.fn(async (..._args: any[]) => true),
    findHotelSelectionOverrides: jest.fn(async (..._args: any[]) => options.overrides ?? {}),
    saveAllocationConfig: jest.fn(async (..._args: any[]) => undefined),
  };
  const service = new HotelAllocationService(
    repository as any,
    {} as any,
    {} as any,
    {} as any,
  ) as any;
  service.searchHotelsAtLargestRadius = jest.fn(async (..._args: any[]) => ({
    hotels: JSON.parse(JSON.stringify(hotels)),
    dropped: [],
    cappedAllotments: [],
  }));
  const plan = (bookings: any[], run: Record<string, unknown> = {}) => {
    const context = {
      flight,
      stay: STAY,
      requestId: "req",
      requestLogger: logger,
      ...run,
    } as any;
    return { context, done: service.planPendingBookings(context, bookings, []) };
  };
  const saved = () => repository.savePnrPlans.mock.calls[0] as any[];
  return { service, repository, flight, plan, saved };
}

afterEach(() => {
  (config.hotelSelection as any).engine = "v2";
});

describe("real allocation planning with the hotel selection engine", () => {
  it("saves each PNR's chosen hotel first, and booking in that order takes exactly those rooms", async () => {
    const { plan, saved } = setup([
      hotel("A", 4, 4, [family("A", 150, 2)]),
      hotel("B", 3, 2, [family("B", 100, 2)]),
      hotel("C", 3, 6, [family("C", 110, 5)]),
    ]);
    const bookings = [booking(1), booking(2), booking(3)];
    await plan(bookings).done;

    const [flightId, planId, provider, entries] = saved();
    expect(flightId).toBe(42);
    expect(typeof planId).toBe("string");
    expect(provider).toBe(config.hotelProvider.name);
    expect(entries).toHaveLength(3);

    // The booking loop: one ledger from the saved allotments, PNRs in order,
    // each taking its first candidate that still has rooms.
    const ledger = new AllotmentLedger(
      new Map(
        entries.flatMap((entry: any) =>
          entry.candidates.flatMap((candidate: any) =>
            candidate.rooms.flatMap((room: any) =>
              room.rateOptions.map((o: any) => [o.rateKey, o.allotment] as const),
            ),
          ),
        ),
      ),
    );
    const booked: string[] = [];
    for (const entry of entries) {
      for (const candidate of entry.candidates) {
        const picks = selectCandidateRates(candidate, ledger);
        const claim = picks
          ? ledger.tryClaim(picks.map((p) => ({ rateKey: p.rateKey, rooms: p.roomsNeeded })))
          : null;
        if (claim) {
          // The first candidate is the engine's choice and it was still free.
          expect(candidate.hotelCode).toBe(entry.candidates[0].hotelCode);
          booked.push(candidate.hotelCode);
          break;
        }
      }
    }
    expect(booked).toHaveLength(3);
    expect(booked.filter((code) => code === "A").length).toBeLessThanOrEqual(2);
    expect(booked.filter((code) => code === "B").length).toBeLessThanOrEqual(2);
    expect(entries[0].roomPlan).toEqual([{ adults: 2, children: 1, roomsNeeded: 1 }]);
    expect(entries[0].candidates[0]).toMatchObject({
      tier: "pool",
      currency: "USD",
    });
    expect(entries[0].candidates[0].estimatedPrice).toBeGreaterThan(0);
  });

  it("keeps fallbacks for the booking loop when the chosen hotel runs out", async () => {
    const { plan, saved } = setup([
      hotel("B", 3, 2, [family("B", 100, 1)]),
      hotel("C", 3, 6, [family("C", 110, 5)]),
    ]);
    await plan([booking(1)]).done;
    const [, , , entries] = saved();
    expect(entries[0].candidates.map((c: any) => c.hotelCode)).toEqual(["B", "C"]);
  });

  describe("multi-room PNRs: all rooms in one hotel", () => {
    // 4 adults: two 2-adult rooms (fallback: 3 + 1).
    const fourAdults = () => booking(1, 4, 0);
    const order = rate("ORD", "ord", 200, 2, {
      adults: 4,
      children: 0,
      rooms: [
        { adults: 2, children: 0 },
        { adults: 2, children: 0 },
      ],
    });
    const twoAdults = (code: string, price: number, allotment: number) =>
      rate(code, `rk-${code}`, price, allotment, { adults: 2, children: 0 });

    it("also searches multi-room splits as whole orders", async () => {
      const { plan, service } = setup([hotel("ORD", 3, 2, [order])]);
      await plan([fourAdults()]).done;
      const call = service.searchHotelsAtLargestRadius.mock.calls[0][0];
      const combinations = call.combinations.map(combinationKey);
      expect(combinations).toContain("2_0+2_0");
      expect(call.radiusPreferencesKm).toEqual([10, 30, 70]);
    });

    it("books a multi-room order rate as one order in one hotel", async () => {
      const { plan, saved } = setup([
        hotel("ORD", 3, 2, [order]),
        hotel("SING", 3, 3, [twoAdults("SING", 120, 4)]),
      ]);
      await plan([fourAdults()]).done;
      const [, , , entries] = saved();
      expect(entries[0].roomPlan).toEqual([{ adults: 2, children: 0, roomsNeeded: 2 }]);
      const [primary, fallback] = entries[0].candidates;
      expect(primary.hotelCode).toBe("ORD");
      expect(primary.estimatedPrice).toBe(200);
      expect(primary.rooms).toHaveLength(1);
      expect(primary.rooms[0].roomsNeeded).toBe(2);
      expect(primary.rooms[0].rateOptions[0]).toMatchObject({ rateKey: "ord", orderRooms: 2 });

      const ledger = new AllotmentLedger(new Map([["ord", 2]]));
      expect(selectCandidateRates(primary, ledger)).toEqual([
        { rateKey: "ord", roomsNeeded: 2, shape: { adults: 2, children: 0 }, netPrice: 200, inPool: true },
      ]);
      // The fallback is another single hotel with both rooms.
      expect(fallback.hotelCode).toBe("SING");
      expect(fallback.rooms[0]).toMatchObject({ adults: 2, children: 0, roomsNeeded: 2 });
      expect(fallback.rooms[0].rateOptions[0].orderRooms).toBeUndefined();
    });

    it("without order rates, books the rooms from single-room rates of one hotel", async () => {
      const { plan, saved } = setup([
        hotel("ONE", 3, 2, [twoAdults("ONE", 100, 1)]),
        hotel("TWO", 3, 3, [twoAdults("TWO", 120, 4)]),
      ]);
      await plan([fourAdults()]).done;
      const [, , , entries] = saved();
      // ONE has a single room, so it cannot hold the PNR: both rooms go to TWO.
      expect(entries[0].candidates.map((c: any) => c.hotelCode)).toEqual(["TWO"]);
      expect(entries[0].candidates[0].rooms[0]).toMatchObject({ roomsNeeded: 2 });
      expect(entries[0].candidates[0].estimatedPrice).toBe(240);
    });

    it("fails a multi-room PNR no single hotel can hold, with the reason", async () => {
      const { plan, repository } = setup([
        hotel("ONE", 3, 2, [twoAdults("ONE", 100, 1)]),
        hotel("OTHER", 3, 3, [twoAdults("OTHER", 100, 1)]),
      ]);
      await plan([fourAdults()]).done;
      expect(repository.savePnrPlans).not.toHaveBeenCalled();
      expect(repository.markPnrFailed).toHaveBeenCalledTimes(1);
      expect((repository.markPnrFailed.mock.calls[0] as any[])[0]).toBe(1);
    });
  });

  it("fails a PNR with no eligible room, with the reason, and never lowers the cabin's stars", async () => {
    const { plan, repository } = setup([hotel("T", 3, 2, [family("T", 80, 5)])]);
    await plan([booking(1, 2, 1, TravelClass.FIRST_CLASS)]).done;
    expect(repository.savePnrPlans).not.toHaveBeenCalled();
    const [bookingId, reason] = repository.markPnrFailed.mock.calls[0] as any[];
    expect(bookingId).toBe(1);
    expect(reason).toMatch(/at least 4 stars/);
  });

  it("fails a PNR with invalid passenger data without searching for it", async () => {
    const { plan, repository, service } = setup([]);
    await plan([booking(1, 50, 0)]).done;
    const [bookingId, reason] = repository.markPnrFailed.mock.calls[0] as any[];
    expect(bookingId).toBe(1);
    expect(reason).toMatch(/Invalid passenger data/);
    expect(service.searchHotelsAtLargestRadius).not.toHaveBeenCalled();
  });

  it("Exclude mode never plans a hotel with a pay-at-property fee", async () => {
    const { plan, saved } = setup([
      hotel("F", 3, 2, [family("F", 70, 5, true)]),
      hotel("B", 3, 4, [family("B", 100, 5)]),
    ]);
    await plan([booking(1)]).done;
    const [, , , entries] = saved();
    expect(entries[0].candidates.map((c: any) => c.hotelCode)).toEqual(["B"]);
  });

  it("plans with the airline's settings and freezes them on the flight", async () => {
    const { plan, service, repository, flight } = setup(
      [hotel("A", 3, 2, [family("A", 100, 5)])],
      { overrides: { radiusPreferencesKm: [5, 25], payAtPropertyMode: "PASSENGER_PAYS" } },
    );
    const { context, done } = plan([booking(1)]);
    await done;
    expect(repository.findHotelSelectionOverrides).toHaveBeenCalledWith(3);
    expect(service.searchHotelsAtLargestRadius.mock.calls[0][0].radiusPreferencesKm).toEqual([5, 25]);
    expect(repository.saveAllocationConfig).toHaveBeenCalledTimes(1);
    const [flightId, frozen] = repository.saveAllocationConfig.mock.calls[0] as any[];
    expect(flightId).toBe(42);
    expect(frozen).toMatchObject({ radiusPreferencesKm: [5, 25], payAtPropertyMode: "PASSENGER_PAYS" });
    expect(context.selection).toMatchObject({ payAtPropertyMode: "PASSENGER_PAYS" });
    expect(flight.allocationConfig).toEqual(frozen);
  });

  it("a retry uses the settings frozen at the first run, not the airline's current ones", async () => {
    const frozen = resolveHotelSelectionConfig({ radiusPreferencesKm: [7] });
    const { plan, service, repository } = setup(
      [hotel("A", 3, 2, [family("A", 100, 5)])],
      {
        overrides: { radiusPreferencesKm: [50] },
        flight: newFlight({ allocationConfig: frozen }),
      },
    );
    await plan([booking(1)]).done;
    expect(repository.findHotelSelectionOverrides).not.toHaveBeenCalled();
    expect(repository.saveAllocationConfig).not.toHaveBeenCalled();
    expect(service.searchHotelsAtLargestRadius.mock.calls[0][0].radiusPreferencesKm).toEqual([7]);
  });

  it("reports a failed supplier search", async () => {
    const { plan, service } = setup([]);
    service.searchHotelsAtLargestRadius = jest.fn(async () => {
      throw new Error("boom");
    });
    await expect(plan([booking(1)]).done).rejects.toThrow(
      "Hotel availability search failed: boom",
    );
  });

  it("does not plan a PNR that already has a fresh plan", async () => {
    const { plan, repository, service } = setup([hotel("A", 3, 2, [family("A", 100, 5)])]);
    repository.findFreshPlanBookingIds.mockResolvedValue(new Set([1]));
    const { context, done } = plan([booking(1)]);
    await done;
    expect(service.searchHotelsAtLargestRadius).not.toHaveBeenCalled();
    expect(repository.savePnrPlans).not.toHaveBeenCalled();
    // The run still knows the airline's settings, for the booking step.
    expect(context.selection).toBeDefined();
  });

  it("keeps the previous planner when HOTEL_SELECTION_ENGINE is legacy", async () => {
    (config.hotelSelection as any).engine = "legacy";
    const { plan, service, repository } = setup([]);
    service.searchSplits = jest.fn(async () => {
      throw new Error("legacy search used");
    });
    await expect(plan([booking(1)]).done).rejects.toThrow(/legacy search used/);
    expect(service.searchHotelsAtLargestRadius).not.toHaveBeenCalled();
    expect(repository.findHotelSelectionOverrides).not.toHaveBeenCalled();
  });
});

describe("booking step: Exclude mode refuses a rate that has a fee at the hotel", () => {
  const rateCheck = {
    hotelCode: "h1",
    hotelName: "Airport Inn",
    category: "3 STARS",
    address: null,
    checkInDate: STAY.checkIn,
    checkOutDate: STAY.checkOut,
    roomName: "Double",
    boardName: "RO",
    adults: 2,
    children: 0,
    netPrice: 200,
    currency: "USD",
    cancellationPolicies: [],
    rateComments: null,
    priceChanged: false,
    taxesAtProperty: [{ name: "Resort fee", amount: 22.59, currencyCode: "CAD" }],
  };

  function bookingStep() {
    const repository = {
      startBookingAttempt: jest.fn(async (..._args: any[]) => ({
        started: true,
        attempt: { id: 55 },
      })),
      finishBookingAttempt: jest.fn(async (..._args: any[]) => ({ updated: true, allocation: null })),
      markAttemptRequestSent: jest.fn(async (..._args: any[]) => true),
      recordProviderOrder: jest.fn(async (..._args: any[]) => true),
      releaseWalletShare: jest.fn(async (..._args: any[]) => undefined),
    };
    const provider = {
      checkRate: jest.fn(async (..._args: any[]) => rateCheck),
      bookHotel: jest.fn(async (..._args: any[]) => {
        throw new ServiceUnavailableException("stop here");
      }) as jest.Mock<(...args: any[]) => Promise<any>>,
    };
    const service = new HotelAllocationService(
      repository as any,
      provider as any,
      {} as any,
      {} as any,
    ) as any;
    const book = (excludePayAtProperty: boolean) =>
      service.attemptHotelBooking({
        flight: { id: 7, airlineId: 3, airline: {} },
        booking: { id: 21, pnr: "ABC123", firstName: "Ana", lastName: "Lee", residency: "ae", adults: 2, children: 0 },
        stay: STAY,
        rooms: [{ rateKey: "rk1", shape: { adults: 2, children: 0 } }],
        platformFeePercentage: 10,
        requestId: "req",
        requestLogger: logger,
        excludePayAtProperty,
      });
    return { repository, provider, book };
  }

  it("fails the attempt before the supplier is called, so the next candidate is tried", async () => {
    const { repository, provider, book } = bookingStep();
    const outcome = await book(true);
    expect(outcome.kind).toBe("rejected");
    expect(outcome.reason).toMatch(/Resort fee 22.59 CAD/);
    expect(provider.bookHotel).not.toHaveBeenCalled();
    const [, , changes] = repository.finishBookingAttempt.mock.calls[0] as any[];
    expect(changes.status).toBe(HotelBookingAttemptStatus.FAILED);
    expect(changes.failureCode).toBe(HotelBookingFailureCode.HOTEL_PAYABLE_TAXES);
  });

  it("books it when the airline accepts pay-at-property fees", async () => {
    const { provider, book } = bookingStep();
    await book(false);
    expect(provider.bookHotel).toHaveBeenCalledTimes(1);
  });
});

describe("search at the largest radius, with multi-room orders", () => {
  const order = rate("A", "ord", 200, 2, {
    adults: 4,
    children: 0,
    rooms: [
      { adults: 2, children: 0 },
      { adults: 2, children: 0 },
    ],
  });
  const twoRooms = [
    { adults: 2, children: 0 },
    { adults: 2, children: 0 },
  ];

  function searchSetup(withOrders: boolean) {
    const provider: any = {
      searchNearbyHotelsWithOccupancies: jest.fn(async (..._args: any[]) => [
        hotel("A", 3, 2, [family("A", 100, 5)]),
      ]),
    };
    if (withOrders) {
      provider.searchMultiRoomOrders = jest.fn(async (..._args: any[]) => [
        hotel("A", 3, 2, [order]),
        hotel("O", 3, 3, [order]),
      ]);
    }
    const content = { enrichSearchResults: jest.fn(async (hotels: any[]) => hotels) };
    const service = new HotelAllocationService(
      {} as any,
      provider,
      {} as any,
      content as any,
    );
    const search = (readOnly?: boolean) =>
      service.searchHotelsAtLargestRadius({
        flight: newFlight(),
        stay: STAY,
        occupancies: [{ adults: 2, children: 0 }],
        combinations: [twoRooms],
        radiusPreferencesKm: [10, 30],
        residency: "ae",
        requestId: "req",
        requestLogger: logger,
        readOnly,
      });
    return { provider, content, search };
  }

  it("searches rooms and whole orders once each, at the largest radius", async () => {
    const { provider, search } = searchSetup(true);
    await search();
    expect(provider.searchNearbyHotelsWithOccupancies).toHaveBeenCalledTimes(1);
    expect(provider.searchNearbyHotelsWithOccupancies.mock.calls[0][6]).toEqual({
      residency: "ae",
      radius: 30,
    });
    expect(provider.searchMultiRoomOrders).toHaveBeenCalledTimes(1);
    expect(provider.searchMultiRoomOrders.mock.calls[0][3]).toEqual([twoRooms]);
    expect(provider.searchMultiRoomOrders.mock.calls[0][6]).toEqual({
      residency: "ae",
      radius: 30,
    });
  });

  it("merges the order rates into the hotels, one entry per hotel", async () => {
    const { search } = searchSetup(true);
    const result = await search();
    expect(result.hotels.map((h) => h.hotelCode).sort()).toEqual(["A", "O"]);
    const hotelA = result.hotels.find((h) => h.hotelCode === "A")!;
    expect(hotelA.rates.map((r) => r.rateKey).sort()).toEqual(["ord", "rk-A"]);
  });

  it("saves hotel content for an allocation run and only reads it for a preview", async () => {
    const run = searchSetup(true);
    await run.search();
    expect(run.content.enrichSearchResults.mock.calls.map((call: any[]) => call[3])).toEqual([
      false,
      false,
    ]);
    const preview = searchSetup(true);
    await preview.search(true);
    expect(preview.content.enrichSearchResults.mock.calls.map((call: any[]) => call[3])).toEqual([
      true,
      true,
    ]);
  });

  it("works with a supplier that has no multi-room orders", async () => {
    const { provider, search } = searchSetup(false);
    const result = await search();
    expect(provider.searchMultiRoomOrders).toBeUndefined();
    expect(result.hotels.map((h) => h.hotelCode)).toEqual(["A"]);
  });

  it("treats a supplier's 'nothing found' as no hotels", async () => {
    const { provider, search } = searchSetup(true);
    provider.searchNearbyHotelsWithOccupancies.mockRejectedValue(new NotFoundException());
    provider.searchMultiRoomOrders.mockRejectedValue(new NotFoundException());
    const result = await search();
    expect(result.hotels).toEqual([]);
  });
});

describe("booking: the planned offer is gone or dearer than allowed", () => {
  const replacement = (reason: "above_tolerance" | "offer_gone" | "rematched_within_tolerance") => ({
    plannedRateKey: "rh2.planned",
    plannedPrice: 117,
    bookedRateKey: reason === "rematched_within_tolerance" ? "rh2.booked" : null,
    bookedPrice: reason === "offer_gone" ? null : reason === "above_tolerance" ? 130 : 120,
    currency: "USD",
    matchedBy: reason === "offer_gone" ? "none" : "room_group_and_meal",
    reason,
  });
  const goodCheck = {
    hotelCode: "A",
    hotelName: "Hotel A",
    category: "",
    address: null,
    checkInDate: STAY.checkIn,
    checkOutDate: STAY.checkOut,
    roomName: "Room",
    boardName: "RO",
    adults: 1,
    children: 1,
    netPrice: 120,
    currency: "USD",
    cancellationPolicies: [],
    rateComments: null,
    priceChanged: true,
    taxesAtProperty: [],
  };

  function bookingStep(checkRate: (...args: any[]) => Promise<any>) {
    const repository = {
      startBookingAttempt: jest.fn(async (..._args: any[]) => ({ started: true, attempt: { id: 55 } })),
      finishBookingAttempt: jest.fn(async (..._args: any[]) => ({ updated: true, allocation: null })),
      markAttemptRequestSent: jest.fn(async (..._args: any[]) => true),
      recordProviderOrder: jest.fn(async (..._args: any[]) => true),
      releaseWalletShare: jest.fn(async (..._args: any[]) => undefined),
      saveRateReplacement: jest.fn(async (..._args: any[]) => undefined),
    };
    const provider = {
      checkRate: jest.fn(checkRate),
      bookHotel: jest.fn(async (..._args: any[]) => {
        throw new ServiceUnavailableException("stop here");
      }) as jest.Mock<(...args: any[]) => Promise<any>>,
    };
    const service = new HotelAllocationService(repository as any, provider as any, {} as any, {} as any) as any;
    const book = () =>
      service.attemptHotelBooking({
        flight: { id: 7, airlineId: 3, airline: {} },
        booking: { id: 21, pnr: "TBA01A", firstName: "Ana", lastName: "Lee", residency: "ae", adults: 1, children: 1 },
        stay: STAY,
        rooms: [{ rateKey: "rh2.planned", shape: { adults: 1, children: 1 } }],
        hotel: { hotelCode: "A", hotelName: "Hotel A", category: "" },
        platformFeePercentage: 10,
        requestId: "req",
        requestLogger: logger,
      });
    return { repository, provider, book };
  }

  it.each([
    ["above_tolerance", HotelBookingFailureCode.RATE_PRICE_ABOVE_TOLERANCE],
    ["offer_gone", HotelBookingFailureCode.RATE_OFFER_GONE],
  ] as const)("%s: fails the attempt with its own code, saves the record, books nothing", async (reason, code) => {
    const { repository, provider, book } = bookingStep(async () => {
      throw new RateReplacementRejectedError("refused", replacement(reason));
    });

    const outcome = await book();

    expect(outcome.kind).toBe("rejected");
    expect(outcome.error).toBeInstanceOf(RateReplacementRejectedError);
    expect(provider.bookHotel).not.toHaveBeenCalled();
    const [, , changes] = repository.finishBookingAttempt.mock.calls[0] as any[];
    expect(changes.failureCode).toBe(code);
    expect(repository.saveRateReplacement).toHaveBeenCalledWith(
      {
        cancelledFlightId: 7,
        bookingId: 21,
        pnr: "TBA01A",
        hotelBookingId: 55,
        hotelCode: "A",
        replacement: replacement(reason),
      },
      logger,
    );
  });

  it("books a re-matched rate within the allowed increase and saves the record", async () => {
    const { repository, provider, book } = bookingStep(async () => ({
      ...goodCheck,
      replacement: replacement("rematched_within_tolerance"),
    }));

    await book();

    expect(repository.saveRateReplacement).toHaveBeenCalledWith(
      expect.objectContaining({
        pnr: "TBA01A",
        hotelBookingId: 55,
        replacement: replacement("rematched_within_tolerance"),
      }),
      logger,
    );
    expect(provider.bookHotel).toHaveBeenCalledTimes(1);
  });

  it("the booking loop skips that hotel's other rates and tries the next candidate hotel", async () => {
    const service = new HotelAllocationService(
      { markPnrFailed: jest.fn(async () => true) } as any,
      {} as any,
      {} as any,
      {} as any,
    ) as any;
    const option = (rateKey: string, netPrice: number) => ({
      rateKey,
      adults: 1,
      children: 1,
      netPrice,
      allotment: 5,
      inPool: true,
    });
    const candidate = (id: number, hotelCode: string, rateOptions: any[]) => ({
      id,
      planId: "plan-1",
      hotelCode,
      hotelName: `Hotel ${hotelCode}`,
      category: "",
      stars: 4,
      tier: "pool",
      estimatedPrice: rateOptions[0].netPrice,
      rooms: [{ adults: 1, children: 1, roomsNeeded: 1, rateOptions }],
    });
    // Hotel A has a second rate; without the skip the loop would try it next.
    const candidates = [
      candidate(1, "A", [option("rh2.a-117", 117), option("rh2.a-150", 150)]),
      candidate(2, "B", [option("rh2.b-120", 120)]),
    ];
    const tried: string[] = [];
    service.attemptHotelBooking = jest.fn(async (input: any) => {
      tried.push(`${input.hotel.hotelCode}:${input.rooms[0].rateKey}`);
      return input.hotel.hotelCode === "A"
        ? {
            kind: "rejected",
            reason: "refused",
            error: new RateReplacementRejectedError("refused", replacement("above_tolerance")),
          }
        : { kind: "confirmed" };
    });

    await service.bookPlannedPnr(
      { flight: newFlight(), stay: STAY, requestId: "req", requestLogger: logger, runId: "run-1", platformFeePercentage: 10 },
      {
        ledger: new AllotmentLedger(new Map([["rh2.a-117", 5], ["rh2.a-150", 5], ["rh2.b-120", 5]])),
        contentCache: new Map(),
        restrictedHotels: new Set<string>(),
      },
      booking(1, 1, 1),
      candidates,
      [],
    );

    expect(tried).toEqual(["A:rh2.a-117", "B:rh2.b-120"]);
  });
});
