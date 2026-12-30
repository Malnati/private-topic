import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { withTestSecrets } from "../scripts/test-cloudflare.js";

function cloud() {
  const state = {
    active: "base",
    latest: "base",
    bindings: [
      { name: "MAILBOX", type: "durable_object_namespace" },
      { name: "VAPID_KEYS", type: "secret_text" },
    ],
  };
  const api = mock.fn(async (path, method, body) => {
    if (path.endsWith("/deployments")) {
      if (method === "POST") state.active = body.versions[0].version_id;
      return {
        deployments: [
          { versions: [{ version_id: state.active, percentage: 100 }] },
        ],
      };
    }
    if (path.endsWith("/versions/latest")) {
      state.latest = body.env.ADMIN_TOKEN ? "temp" : "clean";
      return { id: state.latest };
    }
    if (path.endsWith("/versions")) return { items: [{ id: state.latest }] };
    if (path.includes("/versions/")) {
      const bindings = [...state.bindings];
      if (path.endsWith("/temp"))
        bindings.push(
          { name: "ADMIN_TOKEN", type: "secret_text" },
          { name: "PUBLISHERS", type: "secret_text" },
        );
      return { resources: { bindings } };
    }
    throw Error("unexpected endpoint");
  });
  return { state, api };
}
test("temporary secrets match the client and are removed after success or failure", async () => {
  for (const failure of [false, true]) {
    const { api, state } = cloud();
    const run = mock.fn(async (credentials) => {
      assert.equal(state.active, "temp");
      const secrets = api.mock.calls.find((c) => c.arguments[1] === "PATCH")
        .arguments[2].env;
      assert.ok(secrets.ADMIN_TOKEN.text === credentials.ADMIN_TOKEN);
      assert.ok(
        JSON.parse(secrets.PUBLISHERS.text)[0].token ===
          credentials.PUBLISHER_TOKEN,
      );
      assert.equal(new Set(Object.values(credentials)).size, 3);
      if (failure) throw Error("failed");
    });
    const result = withTestSecrets(api, run, "my-api");
    if (failure) await assert.rejects(result, /failed/);
    else await result;
    assert.equal(run.mock.callCount(), 1);
    assert.equal(state.active, "clean");
    assert.equal(state.latest, "clean");
  }
});
test("refuses existing credentials, unpromoted versions and concurrent deployments", async () => {
  for (const name of ["ADMIN_TOKEN", "PUBLISHERS", "unpublished"]) {
    const { state, api } = cloud();
    if (name === "unpublished") state.latest = "other";
    else state.bindings.push({ name, type: "secret_text" });
    await assert.rejects(withTestSecrets(api, async () => {}, "my-api"));
    assert.equal(
      api.mock.calls.filter((c) => c.arguments[1] === "PATCH").length,
      0,
    );
  }
  const { state, api } = cloud();
  await assert.rejects(
    withTestSecrets(
      api,
      async () => {
        state.active = "other";
      },
      "my-api",
    ),
  );
  assert.equal(state.active, "other");
});
test("failed activation and temporary API errors never leave test secrets active", async () => {
  for (const failure of ["activate", "cleanup"]) {
    const { api, state } = cloud();
    let failed = false;
    const flaky = async (...args) => {
      const id = args[2]?.versions?.[0]?.version_id;
      if (
        !failed &&
        (failure === "activate" ? id === "temp" : id === "clean")
      ) {
        failed = true;
        throw Error("API");
      }
      return api(...args);
    };
    if (failure === "activate")
      await assert.rejects(withTestSecrets(flaky, async () => {}, "my-api"));
    else await withTestSecrets(flaky, async () => {}, "my-api");
    assert.notEqual(state.active, "temp");
  }
});
test("edge readiness requires successive authenticated responses and bounds failed attempts", async () => {
  const { waitForAccess } = await import("../scripts/test-cloudflare.js");
  const sleep = mock.fn(async () => {});
  const statuses = [403, 200, 403, 200, 200, 200, 200, 200, 200, 200, 200];
  const probe = mock.fn(async () => statuses.shift() ?? 200);
  await waitForAccess(probe, sleep);
  assert.ok(probe.mock.callCount() >= 8);
  assert.ok(
    sleep.mock.calls.reduce((ms, c) => ms + c.arguments[0], 0) >= 90000,
  );
  for (const code of [403, 500])
    await assert.rejects(waitForAccess(async () => code, sleep));
});

for (const issue of ["split", "superseded", "bindings", "activation"]) {
  test(
    "refuses unsafe Cloudflare deployment before running E2E: " + issue,
    async () => {
      const { api, state } = cloud();
      const run = mock.fn();
      await assert.rejects(
        withTestSecrets(
          async (path, method, body) => {
            const result = await api(path, method, body);
            if (issue === "split" && result.deployments)
              result.deployments[0].versions[0].percentage = 50;
            if (
              issue === "superseded" &&
              state.latest === "temp" &&
              result.items
            )
              result.items[0].id = "other";
            if (issue === "bindings" && path.endsWith("/clean"))
              result.resources.bindings = [];
            if (issue === "activation" && method === "POST")
              state.active = "base";
            return result;
          },
          run,
          "my-api",
        ),
      );
      assert.equal(run.mock.callCount(), 0);
      assert.equal(state.active, "base");
      if (issue !== "activation")
        assert.ok(api.mock.calls.every((c) => c.arguments[1] !== "POST"));
    },
  );
}
