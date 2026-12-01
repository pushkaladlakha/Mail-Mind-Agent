import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export function runClassifier(input: unknown, maxBuffer = 1024 * 1024) {
  const cwd = process.cwd();
  const root = cwd.endsWith("frontend") || cwd.endsWith("frontend/") ? path.dirname(cwd) : cwd;
  const backend = path.join(root, "backend");
  const python =
    [
      path.join(root, ".venv", "bin", "python"),
      path.join(root, ".venv", "Scripts", "python.exe"),
    ].find(existsSync) ??
    (process.env.PYTHON_PATH || "python3");

  const output = execFileSync(python, [path.join(backend, "classify_and_summarize.py")], {
    input: JSON.stringify(input),
    encoding: "utf-8",
    cwd: backend,
    maxBuffer,
  });
  return JSON.parse(output);
}
