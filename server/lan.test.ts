import test from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateLanHost } from './app.js';

test('LAN mode accepts private Wi-Fi addresses and .local names only', () => {
  for (const host of ['192.168.1.20', '10.0.0.5', '172.16.4.2', 'mac-mini.local']) assert.equal(isPrivateLanHost(host), true, host);
  for (const host of ['8.8.8.8', '172.32.0.1', 'example.com', '100.64.0.1', '192.169.0.1']) assert.equal(isPrivateLanHost(host), false, host);
});
