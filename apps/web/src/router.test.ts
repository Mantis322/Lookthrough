import { expect, test } from "vitest";
import { parseHash, parseId } from "./router";

test("parses paths and queries", () => {
  expect(parseHash("").segments).toEqual([]);
  expect(parseHash("#/d/3").segments).toEqual(["d", "3"]);
  const issue = parseHash("#/issue?id=7");
  expect(issue.segments).toEqual(["issue"]);
  expect(issue.query.get("id")).toBe("7");
});

test("accepts only real distribution ids", () => {
  expect(parseId("12")).toBe(12n);
  for (const bad of ["0", "-1", "1.5", "abc", "", "18446744073709551616", undefined]) expect(parseId(bad)).toBeUndefined();
});
