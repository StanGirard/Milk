-- pg_dump includes object ACLs but not cluster roles. Only recreate Milk's
-- unprivileged roles. The server rotates the private login password at boot.
CREATE TEMP VIEW data_roles AS
SELECT false AS authenticator, r.*
FROM milk.environments e LEFT JOIN pg_roles r ON r.rolname = e.role_name
UNION ALL
SELECT true, r.* FROM pg_roles r WHERE rolname = 'milk_authenticator';

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM data_roles
    WHERE oid IS NULL OR rolcanlogin <> authenticator OR (authenticator AND rolinherit)
       OR rolsuper OR rolcreaterole OR rolcreatedb
       OR rolreplication OR rolbypassrls OR rolconfig IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Missing or unexpected environment role privileges';
  END IF;
END $$;

SELECT format('CREATE ROLE %I %s %s;', rolname,
              CASE WHEN authenticator THEN 'LOGIN' ELSE 'NOLOGIN' END,
              CASE WHEN rolinherit THEN 'INHERIT' ELSE 'NOINHERIT' END)
FROM data_roles ORDER BY rolname;

-- PostgreSQL 16 added independent INHERIT and SET membership flags.
SELECT format('GRANT %I TO %I%s;', granted.rolname, recipient.rolname,
  CASE WHEN current_setting('server_version_num')::int >= 160000
    THEN format(' WITH ADMIN %s, INHERIT %s, SET %s GRANTED BY %I',
                m.admin_option::text, to_jsonb(m)->>'inherit_option', to_jsonb(m)->>'set_option',
                pg_get_userbyid(m.grantor))
    WHEN m.admin_option THEN ' WITH ADMIN OPTION'
    ELSE '' END)
FROM pg_auth_members m
JOIN pg_roles granted ON granted.oid = m.roleid
JOIN pg_roles recipient ON recipient.oid = m.member
WHERE m.roleid IN (SELECT oid FROM data_roles) OR m.member IN (SELECT oid FROM data_roles)
ORDER BY m.admin_option DESC, granted.rolname, recipient.rolname, m.grantor;

-- A restore always has a new database name. Reapply its explicit access policy.
SELECT 'REVOKE ALL ON DATABASE :"DBNAME" FROM PUBLIC;';
SELECT format('GRANT %s ON DATABASE :"DBNAME" TO %s%s;', a.privilege_type,
              CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(a.grantee)) END,
              CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
FROM pg_database d,
     aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
WHERE d.datname = current_database() AND a.grantee <> d.datdba
ORDER BY a.grantee, a.privilege_type;
