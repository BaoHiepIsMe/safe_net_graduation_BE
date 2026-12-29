ALTER TABLE public.cameras
  ADD COLUMN floor_zones integer[] NOT NULL DEFAULT '{}',
  ADD COLUMN floor_config_id uuid,
  ADD CONSTRAINT camera_floor_zones_valid CHECK (
    cardinality(floor_zones) IN (0, 4, 8, 12, 16, 20)
    AND 0 <= ALL(floor_zones) AND 10000 >= ALL(floor_zones)
    AND (cardinality(floor_zones) = 0) = (floor_config_id IS NULL)
  );
