import { cfg, settings } from '../config.ts';
import { PowerDocAdapter, type SignatureAdapter } from './signature.ts';
import { MockSignatureAdapter } from './mockProvider.ts';

let cached: SignatureAdapter | null = null;
export function signatureAdapter(): SignatureAdapter {
  if (cached) return cached;
  if (settings.signature.provider === 'powerdoc') cached = new PowerDocAdapter();
  else {
    if (!cfg.allowMock || cfg.production) throw new Error('BLOCKED: mock signature provider is disabled in this environment');
    cached = new MockSignatureAdapter();
  }
  return cached;
}
