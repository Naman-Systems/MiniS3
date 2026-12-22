// Cryptographic naming helper.
// SHA-256 turns arbitrary bytes into the stable, collision-resistant key used
// throughout the blob store and metadata database.
import { createHash } from 'node:crypto';

export function hashBuffer(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}
