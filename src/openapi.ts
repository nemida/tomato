export const openApiDocument = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API',
    version: '1.0.0',
    description: 'Order dispatch and live tracking backend API.'
  },
  servers: [{ url: '/' }],
  paths: {
    '/health': {
      get: { summary: 'API health check', responses: { '200': { description: 'Healthy' } } }
    },
    '/api/auth/register': {
      post: { summary: 'Register a customer, restaurant, or rider', responses: { '201': { description: 'Registered' } } }
    },
    '/api/auth/login': {
      post: { summary: 'Log in', responses: { '200': { description: 'Authenticated' } } }
    },
    '/api/auth/me': {
      get: { summary: 'Get the authenticated actor', responses: { '200': { description: 'Actor' } } }
    },
    '/api/orders': {
      post: { summary: 'Create an order', parameters: [{ in: 'header', name: 'Idempotency-Key', required: true, schema: { type: 'string' } }], responses: { '201': { description: 'Created' } } }
    },
    '/api/orders/{id}/status': {
      post: { summary: 'Update order status', parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Updated' } } }
    },
    '/api/riders/{id}/location': {
      post: { summary: 'Ingest rider location', parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Location accepted' } } }
    },
    '/api/riders/{id}/offers': {
      get: { summary: 'List rider offers', parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Offers' } } }
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: { summary: 'Accept a rider offer', parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }, { in: 'path', name: 'offerId', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Accepted' } } }
    },
    '/api/orders/{id}': {
      get: { summary: 'Get an order', parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Order' } } }
    },
    '/api/orders/{id}/track': {
      get: { summary: 'Stream order tracking events', parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Server-sent event stream' } } }
    },
    '/api/payments/webhook': {
      post: { summary: 'Receive signed payment provider events', responses: { '200': { description: 'Webhook processed' } } }
    },
    '/api/support/ask': {
      post: { summary: 'Ask a question grounded in order data', responses: { '200': { description: 'Support answer' } } }
    }
  }
} as const;
