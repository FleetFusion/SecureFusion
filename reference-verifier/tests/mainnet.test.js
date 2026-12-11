// Verifies a real FleetFusion production anchor (XRPL mainnet tx
// 207A1869871EDD5476E085808705A41A7DD6C310BFE05F1361D9A858CEB16969),
// captured verbatim from rippled's `tx` method. It pins the production
// shape the spec describes: an AccountSet shell, and an SF1.bundle
// anchorId that differs from the manifest's eventId.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyManifest } from '../src/index.js';
import { extractMemosResult, decodeBundleMemo } from '../src/memo.js';
import Ajv from 'ajv/dist/2020.js';

const tx = JSON.parse(
  readFileSync(new URL('./fixtures/mainnet-accountset-anchor.tx.json', import.meta.url), 'utf8')
);
const memos = extractMemosResult(tx.Memos);
const manifest = JSON.parse(Buffer.from(memos.event).toString('utf8'));

test('mainnet: the fixture is an AccountSet whose anchorId differs from manifest.eventId', () => {
  assert.equal(tx.TransactionType, 'AccountSet');
  assert.equal(tx.Destination, undefined);
  assert.notEqual(decodeBundleMemo(memos.bundle).anchorId, manifest.eventId);
});

test('mainnet: a production FleetFusion anchor verifies against the mainnet registry entry', async () => {
  const realFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    return { status: 404, async json() { return {}; } };
  };
  let result;
  try {
    result = await verifyManifest({ manifest, txHash: tx.hash, tx, expectedNetwork: 'mainnet' });
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(result.verified, true, `unexpected failure: ${result.reason}`);
  assert.equal(result.anchor.organisation, 'FleetFusion');
  assert.equal(result.anchor.network, 'mainnet');
  assert.equal(result.bitcoinProofSource, 'https');
  assert.deepEqual(requested, [
    `https://api.fleetfusion.ai/api/secure-fusion/proofs/${result.bundle.bundleHash}`,
  ]);
});

test('mainnet: the decoded SF1.bundle validates against memo-bundle.schema.json', () => {
  const schema = JSON.parse(
    readFileSync(new URL('../../schema/memo-bundle.schema.json', import.meta.url), 'utf8')
  );
  const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
  const decoded = decodeBundleMemo(memos.bundle);
  assert.equal(validate(decoded), true, JSON.stringify(validate.errors));
});
