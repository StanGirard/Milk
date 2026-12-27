import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync,
  readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from "node:path";
import { MAX_FILE_BYTES } from "../../core/src/index.js";
import { fail } from "./errors.js";

export function inspect(file: string) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) fail("UNSAFE_PATH", "Symbolic links are not supported: " + file + ". Replace it with a regular file or directory.");
  return stat;
}

// Only for user-selected roots (the Milk config directory or a fresh
// checkout). Resolve the existing part of their absolute parent once.
// Keep the root itself, missing components and all descendants subject to
// the regular no-link checks. Relative paths stay anchored at the project.
export function localRoot(path: string) {
  if (!isAbsolute(path)) return resolve(path);
  const absolute = resolve(path);
  let parent = dirname(absolute);
  const suffix = [basename(absolute)];
  while (parent !== dirname(parent) && !lstatSync(parent, { throwIfNoEntry: false })) {
    suffix.unshift(basename(parent));
    parent = dirname(parent);
  }
  return join(realpathSync(parent), ...suffix);
}

// Check every ancestor, including for paths supplied directly by a manifest.
export function directory(path: string, create = false) {
  const absolute = resolve(path);
  let current = parse(absolute).root;
  for (const name of absolute.slice(current.length).split(sep).filter(Boolean)) {
    current = join(current, name);
    const stat = inspect(current);
    if (!stat && create) mkdirSync(current, { mode: 0o700 });
    else if (!stat) return false;
    else if (!stat.isDirectory()) fail("UNSAFE_PATH", "Expected a directory: " + current);
  }
  return true;
}

export function read(file: string): Buffer {
  if (!directory(dirname(file)) || !inspect(file)?.isFile()) {
    fail("MISSING_FILE", "Missing required file: " + file + ". Create it or correct the path that names it.");
  }
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) fail("UNSAFE_PATH", "Expected a regular file without hard links: " + file + ". Copy its contents to a new file.");
    if (stat.size > MAX_FILE_BYTES) fail("LIMIT", "File exceeds 5 MiB: " + file + " (" + (stat.size / 1048576).toFixed(1) + " MiB). Compress or split it, or keep it out of the project.");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function save(file: string, data: string | Buffer, replace = false) {
  directory(dirname(file), true);
  const stat = inspect(file);
  if (stat && (!replace || !stat.isFile())) fail("EXISTS", "Refusing to overwrite " + file);
  const target = replace ? join(dirname(file), ".milk-" + randomUUID()) : file;
  writeFileSync(target, data, { flag: "wx", mode: 0o600 });
  if (replace) {
    try {
      renameSync(target, file);
    } finally {
      if (inspect(target)) unlinkSync(target);
    }
  }
}

export function jsonFile(file: string): unknown {
  try {
    return JSON.parse(read(file).toString());
  } catch (error) {
    if (error instanceof SyntaxError) fail("INVALID_JSON", "Invalid JSON in " + file + ".");
    throw error;
  }
}

export function optional(file: string) {
  return directory(dirname(file)) && !!inspect(file);
}

// Respect an existing root ignore file. A nested rule also protects local
// state in projects that already customize their ignore patterns.
export function protectState(root: string) {
  const ignore = join(root, ".gitignore");
  const local = join(root, ".milk", ".gitignore");
  if (!optional(ignore)) save(ignore, ".milk/\n.env\n.env.*\nnode_modules/\n");
  else if (!optional(local)) save(local, "*\n");
}
