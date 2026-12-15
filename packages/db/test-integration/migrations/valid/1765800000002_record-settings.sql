-- Records the session settings the migration ran with (checked by db.test.ts).
CREATE TABLE migration_settings AS
  SELECT current_setting('lock_timeout') AS lock_timeout,
         current_setting('statement_timeout') AS statement_timeout,
         current_setting('search_path') AS search_path,
         current_setting('standard_conforming_strings') AS standard_conforming_strings;
