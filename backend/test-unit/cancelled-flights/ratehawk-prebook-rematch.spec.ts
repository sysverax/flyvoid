import { describe, expect, it, jest } from "@jest/globals";
import { config } from "../../src/config/config";
import { RateReplacementRejectedError } from "../../src/cancelled-flights/hotel-providers/hotel-provider.interface";
import { RatehawkProvider } from "../../src/cancelled-flights/hotel-providers/ratehawk/ratehawk.provider";

// Booking-time re-matching of an rh2 key. RateHawk is fully mocked: nothing
// is searched, prebooked or booked for real.

const ROOM = "Traditional Double room (full double bed)";
const RG = { class: 3, quality: 2, bedding: 3 };

/** A raw hotelpage / prebook rate. */
const hpRate = (
  price: number,
  bookHash: string,
  extra: Record<string, unknown> = {},
) => ({
  room_name: ROOM,
  meal: "nomeal",
  rg_ext: RG,
  book_hash: bookHash,
  payment_options: {
    payment_types: [
      {
        type: "deposit",
        amount: String(price),
        currency_code: "USD",
        show_currency_code: "USD",
        tax_data: { taxes: [] },
        cancellation_penalties: { policies: [], free_cancellation_before: null },
      },
    ],
  },
  ...extra,
});

/**
 * A provider whose hotelpage returns these rates; prebook returns the rate
 * whose book_hash was sent, at `prebookPrice` when given.
 */
function provider(hotelpageRates: any[], prebookPrice?: number) {
  const loggerService = { warn: jest.fn(), info: jest.fn(), debug: jest.fn(), error: jest.fn() };
  const ratehawk = new RatehawkProvider(loggerService as any) as any;
  ratehawk.keyId = "key";
  ratehawk.apiKey = "secret";
  ratehawk.call = jest.fn(async (endpoint: string, body: any) => {
    if (endpoint === "search/hp/") {
      return { hotels: [{ id: "the_westin_toronto_airport", rates: hotelpageRates }] };
    }
    if (endpoint === "hotel/prebook/") {
      const picked = hotelpageRates.find((rate) => rate.book_hash === body.hash);
      const rate = prebookPrice === undefined ? picked : hpRate(prebookPrice, picked.book_hash);
      return { hotels: [{ rates: [rate] }], changes: { price_changed: prebookPrice !== undefined } };
    }
    throw new Error(`unexpected call ${endpoint}`);
  });
  return ratehawk;
}

/** The rh2 key the search gave the planned offer. */
const plannedKey = (ratehawk: any, price: number, extra: Record<string, unknown> = {}) =>
  ratehawk.encodeRateKey({
    hid: 7496856,
    checkin: "2026-12-30",
    checkout: "2026-12-31",
    adults: 1,
    childrenAges: [6],
    roomName: ROOM,
    meal: "nomeal",
    roomGroup: JSON.stringify(Object.entries(RG).sort(([a], [b]) => a.localeCompare(b))),
    netPrice: price,
    currency: "USD",
    paymentType: "deposit",
    freeCancellationBefore: null,
    matchHash: null,
    bookHash: null,
    ...extra,
  });

const prebookedHash = (ratehawk: any) =>
  ratehawk.call.mock.calls.find(([endpoint]: [string]) => endpoint === "hotel/prebook/")[1].hash;

describe("booking an rh2 key: the planned offer, or a replacement within the allowed increase", () => {
  it("defaults to at most 5% above the planned price", () => {
    expect(config.hotelBooking.rateRematchMaxIncreasePct).toBe(5);
  });

  it("books the planned offer itself by match_hash when the search gave one", async () => {
    const ratehawk = provider([
      hpRate(110, "hp-cheaper-other-offer", { match_hash: "m-other" }),
      hpRate(117, "hp-planned", { match_hash: "m-planned" }),
    ]);

    const check = await ratehawk.checkRate(
      plannedKey(ratehawk, 117, { matchHash: "m-planned" }),
      "req",
    );

    expect(prebookedHash(ratehawk)).toBe("hp-planned");
    expect(check.netPrice).toBe(117);
    expect(check.replacement).toBeUndefined();
  });

  it("without hashes, books the offer with the same room, meal, payment, cancellation and price", async () => {
    const ratehawk = provider([hpRate(117, "hp-117"), hpRate(187, "hp-187")]);

    const check = await ratehawk.checkRate(plannedKey(ratehawk, 187), "req");

    // Not the cheaper 117 offer of the same room: the planned 187 one.
    expect(prebookedHash(ratehawk)).toBe("hp-187");
    expect(check.netPrice).toBe(187);
    expect(check.replacement).toBeUndefined();
  });

  it("accepts a re-matched rate of the same room at +4% and reports the replacement", async () => {
    const ratehawk = provider([hpRate(121.68, "hp-new")]);
    const key = plannedKey(ratehawk, 117);

    const check = await ratehawk.checkRate(key, "req");

    expect(check.netPrice).toBe(121.68);
    expect(check.replacement).toMatchObject({
      plannedRateKey: key,
      plannedPrice: 117,
      bookedPrice: 121.68,
      matchedBy: "room_group_and_meal",
      reason: "rematched_within_tolerance",
    });
    expect(check.replacement.bookedRateKey.startsWith("rh2.")).toBe(true);
  });

  it("refuses a re-matched rate at +6%, without prebooking it", async () => {
    const ratehawk = provider([hpRate(124.02, "hp-new")]);

    const error = await ratehawk
      .checkRate(plannedKey(ratehawk, 117), "req")
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RateReplacementRejectedError);
    expect(error.replacement).toMatchObject({
      plannedPrice: 117,
      bookedRateKey: null,
      bookedPrice: 124.02,
      reason: "above_tolerance",
    });
    expect(ratehawk.call).not.toHaveBeenCalledWith("hotel/prebook/", expect.anything(), expect.anything());
  });

  it("refuses when prebook re-prices the planned offer above the allowed increase", async () => {
    const ratehawk = provider([hpRate(117, "hp-117")], 130);

    const error = await ratehawk
      .checkRate(plannedKey(ratehawk, 117), "req")
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RateReplacementRejectedError);
    expect(error.replacement).toMatchObject({ reason: "above_tolerance", bookedPrice: 130 });
  });

  it("reports a prebook re-price within the allowed increase as a replacement", async () => {
    const ratehawk = provider([hpRate(117, "hp-117")], 120);

    const check = await ratehawk.checkRate(plannedKey(ratehawk, 117), "req");

    expect(check.netPrice).toBe(120);
    expect(check.replacement).toMatchObject({
      plannedPrice: 117,
      bookedPrice: 120,
      reason: "rematched_within_tolerance",
    });
  });

  it("refuses as offer gone when the hotel has no rate for that room and meal", async () => {
    const ratehawk = provider([hpRate(90, "hp-other-room", { room_name: "Suite", rg_ext: { class: 9 } })]);

    const error = await ratehawk
      .checkRate(plannedKey(ratehawk, 117), "req")
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RateReplacementRejectedError);
    expect(error.replacement).toMatchObject({ reason: "offer_gone", matchedBy: "none" });
  });

  it("keeps the old matching for rh1 keys (same room group and meal, cheapest first)", async () => {
    const ratehawk = provider([hpRate(187, "hp-187"), hpRate(117, "hp-117")]);
    const rh1 =
      "rh1." +
      Buffer.from(
        JSON.stringify({
          hid: 7496856,
          checkin: "2026-12-30",
          checkout: "2026-12-31",
          adults: 1,
          childrenAges: [6],
          roomName: ROOM,
          meal: "nomeal",
          roomGroup: JSON.stringify(Object.entries(RG).sort(([a], [b]) => a.localeCompare(b))),
        }),
      ).toString("base64url");

    const check = await ratehawk.checkRate(rh1, "req");

    expect(prebookedHash(ratehawk)).toBe("hp-117");
    expect(check.replacement).toBeUndefined();
  });
});
