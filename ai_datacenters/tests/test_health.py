"""Readiness endpoint used by container health checks."""

from unittest import mock

import pytest
from django.db import DatabaseError
from django.urls import reverse


@pytest.mark.django_db
def test_ready_when_database_answers(client):
    response = client.get(reverse("ready"))
    assert response.status_code == 200
    assert response.json() == {"status": "ready"}


@pytest.mark.django_db
def test_not_ready_when_database_fails(client):
    with mock.patch("ai_datacenter_map.health.connection.cursor", side_effect=DatabaseError):
        response = client.get(reverse("ready"))
    assert response.status_code == 503
    assert response.json() == {"status": "not ready"}


def test_ready_rejects_post(client):
    assert client.post(reverse("ready")).status_code == 405
