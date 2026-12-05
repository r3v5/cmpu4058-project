"""HTML pages: the map (login required), sign up, log in and log out."""

import pytest
from django.contrib.auth import get_user_model

User = get_user_model()

VALID_SIGNUP = {"username": "newuser", "password1": "a-Long-pass-829!", "password2": "a-Long-pass-829!"}


@pytest.fixture
def logged_in(client, demo_user):
    client.force_login(demo_user)
    return client


def test_anonymous_map_redirects_to_login(client, db):
    response = client.get("/")
    assert response.status_code == 302
    assert response["Location"] == "/accounts/login/?next=/"


def test_map_page_for_logged_in_user(logged_in):
    response = logged_in.get("/")
    assert response.status_code == 200
    assert "map.html" in [t.name for t in response.templates]
    html = response.content.decode()
    assert 'id="map"' in html
    assert 'id="filters"' in html
    assert 'name="owner"' in html
    assert 'name="search"' in html
    # circle size toggles
    assert "IT Power (MW)" in html and "Capital cost ($B)" in html and "H100e" in html
    assert 'name="h100e_min"' in html and 'name="h100e_max"' in html
    assert "demo" in html  # user name in the navbar


def test_login_page_renders_and_links_to_signup(client, db):
    response = client.get("/accounts/login/")
    assert response.status_code == 200
    assert 'href="/accounts/signup/"' in response.content.decode()


def test_login_with_wrong_password_shows_message(client, demo_user):
    response = client.post("/accounts/login/", {"username": "demo", "password": "wrong"})
    assert response.status_code == 200
    assert "Username or password is incorrect." in response.content.decode()


def test_login_redirects_to_map(client, demo_user):
    response = client.post("/accounts/login/", {"username": "demo", "password": "demo-pass-123!"})
    assert response.status_code == 302
    assert response["Location"] == "/"


def test_signup_page_renders_form(client, db):
    response = client.get("/accounts/signup/")
    assert response.status_code == 200
    html = response.content.decode()
    assert 'name="username"' in html
    assert 'name="password1"' in html
    assert 'name="password2"' in html
    assert 'href="/accounts/login/"' in html


def test_signup_creates_regular_user_logs_in_and_redirects(client, db):
    response = client.post("/accounts/signup/", VALID_SIGNUP)
    assert response.status_code == 302
    assert response["Location"] == "/"
    user = User.objects.get(username="newuser")
    assert not user.is_staff and not user.is_superuser
    assert client.get("/").status_code == 200  # logged in


@pytest.mark.parametrize(
    "changes, field",
    [
        ({"password2": "something-else-1!"}, "password2"),
        ({"username": "demo"}, "username"),
        ({"password1": "12345678", "password2": "12345678"}, "password2"),
    ],
)
def test_invalid_signup_rerenders_with_errors(client, demo_user, changes, field):
    response = client.post("/accounts/signup/", {**VALID_SIGNUP, **changes})
    assert response.status_code == 200
    assert response.context["form"].errors[field]
    html = response.content.decode()
    assert 'aria-invalid="true"' in html
    assert User.objects.count() == 1  # only demo


@pytest.mark.parametrize("url", ["/accounts/signup/", "/accounts/login/"])
def test_logged_in_user_is_redirected_away_from_auth_pages(logged_in, url):
    response = logged_in.get(url)
    assert response.status_code == 302
    assert response["Location"] == "/"


def test_logout_via_post_ends_session(logged_in):
    response = logged_in.post("/accounts/logout/")
    assert response.status_code == 302
    assert logged_in.get("/").status_code == 302


def test_map_page_explains_each_measure(logged_in):
    html = logged_in.get("/").content.decode()
    # One button next to the size toggles opens a panel with every measure.
    assert 'aria-label="What do these measures mean?"' in html
    assert "can draw at once" in html  # IT power
    assert "build and equip" in html  # capital cost
    assert "Nvidia H100" in html  # H100 equivalents
    # Each range in the filter menu has its own hint, hidden until opened.
    for key in ("power_mw", "capital_cost_busd", "h100e"):
        assert f'aria-controls="help-{key}"' in html
        assert f'id="help-{key}" hidden' in html


def test_size_toggles_have_short_labels_for_phones(logged_in):
    html = logged_in.get("/").content.decode()
    # Phones show the short label; screen readers always get the full one.
    for long, short in (("IT Power (MW)", "MW"), ("Capital cost ($B)", "$B")):
        assert f'<span class="label-long">{long}</span><span class="label-short" aria-hidden="true">{short}</span>' in html


def test_nearby_panel_can_clear_the_search_point(logged_in):
    html = logged_in.get("/").content.decode()
    # Hidden until a point is chosen; undoes the point and its results.
    assert '<button class="btn btn-outline-primary" type="button" id="clear-point" hidden>' in html


def test_search_box_has_a_keyboard_shortcut(logged_in):
    html = logged_in.get("/").content.decode()
    # A modifier key, not a single character: WCAG 2.1.4 Character Key Shortcuts.
    assert 'aria-keyshortcuts="Control+K Meta+K"' in html
    assert 'aria-keyshortcuts="/"' not in html


def test_radius_button_names_the_search(logged_in):
    html = logged_in.get("/").content.decode()
    assert 'id="run-within" disabled>Find within 500 km</button>' in html


def test_map_page_has_a_place_for_active_filter_chips(logged_in):
    html = logged_in.get("/").content.decode()
    # Filled by filters.js with one removable chip per active filter.
    assert '<div class="filter-chips" id="filter-chips" role="group" aria-label="Active filters" hidden></div>' in html


@pytest.mark.parametrize("url", ["/accounts/login/", "/accounts/signup/"])
def test_auth_page_link_arrows_are_hidden_from_screen_readers(client, db, url):
    html = client.get(url).content.decode()
    assert '<span aria-hidden="true">→</span>' in html


@pytest.mark.parametrize("url", ["/accounts/login/", "/accounts/signup/"])
def test_pages_declare_a_favicon(client, db, url):
    # Without one the browser asks for /favicon.ico and logs a 404.
    html = client.get(url).content.decode()
    assert '<link rel="icon" href="/static/img/favicon.svg" type="image/svg+xml">' in html


def test_nearby_results_say_when_filters_apply(logged_in):
    html = logged_in.get("/").content.decode()
    # Shown by filters.js when the search box or a filter limits the results.
    assert '<p class="small text-secondary mb-2" id="results-note" hidden>' in html
    assert "Only sites that match your search and filters." in html


@pytest.mark.parametrize("url", ["/accounts/login/", "/"])
def test_every_page_has_the_dark_mode_toggle(client, demo_user, url):
    if url == "/":
        client.force_login(demo_user)
    html = client.get(url).content.decode()
    # A toggle button with a text name; theme.js (in <head>, not deferred)
    # sets light or dark mode before the page is drawn.
    assert 'id="theme-toggle" aria-pressed="false"' in html
    assert '<span class="visually-hidden">Dark mode</span>' in html
    head = html.split("</head>")[0]
    assert "js/theme" in head and "defer" not in head.split("js/theme")[1].split(">")[0]


def test_map_scripts_load_in_order(logged_in):
    html = logged_in.get("/").content.decode()
    # Each file adds to window.AIDC and uses what earlier files added.
    names = ["core", "map", "filters", "nearby", "area", "layers", "ui"]
    positions = [html.index(f"js/{name}.") for name in names]
    assert positions == sorted(positions)


def test_area_tab_offers_drawing_and_a_keyboard_alternative(logged_in):
    html = logged_in.get("/").content.decode()
    assert 'id="tab-area"' in html and 'aria-controls="pane-area"' in html
    assert 'id="draw-polygon"' in html and 'id="draw-rectangle"' in html
    # Drawing needs a pointer; the visible map works as an area without one.
    assert '<button class="btn btn-outline-primary" type="button" id="area-from-view">Use map view as area</button>' in html
    assert "leaflet-draw@1.0.4/dist/leaflet.draw.js" in html and 'integrity="sha384-' in html


def test_area_tab_has_a_labelled_margin_field(logged_in):
    html = logged_in.get("/").content.decode()
    assert '<label class="form-label mb-1" for="area-km">Also include sites within (km)</label>' in html
    assert 'id="area-km" type="number" min="0" max="500"' in html
    assert 'aria-describedby="area-km-help area-km-error"' in html


def test_viewer_gets_no_edit_tab_or_editor_script(logged_in):
    html = logged_in.get("/").content.decode()
    assert 'id="tab-edit"' not in html and "js/editor." not in html


def test_editor_gets_the_edit_tab_without_delete(client, editor_user):
    client.force_login(editor_user)
    html = client.get("/").content.decode()
    assert 'id="tab-edit"' in html and 'id="site-form"' in html
    assert 'data-can-add="true"' in html and 'data-can-delete="false"' in html
    assert 'id="sf-delete"' not in html
    # Picking on the map needs a pointer; the coordinates can be typed.
    assert 'id="sf-lat"' in html and 'id="sf-lon"' in html and 'id="sf-pick"' in html
    assert html.index("js/ui.") < html.index("js/editor.")


def test_admin_can_also_delete(client, staff_user):
    client.force_login(staff_user)
    html = client.get("/").content.decode()
    assert 'data-can-delete="true"' in html and 'id="sf-delete"' in html


def test_analytics_page_needs_a_login(client, db):
    response = client.get("/analytics/")
    assert response.status_code == 302 and "/accounts/login/" in response["Location"]


def test_analytics_page_has_charts_with_tables(logged_in):
    html = logged_in.get("/analytics/").content.decode()
    for name in ["owners", "countries", "sites", "searches"]:
        assert f'id="chart-{name}" role="img"' in html
        assert f'id="table-{name}"><summary>Show as table</summary>' in html
    assert "chart.js@4.5.1/dist/chart.umd.min.js" in html and 'integrity="sha384-' in html
    assert html.index("chart.umd.min.js") < html.index("js/analytics.")


def test_header_links_mark_the_current_page(logged_in):
    html = logged_in.get("/analytics/").content.decode()
    assert '<a href="/analytics/" aria-current="page">Charts</a>' in html
    assert '<a href="/">Map</a>' in html
    html = logged_in.get("/").content.decode()
    assert '<a href="/" aria-current="page">Map</a>' in html


def test_analytics_page_has_the_hub_user_and_density_charts(logged_in):
    html = logged_in.get("/analytics/").content.decode()
    assert 'id="stats-filters"' not in html
    for name in ["hubs", "users", "density"]:
        assert f'id="chart-{name}" role="img"' in html and f'id="table-{name}"' in html
