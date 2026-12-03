#!/bin/sh
# Wait for the database, optionally run the release steps, then start the
# main process (gunicorn by default, or the command given to the container).
set -e

echo "Waiting for the database..."
attempt=1
until python manage.py shell -c "from django.db import connection; connection.ensure_connection()" >/dev/null 2>/tmp/db_check.err; do
  if [ "$attempt" -ge 30 ]; then
    # Settings errors also end up here, so show the real cause.
    echo "Database not reachable after $attempt attempts. Last error:" >&2
    cat /tmp/db_check.err >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  sleep 1
done

# Local Compose sets RUN_RELEASE=true so one `up` gives a working stack.
# In the cloud the release runs as a separate job instead.
if [ "$RUN_RELEASE" = "true" ]; then
  /app/release.sh
fi

exec "$@"
