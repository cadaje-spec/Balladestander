(function () {
  "use strict";

  const cfg = window.BALADESTANDER_CONFIG;
  const supabaseReady =
    cfg.SUPABASE_URL.startsWith("https://") &&
    !cfg.SUPABASE_URL.includes("DIT-PROJEKT") &&
    !cfg.SUPABASE_ANON_KEY.startsWith("INDSAET") &&
    window.supabase;

  const sb = supabaseReady ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null;

  const ocmConfigured = !cfg.OPEN_CHARGE_MAP_API_KEY.startsWith("INDSAET");

  const map = L.map("map").setView(cfg.MAP_CENTER, cfg.MAP_ZOOM);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(map);

  const layer = L.layerGroup().addTo(map);
  let stations = [];
  let reportsByStation = {};
  let activeStation = null;

  const POWER_TIERS = [
    { max: 22, color: "#60a5fa", label: "AC langsom" },
    { max: 50, color: "#34d399", label: "AC hurtig / DC lav" },
    { max: 100, color: "#fbbf24", label: "DC hurtig" },
    { max: 150, color: "#fb923c", label: "DC hurtig+" },
    { max: Infinity, color: "#f87171", label: "HUC / ultra-hurtig" }
  ];

  function tierFor(kw) {
    return POWER_TIERS.find((t) => kw <= t.max) || POWER_TIERS[POWER_TIERS.length - 1];
  }

  function ratioClass(ratio) {
    if (ratio >= 0.9) return "good";
    if (ratio >= 0.6) return "mid";
    return "bad";
  }

  function ratioText(ratio) {
    const pct = Math.round(ratio * 100);
    if (pct >= 90) return `${pct}% af skiltet effekt – som forventet`;
    if (pct >= 60) return `${pct}% af skiltet effekt – under forventning`;
    return `${pct}% af skiltet effekt – markant under skiltet`;
  }

  function connLabel(conn) {
    const type = (conn.ConnectionType && conn.ConnectionType.Title) || "Ukendt stik";
    const kw = conn.PowerKW ? ` – ${conn.PowerKW} kW` : "";
    return `${type}${kw}`;
  }

  const DK_BOXES = [
    [57.9, 7.9, 54.4, 13.2],
    [55.4, 14.5, 54.8, 15.3]
  ];

  function ocmUrl(bbox) {
    const params = new URLSearchParams({
      output: "json",
      countrycode: cfg.COUNTRY_CODE,
      maxresults: String(cfg.MAX_RESULTS),
      compact: "true",
      verbose: "false",
      key: cfg.OPEN_CHARGE_MAP_API_KEY
    });
    if (bbox) {
      const [n, w, s, e] = bbox;
      params.set("boundingbox", `(${n},${w}),(${s},${e})`);
    }
    return `${cfg.OCM_BASE_URL}?${params}`;
  }

  async function fetchPois(bbox, depth) {
    const res = await fetch(ocmUrl(bbox));
    if (!res.ok) throw new Error(`Open Charge Map svarerede ${res.status}`);
    const items = await res.json();
    if (items.length >= cfg.MAX_RESULTS && depth < 4) {
      const [n, w, s, e] = bbox;
      const midLat = (n + s) / 2;
      const midLon = (w + e) / 2;
      const quadrants = [
        [n, w, midLat, midLon],
        [n, midLon, midLat, e],
        [midLat, w, s, midLon],
        [midLat, midLon, s, e]
      ];
      const subResults = await Promise.all(quadrants.map((q) => fetchPois(q, depth + 1)));
      return subResults.flat();
    }
    return items;
  }

  async function loadStations() {
    if (!ocmConfigured) {
      showPanelMessage(
        "Open Charge Map API-nøgle mangler. Opret en gratis nøgle på openchargemap.org og indsæt den i js/config.js."
      );
      return;
    }
    const boxResults = await Promise.all(DK_BOXES.map((b) => fetchPois(b, 0)));
    const byUuid = new Map();
    boxResults.flat().forEach((p) => {
      if (p.UUID && !byUuid.has(p.UUID)) byUuid.set(p.UUID, p);
    });
    stations = [...byUuid.values()].filter(
      (p) => p.AddressInfo && p.AddressInfo.Latitude && p.AddressInfo.Longitude
    );
    renderMarkers();
  }

  function maxPowerOf(station) {
    return station.Connections.reduce((m, c) => Math.max(m, c.PowerKW || 0), 0);
  }

  function renderMarkers() {
    layer.clearLayers();
    const minKw = Number(document.getElementById("min-power").value);
    stations.forEach((s) => {
      const maxKw = maxPowerOf(s);
      if (maxKw < minKw) return;
      const tier = tierFor(maxKw);
      const marker = L.circleMarker([s.AddressInfo.Latitude, s.AddressInfo.Longitude], {
        radius: 6,
        color: tier.color,
        fillColor: tier.color,
        fillOpacity: 0.85,
        weight: 1
      });
      marker.bindTooltip(
        `${s.AddressInfo.Title || "Ladestander"}<br>${maxKw || "?"} kW · ${tier.label}`
      );
      marker.on("click", () => openPanel(s));
      layer.addLayer(marker);
    });
  }

  async function loadReports() {
    if (!sb) {
      reportsByStation = {};
      return;
    }
    const { data, error } = await sb
      .from("power_reports")
      .select("station_uuid, station_title, connection_label, advertised_kw, actual_kw, vehicle, created_at")
      .order("created_at", { ascending: false })
      .limit(5000);
    if (error) {
      console.error("Kunne ikke hente rapporter:", error.message);
      reportsByStation = {};
      return;
    }
    reportsByStation = {};
    data.forEach((r) => {
      if (!reportsByStation[r.station_uuid]) reportsByStation[r.station_uuid] = [];
      reportsByStation[r.station_uuid].push(r);
    });
  }

  function reportsFor(station, label) {
    const all = reportsByStation[station.UUID] || [];
    const list = label ? all.filter((r) => r.connection_label === label) : all;
    if (!list.length) return null;
    const avg = list.reduce((s, r) => s + Number(r.actual_kw), 0) / list.length;
    return { avg, count: list.length, list };
  }

  function openPanel(station) {
    activeStation = station;
    const addr = station.AddressInfo;
    const lines = [addr.AddressLine1, addr.Town, addr.Postcode].filter(Boolean).join(", ");
    const operator = station.OperatorInfo ? station.OperatorInfo.Title : null;

    const rows = (station.Connections || [])
      .map((c) => {
        const label = connLabel(c);
        const rep = reportsFor(station, label);
        const kw = c.PowerKW || 0;
        let inner = `<div class="head"><strong>${label}</strong></div>`;
        if (rep && kw > 0) {
          const ratio = rep.avg / kw;
          const pct = Math.round(ratio * 100);
          inner += `
            <div class="bar-wrap"><div class="bar"><div style="width:${Math.min(pct, 100)}%"></div></div></div>
            <div class="ratio ${ratioClass(ratio)}">${ratioText(ratio)} · ${rep.count} rapport${rep.count > 1 ? "er" : ""}</div>`;
        } else if (kw > 0) {
          inner += `<div class="ratio unknown">Ingen rapporter endnu – vær den første!</div>`;
        }
        return `<div class="power-row">${inner}</div>`;
      })
      .join("");

    const reportsList = (() => {
      const all = reportsByStation[station.UUID] || [];
      if (!all.length) return "";
      const items = all
        .slice(0, 8)
        .map(
          (r) =>
            `<li>${Number(r.actual_kw)} kW mod ${r.advertised_kw} kW${
              r.vehicle ? ` · ${r.vehicle}` : ""
            }</li>`
        )
        .join("");
      return `<div class="reports-list">Seneste rapporter:<ul>${items}</ul></div>`;
    })();

    const options = (station.Connections || [])
      .map((c, i) => `<option value="${i}">${connLabel(c)}</option>`)
      .join("");

    document.getElementById("panel-content").innerHTML = `
      <h2>${station.AddressInfo.Title || "Ladestander"}</h2>
      <div class="meta">${operator ? operator + " · " : ""}${lines || "Ukendt placering"}</div>
      ${rows || '<div class="ratio unknown">Ingen effektdata for denne stander.</div>'}
      ${reportsList}
      <form id="report-form" class="report-form">
        <h3>Rapportér din reelle effekt</h3>
        <label for="rf-conn">Stik du brugte</label>
        <select id="rf-conn">${options}</select>
        <label for="rf-actual">Hvad ladede du reelt med? (kW)</label>
        <input id="rf-actual" type="number" step="0.1" min="0" max="500" required placeholder="fx 43.5" />
        <label for="rf-vehicle">Bil (valgfri)</label>
        <input id="rf-vehicle" type="text" maxlength="60" placeholder="fx Kia EV6" />
        <button type="submit">Indrapportér</button>
        <div id="form-msg" class="form-msg"></div>
      </form>
    `;

    document.getElementById("panel").classList.remove("hidden");
    document.getElementById("panel-close").onclick = closePanel;

    const connSelect = document.getElementById("rf-conn");
    const updateAdvertised = () => {
      const conn = (station.Connections || [])[connSelect.value];
      document.getElementById("rf-actual").placeholder = conn && conn.PowerKW
        ? `skiltet: ${conn.PowerKW} kW – hvad fik du?`
        : "fx 43.5";
    };
    connSelect.addEventListener("change", updateAdvertised);
    updateAdvertised();

    document.getElementById("report-form").addEventListener("submit", submitReport);
  }

  function closePanel() {
    document.getElementById("panel").classList.add("hidden");
    activeStation = null;
  }

  function showPanelMessage(text) {
    document.getElementById("panel-content").innerHTML = `
      <h2>Opsætning påkrævet</h2><div class="meta">${text}</div>`;
    document.getElementById("panel").classList.remove("hidden");
  }

  async function submitReport(e) {
    e.preventDefault();
    if (!sb) {
      setFormMsg("Delt rapportering kræver en Supabase-opsætning (se README.md).", "err");
      return;
    }
    const btn = e.target.querySelector("button[type=submit]");
    btn.disabled = true;
    const conn = (activeStation.Connections || [])[document.getElementById("rf-conn").value] || {};
    const actualKw = Number(document.getElementById("rf-actual").value);
    const vehicle = document.getElementById("rf-vehicle").value.trim();
    const { error } = await sb.from("power_reports").insert({
      station_uuid: activeStation.UUID,
      station_title: activeStation.AddressInfo.Title || null,
      connection_label: connLabel(conn),
      advertised_kw: conn.PowerKW || null,
      actual_kw: actualKw,
      vehicle: vehicle || null
    });
    btn.disabled = false;
    if (error) {
      setFormMsg("Kunne ikke gemme rapporten: " + error.message, "err");
      return;
    }
    await loadReports();
    openPanel(activeStation);
    setFormMsg("Tak! Din rapport er gemt ✅", "ok");
  }

  function setFormMsg(text, cls) {
    const el = document.getElementById("form-msg");
    if (el) {
      el.textContent = text;
      el.className = "form-msg " + cls;
    }
  }

  document.getElementById("min-power").addEventListener("change", renderMarkers);

  document.getElementById("locate").addEventListener("click", () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => map.setView([pos.coords.latitude, pos.coords.longitude], 14),
      () => alert("Kunne ikke hente din position."),
      { enableHighAccuracy: true, timeout: 8000 }
    );
  });

  let searchTimer = null;
  document.getElementById("search").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    if (q.length < 3) return;
    searchTimer = setTimeout(async () => {
      const url = `https://nominatim.openstreetmap.org/search?format=json&countrycodes=dk&limit=1&q=${encodeURIComponent(q)}`;
      try {
        const res = await fetch(url, { headers: { "Accept-Language": "da" } });
        const data = await res.json();
        if (data && data[0]) map.setView([Number(data[0].lat), Number(data[0].lon)], 13);
      } catch (err) {
        console.error("Søgning fejlede:", err);
      }
    }, 500);
  });

  (async function init() {
    try {
      await Promise.all([loadStations(), loadReports()]);
      if (activeStation) openPanel(activeStation);
    } catch (err) {
      showPanelMessage("Kunne ikke hente ladestationsdata: " + err.message);
    }
  })();
})();
