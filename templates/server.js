/* ============================================================
 * 包装设计 · 可选静态托管服务（零依赖 Node，单端口）
 * 工作台与我的设计默认留在本地双击打开，无需这个服务；如需用 HTTP 方式托管，可用它：
 *   GET  /            -> index.html
 *   GET  /workbench.html, /preview.html, /design.json, /我的设计.html
 * 计算数据（/api/boxes、/api/dieline）由页面经服务端下发的 bridge.js 签名后，
 * 统一直连 https://box.qianqianquege.com 获取，本服务不提供计算数据。
 * 框选反馈已改为页面导出本地 JSON 文件，下面的 /api/feedback 仅为历史兼容保留，页面不再调用。
 * 只监听 PORT 环境变量，绑定 0.0.0.0（如需发布时用）
 * ============================================================ */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DIR = __dirname;
const FB_FILE = path.join(DIR, 'feedback.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml'
};

function send(res, code, body, type){
  res.writeHead(code, { 'Content-Type': type || 'text/plain; charset=utf-8',
                        'Access-Control-Allow-Origin': '*' });
  res.end(body);
}

const server = http.createServer((req, res) => {
  let url = (req.url || '/').split('?')[0];
  if(url === '/') url = '/index.html';

  // 反馈读写
  if(url === '/api/feedback'){
    if(req.method === 'POST'){
      let body = '';
      req.on('data', c => { body += c; if(body.length > 2e6) req.destroy(); });
      req.on('end', () => {
        try{
          const item = JSON.parse(body);
          let list = [];
          try{ list = JSON.parse(fs.readFileSync(FB_FILE, 'utf8')); }catch(_){}
          if(!Array.isArray(list)) list = [];
          item.serverAt = new Date().toISOString();
          list.push(item);
          fs.writeFileSync(FB_FILE, JSON.stringify(list, null, 2), 'utf8');
          send(res, 200, JSON.stringify({ ok: true, count: list.length }), MIME['.json']);
        }catch(e){
          send(res, 400, JSON.stringify({ ok:false, error:String(e) }), MIME['.json']);
        }
      });
      return;
    }
    if(req.method === 'GET'){
      try{ send(res, 200, fs.readFileSync(FB_FILE, 'utf8'), MIME['.json']); }
      catch(_){ send(res, 200, '[]', MIME['.json']); }
      return;
    }
  }
  if(req.method !== 'GET'){ send(res, 405, 'Method Not Allowed'); return; }

  // 静态文件（限制在 DIR 内）
  const rel = decodeURIComponent(url).replace(/^\/+/, '');
  const file = path.resolve(DIR, rel);
  if(!file.startsWith(path.resolve(DIR))){ send(res, 403, 'Forbidden'); return; }
  fs.readFile(file, (err, data) => {
    if(err){ send(res, 404, 'Not Found: ' + rel); return; }
    const ext = path.extname(file).toLowerCase();
    send(res, 200, data, MIME[ext] || 'application/octet-stream');
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('包装设计工作态服务已启动: http://0.0.0.0:' + PORT);
});
