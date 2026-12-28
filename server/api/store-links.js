const log = require('../log');
const { getAnonymousSdk } = require('../api-util/sdk');
const { createStoreIndex } = require('../api-util/storeIndex');

// Pieza 229: dice qué publicaciones pertenecen a un comercio. Devuelve solo ids públicos.
// GET /api/store-links/:clientifyAddressId/products -> { productIds: [...] }
// GET /api/store-links/:clientifyAddressId/store    -> { storeId: '...' | null }
let sdk = null;
const storeIndex = createStoreIndex({
  getSdk: () => {
    // Una sola instancia: así el token anónimo se reutiliza.
    sdk = sdk || getAnonymousSdk();
    return sdk;
  },
  onError: e => log.error(e, 'store-index-refresh-failed'),
});

const VALID_ADDRESS = /^\d{1,20}$/;

const createHandler = getLinks => async (req, res) => {
  const { clientifyAddressId } = req.params;
  if (!VALID_ADDRESS.test(clientifyAddressId)) {
    return res.status(400).json({ error: 'Invalid clientifyAddressId' });
  }
  try {
    const links = await getLinks(clientifyAddressId);
    // El borde (Cloudflare) puede guardar la respuesta: es igual para todos y no tiene datos privados.
    res.set('Cache-Control', 'public, max-age=60, s-maxage=300');
    return res.status(200).json(links);
  } catch (e) {
    res.set('Cache-Control', 'no-store');
    return res.status(503).json({ error: 'Store index is not available' });
  }
};

exports.createHandler = createHandler;
exports.productLinks = createHandler(async address => ({
  productIds: await storeIndex.getProductIds(address),
}));
exports.storeLink = createHandler(async address => ({
  storeId: await storeIndex.getStoreId(address),
}));
