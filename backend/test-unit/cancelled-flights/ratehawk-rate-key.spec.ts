import { describe, expect, it, jest } from "@jest/globals";
import { createLogger, transports } from "winston";
import {
  assignUniqueRateKeys,
  RatehawkProvider,
} from "../../src/cancelled-flights/hotel-providers/ratehawk/ratehawk.provider";

const logger = createLogger({
  transports: [new transports.Console({ silent: true })],
});

const inDays = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** One raw serp/geo rate: a deposit offer for a room at this price. */
const rawRate = (
  price: number,
  allotment: number,
  extra: Record<string, unknown> = {},
) => ({
  room_name: "Traditional Double room (full double bed)",
  meal: "nomeal",
  rg_ext: { class: 3, quality: 2, bedding: 3 },
  allotment,
  payment_options: {
    payment_types: [
      {
        type: "deposit",
        amount: String(price),
        show_amount: String(price),
        currency_code: "USD",
        show_currency_code: "USD",
        tax_data: { taxes: [] },
        cancellation_penalties: { policies: [], free_cancellation_before: null },
      },
    ],
  },
  ...extra,
});

function provider(rawHotels: object[]) {
  const loggerService = { warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() };
  const ratehawk = new RatehawkProvider(loggerService as any) as any;
  ratehawk.keyId = "key";
  ratehawk.apiKey = "secret";
  ratehawk.searchGeo = jest.fn(async () => rawHotels);
  return { ratehawk, loggerService };
}

const search = (ratehawk: any) =>
  ratehawk.searchNearbyHotelsWithOccupancies(
    { iataCode: "YYZ", latitude: 43.68, longitude: -79.62 },
    inDays(5),
    inDays(6),
    [{ adults: 1, children: 1, childrenAges: [6] }],
    "req",
    logger,
    { radius: 10, residency: "AE" },
  );

describe("RateHawk rh2 rate keys: one key per supplier offer", () => {
  it("gives two offers of the same room (117 x 5, 187 x 1) different keys, each with its own price and rooms", async () => {
    const { ratehawk } = provider([
      { id: "westin", hid: 7496856, rates: [rawRate(117, 5), rawRate(187, 1)] },
    ]);

    const [hotel] = await search(ratehawk);

    const [cheap, dear] = hotel.rates;
    expect(cheap.rateKey).not.toBe(dear.rateKey);
    expect(cheap.rateKey.startsWith("rh2.")).toBe(true);
    expect([cheap.netPrice, cheap.allotment]).toEqual([117, 5]);
    expect([dear.netPrice, dear.allotment]).toEqual([187, 1]);
    const decoded = ratehawk.decodeRateKey(cheap.rateKey);
    expect(decoded).toMatchObject({
      version: 2,
      hid: 7496856,
      netPrice: 117,
      currency: "USD",
      paymentType: "deposit",
      freeCancellationBefore: null,
      roomName: "Traditional Double room (full double bed)",
      meal: "nomeal",
    });
    expect(decoded.seq).toBeUndefined();
  });

  it("carries the search's match_hash and book_hash when the supplier sends them", async () => {
    const { ratehawk } = provider([
      {
        id: "westin",
        hid: 7496856,
        rates: [rawRate(117, 5, { match_hash: "m-117", book_hash: "b-117" })],
      },
    ]);

    const [hotel] = await search(ratehawk);

    expect(ratehawk.decodeRateKey(hotel.rates[0].rateKey)).toMatchObject({
      matchHash: "m-117",
      bookHash: "b-117",
    });
  });

  it("keeps rows that would still share a key, numbering them and logging an error", async () => {
    const { ratehawk, loggerService } = provider([
      { id: "westin", hid: 7496856, rates: [rawRate(117, 5), rawRate(117, 3), rawRate(150, 5)] },
    ]);

    const [hotel] = await search(ratehawk);

    const keys = hotel.rates.map((rate: any) => rate.rateKey);
    expect(new Set(keys).size).toBe(3);
    expect(hotel.rates.map((rate: any) => rate.allotment)).toEqual([5, 3, 5]);
    expect(keys.map((key: string) => ratehawk.decodeRateKey(key).seq)).toEqual([1, 2, undefined]);
    expect(loggerService.error).toHaveBeenCalledWith(
      expect.stringContaining("7496856: 2 rate(s) had identical rate keys"),
      expect.anything(),
      undefined,
      { hid: 7496856, collisions: 2 },
    );
  });

  it("gives the same search the same keys every time", async () => {
    const raw = [
      { id: "westin", hid: 7496856, rates: [rawRate(117, 5), rawRate(117, 3), rawRate(187, 1)] },
    ];
    const first = await search(provider(raw).ratehawk);
    const second = await search(provider(raw).ratehawk);

    expect(second[0].rates.map((r: any) => r.rateKey)).toEqual(
      first[0].rates.map((r: any) => r.rateKey),
    );
  });

  it("still decodes old room-only rh1 keys (read only)", () => {
    const { ratehawk } = provider([]);
    const rh1 =
      "rh1." +
      Buffer.from(
        JSON.stringify({
          hid: 7496856,
          checkin: "2026-12-30",
          checkout: "2026-12-31",
          adults: 1,
          childrenAges: [6],
          roomName: "Traditional Double room",
          meal: "nomeal",
          roomGroup: null,
        }),
      ).toString("base64url");

    expect(ratehawk.decodeRateKey(rh1)).toMatchObject({
      version: 1,
      hid: 7496856,
      roomName: "Traditional Double room",
    });
    expect(ratehawk.encodeRateKey(ratehawk.decodeRateKey(rh1)).startsWith("rh2.")).toBe(true);
  });

  it("rejects keys that are not RateHawk keys", () => {
    const { ratehawk } = provider([]);
    expect(() => ratehawk.decodeRateKey("hb.abc")).toThrow("Not a RateHawk rateKey");
  });
});

describe("assignUniqueRateKeys", () => {
  const encode = (key: object) => JSON.stringify(key);
  const base = { hid: 1, checkin: "a", checkout: "b", adults: 1, childrenAges: [6] };

  it("numbers identical rows by price, then supplier order, and leaves unique rows alone", () => {
    const { rateKeys, collisions } = assignUniqueRateKeys(
      [
        { ...base, netPrice: 117 },
        { ...base, netPrice: 150 },
        { ...base, netPrice: 117 },
      ],
      encode,
    );

    expect(collisions).toBe(2);
    expect(rateKeys.map((key) => JSON.parse(key).seq)).toEqual([1, undefined, 2]);
  });
});
