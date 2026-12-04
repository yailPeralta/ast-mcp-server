import { mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  isSupportedVersion,
  isUnderAncestorNodeModules,
  isWithin,
  rangeVerdict,
  resolveFrom,
} from "../src/services/angular-package-resolution.js";
import { ANGULAR_FIXTURE_ROOT, createAngularFixture } from "./helpers/angular-fixture.js";
import { createProjectFixture } from "./helpers/project-fixture.js";

describe("isWithin and isUnderAncestorNodeModules", () => {
  it("accepts descendants and rejects the parent, siblings and escapes", () => {
    expect(isWithin("/a/b", "/a/b/c")).toBe(true);
    expect(isWithin("/a/b", "/a/bc")).toBe(false);
    expect(isWithin("/a/b", "/a")).toBe(false);
  });

  it("accepts only node_modules owned by the project or an ancestor", () => {
    expect(isUnderAncestorNodeModules("/repo/node_modules/@angular/core", "/repo/app")).toBe(true);
    expect(isUnderAncestorNodeModules("/other/node_modules/@angular/core", "/repo/app")).toBe(
      false,
    );
    expect(isUnderAncestorNodeModules("/repo/app/vendor/@angular/core", "/repo/app")).toBe(false);
  });
});

describe("isSupportedVersion", () => {
  it.each(["18.0.0", "18.2.14", "20.3.34", "22.2.4", "21.0.0-rc.1", "22.0.0+build.5"])(
    "accepts %s",
    (version) => {
      expect(isSupportedVersion(version)).toBe(true);
    },
  );

  it.each(["17.3.12", "23.0.0", "18.0.0-next.1", "18", "x.y.z", "", undefined, 21])(
    "rejects %s",
    (version) => {
      expect(isSupportedVersion(version)).toBe(false);
    },
  );
});

describe("resolveFrom", () => {
  it("resolves an installed package and returns undefined for a missing one", async () => {
    const fixture = await createProjectFixture(
      { "tsconfig.json": "{}" },
      { parentDir: ANGULAR_FIXTURE_ROOT },
    );
    try {
      const root = await realpath(fixture.root);
      const pkg = path.join(root, "node_modules", "left-pad");
      await mkdir(pkg, { recursive: true });
      await writeFile(path.join(pkg, "package.json"), JSON.stringify({ name: "left-pad" }));
      const tsconfig = path.join(root, "tsconfig.json");
      expect(resolveFrom(tsconfig, "left-pad/package.json")).toBe(path.join(pkg, "package.json"));
      expect(resolveFrom(tsconfig, "not-installed/package.json")).toBeUndefined();
    } finally {
      await fixture.cleanup();
    }
  });

  it("resolves manifests and entry points when the project package.json has conflict markers", async () => {
    const fixture = await createProjectFixture(
      {
        "tsconfig.json": "{}",
        "package.json": '{\n<<<<<<< HEAD\n"name":"a"\n=======\n"name":"b"\n>>>>>>> feature\n}\n',
      },
      { parentDir: ANGULAR_FIXTURE_ROOT },
    );
    try {
      const root = await realpath(fixture.root);
      const install = async (name: string, manifest: object, entry: string) => {
        const dir = path.join(root, "node_modules", name);
        await mkdir(path.dirname(path.join(dir, entry)), { recursive: true });
        await writeFile(path.join(dir, "package.json"), JSON.stringify({ name, ...manifest }));
        await writeFile(path.join(dir, entry), "");
        return dir;
      };
      const scoped = await install(
        "@scope/with-exports",
        { main: "./wrong.js", exports: { ".": { default: "./dist/entry.mjs" } } },
        "dist/entry.mjs",
      );
      const plain = await install("plain", { main: "./lib/main.js" }, "lib/main.js");
      const tsconfig = path.join(root, "src", "tsconfig.json");

      expect(resolveFrom(tsconfig, "plain/package.json")).toBe(path.join(plain, "package.json"));
      expect(resolveFrom(tsconfig, "plain")).toBe(path.join(plain, "lib", "main.js"));
      expect(resolveFrom(tsconfig, "@scope/with-exports")).toBe(
        path.join(scoped, "dist", "entry.mjs"),
      );
      expect(resolveFrom(tsconfig, "@scope/with-exports/package.json")).toBeUndefined();
      expect(resolveFrom(tsconfig, "not-installed/package.json")).toBeUndefined();
      expect(resolveFrom(tsconfig, "not-installed")).toBeUndefined();
    } finally {
      await fixture.cleanup();
    }
  });

  it("resolves the real compiler entry the same with a valid or a conflicted package.json", async () => {
    const entryFor = async (packageJson: string) => {
      const fixture = await createAngularFixture(
        { "package.json": packageJson },
        { compiler: "v21" },
      );
      try {
        const entry = resolveFrom(path.join(fixture.root, "tsconfig.json"), "@angular/compiler");
        return entry && (await realpath(entry));
      } finally {
        await fixture.cleanup();
      }
    };
    const expected = await entryFor('{"name":"app"}');
    expect(expected).toMatch(/angular-compiler-v21/u);
    expect(await entryFor('{\n<<<<<<< HEAD\n"a":1\n=======\n"a":2\n>>>>>>> feature\n}\n')).toBe(
      expected,
    );
  });

  it("returns the lexical path of a symlink that leaves the project, for the caller to reject", async () => {
    const outside = await createProjectFixture({ "package.json": '{"name":"escape"}' });
    const fixture = await createProjectFixture(
      { "tsconfig.json": "{}" },
      { parentDir: ANGULAR_FIXTURE_ROOT },
    );
    try {
      const root = await realpath(fixture.root);
      await mkdir(path.join(root, "node_modules"), { recursive: true });
      await symlink(await realpath(outside.root), path.join(root, "node_modules", "escape"), "dir");
      const resolved = resolveFrom(path.join(root, "tsconfig.json"), "escape/package.json");
      expect(resolved).toBeDefined();
      const real = await realpath(resolved!);
      expect(real.startsWith(await realpath(os.tmpdir()))).toBe(true);
      expect(isUnderAncestorNodeModules(path.dirname(real), root)).toBe(false);
    } finally {
      await fixture.cleanup();
      await outside.cleanup();
    }
  });
});

describe("rangeVerdict", () => {
  it.each([
    [">=5.4 <5.6", "5.4.0", "satisfied"],
    [">=5.4 <5.6", "5.5.4", "satisfied"],
    [">=5.4 <5.6", "5.6.0", "unsatisfied"],
    [">=5.4 <5.6", "5.3.9", "unsatisfied"],
    [">=5.9 <6.1", "6.0.3", "satisfied"],
    [">=5.8.2 <6.0.0", "5.8.1", "unsatisfied"],
    [">=5.8.2 <6.0.0", "5.8.2", "satisfied"],
    ["<6.0", "5.9.3", "satisfied"],
    [">=6.0 <6.1", "6.1.0", "unsatisfied"],
  ])("range %s with %s is %s", (range, version, verdict) => {
    expect(rangeVerdict(version, range)).toBe(verdict);
  });

  it.each([
    "5.4 || 5.5",
    "^5.4.0",
    "~5.4.0",
    "5.x",
    "*",
    "",
    ">=5.4-beta <5.6",
    ">5.4 <5.6",
    "5.4.0",
    ">=5.4 <5.6 <5.7 <5.8 <5.9",
    ">=5 <6",
  ])("range %j fails closed as unsupported", (range) => {
    expect(rangeVerdict("5.5.0", range)).toBe("unsupported");
  });

  it.each(["5.5.0-dev.20240101", "5.5", "latest", ""])(
    "version %j (not a plain x.y.z) fails closed as unsupported",
    (version) => {
      expect(rangeVerdict(version, ">=5.4 <5.6")).toBe("unsupported");
    },
  );
});
