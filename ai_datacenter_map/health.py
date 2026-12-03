"""Readiness endpoint for container health checks and cloud probes.

Answers 200 when Django can run a trivial query on the database and 503
when it cannot, so orchestrators only route traffic to a working replica.
"""

from django.db import DatabaseError, connection
from django.http import JsonResponse
from django.views.decorators.http import require_GET


@require_GET
def ready(request):
    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT 1")
            cursor.fetchone()
    except DatabaseError:
        return JsonResponse({"status": "not ready"}, status=503)
    return JsonResponse({"status": "ready"})
