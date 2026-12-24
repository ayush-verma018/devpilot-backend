import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { GithubService } from '../github/github.service';
import { TechStackAnalyzer } from './analyzers/tech-stack.analyzer';
import {
  AnalysisEvidence,
  RepositoryAnalysisResult,
} from './types/analysis.types';

interface RepositoryFile {
  path: string;
  content: string;
}

@Injectable()
export class AnalysisService {
  private readonly MAX_FILES = 80;
  private readonly MAX_DEPTH = 4;
  private readonly MAX_FILE_SIZE = 100 * 1024;
  private readonly FETCH_BATCH_SIZE = 5;

  private readonly ignoredDirectories = new Set([
    '.git',
    'node_modules',
    'dist',
    'build',
    'coverage',
    '.next',
    'vendor',
    '__pycache__',
  ]);

  private readonly importantFileNames = new Set([
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'requirements.txt',
    'pyproject.toml',
    'pom.xml',
    'build.gradle',
    'cargo.toml',
    'go.mod',
    'dockerfile',
    'docker-compose.yml',
    'compose.yaml',
    'tsconfig.json',
    'vite.config.ts',
    'nest-cli.json',
  ]);

  constructor(
    private readonly githubService: GithubService,
    private readonly techStackAnalyzer: TechStackAnalyzer,
  ) {}

  async analyzeRepository(
    userId: string,
    owner: string,
    repo: string,
  ): Promise<RepositoryAnalysisResult> {
    const repository = await this.githubService.getRepositoryDetails(
      userId,
      owner,
      repo,
    );

    const tree = await this.githubService.getRepositoryTree(
      userId,
      owner,
      repo,
      repository.defaultBranch,
    );

    if (tree.truncated) {
      throw new ServiceUnavailableException(
        'GitHub returned an incomplete repository tree. Please try again later.',
      );
    }

    const eligibleFiles = tree.files
      .filter((file) => file.size <= this.MAX_FILE_SIZE)
      .filter((file) => this.isScannableFile(file.path))
      .filter((file) => this.isWithinScanLimits(file.path));

    const scanLimitReached = eligibleFiles.length > this.MAX_FILES;

    const candidateFiles = [...eligibleFiles]
      .sort((a, b) => {
        const priorityDifference =
          this.getFilePriority(a.path) - this.getFilePriority(b.path);

        return priorityDifference || a.path.localeCompare(b.path);
      })
      .slice(0, this.MAX_FILES);

    // Fetch files in small batches to avoid excessive concurrent GitHub requests.
    const fileResults = await this.fetchFilesInBatches(
      candidateFiles,
      userId,
      tree.token,
      owner,
      repo,
      repository.defaultBranch,
    );

    const files: RepositoryFile[] = fileResults
      .filter(
        (file): file is NonNullable<typeof file> =>
          file !== null && file.content !== null && file.content !== undefined,
      )
      .map((file) => ({
        path: file.path,
        content: file.content!,
      }));

    const techStack = this.techStackAnalyzer.analyze(files);
    const filePaths = files.map((file) => file.path);

    const rootEntries = this.getRootEntries(tree.files);
    const rootNames = rootEntries.map((item) => item.name.toLowerCase());

    const hasTests = filePaths.some((path) =>
      /(^|\/)(__tests__|tests?|specs?)(\/|$)|\.(test|spec)\.[^/]+$/i.test(path),
    );

    const testingEvidence: AnalysisEvidence[] = filePaths
      .filter((path) =>
        /(^|\/)(__tests__|tests?|specs?)(\/|$)|\.(test|spec)\.[^/]+$/i.test(
          path,
        ),
      )
      .map((path) => ({
        path,
        description: 'Potential test file detected.',
      }));

    const detectedFrameworks = techStack
      .filter((item) => ['Jest', 'Vitest', 'Pytest'].includes(item.name))
      .map((item) => item.name);

    return {
      repository: {
        owner,
        name: repository.name,
        branch: repository.defaultBranch,
      },
      analyzedAt: new Date().toISOString(),
      scan: {
        totalFilesDiscovered: tree.files.length,
        filesAnalyzed: files.length,
        filesSkipped: tree.files.length - files.length,
        scanComplete:
          !scanLimitReached && files.length === candidateFiles.length,
      },
      techStack,
      projectStructure: {
        hasReadme: rootNames.some((name) => /^readme(\.|$)/i.test(name)),
        hasPackageJson: rootNames.includes('package.json'),
        hasSourceDirectory: this.hasSourceDirectory(rootEntries, files),
        hasTestsDirectory: this.hasTestsDirectory(rootEntries, files),
        importantFiles: filePaths.filter((path) =>
          this.importantFileNames.has(
            path.split('/').pop()?.toLowerCase() ?? '',
          ),
        ),
      },
      testing: {
        hasTests,
        detectedFrameworks,
        evidence: testingEvidence,
      },
    };
  }

  private async fetchFilesInBatches(
    candidateFiles: Array<{ path: string; sha: string; size: number }>,
    userId: string,
    token: string,
    owner: string,
    repo: string,
    branch: string,
  ) {
    const results: Array<
      Awaited<ReturnType<GithubService['getRepositoryFileWithToken']>>
    > = [];

    for (let i = 0; i < candidateFiles.length; i += this.FETCH_BATCH_SIZE) {
      const batch = candidateFiles.slice(i, i + this.FETCH_BATCH_SIZE);

      const batchResults = await Promise.all(
        batch.map((file) =>
          this.githubService.getRepositoryFileWithToken(
            userId,
            token,
            owner,
            repo,
            file.path,
            branch,
          ),
        ),
      );

      results.push(...batchResults);
    }

    return results;
  }

  private getRootEntries(
    treeFiles: Array<{ path: string; sha: string; size: number }>,
  ): Array<{ name: string; path: string; type: string }> {
    const entries = new Map<
      string,
      { name: string; path: string; type: string }
    >();

    for (const file of treeFiles) {
      const segments = file.path.split('/').filter(Boolean);

      if (segments.length === 0) {
        continue;
      }

      const name = segments[0];

      entries.set(name, {
        name,
        path: name,
        type: segments.length > 1 ? 'dir' : 'file',
      });
    }

    return Array.from(entries.values());
  }

  private hasSourceDirectory(
    rootContents: Array<{ name: string; path: string; type: string }>,
    files: RepositoryFile[],
  ): boolean {
    const sourceDirectoryNames = new Set([
      'src',
      'source',
      'app',
      'lib',
      'client',
      'server',
      'frontend',
      'backend',
      'pages',
      'components',
    ]);

    if (
      rootContents.some(
        (item) =>
          item.type === 'dir' &&
          sourceDirectoryNames.has(item.name.toLowerCase()),
      )
    ) {
      return true;
    }

    return files.some((file) =>
      file.path
        .split('/')
        .filter(Boolean)
        .some((segment) => sourceDirectoryNames.has(segment.toLowerCase())),
    );
  }

  private hasTestsDirectory(
    rootContents: Array<{ name: string; path: string; type: string }>,
    files: RepositoryFile[],
  ): boolean {
    const testDirectoryNames = new Set([
      'test',
      'tests',
      '__tests__',
      'spec',
      'specs',
    ]);

    if (
      rootContents.some(
        (item) =>
          item.type === 'dir' &&
          testDirectoryNames.has(item.name.toLowerCase()),
      )
    ) {
      return true;
    }

    return files.some((file) =>
      file.path
        .split('/')
        .filter(Boolean)
        .some((segment) => testDirectoryNames.has(segment.toLowerCase())),
    );
  }

  private isWithinScanLimits(path: string): boolean {
    const segments = path.split('/').filter(Boolean);

    if (segments.length - 1 > this.MAX_DEPTH) {
      return false;
    }

    if (
      segments.some((segment) =>
        this.ignoredDirectories.has(segment.toLowerCase()),
      )
    ) {
      return false;
    }

    return true;
  }

  private getFilePriority(path: string): number {
    const fileName = path.split('/').pop()?.toLowerCase() ?? '';
    const segments = path.split('/').filter(Boolean);

    const importantFiles = new Set([
      'package.json',
      'requirements.txt',
      'pyproject.toml',
      'pom.xml',
      'build.gradle',
      'go.mod',
      'cargo.toml',
      'dockerfile',
      'docker-compose.yml',
      'compose.yaml',
      'tsconfig.json',
      'vite.config.ts',
      'nest-cli.json',
    ]);

    if (importantFiles.has(fileName)) {
      return 1;
    }

    const entryPointNames = new Set([
      'index.ts',
      'index.tsx',
      'index.js',
      'main.ts',
      'main.tsx',
      'main.js',
      'app.ts',
      'app.tsx',
      'app.js',
      'server.ts',
      'server.js',
    ]);

    if (entryPointNames.has(fileName)) {
      return 2;
    }

    // Identify test files before checking source directories.
    if (
      /(^|\/)(__tests__|tests?|specs?)(\/|$)|\.(test|spec)\.[^/]+$/i.test(path)
    ) {
      return 5;
    }

    const sourceDirectories = new Set([
      'src',
      'app',
      'server',
      'client',
      'frontend',
      'backend',
      'lib',
      'source',
    ]);

    if (
      segments
        .slice(0, -1)
        .some((segment) => sourceDirectories.has(segment.toLowerCase()))
    ) {
      return 3;
    }

    return 4;
  }

  private isScannableFile(path: string): boolean {
    const fileName = path.split('/').pop()?.toLowerCase() ?? '';

    if (
      fileName.startsWith('.env') ||
      fileName.includes('secret') ||
      fileName.includes('credential')
    ) {
      return false;
    }

    const supportedExtensions =
      /\.(ts|tsx|js|jsx|mjs|cjs|py|java|c|h|cpp|hpp|cc|go|rs|php|cs|json|toml|ya?ml|xml|txt)$/i;

    const importantFiles = new Set([
      'dockerfile',
      'makefile',
      'requirements.txt',
      'package.json',
      'pyproject.toml',
      'pom.xml',
      'go.mod',
      'cargo.toml',
    ]);

    return supportedExtensions.test(fileName) || importantFiles.has(fileName);
  }
}
