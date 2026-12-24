import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sign } from 'jsonwebtoken';
import { readFileSync } from 'fs';
import { join } from 'path';

interface GitHubInstallationResponse {
  id: number;
  account: {
    login: string;
    type: string;
  };
}

interface GitHubUserInstallationsResponse {
  installations: Array<{
    id: number;
    account: {
      login: string;
      type: string;
    };
  }>;
}

@Injectable()
export class GithubAppAuthService {
  constructor(private readonly configService: ConfigService) {}

  generateAppJwt(): string {
    const clientId = this.configService.getOrThrow<string>('GITHUB_CLIENT_ID');

    const privateKeyPath = this.configService.getOrThrow<string>(
      'GITHUB_PRIVATE_KEY_PATH',
    );

    try {
      const privateKey = readFileSync(
        join(process.cwd(), privateKeyPath),
        'utf8',
      );

      const now = Math.floor(Date.now() / 1000);

      return sign(
        {
          iat: now - 60,
          exp: now + 8 * 60,
          iss: clientId,
        },
        privateKey,
        { algorithm: 'RS256' },
      );
    } catch {
      throw new InternalServerErrorException(
        'Unable to authenticate GitHub App',
      );
    }
  }

  async generateInstallationToken(installationId: string): Promise<string> {
    if (!/^\d+$/.test(installationId)) {
      throw new InternalServerErrorException('Invalid GitHub installation ID');
    }

    const appJwt = this.generateAppJwt();

    const response = await fetch(
      `https://api.github.com/app/installations/${installationId}/access_tokens`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${appJwt}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10',
        },
      },
    );

    if (!response.ok) {
      throw new InternalServerErrorException(
        'Failed to generate GitHub installation token',
      );
    }

    const data = (await response.json()) as {
      token?: string;
      expires_at?: string;
    };

    if (!data.token) {
      throw new InternalServerErrorException(
        'GitHub did not return an installation token',
      );
    }

    return data.token;
  }

  async getInstallationRepositories(installationId: string) {
    const token = await this.generateInstallationToken(installationId);

    const response = await fetch(
      'https://api.github.com/installation/repositories?per_page=100',
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10',
        },
      },
    );

    if (!response.ok) {
      throw new InternalServerErrorException(
        'Failed to fetch GitHub repositories',
      );
    }

    const data = (await response.json()) as {
      total_count: number;
      repositories: Array<{
        id: number;
        name: string;
        full_name: string;
        private: boolean;
        html_url: string;
        description: string | null;
        language: string | null;
        default_branch: string;
      }>;
    };

    return data.repositories;
  }

  async getInstallationDetails(installationId: string) {
    if (!/^\d+$/.test(installationId)) {
      throw new InternalServerErrorException('Invalid GitHub installation ID');
    }

    const appJwt = this.generateAppJwt();

    const response = await fetch(
      `https://api.github.com/app/installations/${installationId}`,
      {
        headers: {
          Authorization: `Bearer ${appJwt}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10',
        },
      },
    );

    if (!response.ok) {
      throw new InternalServerErrorException(
        'Unable to verify GitHub installation',
      );
    }

    const data = (await response.json()) as GitHubInstallationResponse;

    if (
      String(data.id) !== installationId ||
      !data.account?.login ||
      !data.account?.type
    ) {
      throw new InternalServerErrorException(
        'Invalid GitHub installation response',
      );
    }

    return {
      installationId: String(data.id),
      accountLogin: data.account.login,
      accountType: data.account.type,
    };
  }

  async getUserInstallations(accessToken: string) {
    const response = await fetch(
      'https://api.github.com/user/installations?per_page=100',
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10',
        },
      },
    );

    if (!response.ok) {
      throw new InternalServerErrorException(
        'Failed to fetch GitHub user installations',
      );
    }

    const data = (await response.json()) as GitHubUserInstallationsResponse;

    return data.installations.map((installation) => ({
      installationId: String(installation.id),
      accountLogin: installation.account.login,
      accountType: installation.account.type,
    }));
  }
}
