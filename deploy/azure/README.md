# Azure deployment

The app runs on **Azure Container Apps** with **Azure Database for
PostgreSQL – Flexible Server** (PostGIS). Images are built into **Azure
Container Registry**. This follows the cloud design in Lab 10 §9: versioned
images in ACR, the web workload on Container Apps, managed PostgreSQL with
PostGIS, HTTPS at a managed edge, secrets outside images, migrations as a
deliberate release step.

```mermaid
flowchart LR
    browser["Browser / iOS app"] -- "HTTPS" --> edge["Container Apps edge<br/>(managed TLS certificate)"]
    edge -- "HTTP, X-Forwarded-Proto: https" --> nginx["nginx app<br/>external ingress<br/>static files, security headers"]
    nginx -- "http://web<br/>Host: web, X-Forwarded-Host: public name" --> web["web app<br/>internal ingress<br/>gunicorn + Django"]
    web -- "TLS, port 5432" --> pg[("PostgreSQL Flexible Server<br/>B1ms + PostGIS")]
    job["release job<br/>(manual)"] -- "migrate, load data,<br/>seed users" --> pg
    acr["Container Registry<br/>web:TAG, nginx:TAG"] -. "pull (managed identity)" .-> nginx
    acr -. pull .-> web
    acr -. pull .-> job
```

| Resource | Name | Size |
|---|---|---|
| Resource group | `aidc-rg` | Spain Central (registry: Switzerland North) |
| Container registry | `aidcacr<suffix>` | Basic |
| PostgreSQL flexible server | `aidc-db-<suffix>` | Burstable B1ms, 32 GB, PostgreSQL 16 |
| Container Apps environment | `aidc-env` | Workload-profiles mode, Consumption profile, with a Log Analytics workspace |
| Container app `nginx` | external ingress, port 80 | 0.25 vCPU, 0.5 GiB, 1 replica |
| Container app `web` | internal ingress, port 8000 | 0.5 vCPU, 1 GiB, 1 replica |
| Container Apps job `release` | manual trigger, runs `release.sh` | 0.5 vCPU, 1 GiB |

`<suffix>` is the first 6 characters of the subscription ID, because registry
and database names are global DNS names. Every name can be overridden with
an environment variable (see the top of `deploy.sh`).

Live: https://nginx.bravecliff-50118da8.spaincentral.azurecontainerapps.io/

## How the pieces fit

- **Two apps, one image build.** The multi-stage `Dockerfile` builds both
  images. `nginx` holds the proxy config and the collected static files;
  `web` holds Django. Both images get the same tag (the git commit), so code
  and static files always match.
- **nginx to Django.** Apps in one environment reach each other by app name,
  so nginx's `UPSTREAM_HOST` is `web`. The internal ingress picks the app by
  the `Host` header, so nginx sends `Host: web` and puts the public host name
  in `X-Forwarded-Host`, which Django checks against `ALLOWED_HOSTS`. nginx
  proxies with HTTP/1.1 (`proxy_http_version`): the internal ingress answers
  HTTP/1.0 with `426 Upgrade Required`.
- **HTTPS.** The edge terminates TLS with a managed certificate and redirects
  HTTP to HTTPS. It sets `X-Forwarded-Proto: https`; nginx passes that on
  (`FORWARDED_PROTO=$http_x_forwarded_proto`), so Django knows the request
  was secure. Cookies are `Secure` (`DJANGO_SECURE_COOKIES=True`).
- **Secrets.** The Django secret key, the database password, the seed
  passwords and (if set) the XWeather keys are Container Apps secrets, referenced by name from environment
  variables. They are never in an image, in Git or in the app definition.
- **Registry access.** Each app and the job pull images with a system-assigned
  managed identity that has only the `AcrPull` role. The registry admin
  account stays disabled.
- **Database access.** "Allow Azure services" is the only firewall rule. The
  connection uses TLS (the server requires it; psycopg negotiates it).
- **Releases.** Web replicas never migrate on start-up (`RUN_RELEASE` is not
  set). The `release` job runs `release.sh` once per release: migrate,
  countries, data centres (only if empty, so edits survive), seed users.

## Prerequisites

- Docker Desktop running (images are built locally).
- Azure CLI logged in to the subscription (`az login`) and the extension:
  `az extension add -n containerapp`.
- Resource providers registered: `Microsoft.App`,
  `Microsoft.ContainerRegistry`, `Microsoft.DBforPostgreSQL`,
  `Microsoft.OperationalInsights` (`az provider register -n <name>`).
- `deploy/azure/azure.env` with the five secrets (including `SEED_EDITOR_PASSWORD`), plus the two optional
  XWeather keys for the weather in popups (copy `azure.env.example`). The file is git- and docker-ignored.

## Deploy or release a new version

```bash
deploy/azure/deploy.sh
```

The same command does the first deployment and every later release. It is
idempotent: existing resources are kept, then:

1. builds `web:<commit>` and `nginx:<commit>` for `linux/amd64` with local
   `docker buildx` and pushes them to ACR;
2. creates the PostgreSQL server if missing and allow-lists PostGIS;
3. creates the Container Apps environment if missing;
4. creates or updates the `release` job and **runs it**, waiting for success;
5. creates or updates `web`, then `nginx`, with the new image tag.

Azure-specific fixes in the script, found during the first deployment:

- **Express environments.** A new Container Apps environment can be created
  in Express mode, which rejects jobs (`ExpressEnvironmentResourceNotSupported`).
  The script creates it with workload profiles and switches it to
  `WorkloadProfiles` mode if Azure still made it Express.
- **Registry on rerun.** A create that stops while the `AcrPull` role is still
  propagating leaves the app or job without a registry. Reruns set the
  registry (managed identity) again before updating.
- **Region.** PostgreSQL B1ms was not available in Switzerland North
  (`SkuNotAvailable`), so the default region is Spain Central. The registry
  was created earlier in Switzerland North and stays there; pulling across
  regions works.

Images are built locally because Azure for Students subscriptions reject
ACR Tasks (`TasksOperationsNotAllowed`), so `az acr build` cannot run there.
`--platform linux/amd64` matters on an Apple-silicon Mac: Container Apps runs
amd64 images. On a subscription that allows ACR Tasks,
`BUILD_MODE=acr deploy/azure/deploy.sh` builds in the cloud instead.

## Verify

```bash
URL=https://$(az containerapp show -n nginx -g aidc-rg --query properties.configuration.ingress.fqdn -o tsv)
curl -i $URL/health/ready/                                 # 200 {"status": "ready"}
curl -I $URL/static/admin/css/base.css                     # 200, served by nginx
curl -i -H 'Host: unexpected.example' $URL/health/ready/   # rejected
curl -i http://${URL#https://}/health/ready/               # redirected to HTTPS
curl -i -X OPTIONS $URL/api/datacenters/ \
  -H 'Origin: app://localhost' -H 'Access-Control-Request-Method: GET'   # CORS for the iOS app
az containerapp exec -n web -g aidc-rg --command "python manage.py check --deploy"
```

Then log in at the URL with the seeded `admin`, `editor` or `demo` account.

Logs:

```bash
az containerapp logs show -n web -g aidc-rg --follow
az containerapp job execution list -n release -g aidc-rg -o table
```

## Cost and clean-up

Everything is in one resource group. To stop all charges after grading:

```bash
az group delete -n aidc-rg
```

Between work sessions, I pause the deployment (the site is offline while
paused). Zero replicas alone is not enough: a request to the public URL
would start nginx again (scale from zero), so the apps are stopped. The
CLI has no stop command for apps, so it calls the REST API:

```bash
for app in nginx web; do
  az rest --method post --url "https://management.azure.com$(az containerapp show -n $app -g aidc-rg --query id -o tsv)/stop?api-version=2024-03-01"
done
az postgres flexible-server stop -n aidc-db-<suffix> -g aidc-rg
```

`deploy/azure/deploy.sh` resumes it: it starts a stopped database, starts
stopped apps and sets one replica again for both apps. Azure starts a stopped database by itself
after 7 days. While paused, the registry (Basic) and the database storage
are still billed, about €0.25 a day. Keep one replica each on demo day so the
first request is not a cold start.
