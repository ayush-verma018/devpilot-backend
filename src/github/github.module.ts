import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { GithubController } from './github.controller';
import { GithubService } from './github.service';
import { PrismaModule } from '../prisma/prisma.module';
import { GithubAppAuthService } from './github-app-auth.service';

@Module({
  imports: [ConfigModule, PrismaModule],
  controllers: [GithubController],
  providers: [GithubService, GithubAppAuthService],
  exports: [GithubAppAuthService, GithubService],
})
export class GithubModule {}
