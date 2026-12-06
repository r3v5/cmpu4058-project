"""REST API (controller layer for JSON). Pages live in views.py."""

import json

from django.contrib.gis.geos import Point
from django.db import transaction
from django.db.models import Max, Min
from django_filters import MultipleChoiceFilter, NumberFilter
from drf_spectacular.utils import OpenApiParameter, OpenApiResponse, extend_schema, inline_serializer
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.authtoken.models import Token
from rest_framework.decorators import action, api_view, authentication_classes, permission_classes, throttle_classes
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import AllowAny
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle

from . import spatial, stats, weather
from .filters import DataCenterFilter, country_choices, owner_choices
from .forms import SignupForm
from .models import AreaSearch, DataCenter
from .permissions import ReadOrModelPermissions
from .serializers import (
    AreaQuerySerializer,
    AreaSearchSerializer,
    CountrySummarySerializer,
    DataCenterSerializer,
    NearestDataCenterSerializer,
    NearestQuerySerializer,
    PointQuerySerializer,
    WithinQuerySerializer,
)


def query_point(serializer_class: type[PointQuerySerializer], request: Request):
    """Validate query parameters; a bad value raises a 400 with field errors."""
    params = serializer_class(data=request.query_params)
    params.is_valid(raise_exception=True)
    data = params.validated_data
    return Point(data["lon"], data["lat"], srid=4326), data


def list_filter_parameters():
    """The list filters as OpenAPI query parameters, read from DataCenterFilter.

    The nearby endpoints validate their parameters by hand, so the schema
    generator cannot see them; this lists them for Swagger UI.
    """
    return [
        OpenApiParameter(
            name,
            float if isinstance(f, NumberFilter) else str,
            OpenApiParameter.QUERY,
            many=isinstance(f, MultipleChoiceFilter),
        )
        for name, f in DataCenterFilter.base_filters.items()
    ]


def filtered_sites(request: Request):
    """The sites that match the list filters in the query string.

    Nearby searches take the same search and filter parameters as the list,
    so they only find the sites the map shows. A bad value is a 400.
    """
    filterset = DataCenterFilter(request.query_params, queryset=DataCenter.objects.all(), request=request)
    if not filterset.is_valid():
        raise ValidationError(filterset.errors)
    return filterset.qs


class DataCenterViewSet(viewsets.ModelViewSet):
    """CRUD for data centers as GeoJSON.

    Reads need a login. Writes need the model permission: add or change
    (the Editor group), delete (admin only).
    """

    queryset = DataCenter.objects.select_related("country")
    serializer_class = DataCenterSerializer
    permission_classes = [ReadOrModelPermissions]
    filterset_class = DataCenterFilter

    @extend_schema(
        responses={
            200: inline_serializer("CurrentWeather", {
                "temperature_c": serializers.FloatField(allow_null=True),
                "feels_like_c": serializers.FloatField(allow_null=True),
                "humidity": serializers.FloatField(allow_null=True),
                "wind_kph": serializers.FloatField(allow_null=True),
                "description": serializers.CharField(allow_null=True),
                "observed_at": serializers.CharField(allow_null=True),
                "cooling": serializers.DictField(allow_null=True, help_text="level: likely, partly or unlikely; text"),
            }),
            502: inline_serializer("WeatherFailed", {"detail": serializers.CharField()}),
            503: inline_serializer("WeatherNotSetUp", {"detail": serializers.CharField()}),
        },
    )
    @action(detail=True)
    def weather(self, request: Request, pk=None):
        """Current weather at the site (XWeather), with a note on free-air cooling.

        502 when XWeather fails, 503 when the server has no XWeather credentials.
        """
        try:
            return Response(weather.current_weather(self.get_object()))
        except weather.WeatherError as error:
            return Response({"detail": error.message}, status=error.status)

    @extend_schema(
        parameters=[NearestQuerySerializer, *list_filter_parameters()],
        responses=NearestDataCenterSerializer(many=True),
    )
    @action(detail=False)
    def nearest(self, request: Request):
        """?lat=&lon=&n= — the n nearest sites, each with a line from the point.

        Also takes the list filters (owner, mw_min, search, ...).
        """
        point, params = query_point(NearestQuerySerializer, request)
        sites = spatial.nearest_datacenters(point, params["n"], filtered_sites(request))
        return Response(NearestDataCenterSerializer(sites, many=True, context={"point": point}).data)

    @extend_schema(
        parameters=[WithinQuerySerializer, *list_filter_parameters()],
        responses=inline_serializer(
            "WithinResponse",
            {"buffer": serializers.JSONField(help_text="GeoJSON Polygon"), "sites": NearestDataCenterSerializer(many=True)},
        ),
    )
    @action(detail=False)
    def within(self, request: Request):
        """?lat=&lon=&km= — sites within the radius, plus the buffer polygon.

        Also takes the list filters.
        """
        point, params = query_point(WithinQuerySerializer, request)
        sites = spatial.datacenters_within(point, params["km"], filtered_sites(request))
        buffer = spatial.buffer_polygon(point, params["km"])
        return Response({
            "buffer": json.loads(buffer.geojson),
            "sites": NearestDataCenterSerializer(sites, many=True, context={"point": point}).data,
        })


AreaResultSerializer = inline_serializer(
    "AreaResult",
    {
        "search": AreaSearchSerializer(),
        "summary": inline_serializer(
            "AreaSummary",
            {"site_count": serializers.IntegerField(), "total_mw": serializers.FloatField(),
             "total_cost_busd": serializers.FloatField()},
        ),
        "sites": DataCenterSerializer(many=True),
    },
)


class AreaSearchViewSet(mixins.CreateModelMixin, mixins.ListModelMixin, mixins.RetrieveModelMixin,
                        viewsets.GenericViewSet):
    """Search the sites inside an area drawn on the map, or near it.

    Every logged-in user may search; each sees only their own searches.
    POST runs a new search and saves it; GET on a saved search runs it again
    with the current search box and filters (query string), without saving.
    """

    queryset = AreaSearch.objects.all()  # narrowed to the user in get_queryset
    serializer_class = AreaSearchSerializer
    RECENT = 10

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):  # schema generation has no user
            return AreaSearch.objects.none()
        mine = AreaSearch.objects.filter(user=self.request.user)
        return spatial.with_area_km2(spatial.with_search_area(mine))

    def result(self, search: AreaSearch):
        """The sites in the search area (with the margin) that match the filters."""
        sites = spatial.datacenters_in_area(search.search_area, filtered_sites(self.request))
        return {
            "search": AreaSearchSerializer(search).data,
            "summary": spatial.site_totals(sites),
            "sites": DataCenterSerializer(sites, many=True).data,
        }

    @extend_schema(request=AreaQuerySerializer, parameters=list_filter_parameters(),
                   responses={201: AreaResultSerializer})
    def create(self, request: Request):
        """Body {"area": GeoJSON Polygon, "km": margin}: the sites inside it, and save the search.

        With km > 0, also the sites within km of the area. Also takes the
        list filters in the query string.
        """
        query = AreaQuerySerializer(data=request.data)
        query.is_valid(raise_exception=True)
        filtered_sites(request)  # a bad filter is a 400 before anything is saved
        with transaction.atomic():
            # Saved first: PostGIS grows the stored polygon by the margin.
            created = AreaSearch.objects.create(
                user=request.user, area=query.validated_data["area"], margin_km=query.validated_data["km"],
                site_count=0, total_mw=0,
            )
            search = self.get_queryset().get(pk=created.pk)
            data = self.result(search)
            search.site_count = data["summary"]["site_count"]
            search.total_mw = data["summary"]["total_mw"]
            search.save(update_fields=["site_count", "total_mw"])
        data["search"]["properties"].update(site_count=search.site_count, total_mw=search.total_mw)
        return Response(data, status=status.HTTP_201_CREATED)

    @extend_schema(responses=AreaSearchSerializer(many=True))
    def list(self, request: Request):
        """The user's 10 most recent area searches, newest first."""
        return Response(AreaSearchSerializer(self.get_queryset()[: self.RECENT], many=True).data)

    @extend_schema(parameters=list_filter_parameters(), responses=AreaResultSerializer)
    def retrieve(self, request: Request, pk=None):
        """A saved search run again with the current list filters."""
        return Response(self.result(self.get_object()))


@extend_schema(
    parameters=[PointQuerySerializer, *list_filter_parameters()],
    responses=inline_serializer(
        "CountryAtResponse",
        {"country": CountrySummarySerializer(), "sites": DataCenterSerializer(many=True)},
    ),
)
@api_view(["GET"])
def country_at(request: Request):
    """?lat=&lon= — the country containing the point and the sites inside it.

    Also takes the list filters; the totals count only the matching sites.
    """
    point, _ = query_point(PointQuerySerializer, request)
    matching = filtered_sites(request)
    country = spatial.country_at(point)
    if country is None:
        return Response({"detail": "No country at this point."}, status=status.HTTP_404_NOT_FOUND)
    sites = spatial.datacenters_in(country, matching)
    for key, value in spatial.site_totals(sites).items():
        setattr(country, key, value)
    return Response({
        "country": CountrySummarySerializer(country).data,
        "sites": DataCenterSerializer(sites, many=True).data,
    })


@extend_schema(responses=CountrySummarySerializer(many=True))
@api_view(["GET"])
def country_stats(request: Request):
    """Countries with at least one site and their totals (for the choropleth)."""
    return Response(CountrySummarySerializer(spatial.country_stats(), many=True).data)


@extend_schema(
    responses=inline_serializer(
        "FilterOptions",
        {
            "owners": serializers.ListField(child=serializers.CharField()),
            "countries": serializers.ListField(child=serializers.CharField()),
            "power_mw": serializers.DictField(child=serializers.FloatField(allow_null=True)),
            "capital_cost_busd": serializers.DictField(child=serializers.FloatField(allow_null=True)),
            "h100e": serializers.DictField(child=serializers.FloatField(allow_null=True)),
        },
    )
)
@api_view(["GET"])
def filter_options(request: Request):
    """Values for the filter form: owners, countries and MW/cost/H100e ranges."""
    ranges = DataCenter.objects.aggregate(
        mw_min=Min("power_mw"), mw_max=Max("power_mw"),
        cost_min=Min("capital_cost_busd"), cost_max=Max("capital_cost_busd"),
        h100e_min=Min("h100e"), h100e_max=Max("h100e"),
    )
    return Response({
        "owners": list(owner_choices()),
        "countries": list(country_choices()),
        "power_mw": {"min": ranges["mw_min"], "max": ranges["mw_max"]},
        "capital_cost_busd": {"min": ranges["cost_min"], "max": ranges["cost_max"]},
        "h100e": {"min": ranges["h100e_min"], "max": ranges["h100e_max"]},
    })


@extend_schema(
    parameters=list_filter_parameters(),
    responses=inline_serializer(
        "Stats",
        {
            "totals": inline_serializer("StatsTotals", {
                "site_count": serializers.IntegerField(),
                "operational_count": serializers.IntegerField(),
                "country_count": serializers.IntegerField(),
                "owner_count": serializers.IntegerField(),
                "total_mw": serializers.FloatField(),
                "total_cost_busd": serializers.FloatField(),
                "total_h100e": serializers.FloatField(),
            }),
            "owners": inline_serializer("StatsOwner", {
                "owner": serializers.CharField(),
                "site_count": serializers.IntegerField(),
                "total_mw": serializers.FloatField(),
            }, many=True),
            "countries": inline_serializer("StatsCountry", {
                "country_name": serializers.CharField(),
                "site_count": serializers.IntegerField(),
                "total_mw": serializers.FloatField(),
            }, many=True),
            "sites": inline_serializer("StatsSite", {
                "id": serializers.IntegerField(),
                "name": serializers.CharField(),
                "owner": serializers.CharField(),
                "power_mw": serializers.FloatField(),
                "capital_cost_busd": serializers.FloatField(),
            }, many=True),
            "area_searches": inline_serializer("StatsSearchDay", {
                "date": serializers.DateField(),
                "count": serializers.IntegerField(),
            }, many=True),
            "users": inline_serializer("StatsUser", {
                "user": serializers.CharField(),
                "site_count": serializers.IntegerField(),
                "total_mw": serializers.FloatField(),
            }, many=True),
            "efficiency": inline_serializer("StatsEfficiency", {
                "owner": serializers.CharField(),
                "musd_per_mw": serializers.FloatField(allow_null=True),
                "h100e_per_mw": serializers.FloatField(allow_null=True),
            }, many=True),
            "hubs": inline_serializer("StatsHub", {
                "largest_site": serializers.CharField(),
                "country": serializers.CharField(allow_null=True),
                "site_count": serializers.IntegerField(),
                "total_mw": serializers.FloatField(),
                "sites": serializers.ListField(child=serializers.CharField()),
            }, many=True),
        },
    )
)
@api_view(["GET"])
def stats_view(request: Request):
    """Totals for the analytics page: headline numbers, IT power of the top
    10 owners, users and hubs (sites within 50 km of each other) and of each
    country, cost and H100e per MW of each owner, cost against power per
    running site, and area searches per day over the last 30 days (counts
    only, all users).

    Takes the list filters (owner, country, mw_min, search, ...), like the
    map; they apply to everything except the area searches.
    """
    sites = filtered_sites(request)
    return Response({
        "totals": stats.totals(sites),
        "owners": stats.by_owner(sites),
        "countries": stats.by_country(sites),
        "sites": stats.cost_vs_power(sites),
        "area_searches": stats.area_searches_per_day(),
        "users": stats.by_user(sites),
        "efficiency": stats.efficiency_by_owner(sites),
        "hubs": stats.hubs(sites),
    })


PERMISSIONS = {"add": "add_datacenter", "change": "change_datacenter", "delete": "delete_datacenter"}


@extend_schema(
    responses=inline_serializer(
        "Me",
        {
            "username": serializers.CharField(),
            "can_add": serializers.BooleanField(),
            "can_change": serializers.BooleanField(),
            "can_delete": serializers.BooleanField(),
        },
    )
)
@api_view(["GET"])
def me(request: Request):
    """The logged-in user and what they may do with sites.

    The mobile app shows its editing controls from these flags; the API
    still checks the same permissions on every write.
    """
    user = request.user
    flags = {f"can_{verb}": user.has_perm(f"ai_datacenters.{codename}") for verb, codename in PERMISSIONS.items()}
    return Response({"username": user.get_username(), **flags})


@extend_schema(request=None, responses={204: None})
@api_view(["POST"])
def revoke_token(request: Request):
    """Log out of the mobile app: delete the user's API token.

    The token stops working at once, on every device that holds it; the
    next login through /api/token/ creates a new one.
    """
    Token.objects.filter(user=request.user).delete()
    return Response(status=status.HTTP_204_NO_CONTENT)


class SignupThrottle(SimpleRateThrottle):
    """At most DEFAULT_THROTTLE_RATES["signup"] sign-up requests per client address."""

    scope = "signup"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}


@extend_schema(
    request=inline_serializer("Signup", {
        "username": serializers.CharField(),
        "password1": serializers.CharField(),
        "password2": serializers.CharField(),
    }),
    responses={
        201: inline_serializer("SignupResult", {"username": serializers.CharField(), "token": serializers.CharField()}),
        400: inline_serializer("SignupErrors", {"field": serializers.ListField(child=serializers.CharField())}),
        429: OpenApiResponse(description="Too many sign-ups from this client address; try again later."),
    },
)
@api_view(["POST"])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([SignupThrottle])
def signup(request: Request):
    """Create a regular (read-only) account from the mobile app and sign in.

    The same form and password rules as the website's sign-up page. Returns
    the new account's API token. Limited per client address (429 when over).
    """
    form = SignupForm(data=request.data)
    if not form.is_valid():
        return Response(form.errors, status=status.HTTP_400_BAD_REQUEST)
    user = form.save()
    token = Token.objects.create(user=user)
    return Response({"username": user.get_username(), "token": token.key}, status=status.HTTP_201_CREATED)
