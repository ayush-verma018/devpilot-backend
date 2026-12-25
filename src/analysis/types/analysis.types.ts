export interface AnalysisEvidence {
  path: string;
  description: string;
}

export interface TechStackItem {
  name: string;
  category: 'language' | 'framework' | 'database' | 'tool';
  evidence: AnalysisEvidence[];
}

export interface ProjectStructure {
  hasReadme: boolean;
  hasPackageJson: boolean;
  hasSourceDirectory: boolean;
  hasTestsDirectory: boolean;
  importantFiles: string[];
}

export interface TestingSummary {
  hasTests: boolean;
  detectedFrameworks: string[];
  evidence: AnalysisEvidence[];
}

export interface ScanMetadata {
  totalFilesDiscovered: number;
  filesAnalyzed: number;
  filesSkipped: number;
  scanComplete: boolean;
}

export interface ArchitectureEntryPoint {
  path: string;
  type: 'frontend' | 'backend' | 'general';
  evidence: string;
}

export interface ArchitectureDirectory {
  name: string;
  path: string;
  fileCount: number;
  purpose: string;
}

export interface ArchitecturePattern {
  name: string;
  confidence: 'high' | 'medium' | 'low';
  description: string;
  evidence: AnalysisEvidence[];
}

export interface ArchitectureSummary {
  entryPoints: ArchitectureEntryPoint[];
  directories: ArchitectureDirectory[];
  patterns: ArchitecturePattern[];
}

export interface RepositoryAnalysisResult {
  repository: {
    owner: string;
    name: string;
    branch: string;
  };
  analyzedAt: string;
  scan: ScanMetadata;
  techStack: TechStackItem[];
  projectStructure: ProjectStructure;
  testing: TestingSummary;
  architecture: ArchitectureSummary;
  dependencyGraph: DependencyGraphSummary;
}

export interface DependencyGraphNode {
  path: string;
  dependencyCount: number;
  dependentCount: number;
}

export interface DependencyGraphEdge {
  source: string;
  target: string;
}

export interface CircularDependency {
  files: string[];
}

export interface DependencyGraphSummary {
  totalFiles: number;
  totalDependencies: number;
  circularDependenciesCount: number;
  nodes: DependencyGraphNode[];
  edges: DependencyGraphEdge[];
  circularDependencies: CircularDependency[];
}
