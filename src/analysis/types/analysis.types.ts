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
}
