-- The operator's lookup of tenants (docs/adr/0038): with app.operator on, the app role reads every
-- tenant, in any status, and nothing else: memberships, invitations and the outbox keep their
-- tenant policies. Only the operator directory sets it (src/infrastructure/postgres-operator-
-- directory.ts), behind the operator-only HTTP operations, and each tenant it shows is recorded
-- in that tenant's outbox before the answer.
CREATE POLICY tenants_operator_lookup ON tenants FOR SELECT
  USING (current_setting('app.operator', true) = 'on');
