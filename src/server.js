import Fastify from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { fetchProduct, parseShopeeUrl } from './fetcher.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const COOKIES_PATH = resolve(__dirname, '../config/cookies.json');

let activeCookies = [];

function loadCookiesFromDisk() {
  if (existsSync(COOKIES_PATH)) {
    try {
      activeCookies = JSON.parse(readFileSync(COOKIES_PATH, 'utf-8'));
      console.log(`[cookies] Đã load ${activeCookies.length} cookies từ ${COOKIES_PATH}`);
    } catch (err) {
      console.warn(`[cookies] Không đọc được cookies.json: ${err.message}`);
    }
  } else {
    console.warn(`[cookies] CẢNH BÁO: Chưa có cookies.json — mọi request crawl sẽ bị từ chối (Shopee yêu cầu cookie).`);
  }
}

function saveCookiesToDisk(cookies) {
  writeFileSync(COOKIES_PATH, JSON.stringify(cookies, null, 2), 'utf-8');
}

const fastify = Fastify({
  logger: false,
  ajv: { customOptions: { strict: false } },
});

await fastify.register(swagger, {
  openapi: {
    info: {
      title: 'Shopee Product Tool API',
      description: 'API lấy dữ liệu sản phẩm từ shopee.vn (user thường, không cần affiliate)',
      version: '1.0.0',
    },
    tags: [
      { name: 'product', description: 'Lấy dữ liệu sản phẩm' },
      { name: 'cookies', description: 'Quản lý cookies (tuỳ chọn)' },
    ],
  },
});

await fastify.register(swaggerUi, {
  routePrefix: '/docs',
  uiConfig: { docExpansion: 'list', deepLinking: true },
});

const cookieItemSchema = {
  type: 'object',
  required: ['name', 'value'],
  properties: {
    name:           { type: 'string', example: 'SPC_SI' },
    value:          { type: 'string', example: 'abc123...' },
    domain:         { type: 'string', example: '.shopee.vn' },
    path:           { type: 'string', example: '/' },
    httpOnly:       { type: 'boolean' },
    secure:         { type: 'boolean' },
    sameSite:       { type: ['string', 'null'] },
    expires:        { type: 'number' },
    expirationDate: { type: 'number' },
  },
};

const errorSchema = {
  type: 'object',
  properties: {
    error:   { type: 'string' },
    code:    { type: 'string' },
    message: { type: 'string' },
  },
};

// ------- Route: GET /api/product/:shopId/:itemId -------
fastify.get('/api/product/:shopId/:itemId', {
  schema: {
    tags: ['product'],
    summary: 'Lấy dữ liệu sản phẩm theo shopId và itemId',
    description: 'Truy cập shopee.vn/product/{shopId}/{itemId} và trả về dữ liệu từ API /api/v4/pdp/get_pc.',
    params: {
      type: 'object',
      properties: {
        shopId: { type: 'string', description: 'Shop ID', example: '1036648426' },
        itemId: { type: 'string', description: 'Item ID', example: '29514717079' },
      },
      required: ['shopId', 'itemId'],
    },
    querystring: {
      type: 'object',
      properties: {
        headless: {
          type: 'string',
          enum: ['true', 'false'],
          default: 'true',
          description: 'Ẩn browser (false để debug)',
        },
        timeout: {
          type: 'integer',
          default: 30000,
          description: 'Timeout (ms)',
        },
      },
    },
    response: {
      200: { description: 'Dữ liệu sản phẩm từ Shopee API' },
      401: { description: 'Lỗi xác thực', ...errorSchema },
      404: { description: 'Không tìm thấy sản phẩm', ...errorSchema },
      408: { description: 'Timeout', ...errorSchema },
      500: { description: 'Lỗi server', ...errorSchema },
    },
  },
}, async (request, reply) => {
  const { shopId, itemId } = request.params;
  const headless = request.query.headless !== 'false';
  const timeout = Number(request.query.timeout) || 30000;

  if (activeCookies.length === 0) {
    return reply.code(401).send({
      error: 'NO_COOKIES',
      code: 'AUTH_ERROR',
      message: 'Chưa có cookies. Gọi POST /api/cookies để upload cookies đăng nhập.',
    });
  }

  try {
    const result = await fetchProduct(shopId, itemId, { cookies: activeCookies, headless, timeout });
    return result;
  } catch (err) {
    if (err.code === 'AUTH_ERROR') {
      return reply.code(401).send({ error: 'AUTH_ERROR', code: err.code, message: err.message });
    }
    if (err.code === 'NOT_FOUND') {
      return reply.code(404).send({ error: 'NOT_FOUND', code: err.code, message: err.message });
    }
    if (err.code === 'TIMEOUT') {
      return reply.code(408).send({ error: 'TIMEOUT', code: err.code, message: err.message });
    }
    return reply.code(500).send({ error: 'SERVER_ERROR', code: 'UNKNOWN', message: err.message });
  }
});

// ------- Route: POST /api/product/url -------
fastify.post('/api/product/url', {
  schema: {
    tags: ['product'],
    summary: 'Lấy dữ liệu sản phẩm theo URL shopee.vn',
    description: 'Nhận URL shopee.vn và trả về dữ liệu sản phẩm. Hỗ trợ /product/{shopId}/{itemId} và slug-i.{shopId}.{itemId}.',
    body: {
      type: 'object',
      required: ['url'],
      properties: {
        url: {
          type: 'string',
          description: 'URL sản phẩm shopee.vn',
          example: 'https://shopee.vn/product/1036648426/29514717079',
        },
        headless: { type: 'boolean', default: true },
        timeout:  { type: 'integer', default: 30000 },
      },
    },
    response: {
      200: { description: 'Dữ liệu sản phẩm từ Shopee API' },
      400: { description: 'URL không hợp lệ', ...errorSchema },
      401: { description: 'Lỗi xác thực', ...errorSchema },
      404: { description: 'Không tìm thấy sản phẩm', ...errorSchema },
      408: { description: 'Timeout', ...errorSchema },
      500: { description: 'Lỗi server', ...errorSchema },
    },
  },
}, async (request, reply) => {
  const { url, headless = true, timeout = 30000 } = request.body;

  const parsed = parseShopeeUrl(url);
  if (!parsed) {
    return reply.code(400).send({
      error: 'INVALID_URL',
      code: 'BAD_REQUEST',
      message: 'URL không hợp lệ. Hỗ trợ: /product/{shopId}/{itemId} hoặc slug-i.{shopId}.{itemId}',
    });
  }

  if (activeCookies.length === 0) {
    return reply.code(401).send({
      error: 'NO_COOKIES',
      code: 'AUTH_ERROR',
      message: 'Chưa có cookies. Gọi POST /api/cookies để upload cookies đăng nhập.',
    });
  }

  try {
    const result = await fetchProduct(parsed.shopId, parsed.itemId, { cookies: activeCookies, headless, timeout });
    return result;
  } catch (err) {
    if (err.code === 'AUTH_ERROR') {
      return reply.code(401).send({ error: 'AUTH_ERROR', code: err.code, message: err.message });
    }
    if (err.code === 'NOT_FOUND') {
      return reply.code(404).send({ error: 'NOT_FOUND', code: err.code, message: err.message });
    }
    if (err.code === 'TIMEOUT') {
      return reply.code(408).send({ error: 'TIMEOUT', code: err.code, message: err.message });
    }
    return reply.code(500).send({ error: 'SERVER_ERROR', code: 'UNKNOWN', message: err.message });
  }
});

// ------- Route: POST /api/cookies -------
fastify.post('/api/cookies', {
  schema: {
    tags: ['cookies'],
    summary: 'Cập nhật cookies (bắt buộc — Shopee yêu cầu xác thực)',
    description: 'Nhận mảng cookies export từ Cookie-Editor hoặc DevTools. Bắt buộc — Shopee trả về 403 nếu thiếu session cookies.',
    body: {
      type: 'array',
      items: cookieItemSchema,
      minItems: 1,
    },
    response: {
      200: {
        type: 'object',
        properties: {
          success: { type: 'boolean' },
          count:   { type: 'integer' },
          message: { type: 'string' },
        },
      },
    },
  },
}, async (request, reply) => {
  const cookies = request.body;
  try {
    saveCookiesToDisk(cookies);
    activeCookies = cookies;
    return { success: true, count: cookies.length, message: `Đã lưu ${cookies.length} cookies.` };
  } catch (err) {
    return reply.code(500).send({ error: 'SAVE_ERROR', code: 'IO_ERROR', message: err.message });
  }
});

// ------- Route: GET /api/cookies -------
fastify.get('/api/cookies', {
  schema: {
    tags: ['cookies'],
    summary: 'Xem trạng thái cookies hiện tại',
    response: {
      200: {
        type: 'object',
        properties: {
          count:   { type: 'integer' },
          names:   { type: 'array', items: { type: 'string' } },
          hasAuth: { type: 'boolean' },
        },
      },
    },
  },
}, async () => {
  const names = activeCookies.map(c => c.name);
  const hasAuth = names.some(n => n.startsWith('SPC_'));
  return { count: activeCookies.length, names, hasAuth };
});

// ------- Route: DELETE /api/cookies -------
fastify.delete('/api/cookies', {
  schema: {
    tags: ['cookies'],
    summary: 'Xoá cookies (crawl ẩn danh)',
    response: {
      200: {
        type: 'object',
        properties: {
          success: { type: 'boolean' },
          message: { type: 'string' },
          warning: { type: 'string' },
        },
      },
    },
  },
}, async () => {
  activeCookies = [];
  return { success: true, message: 'Đã xoá cookies.', warning: 'Crawl sẽ thất bại sau khi xóa cookies (Shopee yêu cầu xác thực).' };
});

// ------- Start -------
loadCookiesFromDisk();

const PORT = process.env.PORT || 3211;
const HOST = process.env.HOST || '0.0.0.0';

await fastify.listen({ port: Number(PORT), host: HOST });
console.log(`\n Server chạy tại: http://localhost:${PORT}`);
console.log(` Swagger UI:      http://localhost:${PORT}/docs\n`);
