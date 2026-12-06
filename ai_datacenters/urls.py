from django.urls import include, path
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView
from rest_framework.authtoken.views import obtain_auth_token
from rest_framework.routers import DefaultRouter

from . import api, views

app_name = "ai_datacenters"

router = DefaultRouter()
router.register("datacenters", api.DataCenterViewSet, basename="datacenter")
router.register("area-searches", api.AreaSearchViewSet, basename="area-search")

urlpatterns = [
    path("", views.MapView.as_view(), name="map"),
    path("analytics/", views.AnalyticsView.as_view(), name="analytics"),
    path("accounts/signup/", views.SignupView.as_view(), name="signup"),
    path("api/countries/at/", api.country_at, name="country-at"),
    path("api/countries/stats/", api.country_stats, name="country-stats"),
    path("api/filters/", api.filter_options, name="filter-options"),
    path("api/stats/", api.stats_view, name="stats"),
    path("api/token/", obtain_auth_token, name="api-token"),
    path("api/token/revoke/", api.revoke_token, name="api-token-revoke"),
    path("api/me/", api.me, name="me"),
    path("api/signup/", api.signup, name="api-signup"),
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
    path("api/docs/", SpectacularSwaggerView.as_view(url_name="ai_datacenters:schema"), name="docs"),
    path("api/", include(router.urls)),
]
