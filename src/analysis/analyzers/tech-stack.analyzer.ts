import { Injectable } from '@nestjs/common';
import { TechStackItem } from '../types/analysis.types';

interface RepositoryFile {
  path: string;
  content: string;
}

@Injectable()
export class TechStackAnalyzer {
  analyze(files: RepositoryFile[]): TechStackItem[] {
    const results = new Map<string, TechStackItem>();

    const add = (
      name: string,
      category: TechStackItem['category'],
      path: string,
    ) => {
      const existing = results.get(name);

      if (existing) {
        if (!existing.evidence.some((item) => item.path === path)) {
          existing.evidence.push({
            path,
            description: `Detected ${name} from this file.`,
          });
        }
        return;
      }

      results.set(name, {
        name,
        category,
        evidence: [
          {
            path,
            description: `Detected ${name} from this file.`,
          },
        ],
      });
    };

    for (const file of files) {
      const path = file.path.toLowerCase();
      const fileName = path.split('/').pop() ?? '';

      // Language detection from file extensions.
      if (/\.(ts|tsx)$/.test(fileName)) {
        add('TypeScript', 'language', file.path);
      }

      if (/\.(js|jsx|mjs|cjs)$/.test(fileName)) {
        add('JavaScript', 'language', file.path);
      }

      if (/\.py$/.test(fileName)) {
        add('Python', 'language', file.path);
      }

      if (/\.java$/.test(fileName)) {
        add('Java', 'language', file.path);
      }

      if (/\.(c|h|cpp|hpp|cc)$/.test(fileName)) {
        add('C/C++', 'language', file.path);
      }

      if (/\.go$/.test(fileName)) {
        add('Go', 'language', file.path);
      }

      if (/\.rs$/.test(fileName)) {
        add('Rust', 'language', file.path);
      }

      // JavaScript / TypeScript dependencies.
      if (fileName === 'package.json') {
        try {
          const packageJson = JSON.parse(file.content) as {
            dependencies?: Record<string, string>;
            devDependencies?: Record<string, string>;
          };

          const dependencies = {
            ...packageJson.dependencies,
            ...packageJson.devDependencies,
          };

          const frameworks: Record<
            string,
            { name: string; category: TechStackItem['category'] }
          > = {
            react: { name: 'React', category: 'framework' },
            next: { name: 'Next.js', category: 'framework' },
            vue: { name: 'Vue.js', category: 'framework' },
            '@angular/core': {
              name: 'Angular',
              category: 'framework',
            },
            express: { name: 'Express.js', category: 'framework' },
            '@nestjs/core': {
              name: 'NestJS',
              category: 'framework',
            },
            prisma: { name: 'Prisma', category: 'tool' },
            '@prisma/client': {
              name: 'Prisma',
              category: 'tool',
            },
            pg: { name: 'PostgreSQL', category: 'database' },
            mongoose: { name: 'MongoDB', category: 'database' },
            typeorm: { name: 'TypeORM', category: 'tool' },
            jest: { name: 'Jest', category: 'tool' },
            vitest: { name: 'Vitest', category: 'tool' },
            tailwindcss: {
              name: 'Tailwind CSS',
              category: 'tool',
            },
          };

          for (const [dependency, details] of Object.entries(frameworks)) {
            if (dependency in dependencies) {
              add(details.name, details.category, file.path);
            }
          }

          if (dependencies.typescript) {
            add('TypeScript', 'language', file.path);
          }
        } catch {
          // Ignore invalid package.json files.
        }
      }

      // Python dependency manifests.
      if (fileName === 'requirements.txt' || fileName === 'pyproject.toml') {
        add('Python', 'language', file.path);

        const content = file.content.toLowerCase();

        if (
          /^\s*(django|django\s*[=<>~!])/m.test(content) ||
          content.includes('django')
        ) {
          add('Django', 'framework', file.path);
        }

        if (content.includes('fastapi')) {
          add('FastAPI', 'framework', file.path);
        }

        if (content.includes('flask')) {
          add('Flask', 'framework', file.path);
        }

        if (content.includes('pytest')) {
          add('Pytest', 'tool', file.path);
        }
      }

      // Other ecosystem manifests.
      if (fileName === 'go.mod') {
        add('Go', 'language', file.path);
      }

      if (fileName === 'cargo.toml') {
        add('Rust', 'language', file.path);
      }

      if (
        fileName === 'pom.xml' ||
        fileName === 'build.gradle' ||
        fileName === 'build.gradle.kts'
      ) {
        add('Java', 'language', file.path);
      }

      if (fileName === 'composer.json') {
        add('PHP', 'language', file.path);
      }

      if (fileName.endsWith('.csproj')) {
        add('C#', 'language', file.path);
      }

      if (
        fileName === 'dockerfile' ||
        fileName === 'docker-compose.yml' ||
        fileName === 'compose.yaml'
      ) {
        add('Docker', 'tool', file.path);
      }
    }

    return Array.from(results.values());
  }
}
