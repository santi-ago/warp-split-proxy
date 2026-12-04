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

async function checkWarp() {
  const box = $("status");
  box.className = "status";
  box.textContent = "Comprobando WARP…";
  const r = await send("checkWarp");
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

render();
checkWarp();
