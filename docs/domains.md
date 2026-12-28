# App subdomains and portal moves

Use one HTTPS `PUBLIC_ORIGIN` for sign-in, OAuth callbacks, API calls and
app sessions. An app subdomain is a shortcut. Its root redirects to the
stable portal address, where normal membership checks apply. Anyone who
knows the hostname can see the slug. Choose a non-sensitive slug.

## Give every app an address

Control a dedicated DNS suffix such as `apps.example.org`. Route
`*.apps.example.org` to the Milk service and arrange a wildcard certificate
at the ingress. Test HTTPS before advertising the suffix. Set
`MILK_DOMAINS_ENABLED=true` and `MILK_APP_DOMAIN=apps.example.org`.
With an HTTPS portal, Studio now displays `https://brief.apps.example.org`
for the slug `brief`. These hosts use only the operator-controlled suffix
and do not need individual reservations. Every valid slug redirects in the
same way, including an unknown one. Only the canonical portal authorizes
the user and loads the app.

Set `MILK_DOMAIN_TARGET` as well to allow additional customer-owned hostnames.
Leaving it empty limits the instance to managed app addresses. Existing
custom reservations that no longer have a route appear as inactive.
Owners can still delete them in Studio to release the hostnames.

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
The provider's required CNAME must match the configured target. For host-specific CNAME destinations, set
`MILK_DOMAIN_TARGETS='{"brief.example.org":"assigned.edge.example.org"}'`.
Use the exact hostname and target supplied by your ingress. Keep a default
`MILK_DOMAIN_TARGET` for other aliases. Recreate Milk to show the new
target in Studio. Keep the provider verification records and Milk TXT
proof together. See [Railway custom and wildcard domains](https://docs.railway.com/networking/domains/working-with-domains).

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

## Connect a zone once per organization

An administrator opens **Connexions → Gérer les domaines** before creating
the first app, or uses **Studio → Domaines** in an app they own.
Enter a root such as
`example.org` or a dedicated suffix such as `tools.example.org`. Prefer
a dedicated suffix. A wildcard at the apex routes every otherwise unmatched
name, including names outside Milk.

1. Attach `*.tools.example.org` to the ingress with a wildcard HTTPS certificate.
   On Railway publish the additional verification TXT and certificate CNAME
   shown for the wildcard. For a provider-specific edge destination set
   `MILK_DOMAIN_TARGETS='{"*.tools.example.org":"assigned.edge.example.org"}'`.
   An exact override takes precedence. Keep MILK_DOMAIN_TARGET as a default.
2. Copy the ownership TXT at `_milk-zone.tools.example.org` and the unproxied
   wildcard CNAME shown in Studio. Keep both. **Vérifier le domaine** tests
   the TXT and a fresh random hostname. DNS verification does not install
   a certificate. Wait for the ingress to confirm HTTPS.
3. Each app owner in this organization picks a label and the verified suffix.
   Milk checks the actual CNAME and root proof again before assigning the
   address. Existing host reservations remain exclusive across all organizations.
   A request to an assigned name rechecks the proof and the organization before
   redirecting. A removed alias stops routing immediately.
4. Release individual names from their apps before disconnecting a root.
   Removing a root does not remove any provider records or certificates.
