#!/bin/sh
# Release steps: prepare the database for a new version.
# Run once per release (a one-off container or a cloud job), not by every
# web replica on start-up. Every step is idempotent, so a rerun is safe.
set -e

python manage.py migrate --noinput
# Table for Django's database cache (weather answers); skipped if it exists.
python manage.py createcachetable
python manage.py load_countries
# --if-empty: keep edits made in the admin or API across releases.
python manage.py import_datacenters --if-empty
python manage.py seed_users
