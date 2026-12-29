#!/usr/bin/env node
// Pushes one Kaggle notebook with the right accelerator, without duplicating the
// .ipynb into a second directory (the CLI wants the notebook and
// kernel-metadata.json side by side, so both are staged in a temp folder).
//
// usage: node scripts/kaggle-push.mjs serve|train [--status]

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NOTEBOOKS = {
  serve: {
    file: "ml/kaggle/serve_minch_kaggle.ipynb",
    slug: "minch-serve",
    title: "Minch serve (llama.cpp + tunnel)",
  },
  train: {
    file: "ml/kaggle/train_minch_kaggle.ipynb",
    slug: "minch-train",
    title: "Minch QLoRA train (Qwen2.5-3B)",
  },
};

const which = process.argv[2];
const notebook = NOTEBOOKS[which ?? ""];
if (!notebook) {
  console.error(`usage: node scripts/kaggle-push.mjs ${Object.keys(NOTEBOOKS).join("|")} [--status]`);
  process.exit(1);
}

const user = process.env.KAGGLE_USERNAME || "eyueltemesgen";
const id = `${user}/${notebook.slug}`;
const kaggle = (...args) => execFileSync("python3", ["-m", "kaggle", ...args], { encoding: "utf8", stdio: "pipe" });

if (process.argv.includes("--status")) {
  console.log(kaggle("kernels", "status", id).trim());
  process.exit(0);
}

const staging = mkdtempSync(join(tmpdir(), "minch-kernel-"));
const codeFile = notebook.file.split("/").pop();
copyFileSync(notebook.file, join(staging, codeFile));
writeFileSync(
  join(staging, "kernel-metadata.json"),
  JSON.stringify(
    {
      id,
      title: notebook.title,
      code_file: codeFile,
      language: "python",
      kernel_type: "notebook",
      is_private: true,
      enable_gpu: true,
      enable_tpu: false,
      enable_internet: true,
      dataset_sources: [],
      competition_sources: [],
      kernel_sources: [],
      model_sources: [],
    },
    null,
    1,
  ),
);

try {
  console.log(kaggle("kernels", "push", "-p", staging).trim());
} catch (error) {
  const detail = [error.stdout, error.stderr, error.message].filter(Boolean).join("\n");
  console.error(detail.trim().slice(0, 1200));
  process.exit(1);
}
