import { BadRequestException, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { TravelClass } from "../../cancelled-flights/entities/enums";
import {
  HotelSelectionConfig,
  HotelSelectionConfigError,
  HotelSelectionOverrides,
  resolveHotelSelectionConfig,
} from "../../cancelled-flights/hotel-selection/config";
import {
  HotelSelectionSettingsResponseDto,
  UpdateHotelSelectionSettingsRequestDto,
} from "../dto/hotel-selection-settings.dto";
import { overridesFromRow } from "../../cancelled-flights/hotel-selection/settings-row";
import { AirlineHotelSelectionSettingsEntity } from "../entities/airline-hotel-selection-settings.entity";

const CABIN_KEYS = Object.values(TravelClass) as string[];

@Injectable()
export class HotelSelectionSettingsService {
  constructor(
    @InjectRepository(AirlineHotelSelectionSettingsEntity)
    private readonly repository: Repository<AirlineHotelSelectionSettingsEntity>,
  ) {}

  /** The airline's overrides and the settings a run would use. */
  async get(airlineId: number): Promise<HotelSelectionSettingsResponseDto> {
    const overrides = await this.loadOverrides(airlineId);
    return this.toResponse(overrides);
  }

  /** Replaces the airline's settings; rejects settings that do not validate. */
  async update(
    airlineId: number,
    dto: UpdateHotelSelectionSettingsRequestDto,
  ): Promise<HotelSelectionSettingsResponseDto> {
    const overrides = this.overridesFromDto(dto);
    this.validate(overrides);

    const existing = await this.repository.findOne({ where: { airlineId } });
    const row = existing ?? this.repository.create({ airlineId });
    Object.assign(row, this.columnsFromOverrides(overrides));
    await this.repository.save(row);
    return this.toResponse(overrides);
  }

  /** The merged, validated settings for an allocation run of this airline. */
  async resolveConfig(airlineId: number): Promise<HotelSelectionConfig> {
    return resolveHotelSelectionConfig(await this.loadOverrides(airlineId));
  }

  private async loadOverrides(airlineId: number): Promise<HotelSelectionOverrides> {
    const row = await this.repository.findOne({ where: { airlineId } });
    return row ? overridesFromRow(row) : {};
  }

  private validate(overrides: HotelSelectionOverrides): void {
    try {
      resolveHotelSelectionConfig(overrides);
    } catch (error) {
      if (error instanceof HotelSelectionConfigError) {
        throw new BadRequestException(error.errors.join("; "));
      }
      throw error;
    }
  }

  private toResponse(
    overrides: HotelSelectionOverrides,
  ): HotelSelectionSettingsResponseDto {
    return {
      overrides: { ...overrides },
      effective: { ...resolveHotelSelectionConfig(overrides) },
    };
  }

  private overridesFromDto(
    dto: UpdateHotelSelectionSettingsRequestDto,
  ): HotelSelectionOverrides {
    const unknown = Object.keys(dto.minStars ?? {}).filter(
      (key) => !CABIN_KEYS.includes(key),
    );
    if (unknown.length > 0) {
      throw new BadRequestException(
        unknown
          .map(
            (key) =>
              `minStars.${key} is not a known cabin (use ${CABIN_KEYS.join(", ")})`,
          )
          .join("; "),
      );
    }
    return {
      radiusPreferencesKm: dto.radiusPreferencesKm ?? null,
      minStars: (dto.minStars as HotelSelectionOverrides["minStars"]) ?? null,
      payAtPropertyMode: dto.payAtPropertyMode ?? null,
    };
  }

  private columnsFromOverrides(overrides: HotelSelectionOverrides) {
    return {
      radiusPreferencesKm: overrides.radiusPreferencesKm ?? null,
      minStarsFirstClass: overrides.minStars?.[TravelClass.FIRST_CLASS] ?? null,
      minStarsBusiness: overrides.minStars?.[TravelClass.BUSINESS] ?? null,
      minStarsPremiumEconomy: overrides.minStars?.[TravelClass.PREMIUM_ECONOMY] ?? null,
      minStarsEconomy: overrides.minStars?.[TravelClass.ECONOMY] ?? null,
      payAtPropertyMode: overrides.payAtPropertyMode ?? null,
    };
  }
}
