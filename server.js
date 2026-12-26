// Lider Vendas — loja sincronizada (vitrine + painel no mesmo app).
// Quando Paulo altera preço/estoque no painel (/admin), a vitrine (/) já
// mostra o valor novo, porque os dois leem do mesmo banco.
// Banco: PostgreSQL (Neon) quando DATABASE_URL está definida; sem ela,
// SQLite embutido do Node (teste local). Sem framework: só módulos do
// Node + pacote "pg".
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const DATABASE_URL = process.env.DATABASE_URL || '';
const USE_PG = !!DATABASE_URL;
let pool = null;
let sqlite = null;
if (USE_PG) {
  const { Pool } = require('pg');
  const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(DATABASE_URL);
  pool = new Pool({
    connectionString: DATABASE_URL,
    max: 5,
    ssl: /sslmode=disable/.test(DATABASE_URL) || isLocal ? false : { rejectUnauthorized: false },
  });
  pool.on('error', (err) => console.error('Erro no pool do PostgreSQL:', err.message));
} else {
  const { DatabaseSync } = require('node:sqlite');
  const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  sqlite = new DatabaseSync(path.join(DATA_DIR, 'lider-vendas.db'));
}

// Camada de banco única: consultas usam "?" e são convertidas para
// "$1, $2..." no PostgreSQL.
function pgSql(sql) { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); }
const normParams = (params) => params.map((v) => (v === undefined ? null : v));
const db = {
  async all(sql, ...params) {
    if (pool) return (await pool.query(pgSql(sql), normParams(params))).rows;
    return sqlite.prepare(sql).all(...normParams(params));
  },
  async get(sql, ...params) {
    const rows = await db.all(sql, ...params);
    return rows[0];
  },
  async run(sql, ...params) {
    if (pool) return (await pool.query(pgSql(sql), normParams(params))).rows[0];
    const stmt = sqlite.prepare(sql);
    if (/RETURNING/i.test(sql)) return stmt.get(...normParams(params));
    stmt.run(...normParams(params));
    return undefined;
  },
};

async function initDb() {
  await db.run(`CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY,
    code TEXT,
    name TEXT NOT NULL,
    img BIGINT,
    cost_price_cents INTEGER NOT NULL DEFAULT 0,
    sale_price_cents INTEGER NOT NULL DEFAULT 0,
    stock INTEGER NOT NULL DEFAULT 0,
    description TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0
  )`);
  await db.run(`CREATE TABLE IF NOT EXISTS sales (
    id ${USE_PG ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT'},
    product_id INTEGER NOT NULL,
    product_name TEXT NOT NULL,
    qty INTEGER NOT NULL,
    unit_price_cents INTEGER NOT NULL,
    total_cents INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`);
  await db.run(`CREATE TABLE IF NOT EXISTS orders (
    id ${USE_PG ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT'},
    items TEXT NOT NULL,
    total_cents INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pendente',
    created_at TEXT NOT NULL,
    customer_name TEXT NOT NULL DEFAULT ''
  )`);
  try { await db.run("ALTER TABLE orders ADD COLUMN customer_name TEXT NOT NULL DEFAULT ''"); } catch (e) {}
  const row = await db.get('SELECT COUNT(*) AS n FROM products');
  if (Number(row.n) === 0) {
    const seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed.json'), 'utf8'));
    for (let i = 0; i < seed.length; i++) {
      const p = seed[i];
      await db.run(
        'INSERT INTO products (id, code, name, img, cost_price_cents, sale_price_cents, stock, description, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        p.id, p.code, p.name, p.img, p.costPriceCents || 0, p.salePriceCents, p.stock, p.description || '', i
      );
    }
    console.log('Seed aplicado: ' + seed.length + ' produtos.');
  }
}

// --- Sessão do administrador: cookie HttpOnly assinado com a senha ---
function sessionToken() {
  return crypto.createHmac('sha256', ADMIN_PASSWORD || 'sem-senha').update('lider-vendas-admin').digest('hex');
}
function isAdmin(req) {
  if (!ADMIN_PASSWORD) return false;
  const cookie = req.headers.cookie || '';
  const m = cookie.match(/(?:^|;\s*)lv_admin=([a-f0-9]+)/);
  if (!m) return false;
  const expected = sessionToken();
  return m[1].length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(m[1]), Buffer.from(expected));
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch (e) { resolve({}); }
    });
  });
}

const PUBLIC_DIR = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp' };
function serveFile(res, file) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end('Não encontrado'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': file.endsWith('fotos.js') ? 'public, max-age=86400' : 'no-cache',
    });
    res.end(buf);
  });
}

const productPublic = (r) => ({
  id: r.id, code: r.code, name: r.name, img: Number(r.img),
  salePriceCents: r.sale_price_cents, stock: r.stock, description: r.description,
});
const productAdmin = (r) => ({ ...productPublic(r), costPriceCents: r.cost_price_cents });

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if (p === '/' || p === '/index.html') return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
    if (p === '/fotos.js') return serveFile(res, path.join(PUBLIC_DIR, 'fotos.js'));
    if (p === '/admin' || p === '/admin.html') return serveFile(res, path.join(PUBLIC_DIR, 'admin.html'));

    // Vitrine: só visão do cliente (sem custo/margem).
    if (p === '/api/products' && req.method === 'GET') {
      const rows = await db.all('SELECT * FROM products ORDER BY sort_order, id');
      return sendJson(res, 200, { products: rows.map(productPublic) });
    }

    // Pedido do cliente: reserva (baixa) o estoque na hora; Paulo confirma
    // (vira venda) ou cancela (estoque volta) no painel.
    if (p === '/api/orders' && req.method === 'POST') {
      const body = await readBody(req);
      const raw = Array.isArray(body.items) ? body.items : [];
      const wanted = new Map();
      for (const it of raw) {
        const id = Number(it && it.id);
        const qty = Math.round(Number(it && it.qty));
        if (Number.isFinite(id) && id > 0 && Number.isFinite(qty) && qty > 0) {
          wanted.set(id, (wanted.get(id) || 0) + qty);
        }
      }
      if (!wanted.size) return sendJson(res, 400, { error: 'Carrinho vazio.' });
      const items = [];
      let totalCents = 0;
      for (const [id, qty] of wanted) {
        const product = await db.get('SELECT * FROM products WHERE id = ?', id);
        if (!product) return sendJson(res, 400, { error: 'Produto não encontrado.', productId: id });
        if (qty > product.stock) {
          return sendJson(res, 400, {
            error: 'Estoque insuficiente: ' + product.name + ' (só ' + product.stock + ' un.)',
            productId: id, productName: product.name, stock: product.stock,
          });
        }
        items.push({ id, name: product.name, qty, unitPriceCents: product.sale_price_cents });
        totalCents += qty * product.sale_price_cents;
      }
      // Tudo conferido: baixa o estoque (reserva) e cria o pedido pendente.
      for (const it of items) {
        await db.run('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?', it.qty, it.id, it.qty);
      }
      const order = await db.run(
        'INSERT INTO orders (items, total_cents, status, created_at, customer_name) VALUES (?, ?, ?, ?, ?) RETURNING *',
        JSON.stringify(items), totalCents, 'pendente', new Date().toISOString(), String(body.customerName || '').slice(0, 80)
      );
      return sendJson(res, 201, { orderId: order.id, totalCents });
    }

    if (p === '/api/admin/login' && req.method === 'POST') {
      const body = await readBody(req);
      if (!ADMIN_PASSWORD) return sendJson(res, 500, { error: 'ADMIN_PASSWORD não configurada no servidor.' });
      if (body.password !== ADMIN_PASSWORD) return sendJson(res, 401, { error: 'Senha incorreta.' });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Set-Cookie': 'lv_admin=' + sessionToken() + '; HttpOnly; Path=/; Max-Age=2592000; SameSite=Lax',
      });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (p === '/api/admin/logout' && req.method === 'POST') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Set-Cookie': 'lv_admin=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax',
      });
      return res.end(JSON.stringify({ ok: true }));
    }

    if (p.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return sendJson(res, 401, { error: 'Faça login no painel.' });

      if (p === '/api/admin/products' && req.method === 'GET') {
        const rows = await db.all('SELECT * FROM products ORDER BY sort_order, id');
        return sendJson(res, 200, { products: rows.map(productAdmin) });
      }
      if (p === '/api/admin/products' && req.method === 'POST') {
        const body = await readBody(req);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name) return sendJson(res, 400, { error: 'Informe o nome do produto.' });
        const maxRow = await db.get('SELECT COALESCE(MAX(id),0) AS max_id, COALESCE(MAX(sort_order),0) AS max_sort FROM products');
        const newId = Number(maxRow.max_id) + 1;
        await db.run(
          'INSERT INTO products (id, code, name, img, cost_price_cents, sale_price_cents, stock, description, sort_order) VALUES (?,?,?,?,?,?,?,?,?)',
          newId,
          typeof body.code === 'string' && body.code.trim() ? body.code.trim() : null,
          name,
          Number.isFinite(body.img) ? Math.round(body.img) : null,
          Number.isFinite(body.costPriceCents) ? Math.max(0, Math.round(body.costPriceCents)) : 0,
          Number.isFinite(body.salePriceCents) ? Math.max(0, Math.round(body.salePriceCents)) : 0,
          Number.isFinite(body.stock) ? Math.max(0, Math.round(body.stock)) : 0,
          typeof body.description === 'string' ? body.description : '',
          Number(maxRow.max_sort) + 1
        );
        const created = await db.get('SELECT * FROM products WHERE id = ?', newId);
        return sendJson(res, 201, { product: productAdmin(created) });
      }
      const mUpdate = p.match(/^\/api\/admin\/products\/(\d+)$/);
      if (mUpdate && req.method === 'PUT') {
        const body = await readBody(req);
        const id = Number(mUpdate[1]);
        const cur = await db.get('SELECT * FROM products WHERE id = ?', id);
        if (!cur) return sendJson(res, 404, { error: 'Produto não encontrado.' });
        const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : cur.name;
        const desc = typeof body.description === 'string' ? body.description : cur.description;
        const cost = Number.isFinite(body.costPriceCents) ? Math.max(0, Math.round(body.costPriceCents)) : cur.cost_price_cents;
        const sale = Number.isFinite(body.salePriceCents) ? Math.max(0, Math.round(body.salePriceCents)) : cur.sale_price_cents;
        const stock = Number.isFinite(body.stock) ? Math.max(0, Math.round(body.stock)) : cur.stock;
        await db.run(
          'UPDATE products SET name = ?, description = ?, cost_price_cents = ?, sale_price_cents = ?, stock = ? WHERE id = ?',
          name, desc, cost, sale, stock, id
        );
        const updated = await db.get('SELECT * FROM products WHERE id = ?', id);
        return sendJson(res, 200, { product: productAdmin(updated) });
      }
      if (p === '/api/admin/sales' && req.method === 'GET') {
        const rows = await db.all('SELECT * FROM sales ORDER BY id DESC LIMIT 100');
        return sendJson(res, 200, { sales: rows });
      }
      if (p === '/api/admin/sales' && req.method === 'POST') {
        const body = await readBody(req);
        const product = await db.get('SELECT * FROM products WHERE id = ?', Number(body.productId));
        if (!product) return sendJson(res, 404, { error: 'Produto não encontrado.' });
        const qty = Math.max(1, Math.round(Number(body.qty) || 1));
        if (qty > product.stock) return sendJson(res, 400, { error: 'Estoque insuficiente: só ' + product.stock + ' un.' });
        await db.run('UPDATE products SET stock = stock - ? WHERE id = ?', qty, product.id);
        const sale = await db.run(
          'INSERT INTO sales (product_id, product_name, qty, unit_price_cents, total_cents, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *',
          product.id, product.name, qty, product.sale_price_cents,
          qty * product.sale_price_cents, new Date().toISOString()
        );
        const updated = await db.get('SELECT * FROM products WHERE id = ?', product.id);
        return sendJson(res, 200, { sale, product: productAdmin(updated) });
      }
      const mSale = p.match(/^\/api\/admin\/sales\/(\d+)$/);
      if (mSale && req.method === 'DELETE') {
        const sale = await db.get('SELECT * FROM sales WHERE id = ?', Number(mSale[1]));
        if (!sale) return sendJson(res, 404, { error: 'Venda não encontrada.' });
        await db.run('UPDATE products SET stock = stock + ? WHERE id = ?', sale.qty, sale.product_id);
        await db.run('DELETE FROM sales WHERE id = ?', sale.id);
        const updated = await db.get('SELECT * FROM products WHERE id = ?', sale.product_id);
        return sendJson(res, 200, { ok: true, product: updated ? productAdmin(updated) : null });
      }
      if (p === '/api/admin/orders' && req.method === 'GET') {
        const rows = await db.all('SELECT * FROM orders ORDER BY id DESC LIMIT 50');
        const orders = rows.map((r) => ({
          id: r.id,
          items: (() => { try { return JSON.parse(r.items); } catch (e) { return []; } })(),
          totalCents: r.total_cents, status: r.status, createdAt: r.created_at, customerName: r.customer_name || '',
        }));
        return sendJson(res, 200, { orders });
      }
      const mOrder = p.match(/^\/api\/admin\/orders\/(\d+)\/(confirm|cancel)$/);
      if (mOrder && req.method === 'POST') {
        const order = await db.get('SELECT * FROM orders WHERE id = ?', Number(mOrder[1]));
        if (!order) return sendJson(res, 404, { error: 'Pedido não encontrado.' });
        if (order.status !== 'pendente') {
          return sendJson(res, 400, { error: 'Pedido já ' + order.status + '.' });
        }
        let items = [];
        try { items = JSON.parse(order.items); } catch (e) { items = []; }
        if (mOrder[2] === 'confirm') {
          // Estoque já foi baixado na reserva; só registra as vendas.
          for (const it of items) {
            await db.run(
              'INSERT INTO sales (product_id, product_name, qty, unit_price_cents, total_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)',
              it.id, it.name, it.qty, it.unitPriceCents, it.qty * it.unitPriceCents, new Date().toISOString()
            );
          }
          await db.run("UPDATE orders SET status = 'confirmado' WHERE id = ?", order.id);
          return sendJson(res, 200, { ok: true, status: 'confirmado' });
        }
        for (const it of items) {
          await db.run('UPDATE products SET stock = stock + ? WHERE id = ?', it.qty, it.id);
        }
        await db.run("UPDATE orders SET status = 'cancelado' WHERE id = ?", order.id);
        return sendJson(res, 200, { ok: true, status: 'cancelado' });
      }
      return sendJson(res, 404, { error: 'Rota não encontrada.' });
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Não encontrado');
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: 'Erro no servidor.' });
  }
});

initDb().then(() => {
  server.listen(PORT, () => console.log('Lider Vendas no ar na porta ' + PORT + (USE_PG ? ' (PostgreSQL)' : ' (SQLite local)')));
}).catch((err) => { console.error('Falha ao iniciar o banco:', err); process.exit(1); });
