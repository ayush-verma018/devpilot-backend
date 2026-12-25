import { Injectable } from '@nestjs/common';
import {
  CodeQualityCategory,
  CodeQualityFinding,
  CodeQualitySummary,
} from '../types/analysis.types';

interface RepositoryFile {
  path: string;
  content: string;
}

interface QualityRule {
  regex: RegExp;
  title: string;
  description: string;
  recommendation: string;
  severity: CodeQualityFinding['severity'];
  category: CodeQualityCategory;
}

@Injectable()
export class CodeQualityAnalyzer {
  private readonly MAX_FILE_LINES = 500;
  private readonly MAX_FUNCTION_LINES = 80;

  analyze(files: RepositoryFile[]): CodeQualitySummary {
    const findings: CodeQualityFinding[] = [];

    const sourceFiles = files.filter((file) =>
      /\.(ts|tsx|js|jsx|mjs|cjs|py|java|go)$/i.test(file.path),
    );

    for (const file of sourceFiles) {
      const lines = file.content.split(/\r?\n/);
      const codeLines = this.maskCommentsAndStrings(lines, file.path);

      this.detectHardcodedSecrets(file.path, lines, codeLines, findings);
      this.detectDangerousPatterns(file.path, codeLines, findings);
      this.detectSqlInjectionRisks(file.path, codeLines, findings);
      this.detectEmptyCatchBlocks(file.path, codeLines, findings);
      this.detectConsoleStatements(file.path, codeLines, findings);
      this.detectTodoComments(file.path, lines, findings);
      this.detectLongFiles(file.path, lines, findings);
      this.detectLongFunctions(file.path, codeLines, findings);
      this.detectUnusedImports(file.path, codeLines, findings);
    }

    const uniqueFindings = this.deduplicateFindings(findings);

    const byCategory: Record<CodeQualityCategory, number> = {
      bug: 0,
      maintainability: 0,
      security: 0,
      hygiene: 0,
    };

    const summary: CodeQualitySummary = {
      totalFindings: uniqueFindings.length,
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      byCategory,
      findings: uniqueFindings,
    };

    for (const finding of uniqueFindings) {
      summary[finding.severity]++;
      summary.byCategory[finding.category]++;
    }

    return summary;
  }

  private addFinding(
    findings: CodeQualityFinding[],
    data: Omit<CodeQualityFinding, 'id'>,
  ) {
    findings.push({
      id: `${data.path}:${data.line}:${data.title}`,
      ...data,
    });
  }

  /**
   * Masks comments and string contents while preserving line positions.
   * This helps prevent code examples and braces inside strings from
   * triggering ordinary code-analysis rules.
   *
   * This is a lightweight lexical filter, not a full language parser.
   */
  private maskCommentsAndStrings(lines: string[], path: string): string[] {
    const extension = path.split('.').pop()?.toLowerCase();
    const isPython = extension === 'py';

    let inBlockComment = false;
    let quote: string | null = null;

    return lines.map((line) => {
      let result = '';
      let i = 0;

      while (i < line.length) {
        const char = line[i];
        const next = line[i + 1];

        if (inBlockComment) {
          if (char === '*' && next === '/') {
            result += '  ';
            i += 2;
            inBlockComment = false;
          } else {
            result += ' ';
            i++;
          }
          continue;
        }

        if (quote) {
          if (char === '\\') {
            result += '  ';
            i += Math.min(2, line.length - i);
            continue;
          }

          if (char === quote) {
            result += ' ';
            quote = null;
          } else {
            result += ' ';
          }

          i++;
          continue;
        }

        if (char === '/' && next === '*') {
          result += '  ';
          i += 2;
          inBlockComment = true;
          continue;
        }

        if (!isPython && char === '/' && next === '/') {
          result += ' '.repeat(line.length - i);
          break;
        }

        if (isPython && char === '#') {
          result += ' '.repeat(line.length - i);
          break;
        }

        if (char === '"' || char === "'" || char === '`') {
          quote = char;
          result += ' ';
          i++;
          continue;
        }

        result += char;
        i++;
      }

      return result;
    });
  }

  private detectHardcodedSecrets(
    path: string,
    lines: string[],
    codeLines: string[],
    findings: CodeQualityFinding[],
  ) {
    const patterns = [
      {
        regex:
          /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token)\s*[:=]\s*(['"])([^'"]{8,})\1/i,
        title: 'Possible hardcoded secret',
      },
      {
        regex:
          /\b(?:password|passwd|client_secret)\s*[:=]\s*(['"])([^'"]{4,})\1/i,
        title: 'Possible hardcoded password',
      },
      {
        regex: /\bAKIA[0-9A-Z]{16}\b/,
        title: 'Possible AWS access key',
      },
      {
        regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
        title: 'Possible GitHub access token',
      },
    ];

    const placeholders =
      /^(?:your[_-].*|<.*>|\$\{.*\}|process\.env\..*|example|sample|test|dummy|placeholder|changeme|replace[_-].*)$/i;

    lines.forEach((line, index) => {
      const code = codeLines[index];

      if (!code.trim()) return;

      for (const pattern of patterns) {
        const match = line.match(pattern.regex);

        if (!match) continue;

        // Avoid reporting obvious placeholders.
        const value = match[2];

        if (value && placeholders.test(value.trim())) {
          continue;
        }

        this.addFinding(findings, {
          title: pattern.title,
          description:
            'A value resembling a hardcoded credential was detected in source code. It may expose sensitive information.',
          recommendation:
            'Move credentials into environment variables or a secure secrets manager. Rotate the credential if it was exposed.',
          severity: 'high',
          category: 'security',
          path,
          line: index + 1,
          evidence: 'Potential credential assignment detected.',
        });

        break;
      }
    });
  }

  private detectDangerousPatterns(
    path: string,
    codeLines: string[],
    findings: CodeQualityFinding[],
  ) {
    const extension = path.split('.').pop()?.toLowerCase();

    const patterns: QualityRule[] = [
      {
        regex: /\beval\s*\(/,
        title: 'Dynamic code evaluation',
        description:
          'The eval function executes dynamically supplied code and may introduce code-injection risks.',
        recommendation:
          'Avoid eval where possible. Use explicit parsing or safer alternatives.',
        severity: 'high',
        category: 'security',
      },
      {
        regex: /\bnew\s+Function\s*\(/,
        title: 'Dynamic function construction',
        description:
          'The Function constructor dynamically creates executable JavaScript code.',
        recommendation:
          'Prefer ordinary functions and explicit data handling instead of dynamically constructing code.',
        severity: 'medium',
        category: 'security',
      },
    ];

    if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'].includes(extension ?? '')) {
      patterns.push({
        regex: /\b(?:child_process\.)?(?:exec|execSync)\s*\(/,
        title: 'Potential shell command execution',
        description:
          'A Node.js command execution API was detected. Unsanitized input or shell interpolation can create command-injection risks.',
        recommendation:
          'Validate inputs and avoid shell interpolation. Prefer APIs that accept command arguments separately when appropriate.',
        severity: 'high',
        category: 'security',
      });
    }

    if (extension === 'py') {
      patterns.push(
        {
          regex: /\bexec\s*\(/,
          title: 'Dynamic code execution',
          description:
            'Python exec can execute dynamically supplied code and may introduce code-injection risks.',
          recommendation:
            'Avoid executing dynamically supplied code. Use explicit parsing and data structures.',
          severity: 'high',
          category: 'security',
        },
        {
          regex: /\bsubprocess\.(?:run|Popen|call|check_output)\s*\(/,
          title: 'Potential subprocess execution',
          description:
            'A subprocess execution API was detected. Review how command arguments and external input are handled.',
          recommendation:
            'Prefer argument arrays, validate untrusted input, and avoid shell=True unless strictly necessary.',
          severity: 'medium',
          category: 'security',
        },
      );
    }

    if (extension === 'java') {
      patterns.push({
        regex: /\bRuntime\.getRuntime\s*\(\s*\)\s*\.exec\s*\(/,
        title: 'Potential system command execution',
        description:
          'Java Runtime.exec was detected. Review whether untrusted input can influence the executed command.',
        recommendation:
          'Validate command inputs and avoid constructing commands from untrusted strings.',
        severity: 'high',
        category: 'security',
      });
    }

    if (extension === 'go') {
      patterns.push({
        regex: /\bexec\.Command\s*\(/,
        title: 'Potential system command execution',
        description:
          'Go os/exec command execution was detected. Review how command arguments are constructed.',
        recommendation:
          'Avoid passing untrusted input directly into command arguments and validate all external data.',
        severity: 'medium',
        category: 'security',
      });
    }

    codeLines.forEach((line, index) => {
      for (const pattern of patterns) {
        if (!pattern.regex.test(line)) continue;

        this.addFinding(findings, {
          title: pattern.title,
          description: pattern.description,
          recommendation: pattern.recommendation,
          severity: pattern.severity,
          category: pattern.category,
          path,
          line: index + 1,
          evidence: line.trim().slice(0, 160),
        });
      }
    });
  }

  private detectSqlInjectionRisks(
    path: string,
    codeLines: string[],
    findings: CodeQualityFinding[],
  ) {
    const extension = path.split('.').pop()?.toLowerCase();

    // Detect common SQL execution APIs with dynamically constructed queries.
    const patterns: RegExp[] = [];

    if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'].includes(extension ?? '')) {
      patterns.push(
        /\b(?:query|execute|raw)\s*\(\s*`[^`]*\$\{/i,
        /\b(?:query|execute)\s*\(\s*['"][^'"]*['"]\s*\+/i,
        /\$queryRawUnsafe\s*\(/i,
        /\$executeRawUnsafe\s*\(/i,
      );
    }

    if (extension === 'py') {
      patterns.push(
        /\.execute\s*\(\s*f["'][^"']*\{/i,
        /\.execute\s*\(\s*["'][^"']*["']\s*%/i,
        /\.execute\s*\(\s*["'][^"']*["']\s*\.format\s*\(/i,
      );
    }

    if (extension === 'java') {
      patterns.push(
        /\.execute(?:Query|Update)?\s*\(\s*["'][^"']*["']\s*\+/i,
        /createQuery\s*\(\s*["'][^"']*["']\s*\+/i,
      );
    }

    codeLines.forEach((line, index) => {
      const matchedPattern = patterns.find((pattern) => pattern.test(line));

      if (!matchedPattern) return;

      this.addFinding(findings, {
        title: 'Potential SQL injection risk',
        description:
          'A SQL execution call appears to use dynamically constructed query text. If untrusted input reaches this query, an attacker may be able to alter its behavior.',
        recommendation:
          'Use parameterized queries or prepared statements. Avoid concatenating user-controlled values into SQL query strings.',
        severity: 'high',
        category: 'security',
        path,
        line: index + 1,
        evidence: line.trim().slice(0, 160),
      });
    });
  }

  private detectEmptyCatchBlocks(
    path: string,
    codeLines: string[],
    findings: CodeQualityFinding[],
  ) {
    for (let i = 0; i < codeLines.length; i++) {
      const match = codeLines[i].match(/\bcatch\s*(?:\([^)]*\))?\s*\{/);

      if (!match) continue;

      let depth = 0;
      let bodyHasCode = false;
      let foundEnd = false;

      for (let j = i; j < codeLines.length; j++) {
        const line = codeLines[j];

        for (let k = 0; k < line.length; k++) {
          if (line[k] === '{') {
            depth++;
          } else if (line[k] === '}') {
            depth--;

            if (depth === 0) {
              foundEnd = true;
              break;
            }
          } else if (depth > 0 && !/\s/.test(line[k])) {
            bodyHasCode = true;
          }
        }

        if (foundEnd) break;
      }

      if (foundEnd && !bodyHasCode) {
        this.addFinding(findings, {
          title: 'Empty catch block',
          description:
            'An exception is caught but no handling is performed. This can hide unexpected failures.',
          recommendation:
            'Handle the error appropriately, log useful context, or document why ignoring it is safe.',
          severity: 'medium',
          category: 'bug',
          path,
          line: i + 1,
          evidence: codeLines[i].trim().slice(0, 160),
        });
      }
    }
  }

  private detectConsoleStatements(
    path: string,
    codeLines: string[],
    findings: CodeQualityFinding[],
  ) {
    codeLines.forEach((line, index) => {
      if (!/\bconsole\.(?:log|debug|info)\s*\(/.test(line)) {
        return;
      }

      this.addFinding(findings, {
        title: 'Console statement in source code',
        description:
          'A console statement was found. Temporary debugging output may create noisy production logs or expose internal information.',
        recommendation:
          'Remove temporary debugging statements or use a structured logging system.',
        severity: 'low',
        category: 'hygiene',
        path,
        line: index + 1,
        evidence: line.trim().slice(0, 160),
      });
    });
  }

  private detectTodoComments(
    path: string,
    lines: string[],
    findings: CodeQualityFinding[],
  ) {
    lines.forEach((line, index) => {
      const isComment = /^\s*(\/\/|#|\/\*|\*|\*\/)/.test(line);

      if (!isComment || !/\b(TODO|FIXME|XXX)\b/i.test(line)) {
        return;
      }

      this.addFinding(findings, {
        title: 'Unresolved code annotation',
        description:
          'A TODO, FIXME, or XXX annotation indicates work that may still need attention.',
        recommendation:
          'Review the annotation and either resolve it or track the remaining work in an issue.',
        severity: 'low',
        category: 'hygiene',
        path,
        line: index + 1,
        evidence: line.trim().slice(0, 160),
      });
    });
  }

  private detectLongFiles(
    path: string,
    lines: string[],
    findings: CodeQualityFinding[],
  ) {
    if (lines.length <= this.MAX_FILE_LINES) return;

    this.addFinding(findings, {
      title: 'Large source file',
      description: `This file contains ${lines.length} lines, exceeding the ${this.MAX_FILE_LINES}-line maintainability guideline.`,
      recommendation:
        'Consider separating unrelated responsibilities into smaller modules or components.',
      severity: 'low',
      category: 'maintainability',
      path,
      line: 1,
      evidence: `File contains ${lines.length} lines.`,
    });
  }

  private detectLongFunctions(
    path: string,
    codeLines: string[],
    findings: CodeQualityFinding[],
  ) {
    const functionStartPattern =
      /^\s*(?:(?:export|default|async|public|private|protected|static|override)\s+)*(?:function\s+\w+|(?:const|let|var)\s+\w+\s*=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>|(?:public|private|protected|static|async)\s+\w+\s*\([^)]*\)\s*\{)/;

    let start = -1;
    let braceDepth = 0;
    let functionName = '';

    codeLines.forEach((line, index) => {
      if (start === -1) {
        const match = line.match(functionStartPattern);

        if (!match) return;

        start = index;
        functionName = line.trim().slice(0, 80);
        braceDepth = 0;
      }

      braceDepth += (line.match(/\{/g) || []).length;
      braceDepth -= (line.match(/\}/g) || []).length;

      if (start !== -1 && braceDepth <= 0 && index > start) {
        const length = index - start + 1;

        if (length > this.MAX_FUNCTION_LINES) {
          this.addFinding(findings, {
            title: 'Long function or method',
            description: `This function appears to contain ${length} lines, exceeding the ${this.MAX_FUNCTION_LINES}-line guideline.`,
            recommendation:
              'Consider extracting smaller functions with clear responsibilities.',
            severity: 'medium',
            category: 'maintainability',
            path,
            line: start + 1,
            evidence: functionName,
          });
        }

        start = -1;
        braceDepth = 0;
        functionName = '';
      }
    });
  }

  private deduplicateFindings(
    findings: CodeQualityFinding[],
  ): CodeQualityFinding[] {
    const seen = new Set<string>();

    return findings.filter((finding) => {
      if (seen.has(finding.id)) return false;

      seen.add(finding.id);
      return true;
    });
  }

  private detectUnusedImports(
    path: string,
    codeLines: string[],
    findings: CodeQualityFinding[],
  ) {
    const extension = path.split('.').pop()?.toLowerCase();

    if (!['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'].includes(extension ?? '')) {
      return;
    }

    // Join lines so multiline import declarations can be analyzed.
    const source = codeLines.join('\n');

    // Match static imports, including multiline and type-only imports.
    // Dynamic imports such as import() are excluded.
    const importPattern = /(^|\n)[ \t]*import\s+(?!\()([\s\S]*?)\s+from\s*/g;

    let match: RegExpExecArray | null;

    while ((match = importPattern.exec(source)) !== null) {
      const clause = match[2].trim();
      const declarationStart = match.index + match[1].length;
      const declarationEnd = importPattern.lastIndex;

      // Remove the declaration from the source before checking usage.
      const remainingSource =
        source.slice(0, declarationStart) +
        ' '.repeat(declarationEnd - declarationStart) +
        source.slice(declarationEnd);

      const importedNames: string[] = [];

      // Handle: import type { Foo } or import type Foo.
      const normalizedClause = clause.replace(/^type\s+/, '');

      // Handle default imports.
      const defaultMatch = normalizedClause.match(/^([a-zA-Z_$][\w$]*)/);

      if (defaultMatch) {
        importedNames.push(defaultMatch[1]);
      }

      // Handle namespace imports: import * as Utils.
      const namespaceMatch = normalizedClause.match(
        /\*\s+as\s+([a-zA-Z_$][\w$]*)/,
      );

      if (namespaceMatch) {
        importedNames.push(namespaceMatch[1]);
      }

      // Handle named imports, including aliases and inline type imports.
      const namedMatch = normalizedClause.match(/\{([^}]*)\}/);

      if (namedMatch) {
        const namedImports = namedMatch[1].split(',');

        for (const imported of namedImports) {
          const cleaned = imported.trim().replace(/^type\s+/, '');

          if (!cleaned) continue;

          // The local name is after "as", if an alias exists.
          const parts = cleaned.split(/\s+as\s+/);
          const localName = parts[parts.length - 1].trim();

          if (/^[a-zA-Z_$][\w$]*$/.test(localName)) {
            importedNames.push(localName);
          }
        }
      }

      // Calculate the original import line.
      const lineNumber = source.slice(0, declarationStart).split('\n').length;

      for (const name of new Set(importedNames)) {
        const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const usagePattern = new RegExp(`\\b${escapedName}\\b`, 'g');

        const occurrences = remainingSource.match(usagePattern)?.length ?? 0;

        if (occurrences > 0) continue;

        this.addFinding(findings, {
          title: 'Potential unused import',
          description: `The imported symbol "${name}" appears to be unused in this file.`,
          recommendation:
            'Remove the import if it is not required. Verify that it is not needed for side effects or framework-specific behavior.',
          severity: 'low',
          category: 'maintainability',
          path,
          line: lineNumber,
          evidence: `Imported symbol: ${name}`,
        });
      }
    }
  }
}
