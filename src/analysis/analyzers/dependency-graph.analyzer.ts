import { Injectable } from '@nestjs/common';
import {
  CircularDependency,
  DependencyGraphEdge,
  DependencyGraphNode,
  DependencyGraphSummary,
} from '../types/analysis.types';

interface RepositoryFile {
  path: string;
  content: string;
}

@Injectable()
export class DependencyGraphAnalyzer {
  analyze(files: RepositoryFile[]): DependencyGraphSummary {
    const sourceFiles = files.filter((file) =>
      /\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(file.path),
    );

    const filePaths = new Set(
      sourceFiles.map((file) => this.normalizePath(file.path)),
    );

    const adjacencyList = new Map<string, Set<string>>();

    for (const file of sourceFiles) {
      const source = this.normalizePath(file.path);
      const dependencies = new Set<string>();

      const imports = this.extractImports(file.content);

      for (const importPath of imports) {
        const resolvedPath = this.resolveImport(source, importPath, filePaths);

        if (resolvedPath && resolvedPath !== source) {
          dependencies.add(resolvedPath);
        }
      }

      adjacencyList.set(source, dependencies);
    }

    const nodes: DependencyGraphNode[] = Array.from(
      adjacencyList.entries(),
    ).map(([path, dependencies]) => ({
      path,
      dependencyCount: dependencies.size,
      dependentCount: 0,
    }));

    const nodeMap = new Map(nodes.map((node) => [node.path, node]));

    const edges: DependencyGraphEdge[] = [];

    for (const [source, dependencies] of adjacencyList.entries()) {
      for (const target of dependencies) {
        const targetNode = nodeMap.get(target);

        if (targetNode) {
          targetNode.dependentCount++;
        }

        edges.push({ source, target });
      }
    }

    const circularDependencies = this.detectCircularDependencies(adjacencyList);

    return {
      totalFiles: nodes.length,
      totalDependencies: edges.length,
      circularDependenciesCount: circularDependencies.length,
      nodes,
      edges,
      circularDependencies,
    };
  }

  private extractImports(content: string): string[] {
    const imports = new Set<string>();

    const patterns = [
      /\bimport\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g,
      /\bexport\s+[^'"]*?\s+from\s+['"]([^'"]+)['"]/g,
      /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
      /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    ];

    for (const pattern of patterns) {
      let match: RegExpExecArray | null;

      while ((match = pattern.exec(content)) !== null) {
        imports.add(match[1]);
      }
    }

    return Array.from(imports);
  }

  private resolveImport(
    sourceFile: string,
    importPath: string,
    filePaths: Set<string>,
  ): string | null {
    // Ignore external packages and aliases for now.
    if (!importPath.startsWith('.')) {
      return null;
    }

    const directory = sourceFile.split('/').slice(0, -1).join('/');
    const segments = `${directory}/${importPath}`.split('/');

    const normalizedSegments: string[] = [];

    for (const segment of segments) {
      if (!segment || segment === '.') {
        continue;
      }

      if (segment === '..') {
        normalizedSegments.pop();
      } else {
        normalizedSegments.push(segment);
      }
    }

    const basePath = normalizedSegments.join('/');

    const extensions = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];

    const candidates = [
      ...extensions.map((extension) => `${basePath}${extension}`),
      ...extensions
        .slice(1)
        .map((extension) => `${basePath}/index${extension}`),
    ];

    return candidates.find((candidate) => filePaths.has(candidate)) ?? null;
  }

  private detectCircularDependencies(
    adjacencyList: Map<string, Set<string>>,
  ): CircularDependency[] {
    const visited = new Set<string>();
    const active = new Set<string>();
    const stack: string[] = [];
    const cycles: CircularDependency[] = [];
    const cycleKeys = new Set<string>();

    const visit = (node: string) => {
      visited.add(node);
      active.add(node);
      stack.push(node);

      for (const dependency of adjacencyList.get(node) ?? []) {
        if (!visited.has(dependency)) {
          visit(dependency);
        } else if (active.has(dependency)) {
          const startIndex = stack.indexOf(dependency);
          const cycle = stack.slice(startIndex);

          const key = [...cycle].sort().join('|');

          if (!cycleKeys.has(key)) {
            cycleKeys.add(key);
            cycles.push({ files: [...cycle, dependency] });
          }
        }
      }

      stack.pop();
      active.delete(node);
    };

    for (const node of adjacencyList.keys()) {
      if (!visited.has(node)) {
        visit(node);
      }
    }

    return cycles;
  }

  private normalizePath(path: string): string {
    return path.replace(/\\/g, '/').replace(/^\/+/, '');
  }
}
