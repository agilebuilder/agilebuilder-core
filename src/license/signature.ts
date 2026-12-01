import { createVerify } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { AppError } from '../errors/app-error.js';
import { BUILTIN_LICENSE_PUBLIC_KEY } from './public-key.js';
import type { LicenseResponse } from '../client/client-api.js';

export function getLicensePublicKey(): string {
  return BUILTIN_LICENSE_PUBLIC_KEY;
}

export function verifyLicenseSignature(response: LicenseResponse, publicKey = getLicensePublicKey()): void {
  if (response.signature.algorithm !== 'RS256') {
    throw new AppError({
      code: 'LICENSE_ALGORITHM_UNSUPPORTED',
      message: 'Unsupported license signature algorithm.',
      category: 'permission',
    });
  }

  const verifier = createVerify('RSA-SHA256');
  verifier.update(response.signature.payload);
  const valid = verifier.verify(publicKey, response.signature.sign, 'base64');
  if (!valid) {
    throw new AppError({
      code: 'LICENSE_SIGNATURE_INVALID',
      message: 'License signature is invalid.',
      category: 'permission',
    });
  }

  let signedData: unknown;
  try {
    signedData = JSON.parse(Buffer.from(response.signature.payload, 'base64').toString('utf8')).data;
  } catch {
    throw new AppError({ code: 'LICENSE_SIGNATURE_INVALID', message: 'License signature payload is invalid.', category: 'permission' });
  }
  if (!signedData || !isDeepStrictEqual(signedData, response.data)) {
    throw new AppError({ code: 'LICENSE_SIGNATURE_INVALID', message: 'License data does not match the signed payload.', category: 'permission' });
  }
}
