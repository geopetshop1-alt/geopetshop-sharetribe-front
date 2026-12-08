// Pieza 154 · Puente de borde de GeoPetShop (Cloudflare Worker "geopetshop-borde").
// Recibe todas las visitas de geopetshop.com y www.geopetshop.com y las pasa al
// servidor propio en Render (geopetshop-web). Esta copia es la fuente de verdad:
// si se cambia el Worker en el panel de Cloudflare, actualizar este archivo.
// (En el panel está cargada una versión compacta equivalente, sin comentarios.)
//
// Qué hace:
// 1. Redirige www → geopetshop.com (301).
// 2. GET de visitantes sin sesión: busca la página en la caché de Cloudflare del
//    punto de presencia (Buenos Aires para el público argentino). Si no está, la
//    pide al servidor y la guarda solo si el servidor la marcó como pública
//    (Cache-Control con s-maxage, sin Set-Cookie). Lo privado viene con no-store.
// 3. Visitantes con sesión de Sharetribe (cookie st-*-token con refresh_token) o
//    cualquier método que no sea GET: pasan directo, sin caché.
// 4. Agrega x-origen-andacollo si existe el secreto ORIGIN_SECRET, para que el
//    servidor rechace a quien intente entrar salteando el borde.
// 5. Corrige redirecciones que apunten al dominio interno de Render.
// 6. Marca cada respuesta con x-borde-cache: HIT, MISS o BYPASS (para medir).
//
// La ruta está en modo "fail open": si el Worker falla, Cloudflare deja pasar la
// visita al destino del DNS.

const ORIGIN_HOST = 'geopetshop-web.onrender.com';
const PUBLIC_HOST = 'geopetshop.com';

const hasSession = cookieHeader => {
  if (!cookieHeader) return false;
  let decoded = cookieHeader;
  try {
    decoded = decodeURIComponent(cookieHeader);
  } catch (e) {
    // cookie mal codificada: se evalúa tal cual
  }
  return /st-[^=;]+-token=[^;]*refresh_token/.test(decoded);
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.hostname === `www.${PUBLIC_HOST}`) {
      url.hostname = PUBLIC_HOST;
      return Response.redirect(url.toString(), 301);
    }

    const isRead = request.method === 'GET' || request.method === 'HEAD';
    const cacheable = request.method === 'GET' && !hasSession(request.headers.get('cookie'));
    const cacheKey = new Request(`https://${PUBLIC_HOST}${url.pathname}${url.search}`);
    const cache = caches.default;

    if (cacheable) {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const fromCache = new Response(hit.body, hit);
        fromCache.headers.set('x-borde-cache', 'HIT');
        return fromCache;
      }
    }

    const headers = new Headers(request.headers);
    headers.set('x-forwarded-host', url.hostname);
    headers.set('x-forwarded-proto', 'https');
    if (env && env.ORIGIN_SECRET) headers.set('x-origen-andacollo', env.ORIGIN_SECRET);

    const init = { method: request.method, headers, redirect: 'manual' };
    if (!isRead) init.body = request.body;

    const originResponse = await fetch(`https://${ORIGIN_HOST}${url.pathname}${url.search}`, init);
    const location = originResponse.headers.get('location');
    const response = new Response(originResponse.body, originResponse);
    if (location && location.includes(ORIGIN_HOST)) {
      response.headers.set('location', location.split(ORIGIN_HOST).join(PUBLIC_HOST));
    }

    const cacheControl = response.headers.get('cache-control') || '';
    const storable =
      cacheable &&
      response.status === 200 &&
      /s-maxage=\d+/.test(cacheControl) &&
      !response.headers.has('set-cookie');

    if (storable) {
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
      response.headers.set('x-borde-cache', 'MISS');
    } else {
      response.headers.set('x-borde-cache', 'BYPASS');
    }
    return response;
  },
};
