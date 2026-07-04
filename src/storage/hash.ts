import { createHash } from 'node:crypto';

export function hashBuffer(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}
