import { describe, expect, test } from "bun:test";
import { manifest } from "../manifest.ts";

describe("manifest has no pricing block", () => {
  test("the manifest has no pricing key", () => {
    expect("pricing" in manifest).toBe(false);
  });
});
