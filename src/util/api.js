// These helpers are calling this template's own server-side routes
// so, they are not directly calling Marketplace API or Integration API.
// You can find these api endpoints from 'server/api/...' directory

import appSettings from '../config/settings';
import { types as sdkTypes, transit } from './sdkLoader';
import Decimal from 'decimal.js';

export const apiBaseUrl = marketplaceRootURL => {
  const port = process.env.REACT_APP_DEV_API_SERVER_PORT;
  const useDevApiServer = process.env.NODE_ENV === 'development' && !!port;

  // In development, the dev API server is running in a different port
  if (useDevApiServer) {
    return `http://localhost:${port}`;
  }

  // Otherwise, use the given marketplaceRootURL parameter or the same domain and port as the frontend
  return marketplaceRootURL ? marketplaceRootURL.replace(/\/$/, '') : `${window.location.origin}`;
};

// Application type handlers for JS SDK.
//
// NOTE: keep in sync with `typeHandlers` in `server/api-util/sdk.js`
export const typeHandlers = [
  // Use Decimal type instead of SDK's BigDecimal.
  {
    type: sdkTypes.BigDecimal,
    customType: Decimal,
    writer: v => new sdkTypes.BigDecimal(v.toString()),
    reader: v => new Decimal(v.value),
  },
];

const serialize = data => {
  return transit.write(data, { typeHandlers, verbose: appSettings.sdk.transitVerbose });
};

const deserialize = str => {
  return transit.read(str, { typeHandlers });
};

const methods = {
  POST: 'POST',
  GET: 'GET',
  PUT: 'PUT',
  PATCH: 'PATCH',
  DELETE: 'DELETE',
};

// If server/api returns data from SDK, you should set Content-Type to 'application/transit+json'
const request = (path, options = {}) => {
  const url = `${apiBaseUrl()}${path}`;
  const { credentials, headers, body, ...rest } = options;

  // If headers are not set, we assume that the body should be serialized as transit format.
  const shouldSerializeBody =
    (!headers || headers['Content-Type'] === 'application/transit+json') && body;
  const bodyMaybe = shouldSerializeBody ? { body: serialize(body) } : {};

  const fetchOptions = {
    credentials: credentials || 'include',
    // Since server/api mostly talks to Marketplace API using SDK,
    // we default to 'application/transit+json' as content type (as SDK uses transit).
    headers: headers || { 'Content-Type': 'application/transit+json' },
    ...bodyMaybe,
    ...rest,
  };

  return window.fetch(url, fetchOptions).then(res => {
    const contentTypeHeader = res.headers.get('Content-Type');
    const contentType = contentTypeHeader ? contentTypeHeader.split(';')[0] : null;

    if (res.status >= 400) {
      return res.json().then(data => {
        let e = new Error();
        e = Object.assign(e, data);

        throw e;
      });
    }
    if (contentType === 'application/transit+json') {
      return res.text().then(deserialize);
    } else if (contentType === 'application/json') {
      return res.json();
    }
    return res.text();
  });
};

// Keep the previous parameter order for the post method.
// For now, only POST has own specific function, but you can create more or use request directly.
const post = (path, body, options = {}) => {
  const requestOptions = {
    ...options,
    method: methods.POST,
    body,
  };

  return request(path, requestOptions);
};

// Pieza 229: ids of the listings that belong to a store (clientifyAddressId).
//
// See `server/api/store-links.js`. The answer is public and the same for every visitor.
const getStoreLinks = (clientifyAddressId, resource) =>
  request(`/api/store-links/${encodeURIComponent(clientifyAddressId)}/${resource}`, {
    method: methods.GET,
  });
export const fetchStoreProductIds = clientifyAddressId =>
  getStoreLinks(clientifyAddressId, 'products').then(data => data.productIds);
export const fetchStoreId = clientifyAddressId =>
  getStoreLinks(clientifyAddressId, 'store').then(data => data.storeId);

// Fetch transaction line items from the local API endpoint.
//
// See `server/api/transaction-line-items.js` to see what data should
// be sent in the body.
export const transactionLineItems = body => {
  return post('/api/transaction-line-items', body);
};

// Initiate a privileged transaction.
//
// With privileged transitions, the transactions need to be created
// from the backend. This endpoint enables sending the order data to
// the local backend, and passing that to the Marketplace API.
//
// See `server/api/initiate-privileged.js` to see what data should be
// sent in the body.
export const initiatePrivileged = body => {
  return post('/api/initiate-privileged', body);
};

// Transition a transaction with a privileged transition.
//
// This is similar to the `initiatePrivileged` above. It will use the
// backend for the transition. The backend endpoint will add the
// payment line items to the transition params.
//
// See `server/api/transition-privileged.js` to see what data should
// be sent in the body.
export const transitionPrivileged = body => {
  return post('/api/transition-privileged', body);
};

// Create user with identity provider (e.g. Facebook or Google)
//
// If loginWithIdp api call fails and user can't authenticate to Marketplace API with idp
// we will show option to create a new user with idp.
// For that user needs to confirm data fetched from the idp.
// After the confirmation, this endpoint is called to create a new user with confirmed data.
//
// See `server/api/auth/createUserWithIdp.js` to see what data should
// be sent in the body.
export const createUserWithIdp = body => {
  return post('/api/auth/create-user-with-idp', body);
};

// Check if user can be deleted and then delete the user. Endpoint logic
// must be modified to accommodate the transaction processes used in
// the marketplace.
export const deleteUserAccount = body => {
  return post('/api/delete-account', body);
};

// Aviso a n8n (GPS-W1 → tabla gps_wa_clics) cuando un tutor toca "Consultar por WhatsApp".
// Alimenta el indicador principal del tablero GPS-M1.
//
// Va en paralelo al link de wa.me y nunca lo bloquea: sendBeacon se encola en el navegador
// y sobrevive a la navegación. Si falla, la consulta igual llega al comercio.
const GPS_WA_CLIC_WEBHOOK_URL = 'https://lautaroandacollosa.app.n8n.cloud/webhook/gps-wa-clic';

/**
 * Notify n8n (GPS-W1) that a WhatsApp button was clicked on a listing page.
 *
 * @param {Object} params
 * @param {String} params.fichaId UUID of the listing the user is viewing
 * @param {String} params.comercioNombre store name
 */
export const notifyWhatsAppClickToN8n = ({ fichaId, comercioNombre }) => {
  if (typeof window === 'undefined' || !fichaId) {
    return;
  }

  const url =
    `${GPS_WA_CLIC_WEBHOOK_URL}?ficha=${encodeURIComponent(fichaId)}` +
    `&comercio=${encodeURIComponent(String(comercioNombre || '').slice(0, 120))}` +
    '&o=ficha';

  try {
    if (window.navigator && typeof window.navigator.sendBeacon === 'function') {
      window.navigator.sendBeacon(url);
    } else {
      window.fetch(url, { method: 'POST', mode: 'no-cors', keepalive: true }).catch(() => {});
    }
  } catch (e) {
    // Nunca romper el clic por el aviso.
  }
};

export const trackWhatsAppClick = body => {
  return window.fetch(`${apiBaseUrl()}/api/whatsapp-click`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    keepalive: true,
  }).then(res => {
    if (!res.ok) {
      return res.json().then(data => {
        const error = new Error(data?.error || 'WhatsApp tracking failed');
        Object.assign(error, data);
        throw error;
      });
    }

    return null;
  });
};

export const trackListingView = body => {
  return window.fetch(`${apiBaseUrl()}/api/listing-view`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    keepalive: true,
  }).then(res => {
    if (!res.ok) {
      return res.json().then(data => {
        const error = new Error(data?.error || 'Listing view tracking failed');
        Object.assign(error, data);
        throw error;
      });
    }

    return null;
  });
};


export const trackSearchNoResults = body => {
  return window.fetch(`${apiBaseUrl()}/api/search-no-results`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  }).then(res => {
    if (!res.ok) {
      return res.json().then(data => {
        const error = new Error(data?.error || 'Search no-results tracking failed');
        Object.assign(error, data);
        throw error;
      });
    }

    return null;
  });
};
