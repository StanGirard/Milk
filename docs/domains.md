# App subdomains and portal moves

Use one HTTPS `PUBLIC_ORIGIN` for sign-in, OAuth callbacks, API calls and
app sessions. An app subdomain is a shortcut. Its root redirects to the
stable portal address, where normal membership checks apply. Anyone who
knows the hostname can see the slug. Choose a non-sensitive slug.

## Connect a subdomain

1. Apply the organization migration. Set `MILK_DOMAINS_ENABLED=true` and
   `MILK_DOMAIN_TARGET=milk.example.org` on the Milk service. Replace the
   target with a public DNS name pointing to your HTTPS ingress. Use the
   bare hostname without a scheme, path, port or final dot. Recreate Milk.
2. Sign in as the app owner in the correct organization. In the portal,
   reserve a subdomain such as `brief.example.org`. The API equivalent is
   `POST /api/apps/brief/domains` with JSON `{"host":"brief.example.org"}`
   using the portal session and matching Origin. The response includes
   the TXT challenge and CNAME target. The canonical, previous and target
   hosts are reserved. Each alias belongs to one app across the installation.
   After 24 hours another app may replace an unverified reservation. It gets
   a new challenge and must prove ownership. Verified aliases do not expire
   by age.
3. Publish these records in your DNS zone. Replace the TXT placeholder with
   the complete challenge returned for this reservation.

   | Name | Type | Value |
   | --- | --- | --- |
   | `brief.example.org` | CNAME | `milk.example.org.` |
   | `_milk.brief.example.org` | TXT | `<challenge>` |

   Keep both visible to DNS resolvers. Disable proxying or CNAME flattening
   for the alias. Check with `dig +short CNAME brief.example.org` and
   `dig +short TXT _milk.brief.example.org`.
4. Configure the exact hostname and certificate on the ingress as below.
   Milk does not need access to your DNS or hosting account.
5. Verify in the portal or send the same JSON to
   `POST /api/apps/brief/domains/verify`. A false `verified` means the
   records could not be confirmed. Check propagation and retry.
   `GET /api/apps/brief/domains` lists the last verification state.
   `curl -sS -D - -o /dev/null https://brief.example.org/` should return
   302 to `https://milk.example.org/apps/brief#`. The empty fragment
   prevents a browser from forwarding a fragment from the original link.

Keep both records in place. Milk checks both again on each alias visit,
subject to DNS caching. A failed lookup denies that visit. A failed explicit
verification clears the verified state and starts a 24-hour repair period.
Further failed attempts do not extend that period. Only GET of the root without query
parameters redirects. Other paths and unknown hosts return 421 except for
the infrastructure health probe. Preserve the incoming Host, keep cookies
host-only and disable caching of redirects at the proxy.

To disconnect, use `DELETE /api/apps/brief/domains` with the same JSON,
then remove the alias DNS records and ingress mapping. A new reservation
gets a fresh challenge.

## Caddy with Compose

Keep the canonical site in the repository Caddyfile. Add a separate
site for each approved hostname in your deployment copy.

```caddyfile
brief.example.org {
    reverse_proxy milk:{$PORT}
}
```

Point the target at this server and allow public traffic on ports 80 and
443. Run `docker compose --profile https up -d --force-recreate caddy`.
Caddy obtains and renews certificates for the configured names. Keep the
Caddy data volume. Avoid wildcard host routing and unrestricted on-demand
certificate issuance. Check the Caddy logs for issuance errors.

For Railway, attach each exact custom domain to the Milk service on its
HTTP port. Complete the provider's DNS verification and wait for TLS.
The provider's required CNAME must match the configured target. If your
hostnames need different targets, use a common ingress such as Caddy.

## Move the portal

Keep control of the old hostname, its DNS records and its TLS certificate.
Route both exact names to the same service. For Caddy, add the old hostname
as an explicit site like the alias above. Set the new `PUBLIC_ORIGIN` and
`MILK_PREVIOUS_ORIGIN=https://old.example.org` without trailing slashes.
Update the Google callback and any CNAME targets affected by the move.
Recreate Milk and the ingress. Keep the database and `MILK_SECRET` unchanged.

Test the old homepage and an existing `/apps/<slug>` bookmark. Only simple
GETs for the homepage, login, registration, members, tokens, connections,
app and studio pages redirect. Requests with query strings or Authorization,
invitation links, previews and API requests are rejected. Users sign in
again on the new origin. Issue new invitation links and update CLI clients.
Unset `MILK_PREVIOUS_ORIGIN` and remove the old site when migration ends.
