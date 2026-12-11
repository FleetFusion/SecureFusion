import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toDetachedOtsFile, verifyOtsProof } from '../src/ots.js';

const MAGIC = Buffer.from('004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294', 'hex');
const ROOT = 'cc2411c18fffcdc9ac2f0b4a19b04a88a9175bd5b1b3b34ea7217666bf5a38e8';
const BARE_TIMESTAMP = Buffer.from('f008177737210a01d4b608f0', 'hex');

function detachedFile(digestHex, body = BARE_TIMESTAMP) {
  return Buffer.concat([MAGIC, Buffer.from([0x01, 0x08]), Buffer.from(digestHex, 'hex'), body]);
}

function fakeLibrary({ verifyResult, deserializeError } = {}) {
  const verifyCalls = [];
  class OpSHA256 {}
  const DetachedTimestampFile = {
    deserialize(bytes) {
      if (deserializeError !== undefined) throw deserializeError;
      const buf = Buffer.from(bytes);
      const digest = buf.subarray(MAGIC.length + 2, MAGIC.length + 34);
      return { serialized: buf, fileDigest: () => digest };
    },
    fromHash(op, hash) {
      return { op, fileDigest: () => Buffer.from(hash) };
    },
  };
  const lib = {
    DetachedTimestampFile,
    Ops: { OpSHA256 },
    async verify(...args) {
      verifyCalls.push(args);
      return verifyResult;
    },
  };
  return { lib, verifyCalls, loadLibrary: async () => lib };
}

test('toDetachedOtsFile wraps a bare timestamp in the detached-file header for the digest', () => {
  assert.deepEqual(toDetachedOtsFile(BARE_TIMESTAMP, ROOT), detachedFile(ROOT));
});

test('toDetachedOtsFile returns a complete detached file unchanged', () => {
  const file = detachedFile('11'.repeat(32));
  assert.deepEqual(toDetachedOtsFile(file, ROOT), file);
});

test('verifyOtsProof reports ots-library-not-installed when the library cannot be loaded', async () => {
  const result = await verifyOtsProof(BARE_TIMESTAMP, ROOT, {
    loadLibrary: async () => { throw new Error('Cannot find package'); },
  });
  assert.deepEqual(result, { status: 'unresolved', reason: 'ots-library-not-installed' });
});

test('verifyOtsProof verifies a bare timestamp against the Merkle root with the original digest', async () => {
  const { loadLibrary, verifyCalls, lib } = fakeLibrary({
    verifyResult: { bitcoin: { height: 979477, timestamp: 1765320630 } },
  });
  const result = await verifyOtsProof(BARE_TIMESTAMP, ROOT, { loadLibrary });
  assert.deepEqual(result, {
    status: 'verified',
    bitcoin: { blockHeight: 979477, blockTimeUtc: new Date(1765320630 * 1000).toISOString() },
  });
  assert.equal(verifyCalls.length, 1);
  const [stamped, original, options] = verifyCalls[0];
  assert.deepEqual(options, { esplora: { timeout: 10_000 } });
  assert.deepEqual(stamped.serialized, detachedFile(ROOT));
  assert.ok(original.op instanceof lib.Ops.OpSHA256);
  assert.equal(Buffer.from(original.fileDigest()).toString('hex'), ROOT);
});

test('verifyOtsProof rejects a detached file whose digest is not the Merkle root', async () => {
  const { loadLibrary, verifyCalls } = fakeLibrary({ verifyResult: { bitcoin: { height: 1 } } });
  const result = await verifyOtsProof(detachedFile('22'.repeat(32)), ROOT, { loadLibrary });
  assert.deepEqual(result, { status: 'unresolved', reason: 'ots-digest-mismatch' });
  assert.equal(verifyCalls.length, 0);
});

test('verifyOtsProof reports ots-proof-malformed when the proof cannot be parsed', async () => {
  const { loadLibrary } = fakeLibrary({ deserializeError: [0, 79, 112] });
  const result = await verifyOtsProof(BARE_TIMESTAMP, ROOT, { loadLibrary });
  assert.deepEqual(result, { status: 'unresolved', reason: 'ots-proof-malformed' });
});

test('verifyOtsProof reports ots-no-bitcoin-attestation when only pending attestations resolve', async () => {
  const { loadLibrary } = fakeLibrary({ verifyResult: {} });
  const result = await verifyOtsProof(BARE_TIMESTAMP, ROOT, { loadLibrary });
  assert.deepEqual(result, { status: 'unresolved', reason: 'ots-no-bitcoin-attestation' });
});

test('verifyOtsProof reports ots-library-incompatible when the library lacks the expected API', async () => {
  const result = await verifyOtsProof(BARE_TIMESTAMP, ROOT, { loadLibrary: async () => ({}) });
  assert.deepEqual(result, { status: 'unresolved', reason: 'ots-library-incompatible' });
});
