# Two images from one build:
#   --target web    Django + gunicorn, static files collected at build time
#   --target nginx  reverse proxy with its config and the collected static files
# The web stage comes first because the nginx stage copies from it.

FROM python:3.12-slim AS web

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# GeoDjango loads GDAL, GEOS and PROJ at run time through ctypes; gdal-bin
# brings those shared libraries. Nothing is compiled against them, so the
# -dev header packages are not needed.
RUN apt-get update \
    && apt-get install --yes --no-install-recommends \
        binutils \
        gdal-bin \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Run as an unprivileged user.
RUN useradd --create-home --uid 1000 app \
    && chown app:app /app

COPY --chown=app:app . .

USER app

# Collect static files into the image, so the hashed names in
# staticfiles.json always match the code of this image. Settings need these
# variables to load; collectstatic touches no database, so the values are
# placeholders set for this command only and are not kept in the image.
RUN DJANGO_SECRET_KEY=build-only POSTGRES_DB=build POSTGRES_USER=build POSTGRES_PASSWORD=build \
    python manage.py collectstatic --noinput

EXPOSE 8000
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["gunicorn", "ai_datacenter_map.wsgi:application", "--bind", "0.0.0.0:8000", "--workers", "3", "--access-logfile", "-"]


FROM nginx:1.27-alpine AS nginx

# The image renders /etc/nginx/templates/*.template into /etc/nginx/conf.d/
# at start-up, filling in UPSTREAM_HOST (Django's address) and
# FORWARDED_PROTO. The default $scheme ignores any X-Forwarded-Proto sent by
# a client, because Django trusts that header (SECURE_PROXY_SSL_HEADER).
ENV UPSTREAM_HOST=web:8000 \
    FORWARDED_PROTO=\$scheme

COPY nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=web /app/staticfiles /srv/static
