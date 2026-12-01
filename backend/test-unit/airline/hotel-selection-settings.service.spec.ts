import { describe, expect, it } from "@jest/globals";
import { BadRequestException } from "@nestjs/common";
import { HotelSelectionSettingsService } from "../../src/airline/services/hotel-selection-settings.service";
import { PayAtPropertyMode } from "../../src/common/constants/hotel-selection.constants";

/** In-memory stand-in for the settings repository. */
function fakeRepository() {
  const rows = new Map<number, any>();
  return {
    rows,
    findOne: async ({ where }: any) => rows.get(where.airlineId) ?? null,
    create: (partial: any) => ({ ...partial }),
    save: async (row: any) => {
      rows.set(row.airlineId, { ...row });
      return row;
    },
  };
}

const setup = () => {
  const repository = fakeRepository();
  const service = new HotelSelectionSettingsService(repository as any);
  return { repository, service };
};

describe("HotelSelectionSettingsService", () => {
  it("returns the platform defaults for an airline without settings", async () => {
    const { service } = setup();
    const result = await service.get(7);
    expect(result.overrides).toEqual({});
    expect(result.effective).toMatchObject({
      radiusPreferencesKm: [10, 30, 70],
      payAtPropertyMode: PayAtPropertyMode.EXCLUDE,
      minStars: { first_class: 4, business: 4, premium_economy: 3, economy: 3 },
    });
  });

  it("saves the settings and returns them with the effective settings", async () => {
    const { service, repository } = setup();
    const result = await service.update(7, {
      radiusPreferencesKm: [5, 20],
      minStars: { economy: 2, first_class: 5 },
      payAtPropertyMode: PayAtPropertyMode.PASSENGER_PAYS,
    });
    expect(result.effective).toMatchObject({
      radiusPreferencesKm: [5, 20],
      payAtPropertyMode: PayAtPropertyMode.PASSENGER_PAYS,
      minStars: { first_class: 5, business: 4, premium_economy: 3, economy: 2 },
    });
    expect(repository.rows.get(7)).toMatchObject({
      radiusPreferencesKm: [5, 20],
      minStarsEconomy: 2,
      minStarsFirstClass: 5,
      minStarsBusiness: null,
      payAtPropertyMode: "PASSENGER_PAYS",
    });
    expect((await service.get(7)).overrides).toMatchObject({
      radiusPreferencesKm: [5, 20],
      minStars: { economy: 2, first_class: 5, business: null, premium_economy: null },
    });
  });

  it("resets a field to the default when it is omitted from the next update", async () => {
    const { service } = setup();
    await service.update(7, {
      radiusPreferencesKm: [5, 20],
      payAtPropertyMode: PayAtPropertyMode.AIRLINE_PAYS,
    });
    const result = await service.update(7, { payAtPropertyMode: PayAtPropertyMode.AIRLINE_PAYS });
    expect(result.effective).toMatchObject({
      radiusPreferencesKm: [10, 30, 70],
      payAtPropertyMode: PayAtPropertyMode.AIRLINE_PAYS,
    });
  });

  it("keeps each airline's settings apart", async () => {
    const { service } = setup();
    await service.update(1, { radiusPreferencesKm: [5] });
    expect((await service.resolveConfig(1)).radiusPreferencesKm).toEqual([5]);
    expect((await service.resolveConfig(2)).radiusPreferencesKm).toEqual([10, 30, 70]);
  });

  it.each([
    ["not ascending", { radiusPreferencesKm: [30, 10] }],
    ["above 70 km", { radiusPreferencesKm: [10, 80] }],
    ["stars out of range", { minStars: { economy: 6 } }],
  ])("rejects settings with %s and saves nothing", async (_name, dto) => {
    const { service, repository } = setup();
    await expect(service.update(7, dto as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(repository.rows.size).toBe(0);
  });

  it("rejects an unknown cabin", async () => {
    const { service, repository } = setup();
    await expect(service.update(7, { minStars: { luxury: 5 } })).rejects.toThrow(/luxury/);
    expect(repository.rows.size).toBe(0);
  });
});
