/**
 * End to end: airline settings -> resolved config -> hotel selection engine,
 * replayed on the reference flights we have and compared PNR by PNR with:
 *  - the Hotel Selection Algorithm document (Flight 72, Parts 1, 3 and 4), and
 *  - the Flight 75 and Flight 76 test reports (the expected "Exclude" columns).
 * Each hotel is listed with the prices the source shows; rooms the supplier
 * reports but does not price count only toward capacity (roomsLeft).
 */
import { describe, expect, it } from "@jest/globals";
import { HotelSelectionSettingsService } from "../../src/airline/services/hotel-selection-settings.service";
import { TravelClass } from "../../src/cancelled-flights/entities/enums";
import {
  EngineHotel,
  EngineResult,
  runHotelSelection,
} from "../../src/cancelled-flights/hotel-selection/engine";

const ROOM = { adults: 1, children: 1 };
const NO_SITUATIONS = { lateNight: false, multiNight: false, largeGroup: false };
const CAD_FEE = [{ currency: "CAD", amount: 22.59 }];

/** In-memory stand-in for the settings repository. */
function settingsFor(overrides: Record<string, unknown>) {
  const rows = new Map<number, any>();
  const repository = {
    findOne: async ({ where }: any) => rows.get(where.airlineId) ?? null,
    create: (partial: any) => ({ ...partial }),
    save: async (row: any) => {
      rows.set(row.airlineId, { ...row });
      return row;
    },
  };
  const service = new HotelSelectionSettingsService(repository as any);
  return service.update(1, overrides as any).then(() => service.resolveConfig(1));
}

type Cabins = Array<[TravelClass, number]>;

async function place(
  settings: Record<string, unknown>,
  hotels: EngineHotel[],
  cabins: Cabins,
): Promise<EngineResult> {
  const config = await settingsFor(settings);
  const pnrs: any[] = [];
  for (const [cabin, count] of cabins) {
    for (let i = 0; i < count; i++) {
      pnrs.push({
        id: pnrs.length + 1,
        pnr: `P${pnrs.length + 1}`,
        cabin,
        splits: [[ROOM]],
        order: pnrs.length + 1,
      });
    }
  }
  return runHotelSelection({
    config,
    hotels,
    pnrs,
    nights: 1,
    fallbackSupplyRatio: 1.5,
    situations: NO_SITUATIONS,
  });
}

/** [hotel, price] per PNR id order. */
const picks = (result: EngineResult): Array<[string, number]> =>
  [...result.assignments]
    .sort((a, b) => a.pnrId - b.pnrId)
    .map((a) => [a.hotelCode, a.bundle.price]);

const countBy = (list: Array<[string, number]>) => {
  const counts: Record<string, number> = {};
  for (const [hotel] of list) counts[hotel] = (counts[hotel] ?? 0) + 1;
  return counts;
};

// ── Flight 72 (algorithm document) ──────────────────────────────────────────
// name, stars, km, best rate, roomsLeft, further known prices
type H72 = [string, number, number, number, number, number[]];
const FLIGHT_72: H72[] = [
  ["BW Plus", 3, 3.3, 80, 35, []],
  ["FP Mississauga", 3, 2.9, 93, 55, []],
  ["Westin", 4, 3.6, 144, 37, [144, 181, 181, 181, 181, 181]],
  ["Casino", 4, 4.9, 109, 25, [109, 125, 125, 131, 137, 155, 163]],
  ["Sandman Miss", 4, 4.5, 103, 9, [106, 129, 140, 151, 162, 184]],
  ["FP Airport", 3, 1.9, 130, 22, []],
  ["Courtyard Airport", 3, 3.9, 103, 54, []],
  ["Fairfield Airport", 3, 2.9, 121, 24, []],
  ["Hyatt Place", 3, 4.3, 104, 120, []],
  ["Monte Carlo", 3, 6.1, 77, 100, []],
  ["Hyatt House", 3, 4.3, 120, 34, []],
  ["Sandman Airport", 4, 4.2, 154, 8, []],
  ["Sheraton Airport", 4, 4.4, 175, 13, []],
  ["Airport Marriott", 4, 3.9, 206, 54, []],
  ["Element", 3, 1.8, 186, 10, [207, 208]],
  ["Courtyard Miss", 3, 5.0, 133, 29, []],
  ["Fairfield Brampton", 3, 5.0, 130, 21, []],
  ["Exec Residency", 3, 6.4, 105, 28, []],
  ["GLo BW", 3, 6.4, 94, 11, []],
  ["Radisson West", 3, 6.0, 104, 5, []],
  ["Fairfield Miss", 3, 6.6, 131, 22, []],
  ["Residence Inn Miss", 3, 5.0, 176, 6, []],
  ["Residence Inn West", 3, 6.6, 196, 3, []],
];

const flight72Hotels = (casinoHasFee: boolean): EngineHotel[] =>
  FLIGHT_72.map(([name, stars, km, best, roomsLeft, ladder]) => ({
    hotelCode: name,
    hotelName: name,
    stars,
    distanceKm: km,
    roomsLeft,
    rates: [best, ...ladder].map((price, i) => ({
      rateKey: `${name}#${i}`,
      price,
      allotment: 1,
      adults: 1,
      children: 1,
      fees: name === "Casino" && casinoHasFee ? CAD_FEE : [],
    })),
  }));

// Step 5 of Part 1: 30 Economy PNRs, no fee rule.
const PART_1: Array<[string, number]> = [
  ["BW Plus", 80], ["FP Mississauga", 93], ["Casino", 109], ["Casino", 109], ["FP Airport", 130],
  ["Westin", 144], ["Westin", 144], ["Sandman Miss", 103], ["Sandman Miss", 106], ["Fairfield Airport", 121],
  ["Casino", 125], ["Casino", 125], ["Courtyard Airport", 103], ["Casino", 131], ["Casino", 137],
  ["Sandman Miss", 129], ["Hyatt Place", 104], ["Sandman Miss", 140], ["Sandman Airport", 154], ["Westin", 181],
  ["Westin", 181], ["Westin", 181], ["Westin", 181], ["Westin", 181], ["Sandman Miss", 151],
  ["Monte Carlo", 77], ["Sandman Miss", 162], ["Hyatt House", 120], ["Casino", 155], ["Element", 186],
];

// Part 3: 2 First + 5 Business + 23 Economy, no fee rule.
const PART_3: Array<[string, number]> = [
  ["Westin", 144], ["Westin", 144], ["Westin", 181], ["Westin", 181], ["Westin", 181], ["Westin", 181], ["Westin", 181],
  ["BW Plus", 80], ["FP Mississauga", 93], ["FP Airport", 130], ["Casino", 109], ["Casino", 109], ["Sandman Miss", 103],
  ["Sandman Miss", 106], ["Fairfield Airport", 121], ["Casino", 125], ["Casino", 125], ["Courtyard Airport", 103],
  ["Casino", 131], ["Sandman Miss", 129], ["Casino", 137], ["Hyatt Place", 104], ["Sandman Airport", 154],
  ["Sandman Miss", 140], ["Sandman Miss", 151], ["Monte Carlo", 77], ["Sandman Miss", 162], ["Hyatt House", 120],
  ["Casino", 155], ["Element", 186],
];

// Part 4: same mix, Exclude mode (the Casino Resort charges a fee).
const PART_4: Array<[string, number]> = [
  ["Westin", 144], ["Westin", 144], ["Westin", 181], ["Westin", 181], ["Westin", 181], ["Westin", 181], ["Westin", 181],
  ["BW Plus", 80], ["FP Mississauga", 93], ["FP Airport", 130], ["Sandman Miss", 103], ["Sandman Miss", 106],
  ["Fairfield Airport", 121], ["Courtyard Airport", 103], ["Sandman Miss", 129], ["Hyatt Place", 104],
  ["Sandman Miss", 140], ["Sandman Airport", 154], ["Monte Carlo", 77], ["Hyatt House", 120], ["Sandman Miss", 151],
  ["Element", 186], ["Sheraton Airport", 175], ["Sandman Miss", 162], ["GLo BW", 94], ["Radisson West", 104],
  ["Fairfield Brampton", 130], ["Sandman Miss", 184], ["Element", 207], ["Element", 208],
];

const sum = (list: Array<[string, number]>) => list.reduce((total, [, price]) => total + price, 0);

describe("reference flights, end to end (settings -> config -> engine)", () => {
  describe("Flight 72 (Hotel Selection Algorithm document, 10 km radius)", () => {
    const economy30: Cabins = [[TravelClass.ECONOMY, 30]];
    const mixed: Cabins = [
      [TravelClass.FIRST_CLASS, 2],
      [TravelClass.BUSINESS, 5],
      [TravelClass.ECONOMY, 23],
    ];

    it("Part 1: places every PNR as the document does, 4,043 USD", async () => {
      const result = await place({ radiusPreferencesKm: [10] }, flight72Hotels(false), economy30);
      expect(picks(result)).toEqual(PART_1);
      expect(result.summary.roomCostUsd).toBe(4043);
      expect(result.summary.averageDistanceKm).toBe(4.07);
      expect(result.summary.averageStars).toBe(3.7);
      expect(result.summary.unallocated).toBe(0);
      expect(Object.keys(countBy(picks(result))).length).toBe(13);
    });

    it("Part 3: mixed cabins, same total and cabin order, 4,043 USD", async () => {
      const result = await place({ radiusPreferencesKm: [10] }, flight72Hotels(false), mixed);
      expect(picks(result)).toEqual(PART_3);
      expect(result.summary.roomCostUsd).toBe(4043);
      const cabinOf = (id: number) => result.assignments.find((a) => a.pnrId === id)!.cabin;
      expect(cabinOf(1)).toBe(TravelClass.FIRST_CLASS);
      expect(cabinOf(3)).toBe(TravelClass.BUSINESS);
      expect(result.assignments.slice(0, 2).every((a) => a.cabin === TravelClass.FIRST_CLASS)).toBe(true);
    });

    it("Part 4: Exclude mode leaves the Casino Resort unused, 4,254 USD", async () => {
      const result = await place(
        { radiusPreferencesKm: [10], payAtPropertyMode: "EXCLUDE" },
        flight72Hotels(true),
        mixed,
      );
      expect(picks(result)).toEqual(PART_4);
      expect(result.summary.roomCostUsd).toBe(4254);
      expect(result.summary.averageDistanceKm).toBe(3.92);
      expect(result.summary.averageStars).toBe(3.53);
      expect(countBy(picks(result))["Casino"]).toBeUndefined();
    });

    it("Part 4 vs Part 3: +211 USD and 3 more hotels, as the document says", async () => {
      const part3 = await place({ radiusPreferencesKm: [10] }, flight72Hotels(false), mixed);
      const part4 = await place({ radiusPreferencesKm: [10] }, flight72Hotels(true), mixed);
      expect(part4.summary.roomCostUsd - part3.summary.roomCostUsd).toBe(211);
      expect(
        Object.keys(countBy(picks(part4))).length - Object.keys(countBy(picks(part3))).length,
      ).toBe(3);
    });
  });

  describe("Flight 75 report (50 Economy PNRs, verified prices, Exclude)", () => {
    // name, stars, km, CAD fee, price ladder, roomsLeft
    type H75 = [string, number, number, number, number[], number];
    const rep = (price: number, n: number) => Array(n).fill(price) as number[];
    const HOTELS_75: H75[] = [
      ["Westin", 4, 3.6, 0, [145, 145, ...rep(182, 7), 185, 189, ...rep(192, 4), 195, 196, 217, 219, 228, 228, 230, 231, 305, 309, 349, 354], 35],
      ["Casino (fee)", 4, 4.9, 22.59, [119, 125, 125, 131, 131, 137, 156, 164, 164, 179, 217, 290, 290, 312, 312], 25],
      ["Sandman Mississauga", 4, 4.5, 0, [102, 105, 128, 140, 152, 164, 185, 197], 9],
      ["Element", 3, 1.8, 0, [187, 207, 208, 209], 20],
      ["Four Points Airport", 3, 1.9, 0, [131], 29],
      ["Four Points Mississauga", 3, 2.9, 0, [106], 59],
      ["Fairfield Airport", 3, 2.9, 0, [121], 24],
      ["BW Plus", 3, 3.3, 0, [87], 644],
      ["Courtyard Airport", 3, 3.9, 0, [104], 54],
      ["BW Premier Carlingview", 3, 4.1, 0, [103], 6],
      ["Sandman Airport", 4, 4.2, 0, [153], 8],
      ["Hyatt Place", 3, 4.3, 0, [107], 118],
      ["Sheraton Airport", 4, 4.4, 0, [174], 13],
      ["Airport Marriott", 4, 3.9, 0, [207], 53],
      ["Fairfield Brampton", 3, 5, 0, [131], 21],
      ["Courtyard Mississauga", 3, 5, 0, [133], 29],
      ["Residence Inn Mississauga", 3, 5, 0, [197], 3],
      ["Courtyard Brampton", 3, 5.7, 0, [121], 57],
      ["Radisson West", 3, 6, 0, [104], 5],
      ["Exec Residency", 3, 6.4, 0, [105], 28],
      ["Fairfield Mississauga", 3, 6.6, 0, [132], 26],
      ["Residence Inn West", 3, 6.6, 0, [197], 3],
      ["Monte Carlo Brampton", 3, 7.6, 0, [82], 80],
    ];
    const hotels75: EngineHotel[] = HOTELS_75.map(([name, stars, km, fee, ladder, roomsLeft]) => ({
      hotelCode: name,
      hotelName: name,
      stars,
      distanceKm: km,
      roomsLeft,
      rates: ladder.map((price, i) => ({
        rateKey: `${name}#${i}`,
        price,
        allotment: 1,
        adults: 1,
        children: 1,
        fees: fee > 0 ? [{ currency: "CAD", amount: fee }] : [],
      })),
    }));
    // Report page 5-6, "Exclude" column, TBA01A..TBA50A.
    const EXPECTED_75: Array<[string, number]> = [
      ["BW Plus", 87], ["Four Points Mississauga", 106], ["Sandman Mississauga", 102], ["Sandman Mississauga", 105],
      ["Westin", 145], ["Westin", 145], ["Four Points Airport", 131], ["Courtyard Airport", 104], ["Hyatt Place", 107],
      ["Fairfield Airport", 121], ["Sandman Mississauga", 128], ["Sandman Mississauga", 140], ["BW Premier Carlingview", 103],
      ["Westin", 182], ["Westin", 182], ["Westin", 182], ["Westin", 182], ["Westin", 182], ["Westin", 182], ["Westin", 182],
      ["Sandman Airport", 153], ["Westin", 185], ["Westin", 189], ["Sandman Mississauga", 152], ["Westin", 192],
      ["Westin", 192], ["Westin", 192], ["Westin", 192], ["Westin", 195], ["Westin", 196], ["Element", 187],
      ["Sheraton Airport", 174], ["Fairfield Brampton", 131], ["Monte Carlo Brampton", 82], ["Sandman Mississauga", 164],
      ["Exec Residency", 105], ["Courtyard Mississauga", 133], ["Westin", 217], ["Westin", 219], ["Westin", 228],
      ["Westin", 228], ["Westin", 230], ["Westin", 231], ["Radisson West", 104], ["Westin", 305], ["Westin", 309],
      ["Westin", 349], ["Sandman Mississauga", 185], ["Westin", 354], ["Courtyard Brampton", 121],
    ];

    it("matches the report's expected Exclude result on all 50 PNRs, 8,692 USD", async () => {
      const result = await place({ radiusPreferencesKm: [10, 30, 70] }, hotels75, [
        [TravelClass.ECONOMY, 50],
      ]);
      expect(picks(result)).toEqual(EXPECTED_75);
      expect(result.summary.roomCostUsd).toBe(8692);
      expect(sum(EXPECTED_75)).toBe(8692);
      expect(result.summary.averageDistanceKm).toBe(3.96);
      expect(result.summary.averageStars).toBe(3.72);
      expect(Object.keys(countBy(picks(result))).length).toBe(18);
      expect(countBy(picks(result))["Casino (fee)"]).toBeUndefined();
    });
  });

  describe("Flight 76 report (4 First, 10 Business, 10 Premium Economy, 26 Economy, Exclude)", () => {
    // name, stars, km, CAD fee, best rate, rooms left (the report prices every room at its best rate)
    type H76 = [string, number, number, number, number, number];
    const HOTELS_76: H76[] = [
      ["Element", 3, 1.8, 0, 187, 20], ["Sheraton Gateway", 4, 1.9, 0, 304, 31], ["Four Points Airport", 3, 1.9, 0, 131, 29],
      ["Four Points Mississauga", 3, 2.9, 0, 106, 59], ["Fairfield Airport", 3, 2.9, 0, 121, 24], ["BW Plus", 3, 3.3, 0, 87, 644],
      ["Westin", 4, 3.6, 0, 145, 35], ["Airport Marriott", 4, 3.9, 0, 207, 53], ["Courtyard Airport", 3, 3.9, 0, 104, 54],
      ["BW Premier Carlingview", 3, 4.1, 0, 103, 6], ["Sandman Airport", 4, 4.2, 0, 153, 8], ["Hyatt Place", 3, 4.3, 0, 107, 118],
      ["Sheraton Airport", 4, 4.4, 0, 174, 13], ["Sandman Mississauga", 4, 4.5, 0, 102, 9], ["Casino (fee)", 4, 4.9, 22.59, 119, 25],
      ["Fairfield Brampton", 3, 5, 0, 131, 21], ["Courtyard Mississauga", 3, 5, 0, 133, 29], ["Residence Inn Mississauga", 3, 5, 0, 197, 3],
      ["Courtyard Brampton", 3, 5.7, 0, 121, 57], ["Radisson West", 3, 6, 0, 104, 5], ["Exec Residency", 3, 6.4, 0, 105, 28],
      ["Fairfield Mississauga", 3, 6.6, 0, 132, 26], ["Residence Inn West", 3, 6.6, 0, 197, 3], ["Monte Carlo Brampton", 3, 7.6, 0, 82, 80],
      ["Old Mill (fee)", 4, 12.5, 13.56, 230, 6], ["Monte Carlo Vaughan", 3, 15.3, 0, 99, 29], ["Residence Inn Southwest", 3, 17.8, 0, 166, 4],
      ["The Annex", 3, 19, 0, 307, 1], ["1 Hotel Toronto (fee)", 5, 19.8, 32.77, 379, 110],
    ];
    const hotels76: EngineHotel[] = HOTELS_76.map(([name, stars, km, fee, price, rooms]) => ({
      hotelCode: name,
      hotelName: name,
      stars,
      distanceKm: km,
      rates: [
        {
          rateKey: `${name}#0`,
          price,
          allotment: rooms,
          adults: 1,
          children: 1,
          fees: fee > 0 ? [{ currency: "CAD", amount: fee }] : [],
        },
      ],
    }));
    const cabins76: Cabins = [
      [TravelClass.FIRST_CLASS, 4],
      [TravelClass.BUSINESS, 10],
      [TravelClass.PREMIUM_ECONOMY, 10],
      [TravelClass.ECONOMY, 26],
    ];
    // Report page 5-6, "Exclude" column (estimate), TBM01A..TBM50A.
    const EXPECTED_76: Array<[string, number]> = [
      ...Array(14).fill(["Sheraton Gateway", 304]),
      ...Array(8).fill(["Sandman Mississauga", 102]),
      ["Westin", 145],
      ["Sandman Mississauga", 102],
      ...Array(26).fill(["Westin", 145]),
    ] as Array<[string, number]>;

    it("matches the report's expected Exclude result on all 50 PNRs, 9,089 USD", async () => {
      // The report's setup: every hotel up to 19.8 km is in range (distance scale 1.8-19.8 km).
      const result = await place({ radiusPreferencesKm: [20, 30, 70] }, hotels76, cabins76);
      const ours = picks(result);
      expect(sum(EXPECTED_76)).toBe(9089);
      expect(ours).toEqual(EXPECTED_76);
      expect(result.summary.roomCostUsd).toBe(9089);
      expect(countBy(ours)).toEqual(countBy(EXPECTED_76));
      expect(result.summary.averageDistanceKm).toBe(3.29);
      expect(result.summary.unallocated).toBe(0);
    });

    it("with a 10 km first ring only two Premium Economy PNRs trade places, at the same cost", async () => {
      // A nearer first ring narrows the distance scale to 1.8-7.6 km: PNR 18 and 23 swap.
      const result = await place({ radiusPreferencesKm: [10, 30, 70] }, hotels76, cabins76);
      const ours = picks(result);
      expect(result.summary.roomCostUsd).toBe(9089);
      expect(countBy(ours)).toEqual(countBy(EXPECTED_76));
      const differing = ours
        .map((pick, index) => (pick[0] === EXPECTED_76[index][0] ? 0 : index + 1))
        .filter(Boolean);
      expect(differing).toEqual([18, 23]);
    });

    it("never puts a PNR in a fee hotel, and the old 5-star single-hotel result is gone", async () => {
      const result = await place({ radiusPreferencesKm: [20, 30, 70] }, hotels76, cabins76);
      const used = Object.keys(countBy(picks(result)));
      expect(used.some((name) => name.includes("(fee)"))).toBe(false);
      expect(used).not.toContain("1 Hotel Toronto (fee)");
      expect(used.length).toBe(3);
    });
  });
});
