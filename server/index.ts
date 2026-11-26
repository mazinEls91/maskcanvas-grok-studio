import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import https from 'node:https';
import { createApp } from './app.js';
import { createStore } from './store.js';
import { QwenJobs, imageProcessingConfiguration } from './qwen.js';
import { ProposalStore } from './proposals.js';
import { ProjectPermissions } from './permissions.js';

function lanAddresses(): string[] {
  return Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a!.address);
}

export function startServer() {
  const staticDir = path.resolve(process.cwd(), 'dist');
  const store = createStore();
  const processing = imageProcessingConfiguration();
  const proposals = new ProposalStore(store, { processing: backend => processing[backend] });
  const permissions = new ProjectPermissions(store);
  const jobs = new QwenJobs(store, { proposals, permissions, processing });
  const app = createApp({ staticDir, store, proposals, permissions, jobs });
  const lan = process.env.MASKCANVAS_ALLOW_LAN === '1';
  const bindHost = process.env.MASKCANVAS_BIND || (lan ? '0.0.0.0' : '127.0.0.1');
  const port = Number(process.env.PORT || 7317);
  const server = app.listen(port, bindHost, () => {
    console.log(`Grok Studio (MaskCanvas core) listening at http://${bindHost}:${port}`);
    console.log(`  ➜ This computer: http://localhost:${port}`);
    if (lan) for (const ip of lanAddresses()) console.log(`  ➜ iPad on the same Wi-Fi: http://${ip}:${port}`);
  });
  server.on('close', () => jobs.close());

  // Optional HTTPS (secure context) so iPad Safari allows the microphone for voice dictation over Wi-Fi.
  const keyFile = process.env.MASKCANVAS_HTTPS_KEY || path.resolve(process.cwd(), 'certs/key.pem');
  const certFile = process.env.MASKCANVAS_HTTPS_CERT || path.resolve(process.cwd(), 'certs/cert.pem');
  if (process.env.MASKCANVAS_HTTPS === '1' || (lan && fs.existsSync(keyFile) && fs.existsSync(certFile))) {
    try {
      const httpsPort = Number(process.env.HTTPS_PORT || 7318);
      const secure = https.createServer({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }, app);
      secure.listen(httpsPort, bindHost, () => {
        console.log(`  🔒 HTTPS: https://localhost:${httpsPort}`);
        if (lan) for (const ip of lanAddresses()) console.log(`  🔒 iPad (mic enabled): https://${ip}:${httpsPort}`);
      });
      server.on('close', () => secure.close());
    } catch (error) {
      console.warn(`HTTPS disabled: ${error instanceof Error ? error.message : error}. Run "npm run cert" first.`);
    }
  }
  return server;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) startServer();
