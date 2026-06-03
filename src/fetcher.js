import { chromium } from 'playwright';

const PRODUCT_PAGE_BASE = 'https://shopee.vn/product';
const API_URL_PATTERN = /shopee\.vn\/api\/v4\/pdp\/get_pc(\?|$)/;

/**
 * Lấy dữ liệu sản phẩm từ shopee.vn bằng cách intercept API /api/v4/pdp/get_pc
 * @param {string|number} shopId
 * @param {string|number} itemId
 * @param {object} options
 */
export async function fetchProduct(shopId, itemId, { cookies = [], headless = true, timeout = 30000 } = {}) {
  let browser;
  try {
    browser = await chromium.launch({
      headless,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });

    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      viewport: { width: 1280, height: 800 },
      locale: 'vi-VN',
      timezoneId: 'Asia/Ho_Chi_Minh',
    });

    if (cookies.length > 0) {
      await context.addCookies(normalizeCookies(cookies));
    }

    const page = await context.newPage();

    // Bẫy response trước khi navigate
    const apiResponsePromise = page.waitForResponse(
      r => API_URL_PATTERN.test(r.url()) && r.request().method() === 'GET',
      { timeout }
    );

    const productUrl = `${PRODUCT_PAGE_BASE}/${shopId}/${itemId}`;
    const navRes = await page.goto(productUrl, {
      waitUntil: 'load',
      timeout,
    }).catch(err => {
      if (err.name === 'TimeoutError') {
        const e = new Error(`Timeout ${timeout}ms khi tải trang`);
        e.code = 'TIMEOUT';
        throw e;
      }
      throw err;
    });

    checkNavAuth(navRes, page.url());

    let apiRes = await apiResponsePromise.catch(() => null);

    if (!apiRes) {
      // SPA chưa mount kịp — thử thêm lần nữa sau networkidle
      const retryPromise = page.waitForResponse(
        r => API_URL_PATTERN.test(r.url()) && r.request().method() === 'GET',
        { timeout: 10000 }
      ).catch(() => null);

      await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
      apiRes = await retryPromise;

      if (!apiRes) {
        throw new Error(
          'Trang đã load nhưng không bắt được request tới /api/v4/pdp/get_pc. ' +
          'Thử --headless false để quan sát.'
        );
      }
    }

    return await parseApiResponse(apiRes, shopId, itemId);

  } finally {
    if (browser) await browser.close();
  }
}

/**
 * Parse URL shopee.vn thành { shopId, itemId }
 * Hỗ trợ các dạng:
 *   https://shopee.vn/product/1036648426/29514717079
 *   https://shopee.vn/ten-san-pham-i.1036648426.29514717079
 */
export function parseShopeeUrl(url) {
  // Dạng /product/{shopId}/{itemId}
  const productMatch = url.match(/shopee\.vn\/product\/(\d+)\/(\d+)/);
  if (productMatch) {
    return { shopId: productMatch[1], itemId: productMatch[2] };
  }

  // Dạng slug-i.{shopId}.{itemId}
  const slugMatch = url.match(/shopee\.vn\/.+-i\.(\d+)\.(\d+)/);
  if (slugMatch) {
    return { shopId: slugMatch[1], itemId: slugMatch[2] };
  }

  return null;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function parseApiResponse(apiRes, shopId, itemId) {
  const status = apiRes.status();

  if (status === 401 || status === 403) {
    const e = new Error(`API trả về HTTP ${status} — Có thể bị block hoặc cần đăng nhập`);
    e.code = 'AUTH_ERROR';
    throw e;
  }

  if (status === 404) {
    const e = new Error(`Không tìm thấy sản phẩm shop_id=${shopId} item_id=${itemId}`);
    e.code = 'NOT_FOUND';
    throw e;
  }

  const json = await apiRes.json().catch(() => {
    throw new Error('Không parse được JSON từ response API');
  });

  if (json.code === 4 || json.code === 401 || json.code === 403) {
    const e = new Error(`API code=${json.code}: ${json.msg || 'Unauthorized'}`);
    e.code = 'AUTH_ERROR';
    throw e;
  }

  if (json.code !== 0) {
    const e = new Error(`API code=${json.code}: ${json.msg || 'Unknown error'}`);
    e.code = 'API_ERROR';
    throw e;
  }

  return json;
}

function checkNavAuth(navRes, currentUrl) {
  if (navRes?.status() === 401 || navRes?.status() === 403) {
    const e = new Error('Trang trả về lỗi xác thực.');
    e.code = 'AUTH_ERROR';
    throw e;
  }
  if (/login|signin|\/auth\b|\/sso\b/i.test(currentUrl)) {
    const e = new Error('Redirect về trang đăng nhập — Cookies hết hạn.');
    e.code = 'AUTH_ERROR';
    throw e;
  }
}

// ─── Normalize cookies (tương thích Cookie-Editor export) ────────────────────

const SAME_SITE_MAP = {
  no_restriction: 'None',
  unspecified: 'None',
  lax: 'Lax',
  strict: 'Strict',
  none: 'None',
};

function normalizeCookies(cookies) {
  return cookies.map(cookie => {
    const c = { ...cookie };
    if (c.sameSite != null) {
      c.sameSite = SAME_SITE_MAP[String(c.sameSite).toLowerCase()] || 'None';
    } else {
      delete c.sameSite;
    }
    if (c.expirationDate != null && c.expires == null) c.expires = c.expirationDate;
    delete c.expirationDate;
    if (c.domain && !c.domain.startsWith('.') && !c.domain.startsWith('http')) {
      c.domain = '.' + c.domain;
    }
    return c;
  });
}
