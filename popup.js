"use strict";
/* global KIND_TEXT, EVENT_LABEL, EVENT_TONE, describeEvent, formatTime, timeAgo */

const $ = id => document.getElementById(id);
const send = (action, extra) => browser.runtime.sendMessage(Object.assign({ action }, extra || {}));

function el(tag, props, children) {
  const e = document.createElement(tag);
  Object.assign(e, props || {});
  for (const c of children || []) e.append(c);
  return e;
}

// Después de agregar un sitio con página asociada, el navegador la abre; el menú se cierra.
async function addAndGo(payload) {
  await send(payload.action, payload);
  window.close();
}

async function render() {
  const st = await send("getState");

  hideRealIp = !!st.hideRealIp;
  paintDirect();
  $("enabled").checked = st.enabled;
  $("probe").checked = st.probe;
  $("port").value = st.port;
  $("ignored-info").textContent = st.ignoredCount ? st.ignoredCount + " sitio(s) ignorado(s)" : "Sin sitios ignorados";
  $("reset-ignored").hidden = !st.ignoredCount;

  // Pestaña actual
  if (st.current) {
    $("current-box").hidden = false;
    $("current-host").textContent = st.current;
    const btn = $("current-btn");
    if (st.currentListed) {
      btn.textContent = "Va por WARP ✓";
      btn.className = "secondary";
      btn.disabled = true;
      btn.onclick = null;
    } else {
      btn.textContent = "Enviar " + st.currentBase + " por WARP";
      btn.className = "";
      btn.disabled = false;
      btn.onclick = () => addAndGo({ action: "addCurrentTab" });
    }
  } else {
    $("current-box").hidden = true;
  }

  // Sugerencias pendientes
  const sl = $("sug-list");
  sl.replaceChildren();
  $("sug-box").hidden = !st.suggestions.length;
  for (const s of st.suggestions) {
    const info = el("div", { className: "grow" }, [
      el("div", { className: "mono", textContent: s.domain }),
      el("div", {
        className: "small",
        textContent: (s.host !== s.domain ? s.host + " · " : "") + "IP " + s.ip + " · " +
          (KIND_TEXT[s.kind] || "") + (s.pageHost && s.pageHost !== s.host ? " (en " + s.pageHost + ")" : "") +
          " · " + timeAgo(s.time)
      })
    ]);
    const add = el("button", { textContent: "Agregar", title: "Enviar por WARP y abrir la página" });
    add.onclick = () => addAndGo({ action: "addSite", domain: s.domain, source: "popup-suggestion", open: true });
    const ign = el("button", { className: "secondary", textContent: "Ignorar" });
    ign.onclick = async () => { await send("dismiss", { domain: s.domain }); render(); };
    sl.append(el("li", {}, [info, add, ign]));
  }

  // Lista de sitios
  const ul = $("sites");
  ul.replaceChildren();
  $("count").textContent = "(" + st.sites.length + ")";
  if (!st.sites.length) {
    ul.append(el("li", { className: "muted", textContent: "Ninguno todavía" }));
  }
  for (const d of st.sites) {
    const rm = el("button", { className: "icon", textContent: "×", title: "Quitar " + d });
    rm.onclick = async () => { await send("removeSite", { domain: d }); render(); };
    ul.append(el("li", {}, [el("span", { className: "grow mono", textContent: d }), rm]));
  }

  // Historial reciente
  const hl = $("history");
  hl.replaceChildren();
  $("hist-count").textContent = st.historyCount ? "(" + st.historyCount + ")" : "";
  if (!st.recent.length) {
    hl.append(el("li", { className: "muted", textContent: "Sin eventos todavía" }));
  }
  for (const e of st.recent) {
    hl.append(el("li", { title: formatTime(e.t) }, [
      el("div", { className: "grow" }, [
        el("div", {}, [
          el("span", { className: "tag " + (EVENT_TONE[e.type] || "muted"), textContent: EVENT_LABEL[e.type] || e.type }),
          el("span", { className: "small", textContent: " " + timeAgo(e.t) })
        ]),
        el("div", { className: "small", textContent: describeEvent(e) })
      ])
    ]));
  }
}

const COUNTRY = (() => {
  try { return new Intl.DisplayNames(["es"], { type: "region" }); } catch (e) { return null; }
})();

function country(code) {
  if (!code || code === "XX" || code === "T1") return "";
  try { return (COUNTRY && COUNTRY.of(code)) || code; } catch (e) { return code; }
}

function showIp(id, ip, extra) {
  const b = $(id);
  b.dataset.ip = ip || "";
  b.textContent = ip ? ip + (extra ? " · " + extra : "") : "no disponible";
  b.disabled = !ip;
  b.classList.remove("masked");
  b.title = ip ? "Clic para copiar" : "";
}

// IP real: se puede ocultar (preferencia guardada). Oculta, no se muestra ni se copia.
let hideRealIp = false;
let lastDirect = null; // { ip, extra } | { ip: "" } mientras carga es null

function paintDirect() {
  const t = $("toggle-ip");
  t.setAttribute("aria-pressed", String(hideRealIp));
  const label = hideRealIp ? "Mostrar tu IP real" : "Ocultar tu IP real";
  t.title = label;
  t.setAttribute("aria-label", label);

  const b = $("ip-direct");
  if (hideRealIp) {
    b.dataset.ip = "";
    b.textContent = "oculta";
    b.disabled = true;
    b.classList.add("masked");
    b.title = "";
  } else if (lastDirect === null) {
    b.dataset.ip = "";
    b.textContent = "…";
    b.disabled = true;
    b.classList.remove("masked");
  } else {
    showIp("ip-direct", lastDirect.ip, lastDirect.extra);
  }
}

async function copyIp(e) {
  const b = e.currentTarget;
  if (!b.dataset.ip) return;
  try {
    await navigator.clipboard.writeText(b.dataset.ip);
    b.classList.add("copied");
    const prev = b.textContent;
    b.textContent = "Copiada ✓";
    setTimeout(() => { b.textContent = prev; b.classList.remove("copied"); }, 1000);
  } catch (err) { /* sin portapapeles */ }
}

async function checkWarp() {
  const box = $("status");
  box.className = "status";
  box.textContent = "Comprobando WARP…";
  lastDirect = null; paintDirect();
  showIp("ip-warp", "", ""); $("ip-warp").textContent = "…";
  const r = await send("checkWarp");
  const d = r && r.direct;
  lastDirect = { ip: d && d.ok ? d.ip : "", extra: d && d.ok ? country(d.loc) : "" };
  paintDirect();
  showIp("ip-warp", r && r.ip && r.warp !== "off" ? r.ip : "",
    r && r.ip ? [r.colo ? "salida " + r.colo : "", country(r.loc)].filter(Boolean).join(", ") : "");
  if (r && r.ok) {
    box.className = "status ok";
    box.textContent = "WARP conectado · salida " + (r.colo || "?");
  } else if (r && r.warp === "off") {
    box.className = "status bad";
    box.textContent = "El proxy responde pero WARP está apagado.";
  } else {
    box.className = "status bad";
    box.textContent = "WARP no responde en 127.0.0.1:" + $("port").value +
      ". Abre Cloudflare WARP, ponlo en modo Proxy y conéctalo.";
  }
}

$("enabled").onchange = async e => { await send("setEnabled", { value: e.target.checked }); render(); };
$("probe").onchange = e => send("setProbe", { value: e.target.checked });
$("port").onchange = async e => {
  try { await send("setPort", { value: e.target.value }); checkWarp(); } catch (err) { render(); }
};
$("reset-ignored").onclick = async () => { await send("resetIgnored"); render(); };
$("ip-direct").onclick = copyIp;
$("toggle-ip").onclick = async () => {
  hideRealIp = !hideRealIp;
  paintDirect();
  await send("setHideRealIp", { value: hideRealIp });
};
$("ip-warp").onclick = copyIp;
$("open-history").onclick = async () => {
  await browser.tabs.create({ url: browser.runtime.getURL("history.html") });
  window.close();
};

$("add-form").onsubmit = async e => {
  e.preventDefault();
  const v = $("add-input").value.trim();
  if (!v) return;
  $("add-error").hidden = true;
  try {
    await send("addSite", { domain: v, source: "manual" });
    $("add-input").value = "";
    render();
  } catch (err) {
    $("add-error").textContent = "No se pudo agregar: " + (err && err.message ? err.message : err);
    $("add-error").hidden = false;
  }
};

// Primero se lee la preferencia de ocultar la IP real (render), y solo después se consulta la IP:
// así nunca aparece, ni por un instante, si estaba oculta.
render().finally(checkWarp);
