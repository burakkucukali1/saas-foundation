-- The inbox keeps the type of each message next to its id (docs/adr/0065). Keep this file as it is in
-- every service: the queries of @workspace/messaging rely on it, and its tests run this same file.
--
-- A message's id alone could be taken: a service could publish an event of its own with the id of
-- another service's event, and the consumer would skip the genuine one as a duplicate. The broker
-- ties the type to the service that publishes it, so with the type in the key that no longer works.
--
-- '' marks a message handled before its type was kept: it stays a duplicate whatever its type is.
-- It is also what an instance of the version before writes until it is replaced.
--
-- Takes an exclusive lock while the key is built; a service with a very large inbox stops its
-- instances first. Messages wait in their queues meanwhile.
ALTER TABLE inbox
  -- A type is a routing key, which AMQP limits to 255 bytes.
  ADD COLUMN event_type text NOT NULL DEFAULT '' CHECK (octet_length(event_type) <= 255),
  DROP CONSTRAINT inbox_pkey,
  ADD PRIMARY KEY (tenant_id, consumer, message_id, event_type);
