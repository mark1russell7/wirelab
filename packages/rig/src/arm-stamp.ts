/**
 * The job changes of the workflow `rig-arms.yml` starts this file with `node`, in the root of the repository. The
 * arguments are the commits of the stamp of a pass: the merge commit of the pull request and its first parent. The file
 * writes two outputs. `paths` has the patterns of the inputs of an arm job (`stampPaths`). `start` has the patterns of the
 * paths that start the plan (`startPaths`). The job has no install, so the file uses `node:` modules and `git`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ARMS_FILE, RIG, stampPaths, startPaths } from "./arm-reach.ts";
import type { Arm } from "./arms.ts";

const commits = process.argv.slice(2);
if (commits.length === 0) throw new Error("Give the commits of the stamp as the arguments.");

/** This function starts `git` with `args`, with no shell, and gives its output. */
const git = (...args: string[]): string => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** This function gives the lines of `text` that are not empty. */
const lines = (text: string): string[] => text.split("\n").filter((line) => line !== "");

const arms = JSON.parse(readFileSync(ARMS_FILE, "utf8")) as Arm[];
const texts = new Map(
  lines(git("ls-files", `${RIG}/src`))
    .filter((path) => path.endsWith(".ts"))
    .map((path) => [path, readFileSync(path, "utf8")] as const),
);
const manifests = new Map(lines(git("ls-files", "packages/*/package.json")).map((path) => [path, readFileSync(path, "utf8")] as const));
const files = commits.flatMap((commit) => lines(git("ls-tree", "-r", "--name-only", "--full-tree", commit)));
const patterns = stampPaths({ arms, texts, manifests, files });
const start = startPaths(patterns);
process.stderr.write(`The stamp keeps the paths of ${String(patterns.length)} patterns:\n${patterns.join("\n")}\n`);
process.stdout.write(`paths<<RIG_STAMP_PATHS\n${patterns.join("\n")}\nRIG_STAMP_PATHS\nstart<<RIG_START_PATHS\n${start.join("\n")}\nRIG_START_PATHS\n`);
