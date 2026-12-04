"use strict";
/* global CF_RANGES_V4, CF_RANGES_V6, makeMatcher, isIPLiteral, normalizeHost, hostMatches, baseDomain, hostOf */

const DEFAULTS = {
  enabled: true,
  sites: ["cytu.be"],
  port: 40000,
  probe: true,
  hideRealIp: false,
  suggestions: [],
  ignored: [],
  history: [],
  cfV4: null,
  cfV6: null,
  cfUpdated: 0
};

const CHECK_PARAM = "warp-selectivo-check";   // fuerza la petición por WARP
const DIRECT_PARAM = "warp-selectivo-direct";  // fuerza la petición directa (IP real)
const PROBE_TIMEOUT_MS = 6000;
const PROBE_CACHE_MS = 30 * 60 * 1000;
const ALERT_COOLDOWN_MS = 5 * 60 * 1000;
const RANGES_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SUGGESTIONS = 20;
const MAX_HISTORY = 200;
const WATCH_MS = 2 * 60 * 1000;

// Errores de red que produce un bloqueo por IP (los paquetes se descartan o la conexión se corta).
const NET_ERRORS = new Set([
  "NS_ERROR_NET_TIMEOUT",
  "NS_ERROR_NET_TIMEOUT_EXTERNAL",
  "NS_ERROR_NET_RESET",
  "NS_ERROR_NET_INTERRUPT",
  "NS_ERROR_CONNECTION_REFUSED"
]);
const PROXY_ERRORS = new Set([
  "NS_ERROR_PROXY_CONNECTION_REFUSED",
  "NS_ERROR_UNKNOWN_PROXY_HOST",
  "NS_ERROR_SOCKS_CONNECTION_REFUSED"
]);
// Errores que no indican un fallo real (el usuario canceló, navegó a otra parte, etc.).
const IGNORED_ERRORS = new Set(["NS_BINDING_ABORTED", "NS_ERROR_ABORT"]);

let state = Object.assign({}, DEFAULTS);
let isCloudflareIP = makeMatcher(CF_RANGES_V4, CF_RANGES_V6);
const probeCache = new Map();   // host -> momento de la última prueba
const lastAlert = new Map();    // dominio -> momento del último aviso
const clickedNotes = new Set(); // notificaciones en las que se hizo clic
const watches = new Map();      // pestaña -> { domain, url, timer } tras agregar un sitio
let lastWarpDownAlert = 0;

const ready = browser.storage.local.get(DEFAULTS).then(s => {
  state = s;
  if (Array.isArray(s.cfV4) && Array.isArray(s.cfV6)) isCloudflareIP = makeMatcher(s.cfV4, s.cfV6);
  updateBadge();
  if (Date.now() - (s.cfUpdated || 0) > RANGES_MAX_AGE_MS) refreshRanges();
});

function save(keys) {
  const obj = {};
  for (const k of keys) obj[k] = state[k];
  return browser.storage.local.set(obj);
}

function log(type, data) {
  const entry = Object.assign({ t: Date.now(), type }, data || {});
  state.history = [entry].concat(state.history || []).slice(0, MAX_HISTORY);
  return save(["history"]);
}

function isListed(host) {
  return state.sites.some(d => hostMatches(host, d));
}

function proxyInfo() {
  return { type: "socks", host: "127.0.0.1", port: Number(state.port) || 40000, proxyDNS: true };
}

function isProxied(d) {
  return !!(d.proxyInfo && d.proxyInfo.type && d.proxyInfo.type.startsWith("socks"));
}

// ---------- Enrutamiento: solo los sitios de la lista van por WARP ----------
browser.proxy.onRequest.addListener(details => {
  let url;
  try { url = new URL(details.url); } catch (e) { return { type: "direct" }; }
  const host = normalizeHost(url.hostname);
  if (host === "www.cloudflare.com" && url.searchParams.has(CHECK_PARAM)) return proxyInfo();
  if (host === "www.cloudflare.com" && url.searchParams.has(DIRECT_PARAM)) return { type: "direct" };
  if (state.enabled && isListed(host)) return proxyInfo();
  return { type: "direct" };
}, { urls: ["<all_urls>"] });

browser.proxy.onError.addListener(err => {
  console.warn("WARP Selectivo - error de proxy:", err && err.message);
});

// ---------- Detección de bloqueos ----------
async function resolve(host) {
  if (isIPLiteral(host)) return [host];
  try {
    const r = await browser.dns.resolve(host);
    return r.addresses || [];
  } catch (e) {
    return [];
  }
}

// info: { kind, tabId, pageHost, url } — url es la dirección a abrir cuando se agregue el sitio.
async function consider(host, info) {
  if (!host || isListed(host)) return;
  const ips = await resolve(host);
  const cfIp = ips.find(ip => isCloudflareIP(ip));
  if (!cfIp) return;

  const domain = baseDomain(host);
  if (isListed(domain) || state.ignored.includes(domain)) return;

  const sug = {
    domain,
    host,
    ip: cfIp,
    kind: info.kind,            // "page" | "resource" | "probe"
    pageHost: info.pageHost || "",
    url: info.url || "",
    tabId: info.tabId,
    time: Date.now()
  };
  state.suggestions = [sug].concat(state.suggestions.filter(s => s.domain !== domain)).slice(0, MAX_SUGGESTIONS);
  await save(["suggestions"]);
  updateBadge();

  const prev = lastAlert.get(domain) || 0;
  if (Date.now() - prev < ALERT_COOLDOWN_MS) return;
  lastAlert.set(domain, Date.now());
  await log("detected", { domain, host, ip: cfIp, kind: info.kind, pageHost: sug.pageHost, url: sug.url });
  notifySuggestion(sug);
}

function notifySuggestion(s) {
  let message;
  if (s.kind === "resource" && s.pageHost && s.pageHost !== s.host) {
    message = `${s.pageHost} no pudo cargar contenido de ${s.host} (IP de Cloudflare ${s.ip}). ` +
      `Posible bloqueo de tu proveedor. Haz clic para enviar ${s.domain} por WARP y volver a abrir la página.`;
  } else if (s.kind === "probe") {
    message = `${s.host} no respondió en ${PROBE_TIMEOUT_MS / 1000} s (IP de Cloudflare ${s.ip}). ` +
      `Posible bloqueo de tu proveedor. Haz clic para enviar ${s.domain} por WARP y abrir la página.`;
  } else {
    message = `${s.host} no cargó (IP de Cloudflare ${s.ip}). ` +
      `Posible bloqueo de tu proveedor. Haz clic para enviar ${s.domain} por WARP y abrir la página.`;
  }
  clickedNotes.delete("sug:" + s.domain);
  browser.notifications.create("sug:" + s.domain, {
    type: "basic",
    iconUrl: browser.runtime.getURL("icons/icon-96.png"),
    title: "¿Agregar " + s.domain + " a WARP?",
    message
  });
}

function notifyWarpDown(host) {
  if (Date.now() - lastWarpDownAlert < ALERT_COOLDOWN_MS) return;
  lastWarpDownAlert = Date.now();
  log("warp_down", { port: state.port, host: host || "" });
  browser.notifications.create("warpdown", {
    type: "basic",
    iconUrl: browser.runtime.getURL("icons/icon-96.png"),
    title: "WARP no responde",
    message: `No hay proxy en 127.0.0.1:${state.port}. Abre Cloudflare WARP y conéctalo (modo Proxy).`
  });
}

function tabInfo(tabId) {
  if (tabId < 0) return Promise.resolve(null);
  return browser.tabs.get(tabId).then(t => t, () => null);
}

browser.webRequest.onErrorOccurred.addListener(async d => {
  if (d.tabId < 0) return; // peticiones propias de la extensión
  const host = hostOf(d.url);
  if (!host) return;
  await ready;

  if (watches.has(d.tabId)) {
    const w = watches.get(d.tabId);
    if (hostMatches(host, w.domain) && !IGNORED_ERRORS.has(d.error)) {
      endWatch(d.tabId);
      await log("load_fail", { domain: w.domain, host, url: d.url, error: d.error });
      browser.notifications.create("fail:" + w.domain, {
        type: "basic",
        iconUrl: browser.runtime.getURL("icons/icon-96.png"),
        title: host + " sigue sin cargar",
        message: `Tampoco cargó por WARP (${d.error}). Revisa que WARP esté conectado en modo Proxy ` +
          "o si la página necesita otros dominios (menú de la extensión → Historial)."
      });
    }
  }

  if (isProxied(d)) {
    if (PROXY_ERRORS.has(d.error)) notifyWarpDown(host);
    return;
  }
  if (!NET_ERRORS.has(d.error)) return;

  if (d.type === "main_frame") {
    consider(host, { kind: "page", tabId: d.tabId, pageHost: host, url: d.url });
  } else {
    const tab = await tabInfo(d.tabId);
    const pageUrl = tab && tab.url ? tab.url : "";
    consider(host, { kind: "resource", tabId: d.tabId, pageHost: hostOf(pageUrl), url: pageUrl });
  }
}, { urls: ["<all_urls>"] });

// Resultado de la carga después de agregar un sitio: la primera petición de esa pestaña hacia el
// dominio agregado (la página misma o un recurso suyo) dice si ya funciona por WARP.
browser.webRequest.onCompleted.addListener(async d => {
  if (!watches.has(d.tabId)) return;
  const w = watches.get(d.tabId);
  const host = hostOf(d.url);
  if (!hostMatches(host, w.domain)) return;
  await ready;
  endWatch(d.tabId);
  if (isProxied(d)) {
    await log("load_ok", { domain: w.domain, host, url: d.url, status: d.statusCode });
  } else {
    await log("load_fail", { domain: w.domain, host, url: d.url, error: "no pasó por WARP" });
  }
}, { urls: ["<all_urls>"] });

function startWatch(tabId, domain, url) {
  endWatch(tabId);
  const timer = setTimeout(() => watches.delete(tabId), WATCH_MS);
  watches.set(tabId, { domain, url, timer });
}

function endWatch(tabId) {
  const w = watches.get(tabId);
  if (w) clearTimeout(w.timer);
  watches.delete(tabId);
}

browser.tabs.onRemoved.addListener(tabId => endWatch(tabId));

// Detección rápida: al abrir un sitio de Cloudflare que no está en la lista,
// pide /cdn-cgi/trace (unos pocos bytes). Si no responde en 6 s, avisa.
browser.webRequest.onBeforeRequest.addListener(d => {
  if (d.tabId < 0) return;
  probeIfNeeded(d);
}, { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] });

async function probeIfNeeded(d) {
  await ready;
  if (!state.probe || !state.enabled) return;
  const host = hostOf(d.url);
  if (!host || isListed(host)) return;
  const last = probeCache.get(host);
  if (last && Date.now() - last < PROBE_CACHE_MS) return;
  probeCache.set(host, Date.now());

  const ips = await resolve(host);
  if (!ips.some(ip => isCloudflareIP(ip))) return;

  const origin = new URL(d.url).origin;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    await fetch(origin + "/cdn-cgi/trace", {
      credentials: "omit", cache: "no-store", signal: ctrl.signal
    });
  } catch (e) {
    if (ctrl.signal.aborted) consider(host, { kind: "probe", tabId: d.tabId, pageHost: host, url: d.url });
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Acciones ----------

// Abre la página después de agregar el sitio: trae la pestaña original al frente y vuelve a cargar
// la dirección (ya por WARP). Si esa pestaña se cerró o ya muestra otro sitio, abre una nueva.
async function openTarget(target, domain) {
  if (!target || !target.url || !/^https?:/i.test(target.url)) return;
  const tab = await tabInfo(target.tabId);
  const tabHost = tab ? hostOf(tab.url || "") : "";
  const sameTab = !!tab && (tabHost === hostOf(target.url) || (!!target.pageHost && tabHost === target.pageHost));
  let tabId;
  if (sameTab) {
    tabId = tab.id;
    startWatch(tabId, domain, target.url);
    await browser.tabs.update(tabId, { active: true, url: target.url });
    try { await browser.windows.update(tab.windowId, { focused: true }); } catch (e) { /* sin ventana */ }
  } else {
    const t = await browser.tabs.create({ url: target.url, active: true });
    tabId = t.id;
    startWatch(tabId, domain, target.url);
    try { await browser.windows.update(t.windowId, { focused: true }); } catch (e) { /* sin ventana */ }
  }
  await log("opened", { domain, url: target.url, newTab: !sameTab });
}

// opts: { source, target } — target: { tabId, url, pageHost } de la página a abrir, o null.
async function addSite(raw, opts) {
  opts = opts || {};
  const domain = normalizeHost(raw);
  if (!domain || !/^[a-z0-9.:-]+$/.test(domain)) throw new Error("Dominio no válido");

  const sug = state.suggestions.find(s => s.domain === domain || hostMatches(s.host, domain));
  const target = opts.target || (opts.open && sug ? { tabId: sug.tabId, url: sug.url, pageHost: sug.pageHost } : null);

  const isNew = !state.sites.includes(domain);
  if (isNew) state.sites = state.sites.concat(domain).sort();
  state.suggestions = state.suggestions.filter(s => !hostMatches(s.domain, domain) && !hostMatches(s.host, domain));
  await save(["sites", "suggestions"]);
  updateBadge();
  clickedNotes.add("sug:" + domain);
  browser.notifications.clear("sug:" + domain);
  if (isNew) await log("added", { domain, source: opts.source || "manual" });

  if (target) {
    try { await openTarget(target, domain); } catch (e) { console.warn("WARP Selectivo - no se pudo abrir la página:", e); }
  }
  return domain;
}

async function addCurrentTab() {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.url) throw new Error("No hay pestaña activa");
  const host = hostOf(tab.url);
  if (!host) throw new Error("Esta pestaña no tiene un sitio web");
  return addSite(baseDomain(host), {
    source: "popup-tab",
    target: { tabId: tab.id, url: tab.url, pageHost: host }
  });
}

async function removeSite(domain) {
  if (!state.sites.includes(domain)) return;
  state.sites = state.sites.filter(d => d !== domain);
  await save(["sites"]);
  await log("removed", { domain });
}

async function dismissSuggestion(domain) {
  state.suggestions = state.suggestions.filter(s => s.domain !== domain);
  if (!state.ignored.includes(domain)) state.ignored = state.ignored.concat(domain);
  await save(["suggestions", "ignored"]);
  updateBadge();
  clickedNotes.add("sug:" + domain);
  browser.notifications.clear("sug:" + domain);
  await log("ignored", { domain });
}

// Pide /cdn-cgi/trace de Cloudflare: devuelve la IP con la que sale la petición, el país (loc),
// el centro de datos (colo) y si pasó por WARP.
async function trace(param) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(`https://www.cloudflare.com/cdn-cgi/trace?${param}=1`, {
      cache: "no-store", credentials: "omit", signal: ctrl.signal
    });
    const text = await r.text();
    const kv = Object.fromEntries(text.trim().split("\n").map(l => {
      const i = l.indexOf("=");
      return [l.slice(0, i), l.slice(i + 1)];
    }));
    return { ok: true, ip: kv.ip, loc: kv.loc, colo: kv.colo, warp: kv.warp };
  } catch (e) {
    return { ok: false, error: ctrl.signal.aborted ? "timeout" : "sin conexión" };
  } finally {
    clearTimeout(timer);
  }
}

// Estado de WARP más la IP real (directa) y la IP de salida de WARP.
async function checkWarp() {
  const [viaWarp, direct] = await Promise.all([trace(CHECK_PARAM), trace(DIRECT_PARAM)]);
  return {
    ok: viaWarp.ok && (viaWarp.warp === "on" || viaWarp.warp === "plus"),
    warp: viaWarp.warp,
    colo: viaWarp.colo,
    ip: viaWarp.ok ? viaWarp.ip : "",
    loc: viaWarp.loc,
    error: viaWarp.ok ? undefined : viaWarp.error,
    direct
  };
}

async function refreshRanges() {
  try {
    const grab = async u => (await (await fetch(u, { cache: "no-store", credentials: "omit" })).text())
      .split(/\s+/).filter(l => /^[0-9a-f.:]+\/\d{1,3}$/i.test(l));
    const [v4, v6] = await Promise.all([
      grab("https://www.cloudflare.com/ips-v4"),
      grab("https://www.cloudflare.com/ips-v6")
    ]);
    if (v4.length >= 5 && v6.length >= 3) {
      state.cfV4 = v4; state.cfV6 = v6; state.cfUpdated = Date.now();
      isCloudflareIP = makeMatcher(v4, v6);
      await save(["cfV4", "cfV6", "cfUpdated"]);
    }
  } catch (e) {
    console.warn("WARP Selectivo - no se pudieron actualizar los rangos de Cloudflare:", e);
  }
}

function updateBadge() {
  const n = state.suggestions.length;
  if (!state.enabled) {
    browser.browserAction.setBadgeText({ text: "off" });
    browser.browserAction.setBadgeBackgroundColor({ color: "#6b7280" });
  } else {
    browser.browserAction.setBadgeText({ text: n ? String(n) : "" });
    browser.browserAction.setBadgeBackgroundColor({ color: "#d97706" });
  }
}

browser.notifications.onClicked.addListener(id => {
  clickedNotes.add(id);
  if (id.startsWith("sug:")) addSite(id.slice(4), { source: "notification", open: true }).catch(() => {});
  browser.notifications.clear(id);
});

browser.notifications.onClosed.addListener(async id => {
  if (!id.startsWith("sug:")) return;
  if (clickedNotes.delete(id)) return;
  const domain = id.slice(4);
  await ready;
  if (state.suggestions.some(s => s.domain === domain)) await log("notif_closed", { domain });
});

browser.runtime.onMessage.addListener(async (msg) => {
  await ready;
  switch (msg && msg.action) {
    case "getState": {
      let current = "";
      try {
        const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
        current = tab ? hostOf(tab.url || "") : "";
      } catch (e) { /* sin pestaña */ }
      return {
        enabled: state.enabled, sites: state.sites, port: state.port, probe: state.probe,
        hideRealIp: !!state.hideRealIp,
        suggestions: state.suggestions, ignoredCount: state.ignored.length, current,
        currentListed: current ? isListed(current) : false,
        currentBase: current ? baseDomain(current) : "",
        recent: (state.history || []).slice(0, 5), historyCount: (state.history || []).length
      };
    }
    case "addSite": return addSite(msg.domain, { source: msg.source || "manual", open: !!msg.open });
    case "addCurrentTab": return addCurrentTab();
    case "removeSite": return removeSite(msg.domain);
    case "dismiss": return dismissSuggestion(msg.domain);
    case "setEnabled": {
      const v = !!msg.value;
      if (v !== state.enabled) {
        state.enabled = v; await save(["enabled"]); updateBadge();
        await log(v ? "resumed" : "paused");
      }
      return true;
    }
    case "setProbe": state.probe = !!msg.value; await save(["probe"]); return true;
    case "setHideRealIp": state.hideRealIp = !!msg.value; await save(["hideRealIp"]); return true;
    case "setPort": {
      const p = Number(msg.value);
      if (!(p >= 1 && p <= 65535)) throw new Error("Puerto no válido");
      state.port = p; await save(["port"]); return true;
    }
    case "resetIgnored": state.ignored = []; await save(["ignored"]); await log("ignored_reset"); return true;
    case "checkWarp": return checkWarp();
    case "getHistory": return state.history || [];
    case "clearHistory": state.history = []; await save(["history"]); return true;
    default: return undefined;
  }
});
