'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, 'data');
const port = Number(process.env.QR_PORT || 8788);
const types = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };

http
  .createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0]);
    const file = path.join(root, url === '/' ? 'qr.html' : url.replace(/^\/+/, ''));
    if (!file.startsWith(root)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404).end('not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': types[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        Pragma: 'no-cache',
      });
      res.end(data);
    });
  })
  .listen(port, '127.0.0.1', () => console.log('qr server on http://127.0.0.1:' + port));
