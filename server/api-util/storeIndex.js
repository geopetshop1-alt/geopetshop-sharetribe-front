/**
 * Pieza 229 (Andacollo, 28/12/2026): índice de comercios en memoria.
 *
 * Problema que resuelve: cada ficha recorría TODO el catálogo de Sharetribe (hasta 25 búsquedas
 * por visita) para encontrar los productos de una tienda o la tienda de un producto.
 *
 * Ahora el servidor lee el catálogo una sola vez cada tanto y guarda únicamente los ids públicos,
 * agrupados por metadata.clientifyAddressId. Cada ficha pide después solo lo suyo, por id.
 *
 * Reglas:
 * - Lee como visitante anónimo: solo entran publicaciones que cualquiera puede ver.
 * - Una sola lectura a la vez, aunque lleguen muchas visitas juntas.
 * - Lo nuevo aparece enseguida: Sharetribe devuelve primero lo más nuevo, así que cada poco se
 *   lee solo la primera página (1 búsqueda) y se suma lo que falte. Esa lectura se espera, con tope.
 * - La lectura completa, al vencer, se hace por detrás: responde con lo que tiene.
 * - Si la lectura falla, conserva el último índice completo y espera antes de reintentar.
 *   Nunca reemplaza un índice completo por uno parcial.
 */
const PER_PAGE = 100;
// Sharetribe no permite pasar de 10.000 resultados (100 páginas de 100).
const MAX_PAGES = 100;
const PARALLEL_PAGES = 4;
const RETRY_DELAY_MS = 60 * 1000;
// Lo máximo que una visita espera la lectura de novedades.
const NEWEST_WAIT_MS = 1500;

const minutes = n => n * 60 * 1000;

const readPage = async (sdk, listingType, page) => {
  const response = await sdk.listings.query({
    pub_listingType: listingType,
    perPage: PER_PAGE,
    page,
    'fields.listing': ['metadata'],
  });
  return { listings: response.data.data, totalPages: response.data.meta.totalPages || 1 };
};

const readAll = async (sdk, listingType, onError) => {
  const first = await readPage(sdk, listingType, 1);
  const lastPage = Math.min(first.totalPages, MAX_PAGES);
  if (first.totalPages > MAX_PAGES) {
    onError(new Error(`Store index: ${listingType} exceeds ${MAX_PAGES} pages`));
  }

  const listings = [...first.listings];
  for (let page = 2; page <= lastPage; page += PARALLEL_PAGES) {
    const count = Math.min(PARALLEL_PAGES, lastPage - page + 1);
    const batch = await Promise.all(
      Array.from({ length: count }, (_, i) => readPage(sdk, listingType, page + i))
    );
    batch.forEach(result => listings.push(...result.listings));
  }

  const idsByAddress = new Map();
  listings.forEach(listing => {
    const address = listing?.attributes?.metadata?.clientifyAddressId;
    const id = listing?.id?.uuid;
    if (!address || !id) {
      return;
    }
    const key = String(address);
    const ids = idsByAddress.get(key) || [];
    // Si el catálogo cambia mientras se lee, una publicación puede venir en dos páginas.
    if (!ids.includes(id)) {
      idsByAddress.set(key, [...ids, id]);
    }
  });
  return idsByAddress;
};

// Suma al índice las publicaciones nuevas, manteniendo el orden (más nuevas primero).
const addNewest = (idsByAddress, listings) => {
  [...listings].reverse().forEach(listing => {
    const address = listing?.attributes?.metadata?.clientifyAddressId;
    const id = listing?.id?.uuid;
    if (!address || !id) {
      return;
    }
    const key = String(address);
    const ids = idsByAddress.get(key) || [];
    if (!ids.includes(id)) {
      idsByAddress.set(key, [id, ...ids]);
    }
  });
};

const waitAtMost = (promise, ms) => {
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(resolve, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

const createCollection = ({ listingType, ttl, newestTTL, getSdk, now, onError }) => {
  let data = null;
  let expiresAt = 0;
  let retryAt = 0;
  let lastError = null;
  let pending = null;
  let newestExpiresAt = 0;
  let pendingNewest = null;

  const refresh = () => {
    if (!pending) {
      pending = Promise.resolve()
        .then(() => readAll(getSdk(), listingType, onError))
        .then(result => {
          data = result;
          expiresAt = now() + ttl;
          newestExpiresAt = now() + newestTTL;
          lastError = null;
        })
        .catch(e => {
          lastError = e;
          retryAt = now() + RETRY_DELAY_MS;
          onError(e);
        })
        .finally(() => {
          pending = null;
        });
    }
    return pending;
  };

  const refreshNewest = () => {
    if (!pendingNewest) {
      // Se marca antes de leer: si falla, se reintenta recién en el próximo turno.
      newestExpiresAt = now() + newestTTL;
      const target = data;
      pendingNewest = Promise.resolve()
        .then(() => readPage(getSdk(), listingType, 1))
        .then(result => {
          addNewest(target, result.listings);
          // Si mientras tanto terminó una lectura completa, también se suma ahí.
          if (data !== target) {
            addNewest(data, result.listings);
          }
        })
        .catch(onError)
        .finally(() => {
          pendingNewest = null;
        });
    }
    return pendingNewest;
  };

  return async address => {
    const canTry = now() >= retryAt;
    if (!data) {
      if (pending || canTry) {
        await refresh();
      }
      if (!data) {
        throw lastError;
      }
    } else {
      if (now() >= expiresAt && canTry) {
        refresh();
      }
      if (pendingNewest || now() >= newestExpiresAt) {
        await waitAtMost(refreshNewest(), NEWEST_WAIT_MS);
      }
    }
    return data.get(String(address)) || [];
  };
};

/**
 * @param {Object} params
 * @param {Function} params.getSdk returns an anonymous SDK instance
 * @param {Function} [params.onError] error logger
 * @param {Function} [params.now] clock (for tests)
 * @param {number} [params.productsTTL] ms
 * @param {number} [params.storesTTL] ms
 * @param {number} [params.newestProductsTTL] ms
 * @param {number} [params.newestStoresTTL] ms
 */
exports.createStoreIndex = ({
  getSdk,
  onError = () => {},
  now = Date.now,
  productsTTL = minutes(10),
  storesTTL = minutes(60),
  newestProductsTTL = minutes(1),
  newestStoresTTL = minutes(5),
}) => {
  const common = { getSdk, now, onError };
  const products = createCollection({
    ...common,
    listingType: 'productos',
    ttl: productsTTL,
    newestTTL: newestProductsTTL,
  });
  const stores = createCollection({
    ...common,
    listingType: 'tienda',
    ttl: storesTTL,
    newestTTL: newestStoresTTL,
  });

  return {
    getProductIds: address => products(address),
    // Si hubiera dos tiendas con el mismo comercio, vale la primera (igual que antes).
    getStoreId: address => stores(address).then(ids => ids[0] || null),
  };
};
