-- Per-airline hotel selection settings, set by the admin when the airline is
-- invited: radius preferences, minimum stars per cabin and the pay-at-property
-- mode. A NULL column means "use the platform default"
-- (src/common/constants/hotel-selection.constants.ts), so a row only holds what
-- the airline changed. Weights, situation adjustments and the other settings of
-- the algorithm are platform-wide and are not stored here.

CREATE TABLE IF NOT EXISTS public.airline_hotel_selection_settings (
  id serial PRIMARY KEY,
  airline_id integer NOT NULL UNIQUE
    REFERENCES public.airlines (id) ON DELETE CASCADE,

  -- Up to 3 whole kilometres, strictly ascending, at most 70.
  radius_preferences_km integer[],

  -- Minimum hotel stars per cabin (1-5).
  min_stars_first_class smallint,
  min_stars_business smallint,
  min_stars_premium_economy smallint,
  min_stars_economy smallint,

  -- EXCLUDE | AIRLINE_PAYS | PASSENGER_PAYS
  pay_at_property_mode varchar(20),

  created_at timestamp without time zone NOT NULL DEFAULT now(),
  updated_at timestamp without time zone NOT NULL DEFAULT now(),

  CONSTRAINT chk_hotel_selection_pay_at_property_mode CHECK (
    pay_at_property_mode IS NULL
    OR pay_at_property_mode IN ('EXCLUDE', 'AIRLINE_PAYS', 'PASSENGER_PAYS')
  ),
  CONSTRAINT chk_hotel_selection_min_stars CHECK (
    (min_stars_first_class IS NULL OR min_stars_first_class BETWEEN 1 AND 5)
    AND (min_stars_business IS NULL OR min_stars_business BETWEEN 1 AND 5)
    AND (min_stars_premium_economy IS NULL OR min_stars_premium_economy BETWEEN 1 AND 5)
    AND (min_stars_economy IS NULL OR min_stars_economy BETWEEN 1 AND 5)
  )
);

-- The settings an allocation run used, frozen when the run is first claimed so
-- retries and recovery passes behave like the first run. NULL: not frozen yet.
ALTER TABLE public.cancelled_flights
  ADD COLUMN IF NOT EXISTS allocation_config jsonb;
