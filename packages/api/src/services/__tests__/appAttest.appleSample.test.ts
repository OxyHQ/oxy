/**
 * App Attest on bytes Apple's service really produced (an iPhone on iOS 14.4, development), not
 * on the test world's, whose CBOR is encoded by the same library that decodes it: the attestation
 * verifies up to Apple's pinned App Attestation Root CA at the moment the device attested, and the
 * key's first assertion verifies against the key it attested. A CBOR decoder that misreads what a
 * device sends fails here.
 */

import { X509Certificate } from 'node:crypto';
import { APPLE_APP_ATTESTATION_ROOT_CA_PEM } from '../../config/appAttest';
import { APPLE_APP_ATTEST_SAMPLE as sample } from '../__fixtures__/appleAppAttestSample';
import {
  AppAttestVerificationError,
  appAttestAppId,
  verifyAppAttestAssertion,
  verifyAppAttestAttestation,
} from '../appAttest';

const appId = appAttestAppId(sample.teamId, sample.bundleId);
const attestedAt = new Date(sample.attestedAt);

function attest(overrides: Partial<Parameters<typeof verifyAppAttestAttestation>[0]> = {}) {
  return verifyAppAttestAttestation({
    attestation: Buffer.from(sample.attestation, 'base64'),
    clientDataHash: Buffer.from(sample.clientDataHash, 'base64'),
    keyId: sample.keyId,
    appId,
    rootCertificate: new X509Certificate(APPLE_APP_ATTESTATION_ROOT_CA_PEM),
    allowedEnvironments: ['development'],
    now: attestedAt,
    ...overrides,
  });
}

function reason(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof AppAttestVerificationError) return error.reason;
    throw error;
  }
  return 'accepted';
}

describe("App Attest on a real device's attestation and assertion", () => {
  it('verifies the attestation up to Apple’s root and reads the attested key', () => {
    const key = attest();
    expect(key.environment).toBe('development');
    expect(key.signCount).toBe(0);
    // The attested key is the device's P-256 key, as SubjectPublicKeyInfo DER.
    expect(key.publicKeySpki.toString('base64')).toBe(
      'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEiMA0oZCqfbxaBhUBxlQoA5QlghmLPxzFRnPKO5rSC0FSgmelT1/boEafr7RrtpkKOWvwT5SknUMgyBx6skCjmA==',
    );
  });

  it('refuses it in production, for another challenge, and once the credential certificate expired', () => {
    expect(reason(() => attest({ allowedEnvironments: ['production'] }))).not.toBe('accepted');
    expect(reason(() => attest({ clientDataHash: Buffer.alloc(32) }))).not.toBe('accepted');
    expect(reason(() => attest({ now: new Date('2026-01-01T00:00:00Z') }))).not.toBe('accepted');
  });

  it('verifies the key’s first assertion over the same client data', () => {
    const { publicKeySpki } = attest();
    expect(
      verifyAppAttestAssertion({
        assertion: Buffer.from(sample.assertion, 'base64'),
        clientDataHash: Buffer.from(sample.clientDataHash, 'base64'),
        publicKeySpki,
        appId,
        previousSignCount: 0,
      }),
    ).toEqual({ signCount: sample.assertionCounter });
  });
});
