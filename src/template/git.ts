import { simpleGit } from 'simple-git';

/** Honor caller-provided Git configuration isolation without allowing all GIT_ variables. */
export function templateGit(baseDir?: string) {
  const allowEnvironment = Object.keys(process.env).filter(key =>
    /^(GIT_CONFIG_(?:GLOBAL|SYSTEM|NOSYSTEM|COUNT|KEY_\d+|VALUE_\d+)|GIT_TERMINAL_PROMPT)$/.test(key));
  return simpleGit({ ...(baseDir ? { baseDir } : {}), allowEnvironment });
}
