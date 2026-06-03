#!/usr/bin/env node
import { Command } from 'commander';
import { fetchProduct, parseShopeeUrl } from './fetcher.js';
import { readFileSync, existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const program = new Command();

program
  .name('shopee-product-tool')
  .description('Lấy dữ liệu sản phẩm từ shopee.vn')
  .version('1.0.0');

program
  .argument('<input>', 'URL sản phẩm (https://shopee.vn/product/shopId/itemId) hoặc "shopId/itemId"')
  .option('-c, --cookies <path>', 'Đường dẫn tới file cookies JSON (bắt buộc — Shopee yêu cầu xác thực)', resolve(__dirname, '../config/cookies.json'))
  .option('--headless <bool>', 'Chạy browser ẩn (true/false)', 'true')
  .option('--timeout <ms>', 'Timeout tính bằng milliseconds', '30000')
  .option('--output <format>', 'Định dạng output: json | pretty', 'pretty')
  .action(async (input, options) => {
    const headless = options.headless !== 'false';
    const timeout = parseInt(options.timeout, 10);
    const outputFormat = options.output;

    // Parse input: URL hoặc "shopId/itemId"
    let shopId, itemId;

    if (input.startsWith('http')) {
      const parsed = parseShopeeUrl(input);
      if (!parsed) {
        console.error('\n[LỖI] Không nhận ra định dạng URL. Hỗ trợ:');
        console.error('  https://shopee.vn/product/{shopId}/{itemId}');
        console.error('  https://shopee.vn/ten-san-pham-i.{shopId}.{itemId}\n');
        process.exit(1);
      }
      shopId = parsed.shopId;
      itemId = parsed.itemId;
    } else if (input.includes('/')) {
      [shopId, itemId] = input.split('/');
    } else {
      console.error('\n[LỖI] Input phải là URL hoặc "shopId/itemId"\n');
      process.exit(1);
    }

    if (!shopId || !itemId) {
      console.error('\n[LỖI] Không xác định được shopId hoặc itemId\n');
      process.exit(1);
    }

    let cookies = [];
    const cookiesPath = options.cookies;
    if (!existsSync(cookiesPath)) {
      console.error(`\n[LỖI] Không tìm thấy file cookies: ${cookiesPath}`);
      console.error('  Shopee yêu cầu cookies đăng nhập. Export từ Cookie-Editor và đặt tại config/cookies.json\n');
      process.exit(1);
    }
    try {
      cookies = JSON.parse(readFileSync(cookiesPath, 'utf-8'));
    } catch (err) {
      console.error(`\n[LỖI] File cookies không đúng định dạng JSON: ${err.message}\n`);
      process.exit(1);
    }
    if (cookies.length === 0) {
      console.error('\n[LỖI] File cookies rỗng. Cần ít nhất 1 cookie hợp lệ.\n');
      process.exit(1);
    }

    console.error(`Đang lấy dữ liệu sản phẩm shopId=${shopId} itemId=${itemId} ...`);

    try {
      const data = await fetchProduct(shopId, itemId, { cookies, headless, timeout });

      if (outputFormat === 'json') {
        console.log(JSON.stringify(data, null, 2));
      } else {
        printPretty(data);
      }
    } catch (err) {
      if (err.code === 'AUTH_ERROR') {
        console.error(`\n[LỖI XÁC THỰC] ${err.message}`);
        console.error('  Cookie có thể hết hạn. Export cookies mới từ trình duyệt và cập nhật config/cookies.json');
      } else if (err.code === 'NOT_FOUND') {
        console.error(`\n[LỖI] Không tìm thấy sản phẩm shopId=${shopId} itemId=${itemId}\n`);
      } else if (err.code === 'TIMEOUT') {
        console.error(`\n[LỖI] Timeout khi tải trang. Thử tăng --timeout hoặc kiểm tra kết nối.\n`);
      } else {
        console.error(`\n[LỖI] ${err.message}\n`);
      }
      process.exit(1);
    }
  });

program.parse();

function printPretty(data) {
  const d    = data?.data;
  const item = d?.item;
  const rev  = d?.product_review;
  const imgs = d?.product_images;
  console.log('\n=== THÔNG TIN SẢN PHẨM ===');
  if (item) {
    console.log(`Tên:          ${item.title || item.name || 'N/A'}`);
    console.log(`Item ID:      ${item.item_id ?? item.itemid ?? 'N/A'}`);
    console.log(`Shop ID:      ${item.shop_id ?? item.shopid ?? 'N/A'}`);
    const price    = item.price    != null ? item.price    / 100000 : null;
    const priceMax = item.price_max != null ? item.price_max / 100000 : null;
    const priceMin = item.price_min != null ? item.price_min / 100000 : null;
    console.log(`Giá:          ${price != null ? formatPrice(price) : 'N/A'}`);
    if (priceMin != null && priceMax != null && priceMin !== priceMax) {
      console.log(`Khoảng giá:   ${formatPrice(priceMin)} - ${formatPrice(priceMax)}`);
    }
    console.log(`Đánh giá:     ${item.item_rating?.rating_star != null ? `${item.item_rating.rating_star.toFixed(1)}/5` : 'N/A'}`);
    const sold = rev?.sold_count_display ?? rev?.historical_sold_display ?? item.historical_sold ?? 'N/A';
    console.log(`Đã bán:       ${sold}`);
    const stock = item.stock_display ?? item.stock ?? 'N/A';
    console.log(`Tồn kho:      ${stock}`);
    const mainImg = imgs?.images?.[0] ?? item.image ?? item.images?.[0];
    if (mainImg) {
      console.log(`Ảnh đại diện: https://down-vn.img.susercontent.com/file/${mainImg}`);
    }
  }
  console.log('\n--- Dữ liệu đầy đủ (JSON) ---');
  console.log(JSON.stringify(data, null, 2));
}

function formatPrice(price) {
  return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(price);
}
