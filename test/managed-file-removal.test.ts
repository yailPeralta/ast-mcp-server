import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  captureManagedFileSnapshot,
  removeManagedDirectoryIfEmpty,
  removeManagedFile,
} from "../src/services/managed-file.js";

const temporaryDirectories: string[] = [];
afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((item) => rm(item, { recursive: true, force: true })),
  );
});

async function root(): Promise<string> {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "ast-managed-removal-")));
  temporaryDirectories.push(directory);
  return directory;
}

describe.runIf(process.platform === "linux")("managed file removal", () => {
  it("removes the file its snapshot authenticates", async () => {
    const file = path.join(await root(), "a.md");
    await writeFile(file, "managed\n");

    await removeManagedFile({ path: file, snapshot: await captureManagedFileSnapshot(file) });

    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses a file that changed after its snapshot and keeps it", async () => {
    const file = path.join(await root(), "a.md");
    await writeFile(file, "managed\n");
    const snapshot = await captureManagedFileSnapshot(file);
    await writeFile(file, "edited\n");

    await expect(removeManagedFile({ path: file, snapshot })).rejects.toThrow(/changed/);
    expect(await readFile(file, "utf8")).toBe("edited\n");
  });

  it("refuses a snapshot of a missing file", async () => {
    const file = path.join(await root(), "a.md");

    await expect(
      removeManagedFile({ path: file, snapshot: await captureManagedFileSnapshot(file) }),
    ).rejects.toThrow(/missing/);
  });

  it("removes an empty directory and keeps a non-empty one", async () => {
    const base = await root();
    const empty = path.join(base, "empty");
    const full = path.join(base, "full");
    await mkdir(empty);
    await mkdir(full);
    await writeFile(path.join(full, "keep"), "");

    expect(await removeManagedDirectoryIfEmpty(empty)).toBe("removed");
    expect(await removeManagedDirectoryIfEmpty(full)).toBe("not_empty");
    expect(await removeManagedDirectoryIfEmpty(path.join(base, "absent"))).toBe("missing");
    await expect(stat(empty)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await stat(full)).isDirectory()).toBe(true);
  });

  it("never removes through a symbolic link", async () => {
    const base = await root();
    await mkdir(path.join(base, "target"));
    await symlink(path.join(base, "target"), path.join(base, "link"));

    await expect(removeManagedDirectoryIfEmpty(path.join(base, "link"))).rejects.toThrow(
      /not a directory/,
    );
    expect((await stat(path.join(base, "target"))).isDirectory()).toBe(true);
  });
});
