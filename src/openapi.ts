export const openApiDocument = {
  openapi: '3.0.3',
  info: {
    title: 'Tomato Live API',
    version: '1.0.0',
    description: 'Order dispatch and live tracking backend API.'
  },
  servers: [{ url: '/' }],
  paths: {
    '/health': { get: { summary: 'API health check', responses: { '200': { description: 'Healthy' } } } },
    '/api/auth/register': { post: { summary: 'Register a customer, restaurant, or rider', responses: { '201': { description: 'Registered' } } } },
    '/api/auth/login': { post: { summary: 'Log in', responses: { '200': { description: 'Authenticated' } } } },
    '/api/auth/me': { get: { summary: 'Get the authenticated actor', responses: { '200': { description: 'Actor' } } } },
    '/api/orders': {
      post: {
        summary: 'Create an order (payment remains pending)',
        parameters: [{ in: 'header', name: 'Idempotency-Key', required: true, schema: { type: 'string' } }],
        security: [{ bearerAuth: [] }],
        responses: { '201': { description: 'Created' }, '200': { description: 'Idempotent replay' }, '409': { description: 'Idempotency conflict' } }
      }
    },
    '/api/orders/{id}': {
      get: { summary: 'Get an order', security: [{ bearerAuth: [] }], parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Order' } } }
    },
    '/api/orders/{id}/status': {
      post: { summary: 'Request an order state transition; READY enqueues dispatch', security: [{ bearerAuth: [] }], parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'Updated' }, '409': { description: 'Transition rejected or payment required' } } }
    },
    '/api/eval/actors': {
      post: {
        summary: 'Create evaluation actors (requires EVAL_ACTORS_ENABLED)',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['riders', 'restaurants', 'customers', 'near', 'rider_capacity'], properties: { riders: { type: 'integer', minimum: 0, maximum: 1000 }, restaurants: { type: 'integer', minimum: 0, maximum: 1000 }, customers: { type: 'integer', minimum: 0, maximum: 1000 }, near: { type: 'object', required: ['lat', 'lng'], properties: { lat: { type: 'number', minimum: -90, maximum: 90 }, lng: { type: 'number', minimum: -180, maximum: 180 } } }, rider_capacity: { type: 'integer', minimum: 1, maximum: 100 }, seed: { type: 'integer' } } } } } },
        responses: { '200': { description: 'Evaluation actors' }, '404': { description: 'Disabled' } }
      }
    },
    '/api/riders/{id}/location': {
      post: {
        summary: 'Ingest authenticated rider location',
        security: [{ bearerAuth: [] }],
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['lat', 'lng'], properties: { lat: { type: 'number', minimum: -90, maximum: 90 }, lng: { type: 'number', minimum: -180, maximum: 180 } } } } } },
        responses: { '200': { description: 'Location accepted' }, '400': { description: 'Invalid coordinates' }, '403': { description: 'Not this rider' } }
      },
      get: {
        summary: 'Get own rider location or read it as admin',
        security: [{ bearerAuth: [] }],
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Rider location' } }
      }
    },
    '/api/riders/{id}/offers': {
      get: {
        summary: 'List unexpired offers for the authenticated rider',
        security: [{ bearerAuth: [] }],
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Offers' }, '403': { description: 'Not this rider' } }
      }
    },
    '/api/riders/{id}/offers/{offerId}/accept': {
      post: {
        summary: 'Accept an unexpired rider offer',
        security: [{ bearerAuth: [] }],
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string' } }, { in: 'path', name: 'offerId', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: { '200': { description: 'Accepted' }, '409': { description: 'Expired, assigned, or unavailable' } }
      }
    },
    '/api/orders/{id}/track': {
      get: {
        summary: 'Stream an authorized order snapshot and status/location updates over SSE',
        security: [{ bearerAuth: [] }],
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'string', format: 'uuid' } }, { in: 'header', name: 'Last-Event-ID', required: false, schema: { type: 'integer' } }],
        responses: { '200': { description: 'Server-sent event stream' }, '403': { description: 'Not authorized for this order' } }
      }
    },
    '/api/payments/webhook': {
      post: {
        summary: 'Receive a timestamped HMAC-SHA256 payment webhook',
        parameters: [{ in: 'header', name: 'X-Signature', required: true, schema: { type: 'string', example: 't=unix-seconds,v1=hex-hmac' } }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['id', 'type', 'data'], properties: { id: { type: 'string' }, type: { type: 'string', enum: ['payment.succeeded'] }, data: { type: 'object', required: ['order_id', 'amount'], properties: { order_id: { type: 'string', format: 'uuid' }, amount: { type: 'number' } } } } } } } },
        responses: { '200': { description: 'Webhook processed or duplicate acknowledged' }, '401': { description: 'Invalid signature or timestamp' }, '409': { description: 'Payment amount mismatch' } }
      }
    },
    '/api/support/ask': {
      post: {
        summary: 'Ask a question answered from authorized live order facts',
        security: [{ bearerAuth: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['order_id', 'question'], properties: { order_id: { type: 'string', format: 'uuid' }, question: { type: 'string', minLength: 3, maxLength: 1000 } } } } } },
        responses: { '200': { description: 'Grounded support answer and delay classification' }, '403': { description: 'Not authorized for this order' }, '404': { description: 'Order not found' } }
      }
    }
  },
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } }
  }
} as const;
