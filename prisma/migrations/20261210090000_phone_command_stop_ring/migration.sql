-- A manager stops a "find my phone" ring with an explicit stop_ring command.
ALTER TABLE "public"."phone_commands"
  DROP CONSTRAINT "phone_commands_type_check";

ALTER TABLE "public"."phone_commands"
  ADD CONSTRAINT "phone_commands_type_check"
    CHECK ("command_type" IN ('lock', 'unlock', 'ring', 'stop_ring', 'warning'));
