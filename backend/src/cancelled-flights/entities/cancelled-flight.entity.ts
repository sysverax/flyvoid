import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { AirlineEntity } from "../../airline/entities/airline.entity";
import { AirportEntity } from "../../airline/entities/airport.entity";
import { BookingEntity } from "./booking.entity";
import { CancellationReason, FlightStatus } from "./enums";

@Entity("cancelled_flights")
export class CancelledFlightEntity {
  @PrimaryGeneratedColumn({ type: "integer" })
  id!: number;

  @Column({ name: "flight_number", type: "varchar", length: 20 })
  flightNumber!: string;

  @Column({ name: "airline_id", type: "integer" })
  airlineId!: number;

  @Column({ name: "departure_airport_id", type: "integer" })
  departureAirportId!: number;

  @Column({ name: "arrival_airport_id", type: "integer" })
  arrivalAirportId!: number;

  @Column({ name: "cancellation_date", type: "date" })
  cancellationDate!: string;

  /** Hotel stay at the departure airport: calendar dates (YYYY-MM-DD), check-out exclusive. */
  @Column({ name: "check_in_date", type: "date" })
  checkInDate!: string;

  @Column({ name: "check_out_date", type: "date" })
  checkOutDate!: string;

  @Column({
    name: "cancellation_reason",
    type: "varchar",
    length: 50,
    nullable: true,
  })
  cancellationReason?: CancellationReason | null;

  @Column({ name: "cancellation_reason_text", type: "text", nullable: true })
  cancellationReasonText?: string | null;

  @Column({
    name: "status",
    type: "varchar",
    length: 20,
    default: FlightStatus.DRAFT,
  })
  status!: FlightStatus;

  // After passengers' booking is confirmed booking details are immutable, so we store the total bookings, total adults, and total children at the time of confirmation
  @Column({ name: "total_booking", type: "integer", default: 0 })
  totalBooking?: number;

  @Column({
    name: "total_adults",
    type: "integer",
    default: 0,
  })
  totalAdults?: number;

  @Column({
    name: "total_children",
    type: "integer",
    default: 0,
  })
  totalChildren?: number;

  // After published data is immutable, so we store the total cost of hotel allocations at the time of publishing
  @Column({
    name: "allocated_bookings",
    type: "integer",
    default: 0,
  })
  allocatedBookings?: number;

  @Column({
    name: "failed_bookings",
    type: "integer",
    default: 0,
  })
  failedBookings?: number;

  @Column({
    name: "total_hotel_rooms",
    type: "integer",
    default: 0,
  })
  totalHotelRooms?: number;

  @Column({
    name: "total_actual_price",
    type: "decimal",
    precision: 10,
    scale: 2,
    default: 0,
  })
  totalActualPrice?: number;

  @Column({
    name: "total_buying_price",
    type: "decimal",
    precision: 10,
    scale: 2,
    default: 0,
  })
  totalBuyingPrice?: number;

  @Column({
    name: "total_selling_price",
    type: "decimal",
    precision: 10,
    scale: 2,
    default: 0,
  })
  totalSellingPrice?: number;

  @Column({
    name: "total_discounts",
    type: "decimal",
    precision: 10,
    scale: 2,
    default: 0,
  })
  totalDiscounts?: number;

  @Column({
    name: "total_hotel_taxes",
    type: "decimal",
    precision: 10,
    scale: 2,
    default: 0,
  })
  totalHotelTaxes?: number;

  @Column({
    name: "platform_fee_percentage",
    type: "decimal",
    precision: 5,
    scale: 2,
    default: 0,
  })
  platformFeePercentage?: number;

  /**
   * When platformFeePercentage was frozen for this cancellation (its first
   * allocation run). Null: not frozen yet, the airline's current fee applies.
   */
  @Column({
    name: "platform_fee_locked_at",
    type: "timestamptz",
    nullable: true,
  })
  platformFeeLockedAt?: Date | null;

  /**
   * The hotel selection settings this cancellation's allocation runs use
   * (radius preferences, minimum stars, pay-at-property mode), frozen at its first run
   * so retries behave like the first run. Null: not frozen yet.
   */
  @Column({ name: "allocation_config", type: "jsonb", nullable: true })
  allocationConfig?: Record<string, unknown> | null;

  @Column({
    name: "total_platform_fee",
    type: "decimal",
    precision: 10,
    scale: 2,
    default: 0,
  })
  totalPlatformFee?: number;

  @Column({
    name: "total_price",
    type: "decimal",
    precision: 10,
    scale: 2,
    default: 0,
  })
  totalPrice?: number;

  @Column({
    name: "total_earnings",
    type: "decimal",
    precision: 10,
    scale: 2,
    default: 0,
  })
  totalEarnings?: number;

  @Column({
    name: "hotel_allocation_run_id",
    type: "varchar",
    length: 64,
    nullable: true,
  })
  hotelAllocationRunId?: string | null;

  /**
   * User-started allocation runs (first run + one retry) that sent at least
   * one booking to the supplier; startup-resumed runs are excluded.
   */
  @Column({ name: "hotel_allocation_runs", type: "integer", default: 0 })
  hotelAllocationRuns!: number;

  @Column({ name: "hotel_allocation_error", type: "text", nullable: true })
  hotelAllocationError?: string | null;

  @ManyToOne(() => AirlineEntity, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "airline_id" })
  airline!: AirlineEntity;

  @ManyToOne(() => AirportEntity, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "departure_airport_id" })
  departureAirport!: AirportEntity;

  @ManyToOne(() => AirportEntity, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "arrival_airport_id" })
  arrivalAirport!: AirportEntity;

  @OneToMany(() => BookingEntity, (booking) => booking.cancelledFlight)
  bookings!: BookingEntity[];

  @CreateDateColumn({ name: "created_at" })
  createdAt!: Date;

  @UpdateDateColumn({ name: "updated_at" })
  updatedAt!: Date;
}
