#!/usr/bin/env bash
# Deploy the AI Data Center Map to Azure Container Apps.
#
#   browser --HTTPS--> nginx (external ingress) --HTTP--> web (internal ingress)
#                                                          |
#                          Azure Database for PostgreSQL (PostGIS) <-- release job
#
# Run from the repository root:   deploy/azure/deploy.sh
# Safe to rerun: existing resources are kept and updated, so a rerun is also
# how a new version is released (new image tag, release job, app update).
#
# Secrets are read from deploy/azure/azure.env (git- and docker-ignored, see
# azure.env.example). They go into Container Apps secrets, never into images.
set -euo pipefail

cd "$(dirname "$0")/../.."
ENV_FILE=deploy/azure/azure.env
if [ -f "$ENV_FILE" ]; then
  set -a; . "$ENV_FILE"; set +a
fi
: "${DJANGO_SECRET_KEY:?set it in $ENV_FILE}"
: "${POSTGRES_PASSWORD:?set it in $ENV_FILE}"
: "${SEED_ADMIN_PASSWORD:?set it in $ENV_FILE}"
: "${SEED_EDITOR_PASSWORD:?set it in $ENV_FILE}"
: "${SEED_DEMO_PASSWORD:?set it in $ENV_FILE}"

# --- Settings ---------------------------------------------------------------
SUBSCRIPTION=${SUBSCRIPTION:-2ac272b1-6bd4-4b9d-981f-ff8095faca1b}
# Azure for Students allows only a few regions (policy). In switzerlandnorth
# PostgreSQL Burstable B1ms failed with SkuNotAvailable in every zone.
LOCATION=${LOCATION:-spaincentral}
RG=${RG:-aidc-rg}
# Registry and database names are global DNS names, so they get a suffix.
SUFFIX=${SUFFIX:-$(echo "$SUBSCRIPTION" | cut -c1-6)}
ACR=${ACR:-aidcacr$SUFFIX}
PG_SERVER=${PG_SERVER:-aidc-db-$SUFFIX}
PG_ADMIN=${PG_ADMIN:-aidcadmin}
PG_DB=${PG_DB:-ai_datacenters}
ACA_ENV=${ACA_ENV:-aidc-env}
WEB_APP=web          # nginx reaches Django at http://web (UPSTREAM_HOST)
PROXY_APP=nginx      # public entry point
RELEASE_JOB=release
CORS_ORIGINS=${CORS_ORIGINS:-app://localhost}
# local: docker buildx for linux/amd64 (Container Apps runs amd64, also from
#   an Apple-silicon Mac) and push. Default, because Azure for Students
#   subscriptions do not allow ACR Tasks (TasksOperationsNotAllowed).
# acr: build in the cloud with ACR Tasks, where the subscription allows it.
BUILD_MODE=${BUILD_MODE:-local}
# Image tag = commit; uncommitted changes get a time suffix so every build of
# them is a new tag and Container Apps starts a new revision.
TAG=${TAG:-$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- . ':!deploy' || date +-dirty%H%M%S)}

log() { printf '\n== %s\n' "$*"; }
exists() { "$@" >/dev/null 2>&1; }
# Start an app that was stopped between work sessions (see README).
start_if_stopped() {
  local id
  id=$(az containerapp show -n "$1" -g "$RG" --query id -o tsv)
  if [ "$(az containerapp show -n "$1" -g "$RG" --query properties.runningStatus -o tsv)" = Stopped ]; then
    az rest --method post --url "https://management.azure.com$id/start?api-version=2024-03-01" -o none
    # The start runs on after the request returns; changes made before it
    # ends are refused (ContainerAppOperationInProgress).
    until [ "$(az containerapp show -n "$1" -g "$RG" --query properties.provisioningState -o tsv)" != InProgress ]; do sleep 10; done
  fi
}

az account set --subscription "$SUBSCRIPTION"

# --- 1. Resource group and registry ----------------------------------------
log "Resource group $RG ($LOCATION)"
exists az group show -n "$RG" || az group create -n "$RG" -l "$LOCATION" -o none

log "Container registry $ACR"
exists az acr show -n "$ACR" -g "$RG" ||
  az acr create -n "$ACR" -g "$RG" -l "$LOCATION" --sku Basic -o none
REGISTRY=$(az acr show -n "$ACR" -g "$RG" --query loginServer -o tsv)

log "Images $REGISTRY/{web,nginx}:$TAG ($BUILD_MODE build)"
[ "$BUILD_MODE" = local ] && az acr login -n "$ACR"
for target in web nginx; do
  if [ "$BUILD_MODE" = local ]; then
    docker buildx build --platform linux/amd64 --target "$target" \
      -t "$REGISTRY/$target:$TAG" --push .
  else
    az acr build -r "$ACR" -t "$target:$TAG" --target "$target" --platform linux/amd64 . -o none
  fi
done

# --- 2. PostgreSQL with PostGIS --------------------------------------------
log "PostgreSQL flexible server $PG_SERVER (Burstable B1ms)"
if ! exists az postgres flexible-server show -n "$PG_SERVER" -g "$RG"; then
  # --public-access 0.0.0.0 adds the "allow Azure services" firewall rule,
  # so Container Apps can connect; no other address is allowed.
  az postgres flexible-server create -n "$PG_SERVER" -g "$RG" -l "$LOCATION" \
    --tier Burstable --sku-name Standard_B1ms --storage-size 32 --version 16 \
    --admin-user "$PG_ADMIN" --admin-password "$POSTGRES_PASSWORD" \
    --public-access 0.0.0.0 --database-name "$PG_DB" --yes -o none
fi
# A server stopped between work sessions (see README) must run again first.
if [ "$(az postgres flexible-server show -n "$PG_SERVER" -g "$RG" --query state -o tsv)" = Stopped ]; then
  az postgres flexible-server start -n "$PG_SERVER" -g "$RG" -o none
fi
# The extension must be allow-listed before migrate runs CREATE EXTENSION.
az postgres flexible-server parameter set -s "$PG_SERVER" -g "$RG" \
  --name azure.extensions --value POSTGIS -o none
PG_HOST=$(az postgres flexible-server show -n "$PG_SERVER" -g "$RG" \
  --query fullyQualifiedDomainName -o tsv)

# --- 3. Container Apps environment -----------------------------------------
log "Container Apps environment $ACA_ENV"
exists az containerapp env show -n "$ACA_ENV" -g "$RG" ||
  az containerapp env create -n "$ACA_ENV" -g "$RG" -l "$LOCATION" --enable-workload-profiles -o none
# Azure may create a new environment in Express mode, which rejects Container
# Apps jobs (ExpressEnvironmentResourceNotSupported). The release job needs
# workload-profiles mode, which only newer API versions expose.
ENV_URL="https://management.azure.com$(az containerapp env show -n "$ACA_ENV" -g "$RG" --query id -o tsv)?api-version=2026-07-01"
if [ "$(az rest --method get --url "$ENV_URL" --query properties.environmentMode -o tsv)" = Express ]; then
  az rest --method patch --url "$ENV_URL" --body '{"properties":{"environmentMode":"WorkloadProfiles"}}' -o none
  until [ "$(az rest --method get --url "$ENV_URL" --query properties.provisioningState -o tsv)" = Succeeded ]; do sleep 10; done
fi
DOMAIN=$(az containerapp env show -n "$ACA_ENV" -g "$RG" --query properties.defaultDomain -o tsv)
PUBLIC_HOST="$PROXY_APP.$DOMAIN"

# Settings shared by the web app and the release job. Secrets are referenced
# by name (secretref:), so their values never appear in the app definition.
SECRETS=(
  "django-secret-key=$DJANGO_SECRET_KEY"
  "postgres-password=$POSTGRES_PASSWORD"
)
DJANGO_ENV=(
  "DJANGO_SECRET_KEY=secretref:django-secret-key"
  "POSTGRES_PASSWORD=secretref:postgres-password"
  "POSTGRES_HOST=$PG_HOST"
  "POSTGRES_DB=$PG_DB"
  "POSTGRES_USER=$PG_ADMIN"
  "DJANGO_DEBUG=False"
  "DJANGO_ALLOWED_HOSTS=$PUBLIC_HOST"
  "DJANGO_CSRF_TRUSTED_ORIGINS=https://$PUBLIC_HOST"
  "DJANGO_SECURE_COOKIES=True"
  "DJANGO_NUM_PROXIES=2"
  "CORS_ALLOWED_ORIGINS=$CORS_ORIGINS"
)
# Weather is optional: only set when both XWeather values are in azure.env.
if [ -n "${XWEATHER_CLIENT_ID:-}" ] && [ -n "${XWEATHER_CLIENT_SECRET:-}" ]; then
  SECRETS+=("xweather-client-id=$XWEATHER_CLIENT_ID" "xweather-client-secret=$XWEATHER_CLIENT_SECRET")
  DJANGO_ENV+=("XWEATHER_CLIENT_ID=secretref:xweather-client-id" "XWEATHER_CLIENT_SECRET=secretref:xweather-client-secret")
fi

# --- 4. Release job: migrations and data loads, once per release ----------
log "Release job $RELEASE_JOB"
RELEASE_SECRETS=("${SECRETS[@]}" "seed-admin-password=$SEED_ADMIN_PASSWORD" "seed-editor-password=$SEED_EDITOR_PASSWORD" "seed-demo-password=$SEED_DEMO_PASSWORD")
RELEASE_ENV=("${DJANGO_ENV[@]}" "SEED_ADMIN_PASSWORD=secretref:seed-admin-password" "SEED_EDITOR_PASSWORD=secretref:seed-editor-password" "SEED_DEMO_PASSWORD=secretref:seed-demo-password")
if exists az containerapp job show -n "$RELEASE_JOB" -g "$RG"; then
  # Registry again on update: a first create can stop after the identity got
  # AcrPull but before the registry was attached (role still propagating).
  az containerapp job registry set -n "$RELEASE_JOB" -g "$RG" --server "$REGISTRY" --identity system -o none
  az containerapp job secret set -n "$RELEASE_JOB" -g "$RG" --secrets "${RELEASE_SECRETS[@]}" -o none
  az containerapp job update -n "$RELEASE_JOB" -g "$RG" --image "$REGISTRY/web:$TAG" \
    --set-env-vars "${RELEASE_ENV[@]}" -o none
else
  # --args keeps the image ENTRYPOINT (waits for the database), then runs
  # release.sh instead of gunicorn.
  az containerapp job create -n "$RELEASE_JOB" -g "$RG" --environment "$ACA_ENV" \
    --trigger-type Manual --replica-timeout 1800 --replica-retry-limit 0 \
    --parallelism 1 --replica-completion-count 1 \
    --image "$REGISTRY/web:$TAG" --registry-server "$REGISTRY" --registry-identity system \
    --cpu 0.5 --memory 1Gi \
    --secrets "${RELEASE_SECRETS[@]}" --env-vars "${RELEASE_ENV[@]}" \
    --args /app/release.sh -o none
fi

log "Running the release job"
EXECUTION=$(az containerapp job start -n "$RELEASE_JOB" -g "$RG" --query name -o tsv)
while :; do
  STATUS=$(az containerapp job execution show -n "$RELEASE_JOB" -g "$RG" \
    --job-execution-name "$EXECUTION" --query properties.status -o tsv)
  case "$STATUS" in
    Succeeded) echo "release $EXECUTION: $STATUS"; break ;;
    Failed|Stopped|Degraded)
      echo "release $EXECUTION: $STATUS. Logs: az containerapp job logs show -n $RELEASE_JOB -g $RG --execution $EXECUTION --container $RELEASE_JOB" >&2
      exit 1 ;;
    *) sleep 10 ;;
  esac
done

# --- 5. Django app (internal ingress) ---------------------------------------
log "Web app $WEB_APP"
if exists az containerapp show -n "$WEB_APP" -g "$RG"; then
  start_if_stopped "$WEB_APP"
  az containerapp registry set -n "$WEB_APP" -g "$RG" --server "$REGISTRY" --identity system -o none
  az containerapp secret set -n "$WEB_APP" -g "$RG" --secrets "${SECRETS[@]}" -o none
  # One replica again, also after a pause at zero replicas.
  az containerapp update -n "$WEB_APP" -g "$RG" --image "$REGISTRY/web:$TAG" \
    --min-replicas 1 --max-replicas 1 --set-env-vars "${DJANGO_ENV[@]}" -o none
else
  # Internal ingress: reachable only inside the environment. Plain HTTP is
  # allowed there because nginx talks to it inside the environment; the
  # browser connection is HTTPS at the public edge.
  az containerapp create -n "$WEB_APP" -g "$RG" --environment "$ACA_ENV" \
    --image "$REGISTRY/web:$TAG" --registry-server "$REGISTRY" --registry-identity system \
    --ingress internal --target-port 8000 --allow-insecure \
    --cpu 0.5 --memory 1Gi --min-replicas 1 --max-replicas 1 \
    --secrets "${SECRETS[@]}" --env-vars "${DJANGO_ENV[@]}" -o none
fi

# Readiness probe (Lab 10): a replica gets traffic only while /health/ready/
# answers 200, i.e. Django is up and the database is reachable. The probe
# sends the public host name, because Django rejects hosts not in
# ALLOWED_HOSTS. The CLI has no probe flags, so the template is patched once;
# later "containerapp update --image" calls keep it.
WEB_URL="https://management.azure.com$(az containerapp show -n "$WEB_APP" -g "$RG" --query id -o tsv)?api-version=2025-07-01"
if [ -z "$(az rest --method get --url "$WEB_URL" --query "properties.template.containers[0].probes[?type=='Readiness'].httpGet.path" -o tsv)" ]; then
  az rest --method get --url "$WEB_URL" --query properties.template -o json |
    PUBLIC_HOST="$PUBLIC_HOST" python3 -c '
import json, os, sys
template = json.load(sys.stdin)
template["containers"][0]["probes"] = [{
    "type": "Readiness",
    "httpGet": {"path": "/health/ready/", "port": 8000,
                "httpHeaders": [{"name": "Host", "value": os.environ["PUBLIC_HOST"]}]},
    "initialDelaySeconds": 5, "periodSeconds": 10, "timeoutSeconds": 5, "failureThreshold": 6,
}]
print(json.dumps({"properties": {"template": template}}))' > "${TMPDIR:-/tmp}/aidc-web-probe.json"
  az rest --method patch --url "$WEB_URL" --body "@${TMPDIR:-/tmp}/aidc-web-probe.json" -o none
  rm -f "${TMPDIR:-/tmp}/aidc-web-probe.json"
fi

# --- 6. Nginx (external ingress, managed HTTPS) -----------------------------
log "Proxy app $PROXY_APP"
# The edge terminates TLS and sets X-Forwarded-Proto itself, so nginx passes
# that header on (FORWARDED_PROTO) instead of its own plain-HTTP $scheme.
PROXY_ENV=("UPSTREAM_HOST=$WEB_APP" 'FORWARDED_PROTO=$http_x_forwarded_proto')
if exists az containerapp show -n "$PROXY_APP" -g "$RG"; then
  start_if_stopped "$PROXY_APP"
  az containerapp registry set -n "$PROXY_APP" -g "$RG" --server "$REGISTRY" --identity system -o none
  az containerapp update -n "$PROXY_APP" -g "$RG" --image "$REGISTRY/nginx:$TAG" \
    --min-replicas 1 --max-replicas 1 --set-env-vars "${PROXY_ENV[@]}" -o none
else
  az containerapp create -n "$PROXY_APP" -g "$RG" --environment "$ACA_ENV" \
    --image "$REGISTRY/nginx:$TAG" --registry-server "$REGISTRY" --registry-identity system \
    --ingress external --target-port 80 \
    --cpu 0.25 --memory 0.5Gi --min-replicas 1 --max-replicas 1 \
    --env-vars "${PROXY_ENV[@]}" -o none
fi

log "Deployed $TAG"
echo "https://$PUBLIC_HOST/"
echo "Check: curl -i https://$PUBLIC_HOST/health/ready/"
