import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from "typeorm";
import { RateReplacementReason } from "../hotel-providers/hotel-provider.interface";

/**
 * A planned supplier offer that could not be booked as planned: re-matched
 * within the allowed price increase, or refused. See migration 20261202.
 */
@Entity("hotel_rate_replacements")
@Index("idx_hotel_rate_replacements_flight", ["cancelledFlightId"])
@Index("idx_hotel_rate_replacements_booking", ["bookingId"])
export class HotelRateReplacementEntity {
  @PrimaryGeneratedColumn({ type: "integer" })
  id!: number;

  @Column({ name: "cancelled_flight_id", type: "integer" })
  cancelledFlightId!: number;

  @Column({ name: "booking_id", type: "integer" })
  bookingId!: number;

  @Column({ name: "pnr", type: "varchar", length: 20 })
  pnr!: string;

  @Column({ name: "hotel_booking_id", type: "integer", nullable: true })
  hotelBookingId?: number | null;

  @Column({ name: "hotel_code", type: "varchar", length: 50, nullable: true })
  hotelCode?: string | null;

  @Column({ name: "planned_rate_key", type: "text" })
  plannedRateKey!: string;

  @Column({
    name: "planned_price",
    type: "numeric",
    precision: 12,
    scale: 2,
    nullable: true,
  })
  plannedPrice?: number | null;

  @Column({ name: "booked_rate_key", type: "text", nullable: true })
  bookedRateKey?: string | null;

  @Column({
    name: "booked_price",
    type: "numeric",
    precision: 12,
    scale: 2,
    nullable: true,
  })
  bookedPrice?: number | null;

  @Column({ name: "currency", type: "varchar", length: 10, nullable: true })
  currency?: string | null;

  @Column({ name: "matched_by", type: "varchar", length: 50 })
  matchedBy!: string;

  @Column({ name: "reason", type: "varchar", length: 50 })
  reason!: RateReplacementReason;

  @CreateDateColumn({ name: "created_at" })
  createdAt!: Date;
}
