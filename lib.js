"use strict";

// Rangos oficiales de Cloudflare (https://www.cloudflare.com/ips-v4 y /ips-v6, 2026-12-04).
// La extensión los actualiza sola una vez por semana.
const CF_RANGES_V4 = [
  "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22",
  "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20",
  "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
  "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22"
];
const CF_RANGES_V6 = [
  "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32",
  "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32"
];

function parseIPv4(s) {
  const parts = String(s).split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

function parseIPv6(s) {
  s = String(s).split("%")[0].toLowerCase().replace(/^\[|\]$/g, "");
  if (!s.includes(":")) return null;
  const lastColon = s.lastIndexOf(":");
  const last = s.slice(lastColon + 1);
  if (last.includes(".")) {
    const v4 = parseIPv4(last);
    if (v4 === null) return null;
    s = s.slice(0, lastColon + 1) + (v4 >>> 16).toString(16) + ":" + (v4 & 0xffff).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  let groups;
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return null;
    groups = head.concat(new Array(fill).fill("0"), tail);
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  let n = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  return n;
}

function makeMatcher(v4list, v6list) {
  const v4 = [];
  const v6 = [];
  for (const c of v4list) {
    const [ip, len] = c.split("/");
    const base = parseIPv4(ip);
    const L = Number(len);
    if (base === null || !(L >= 0 && L <= 32)) continue;
    const mask = L === 0 ? 0 : (0xffffffff << (32 - L)) >>> 0;
    v4.push({ base: (base & mask) >>> 0, mask });
  }
  for (const c of v6list) {
    const [ip, len] = c.split("/");
    const base = parseIPv6(ip);
    const L = Number(len);
    if (base === null || !(L >= 0 && L <= 128)) continue;
    const mask = L === 0 ? 0n : ((1n << BigInt(L)) - 1n) << BigInt(128 - L);
    v6.push({ base: base & mask, mask });
  }
  return function isInRanges(addr) {
    const a4 = parseIPv4(addr);
    if (a4 !== null) return v4.some(r => ((a4 & r.mask) >>> 0) === r.base);
    const a6 = parseIPv6(addr);
    if (a6 === null) return false;
    if ((a6 >> 32n) === 0xffffn) { // ::ffff:a.b.c.d
      const m = Number(a6 & 0xffffffffn);
      return v4.some(r => ((m & r.mask) >>> 0) === r.base);
    }
    return v6.some(r => (a6 & r.mask) === r.base);
  };
}

function isIPLiteral(host) {
  return parseIPv4(host) !== null || parseIPv6(host) !== null;
}

// Limpia lo que escriba el usuario: "https://www.Ejemplo.com/x" -> "www.ejemplo.com"
function normalizeHost(h) {
  h = String(h || "").trim().toLowerCase();
  h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  h = h.replace(/[\/?#].*$/, "");
  h = h.replace(/^\[([^\]]+)\](:\d+)?$/, "$1");
  if ((h.match(/:/g) || []).length === 1) h = h.replace(/:\d+$/, "");
  h = h.replace(/^\*\.?/, "").replace(/^\.+|\.+$/g, "");
  return h;
}

function hostMatches(host, domain) {
  return host === domain || host.endsWith("." + domain);
}

// Dominio "base" aproximado: sub.ejemplo.com -> ejemplo.com, a.b.com.co -> b.com.co
const SECOND_LEVEL = new Set(["com", "co", "org", "net", "edu", "gov", "gob", "ac", "mil", "nom", "or", "ne"]);
function baseDomain(host) {
  if (isIPLiteral(host)) return host;
  const labels = host.split(".");
  if (labels.length <= 2) return host;
  const tld = labels[labels.length - 1];
  const sld = labels[labels.length - 2];
  if (tld.length === 2 && SECOND_LEVEL.has(sld)) return labels.slice(-3).join(".");
  return labels.slice(-2).join(".");
}

function hostOf(url) {
  try {
    return normalizeHost(new URL(url).hostname);
  } catch (e) {
    return "";
  }
}
