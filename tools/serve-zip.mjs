import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';

const file = 'D:/www.eg.com/【免费模型】缘.zip';
createServer((request, response) => {
  response.setHeader('Access-Control-Allow-Origin', '*');
  response.setHeader('Content-Type', 'application/zip');
  response.setHeader('Content-Length', statSync(file).size);
  createReadStream(file).pipe(response);
}).listen(8123, '127.0.0.1', () => console.log('zip server 8123'));
