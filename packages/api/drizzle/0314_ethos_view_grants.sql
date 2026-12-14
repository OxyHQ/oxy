-- oxy:deploy-phase=pre
-- Give each `reputation_*` compatibility view (0305) the privileges its table
-- grants. A grant follows a renamed table, not the view left under its former
-- name, so a login that was granted the ledger by name (the CrowdSource
-- cutover's read-only reader) reads `ethos_*` but no longer `reputation_*`.
--
-- Copied from the catalogue, so it grants exactly what is already held and does
-- nothing where no other role holds anything (a developer's database).
DO $$
DECLARE
  pair text[];
  held record;
BEGIN
  FOREACH pair SLICE 1 IN ARRAY ARRAY[
    ['ethos_balances', 'reputation_balances'],
    ['ethos_transactions', 'reputation_transactions'],
    ['ethos_reviewing_reliability', 'reputation_reviewing_reliability'],
    ['reporter_ethos_profiles', 'reporter_reputation_profiles'],
    ['reviewer_ethos_profiles', 'reviewer_reputation_profiles']
  ] LOOP
    FOR held IN
      SELECT acl.grantee, acl.privilege_type
      FROM pg_class AS relation
      CROSS JOIN LATERAL aclexplode(relation.relacl) AS acl
      WHERE relation.oid = format('public.%I', pair[1])::regclass
        AND acl.grantee <> relation.relowner
        -- MAINTAIN (PostgreSQL 17) does not exist on a view.
        AND acl.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')
    LOOP
      EXECUTE format(
        'GRANT %s ON public.%I TO %s',
        held.privilege_type,
        pair[2],
        CASE WHEN held.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(held.grantee)) END
      );
    END LOOP;
  END LOOP;
END $$;
