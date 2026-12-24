import {
  Injectable,
  InternalServerErrorException,
  BadRequestException,
  UnauthorizedException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { createHash, randomBytes } from 'crypto';
import { decrypt, encrypt } from '../common/utils/encryption.utils';
import {
  GithubAppAuthService,
  type GitHubRepositoryTree,
} from './github-app-auth.service';

interface GitHubTokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  scope?: string;
  error?: string;
}

interface GitHubProfile {
  id: number;
  login: string;
}

@Injectable()
export class GithubService {
  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
    private readonly githubAppAuthService: GithubAppAuthService,
  ) {}

  async generateAuthorizationUrl(userId: string): Promise<string> {
    const clientId = this.configService.get<string>('GITHUB_CLIENT_ID');

    const callbackUrl = this.configService.get<string>('GITHUB_CALLBACK_URL');

    if (!clientId || !callbackUrl) {
      throw new InternalServerErrorException(
        'GitHub OAuth configuration is missing',
      );
    }

    const state = randomBytes(32).toString('hex');
    const codeVerifier = randomBytes(32).toString('base64url');

    const codeChallenge = createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');

    const stateHash = createHash('sha256').update(state).digest('hex');

    await this.prisma.gitHubOAuthState.create({
      data: {
        userId,
        stateHash,
        encryptedCodeVerifier: encrypt(codeVerifier),
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });

    const authorizationUrl = new URL(
      'https://github.com/login/oauth/authorize',
    );

    authorizationUrl.searchParams.set('client_id', clientId);
    authorizationUrl.searchParams.set('redirect_uri', callbackUrl);
    authorizationUrl.searchParams.set('state', state);
    authorizationUrl.searchParams.set('code_challenge', codeChallenge);
    authorizationUrl.searchParams.set('code_challenge_method', 'S256');

    return authorizationUrl.toString();
  }

  async completeAuthorization(
    code: string,
    state: string,
    oauthError?: string,
  ) {
    if (!code || !state || state.length > 200) {
      throw new BadRequestException('Invalid GitHub callback');
    }

    const stateHash = createHash('sha256').update(state).digest('hex');

    // Find the original authorization request.
    const pendingRequest = await this.prisma.gitHubOAuthState.findUnique({
      where: { stateHash },
    });

    if (!pendingRequest || pendingRequest.expiresAt <= new Date()) {
      throw new BadRequestException('Invalid or expired authorization request');
    }

    // Consume the state so it cannot be reused.
    const consumed = await this.prisma.gitHubOAuthState.deleteMany({
      where: {
        id: pendingRequest.id,
        stateHash,
        expiresAt: { gt: new Date() },
      },
    });

    if (consumed.count !== 1) {
      throw new BadRequestException(
        'Authorization request has already been used',
      );
    }

    if (oauthError) {
      throw new BadRequestException('GitHub authorization was denied');
    }

    const clientId = this.configService.getOrThrow<string>('GITHUB_CLIENT_ID');

    const clientSecret = this.configService.getOrThrow<string>(
      'GITHUB_CLIENT_SECRET',
    );

    const callbackUrl = this.configService.getOrThrow<string>(
      'GITHUB_CALLBACK_URL',
    );

    // Decrypt the original PKCE verifier.
    const codeVerifier = decrypt(pendingRequest.encryptedCodeVerifier);

    // Exchange authorization code for an access token.
    const tokenResponse = await fetch(
      'https://github.com/login/oauth/access_token',
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: callbackUrl,
          code_verifier: codeVerifier,
        }),
      },
    );

    if (!tokenResponse.ok) {
      throw new UnauthorizedException('GitHub token exchange failed');
    }

    const tokenData = (await tokenResponse.json()) as GitHubTokenResponse;

    if (!tokenData.access_token) {
      throw new UnauthorizedException('GitHub did not return an access token');
    }

    // Fetch the authenticated GitHub user's profile.
    const profileResponse = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2026-03-10',
      },
    });

    if (!profileResponse.ok) {
      throw new UnauthorizedException('Could not retrieve GitHub profile');
    }

    const profile = (await profileResponse.json()) as GitHubProfile;

    if (!profile.id || !profile.login) {
      throw new UnauthorizedException('Invalid GitHub profile response');
    }

    // Fetch GitHub App installations accessible to this user.
    const installations = await this.githubAppAuthService.getUserInstallations(
      tokenData.access_token,
    );

    // Ensure these installations are not linked to another DevPilot account.
    for (const installation of installations) {
      const existingInstallation =
        await this.prisma.gitHubInstallation.findUnique({
          where: {
            installationId: installation.installationId,
          },
          select: {
            userId: true,
          },
        });

      if (
        existingInstallation &&
        existingInstallation.userId !== pendingRequest.userId
      ) {
        throw new ConflictException(
          'This GitHub installation is already linked to another DevPilot account',
        );
      }
    }

    // Save the user's GitHub App installations.
    for (const installation of installations) {
      await this.prisma.gitHubInstallation.upsert({
        where: {
          installationId: installation.installationId,
        },
        create: {
          userId: pendingRequest.userId,
          installationId: installation.installationId,
          accountLogin: installation.accountLogin,
          accountType: installation.accountType,
        },
        update: {
          accountLogin: installation.accountLogin,
          accountType: installation.accountType,
        },
      });
    }

    // Prevent one GitHub account from being linked
    // to multiple DevPilot accounts.
    const existingConnection = await this.prisma.githubConnection.findUnique({
      where: { githubUserId: String(profile.id) },
    });

    if (
      existingConnection &&
      existingConnection.userId !== pendingRequest.userId
    ) {
      throw new ConflictException(
        'This GitHub account is already connected to another DevPilot account',
      );
    }

    const now = Date.now();

    const expiresAt = tokenData.expires_in
      ? new Date(now + tokenData.expires_in * 1000)
      : null;

    const refreshExpiresAt = tokenData.refresh_token_expires_in
      ? new Date(now + tokenData.refresh_token_expires_in * 1000)
      : null;

    // Save encrypted credentials.
    await this.prisma.githubConnection.upsert({
      where: {
        userId: pendingRequest.userId,
      },
      create: {
        userId: pendingRequest.userId,
        githubUserId: String(profile.id),
        githubLogin: profile.login,
        encryptedAccessToken: encrypt(tokenData.access_token),
        encryptedRefreshToken: tokenData.refresh_token
          ? encrypt(tokenData.refresh_token)
          : null,
        accessTokenExpiresAt: expiresAt,
        refreshTokenExpiresAt: refreshExpiresAt,
        scopes: tokenData.scope ?? null,
      },
      update: {
        githubUserId: String(profile.id),
        githubLogin: profile.login,
        encryptedAccessToken: encrypt(tokenData.access_token),
        encryptedRefreshToken: tokenData.refresh_token
          ? encrypt(tokenData.refresh_token)
          : null,
        accessTokenExpiresAt: expiresAt,
        refreshTokenExpiresAt: refreshExpiresAt,
        scopes: tokenData.scope ?? null,
      },
    });

    // Never return the access token to the browser.
    return {
      message: 'GitHub account connected successfully',
      githubLogin: profile.login,
      githubUserId: String(profile.id),
    };
  }

  async getRepositories(userId: string) {
    const installations = await this.prisma.gitHubInstallation.findMany({
      where: { userId },
      select: { installationId: true },
    });

    if (installations.length === 0) {
      throw new BadRequestException('No GitHub installation found');
    }

    const repositories = await Promise.all(
      installations.map((installation) =>
        this.githubAppAuthService.getInstallationRepositories(
          installation.installationId,
        ),
      ),
    );

    return repositories.flat();
  }

  async getRepositoryDetails(userId: string, owner: string, repo: string) {
    if (!/^[a-zA-Z0-9-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
      throw new BadRequestException('Invalid repository identifier');
    }

    const installations = await this.prisma.gitHubInstallation.findMany({
      where: { userId },
      select: { installationId: true },
    });

    if (installations.length === 0) {
      throw new NotFoundException('Repository not found');
    }

    for (const installation of installations) {
      const repository =
        await this.githubAppAuthService.getInstallationRepositoryDetails(
          installation.installationId,
          owner,
          repo,
        );

      if (repository) {
        return repository;
      }
    }

    throw new NotFoundException(
      'Repository not found or you do not have access to it',
    );
  }

  async getRepositoryContents(
    userId: string,
    owner: string,
    repo: string,
    path = '',
    ref?: string,
  ) {
    if (!/^[a-zA-Z0-9-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
      throw new BadRequestException('Invalid repository identifier');
    }

    // Validate the requested file or directory path.
    if (
      path.length > 1000 ||
      path.includes('\\') ||
      path.split('/').some((segment) => segment === '.' || segment === '..')
    ) {
      throw new BadRequestException('Invalid repository path');
    }

    if (ref && (ref.length > 255 || /[\r\n]/.test(ref))) {
      throw new BadRequestException('Invalid branch or commit reference');
    }

    // Only use installations belonging to the authenticated DevPilot user.
    const installations = await this.prisma.gitHubInstallation.findMany({
      where: { userId },
      select: { installationId: true },
    });

    if (installations.length === 0) {
      throw new NotFoundException('Repository not found');
    }

    // Try each installation until one can access the requested repository.
    for (const installation of installations) {
      const contents =
        await this.githubAppAuthService.getInstallationRepositoryContents(
          installation.installationId,
          owner,
          repo,
          path,
          ref,
        );

      if (contents !== null) {
        return contents;
      }
    }

    throw new NotFoundException(
      'Repository or directory not found, or you do not have access to it',
    );
  }

  async getRepositoryFile(
    userId: string,
    owner: string,
    repo: string,
    path: string,
    ref?: string,
  ) {
    if (!/^[a-zA-Z0-9-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
      throw new BadRequestException('Invalid repository identifier');
    }

    if (
      !path ||
      path.length > 1000 ||
      path.includes('\\') ||
      path.split('/').some((segment) => segment === '.' || segment === '..')
    ) {
      throw new BadRequestException('Invalid repository file path');
    }

    if (ref && (ref.length > 255 || /[\r\n]/.test(ref))) {
      throw new BadRequestException('Invalid branch or commit reference');
    }

    const installations = await this.prisma.gitHubInstallation.findMany({
      where: { userId },
      select: { installationId: true },
    });

    if (installations.length === 0) {
      throw new NotFoundException('Repository not found');
    }

    for (const installation of installations) {
      const file =
        await this.githubAppAuthService.getInstallationRepositoryFile(
          installation.installationId,
          owner,
          repo,
          path,
          ref,
        );

      if (file !== null) {
        return file;
      }
    }

    throw new NotFoundException(
      'Repository file not found, or you do not have access to it',
    );
  }

  async getRepositoryFileWithToken(
    userId: string,
    token: string,
    owner: string,
    repo: string,
    path: string,
    ref?: string,
  ) {
    if (!/^[a-zA-Z0-9-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
      throw new BadRequestException('Invalid repository identifier');
    }

    if (!path || path.length > 1024 || /[\r\n]/.test(path)) {
      throw new BadRequestException('Invalid repository file path');
    }

    const installations = await this.prisma.gitHubInstallation.findMany({
      where: { userId },
      select: { installationId: true },
    });

    if (installations.length === 0) {
      throw new NotFoundException('Repository not found');
    }

    return this.githubAppAuthService.getRepositoryFileWithToken(
      token,
      owner,
      repo,
      path,
      ref,
    );
  }

  async getRepositoryTree(
    userId: string,
    owner: string,
    repo: string,
    ref: string,
  ): Promise<GitHubRepositoryTree> {
    if (!/^[a-zA-Z0-9-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
      throw new BadRequestException('Invalid repository identifier');
    }

    if (!ref || ref.length > 255 || /[\r\n]/.test(ref)) {
      throw new BadRequestException('Invalid branch or commit reference');
    }

    const installations = await this.prisma.gitHubInstallation.findMany({
      where: { userId },
      select: { installationId: true },
    });

    if (installations.length === 0) {
      throw new NotFoundException('Repository not found');
    }

    for (const installation of installations) {
      const tree =
        await this.githubAppAuthService.getInstallationRepositoryTree(
          installation.installationId,
          owner,
          repo,
          ref,
        );

      if (tree !== null) {
        return tree;
      }
    }

    throw new NotFoundException(
      'Repository not found or you do not have access to it',
    );
  }

  async generateInstallationUrl(): Promise<string> {
    const appSlug = this.configService.getOrThrow<string>('GITHUB_APP_SLUG');

    return `https://github.com/apps/${appSlug}/installations/new`;
  }
}
