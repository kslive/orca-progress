// Перенос P/server/system.ts: единственный модуль, который запускает программы и меняет файлы.
// The only module in Progress that starts programs or changes files. The lint
// config allows node:child_process and the fs functions that change files here
// and in tests, nowhere else, so each new call gets these defaults.
//
// A program starts in LAUNCH_FOLDER unless the caller names a folder it has a
// reason for. Windows looks for a program in the folder it starts in before
// PATH, and a relative PATH entry resolves against that folder, so a bare name
// started in a worktree could run a program the repo committed.
//
// A file change names a folder the caller trusts (the plugin's state folder, a
// folder in the user's home, a worktree's real path) and a relative name
// inside it. The name can't climb out with `..`, and no folder between the two
// may be a link, which a cloned repo could commit to lead the change elsewhere.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFile, chmod, type FileHandle, lstat, mkdir, mkdtemp, open, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, sep } from "node:path";
import { promisify } from "node:util";

export const LAUNCH_FOLDER = dirname(process.execPath);

export type RunOptions = { cwd?: string; timeout?: number };

export function runProgram(program: string, args: readonly string[], { cwd = LAUNCH_FOLDER, ...options }: RunOptions = {}) {
  return promisify(execFile)(program, args, { ...options, cwd, encoding: "utf8" });
}

export function openToRead(path: string): Promise<FileHandle> {
  return open(path, "r");
}

// Several screenshots can enter the panel at once. Decode one at a time on the
// Mac that owns them. Keep the original untouched and remove the private copy.
let thumbnailQueue = Promise.resolve();
export function imageThumbnail(path: string, limit: number): Promise<Buffer | null> {
  if (process.platform !== "darwin" || !isAbsolute(path)) return Promise.resolve(null);
  const task = thumbnailQueue.then(async () => {
    const dir = await mkdtemp(join(tmpdir(), "orca-progress-preview-"));
    try {
      const out = join(dir, "preview.jpg");
      for (const [pixels, quality] of [["1600", "82"], ["900", "70"]]) {
        await runProgram("/usr/bin/sips", [
          "-Z", pixels, "-s", "format", "jpeg", "-s", "formatOptions", quality, path, "--out", out
        ], { timeout: 5000 });
        const bytes = await readFile(out);
        if (bytes.length <= limit && bytes[0] === 0xff && bytes[1] === 0xd8) return bytes;
      }
      return null;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }).catch(() => null);
  thumbnailQueue = task.then(() => {});
  return task;
}

function stepsOf(folder: string, name: string): string[] {
  if (isAbsolute(name) || name.split(/[\\/]/).includes("..")) throw new Error(`${name} is not a name inside ${folder}.`);
  return name.split(sep);
}

async function placeIn(folder: string, name: string): Promise<string> {
  const steps = stepsOf(folder, name);
  let step = folder;
  for (const part of steps.slice(0, -1)) {
    step = join(step, part);
    if ((await lstat(step).catch(() => null))?.isSymbolicLink()) throw new Error(`${step} is a link, so nothing was written through it.`);
  }
  return join(folder, name);
}

// `atomic` writes beside the file, then renames over it: readers see the old
// file or the new one, never half of one, and a link at the file is replaced
// instead of written through.
export async function writeFileIn(
  folder: string,
  name: string,
  text: string | Uint8Array,
  { atomic = false, executable = false, mode }: { atomic?: boolean; executable?: boolean; mode?: number } = {},
): Promise<void> {
  const path = await placeIn(folder, name);
  await mkdir(dirname(path), { recursive: true });
  if (!atomic) {
    await writeFile(path, text, { mode });
  } else {
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, text, { mode });
      await rename(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  if (executable) await chmod(path, 0o755);
}

export async function appendFileIn(folder: string, name: string, text: string): Promise<void> {
  await appendFile(await placeIn(folder, name), text);
}

// The trusted folder itself, with any missing parents.
export async function makeFolder(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true });
}

// Fails with EEXIST when the folder is already there, so only one caller makes it.
export async function createFolderIn(folder: string, name: string): Promise<void> {
  await mkdir(await placeIn(folder, name));
}

// Makes each missing folder of `name` one at a time. Null when any of them is
// a link or a file.
export async function makeFoldersIn(folder: string, name: string): Promise<string | null> {
  let directory = folder;
  for (const part of stepsOf(folder, name)) {
    directory = join(directory, part);
    const info = await lstat(directory).catch(() => null);
    if (!info) await mkdir(directory);
    else if (!info.isDirectory()) return null;
  }
  return directory;
}

export async function removeIn(folder: string, name: string, { recursive = false } = {}): Promise<void> {
  await rm(await placeIn(folder, name), { recursive, force: true });
}

export async function removeLinkIn(folder: string, name: string): Promise<void> {
  await unlink(await placeIn(folder, name));
}
