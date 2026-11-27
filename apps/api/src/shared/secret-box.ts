import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Criptografia de segredos guardados no banco (ex.: chave de API do professor).
 *
 * AES-256-GCM com IV aleatório por valor. O `context` (ex.: id do professor) entra
 * como dado autenticado: um texto cifrado copiado para a linha de outro usuário
 * não decifra. Formato: `v1.<iv>.<tag>.<cifra>` (base64url).
 */
export interface SecretBox {
  encrypt(plain: string, context: string): string;
  decrypt(token: string, context: string): string;
}

const VERSION = 'v1';

export function parseEncryptionKey(base64: string): Buffer {
  const key = Buffer.from(base64, 'base64');
  if (key.length !== 32) throw new Error('A chave de criptografia deve ter 32 bytes em base64.');
  return key;
}

export function createSecretBox(key: Buffer): SecretBox {
  if (key.length !== 32) throw new Error('A chave de criptografia deve ter 32 bytes.');

  return {
    encrypt(plain, context) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(context, 'utf8'));
      const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return [VERSION, iv.toString('base64url'), tag.toString('base64url'), data.toString('base64url')].join('.');
    },

    decrypt(token, context) {
      const [version, iv, tag, data] = token.split('.');
      if (version !== VERSION || !iv || !tag || data === undefined) throw new Error('Segredo em formato desconhecido.');
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
      decipher.setAAD(Buffer.from(context, 'utf8'));
      decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
    },
  };
}
