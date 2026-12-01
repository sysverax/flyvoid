import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { PayAtPropertyMode } from "../../common/constants/hotel-selection.constants";
import { AirlineEntity } from "./airline.entity";

/**
 * An airline's hotel selection settings (radius preferences, minimum stars per
 * cabin, pay-at-property mode). A null column means the platform default
 * (hotel-selection.constants.ts) applies.
 */
@Entity("airline_hotel_selection_settings")
export class AirlineHotelSelectionSettingsEntity {
  @PrimaryGeneratedColumn({ type: "integer" })
  id!: number;

  @Column({ name: "airline_id", type: "integer", unique: true })
  airlineId!: number;

  @OneToOne(() => AirlineEntity, { onDelete: "CASCADE" })
  @JoinColumn({ name: "airline_id" })
  airline!: AirlineEntity;

  @Column({ name: "radius_preferences_km", type: "int", array: true, nullable: true })
  radiusPreferencesKm!: number[] | null;

  @Column({ name: "min_stars_first_class", type: "smallint", nullable: true })
  minStarsFirstClass!: number | null;

  @Column({ name: "min_stars_business", type: "smallint", nullable: true })
  minStarsBusiness!: number | null;

  @Column({ name: "min_stars_premium_economy", type: "smallint", nullable: true })
  minStarsPremiumEconomy!: number | null;

  @Column({ name: "min_stars_economy", type: "smallint", nullable: true })
  minStarsEconomy!: number | null;

  @Column({ name: "pay_at_property_mode", type: "varchar", length: 20, nullable: true })
  payAtPropertyMode!: PayAtPropertyMode | null;

  @CreateDateColumn({ name: "created_at" })
  createdAt!: Date;

  @UpdateDateColumn({ name: "updated_at" })
  updatedAt!: Date;
}
