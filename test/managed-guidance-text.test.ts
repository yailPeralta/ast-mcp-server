import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyManagedGuidancePlan,
  planManagedGuidance,
  readManagedGuidanceText,
} from "../src/services/managed-guidance.js";

const directories: string[] = [];
const bundledGuidancePath = path.resolve(
  process.cwd(),
  "skills",
  "structural-code-editing",
  "guidance.md",
);

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "managed-guidance-text-"));
  directories.push(directory);
  return directory;
}

async function managedBlockContent(sourceGuidancePath: string, version: string): Promise<Buffer> {
  const root = await temporaryDirectory();
  const claudeRoot = path.join(root, "claude");
  const plan = await planManagedGuidance({
    agents: ["claude"],
    sourceGuidancePath,
    environment: { CLAUDE_CONFIG_DIR: claudeRoot },
    homeDirectory: root,
  });
  await applyManagedGuidancePlan(plan);
  const written = await readFile(path.join(claudeRoot, "CLAUDE.md"));
  const begin = Buffer.from(
    `<!-- ast-tool:structural-code-editing guidance ${version} begin -->\n`,
    "utf8",
  );
  const end = Buffer.from(`\n<!-- ast-tool:structural-code-editing guidance ${version} end -->`);
  const start = written.indexOf(begin);
  const stop = written.indexOf(end);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(stop).toBeGreaterThan(start);
  return written.subarray(start + begin.length, stop);
}

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("managed guidance text surface", () => {
  it("returns the bundled guidance bytes that setup writes inside its managed block", async () => {
    const guidance = await readManagedGuidanceText(bundledGuidancePath);

    expect(guidance.version).toBe("v1");
    expect(guidance.text.length).toBeGreaterThan(0);
    const written = await managedBlockContent(bundledGuidancePath, guidance.version);
    expect(Buffer.from(guidance.text, "utf8").equals(written)).toBe(true);
  });

  it("applies the same normalization setup applies to the source text", async () => {
    const root = await temporaryDirectory();
    const source = path.join(root, "guidance.md");
    await writeFile(source, "﻿First line\r\nSecond line\rThird line\n\n\n");

    const guidance = await readManagedGuidanceText(source);

    expect(guidance.text).toBe("First line\nSecond line\nThird line");
    const written = await managedBlockContent(source, guidance.version);
    expect(Buffer.from(guidance.text, "utf8").equals(written)).toBe(true);
  });

  it("rejects empty or marker-bearing guidance like setup does", async () => {
    const root = await temporaryDirectory();
    const empty = path.join(root, "empty.md");
    const marked = path.join(root, "marked.md");
    await writeFile(empty, " \n");
    await writeFile(marked, "<!-- ast-tool:structural-code-editing guidance v1 begin -->\n");

    await expect(readManagedGuidanceText(empty)).rejects.toThrow(/non-empty and marker-free/);
    await expect(readManagedGuidanceText(marked)).rejects.toThrow(/non-empty and marker-free/);
    await expect(readManagedGuidanceText(path.join(root, "missing.md"))).rejects.toThrow(
      /Bundled guidance is missing/,
    );
  });
});
