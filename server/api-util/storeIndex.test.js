const { createStoreIndex } = require('./storeIndex');

const MINUTE = 60 * 1000;
const listing = (uuid, address) => ({
  id: { uuid },
  attributes: { metadata: address ? { clientifyAddressId: address } : {} },
});

// Catálogo falso con paginado, que cuenta las búsquedas.
const createFakeSdk = catalog => {
  const query = jest.fn(({ pub_listingType, page, perPage }) => {
    const all = catalog[pub_listingType];
    return Promise.resolve({
      data: {
        data: all.slice((page - 1) * perPage, page * perPage),
        meta: { totalPages: Math.max(1, Math.ceil(all.length / perPage)) },
      },
    });
  });
  return { listings: { query } };
};

const createCatalog = () => ({
  productos: Array.from({ length: 272 }, (_, i) => listing(`p${i}`, String(i % 36))),
  tienda: Array.from({ length: 2125 }, (_, i) => listing(`t${i}`, String(i))),
});

const flush = () => new Promise(resolve => setImmediate(resolve));

describe('storeIndex', () => {
  let time;
  let catalog;
  let sdk;
  let onError;
  let index;

  beforeEach(() => {
    time = 1000000;
    catalog = createCatalog();
    sdk = createFakeSdk(catalog);
    onError = jest.fn();
    index = createStoreIndex({ getSdk: () => sdk, now: () => time, onError });
  });

  it('returns the same products as filtering the whole catalog, in the same order', async () => {
    for (let address = 0; address < 36; address++) {
      const expected = catalog.productos
        .filter(p => p.attributes.metadata.clientifyAddressId === String(address))
        .map(p => p.id.uuid);
      expect(await index.getProductIds(String(address))).toEqual(expected);
    }
    expect(sdk.listings.query).toHaveBeenCalledTimes(3);
  });

  it('finds stores on any page and reads the catalog only once for many visits', async () => {
    const ids = await Promise.all(['0', '150', '2124'].map(a => index.getStoreId(a)));
    expect(ids).toEqual(['t0', 't150', 't2124']);
    for (let i = 0; i < 500; i++) {
      await index.getStoreId(String(i));
    }
    expect(sdk.listings.query).toHaveBeenCalledTimes(22);
  });

  it('returns empty results for unknown stores without new searches', async () => {
    expect(await index.getProductIds('999999')).toEqual([]);
    expect(await index.getStoreId('999999')).toBe(null);
    expect(await index.getStoreId('constructor')).toBe(null);
    expect(sdk.listings.query).toHaveBeenCalledTimes(25);
  });

  it('uses the first store when two share the same address', async () => {
    catalog.tienda = [listing('a', '7'), listing('b', '7')];
    expect(await index.getStoreId('7')).toBe('a');
  });

  it('shows a new product on the first visit after one minute, with one search', async () => {
    const before = await index.getProductIds('5');
    catalog.productos.unshift(listing('nuevo', '5'));
    time += MINUTE + 1;
    expect(await index.getProductIds('5')).toEqual(['nuevo', ...before]);
    await index.getProductIds('6');
    expect(sdk.listings.query).toHaveBeenCalledTimes(4);
  });

  it('links a new store after five minutes', async () => {
    expect(await index.getStoreId('777777')).toBe(null);
    catalog.tienda.unshift(listing('tienda-nueva', '777777'));
    time += 5 * MINUTE + 1;
    expect(await index.getStoreId('777777')).toBe('tienda-nueva');
    expect(sdk.listings.query).toHaveBeenCalledTimes(23);
  });

  it('does not make the visitor wait when reading the newest page hangs', async () => {
    const before = await index.getProductIds('5');
    sdk.listings.query = jest.fn(() => new Promise(() => {}));
    time += MINUTE + 1;
    const start = Date.now();
    expect(await index.getProductIds('5')).toEqual(before);
    expect(Date.now() - start).toBeLessThan(2500);
  });

  it('a full read behind picks up changes in old listings', async () => {
    await index.getProductIds('5');
    catalog.productos.push(listing('viejo-reasignado', '5'));
    time += 11 * MINUTE;
    await index.getProductIds('5');
    await flush();
    await flush();
    expect(await index.getProductIds('5')).toContain('viejo-reasignado');
  });

  it('keeps the last complete index when a refresh fails, and waits before retrying', async () => {
    const before = await index.getProductIds('5');
    const working = sdk.listings.query;
    let calls = 0;
    // Falla a mitad de la lectura completa y también en la de novedades
    sdk.listings.query = jest.fn(params => {
      calls += 1;
      return calls > 1 ? Promise.reject(new Error('caído')) : working(params);
    });
    time += 11 * MINUTE;
    await index.getProductIds('5');
    await flush();
    await flush();
    const callsAfterFailure = calls;
    for (let i = 0; i < 50; i++) {
      expect(await index.getProductIds('5')).toEqual(before);
    }
    expect(calls).toBe(callsAfterFailure);
    expect(onError.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('rejects when there is no index yet, does not hammer the API and then recovers', async () => {
    const working = sdk.listings.query;
    sdk.listings.query = jest.fn(() => Promise.reject(new Error('caído')));
    for (let i = 0; i < 20; i++) {
      await expect(index.getProductIds('5')).rejects.toThrow('caído');
    }
    expect(sdk.listings.query).toHaveBeenCalledTimes(1);
    sdk.listings.query = working;
    time += 2 * MINUTE;
    expect((await index.getProductIds('5')).length).toBeGreaterThan(0);
  });
});
