(function () {
  "use strict";

  const cfg = window.BALADESTANDER_CONFIG;
  const supabaseReady =
    cfg.SUPABASE_URL.startsWith("https://") &&
    !cfg.SUPABASE_URL.includes("DIT-PROJEKT") &&
    !cfg.SUPABASE_ANON_KEY.startsWith("INDSAET") &&
    window.supabase;

  const sb = supabaseReady ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null;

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

  function connLabel(conn) {
    const type = (conn.ConnectionType && conn.ConnectionType.Title) || "Ukendt stik";
    const kw = conn.PowerKW ? ` – ${conn.PowerKW} kW` : "";
    return `${type}${kw}`;
  }

  async function loadStations() {
    const res = await fetch(cfg.DATA_URL, { cache: "no-cache" });
    if (!res.ok) throw new Error(`Kunne ikke hente ladepunkter (${res.status})`);
    const raw = await res.json();
    stations = normalizeDataset(raw);
    renderMarkers();
  }

  function normalizeDataset(raw) {
    const cols = raw.columns || [];
    const col = (name) => cols.indexOf(name);
    const i = {
      operator: col("Operatør"),
      title: col("Stationsnavn"),
      address: col("Adresse"),
      zip: col("Postnr"),
      city: col("By"),
      lat: col("Breddegrad"),
      lon: col("Længdegrad"),
      evse: col("EVSE-ID"),
      kw: col("Maks. effekt (kW)"),
      acdc: col("AC/DC"),
      status: col("Status")
    };
    if (i.lat < 0 || i.lon < 0 || i.kw < 0) {
      throw new Error("Datasættet har ikke det forventede format (kolonner mangler).");
    }
    const byStation = new Map();
    (raw.data || []).forEach((row) => {
      if (i.status >= 0 && row[i.status] && row[i.status] !== "I drift") return;
      const lat = row[i.lat];
      const lon = row[i.lon];
      if (typeof lat !== "number" || typeof lon !== "number") return;
      const key = `${row[i.title] || row[i.operator]}|${row[i.address] || ""}|${row[i.zip] || ""}`;
      let s = byStation.get(key);
      if (!s) {
        s = {
          UUID: key,
          AddressInfo: {
            Title: row[i.title] || row[i.operator],
            AddressLine1: row[i.address],
            Town: row[i.city],
            Postcode: row[i.zip],
            Latitude: lat,
            Longitude: lon
          },
          OperatorInfo: { Title: row[i.operator] },
          Connections: []
        };
        byStation.set(key, s);
      }
      const kw = row[i.kw] || 0;
      const label = row[i.acdc] || "Ukendt";
      const exists = s.Connections.some((c) => c.ConnectionType.Title === label && c.PowerKW === kw);
      if (!exists) {
        s.Connections.push({ ConnectionType: { Title: label }, PowerKW: kw });
      }
    });
    return [...byStation.values()];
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
    const values = list.map((r) => Number(r.actual_kw)).sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    const median = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
    return { median, count: list.length, list };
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
          const ratio = rep.median / kw;
          const pct = Math.round(ratio * 100);
          const median = rep.median.toFixed(1).replace(".", ",");
          const countTxt = `${rep.count} måling${rep.count > 1 ? "er" : ""}`;
          inner += `
            <div class="bar-wrap"><div class="bar"><div style="width:${Math.min(pct, 100)}%"></div></div></div>
            <div class="ratio ${ratioClass(ratio)}">Typisk <strong>${median} kW</strong> mod ${kw} kW · ${pct}% · ${countTxt}</div>`;
        } else if (kw > 0) {
          inner += `<div class="ratio unknown">Ingen målinger endnu – vær den første!</div>`;
        }
        return `<div class="power-row">${inner}</div>`;
      })
      .join("");

    const reportsList = (() => {
      const all = reportsByStation[station.UUID] || [];
      if (!all.length) return "";
      const items = all
        .slice(0, 8)
        .map((r) => {
          const parts = [`${Number(r.actual_kw)} kW mod ${r.advertised_kw} kW`];
          if (r.battery_pct != null) parts.push(`${r.battery_pct} % batteri`);
          if (r.preheated === true) parts.push("forvarmet");
          else if (r.preheated === false) parts.push("koldt");
          if (r.shared === true) parts.push("delt effekt");
          if (r.vehicle) parts.push(r.vehicle);
          return `<li>${parts.join(" · ")}</li>`;
        })
        .join("");
      return `<div class="reports-list">Seneste rapporter:<ul>${items}</ul></div>`;
    })();

    const options = (station.Connections || [])
      .map((c, i) => `<option value="${i}">${connLabel(c)}</option>`)
      .join("");

    document.getElementById("panel-content").innerHTML = `
      <h2>${station.AddressInfo.Title || "Ladestander"}</h2>
      <div class="meta">${operator ? operator + " · " : ""}${lines || "Ukendt placering"}</div>
      <div class="nav-row">
        <a href="https://www.google.com/maps/dir/?api=1&destination=${station.AddressInfo.Latitude},${station.AddressInfo.Longitude}&travelmode=driving" target="_blank" rel="noopener">Google Maps</a>
        <a href="https://maps.apple.com/?daddr=${station.AddressInfo.Latitude},${station.AddressInfo.Longitude}&dirflg=d" target="_blank" rel="noopener">Apple Maps</a>
        <button type="button" id="share-btn" class="nav-share" title="Kopiér link til standeren">🔗 Del</button>
      </div>
      ${rows || '<div class="ratio unknown">Ingen effektdata for denne stander.</div>'}
      ${reportsList}
      <form id="report-form" class="report-form">
        <h3>Rapportér din reelle effekt</h3>
        <label for="rf-conn">Stik du brugte</label>
        <select id="rf-conn">${options}</select>
        <label for="rf-actual">Maks. ladeeffekt – hvad var det højeste tal du så? (kW)</label>
        <input id="rf-actual" type="number" step="0.1" min="0" max="500" required placeholder="fx 43.5" />
        <label for="rf-soc">Batteriniveau ved målingen (%)</label>
        <div class="soc-row">
          <input id="rf-soc" type="range" min="0" max="100" step="1" value="50" />
          <span id="rf-soc-val">50 %</span>
        </div>
        <label>Batteriet forvarmet?</label>
        <div class="choice-row" role="radiogroup" aria-label="Batteriet forvarmet">
          <label><input type="radio" name="rf-pre" value="ja" /> Ja</label>
          <label><input type="radio" name="rf-pre" value="nej" /> Nej</label>
          <label><input type="radio" name="rf-pre" value="vedikke" checked /> Ved ikke</label>
        </div>
        <label>Ladede andre biler samtidig?</label>
        <div class="choice-row" role="radiogroup" aria-label="Andre biler ladede samtidig">
          <label><input type="radio" name="rf-shared" value="ja" /> Ja</label>
          <label><input type="radio" name="rf-shared" value="nej" /> Nej</label>
          <label><input type="radio" name="rf-shared" value="vedikke" checked /> Ved ikke</label>
        </div>
        <label for="rf-vehicle">Bil (valgfri)</label>
        <input id="rf-vehicle" type="text" maxlength="60" placeholder="fx Kia EV6" />
        <button type="submit">Indrapportér</button>
        <div id="form-msg" class="form-msg"></div>
      </form>
    `;

    document.getElementById("panel").classList.remove("hidden");
    document.getElementById("panel-close").onclick = closePanel;
    history.replaceState(null, "", `${location.pathname}?station=${encodeURIComponent(activeStation.UUID)}`);

    const connSelect = document.getElementById("rf-conn");
    const updateAdvertised = () => {
      const conn = (station.Connections || [])[connSelect.value];
      document.getElementById("rf-actual").placeholder = conn && conn.PowerKW
        ? `skiltet: ${conn.PowerKW} kW – hvad fik du?`
        : "fx 43.5";
    };
    connSelect.addEventListener("change", updateAdvertised);
    updateAdvertised();

    const shareBtn = document.getElementById("share-btn");
    if (shareBtn) {
      shareBtn.onclick = async () => {
        const url = `${location.origin}${location.pathname}?station=${encodeURIComponent(activeStation.UUID)}`;
        try {
          if (navigator.share) {
            await navigator.share({ title: activeStation.AddressInfo.Title || "Ladestander", url });
            return;
          }
          await navigator.clipboard.writeText(url);
          shareBtn.textContent = "Kopieret ✓";
          setTimeout(() => (shareBtn.textContent = "🔗 Del"), 2000);
        } catch (_) {}
      };
    }

    const socInput = document.getElementById("rf-soc");
    socInput.addEventListener("input", () => {
      document.getElementById("rf-soc-val").textContent = `${socInput.value} %`;
    });

    document.getElementById("report-form").addEventListener("submit", submitReport);
  }

  function closePanel() {
    document.getElementById("panel").classList.add("hidden");
    activeStation = null;
    history.replaceState(null, "", location.pathname);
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
    const conn = (activeStation.Connections || [])[document.getElementById("rf-conn").value] || {};
    const actualKw = Number(document.getElementById("rf-actual").value);
    if (conn.PowerKW > 0 && actualKw > conn.PowerKW) {
      setFormMsg(`Skiltet maksimum er ${conn.PowerKW} kW – tallet kan ikke være højere. Er du sikker på, at du aflæste det rigtige stik/stander?`, "err");
      return;
    }
    const lastReportAt = Number(localStorage.getItem("lastReportAt") || 0);
    const sinceLast = Date.now() - lastReportAt;
    if (sinceLast < 60000) {
      setFormMsg(`Vent venligst ${Math.ceil((60000 - sinceLast) / 1000)} sekunder mellem rapporter.`, "err");
      return;
    }
    const btn = e.target.querySelector("button[type=submit]");
    btn.disabled = true;
    const vehicle = document.getElementById("rf-vehicle").value.trim();
    const socVal = Number(document.getElementById("rf-soc").value);
    const radioVal = (name) => {
      const el = document.querySelector(`input[name=${name}]:checked`);
      return !el || el.value === "vedikke" ? null : el.value === "ja";
    };
    const extra = {
      battery_pct: Number.isFinite(socVal) ? socVal : null,
      preheated: radioVal("rf-pre"),
      shared: radioVal("rf-shared")
    };
    const base = {
      station_uuid: activeStation.UUID,
      station_title: activeStation.AddressInfo.Title || null,
      connection_label: connLabel(conn),
      advertised_kw: conn.PowerKW || null,
      actual_kw: actualKw,
      vehicle: vehicle || null
    };
    let { error } = await sb.from("power_reports").insert({ ...base, ...extra });
    if (error && /column|PGRST204/i.test(error.message || "")) {
      ({ error } = await sb.from("power_reports").insert(base));
    }
    btn.disabled = false;
    if (error) {
      setFormMsg("Kunne ikke gemme rapporten: " + error.message, "err");
      return;
    }
    localStorage.setItem("lastReportAt", String(Date.now()));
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

  (function initSaveApp() {
    const wrap = document.querySelector(".save-app");
    const btn = document.getElementById("save-app-btn");
    const help = document.getElementById("save-app-help");
    if (!wrap || !btn || !help) return;
    let deferredPrompt = null;
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredPrompt = e;
    });
    if (window.matchMedia("(display-mode: standalone)").matches) {
      wrap.style.display = "none";
      return;
    }
    btn.addEventListener("click", async () => {
      if (deferredPrompt) {
        deferredPrompt.prompt();
        deferredPrompt = null;
      } else {
        help.hidden = !help.hidden;
      }
    });
  })();

  function initAds() {
    const client = cfg.ADSENSE_CLIENT;
    if (!client || !client.startsWith("ca-pub-")) {
      ["panel-ad", "footer-ad"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.style.display = "none";
      });
      return;
    }
    const script = document.createElement("script");
    script.async = true;
    script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${client}`;
    script.crossOrigin = "anonymous";
    document.head.appendChild(script);
    window.adsbygoogle = window.adsbygoogle || [];
    ["panel-ad", "footer-ad"].forEach((id) => {
      const host = document.getElementById(id);
      if (!host || host.querySelector(".ad-close")) return;
      host.classList.add("ad-box-wrap");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ad-close";
      btn.setAttribute("aria-label", "Luk reklame");
      btn.textContent = "✕";
      btn.addEventListener("click", () => {
        host.style.display = "none";
      });
      host.prepend(btn);
    });
    const slots = { "panel-ad": cfg.ADSENSE_SLOT_PANEL, "footer-ad": cfg.ADSENSE_SLOT_FOOTER };
    Object.entries(slots).forEach(([id, slot]) => {
      const host = document.getElementById(id);
      if (!host || !slot) return;
      const ins = document.createElement("ins");
      ins.className = "adsbygoogle";
      ins.style.display = "block";
      ins.setAttribute("data-ad-client", client);
      ins.setAttribute("data-ad-slot", slot);
      ins.setAttribute("data-ad-format", "auto");
      ins.setAttribute("data-full-width-responsive", "true");
      host.appendChild(ins);
      window.adsbygoogle.push({});
    });
  }

  let userMarker = null;
  let userAccuracy = null;

  document.getElementById("locate").addEventListener("click", () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const latlng = [pos.coords.latitude, pos.coords.longitude];
        if (userMarker) map.removeLayer(userMarker);
        if (userAccuracy) map.removeLayer(userAccuracy);
        userMarker = L.marker(latlng, {
          icon: L.divIcon({
            className: "user-pin",
            html: '<svg width="28" height="40" viewBox="0 0 28 40" xmlns="http://www.w3.org/2000/svg"><path d="M14 0C6.3 0 0 6.3 0 14c0 10.5 14 26 14 26s14-15.5 14-26C28 6.3 21.7 0 14 0z" fill="#60a5fa" stroke="#0f1420" stroke-width="2"/><circle cx="14" cy="14" r="5" fill="#0f1420"/></svg>',
            iconSize: [28, 40],
            iconAnchor: [14, 40]
          }),
          zIndexOffset: 1000
        }).addTo(map).bindTooltip("Din position");
        if (pos.coords.accuracy && pos.coords.accuracy > 0) {
          userAccuracy = L.circle(latlng, {
            radius: pos.coords.accuracy,
            color: "#60a5fa",
            weight: 1,
            fillColor: "#60a5fa",
            fillOpacity: 0.08
          }).addTo(map);
        }
        map.setView(latlng, 14);
      },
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
    initAds();
    try {
      await Promise.all([loadStations(), loadReports()]);
      const wantUuid = new URLSearchParams(location.search).get("station");
      const shared = wantUuid ? stations.find((s) => s.UUID === wantUuid) : null;
      if (shared) {
        map.setView([shared.AddressInfo.Latitude, shared.AddressInfo.Longitude], 15);
        openPanel(shared);
      } else if (activeStation) {
        openPanel(activeStation);
      }
    } catch (err) {
      showPanelMessage("Kunne ikke hente ladestationsdata: " + err.message);
    }
  })();
})();
