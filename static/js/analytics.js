/* Analytics page: headline numbers and four Chart.js charts from
 * /api/stats/. Each chart has a table with the same numbers (Show as
 * table), so no figure is only in a picture. Colours come from the theme
 * tokens in app.css and follow light and dark mode.
 */
"use strict";

(() => {
  const $ = (selector) => document.querySelector(selector);
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** Create an element. Strings in children become text nodes (never HTML). */
  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attrs)) {
      if (name === "class") node.className = value;
      else node.setAttribute(name, value);
    }
    node.append(...children.flat());
    return node;
  }

  const number = (n) => Math.round(n).toLocaleString("en");
  const fmtMW = (mw) => `${number(mw)} MW`;
  const fmtCost = (busd) => `$${busd.toFixed(1)}B`;
  function shortCount(n) {
    if (n >= 1e6) return `${Number((n / 1e6).toFixed(2))}M`;
    if (n >= 1e3) return `${number(n / 1e3)}k`;
    return number(n);
  }
  const dayLabel = new Intl.DateTimeFormat("en-IE", { day: "numeric", month: "short", timeZone: "UTC" });
  const formatDay = (iso) => dayLabel.format(new Date(`${iso}T00:00:00Z`));

  // ---- Theme ----------------------------------------------------------

  /** Chart colours from the CSS tokens of the current mode. */
  function theme() {
    const css = getComputedStyle(document.documentElement);
    const token = (name) => css.getPropertyValue(name).trim();
    return {
      mark: token("--app-chart"),
      ink: token("--app-ink"),
      muted: token("--app-muted"),
      grid: token("--app-border"),
      surface: token("--app-surface"),
    };
  }

  /** Options every chart shares: recessive grid, theme text, one tooltip style. */
  function baseOptions(colours) {
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: reduceMotion ? false : { duration: 300 },
      plugins: {
        legend: { display: false }, // one series per chart: the title names it
        tooltip: {
          backgroundColor: colours.surface,
          titleColor: colours.ink,
          bodyColor: colours.ink,
          borderColor: colours.grid,
          borderWidth: 1,
          padding: 8,
          displayColors: false,
        },
      },
    };
  }

  function axis(colours, title, { grid = true, integer = false } = {}) {
    return {
      beginAtZero: true,
      title: title ? { display: true, text: title, color: colours.muted } : { display: false },
      ticks: { color: colours.muted, precision: integer ? 0 : undefined },
      grid: { display: grid, color: colours.grid },
      border: { color: colours.grid },
    };
  }

  // ---- Charts ---------------------------------------------------------

  /** Writes each bar's value just past its end, in the text colour. A few
   * bars are so much bigger than the rest (the United States has most of
   * the MW) that the small ones are hard to see; the label still gives
   * their value. */
  const valueLabels = {
    id: "valueLabels",
    afterDatasetsDraw(chart, _args, options) {
      const { ctx } = chart;
      ctx.save();
      ctx.fillStyle = options.color;
      ctx.font = `12px ${Chart.defaults.font.family}`;
      ctx.textBaseline = "middle";
      chart.getDatasetMeta(0).data.forEach((bar, i) => {
        ctx.fillText(options.format(chart.data.datasets[0].data[i]), bar.x + 6, bar.y);
      });
      ctx.restore();
    },
  };

  /** Horizontal bars: long names read best on the vertical axis. */
  function barChart(canvas, labels, values, colours, { title, format, details = null }) {
    return new Chart(canvas, {
      type: "bar",
      data: {
        labels,
        datasets: [{
          data: values,
          backgroundColor: colours.mark,
          borderRadius: 4,
          borderSkipped: "start", // round only the data end, square at the baseline
          maxBarThickness: 18,
        }],
      },
      plugins: [valueLabels],
      options: {
        ...baseOptions(colours),
        indexAxis: "y",
        scales: {
          x: { ...axis(colours, title), grace: "18%" }, // room for the value labels
          y: { ...axis(colours, null, { grid: false }), ticks: { color: colours.ink, autoSkip: false } },
        },
        plugins: {
          ...baseOptions(colours).plugins,
          tooltip: {
            ...baseOptions(colours).plugins.tooltip,
            callbacks: {
              label: (item) => format(item.raw),
              afterLabel: (item) => (details ? details(item.dataIndex) : ""),
            },
          },
          valueLabels: { color: colours.ink, format: (value) => number(value) },
        },
      },
    });
  }

  function scatterChart(canvas, sites, colours) {
    return new Chart(canvas, {
      type: "scatter",
      data: {
        datasets: [{
          data: sites.map((s) => ({ x: s.power_mw, y: s.capital_cost_busd, name: s.name, owner: s.owner })),
          backgroundColor: colours.mark,
          borderColor: colours.surface, // a ring keeps overlapping dots apart
          borderWidth: 2,
          pointRadius: 5,
          pointHoverRadius: 7,
          pointHitRadius: 8,
        }],
      },
      options: {
        ...baseOptions(colours),
        // Only the dot under the pointer: many sites lie close together.
        interaction: { mode: "nearest", intersect: true },
        scales: { x: axis(colours, "IT power (MW)"), y: axis(colours, "Capital cost ($ billion)") },
        plugins: {
          ...baseOptions(colours).plugins,
          tooltip: {
            ...baseOptions(colours).plugins.tooltip,
            callbacks: {
              title: (items) => items[0].raw.name,
              label: (item) => [`Owner: ${item.raw.owner}`, `${fmtMW(item.raw.x)} · ${fmtCost(item.raw.y)}`],
            },
          },
        },
      },
    });
  }

  function searchesChart(canvas, days, colours) {
    return new Chart(canvas, {
      type: "bar",
      data: {
        labels: days.map((d) => formatDay(d.date)),
        datasets: [{
          data: days.map((d) => d.count),
          backgroundColor: colours.mark,
          borderRadius: 4,
          borderSkipped: "start",
          maxBarThickness: 18,
        }],
      },
      options: {
        ...baseOptions(colours),
        scales: {
          x: { ...axis(colours, null, { grid: false }), ticks: { color: colours.muted, maxRotation: 0, autoSkipPadding: 12 } },
          y: axis(colours, "Searches", { integer: true }),
        },
        plugins: {
          ...baseOptions(colours).plugins,
          tooltip: {
            ...baseOptions(colours).plugins.tooltip,
            callbacks: { label: (item) => `${item.raw} ${item.raw === 1 ? "search" : "searches"}` },
          },
        },
      },
    });
  }

  // ---- Tables ---------------------------------------------------------

  /** The chart's numbers as a table, inside its "Show as table". */
  function fillTable(details, caption, columns, rows) {
    details.querySelector(".chart-table-scroll")?.remove();
    const body = rows.length
      ? rows.map(([head, ...cells]) =>
          el("tr", {}, el("th", { scope: "row" }, head), cells.map((c) => el("td", { class: "text-end" }, c))))
      : [el("tr", {}, el("td", { colspan: String(columns.length) }, "None."))];
    const table = el(
      "table",
      { class: "table table-sm mb-0" },
      el("caption", { class: "visually-hidden" }, caption),
      el("thead", {}, el("tr", {}, columns.map((c, i) => el("th", { scope: "col", class: i ? "text-end" : "" }, c)))),
      el("tbody", {}, body),
    );
    details.append(el("div", { class: "chart-table-scroll", tabindex: "0", role: "region", "aria-label": caption }, table));
  }

  // ---- Derived numbers ------------------------------------------------

  const hubLabel = (hub) => `${hub.largest_site} +${hub.site_count - 1}`;
  const density = () =>
    data.efficiency.filter((row) => row.h100e_per_mw !== null).sort((a, b) => b.h100e_per_mw - a.h100e_per_mw);

  /** Capital cost per MW of the running sites: one value when Epoch AI
   * used the same rate for every site (it does), else the average. */
  function costPerMW() {
    const rates = data.sites.map((s) => (s.capital_cost_busd * 1000) / s.power_mw);
    if (!rates.length) return null;
    const total = data.sites.reduce((sum, s) => sum + s.capital_cost_busd, 0) * 1000;
    const mw = data.sites.reduce((sum, s) => sum + s.power_mw, 0);
    const same = Math.max(...rates) - Math.min(...rates) < 0.01;
    return { value: total / mw, same };
  }

  // ---- Page -----------------------------------------------------------

  function showTotals(t) {
    $("#stat-sites").textContent = number(t.site_count);
    $("#site-count").textContent = number(t.site_count);
    $("#stat-running").textContent = `${number(t.operational_count)} running`;
    $("#stat-mw").textContent = fmtMW(t.total_mw);
    $("#stat-cost").textContent = fmtCost(t.total_cost_busd);
    $("#stat-h100e").textContent = shortCount(t.total_h100e);
    $("#stat-countries").textContent = number(t.country_count);
    $("#stat-owners").textContent = number(t.owner_count);
    const rate = costPerMW();
    const rateText = rate ? `$${rate.value.toFixed(1)}M per MW` : "";
    $("#stat-cost-per-mw").textContent = rate ? `${rateText}${rate.same ? " at every site" : " on average"}` : "";
    $("#cost-per-mw-note").textContent = rate && rate.same
      ? `${rateText} for every site`
      : "the same amount per MW for every site";
    $("#stat-tiles").hidden = false;
  }

  let charts = [];
  let data = null;

  function drawCharts() {
    charts.forEach((chart) => chart.destroy());
    const colours = theme();
    const { owners, countries, sites, area_searches: days, users, hubs } = data;
    const mw = { title: "IT power (MW)", format: fmtMW };
    const dense = density();
    charts = [
      barChart($("#chart-owners"), owners.map((o) => o.owner), owners.map((o) => o.total_mw), colours, mw),
      barChart($("#chart-countries"), countries.map((c) => c.country_name), countries.map((c) => c.total_mw), colours, mw),
      scatterChart($("#chart-sites"), sites, colours),
      barChart($("#chart-hubs"), hubs.map(hubLabel), hubs.map((h) => h.total_mw), colours, {
        ...mw,
        // The tooltip lists the sites in the hub.
        details: (i) => [`${hubs[i].country || "No country"} · ${hubs[i].site_count} sites:`, ...hubs[i].sites.map((name) => `• ${name}`)],
      }),
      barChart($("#chart-users"), users.map((u) => u.user), users.map((u) => u.total_mw), colours, mw),
      barChart($("#chart-density"), dense.map((d) => d.owner), dense.map((d) => d.h100e_per_mw), colours, {
        title: "H100 equivalents per MW",
        format: (v) => `${number(v)} H100e per MW`,
      }),
      searchesChart($("#chart-searches"), days, colours),
    ];
  }

  /** A one-sentence description of each chart for screen readers; the full
   * numbers are in its table. */
  function describe() {
    const { owners, countries, sites, area_searches: days, users, hubs } = data;
    const dense = density();
    const total = days.reduce((sum, d) => sum + d.count, 0);
    const label = (id, text) => $(id).setAttribute("aria-label", `${text} The numbers are in the table below.`);
    label("#chart-owners", owners.length
      ? `Bar chart of the top ${owners.length} owners by IT power. ${owners[0].owner} has the most, ${fmtMW(owners[0].total_mw)}.`
      : "Bar chart of owners by IT power: no data.");
    label("#chart-countries", countries.length
      ? `Bar chart of ${countries.length} countries by IT power. ${countries[0].country_name} has the most, ${fmtMW(countries[0].total_mw)}.`
      : "Bar chart of countries by IT power: no data.");
    label("#chart-sites", `Scatter chart of capital cost against IT power for ${sites.length} running sites.`);
    label("#chart-hubs", hubs.length
      ? `Bar chart of ${hubs.length} hubs of sites within 50 km of each other. The biggest, around ${hubs[0].largest_site}, has ${hubs[0].site_count} sites and ${fmtMW(hubs[0].total_mw)}.`
      : "Bar chart of hubs: no two sites lie within 50 km of each other.");
    label("#chart-users", users.length
      ? `Bar chart of the top ${users.length} users by IT power. ${users[0].user} uses the most, ${fmtMW(users[0].total_mw)}.`
      : "Bar chart of users by IT power: no site lists its users.");
    label("#chart-density", dense.length
      ? `Bar chart of H100 equivalents per MW for ${dense.length} owners. ${dense[0].owner} has the most, ${number(dense[0].h100e_per_mw)}.`
      : "Bar chart of H100 equivalents per MW: no data.");
    label("#chart-searches", `Bar chart of area searches per day over the last ${days.length} days: ${total} in total.`);
  }

  function tables() {
    const { owners, countries, sites, area_searches: days, users, hubs } = data;
    fillTable($("#table-owners"), "IT power of the top 10 owners", ["Owner", "MW", "Sites"],
      owners.map((o) => [o.owner, number(o.total_mw), String(o.site_count)]));
    fillTable($("#table-countries"), "IT power by country", ["Country", "MW", "Sites"],
      countries.map((c) => [c.country_name, number(c.total_mw), String(c.site_count)]));
    fillTable($("#table-sites"), "Capital cost and IT power per running site", ["Site", "MW", "Cost ($B)"],
      [...sites].sort((a, b) => b.power_mw - a.power_mw).map((s) => [s.name, number(s.power_mw), s.capital_cost_busd.toFixed(1)]));
    fillTable($("#table-hubs"), "Biggest hubs of sites within 50 km of each other", ["Largest site", "Country", "MW", "Sites in the hub"],
      hubs.map((h) => [h.largest_site, h.country || "—", number(h.total_mw), h.sites.join(", ")]));
    fillTable($("#table-users"), "IT power of the top 10 users", ["User", "MW", "Sites"],
      users.map((u) => [u.user, number(u.total_mw), String(u.site_count)]));
    fillTable($("#table-density"), "H100 equivalents per MW by owner", ["Owner", "H100e per MW"],
      density().map((d) => [d.owner, number(d.h100e_per_mw)]));
    fillTable($("#table-searches"), "Area searches per day", ["Day", "Searches"],
      days.map((d) => [formatDay(d.date), String(d.count)]));
  }

  async function load() {
    let response;
    try {
      const init = { headers: { Accept: "application/json" } };
      // The mobile app sets AIDC_CLIENT: its fetch adds the API address and token.
      response = window.AIDC_CLIENT
        ? await window.AIDC_CLIENT.fetch("/api/stats/", init)
        : await fetch("/api/stats/", { ...init, credentials: "same-origin" });
    } catch {
      response = null;
    }
    $("#stats-loading").hidden = true;
    const failure = !response
      ? "Cannot reach the server. Check your connection and try again."
      : response.status === 401 || response.status === 403
        ? "Your session has ended. Please sign in again."
        : !response.ok
          ? "The numbers could not be loaded. Please reload the page."
          : null;
    if (failure) {
      $("#stats-error").textContent = `⚠ ${failure}`;
      $("#stats-error").hidden = false;
      return;
    }
    data = await response.json();
    showTotals(data.totals);
    $("#charts").hidden = false; // before drawing: a hidden canvas has no size
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    drawCharts();
    describe();
    tables();
  }

  // Redraw with the other mode's colours when the theme changes.
  document.addEventListener("aidc:themechange", () => {
    if (data) drawCharts();
  });

  load();
})();
