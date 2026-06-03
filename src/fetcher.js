import { chromium } from 'playwright';

const PRODUCT_PAGE_BASE = 'https://shopee.vn/product';
const API_URL_PATTERN = /shopee\.vn\/api\/v4\/pdp\/get_pc(\?|$)/;

/**
 * Lấy dữ liệu sản phẩm từ shopee.vn.
 * Chiến lược: load toàn bộ trang như user thật, capture API response thụ động
 * trong quá trình load — không ngắt ngay khi thấy request.
 */
export async function fetchProduct(shopId, itemId, { cookies = [], headless = true, timeout = 30000 } = {}) {
  if (!cookies || cookies.length === 0) {
    const e = new Error('Cookies là bắt buộc. Shopee trả về 403 khi không có session. Cung cấp cookies đăng nhập hợp lệ.');
    e.code = 'NO_COOKIES';
    throw e;
  }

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

    await context.addCookies(normalizeCookies(cookies));

    const page = await context.newPage();

    // Bắt API response thụ động trong khi trang load — không dừng navigation
    let capturedApiData = null;
    const apiCaptured = new Promise(resolve => {
      page.on('response', async response => {
        if (
          API_URL_PATTERN.test(response.url()) &&
          response.request().method() === 'GET' &&
          capturedApiData === null
        ) {
          const status = response.status();
          const json = status < 400 ? await response.json().catch(() => null) : null;
          capturedApiData = { status, json };
          resolve();
        }
      });
    });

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

    // Để trang tiếp tục load đến networkidle — như user thật chờ trang xong
    // Đồng thời chờ API response nếu chưa có
    await Promise.all([
      page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {}),
      apiCaptured.catch(() => {}),
    ]);

    // Nếu SPA chưa mount xong kịp, chờ thêm
    if (!capturedApiData) {
      await Promise.race([
        apiCaptured,
        page.waitForTimeout(8000),
      ]);
    }

    if (!capturedApiData) {
      throw new Error(
        'Trang đã load nhưng không bắt được response từ /api/v4/pdp/get_pc. ' +
        'Thử --headless false để quan sát.'
      );
    }

    // Simulate hành vi user: delay ngẫu nhiên + scroll
    await page.waitForTimeout(randomBetween(800, 1800));
    await page.mouse.wheel(0, randomBetween(150, 500));
    await page.waitForTimeout(randomBetween(400, 900));

    return parseApiData(capturedApiData, shopId, itemId);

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
  const productMatch = url.match(/shopee\.vn\/product\/(\d+)\/(\d+)/);
  if (productMatch) {
    return { shopId: productMatch[1], itemId: productMatch[2] };
  }

  const slugMatch = url.match(/shopee\.vn\/.+-i\.(\d+)\.(\d+)/);
  if (slugMatch) {
    return { shopId: slugMatch[1], itemId: slugMatch[2] };
  }

  return null;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function parseApiData({ status, json }, shopId, itemId) {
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

  if (!json) {
    throw new Error('Không parse được JSON từ response API');
  }

  // Hỗ trợ cả format cũ {code, msg} và format mới {error, error_msg, bff_meta}
  // Format cũ: success = code === 0
  // Format mới: success = error === null (hoặc error === 0)
  const errorCode = json.code ?? json.error;
  const errorMsg  = json.msg  ?? json.error_msg;
  const isSuccess = errorCode === 0 || errorCode === null;

  if (errorCode === 4 || errorCode === 401 || errorCode === 403) {
    const e = new Error(`API code=${errorCode}: ${errorMsg || 'Unauthorized'}`);
    e.code = 'AUTH_ERROR';
    throw e;
  }

  if (!isSuccess) {
    const e = new Error(`API code=${errorCode}: ${errorMsg || 'Unknown error'}`);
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

function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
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
