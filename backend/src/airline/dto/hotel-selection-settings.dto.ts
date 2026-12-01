import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
} from "class-validator";
import { PayAtPropertyMode } from "../../common/constants/hotel-selection.constants";

/**
 * The airline's hotel selection settings. The request replaces them as a
 * whole: a field that is omitted or null goes back to the platform default.
 */
export class UpdateHotelSelectionSettingsRequestDto {
  @ApiPropertyOptional({
    type: [Number],
    example: [10, 30, 70],
    description:
      "1 to 3 radius preferences in whole km, strictly ascending, at most 70. PNRs move to the next one only when the nearer radius has no eligible rooms.",
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @IsInt({ each: true })
  radiusPreferencesKm?: number[] | null;

  @ApiPropertyOptional({
    example: { first_class: 4, business: 4, premium_economy: 3, economy: 3 },
    description:
      "Minimum hotel stars (1-5) per cabin: first_class, business, premium_economy, economy.",
  })
  @IsOptional()
  @IsObject()
  minStars?: Record<string, number | null> | null;

  @ApiPropertyOptional({
    enum: PayAtPropertyMode,
    example: PayAtPropertyMode.EXCLUDE,
    description:
      "EXCLUDE removes hotels with a pay-at-property fee; AIRLINE_PAYS and PASSENGER_PAYS keep them and score the fee (fees stay in the hotel's currency).",
  })
  @IsOptional()
  @IsEnum(PayAtPropertyMode)
  payAtPropertyMode?: PayAtPropertyMode | null;
}

export class HotelSelectionSettingsResponseDto {
  @ApiProperty({
    description: "What the airline changed; null fields use the platform default.",
    type: Object,
  })
  overrides!: Record<string, unknown>;

  @ApiProperty({
    description: "The settings an allocation run would use: defaults with the overrides applied.",
    type: Object,
  })
  effective!: Record<string, unknown>;
}
