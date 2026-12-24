import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

function getEncryptionKey(): Buffer {
  const key = process.env.GITHUB_TOKEN_ENCRYPTION_KEY;

  if (!key) {
    throw new Error('GitHub encryption key is missing');
  }

  const decodedKey = Buffer.from(key, 'base64');

  if (decodedKey.length !== 32) {
    throw new Error('GitHub encryption key must be 32 bytes');
  }

  return decodedKey;
}

export function encrypt(text: string): string {
  const iv = randomBytes(IV_LENGTH);

  const cipher = createCipheriv(ALGORITHM, getEncryptionKey(), iv);

  const encrypted = Buffer.concat([
    cipher.update(text, 'utf8'),
    cipher.final(),
  ]);

  const authTag = cipher.getAuthTag();

  return [
    iv.toString('base64'),
    authTag.toString('base64'),
    encrypted.toString('base64'),
  ].join('.');
}

export function decrypt(encryptedText: string): string {
  const [ivString, authTagString, encryptedString] = encryptedText.split('.');

  if (!ivString || !authTagString || !encryptedString) {
    throw new Error('Invalid encrypted data');
  }

  const decipher = createDecipheriv(
    ALGORITHM,
    getEncryptionKey(),
    Buffer.from(ivString, 'base64'),
  );

  decipher.setAuthTag(Buffer.from(authTagString, 'base64'));

  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedString, 'base64')),
    decipher.final(),
  ]);

  return decrypted.toString('utf8');
}
