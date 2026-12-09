import crypto from 'node:crypto';
import { env } from './env.js';

/**
 * The vault keeps what a Bot must never read: logins and API keys. Values are encrypted at rest with a
 * key derived from the server's own secret, and no route ever returns them. A Bot only asks for a
 * value to be typed into its screen, and the answer it gets says nothing about the value.
 */

const key = () => crypto.createHash('sha256').update(`corbot-vault:${env.sessionSecret}`).digest();

export function seal(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}

export function openVault(sealed: string): string {
  const [iv, tag, data] = sealed.split('.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}
