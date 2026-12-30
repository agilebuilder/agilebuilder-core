import { copyFile, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep, delimiter, win32, posix } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import ejs from 'ejs';
import { minimatch } from 'minimatch';
import { templateGit } from './git.js';
import { AppError } from '../errors/app-error.js';
import { t } from '../i18n/index.js';
import { loadTemplateConfig } from './config.js';
import {
  applyQuestionDefaults,
  promptForMissingVariables,
  validateRequiredQuestions,
} from './variables.js';
import type { TemplateConfig } from './config.js';

export interface GenerateFromGitOptions {
  gitUrl: string;
  branch?: string;
  subdir?: string;
  targetDir: string;
  variables?: Record<string, unknown>;
  templateConfig?: TemplateConfig;
  overwrite?: boolean;
  keepGit?: boolean;
  allowHooks?: boolean;
  interactive?: boolean;
}

export interface GenerateResult {
  success: true;
  targetDir: string;
  filesWritten: string[];
  filesSkipped: string[];
  variables: Record<string, unknown>;
  configFile?: string;
  templateCommit?: string;
  warnings?: string[];
  hooksSkipped?: string[];
  hooksExecuted?: string[];
  hooksFailed?: string[];
}

function createHelpers(): Record<string, (value: string) => string> {
  return {
    camelCase: (value) => value.replace(/[-_\s]+(.)?/g, (_, char: string | undefined) => char ? char.toUpperCase() : '').replace(/^./, (char) => char.toLowerCase()),
    pascalCase: (value) => value.replace(/[-_\s]+(.)?/g, (_, char: string | undefined) => char ? char.toUpperCase() : '').replace(/^./, (char) => char.toUpperCase()),
    kebabCase: (value) => value.replace(/([a-z])([A-Z])/g, '$1-$2').replace(/[\s_]+/g, '-').toLowerCase(),
    snakeCase: (value) => value.replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[\s-]+/g, '_').toLowerCase(),
    uppercase: (value) => value.toUpperCase(),
    lowercase: (value) => value.toLowerCase(),
  };
}

function isBinaryBuffer(buffer: Buffer): boolean {
  const length = Math.min(buffer.length, 8000);
  for (let i = 0; i < length; i++) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}

function shouldCompile(filePath: string, config: TemplateConfig): boolean {
  if (!config.variables.enabled) {
    return false;
  }
  const patterns = config.variables.filePatterns.patterns.length > 0
    ? config.variables.filePatterns.patterns
    : ['**/*'];
  const normalized = filePath.replace(/\\/g, '/');
  switch (config.variables.filePatterns.mode) {
    case 'include':
      return patterns.some((pattern) => minimatch(normalized, pattern, { dot: true }));
    case 'exclude':
      return !patterns.some((pattern) => minimatch(normalized, pattern, { dot: true }));
    case 'all':
    default:
      return true;
  }
}

function renderTemplate(value: string, variables: Record<string, unknown>, delimiter: string): string {
  try {
    return ejs.render(value, {
      ...variables,
      helpers: createHelpers(),
      ...createHelpers(),
    }, { delimiter });
  } catch (error) {
    if (error instanceof ReferenceError) {
      const match = error.message.match(/(\w+) is not defined/);
      const name = match?.[1];
      throw new AppError({
        code: 'TEMPLATE_VARS_MISSING',
        message: name
          ? `Missing required template variable: ${name}`
          : 'Missing required template variables.',
        suggestion: 'Pass values with --vars or --var key=value, or use --interactive to enter them interactively.',
        category: 'validation',
      });
    }
    throw error;
  }
}

function renderPathTemplate(value: string, variables: Record<string, unknown>, delimiter: string): string {
  const braceRendered = value.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => {
    const parts = key.split('.');
    let cursor: unknown = variables;
    for (const part of parts) {
      if (!cursor || typeof cursor !== 'object') {
        return '';
      }
      cursor = (cursor as Record<string, unknown>)[part];
    }
    return cursor === undefined || cursor === null ? '' : String(cursor);
  });

  return braceRendered.includes('<')
    ? renderTemplate(braceRendered, variables, delimiter)
    : braceRendered;
}

function assertSafeRenderedPath(value: string): void {
  // Treat both separator conventions as paths even when running on the other OS.
  const segments = value.replace(/\\/g, '/').split('/');
  if (!value || value.includes('\0') || posix.isAbsolute(value) || win32.isAbsolute(value) ||
      /^[a-zA-Z]:/.test(value) || segments.some(segment => segment === '..')) {
    throw new AppError({
      code: 'TEMPLATE_PATH_UNSAFE',
      message: `Rendered template path is unsafe: ${value}`,
      suggestion: 'Use a relative path without parent-directory segments.',
      category: 'validation',
    });
  }
}

async function assertNoTargetSymlinks(targetDir: string, relPath: string): Promise<void> {
  let current = resolve(targetDir);
  for (const part of ['', ...relPath.split(/[\\/]+/)]) {
    if (part) current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        throw new AppError({ code: 'TEMPLATE_PATH_UNSAFE', message: `Template target contains a symbolic link: ${current}`, category: 'validation' });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
  }
}

function isUnsafeTarget(resolved: string): boolean {
  const lower = resolved.toLowerCase();
  const forbiddenExact = new Set([
    resolve('/').toLowerCase(),
    'C:\\',
    'C:\\Windows',
    'C:\\Program Files',
    'C:\\Program Files (x86)',
    'C:\\Program Files\\Git',
  ]);
  if (forbiddenExact.has(lower)) {
    return true;
  }
  const forbiddenPrefixes = [
    'C:\\Windows',
    'C:\\Program Files',
    'C:\\Program Files (x86)',
    'C:\\Program Files\\Git',
  ];
  for (const prefix of forbiddenPrefixes) {
    if (lower === prefix.toLowerCase() || lower.startsWith(prefix.toLowerCase() + '\\')) {
      return true;
    }
  }
  // Drive roots (e.g., C:\) and Unix root
  if (/^[a-z]:\\$/.test(lower) || lower === '/' || lower === '//') {
    return true;
  }
  return false;
}

function assertSafeTarget(targetDir: string): void {
  const resolved = resolve(targetDir);
  if (isUnsafeTarget(resolved)) {
    throw new AppError({
      code: 'UNSAFE_TARGET_DIR',
      message: `Refusing to write to unsafe target directory: ${resolved}`,
      category: 'validation',
    });
  }
}

async function assertTargetWritable(targetDir: string, overwrite: boolean | undefined): Promise<void> {
  assertSafeTarget(targetDir);
  if (!existsSync(targetDir)) {
    return;
  }
  const stat = statSync(targetDir);
  if (!stat.isDirectory()) {
    throw new AppError({
      code: 'TARGET_NOT_WRITABLE',
      message: `Target path is not a directory: ${targetDir}`,
      category: 'validation',
    });
  }
  const entries = await readdir(targetDir);
  if (entries.length > 0 && !overwrite) {
    throw new AppError({
      code: 'TARGET_NOT_EMPTY',
      message: `Target directory is not empty: ${targetDir}`,
      suggestion: 'Use --overwrite to allow writing into a non-empty directory.',
      category: 'validation',
    });
  }
}

export function resolveTemplateRoot(tempDir: string, subdir?: string): string {
  const normalizedTemp = resolve(tempDir);
  const rootDir = resolve(normalizedTemp, subdir || '.');
  // Ensure the resolved root stays inside the temp clone directory.
  if (!rootDir.startsWith(normalizedTemp + sep) && rootDir !== normalizedTemp) {
    throw new AppError({
      code: 'TEMPLATE_SUBDIR_UNSAFE',
      message: t('create.subdirUnsafe', { subdir: subdir || '' }),
      suggestion: 'Use a subdirectory path that stays within the template repository.',
      category: 'validation',
    });
  }
  return rootDir;
}

async function resolveHeadCommit(dir: string): Promise<string | undefined> {
  try {
    const hash = (await templateGit(dir).revparse(['HEAD'])).trim();
    return hash || undefined;
  } catch {
    return undefined;
  }
}

function assertSafeSubdir(rootDir: string, subdir?: string): void {
  if (!subdir) {
    return;
  }
  if (subdir.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(subdir)) {
    throw new AppError({
      code: 'TEMPLATE_SUBDIR_UNSAFE',
      message: t('create.subdirUnsafe', { subdir }),
      suggestion: 'Use a relative subdirectory path that stays within the template repository.',
      category: 'validation',
    });
  }
  const normalized = subdir.replace(/\\/g, '/');
  if (normalized.split('/').some((segment) => segment === '..')) {
    throw new AppError({
      code: 'TEMPLATE_SUBDIR_UNSAFE',
      message: t('create.subdirUnsafe', { subdir }),
      suggestion: 'Use a subdirectory path that stays within the template repository.',
      category: 'validation',
    });
  }
  const resolved = resolve(rootDir, subdir);
  const normalizedRoot = resolve(rootDir);
  if (resolved !== normalizedRoot && !resolved.startsWith(normalizedRoot + sep)) {
    throw new AppError({
      code: 'TEMPLATE_SUBDIR_UNSAFE',
      message: t('create.subdirUnsafe', { subdir }),
      suggestion: 'Use a subdirectory path that stays within the template repository.',
      category: 'validation',
    });
  }
}

async function walkFiles(rootDir: string): Promise<string[]> {
  const result: string[] = [];
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        result.push(fullPath);
      }
    }
  }
  await walk(rootDir);
  return result;
}

async function copyTemplateFiles(input: {
  sourceDir: string;
  targetDir: string;
  config: TemplateConfig;
  variables: Record<string, unknown>;
  keepGit?: boolean;
}): Promise<{ filesWritten: string[]; filesSkipped: string[] }> {
  // Opt in per question. Content interpolation keeps the original dotted value.
  const pathVariables = { ...input.variables };
  if (input.config.variables.enabled) {
    for (const { name, pathFormat } of input.config.variables.inquirerQuestions) {
      if (pathFormat !== 'dotted') continue;
      const value = input.variables[name];
      if (typeof value !== 'string' || !value.split('.').every(part => /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(part))) {
        throw new AppError({
          code: 'TEMPLATE_INVALID_DOTTED_PATH',
          message: `Expected dot-separated identifiers for ${name}, for example org.example.billing.`,
          category: 'validation',
        });
      }
      pathVariables[name] = value.replaceAll('.', '/');
    }
  }
  const files = await walkFiles(input.sourceDir);
  const filesWritten: string[] = [];
  const filesSkipped: string[] = [];

  for (const sourceFile of files) {
    const relPath = relative(input.sourceDir, sourceFile).replace(/\\/g, '/');
    if (!input.keepGit && (relPath === '.git' || relPath.startsWith('.git/'))) {
      filesSkipped.push(relPath);
      continue;
    }
    if (relPath === '.agilebuilder.config.yaml' || relPath === '.agilebuilder.config.json') {
      filesSkipped.push(relPath);
      continue;
    }

    const shouldRender = shouldCompile(relPath, input.config);
    const delimiter = input.config.variables.delimiter;
    const renderedRelPath = input.config.variables.enabled
      ? renderPathTemplate(relPath, pathVariables, delimiter)
      : relPath;
    assertSafeRenderedPath(renderedRelPath);
    const targetFile = join(input.targetDir, renderedRelPath);
    await mkdir(dirname(targetFile), { recursive: true });

    const content = await readFile(sourceFile);
    if (!shouldRender || isBinaryBuffer(content)) {
      await writeFile(targetFile, content);
    } else {
      const rendered = renderTemplate(content.toString('utf8'), input.variables, delimiter);
      await writeFile(targetFile, rendered, 'utf8');
    }
    filesWritten.push(renderedRelPath);
  }

  return { filesWritten, filesSkipped };
}

const DEFAULT_HOOK_TIMEOUT_MS = 5 * 60 * 1000;

function windowsGitBash(env: NodeJS.ProcessEnv): string {
  // Windows' System32 bash is WSL and may not have the host's Node/tools.
  // Locate the shell beside the Git installation already available on PATH.
  for (const directory of (env.PATH || env.Path || '').split(delimiter)) {
    const path = directory.replace(/^"|"$/g, '');
    if (!path || !existsSync(join(path, 'git.exe'))) continue;
    for (const candidate of [join(path, 'bash.exe'), join(dirname(path), 'bin', 'bash.exe')]) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return 'bash';
}

async function runShell(
  script: string,
  cwd: string,
  env?: Record<string, string>,
  timeoutMs: number = DEFAULT_HOOK_TIMEOUT_MS,
): Promise<void> {
  const mergedEnv = { ...process.env, ...env };

  await new Promise<void>((resolvePromise, reject) => {
    let tryBashOnWindows = process.platform === 'win32';
    let child: ReturnType<typeof spawn>;
    let stdout = '';
    let stderr = '';
    let timeout: NodeJS.Timeout | undefined;

    const startProcess = (): void => {
      if (tryBashOnWindows) {
        child = spawn(windowsGitBash(mergedEnv), ['-c', script], { cwd, stdio: 'pipe', env: mergedEnv });
      } else {
        child = spawn(script, { cwd, shell: true, stdio: 'pipe', env: mergedEnv });
      }

      child.stdout?.on('data', (chunk) => {
        process.stdout.write(chunk);
        stdout += chunk;
      });
      child.stderr?.on('data', (chunk) => {
        process.stderr.write(chunk);
        stderr += chunk;
      });

      timeout = setTimeout(() => {
        child.kill('SIGTERM');
        // Give the process a short grace period, then force kill.
        setTimeout(() => {
          if (!child.killed) {
            child.kill('SIGKILL');
          }
        }, 5000).unref();
        reject(new AppError({
          code: 'HOOK_TIMEOUT',
          message: t('hook.timeout', { timeout: Math.round(timeoutMs / 1000) }),
          category: 'system',
        }));
      }, timeoutMs);

      child.once('error', (err) => {
        if (timeout) clearTimeout(timeout);
        const errno = (err as NodeJS.ErrnoException).code;
        if (tryBashOnWindows && errno === 'ENOENT') {
          // Git Bash is not available; fall back to the system default shell.
          tryBashOnWindows = false;
          startProcess();
          return;
        }
        reject(err);
      });

      child.once('exit', (code) => {
        if (timeout) clearTimeout(timeout);
        if (code === 0) {
          resolvePromise();
        } else {
          const output = (stderr || stdout).trim();
          reject(new Error(`Hook exited with code ${code ?? 'unknown'}.${output ? `\n${output}` : ''}`));
        }
      });
    };

    startProcess();
  });
}

async function executeHookStage(input: {
  config: TemplateConfig;
  targetDir: string;
  allowHooks?: boolean;
  stage: string;
}): Promise<{ hooksSkipped: string[]; hooksExecuted: string[]; hooksFailed: string[]; warnings: string[] }> {
  const hooksSkipped: string[] = [];
  const hooksExecuted: string[] = [];
  const hooksFailed: string[] = [];
  const warnings: string[] = [];
  const afterWrite = input.config.hooks[input.stage];
  if (!afterWrite) {
    return { hooksSkipped, hooksExecuted, hooksFailed, warnings };
  }

  if (!input.allowHooks) {
    hooksSkipped.push(input.stage);
    return { hooksSkipped, hooksExecuted, hooksFailed, warnings };
  }

  if (afterWrite.scriptType !== 'shell') {
    throw new AppError({
      code: 'HOOK_TYPE_UNSUPPORTED',
      message: `Unsupported hook script type: ${afterWrite.scriptType}`,
      category: 'validation',
    });
  }

  try {
    await runShell(afterWrite.script, input.targetDir, afterWrite.env);
    hooksExecuted.push(input.stage);
  } catch (error) {
    if (afterWrite.errorHandling === 'continue' || afterWrite.errorHandling === 'warn') {
      hooksFailed.push(input.stage);
      warnings.push(`Hook ${input.stage} failed (${afterWrite.errorHandling}); generation continued. Files already written by hooks or generation are not rolled back.`);
      return { hooksSkipped, hooksExecuted, hooksFailed, warnings };
    }
    throw new AppError({
      code: 'HOOK_FAILED',
      message: `Hook ${input.stage} failed: ${error instanceof Error ? error.message : String(error)}`,
      category: 'system',
    });
  }

  return { hooksSkipped, hooksExecuted, hooksFailed, warnings };
}

export class TemplateEngine {
  constructor(private readonly promptVariables = promptForMissingVariables) {}

  async generateFromGit(options: GenerateFromGitOptions): Promise<GenerateResult> {
    const tempDir = join(tmpdir(), `agilebuilder-core1-${randomUUID()}`);
    const renderDir = `${tempDir}-rendered`;
    const repoDir = join(tempDir, 'repository');
    const warnings: string[] = [];
    const hooksSkipped: string[] = [];
    const hooksExecuted: string[] = [];
    const hooksFailed: string[] = [];
    const runStage = async (stage: string, config: TemplateConfig, cwd: string) => {
      const result = await executeHookStage({ stage, config, targetDir: cwd, allowHooks: options.allowHooks });
      hooksSkipped.push(...result.hooksSkipped);
      hooksExecuted.push(...result.hooksExecuted);
      hooksFailed.push(...result.hooksFailed);
      warnings.push(...result.warnings);
    };
    assertSafeTarget(options.targetDir);
    await assertTargetWritable(options.targetDir, options.overwrite);

    try {
      await mkdir(tempDir, { recursive: true });
      if (options.templateConfig) await runStage('before_fetch', options.templateConfig, tempDir);
      const git = templateGit();
      const cloneArgs = ['--depth', '1'];
      if (options.branch) {
        cloneArgs.push('--branch', options.branch);
      }
      await git.clone(options.gitUrl, repoDir, cloneArgs);
      const templateCommit = await resolveHeadCommit(repoDir);

      const rootDir = resolveTemplateRoot(repoDir, options.subdir);
      const loaded = options.templateConfig
        ? { config: options.templateConfig, fileName: undefined }
        : await loadTemplateConfig(rootDir);
      if (!options.templateConfig && !loaded.fileName) {
        warnings.push('No AgileBuilder template config file found; continuing with default config.');
      }
      if (!options.templateConfig && loaded.config.hooks.before_fetch) {
        if (options.allowHooks) throw new AppError({ code: 'HOOK_STAGE_UNAVAILABLE',
          message: 'before_fetch requires workspace configuration available before cloning; repository configuration is discovered after fetching.',
          suggestion: 'Move before_fetch to the cloud workspace configuration or use after_fetch.', category: 'validation' });
        hooksSkipped.push('before_fetch');
      }
      for (const stage of Object.keys(loaded.config.hooks)) {
        if (loaded.config.hooks[stage] && !['before_fetch', 'after_fetch', 'after_form', 'after_compile', 'after_write'].includes(stage)) {
          hooksSkipped.push(stage);
          warnings.push(`Hook ${stage} was not executed: unsupported lifecycle stage.`);
        }
      }
      await runStage('after_fetch', loaded.config, rootDir);
      const sourceSubdir = loaded.config.source?.subdir;
      assertSafeSubdir(rootDir, sourceSubdir);
      const sourceDir = sourceSubdir ? resolve(rootDir, sourceSubdir) : rootDir;
      let variables = applyQuestionDefaults(
        loaded.config.variables.inquirerQuestions,
        options.variables || {},
      );
      if (options.interactive && loaded.config.variables.enabled) {
        variables = await this.promptVariables(
          loaded.config.variables.inquirerQuestions,
          variables,
        );
      }
      validateRequiredQuestions(loaded.config.variables.inquirerQuestions, variables);
      await runStage('after_form', loaded.config, sourceDir);

      const { filesSkipped } = await copyTemplateFiles({
        sourceDir,
        targetDir: renderDir,
        config: loaded.config,
        variables,
        keepGit: options.keepGit,
      });
      await mkdir(renderDir, { recursive: true });
      await runStage('after_compile', loaded.config, renderDir);
      const filesWritten = (await walkFiles(renderDir)).map(file => relative(renderDir, file).replace(/\\/g, '/'));
      // Preflight the whole output set before overwriting any existing file.
      for (const file of filesWritten) await assertNoTargetSymlinks(options.targetDir, file);
      await mkdir(options.targetDir, { recursive: true });
      for (const file of filesWritten) {
        await assertNoTargetSymlinks(options.targetDir, file);
        const targetFile = join(options.targetDir, file);
        await mkdir(dirname(targetFile), { recursive: true });
        await copyFile(join(renderDir, file), targetFile);
      }
      await runStage('after_write', loaded.config, options.targetDir);

      return {
        success: true,
        targetDir: options.targetDir,
        filesWritten,
        filesSkipped,
        variables,
        configFile: loaded.fileName,
        templateCommit,
        warnings,
        hooksSkipped,
        hooksExecuted,
        hooksFailed,
      };
    } finally {
      await rm(tempDir, { recursive: true, force: true });
      await rm(renderDir, { recursive: true, force: true });
    }
  }
}
