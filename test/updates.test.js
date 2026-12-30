import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.DATABASE_URL ??= process.env.TEST_DATABASE_URL;
const { newer } = await import('../server/updates.js');
test('version numbers compare as numbers', () => { assert.ok(newer('0.10.0', '0.9.9')); assert.ok(newer('v1.0.0', '0.9')); assert.ok(!newer('0.2.0', '0.2.0')); assert.ok(!newer('0.1.9', '0.2.0')); });
