-- Rate replacements at booking time: the planned supplier offer (rate key and
-- price from the allocation plan) could not be booked as planned. One row per
-- event: a re-matched rate of the same room accepted within
-- RATE_REMATCH_MAX_INCREASE_PCT, or refused (above that limit, or the offer is
-- gone and the hotel has no other rate for the room). Refused rows have no
-- booked rate key; the booking loop then tries the next candidate hotel.

CREATE TABLE IF NOT EXISTS public.hotel_rate_replacements (
  id serial PRIMARY KEY,
  cancelled_flight_id integer NOT NULL
    REFERENCES public.cancelled_flights (id) ON DELETE CASCADE,
  booking_id integer NOT NULL
    REFERENCES public.cancelled_flight_bookings (id) ON DELETE CASCADE,
  pnr varchar(20) NOT NULL,
  -- The booking attempt (hotel_bookings.id) the replacement belongs to.
  hotel_booking_id integer,
  hotel_code varchar(50),

  planned_rate_key text NOT NULL,
  planned_price numeric(12, 2),
  -- NULL when the replacement was refused.
  booked_rate_key text,
  booked_price numeric(12, 2),
  currency varchar(10),

  -- How the offer was found on the hotelpage, e.g. room_group_and_meal, none.
  matched_by varchar(50) NOT NULL,
  -- rematched_within_tolerance | above_tolerance | offer_gone
  reason varchar(50) NOT NULL,

  created_at timestamp without time zone NOT NULL DEFAULT now(),

  CONSTRAINT chk_hotel_rate_replacements_reason CHECK (
    reason IN ('rematched_within_tolerance', 'above_tolerance', 'offer_gone')
  )
);

CREATE INDEX IF NOT EXISTS idx_hotel_rate_replacements_flight
  ON public.hotel_rate_replacements (cancelled_flight_id);
CREATE INDEX IF NOT EXISTS idx_hotel_rate_replacements_booking
  ON public.hotel_rate_replacements (booking_id);
