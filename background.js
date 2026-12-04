"use strict";
/* global CF_RANGES_V4, CF_RANGES_V6, makeMatcher, isIPLiteral, normalizeHost, hostMatches, baseDomain, hostOf */

const DEFAULTS = {
  enabled: true,
  sites: ["cytu.be"],
  port: 40000,
  probe: true,
  suggestions: [],
  ignored: [],
  cfV4: null,
  cfV6: null,
  cfUpdated: 0
};

const CHECK_PARAM = "warp-selectivo-check";
const PROBE_TIMEOUT_MS = 6000;
const PROBE_CACHE_MS = 30 * 60 * 1000;
const ALERT_COOLDOWN_MS = 5 * 60 * 1000;
const RANGES_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SUGGESTIONS = 20;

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

let state = Object.assign({}, DEFAULTS);
let isCloudflareIP = makeMatcher(CF_RANGES_V4, CF_RANGES_V6);
const probeCache = new Map();   // host -> momento de la última prueba
const lastAlert = new Map();    // dominio -> momento del último aviso
const tabForDomain = new Map(); // dominio -> pestaña a recargar al agregarlo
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

function isListed(host) {
  return state.sites.some(d => hostMatches(host, d));
}

function proxyInfo() {
  return { type: "socks", host: "127.0.0.1", port: Number(state.port) || 40000, proxyDNS: true };
}

// ---------- Enrutamiento: solo los sitios de la lista van por WARP ----------
browser.proxy.onRequest.addListener(details => {
  let url;
  try { url = new URL(details.url); } catch (e) { return { type: "direct" }; }
  const host = normalizeHost(url.hostname);
  if (host === "www.cloudflare.com" && url.searchParams.has(CHECK_PARAM)) return proxyInfo();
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

async function consider(host, info) {
  if (!host || isListed(host)) return;
  const ips = await resolve(host);
  const cfIp = ips.find(ip => isCloudflareIP(ip));
  if (!cfIp) return;

  const domain = baseDomain(host);
  if (isListed(domain) || state.ignored.includes(domain)) return;
  if (info.tabId >= 0) tabForDomain.set(domain, info.tabId);

  const sug = {
    domain,
    host,
    ip: cfIp,
    kind: info.kind,            // "page" | "resource" | "probe"
    pageHost: info.pageHost || "",
    time: Date.now()
  };
  state.suggestions = [sug].concat(state.suggestions.filter(s => s.domain !== domain)).slice(0, MAX_SUGGESTIONS);
  await save(["suggestions"]);
  updateBadge();

  const prev = lastAlert.get(domain) || 0;
  if (Date.now() - prev < ALERT_COOLDOWN_MS) return;
  lastAlert.set(domain, Date.now());
  notifySuggestion(sug);
}

function notifySuggestion(s) {
  let message;
  if (s.kind === "resource" && s.pageHost && s.pageHost !== s.host) {
    message = `${s.pageHost} no pudo cargar contenido de ${s.host} (IP de Cloudflare ${s.ip}). ` +
      `Posible bloqueo de tu proveedor. Haz clic para enviar ${s.domain} por WARP y recargar.`;
  } else if (s.kind === "probe") {
    message = `${s.host} no respondió en ${PROBE_TIMEOUT_MS / 1000} s (IP de Cloudflare ${s.ip}). ` +
      `Posible bloqueo de tu proveedor. Haz clic para enviar ${s.domain} por WARP y recargar.`;
  } else {
    message = `${s.host} no cargó (IP de Cloudflare ${s.ip}). ` +
      `Posible bloqueo de tu proveedor. Haz clic para enviar ${s.domain} por WARP y recargar.`;
  }
  browser.notifications.create("sug:" + s.domain, {
    type: "basic",
    iconUrl: browser.runtime.getURL("icons/icon-96.png"),
    title: "¿Agregar " + s.domain + " a WARP?",
    message
  });
}

function notifyWarpDown() {
  if (Date.now() - lastWarpDownAlert < ALERT_COOLDOWN_MS) return;
  lastWarpDownAlert = Date.now();
  browser.notifications.create("warpdown", {
    type: "basic",
    iconUrl: browser.runtime.getURL("icons/icon-96.png"),
    title: "WARP no responde",
    message: `No hay proxy en 127.0.0.1:${state.port}. Abre Cloudflare WARP y conéctalo (modo Proxy).`
  });
}

function pageHostForTab(tabId) {
  if (tabId < 0) return Promise.resolve("");
  return browser.tabs.get(tabId).then(t => hostOf(t.url || ""), () => "");
}

browser.webRequest.onErrorOccurred.addListener(async d => {
  if (d.tabId < 0) return; // peticiones propias de la extensión
  const host = hostOf(d.url);
  if (!host) return;
  await ready;
  if (d.proxyInfo && d.proxyInfo.type && d.proxyInfo.type.startsWith("socks")) {
    if (PROXY_ERRORS.has(d.error)) notifyWarpDown();
    return;
  }
  if (!NET_ERRORS.has(d.error)) return;
  const kind = d.type === "main_frame" ? "page" : "resource";
  const pageHost = kind === "page" ? host : await pageHostForTab(d.tabId);
  consider(host, { kind, tabId: d.tabId, pageHost });
}, { urls: ["<all_urls>"] });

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
    if (ctrl.signal.aborted) consider(host, { kind: "probe", tabId: d.tabId, pageHost: host });
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Acciones ----------
async function addSite(raw, reloadTab) {
  const domain = normalizeHost(raw);
  if (!domain || !/^[a-z0-9.:-]+$/.test(domain)) throw new Error("Dominio no válido");
  if (!state.sites.includes(domain)) {
    state.sites = state.sites.concat(domain).sort();
  }
  state.suggestions = state.suggestions.filter(s => !hostMatches(s.domain, domain) && !hostMatches(s.host, domain));
  await save(["sites", "suggestions"]);
  updateBadge();
  browser.notifications.clear("sug:" + domain);
  if (reloadTab) {
    const tabId = tabForDomain.get(domain);
    if (tabId !== undefined) browser.tabs.reload(tabId).catch(() => {});
  }
  return domain;
}

async function removeSite(domain) {
  state.sites = state.sites.filter(d => d !== domain);
  await save(["sites"]);
}

async function dismissSuggestion(domain) {
  state.suggestions = state.suggestions.filter(s => s.domain !== domain);
  if (!state.ignored.includes(domain)) state.ignored = state.ignored.concat(domain);
  await save(["suggestions", "ignored"]);
  updateBadge();
  browser.notifications.clear("sug:" + domain);
}

async function checkWarp() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(`https://www.cloudflare.com/cdn-cgi/trace?${CHECK_PARAM}=1`, {
      cache: "no-store", credentials: "omit", signal: ctrl.signal
    });
    const text = await r.text();
    const kv = Object.fromEntries(text.trim().split("\n").map(l => l.split("=")));
    return { ok: kv.warp === "on" || kv.warp === "plus", warp: kv.warp, colo: kv.colo, ip: kv.ip };
  } catch (e) {
    return { ok: false, error: ctrl.signal.aborted ? "timeout" : "sin conexión" };
  } finally {
    clearTimeout(timer);
  }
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
  if (id.startsWith("sug:")) addSite(id.slice(4), true).catch(() => {});
  browser.notifications.clear(id);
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
        suggestions: state.suggestions, ignoredCount: state.ignored.length, current, currentListed: current ? isListed(current) : false,
        currentBase: current ? baseDomain(current) : ""
      };
    }
    case "addSite": return addSite(msg.domain, msg.reload);
    case "removeSite": return removeSite(msg.domain);
    case "dismiss": return dismissSuggestion(msg.domain);
    case "setEnabled": state.enabled = !!msg.value; await save(["enabled"]); updateBadge(); return true;
    case "setProbe": state.probe = !!msg.value; await save(["probe"]); return true;
    case "setPort": {
      const p = Number(msg.value);
      if (!(p >= 1 && p <= 65535)) throw new Error("Puerto no válido");
      state.port = p; await save(["port"]); return true;
    }
    case "resetIgnored": state.ignored = []; await save(["ignored"]); return true;
    case "checkWarp": return checkWarp();
    case "reloadActive": {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (tab) await browser.tabs.reload(tab.id);
      return true;
    }
    default: return undefined;
  }
});
