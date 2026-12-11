/**
 * SecureFusion OpenTimestamps (Tier-3) verification.
 *
 * `javascript-opentimestamps` stays an OPTIONAL dependency: the library is
 * heavy and not always desired (Phase 4 design note), so it is loaded
 * lazily and its absence is reported, not thrown.
 *
 * Spec reference: spec/SPEC.md §9.5
 */

const OTS_HEADER_MAGIC = Buffer.from(
  '004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294',
  'hex'
);
const OTS_MAJOR_VERSION = 0x01;
const OTS_OP_SHA256 = 0x08;
const ESPLORA_TIMEOUT_MS = 10_000;

/**
 * Return the proof as a detached `.ots` file for `digestHex`.
 *
 * Issuers may publish either a complete detached `.ots` file or the bare
 * timestamp that commits to the batch Merkle root (FleetFusion serves the
 * latter, SPEC §9.5). A bare timestamp is wrapped in the detached-file
 * header with `digestHex` as its SHA-256 file digest; a complete file is
 * returned unchanged.
 *
 * @param {Buffer | Uint8Array} otsBytes
 * @param {string} digestHex - 64 lowercase hex chars
 * @returns {Buffer}
 */
export function toDetachedOtsFile(otsBytes, digestHex) {
  const bytes = Buffer.from(otsBytes);
  if (bytes.subarray(0, OTS_HEADER_MAGIC.length).equals(OTS_HEADER_MAGIC)) {
    return bytes;
  }
  return Buffer.concat([
    OTS_HEADER_MAGIC,
    Buffer.from([OTS_MAJOR_VERSION, OTS_OP_SHA256]),
    Buffer.from(digestHex, 'hex'),
    bytes,
  ]);
}

function loadOpenTimestamps() {
  return import('javascript-opentimestamps');
}

/**
 * Run OpenTimestamps verification of `otsBytes` against `merkleRootHex`.
 *
 * Returns:
 *   { status: 'verified', bitcoin: { blockHeight, blockTimeUtc } }
 *   { status: 'unresolved', reason: 'ots-library-not-installed' | <other> }
 *
 * @param {Buffer | Uint8Array} otsBytes - detached `.ots` file or bare timestamp
 * @param {string} merkleRootHex - 64 lowercase hex chars
 * @param {{ loadLibrary?: () => Promise<object> }} [opts]
 */
export async function verifyOtsProof(otsBytes, merkleRootHex, { loadLibrary = loadOpenTimestamps } = {}) {
  let opentimestamps;
  try {
    opentimestamps = await loadLibrary();
  } catch {
    return { status: 'unresolved', reason: 'ots-library-not-installed' };
  }

  try {
    const ots = opentimestamps.default ?? opentimestamps;
    const DetachedTimestampFile = ots.DetachedTimestampFile;
    const OpSHA256 = ots.Ops?.OpSHA256;
    if (
      typeof DetachedTimestampFile?.deserialize !== 'function' ||
      typeof DetachedTimestampFile?.fromHash !== 'function' ||
      typeof OpSHA256 !== 'function' ||
      typeof ots.verify !== 'function'
    ) {
      return { status: 'unresolved', reason: 'ots-library-incompatible' };
    }

    let stamped;
    try {
      stamped = DetachedTimestampFile.deserialize(toDetachedOtsFile(otsBytes, merkleRootHex));
    } catch {
      return { status: 'unresolved', reason: 'ots-proof-malformed' };
    }
    if (Buffer.from(stamped.fileDigest()).toString('hex') !== merkleRootHex) {
      return { status: 'unresolved', reason: 'ots-digest-mismatch' };
    }
    const original = DetachedTimestampFile.fromHash(
      new OpSHA256(),
      Buffer.from(merkleRootHex, 'hex')
    );

    const result = await ots.verify(stamped, original, {
      esplora: { timeout: ESPLORA_TIMEOUT_MS },
    });
    if (!result || typeof result !== 'object') {
      return { status: 'unresolved', reason: 'ots-no-attestation' };
    }
    const bitcoin =
      result.bitcoin ?? (typeof result.get === 'function' ? result.get('bitcoin') : null);
    if (!bitcoin || typeof bitcoin.height !== 'number') {
      return { status: 'unresolved', reason: 'ots-no-bitcoin-attestation' };
    }
    const blockTimeUtc =
      typeof bitcoin.timestamp === 'number'
        ? new Date(bitcoin.timestamp * 1000).toISOString()
        : (typeof bitcoin.blockTimeUtc === 'string' ? bitcoin.blockTimeUtc : null);
    return {
      status: 'verified',
      bitcoin: { blockHeight: bitcoin.height, blockTimeUtc },
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'unknown-error';
    return { status: 'unresolved', reason: `ots-verify-failed:${detail}` };
  }
}
