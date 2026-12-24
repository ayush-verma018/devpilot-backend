import { Controller, Get, Res, UseGuards, Query } from '@nestjs/common';
import { GithubService } from './github.service';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorators';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';

@Controller('github')
export class GithubController {
  constructor(private readonly githubService: GithubService) {}

  @Get('connect')
  @UseGuards(JwtAuthGuard)
  async connect(@CurrentUser() user: AuthenticatedUser) {
    const authorizationUrl = await this.githubService.generateAuthorizationUrl(
      user.userId,
    );

    return { authorizationUrl };
  }

  @Get('install')
  @UseGuards(JwtAuthGuard)
  async install(@CurrentUser() user: AuthenticatedUser) {
    const installationUrl = await this.githubService.generateInstallationUrl();

    return { installationUrl };
  }

  @Get('repositories')
  @UseGuards(JwtAuthGuard)
  async getRepositories(@CurrentUser() user: AuthenticatedUser) {
    const repositories = await this.githubService.getRepositories(user.userId);

    return { repositories };
  }

  @Get('callback')
  async callback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ) {
    try {
      if (error || !code || !state) {
        throw new Error('GitHub authorization failed');
      }

      await this.githubService.completeAuthorization(code, state);

      return res.redirect('http://localhost:5173/?github=connected');
    } catch {
      return res.redirect('http://localhost:5173/?github=error');
    }
  }
}
