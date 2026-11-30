import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";

/**
 * Compares a `realpathSync` result with a path that may not be canonical in form. On win32 the
 * candidate can carry forward slashes (ts-morph) or a different case, so it is resolved and
 * compared case-insensitively; a path that really goes through a link still differs.
 */
export function isSameFilePath(
  canonicalPath: string,
  candidatePath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== "win32") return canonicalPath === candidatePath;
  return canonicalPath.toLowerCase() === path.win32.resolve(candidatePath).toLowerCase();
}

export function assertSafeOperationFile(
  projectRoot: string,
  absolutePath: string,
  displayPath: string,
): void {
  const fileStat = lstatSync(absolutePath);
  if (fileStat.isSymbolicLink()) {
    throw new Error(`Operation target must not be a symbolic link: ${displayPath}`);
  }
  if (!fileStat.isFile()) {
    throw new Error(`Operation target is not a regular file: ${displayPath}`);
  }
  const canonicalPath = realpathSync(absolutePath);
  if (!isSameFilePath(canonicalPath, absolutePath)) {
    throw new Error(`Operation target traverses a symbolic link: ${displayPath}`);
  }
  if (process.platform !== "win32" && fileStat.nlink !== 1) {
    throw new Error(`Operation target must have exactly one hard link: ${displayPath}`);
  }
  const uid = process.getuid?.();
  if (uid !== undefined && fileStat.uid !== uid) {
    throw new Error(`Operation target is not owned by the current user: ${displayPath}`);
  }
  const relative = path.relative(projectRoot, canonicalPath);
  if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`)) {
    throw new Error(`Operation target escapes the project root: ${displayPath}`);
  }
}
