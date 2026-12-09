import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Text saved as UTF-8 and re-read as Windows-1252 turns "—" into "â€”" and "§" into "Â§"
// (5 Dec 2026: the acknowledgement letter and deficiency notices went out with "C â€” Generation").
// Fail the build if any source file carries those sequences again.
const MOJIBAKE = /â€|Â[\u0080-¿]|Ã[\u0080-¿]/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|css|json|md|html)$/.test(name) ? [path] : [];
  });
}

describe("source encoding", () => {
  it("has no mis-decoded UTF-8 (mojibake) in src/ or scripts/", () => {
    const bad = ["src", "scripts"]
      .flatMap(sourceFiles)
      .filter((f) => !f.endsWith("encoding.test.ts"))
      .flatMap((f) =>
        readFileSync(f, "utf8")
          .split("\n")
          .map((line, i) => (MOJIBAKE.test(line) ? `${f}:${i + 1}` : null))
          .filter((x): x is string => x !== null),
      );
    expect(bad).toEqual([]);
  });
});
