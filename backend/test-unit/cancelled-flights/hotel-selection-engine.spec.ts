import { describe, expect, it } from "@jest/globals";
import { PayAtPropertyMode } from "../../src/common/constants/hotel-selection.constants";
import { TravelClass } from "../../src/cancelled-flights/entities/enums";
import {
  HotelSelectionOverrides,
  resolveHotelSelectionConfig,
} from "../../src/cancelled-flights/hotel-selection/config";
import {
  EngineHotel,
  EnginePnr,
  EngineRate,
  runHotelSelection,
} from "../../src/cancelled-flights/hotel-selection/engine";

const ONE_ROOM = [[{ adults: 1, children: 1 }]];
const NO_SITUATIONS = { lateNight: false, multiNight: false, largeGroup: false };
/** A pay-at-property fee in the hotels' local currency. */
const lc = (amount: number, currency = "LC") => [{ currency, amount }];

const rate = (
  rateKey: string,
  price: number,
  allotment: number,
  extra: Partial<EngineRate> = {},
): EngineRate => ({
  rateKey,
  price,
  allotment,
  adults: 1,
  children: 1,
  fees: [],
  ...extra,
});

const hotel = (
  hotelCode: string,
  stars: number,
  distanceKm: number,
  rates: EngineRate[],
): EngineHotel => ({ hotelCode, hotelName: hotelCode, stars, distanceKm, rates });

const pnrs = (
  count: number,
  cabin = TravelClass.ECONOMY,
  splits = ONE_ROOM,
  start = 1,
): EnginePnr[] =>
  Array.from({ length: count }, (_, index) => ({
    id: start + index,
    pnr: `P${start + index}`,
    cabin,
    splits,
    order: start + index,
  }));

const run = (
  hotels: EngineHotel[],
  list: EnginePnr[],
  overrides?: HotelSelectionOverrides,
  nights = 1,
  situations = NO_SITUATIONS,
) =>
  runHotelSelection({
    config: resolveHotelSelectionConfig(overrides),
    hotels,
    pnrs: list,
    nights,
    fallbackSupplyRatio: 1.5,
    situations,
  });

/** Flight 72 (YYZ): each hotel's cheapest 1A1C room and rooms left, from the PDF. */
const FLIGHT_72: Array<[string, string, number, number, number, number]> = [
  // code, name, stars, km, best rate, rooms
  ["7496910", "Best Western Plus Toronto Airport", 3, 3.3, 80, 35],
  ["7496869", "Four Points Toronto Mississauga", 3, 2.9, 93, 55],
  ["7496856", "The Westin Toronto Airport", 4, 3.6, 144, 37],
  ["11343736", "Great Canadian Casino Resort", 4, 4.9, 109, 25],
  ["7382680", "Sandman Signature Mississauga", 4, 4.5, 103, 9],
  ["7497287", "Four Points Toronto Airport", 3, 1.9, 130, 22],
  ["7398733", "Courtyard Toronto Airport", 3, 3.9, 103, 54],
  ["7380064", "Fairfield Toronto Airport", 3, 2.9, 121, 24],
  ["13312235", "Hyatt Place Mississauga", 3, 4.3, 104, 120],
  ["7497623", "Monte Carlo Inn Airport Suites", 3, 6.1, 77, 100],
  ["13312236", "Hyatt House Mississauga", 3, 4.3, 120, 34],
  ["7444869", "Sandman Signature Toronto Airport", 4, 4.2, 154, 8],
  ["7394223", "Sheraton Toronto Airport", 4, 4.4, 175, 13],
  ["7394841", "Toronto Airport Marriott", 4, 3.9, 206, 54],
  ["9091317", "Element by Marriott Toronto Airport", 3, 1.8, 186, 10],
  ["7820396", "Courtyard Mississauga Corporate Centre West", 3, 5.0, 133, 29],
  ["7548408", "Fairfield Toronto Brampton", 3, 5.0, 130, 21],
  ["7799641", "Executive Residency Toronto-Mississauga", 3, 6.4, 105, 28],
  ["7798929", "GLo Best Western Mississauga", 3, 6.4, 94, 11],
  ["7401946", "Radisson Toronto Airport West", 3, 6.0, 104, 5],
  ["7760449", "Fairfield Toronto Mississauga", 3, 6.6, 131, 22],
  ["7820373", "Residence Inn Mississauga Corporate Centre West", 3, 5.0, 176, 6],
  ["8923746", "Residence Inn Toronto Mississauga West", 3, 6.6, 196, 3],
].map(([code, name, stars, km, price, rooms]) => [
  code,
  name,
  stars,
  km,
  price,
  rooms,
]) as Array<[string, string, number, number, number, number]>;

describe("hotel selection engine", () => {
  describe("Flight 72 worked example (Step 4 ranking)", () => {
    const hotels = FLIGHT_72.map(([code, name, stars, km, price, rooms]) => ({
      ...hotel(code, stars, km, [rate(`rk-${code}`, price, rooms)]),
      hotelName: name,
    }));
    const result = run(hotels, pnrs(30), { radiusPreferencesKm: [10] });
    const ranking = result.rankings[0].hotels;

    it("ranks the 23 hotels as the PDF does", () => {
      expect(ranking).toHaveLength(23);
      const top = Object.fromEntries(
        ranking.slice(0, 8).map((entry) => [entry.hotelCode, entry.score]),
      );
      expect(top["7496910"]).toBeCloseTo(0.731, 3); // Best Western Plus
      expect(top["7496869"]).toBeCloseTo(0.72, 3); // Four Points Mississauga
      expect(top["7496856"]).toBeCloseTo(0.661, 3); // Westin
      expect(top["11343736"]).toBeCloseTo(0.658, 3); // Casino Resort
      expect(top["7382680"]).toBeCloseTo(0.653, 3); // Sandman Mississauga
      expect(top["7497287"]).toBeCloseTo(0.652, 3); // Four Points Airport
      expect(top["7398733"]).toBeCloseTo(0.616, 3); // Courtyard
      expect(top["7380064"]).toBeCloseTo(0.613, 3); // Fairfield
      expect(ranking.map((entry) => entry.hotelCode).slice(0, 2)).toEqual([
        "7496910",
        "7496869",
      ]);
    });

    it("gives TAC01A the top hotel with the PDF's factor scores", () => {
      const first = result.assignments[0];
      expect(first.hotelCode).toBe("7496910");
      expect(first.factors.cost).toBeCloseTo(0.977, 3);
      expect(first.factors.distance).toBeCloseTo(0.688, 3);
      expect(first.factors.stars).toBe(0);
      expect(first.factors.capacity).toBe(1);
      expect(first.runnerUp?.hotelCode).toBe("7496869");
      expect(first.runnerUp?.score).toBeCloseTo(0.72, 3);
    });

    it("never lets a hotel take more PNRs than it has rooms", () => {
      const perHotel = new Map<string, number>();
      for (const a of result.assignments) {
        perHotel.set(a.hotelCode, (perHotel.get(a.hotelCode) ?? 0) + 1);
      }
      for (const [code, , , , , rooms] of FLIGHT_72) {
        expect(perHotel.get(code) ?? 0).toBeLessThanOrEqual(rooms);
      }
      expect(result.assignments.length + result.unallocated.length).toBe(30);
    });

    it("keeps the cost and distance ranges fixed while it fills", () => {
      const ranges = result.assignments.map((a) => JSON.stringify(a.ranges));
      expect(new Set(ranges).size).toBe(1);
    });
  });

  describe("pay-at-property modes (H1-H4 example)", () => {
    const hotels = () => [
      hotel("H1", 4, 3, [rate("h1", 120, 5)]),
      hotel("H2", 4, 2, [rate("h2", 100, 5, { fees: lc(20) })]),
      hotel("H3", 3, 5, [rate("h3", 80, 5, { fees: lc(10) })]),
      hotel("H4", 4, 4, [rate("h4", 110, 5, { fees: lc(40) })]),
    ];
    const ranking = (mode: PayAtPropertyMode, cabin = TravelClass.ECONOMY) =>
      run(hotels(), pnrs(1, cabin), {
        radiusPreferencesKm: [10],
        payAtPropertyMode: mode,
        minStars: { [TravelClass.BUSINESS]: 4 },
      }).rankings[0].hotels;
    const scores = (list: Array<{ score: number }>) =>
      list.map((h) => Number(h.score.toFixed(3)));

    it("Exclude removes every hotel with a fee", () => {
      const result = run(hotels(), pnrs(1), { radiusPreferencesKm: [10] });
      expect(result.rankings[0].hotels.map((h) => h.hotelCode)).toEqual(["H1"]);
      expect(result.assignments[0].hotelCode).toBe("H1");
    });

    it("Airline pays and Passenger pays score the fee the same way: H2, H1, H3, H4", () => {
      for (const mode of [PayAtPropertyMode.AIRLINE_PAYS, PayAtPropertyMode.PASSENGER_PAYS]) {
        const list = ranking(mode);
        expect(list.map((h) => h.hotelCode)).toEqual(["H2", "H1", "H3", "H4"]);
        expect(scores(list)).toEqual([0.775, 0.533, 0.525, 0.404]);
      }
    });

    it("Business drops the 3-star hotel: H2, H1, H4", () => {
      const list = ranking(PayAtPropertyMode.PASSENGER_PAYS, TravelClass.BUSINESS);
      expect(list.map((h) => h.hotelCode)).toEqual(["H2", "H1", "H4"]);
      expect(scores(list)).toEqual([0.7, 0.4, 0.175]);
    });

    it("never adds the fee to the room price", () => {
      const result = run(hotels(), pnrs(1), {
        radiusPreferencesKm: [10],
        payAtPropertyMode: PayAtPropertyMode.AIRLINE_PAYS,
      });
      expect(result.assignments[0].bundle.price).toBe(100);
      expect(result.summary.roomCostUsd).toBe(100);
    });

    it("Airline pays reports the room cost in USD and the fees in local currency, apart", () => {
      const result = run(hotels(), pnrs(1), {
        radiusPreferencesKm: [10],
        payAtPropertyMode: PayAtPropertyMode.AIRLINE_PAYS,
      });
      expect(result.summary.roomCostUsd).toBe(100);
      expect(result.summary.feesPaidByAirline).toEqual([{ currency: "LC", amount: 20 }]);
      expect(result.summary.feesPaidByPassengers).toEqual([]);
    });

    it("Passenger pays reports the fees as paid by the passengers", () => {
      const result = run(hotels(), pnrs(1), {
        radiusPreferencesKm: [10],
        payAtPropertyMode: PayAtPropertyMode.PASSENGER_PAYS,
      });
      expect(result.summary.feesPaidByAirline).toEqual([]);
      expect(result.summary.feesPaidByPassengers).toEqual([{ currency: "LC", amount: 20 }]);
    });

    it("scores every hotel 1 when no hotel has a fee", () => {
      const result = run(
        [hotel("A", 3, 1, [rate("a", 100, 5)]), hotel("B", 3, 2, [rate("b", 90, 5)])],
        pnrs(1),
        { payAtPropertyMode: PayAtPropertyMode.PASSENGER_PAYS },
      );
      for (const entry of result.rankings[0].hotels) expect(entry.factors.noFee).toBe(1);
    });

    it("falls back to yes/no with a warning when fees are in two currencies", () => {
      const result = run(
        [
          hotel("A", 3, 1, [rate("a", 100, 5, { fees: lc(10, "CAD") })]),
          hotel("B", 3, 2, [rate("b", 100, 5, { fees: lc(20, "AED") })]),
          hotel("C", 3, 3, [rate("c", 100, 5)]),
        ],
        pnrs(1),
        { payAtPropertyMode: PayAtPropertyMode.PASSENGER_PAYS },
      );
      const factor = (code: string) =>
        result.rankings[0].hotels.find((h) => h.hotelCode === code)!.factors.noFee;
      expect([factor("A"), factor("B"), factor("C")]).toEqual([0, 0, 1]);
      expect(result.warnings.join(" ")).toMatch(/more than one currency/);
    });

    it("compares fees per room per night", () => {
      // Same totals over 2 nights: the scale is the same, only per night.
      const result = run(
        [
          hotel("A", 3, 1, [rate("a", 100, 5, { fees: lc(20) })]),
          hotel("B", 3, 2, [rate("b", 100, 5, { fees: lc(40) })]),
        ],
        pnrs(1),
        { payAtPropertyMode: PayAtPropertyMode.PASSENGER_PAYS },
        2,
      );
      const factor = (code: string) =>
        result.rankings[0].hotels.find((h) => h.hotelCode === code)!.factors.noFee;
      expect(factor("A")).toBeCloseTo(0.5, 5);
      expect(factor("B")).toBe(0);
    });
  });

  describe("hard rules", () => {
    it("never uses a hotel below the cabin's minimum stars", () => {
      const result = run(
        [hotel("two", 2, 1, [rate("a", 50, 5)]), hotel("three", 3, 8, [rate("b", 200, 5)])],
        pnrs(1),
      );
      expect(result.assignments[0].hotelCode).toBe("three");
    });

    it("leaves a PNR unallocated rather than lowering the minimum stars", () => {
      const result = run([hotel("three", 3, 1, [rate("a", 50, 5)])], pnrs(1, TravelClass.FIRST_CLASS));
      expect(result.assignments).toHaveLength(0);
      expect(result.unallocated).toHaveLength(1);
      expect(result.unallocated[0].reason).toMatch(/at least 4 stars/);
    });

    it("uses an airline's own minimum stars", () => {
      const result = run(
        [hotel("two", 2, 1, [rate("a", 50, 5)])],
        pnrs(1),
        { minStars: { [TravelClass.ECONOMY]: 2 } },
      );
      expect(result.assignments[0].hotelCode).toBe("two");
    });

    it("never assigns a room that does not fit the party", () => {
      const result = run(
        [
          hotel("small", 3, 1, [rate("a", 50, 5, { children: 0 })]),
          hotel("fits", 3, 9, [rate("b", 300, 5)]),
        ],
        pnrs(1),
      );
      expect(result.assignments[0].hotelCode).toBe("fits");
    });

    it("matches the children's ages to the ages the rate was priced for", () => {
      const sevenYearOld = [[{ adults: 1, children: 1, childrenAges: [7] }]];
      const result = run(
        [
          hotel("priced-for-six", 3, 1, [rate("a", 50, 5, { childrenAges: [6] })]),
          hotel("priced-for-seven", 3, 9, [rate("b", 300, 5, { childrenAges: [7] })]),
        ],
        pnrs(1, TravelClass.ECONOMY, sevenYearOld),
      );
      expect(result.assignments[0].hotelCode).toBe("priced-for-seven");
    });

    it("never uses a rate more times than its allotment", () => {
      const result = run([hotel("a", 3, 1, [rate("only-two", 50, 2)])], pnrs(5));
      expect(result.assignments).toHaveLength(2);
      expect(result.unallocated).toHaveLength(3);
    });
  });

  describe("room by room fill", () => {
    it("re-scores after each booking: an expensive room loses to a cheaper hotel", () => {
      const result = run(
        [
          hotel("near", 3, 1, [rate("n1", 100, 1), rate("n2", 300, 5)]),
          hotel("far", 3, 2, [rate("f1", 140, 5)]),
          hotel("dear", 3, 6, [rate("d1", 400, 5)]),
        ],
        pnrs(3),
        { radiusPreferencesKm: [10] },
      );
      const picked = result.assignments.map((a) => a.hotelCode);
      expect(picked[0]).toBe("near");
      expect(picked.slice(1)).toEqual(["far", "far"]);
    });

    it("breaks equal scores toward the closer hotel, then the lower code", () => {
      const result = run(
        [
          hotel("9", 3, 5, [rate("a", 100, 5)]),
          hotel("10", 3, 5, [rate("b", 100, 5)]),
          hotel("3", 3, 2, [rate("c", 100, 5)]),
        ],
        pnrs(1),
      );
      expect(result.rankings[0].hotels.map((h) => h.hotelCode)).toEqual(["3", "9", "10"]);
    });
  });

  describe("cabins", () => {
    it("fills First before Economy from one shared room pool", () => {
      const hotels = [
        hotel("nice", 4, 1, [rate("n", 100, 1)]),
        hotel("other", 3, 4, [rate("o", 120, 5)]),
      ];
      const list = [...pnrs(1, TravelClass.ECONOMY, ONE_ROOM, 1), ...pnrs(1, TravelClass.FIRST_CLASS, ONE_ROOM, 2)];
      const result = run(hotels, list);
      const first = result.assignments.find((a) => a.cabin === TravelClass.FIRST_CLASS)!;
      const economy = result.assignments.find((a) => a.cabin === TravelClass.ECONOMY)!;
      expect(first.hotelCode).toBe("nice");
      expect(economy.hotelCode).toBe("other");
      expect(result.assignments[0].cabin).toBe(TravelClass.FIRST_CLASS);
    });

    it("lets a lower cabin take a higher-star hotel when it scores best", () => {
      const result = run(
        [hotel("four", 4, 1, [rate("f", 90, 5)]), hotel("three", 3, 6, [rate("t", 100, 5)])],
        pnrs(1),
      );
      expect(result.assignments[0].hotelCode).toBe("four");
    });
  });

  describe("radius preferences", () => {
    const hotels = () => [
      hotel("close", 3, 3, [rate("c", 100, 2)]),
      hotel("middle", 3, 20, [rate("m", 100, 2)]),
      hotel("far", 3, 50, [rate("f", 100, 5)]),
    ];

    it("keeps everyone in the 1st ring while it has rooms", () => {
      const result = run(hotels(), pnrs(2), { radiusPreferencesKm: [10, 30, 70] });
      expect(result.assignments.every((a) => a.ring === 1)).toBe(true);
      expect(result.warnings).toHaveLength(0);
      expect(result.summary.pnrsPerRing).toEqual({ 1: 2, 2: 0, 3: 0 });
    });

    it("moves only the unplaced PNRs outward and keeps the placed ones", () => {
      const result = run(hotels(), pnrs(5), { radiusPreferencesKm: [10, 30, 70] });
      expect(result.summary.pnrsPerRing).toEqual({ 1: 2, 2: 2, 3: 1 });
      expect(result.assignments.filter((a) => a.ring === 1).map((a) => a.hotelCode)).toEqual([
        "close",
        "close",
      ]);
      expect(result.assignments.filter((a) => a.ring === 2).every((a) => a.hotelCode === "middle")).toBe(true);
      expect(result.assignments.filter((a) => a.ring === 3).every((a) => a.hotelCode === "far")).toBe(true);
      expect(result.warnings.join(" ")).toMatch(/3 PNR\(s\) were placed beyond the 1st radius/);
    });

    it("never looks beyond the last preference and reports unallocated PNRs", () => {
      const result = run(hotels(), pnrs(8), { radiusPreferencesKm: [10, 30] });
      expect(result.assignments).toHaveLength(4);
      expect(result.unallocated).toHaveLength(4);
      expect(result.assignments.some((a) => a.hotelCode === "far")).toBe(false);
      expect(result.summary.unallocated).toBe(4);
      expect(result.warnings.join(" ")).toMatch(/manual handling/);
    });

    it("takes the distance range from the current ring only", () => {
      const result = run(hotels(), pnrs(3), { radiusPreferencesKm: [10, 30] });
      const ring2 = result.assignments.find((a) => a.ring === 2)!;
      expect(ring2.ranges.distance).toEqual({ min: 20, max: 20 });
    });

    it("lets each cabin move out on its own", () => {
      const list = [
        ...pnrs(2, TravelClass.FIRST_CLASS, ONE_ROOM, 1),
        ...pnrs(2, TravelClass.ECONOMY, ONE_ROOM, 3),
      ];
      const result = run(
        [
          hotel("four-star-far", 4, 20, [rate("a", 150, 5)]),
          hotel("three-star-near", 3, 3, [rate("b", 90, 5)]),
        ],
        list,
        { radiusPreferencesKm: [10, 30] },
      );
      const rings = (cabin: TravelClass) =>
        result.assignments.filter((a) => a.cabin === cabin).map((a) => a.ring);
      expect(rings(TravelClass.FIRST_CLASS)).toEqual([2, 2]);
      expect(rings(TravelClass.ECONOMY)).toEqual([1, 1]);
    });
  });

  describe("situations", () => {
    const one = () => [hotel("a", 3, 1, [rate("r", 100, 5)])];

    it("uses the standard weights when no situation applies", () => {
      expect(run(one(), pnrs(1)).assignments[0].weights).toMatchObject({
        cost: 40,
        distance: 35,
        stars: 15,
        capacity: 10,
      });
    });

    it("uses the late-night weights when the flight is late-night", () => {
      const result = run(one(), pnrs(1), undefined, 1, {
        ...NO_SITUATIONS,
        lateNight: true,
      });
      expect(result.assignments[0].weights).toMatchObject({
        cost: 30,
        distance: 50,
        stars: 10,
        capacity: 10,
      });
    });
  });

  describe("multi-room PNRs", () => {
    const party = [
      [{ adults: 3, children: 0 }],
      [
        { adults: 2, children: 0 },
        { adults: 1, children: 0 },
      ],
    ];
    const rooms = (adults: number): Partial<EngineRate> => ({ adults, children: 0 });

    it("books the cheapest split inside one hotel and sums the rooms", () => {
      const result = run(
        [
          hotel("A", 3, 2, [rate("a2", 80, 1, rooms(2)), rate("a1", 50, 1, rooms(1))]),
          hotel("B", 3, 3, [rate("b3", 300, 1, rooms(3))]),
        ],
        pnrs(1, TravelClass.ECONOMY, party),
      );
      const assignment = result.assignments[0];
      expect(assignment.hotelCode).toBe("A");
      expect(assignment.bundle.roomCount).toBe(2);
      expect(assignment.bundle.price).toBe(130);
      expect(assignment.bundle.rateKeys.map((r) => r.rateKey).sort()).toEqual(["a1", "a2"]);
    });

    it("never splits one PNR across two hotels", () => {
      const result = run(
        [
          hotel("A", 3, 2, [rate("a2", 80, 1, rooms(2))]),
          hotel("B", 3, 3, [rate("b1", 50, 1, rooms(1))]),
        ],
        pnrs(1, TravelClass.ECONOMY, party),
      );
      expect(result.assignments).toHaveLength(0);
      expect(result.unallocated).toHaveLength(1);
    });

    it("books a multiroom order rate as one bundle", () => {
      const order = rate("order", 120, 2, {
        rooms: [
          { adults: 2, children: 0 },
          { adults: 1, children: 0 },
        ],
        adults: 3,
        children: 0,
      });
      const result = run([hotel("A", 3, 2, [order])], pnrs(1, TravelClass.ECONOMY, party));
      expect(result.assignments[0].bundle).toEqual({
        rateKeys: [{ rateKey: "order", rooms: 2 }],
        price: 120,
        fees: [],
        roomCount: 2,
        rooms: [
          { rateKey: "order", shape: { adults: 2, children: 0 } },
          { rateKey: "order", shape: { adults: 1, children: 0 } },
        ],
      });
    });

    it("counts a hotel's capacity in whole bundles", () => {
      const result = run(
        [
          hotel("A", 3, 2, [rate("a2", 80, 2, rooms(2)), rate("a1", 50, 1, rooms(1))]),
          hotel("B", 3, 2, [rate("b2", 80, 4, rooms(2)), rate("b1", 50, 4, rooms(1))]),
        ],
        pnrs(2, TravelClass.ECONOMY, party),
      );
      const first = result.rankings[0].hotels;
      expect(first.find((h) => h.hotelCode === "A")!.factors.capacity).toBeCloseTo(0.5, 5);
      expect(first.find((h) => h.hotelCode === "B")!.factors.capacity).toBe(1);
    });
  });

  describe("output", () => {
    it("keeps fallback hotels until they hold 50% more rooms than the PNR needs", () => {
      // One PNR needs 1 room, so the candidates must hold ceil(1.5) = 2 rooms.
      const result = run(
        [
          hotel("A", 3, 1, [rate("a", 80, 1)]),
          hotel("B", 3, 2, [rate("b", 90, 1)]),
          hotel("C", 3, 3, [rate("c", 100, 5)]),
        ],
        pnrs(1),
      );
      expect(result.assignments[0].candidates.map((c) => c.hotelCode)).toEqual(["A", "B"]);
    });

    it("sizes the fallbacks by every PNR of the same kind still to place", () => {
      // Four PNRs of one kind need 4 rooms, so the first one's candidates hold 6.
      const hotels = [
        hotel("A", 3, 1, [rate("a", 80, 2)]),
        hotel("B", 3, 2, [rate("b", 90, 2)]),
        hotel("C", 3, 3, [rate("c", 100, 5)]),
        hotel("D", 3, 4, [rate("d", 110, 5)]),
      ];
      const result = run(hotels, pnrs(4));
      expect(result.assignments[0].candidates.map((c) => c.hotelCode)).toEqual(["A", "B", "C"]);
      // By the last PNR only itself is left to place.
      const last = result.assignments[result.assignments.length - 1];
      expect(last.candidates.length).toBeLessThanOrEqual(2);
    });

    it("does not count PNRs that need a different kind of hotel", () => {
      const couple = [[{ adults: 2, children: 0 }]];
      const family = [[{ adults: 1, children: 1 }]];
      const hotels = [
        hotel("A", 3, 1, [rate("a", 80, 1), rate("a2", 85, 1, { adults: 2, children: 0 })]),
        hotel("B", 3, 2, [rate("b", 90, 5), rate("b2", 95, 5, { adults: 2, children: 0 })]),
      ];
      const list = [
        ...pnrs(1, TravelClass.ECONOMY, family, 1),
        ...pnrs(5, TravelClass.ECONOMY, couple, 2),
      ];
      const result = run(hotels, list);
      const familyAssignment = result.assignments.find((a) => a.pnrId === 1)!;
      // One family PNR: candidates must hold 2 family rooms; the 5 couples do not add to it.
      expect(familyAssignment.candidates.map((c) => c.hotelCode)).toEqual(["A", "B"]);
    });

    it("summarises cost, distance and stars", () => {
      const result = run([hotel("A", 4, 2, [rate("a", 100, 5)])], pnrs(2));
      expect(result.summary).toMatchObject({
        roomCostUsd: 200,
        averageDistanceKm: 2,
        averageStars: 4,
      });
    });
  });
});

describe("two supplier offers of the same room (117 x 5, 187 x 1) with their own keys", () => {
  const westin = () =>
    hotel("W", 4, 3.6, [rate("rh2.w-117", 117, 5), rate("rh2.w-187", 187, 1)]);

  it("books the five rooms at 117 first, then the one at 187", () => {
    const result = run([westin()], pnrs(6));
    expect(result.assignments.map((a) => [a.bundle.rooms[0].rateKey, a.bundle.price])).toEqual([
      ...Array(5).fill(["rh2.w-117", 117]),
      ["rh2.w-187", 187],
    ]);
  });

  it("counts both offers' rooms as stock (6), and only the 5 within 1.5 x 117 as capacity", () => {
    const result = run([westin()], pnrs(7));
    // 6 placed, the 7th has no room left.
    expect(result.assignments).toHaveLength(6);
    expect(result.unallocated).toHaveLength(1);
    // 187 > 175.5 (1.5 x 117): capacity counts 5 rooms, min(5, 7) / 7.
    expect(result.rankings[0].hotels[0].factors.capacity).toBeCloseTo(5 / 7, 10);
  });

  it("with only the 117 rate inside the band, capacity is min(rooms, PNRs left) / PNRs left", () => {
    const result = run([hotel("W", 4, 3.6, [rate("a", 117, 5), rate("b", 150, 1)])], pnrs(6));
    // 150 <= 175.5: both offers count, 6 rooms for 6 PNRs.
    expect(result.rankings[0].hotels[0].factors.capacity).toBe(1);
  });
});
