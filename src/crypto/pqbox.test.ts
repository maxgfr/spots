import { describe, expect, test } from "bun:test";
import { ctx, LABELS } from "./pqbox";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

describe("pqbox conventions", () => {
  test("ctx matches the integration guide's test vector", () => {
    expect(hex(ctx("demo/v1/record", new TextEncoder().encode("id-42")))).toBe(
      "64656d6f2f76312f7265636f7264000000000569642d3432",
    );
    expect(hex(ctx("a/v1/b"))).toBe(`${hex(new TextEncoder().encode("a/v1/b"))}00`);
  });

  test("ctx keeps fields apart", () => {
    const e = new TextEncoder();
    expect(hex(ctx("a/v1/b", e.encode("xy"), e.encode("z")))).not.toBe(
      hex(ctx("a/v1/b", e.encode("x"), e.encode("yz"))),
    );
  });

  test("every label is <app>/v<N>/<purpose>, used once", () => {
    const labels = Object.values(LABELS);
    for (const label of labels) expect(label).toMatch(/^spots\/v\d+\/[a-z0-9-]+$/);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
