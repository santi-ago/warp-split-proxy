# WARP Selectivo (warp-split-proxy)

Extensión de Firefox que envía **solo los sitios que tú elijas** por el proxy local de
[Cloudflare WARP](https://one.one.one.one/), y te **avisa cuando un sitio alojado en Cloudflare
parece bloqueado** por tu proveedor de internet. El resto del navegador y del equipo sigue usando
tu conexión normal.

Nació de un caso real: un proveedor que descarta el tráfico hacia algunas IPs de Cloudflare.
Como cientos de sitios comparten esas IPs, se caen todos a la vez. WARP los recupera, pero
no hace falta mandar *todo* por WARP.

**[⬇ Descargar la última versión (firmada por Mozilla)](https://github.com/santi-ago/warp-split-proxy/releases/latest)** ·
[Instrucciones de instalación](#instalación)

## Cómo funciona

- **Enrutamiento por lista:** los dominios de la lista (con sus subdominios) van por el proxy
  SOCKS5 de WARP (`127.0.0.1:40000`). Todo lo demás va directo.
- **Detección de bloqueos:** cuando una página o uno de sus recursos falla con un error de red
  (tiempo agotado o conexión cortada), la extensión resuelve el dominio y comprueba si su IP está en
  los [rangos de Cloudflare](https://www.cloudflare.com/ips/). Si lo está, muestra una notificación
  y lo deja pendiente en el menú (aunque cierres la notificación).
- **Agregar y abrir:** al agregar un sitio desde la notificación o el menú, la extensión trae al
  frente la pestaña donde falló y vuelve a abrir la página, ya por WARP. Si esa pestaña se cerró o
  ya muestra otro sitio, abre una nueva. Después comprueba si la página cargó.
- **Historial:** guarda los últimos 200 eventos (bloqueos detectados, avisos cerrados, sitios
  agregados, quitados o ignorados, si la página cargó por WARP o siguió fallando, WARP caído). El
  menú muestra los más recientes y "Ver historial completo" abre una página con filtro y
  exportación a CSV.
- **Detección rápida (opcional, activada por defecto):** al abrir un sitio de Cloudflare que no
  está en la lista, pide `/cdn-cgi/trace` (unos pocos bytes). Si no responde en 6 s, avisa sin
  esperar a que Firefox se rinda.
- **Aviso de WARP caído:** si el proxy no responde, te avisa que conectes WARP.
- Los rangos de Cloudflare vienen incluidos y se actualizan solos una vez por semana.

## Requisitos

1. **Cloudflare WARP** instalado y en **modo Proxy**:

   ```powershell
   & "C:\Program Files\Cloudflare\Cloudflare WARP\warp-cli.exe" mode proxy
   & "C:\Program Files\Cloudflare\Cloudflare WARP\warp-cli.exe" proxy port 40000
   & "C:\Program Files\Cloudflare\Cloudflare WARP\warp-cli.exe" connect
   ```

2. **Firefox 140 o superior** (escritorio). En Android no está soportada: la API `dns` que usa
   para detectar bloqueos no existe allí.
3. Ninguna otra extensión de proxy activa (FoxyProxy, etc.), porque chocan entre sí.

## Instalación

### Versión firmada (recomendada)

1. Cumple los [requisitos](#requisitos): WARP en modo Proxy y sin otras extensiones de proxy.
2. Descarga el archivo `.xpi` de la
   **[última versión](https://github.com/santi-ago/warp-split-proxy/releases/latest)** (en *Assets*).
3. Arrastra el `.xpi` a una ventana de Firefox y acepta los permisos.
   También puedes ir a `about:addons` → ⚙️ → **Instalar complemento desde archivo…**

Está firmada por Mozilla (distribución no listada), así que queda instalada de forma permanente.
Si tenías cargada una versión temporal, quítala antes en `about:debugging`.

### Temporal (para desarrollo)

1. Abre `about:debugging#/runtime/this-firefox`.
2. **Cargar complemento temporal…** y elige `manifest.json` de esta carpeta.

Se borra al cerrar Firefox.

### Firmar una versión propia

Firefox solo instala de forma permanente extensiones firmadas. Cada firma necesita un número de
`version` mayor en `manifest.json`.

- **Desde la web:** comprime los archivos de la extensión (con `manifest.json` en la raíz, sin
  `README.md` ni `.gitignore`) y súbelos en el
  [Developer Hub](https://addons.mozilla.org/developers/addon/submit/distribution) eligiendo
  **On your own**. Cuando se apruebe, descarga el `.xpi` con clic derecho → *Guardar enlace como…*
  (un clic normal lo instala en Firefox).
- **Con `web-ext`** (requiere Node.js): crea una clave de API en
  [addons.mozilla.org](https://addons.mozilla.org/developers/addon/api/key/) y ejecuta:

  ```powershell
  npx web-ext sign --channel=unlisted --api-key=<JWT issuer> --api-secret=<JWT secret> --ignore-files README.md dist
  ```

  Esto genera un `.xpi` firmado en `web-ext-artifacts/` que puedes instalar arrastrándolo a Firefox.

## Uso

Haz clic en el icono de la nube naranja:

- **Estado de WARP** y punto de salida.
- **Tu IP real** (conexión directa) y la **IP de WARP**, con el país. Clic en una IP para copiarla.
  El icono del ojo oculta tu IP real (útil al compartir pantalla); la preferencia se recuerda.
- **Esta pestaña:** botón para enviar el sitio actual por WARP.
- **Posibles bloqueos detectados:** *Agregar* (envía el sitio por WARP y abre la página) o *Ignorar*.
- **Sitios por WARP:** la lista, con opción de agregar o quitar.
- **Historial:** los eventos más recientes y el enlace al historial completo.
- **Opciones:** detección rápida, puerto del proxy, restablecer ignorados.

El número en el icono indica las sugerencias pendientes. Si dice `off`, la extensión está pausada
y todo va directo.

## Permisos

| Permiso | Para qué |
|---|---|
| `proxy` | Decidir qué peticiones van por WARP |
| `webRequest` | Detectar peticiones que fallan |
| `dns` | Resolver la IP de un sitio para saber si es de Cloudflare |
| `notifications` | Avisos de posibles bloqueos |
| `storage` | Guardar la lista y las opciones |
| `tabs` | Saber la pestaña actual y recargarla |
| `<all_urls>` | Aplicar todo lo anterior a cualquier sitio |

La extensión no recopila ni envía datos. Las únicas peticiones propias son `/cdn-cgi/trace` (prueba
rápida, estado de WARP y consulta de tu IP real y la de WARP, cada vez que abres el menú) y la
descarga semanal de los rangos de Cloudflare.

## Limitaciones

- Solo detecta bloqueos de sitios alojados en Cloudflare. Los demás se pueden agregar a mano.
- El dominio sugerido se calcula de forma aproximada (`sub.ejemplo.com` → `ejemplo.com`,
  `www.ejemplo.com.co` → `ejemplo.com.co`) y se puede editar.
- WARP gratuito no permite reenvío de puertos ni elige el país de salida.
- WARP no es una herramienta de anonimato: Cloudflare conoce tu conexión.

## Estructura

```
manifest.json   Manifiesto (MV2, Firefox)
lib.js          Rangos de Cloudflare, CIDR IPv4/IPv6, utilidades de dominios
background.js   Proxy, detección, avisos y mensajes del menú
popup.html/.js/.css  Menú de la barra de herramientas
history.html/.js/.css  Página de historial completo
events.js       Textos de los eventos del historial
icons/          Iconos
```
