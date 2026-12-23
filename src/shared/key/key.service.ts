import { Injectable } from '@nestjs/common';

@Injectable()
export class KeyService {
  // Keys come from environment variables, never from files in the repo.
  // A PEM key kept on one line can write its line breaks as \n.
  private readKeyFromEnv(envName: string): string {
    const value = process.env[envName];
    if (!value) {
      throw new Error(`Missing environment variable: ${envName}`);
    }
    return value.replace(/\\n/g, '\n');
  }

  getPrivateKey(): string {
    return this.readKeyFromEnv('JWT_PRIVATE_KEY');
  }

  getPublicKey(): string {
    return this.readKeyFromEnv('JWT_PUBLIC_KEY');
  }

  getRefTokenPrivateKey(): string {
    return this.readKeyFromEnv('JWT_REFRESH_PRIVATE_KEY');
  }

  getRefTokenPublicKey(): string {
    return this.readKeyFromEnv('JWT_REFRESH_PUBLIC_KEY');
  }
}
