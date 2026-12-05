import json

from django.contrib.gis.gdal import GDALException
from django.contrib.gis.geos import GEOSException, GEOSGeometry, LineString, Point, Polygon
from rest_framework import serializers
from rest_framework_gis.serializers import GeoFeatureModelSerializer

from .models import AreaSearch, Country, DataCenter


class DataCenterSerializer(GeoFeatureModelSerializer):
    """A data center as a GeoJSON Feature (Point), used for reads and writes."""

    country = serializers.SlugRelatedField(slug_field="name", read_only=True)

    class Meta:
        model = DataCenter
        geo_field = "location"
        fields = [
            "id", "name", "owner", "users", "country", "power_mw", "capital_cost_busd", "h100e",
            "address", "geocode_precision", "nearest_link", "nearest_km",
        ]

    def to_internal_value(self, data):
        # rest_framework_gis reads "geometry" only when "properties" is
        # there too, so a move that sends just the new point would be
        # ignored (and still answer 200).
        if isinstance(data, dict) and "geometry" in data and "properties" not in data:
            data = {**data, "properties": {}}
        # DRF ignores fields it does not know. A typo, or a derived field
        # such as country, would then be dropped silently: reject them.
        properties = data.get("properties") if isinstance(data, dict) else None
        if isinstance(properties, dict):
            writable = {name for name, field in self.fields.items() if not field.read_only}
            unknown = sorted(set(properties) - writable)
            if unknown:
                raise serializers.ValidationError(
                    {name: ["This field cannot be set."] for name in unknown}
                )
        return super().to_internal_value(data)

    def validate_location(self, value: Point):
        if not (-180 <= value.x <= 180 and -90 <= value.y <= 90):
            raise serializers.ValidationError("Longitude must be within ±180 and latitude within ±90.")
        return value


class NearestDataCenterSerializer(DataCenterSerializer):
    """Adds the distance from the query point and a line from it to the site."""

    distance_km = serializers.SerializerMethodField()
    link = serializers.SerializerMethodField()

    class Meta(DataCenterSerializer.Meta):
        fields = DataCenterSerializer.Meta.fields + ["distance_km", "link"]

    def get_distance_km(self, obj: DataCenter) -> float:
        return round(obj.distance.km, 2)

    def get_link(self, obj: DataCenter) -> dict:
        line = LineString(self.context["point"], obj.location, srid=4326)
        return json.loads(line.geojson)


class CountrySummarySerializer(GeoFeatureModelSerializer):
    """A country polygon with totals for the sites inside it."""

    site_count = serializers.IntegerField(read_only=True)
    total_mw = serializers.FloatField(read_only=True)
    total_cost_busd = serializers.FloatField(read_only=True)

    class Meta:
        model = Country
        geo_field = "geom"
        fields = ["id", "name", "iso_a3", "site_count", "total_mw", "total_cost_busd"]


class PointQuerySerializer(serializers.Serializer):
    """Validates ?lat=&lon= (ported from week 5 parse_search_parameters)."""

    lat = serializers.FloatField(min_value=-90, max_value=90)
    lon = serializers.FloatField(min_value=-180, max_value=180)


class NearestQuerySerializer(PointQuerySerializer):
    n = serializers.IntegerField(min_value=1, max_value=20, default=5)


class WithinQuerySerializer(PointQuerySerializer):
    km = serializers.FloatField(max_value=5000)

    def validate_km(self, value: float):
        if value <= 0:
            raise serializers.ValidationError("Radius must be greater than 0 km.")
        return value


class AreaQuerySerializer(serializers.Serializer):
    """Validates a drawn area: a GeoJSON Polygon in longitude/latitude."""

    MAX_VERTICES = 200

    area = serializers.JSONField(help_text="GeoJSON Polygon, longitude/latitude (WGS 84)")
    km = serializers.FloatField(
        min_value=0, max_value=AreaSearch.MAX_MARGIN_KM, default=0,
        help_text="Also include sites within this distance of the area (0 = only inside)",
    )

    def validate_area(self, value) -> Polygon:
        if not isinstance(value, dict) or value.get("type") != "Polygon":
            raise serializers.ValidationError("Send a GeoJSON Polygon.")
        try:
            area = GEOSGeometry(json.dumps(value), srid=4326)
        except (GEOSException, GDALException, ValueError, TypeError):
            raise serializers.ValidationError("This is not a valid GeoJSON Polygon.") from None
        if area.empty or area.num_coords < 4:
            raise serializers.ValidationError("An area needs at least three corners.")
        if area.num_coords > self.MAX_VERTICES + 1:  # + 1: a ring repeats its first corner
            raise serializers.ValidationError(f"An area can have at most {self.MAX_VERTICES} corners.")
        if area.num_interior_rings:
            raise serializers.ValidationError("An area cannot have holes.")
        if not all(-180 <= x <= 180 and -90 <= y <= 90 for x, y in area.coords[0]):
            raise serializers.ValidationError(
                "Corners must be within ±180 longitude and ±90 latitude; an area cannot cross the date line."
            )
        if not area.valid:
            raise serializers.ValidationError("The edges of the area cross each other.")
        return area


class AreaSearchSerializer(GeoFeatureModelSerializer):
    """A saved area search: the polygon, its size and what was found then.

    ``buffer`` is the area grown by ``margin_km`` (GeoJSON Polygon), or null
    without a margin.
    """

    area_km2 = serializers.SerializerMethodField()
    buffer = serializers.SerializerMethodField()

    class Meta:
        model = AreaSearch
        geo_field = "area"
        fields = ["id", "area_km2", "margin_km", "buffer", "site_count", "total_mw", "created_at"]

    def get_area_km2(self, obj: AreaSearch) -> float:
        # area_size is annotated by spatial.with_area_km2.
        return round(obj.area_size.sq_km, 1)

    def get_buffer(self, obj: AreaSearch) -> dict | None:
        # search_area is annotated by spatial.with_search_area.
        return json.loads(obj.search_area.geojson) if obj.margin_km else None
