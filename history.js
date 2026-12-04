"use strict";
/* global EVENT_LABEL, EVENT_TONE, describeEvent, formatTime */

const $ = id => document.getElementById(id);
let all = [];

function el(tag, props, children) {
  const e = document.createElement(tag);
  Object.assign(e, props || {});
  for (const c of children || []) e.append(c);
  return e;
}

function siteOf(e) {
  return e.domain || e.host || "";
}

function render() {
  const q = $("filter").value.trim().toLowerCase();
  const type = $("type").value;
  const rows = all.filter(e =>
    (!type || e.type === type) &&
    (!q || (siteOf(e) + " " + describeEvent(e) + " " + (EVENT_LABEL[e.type] || "")).toLowerCase().includes(q))
  );

  const tb = $("rows");
  tb.replaceChildren();
  if (!rows.length) {
    tb.append(el("tr", {}, [el("td", { colSpan: 4, className: "empty", textContent: all.length ? "Ningún evento coincide con el filtro" : "Sin eventos todavía" })]));
  }
  for (const e of rows) {
    tb.append(el("tr", {}, [
      el("td", { className: "when", textContent: formatTime(e.t) }),
      el("td", {}, [el("span", { className: "tag " + (EVENT_TONE[e.type] || "muted"), textContent: EVENT_LABEL[e.type] || e.type })]),
      el("td", { className: "site", textContent: siteOf(e) }),
      el("td", { className: "detail", textContent: describeEvent(e) })
    ]));
  }
  $("summary").textContent = all.length
    ? `${rows.length} de ${all.length} eventos (se guardan los últimos 200).`
    : "";
}

function csvCell(v) {
  const s = String(v === undefined || v === null ? "" : v);
  return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function exportCsv() {
  const header = ["fecha", "evento", "sitio", "detalle", "ip", "url", "origen", "error", "http"];
  // Separador ";" para que Excel en español (coma decimal) separe las columnas.
  const lines = [header.join(";")];
  for (const e of all) {
    lines.push([
      formatTime(e.t), EVENT_LABEL[e.type] || e.type, siteOf(e), describeEvent(e),
      e.ip, e.url, e.source, e.error, e.status
    ].map(csvCell).join(";"));
  }
  // BOM para que Excel abra bien las tildes.
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = el("a", { href: URL.createObjectURL(blob), download: "warp-selectivo-historial-" + formatTime(Date.now()).replace(/[: ]/g, "-") + ".csv" });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

async function load() {
  all = await browser.runtime.sendMessage({ action: "getHistory" }) || [];
  render();
}

for (const [k, v] of Object.entries(EVENT_LABEL)) {
  $("type").append(el("option", { value: k, textContent: v }));
}
$("filter").oninput = render;
$("type").onchange = render;
$("export").onclick = exportCsv;
$("clear").onclick = async () => {
  if (!all.length) return;
  if (!confirm("¿Borrar todo el historial? No se puede deshacer.")) return;
  await browser.runtime.sendMessage({ action: "clearHistory" });
  load();
};

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.history) load();
});

load();
