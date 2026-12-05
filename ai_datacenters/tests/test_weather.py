"""Current weather at a site (XWeather), with requests.get mocked.

Success, cache, every kind of failure with a message that never contains
the credentials, and a server without credentials.
"""

from unittest.mock import Mock, patch

import pytest
import requests
from django.core.cache import cache

from ai_datacenters.weather import cooling_note

SECRET = "test-client-secret"
PERIOD = {
    "tempC": 12.5, "feelslikeC": 10.9, "humidity": 81, "windSpeedKPH": 22,
    "weather": "Mostly Cloudy", "dateTimeISO": "2026-12-05T13:00:00+00:00",
}


def ok_response(period=PERIOD):
    response = Mock(status_code=200)
    response.json.return_value = {"success": True, "response": [{"periods": [period]}]}
    response.raise_for_status.return_value = None
    return response


def http_error(status):
    response = Mock(status_code=status)
    # requests puts the full URL, credentials included, in the message.
    response.raise_for_status.side_effect = requests.exceptions.HTTPError(
        f"{status} Error for url: https://data.api.xweather.com/...&client_secret={SECRET}", response=response,
    )
    return response


@pytest.fixture
def credentials(settings):
    settings.XWEATHER_CLIENT_ID = "test-client-id"
    settings.XWEATHER_CLIENT_SECRET = SECRET
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def site(testland, make_dc):
    return make_dc("A", 1.0, 2.0)


def url(site):
    return f"/api/datacenters/{site.pk}/weather/"


@patch("ai_datacenters.weather.requests.get")
def test_weather_returns_conditions_and_a_cooling_note(mock_get, demo_client, credentials, site):
    mock_get.return_value = ok_response()
    response = demo_client.get(url(site))
    assert response.status_code == 200
    assert response.json() == {
        "temperature_c": 12.5, "feels_like_c": 10.9, "humidity": 81, "wind_kph": 22,
        "description": "Mostly Cloudy", "observed_at": "2026-12-05T13:00:00+00:00",
        "cooling": cooling_note(12.5),
    }
    params = mock_get.call_args.kwargs["params"]
    assert params["p"] == "2.0,1.0"  # latitude, longitude of the site
    assert params["units"] == "metric"
    assert mock_get.call_args.kwargs["timeout"] == 5


@patch("ai_datacenters.weather.requests.get")
def test_weather_is_cached_per_site(mock_get, demo_client, credentials, site, make_dc):
    mock_get.return_value = ok_response()
    demo_client.get(url(site))
    demo_client.get(url(site))
    assert mock_get.call_count == 1
    demo_client.get(url(make_dc("B", 3.0, 3.0)))
    assert mock_get.call_count == 2


@pytest.mark.parametrize(
    "failure, message",
    [
        (http_error(401), "The weather service rejected this server's credentials."),
        (http_error(500), "The weather service returned an error."),
        (requests.exceptions.Timeout(f"timed out: client_secret={SECRET}"), "The weather service did not respond. Try again later."),
        (requests.exceptions.ConnectionError(), "The weather service did not respond. Try again later."),
    ],
)
@patch("ai_datacenters.weather.requests.get")
def test_weather_failures_are_502_without_the_secret(mock_get, demo_client, credentials, site, failure, message):
    if isinstance(failure, Exception):
        mock_get.side_effect = failure
    else:
        mock_get.return_value = failure
    response = demo_client.get(url(site))
    assert response.status_code == 502
    assert response.json() == {"detail": message}
    assert SECRET not in response.content.decode()


@pytest.mark.parametrize("payload", [
    {"response": []}, {"error": "bad"}, {"response": [{"periods": []}]},
    {"response": [{"periods": ["not an object"]}]}, {"response": [{"periods": [{"tempC": "warm"}]}]},
])
@patch("ai_datacenters.weather.requests.get")
def test_unexpected_answer_is_a_502(mock_get, demo_client, credentials, site, payload):
    response = ok_response()
    response.json.return_value = payload
    mock_get.return_value = response
    result = demo_client.get(url(site))
    assert result.status_code == 502
    assert result.json() == {"detail": "The weather service sent an unexpected answer."}


@patch("ai_datacenters.weather.requests.get")
def test_failures_are_not_cached(mock_get, demo_client, credentials, site):
    mock_get.side_effect = requests.exceptions.Timeout
    demo_client.get(url(site))
    mock_get.side_effect = None
    mock_get.return_value = ok_response()
    assert demo_client.get(url(site)).status_code == 200
    assert mock_get.call_count == 2


@patch("ai_datacenters.weather.requests.get")
def test_without_credentials_weather_is_503_and_xweather_is_not_called(mock_get, demo_client, settings, site):
    settings.XWEATHER_CLIENT_ID = ""
    response = demo_client.get(url(site))
    assert response.status_code == 503
    assert response.json() == {"detail": "Weather is not set up on this server."}
    mock_get.assert_not_called()


def test_weather_needs_a_login(api_client, site):
    assert api_client.get(url(site)).status_code in (401, 403)


def test_weather_for_an_unknown_site_is_404(demo_client, credentials, db):
    assert demo_client.get("/api/datacenters/999999/weather/").status_code == 404


@pytest.mark.parametrize(
    "temp, level",
    [(-5, "likely"), (17.9, "likely"), (18, "partly"), (27, "partly"), (27.1, "unlikely"), (40, "unlikely")],
)
def test_cooling_note_follows_the_ashrae_inlet_range(temp, level):
    assert cooling_note(temp)["level"] == level


def test_no_temperature_means_no_cooling_note():
    assert cooling_note(None) is None


@patch("ai_datacenters.weather.requests.get")
def test_cache_hits_and_misses_are_logged_without_the_secret(mock_get, demo_client, credentials, site, caplog):
    mock_get.return_value = ok_response()
    with caplog.at_level("INFO", logger="ai_datacenters.weather"):
        demo_client.get(url(site))
        demo_client.get(url(site))
    messages = [r.getMessage() for r in caplog.records]
    assert messages == [f"weather cache miss: site {site.pk}, asking XWeather", f"weather cache hit: site {site.pk}"]
    assert SECRET not in caplog.text


@patch("ai_datacenters.weather.requests.get", side_effect=requests.exceptions.Timeout(f"client_secret={SECRET}"))
def test_failures_are_logged_without_the_secret(mock_get, demo_client, credentials, site, caplog):
    with caplog.at_level("INFO", logger="ai_datacenters.weather"):
        demo_client.get(url(site))
    assert "weather failed" in caplog.text and "HTTP 502" in caplog.text
    assert SECRET not in caplog.text


def test_weather_uses_the_shared_database_cache(settings):
    # Every gunicorn worker and Azure replica reads the same table.
    assert settings.CACHES["default"]["BACKEND"] == "django.core.cache.backends.db.DatabaseCache"


@patch("ai_datacenters.weather.requests.get")
def test_moving_a_site_asks_for_the_weather_at_the_new_place(mock_get, demo_client, credentials, site):
    mock_get.return_value = ok_response()
    demo_client.get(url(site))
    site.location.x = 1.5
    site.save()
    demo_client.get(url(site))
    assert mock_get.call_count == 2
    assert mock_get.call_args.kwargs["params"]["p"] == "2.0,1.5"
