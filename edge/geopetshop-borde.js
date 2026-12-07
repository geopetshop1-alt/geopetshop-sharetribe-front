// Pieza 154 · Puente de borde de GeoPetShop (Cloudflare Worker "geopetshop-borde").
// Recibe todas las visitas de geopetshop.com y www.geopetshop.com y las pasa al
// servidor propio en Render (geopetshop-web). Esta copia es la fuente de verdad:
// si se cambia el Worker en el panel de Cloudflare, actualizar este archivo.
//
// Qué hace:
// 1. Redirige www → geopetshop.com (301), igual que el sitio anterior.
// 2. Visitantes sin sesión y GET: deja que Cloudflare guarde la página según el
//    Cache-Control del servidor (s-maxage=600 solo en páginas públicas; lo privado
//    viene con no-store y no se guarda).
// 3. Visitantes con sesión de Sharetribe (cookie st-*-token con refresh_token) o
//    cualquier método que no sea GET: pasan directo, sin caché.
// 4. Agrega el encabezado x-origen-andacollo si existe el secreto ORIGIN_SECRET,
//    para que el servidor rechace a quien intente entrar salteando el borde.
// 5. Corrige redirecciones que apunten al dominio interno de Render.
//
// Si el Worker falla o se desactiva, el DNS sigue apuntando al servidor anterior.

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
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.hostname === `www.${PUBLIC_HOST}`) {
      url.hostname = PUBLIC_HOST;
      return Response.redirect(url.toString(), 301);
    }

    const originUrl = `https://${ORIGIN_HOST}${url.pathname}${url.search}`;
    const headers = new Headers(request.headers);
    headers.set('x-forwarded-host', url.hostname);
    headers.set('x-forwarded-proto', 'https');
    if (env && env.ORIGIN_SECRET) headers.set('x-origen-andacollo', env.ORIGIN_SECRET);

    const isRead = request.method === 'GET' || request.method === 'HEAD';
    const cacheable = isRead && !hasSession(request.headers.get('cookie'));

    const init = {
      method: request.method,
      headers,
      redirect: 'manual',
    };
    if (cacheable) init.cf = { cacheEverything: true };
    else init.cache = 'no-store';
    if (!isRead) init.body = request.body;

    let response = await fetch(originUrl, init);

    const location = response.headers.get('location');
    if (location && location.includes(ORIGIN_HOST)) {
      const fixed = new Headers(response.headers);
      fixed.set('location', location.split(ORIGIN_HOST).join(PUBLIC_HOST));
      response = new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: fixed,
      });
    }

    return response;
  },
};
