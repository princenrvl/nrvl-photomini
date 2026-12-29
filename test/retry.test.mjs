import test from 'node:test';
import assert from 'node:assert/strict';
import { retry } from '../src/retry.js';

const failing = (times, message) => { const job = async () => { if (++job.runs <= times) throw new Error(message); return 'done'; }; job.runs = 0; return job; };

test('a lost connection is tried again from a fresh address', async () => {
  const job = failing(2, 'net::ERR_CONNECTION_RESET');
  let forgot = 0;
  assert.equal(await retry(job, () => { forgot++; }, 0), 'done');
  assert.deepEqual([job.runs, forgot], [3, 2]);
});

test('retrying stops after six tries, and at once for other errors', async () => {
  const lost = failing(99, 'net::ERR_CONNECTION_RESET'), wrong = failing(99, 'sha512 checksum mismatch');
  await assert.rejects(retry(lost, () => {}, 0), /RESET/);
  await assert.rejects(retry(wrong, () => {}, 0), /checksum/);
  assert.deepEqual([lost.runs, wrong.runs], [6, 1]);
});
