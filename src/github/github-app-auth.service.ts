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

interface GitHubRepositoryContentsItem {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  size: number;
  sha: string;
  html_url: string | null;
}

interface GitHubCommitResponse {
  commit: {
    tree: {
      sha: string;
    };
  };
}

interface GitHubTreeResponse {
  sha: string;
  truncated: boolean;
  tree: Array<{
    path: string;
    mode: string;
    type: 'blob' | 'tree' | 'commit';
    sha: string;
    size?: number;
  }>;
}

export interface GitHubRepositoryTree {
  token: string;
  truncated: boolean;
  files: Array<{
    path: string;
    sha: string;
    size: number;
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

  async getInstallationRepositoryDetails(
    installationId: string,
    owner: string,
    repo: string,
  ) {
    const token = await this.generateInstallationToken(installationId);

    const response = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10',
        },
      },
    );

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new InternalServerErrorException(
        'Failed to fetch GitHub repository details',
      );
    }

    const data = (await response.json()) as {
      id: number;
      name: string;
      full_name: string;
      private: boolean;
      html_url: string;
      description: string | null;
      language: string | null;
      default_branch: string;
      stargazers_count: number;
      forks_count: number;
      open_issues_count: number;
      created_at: string;
      updated_at: string;
      pushed_at: string | null;
      owner: {
        login: string;
        avatar_url: string;
      };
    };

    return {
      id: data.id,
      name: data.name,
      fullName: data.full_name,
      private: data.private,
      htmlUrl: data.html_url,
      description: data.description,
      language: data.language,
      defaultBranch: data.default_branch,
      stars: data.stargazers_count,
      forks: data.forks_count,
      openIssues: data.open_issues_count,
      createdAt: data.created_at,
      updatedAt: data.updated_at,
      pushedAt: data.pushed_at,
      owner: {
        login: data.owner.login,
        avatarUrl: data.owner.avatar_url,
      },
    };
  }

  async getInstallationRepositoryContents(
    installationId: string,
    owner: string,
    repo: string,
    path = '',
    ref?: string,
  ) {
    const token = await this.generateInstallationToken(installationId);

    const url = new URL(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path
        .split('/')
        .filter(Boolean)
        .map(encodeURIComponent)
        .join('/')}`,
    );

    if (ref) {
      url.searchParams.set('ref', ref);
    }

    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2026-03-10',
      },
    });

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new InternalServerErrorException(
        'Failed to fetch GitHub repository contents',
      );
    }

    const data = (await response.json()) as
      GitHubRepositoryContentsItem[] | GitHubRepositoryContentsItem;

    const items = Array.isArray(data) ? data : [data];

    return items.map((item) => ({
      name: item.name,
      path: item.path,
      type: item.type,
      size: item.size,
      sha: item.sha,
      htmlUrl: item.html_url,
    }));
  }

  async getInstallationRepositoryFile(
    installationId: string,
    owner: string,
    repo: string,
    path: string,
    ref?: string,
  ) {
    const token = await this.generateInstallationToken(installationId);

    const encodedPath = path
      .split('/')
      .filter(Boolean)
      .map(encodeURIComponent)
      .join('/');

    const url = new URL(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`,
    );

    if (ref) {
      url.searchParams.set('ref', ref);
    }

    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2026-03-10',
      },
    });

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new InternalServerErrorException(
        'Failed to fetch GitHub repository file',
      );
    }

    const data = (await response.json()) as {
      name: string;
      path: string;
      type: string;
      size: number;
      sha: string;
      encoding?: string;
      content?: string;
      html_url?: string;
    };

    if (data.type !== 'file') {
      return null;
    }

    // GitHub's Contents API has a 1 MB limit for reliably returning
    // file content in this format.
    if (data.size > 1024 * 1024) {
      return {
        name: data.name,
        path: data.path,
        size: data.size,
        sha: data.sha,
        content: null,
        tooLarge: true,
      };
    }

    if (data.encoding !== 'base64' || !data.content) {
      throw new InternalServerErrorException(
        'GitHub returned an unsupported file format',
      );
    }

    return {
      name: data.name,
      path: data.path,
      size: data.size,
      sha: data.sha,
      content: Buffer.from(data.content, 'base64').toString('utf8'),
      tooLarge: false,
    };
  }

  async getInstallationRepositoryTree(
    installationId: string,
    owner: string,
    repo: string,
    ref: string,
  ): Promise<GitHubRepositoryTree | null> {
    // Generate one token for the entire analysis.
    const token = await this.generateInstallationToken(installationId);

    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2026-03-10',
    };

    // First resolve the branch or commit reference.
    const commitResponse = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}`,
      { headers },
    );

    if (commitResponse.status === 404) {
      return null;
    }

    if (!commitResponse.ok) {
      throw new InternalServerErrorException(
        'Failed to resolve GitHub repository reference',
      );
    }

    const commitData = (await commitResponse.json()) as GitHubCommitResponse;

    // Fetch the complete Git tree recursively.
    const treeResponse = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${commitData.commit.tree.sha}?recursive=1`,
      { headers },
    );

    if (treeResponse.status === 404) {
      return null;
    }

    if (!treeResponse.ok) {
      throw new InternalServerErrorException(
        'Failed to fetch GitHub repository tree',
      );
    }

    const treeData = (await treeResponse.json()) as GitHubTreeResponse;

    return {
      token,
      truncated: treeData.truncated,
      files: treeData.tree
        .filter((item) => item.type === 'blob')
        .map((item) => ({
          path: item.path,
          sha: item.sha,
          size: item.size ?? 0,
        })),
    };
  }

  async getRepositoryFileWithToken(
    token: string,
    owner: string,
    repo: string,
    path: string,
    ref?: string,
  ) {
    const encodedPath = path
      .split('/')
      .filter(Boolean)
      .map(encodeURIComponent)
      .join('/');

    const url = new URL(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`,
    );

    if (ref) {
      url.searchParams.set('ref', ref);
    }

    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2026-03-10',
      },
    });

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new InternalServerErrorException(
        'Failed to fetch GitHub repository file',
      );
    }

    const data = (await response.json()) as {
      name: string;
      path: string;
      type: string;
      size: number;
      sha: string;
      encoding?: string;
      content?: string;
    };

    if (data.type !== 'file') {
      return null;
    }

    if (data.size > 1024 * 1024) {
      return {
        name: data.name,
        path: data.path,
        size: data.size,
        sha: data.sha,
        content: null,
        tooLarge: true,
      };
    }

    if (data.encoding !== 'base64' || !data.content) {
      return {
        name: data.name,
        path: data.path,
        size: data.size,
        sha: data.sha,
        content: null,
        tooLarge: false,
      };
    }

    return {
      name: data.name,
      path: data.path,
      size: data.size,
      sha: data.sha,
      content: Buffer.from(data.content, 'base64').toString('utf8'),
      tooLarge: false,
    };
  }
}
