import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { GithubService } from '../github/github.service';
import { TechStackAnalyzer } from './analyzers/tech-stack.analyzer';
import { DependencyGraphAnalyzer } from './analyzers/dependency-graph.analyzer';
import {
  AnalysisEvidence,
  ArchitectureDirectory,
  ArchitectureEntryPoint,
  ArchitecturePattern,
  RepositoryAnalysisResult,
} from './types/analysis.types';
import { CodeQualityAnalyzer } from './analyzers/code-quality.analyzer';

interface RepositoryFile {
  path: string;
  content: string;
}

interface RepositoryTreeFile {
  path: string;
  sha: string;
  size: number;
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
    private readonly dependencyGraphAnalyzer: DependencyGraphAnalyzer,
    private readonly codeQualityAnalyzer: CodeQualityAnalyzer,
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

    // Analyze local file dependencies using successfully fetched source files.
    const dependencyGraph = this.dependencyGraphAnalyzer.analyze(files);
    const codeQuality = this.codeQualityAnalyzer.analyze(files);

    const filePaths = files.map((file) => file.path);

    const rootEntries = this.getRootEntries(tree.files);
    const rootNames = rootEntries.map((item) => item.name.toLowerCase());

    const hasTests = filePaths.some((path) => this.isTestFile(path));

    const testingEvidence: AnalysisEvidence[] = filePaths
      .filter((path) => this.isTestFile(path))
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
      architecture: this.analyzeArchitecture(tree.files, files),
      dependencyGraph,
      codeQuality,
    };
  }

  private analyzeArchitecture(
    treeFiles: RepositoryTreeFile[],
    files: RepositoryFile[],
  ): {
    entryPoints: ArchitectureEntryPoint[];
    directories: ArchitectureDirectory[];
    patterns: ArchitecturePattern[];
  } {
    return {
      entryPoints: this.detectEntryPoints(files),
      directories: this.detectDirectories(treeFiles),
      patterns: this.detectArchitecturePatterns(files, treeFiles),
    };
  }

  private detectEntryPoints(files: RepositoryFile[]): ArchitectureEntryPoint[] {
    const entryPoints: ArchitectureEntryPoint[] = [];

    const addEntryPoint = (
      path: string,
      type: ArchitectureEntryPoint['type'],
      evidence: string,
    ) => {
      if (entryPoints.some((item) => item.path === path)) {
        return;
      }

      entryPoints.push({ path, type, evidence });
    };

    for (const file of files) {
      const fileName = file.path.split('/').pop()?.toLowerCase() ?? '';
      const content = file.content;

      if (['main.ts', 'main.js', 'server.ts', 'server.js'].includes(fileName)) {
        addEntryPoint(
          file.path,
          'backend',
          'Common backend application startup filename.',
        );
      }

      if (
        [
          'index.html',
          'index.tsx',
          'index.jsx',
          'main.tsx',
          'main.jsx',
        ].includes(fileName)
      ) {
        addEntryPoint(
          file.path,
          'frontend',
          'Common frontend application entry filename.',
        );
      }

      if (['index.ts', 'index.js', 'app.ts', 'app.js'].includes(fileName)) {
        addEntryPoint(
          file.path,
          'general',
          'Common application initialization filename.',
        );
      }

      if (fileName === 'package.json') {
        try {
          const packageJson = JSON.parse(content) as {
            main?: string;
            scripts?: Record<string, string>;
          };

          if (packageJson.main) {
            addEntryPoint(
              `${file.path.split('/').slice(0, -1).join('/')}/${packageJson.main}`.replace(
                /^\//,
                '',
              ),
              'general',
              'Declared as the package main entry point.',
            );
          }

          const startScript = packageJson.scripts?.start ?? '';
          const startMatch = startScript.match(
            /(?:node|tsx|ts-node|nodemon)\s+([^\s&]+)/,
          );

          if (startMatch?.[1]) {
            const directory = file.path.split('/').slice(0, -1).join('/');
            const entryPath = directory
              ? `${directory}/${startMatch[1]}`
              : startMatch[1];

            addEntryPoint(
              entryPath,
              'backend',
              'Referenced by the package start script.',
            );
          }
        } catch {
          // Ignore invalid package manifests.
        }
      }
    }

    return entryPoints.slice(0, 15);
  }

  private detectDirectories(
    treeFiles: RepositoryTreeFile[],
  ): ArchitectureDirectory[] {
    const directoryCounts = new Map<string, number>();

    for (const file of treeFiles) {
      const segments = file.path.split('/').filter(Boolean);

      for (let i = 1; i < segments.length; i++) {
        const directoryPath = segments.slice(0, i).join('/');
        directoryCounts.set(
          directoryPath,
          (directoryCounts.get(directoryPath) ?? 0) + 1,
        );
      }
    }

    return Array.from(directoryCounts.entries())
      .map(([path, fileCount]) => {
        const name = path.split('/').pop() ?? path;

        return {
          name,
          path,
          fileCount,
          purpose: this.getDirectoryPurpose(name),
        };
      })
      .filter((directory) => directory.fileCount >= 2)
      .sort((a, b) => b.fileCount - a.fileCount || a.path.localeCompare(b.path))
      .slice(0, 15);
  }

  private getDirectoryPurpose(name: string): string {
    const normalized = name.toLowerCase();

    const purposes: Record<string, string> = {
      src: 'Main application source code.',
      app: 'Application routes, screens, or modules.',
      pages: 'Page-level components or routes.',
      components: 'Reusable UI components.',
      controllers: 'HTTP request handling and routing.',
      services: 'Application business logic.',
      modules: 'Feature or domain modules.',
      models: 'Data models and entities.',
      entities: 'Domain or database entities.',
      repositories: 'Data access and persistence.',
      routes: 'Application route definitions.',
      middleware: 'Request and response middleware.',
      config: 'Application configuration.',
      utils: 'Shared utility functions.',
      lib: 'Shared libraries and application code.',
      tests: 'Automated test files.',
      test: 'Automated test files.',
      __tests__: 'Automated test files.',
      public: 'Static public assets.',
      assets: 'Images, fonts, and other static assets.',
      frontend: 'Frontend application code.',
      backend: 'Backend application code.',
      client: 'Client-side application code.',
      server: 'Server-side application code.',
    };

    return purposes[normalized] ?? 'Project files and resources.';
  }

  private detectArchitecturePatterns(
    files: RepositoryFile[],
    treeFiles: RepositoryTreeFile[],
  ): ArchitecturePattern[] {
    const patterns: ArchitecturePattern[] = [];
    const paths = files.map((file) => file.path.toLowerCase());
    const allPaths = treeFiles.map((file) => file.path.toLowerCase());

    const hasDirectory = (name: string) =>
      allPaths.some((path) =>
        path.split('/').slice(0, -1).includes(name.toLowerCase()),
      );

    const getEvidence = (names: string[]) =>
      names.filter(hasDirectory).map((name) => ({
        path: name,
        description: `The ${name} directory suggests a distinct application responsibility.`,
      }));

    const frontendDirs = ['frontend', 'client', 'web'].filter(hasDirectory);
    const backendDirs = ['backend', 'server', 'api'].filter(hasDirectory);

    if (frontendDirs.length && backendDirs.length) {
      patterns.push({
        name: 'Frontend-Backend Separation',
        confidence: 'high',
        description:
          'The repository appears to organize frontend and backend applications separately.',
        evidence: [...getEvidence(frontendDirs), ...getEvidence(backendDirs)],
      });
    }

    const layers = ['controllers', 'services', 'repositories', 'models'];
    const detectedLayers = layers.filter(hasDirectory);

    if (detectedLayers.length >= 2) {
      patterns.push({
        name: 'Layered Architecture',
        confidence: detectedLayers.length >= 3 ? 'high' : 'medium',
        description:
          'The project appears to separate request handling, business logic, persistence, or data models into distinct layers.',
        evidence: getEvidence(detectedLayers),
      });
    }

    const mvcDirectories = ['models', 'views', 'controllers'];
    const detectedMvc = mvcDirectories.filter(hasDirectory);

    if (detectedMvc.length >= 2) {
      patterns.push({
        name: 'MVC',
        confidence: detectedMvc.length === 3 ? 'high' : 'medium',
        description:
          'The repository contains directories associated with the Model-View-Controller pattern.',
        evidence: getEvidence(detectedMvc),
      });
    }

    const moduleFiles = paths.filter((path) =>
      /(^|\/)[^/]+\.module\.(ts|js)$/.test(path),
    );

    const featureDirs = ['modules', 'features'].filter(hasDirectory);

    if (moduleFiles.length > 0 || featureDirs.length > 0) {
      const evidence: AnalysisEvidence[] = [
        ...moduleFiles.slice(0, 5).map((path) => ({
          path,
          description: 'Module definition file detected.',
        })),
        ...getEvidence(featureDirs),
      ];

      patterns.push({
        name: 'Modular Architecture',
        confidence:
          moduleFiles.length >= 2
            ? 'high'
            : moduleFiles.length === 1 || featureDirs.length > 0
              ? 'medium'
              : 'low',
        description:
          'The project appears to organize functionality into separate modules or feature areas.',
        evidence,
      });
    }

    return patterns;
  }

  private isTestFile(path: string): boolean {
    return /(^|\/)(__tests__|tests?|specs?)(\/|$)|\.(test|spec)\.[^/]+$/i.test(
      path,
    );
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
    treeFiles: RepositoryTreeFile[],
  ): Array<{ name: string; path: string; type: string }> {
    const entries = new Map<
      string,
      { name: string; path: string; type: string }
    >();

    for (const file of treeFiles) {
      const segments = file.path.split('/').filter(Boolean);
      if (segments.length === 0) continue;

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

    if (segments.length - 1 > this.MAX_DEPTH) return false;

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

    if (importantFiles.has(fileName)) return 1;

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

    if (entryPointNames.has(fileName)) return 2;
    if (this.isTestFile(path)) return 5;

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
