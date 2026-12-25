import { Module } from '@nestjs/common';
import { GithubModule } from '../github/github.module';
import { AnalysisController } from './analysis.controller';
import { AnalysisService } from './analysis.service';
import { TechStackAnalyzer } from './analyzers/tech-stack.analyzer';
import { DependencyGraphAnalyzer } from './analyzers/dependency-graph.analyzer';

@Module({
  imports: [GithubModule],
  controllers: [AnalysisController],
  providers: [AnalysisService, TechStackAnalyzer, DependencyGraphAnalyzer],
})
export class AnalysisModule {}
