import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { AnalysisService } from './analysis.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorators';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';

@Controller('analysis')
@UseGuards(JwtAuthGuard)
export class AnalysisController {
  constructor(private readonly analysisService: AnalysisService) {}

  @Get('repositories/:owner/:repo')
  async analyzeRepository(
    @CurrentUser() user: AuthenticatedUser,
    @Param('owner') owner: string,
    @Param('repo') repo: string,
  ) {
    const result = await this.analysisService.analyzeRepository(
      user.userId,
      owner,
      repo,
    );

    return { analysis: result };
  }
}
