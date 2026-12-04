"use strict";

// Texto legible de cada evento del historial (lo usan el menú y la página de historial).

const KIND_TEXT = {
  page: "la página no cargó",
  resource: "falló contenido de la página",
  probe: "no respondió en 6 s"
};

const SOURCE_TEXT = {
  notification: "notificación",
  "popup-suggestion": "menú, sugerencia",
  "popup-tab": "menú, pestaña actual",
  manual: "manual"
};

const EVENT_LABEL = {
  detected: "Posible bloqueo",
  notif_closed: "Aviso cerrado",
  added: "Agregado",
  opened: "Abierto",
  load_ok: "Cargó por WARP",
  load_fail: "Sigue fallando",
  ignored: "Ignorado",
  removed: "Quitado",
  warp_down: "WARP caído",
  paused: "Pausada",
  resumed: "Reanudada",
  ignored_reset: "Ignorados restablecidos"
};

const EVENT_TONE = {
  detected: "warn",
  notif_closed: "muted",
  added: "ok",
  opened: "muted",
  load_ok: "ok",
  load_fail: "bad",
  ignored: "muted",
  removed: "muted",
  warp_down: "bad",
  paused: "muted",
  resumed: "muted",
  ignored_reset: "muted"
};

function describeEvent(e) {
  switch (e.type) {
    case "detected":
      return `${e.host} (IP ${e.ip}): ${KIND_TEXT[e.kind] || "error de red"}` +
        (e.pageHost && e.pageHost !== e.host ? ` en ${e.pageHost}` : "");
    case "notif_closed":
      return `${e.domain}: se cerró la notificación sin agregarlo; sigue pendiente en el menú`;
    case "added":
      return `${e.domain} ahora va por WARP (desde ${SOURCE_TEXT[e.source] || e.source || "?"})`;
    case "opened":
      return `${e.url} (${e.newTab ? "pestaña nueva" : "misma pestaña"})`;
    case "load_ok":
      return `${e.host} respondió por WARP` + (e.status ? ` (HTTP ${e.status})` : "");
    case "load_fail":
      return `${e.host} no cargó ni por WARP (${e.error || "error"}). ` +
        "Revisa que WARP esté conectado o si faltan otros dominios.";
    case "ignored":
      return `${e.domain}: no se volverá a sugerir`;
    case "removed":
      return `${e.domain} ya no va por WARP`;
    case "warp_down":
      return `No hubo respuesta del proxy en 127.0.0.1:${e.port}` + (e.host ? ` al abrir ${e.host}` : "");
    case "paused":
      return "Todo el tráfico va directo";
    case "resumed":
      return "Los sitios de la lista vuelven a ir por WARP";
    case "ignored_reset":
      return "Los sitios ignorados se pueden volver a sugerir";
    default:
      return e.type;
  }
}

function formatTime(t) {
  const d = new Date(t);
  const pad = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function timeAgo(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "hace " + s + " s";
  if (s < 3600) return "hace " + Math.round(s / 60) + " min";
  if (s < 86400) return "hace " + Math.round(s / 3600) + " h";
  return "hace " + Math.round(s / 86400) + " d";
}
