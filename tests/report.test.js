import { test } from "node:test";
import assert from "node:assert/strict";
import report from "./report.js";

async function render(...events) {
  let output = "";
  for await (const line of report(events)) output += line;
  return output;
}
const passed = { type: "test:pass", data: { name: "ok" } };
test("reporter summarizes coverage, ignores test output and never leaks traces", async () => {
  const summary = await render(
    passed,
    { type: "test:stdout", data: { message: "secret" } },
    {
      type: "test:coverage",
      data: {
        summary: {
          totals: {
            coveredLinePercent: 95.625,
            coveredBranchPercent: 84,
            coveredFunctionPercent: 98,
          },
        },
      },
    },
  );
  assert.match(summary, /OK .*1 teste.*Confira/);
  assert.match(summary, /95.63%.*84.00%.*98.00%/);
  assert.doesNotMatch(summary, /secret/);
  assert.match(await render(), /ERRO .*Revise/);
});

test("failure summary deduplicates locations and hides exception data, paths and assertion values", async () => {
  const cause = {
    name: "AssertionError",
    message: "/admin/test\nsecret",
    stack: "Error: secret\n    at /secret/tests/mailbox.test.js:42:3",
    actual: 403,
    expected: 200,
  };
  const failure = {
    type: "test:fail",
    data: { name: "check", details: { error: { cause } } },
  };
  const output = await render(passed, failure, failure, {
    type: "test:fail",
    data: { name: "other", file: "/secret/tests/script.test.js", line: 6 },
  });
  assert.match(output, /ERRO .*Revise/);
  assert.match(output, /HTTP 403.*tests\/mailbox.test.js:42:3/);
  assert.match(output, /script.test.js:6/);
  assert.equal(output.match(/check/g).length, 1);
  assert.doesNotMatch(output, /secret|200|\n\s+at /);
});

test("untrusted HTTP messages and exception names cannot inject terminal output", async () => {
  const output = await render({
    type: "test:fail",
    data: {
      name: "safe",
      file: "/private/tests/example.js",
      line: 5,
      details: {
        error: {
          cause: {
            name: "Error\nsecret",
            actual: 500,
            expected: 200,
            message: "/api?secret=value",
          },
        },
      },
    },
  });
  assert.match(output, /ERRO .*Revise/);
  assert.doesNotMatch(output, /secret|value|private/);
});
