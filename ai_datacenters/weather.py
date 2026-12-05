"""Current weather at a site from the XWeather API.

The call is made on the server, so the API credentials never reach the
browser. Error messages are fixed strings: an exception from ``requests``
contains the request URL, which includes the credentials.
"""

import logging

import requests
from django.conf import settings
from django.core.cache import cache

from .models import DataCenter

logger = logging.getLogger(__name__)

CONDITIONS_URL = "https://data.api.xweather.com/conditions/closest"
CACHE_SECONDS = 600  # weather changes slowly; fewer calls to XWeather
TIMEOUT_SECONDS = 5

# ASHRAE recommended range for air entering IT equipment (class A1-A4).
INLET_MIN_C = 18
INLET_MAX_C = 27


class WeatherError(Exception):
    """A failure with a message that is safe to show (no credentials)."""

    def __init__(self, message: str, status: int):
        super().__init__(message)
        self.message = message
        self.status = status


def cooling_note(temp_c: float | None):
    """Whether outside air could cool the site now (air-side economiser).

    Below the ASHRAE inlet range, outside air can cool the servers with
    little or no chiller work; inside it, only with less margin; above it,
    chillers must do the work.
    """
    if temp_c is None:
        return None
    if temp_c < INLET_MIN_C:
        return {"level": "likely", "text": f"Free-air cooling likely: outside air is below the {INLET_MIN_C}–{INLET_MAX_C} °C ASHRAE inlet range."}
    if temp_c <= INLET_MAX_C:
        return {"level": "partly", "text": f"Free-air cooling possible with less margin: outside air is within the {INLET_MIN_C}–{INLET_MAX_C} °C ASHRAE inlet range."}
    return {"level": "unlikely", "text": f"Free-air cooling unlikely: outside air is above the {INLET_MIN_C}–{INLET_MAX_C} °C ASHRAE inlet range, so chillers are needed."}


def fetch_conditions(site: DataCenter):
    """The latest observation closest to the site, in metric units."""
    client_id = settings.XWEATHER_CLIENT_ID
    client_secret = settings.XWEATHER_CLIENT_SECRET
    if not client_id or not client_secret:
        raise WeatherError("Weather is not set up on this server.", 503)
    params = {
        "p": f"{site.location.y},{site.location.x}",
        "units": "metric",
        "client_id": client_id,
        "client_secret": client_secret,
    }
    try:
        response = requests.get(CONDITIONS_URL, params=params, timeout=TIMEOUT_SECONDS)
        response.raise_for_status()
        period = response.json()["response"][0]["periods"][0]
        temp_c = period.get("tempC")
        if temp_c is not None and not isinstance(temp_c, (int, float)):
            raise TypeError("tempC is not a number")
        return period
    except requests.exceptions.HTTPError as error:
        if error.response is not None and error.response.status_code == 401:
            raise WeatherError("The weather service rejected this server's credentials.", 502) from None
        raise WeatherError("The weather service returned an error.", 502) from None
    except requests.exceptions.RequestException:
        raise WeatherError("The weather service did not respond. Try again later.", 502) from None
    except (KeyError, IndexError, TypeError, ValueError, AttributeError):
        raise WeatherError("The weather service sent an unexpected answer.", 502) from None


def current_weather(site: DataCenter):
    """Current conditions at a site, cached for 10 minutes per site.

    Failures are not cached, so the next request tries again. The cache is
    Django's database cache (settings.CACHES): one table shared by every
    gunicorn worker and Azure replica, so each site costs one XWeather call
    per 10 minutes. An in-memory cache would be one per process. Each hit and miss is logged
    with the site id only, never the credentials.
    """
    # The location is part of the key: after a site is moved, its old
    # weather is not shown again.
    key = f"weather:{site.pk}:{site.location.y:.4f},{site.location.x:.4f}"
    cached = cache.get(key)
    if cached is not None:
        logger.info("weather cache hit: site %s", site.pk)
        return cached
    logger.info("weather cache miss: site %s, asking XWeather", site.pk)
    try:
        period = fetch_conditions(site)
    except WeatherError as error:
        logger.warning("weather failed: site %s, %s (HTTP %s)", site.pk, error.message, error.status)
        raise
    temp_c = period.get("tempC")
    result = {
        "temperature_c": temp_c,
        "feels_like_c": period.get("feelslikeC"),
        "humidity": period.get("humidity"),
        "wind_kph": period.get("windSpeedKPH"),
        "description": period.get("weather"),
        "observed_at": period.get("dateTimeISO"),
        "cooling": cooling_note(temp_c),
    }
    cache.set(key, result, CACHE_SECONDS)
    return result
