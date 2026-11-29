import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { CallTimeout, retryUntilDone, withDeadline } from "./calls";

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test("withDeadline rejects a call that never settles", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const result = withDeadline("hosts.list", new Promise<never>(() => {}), 100);
    mock.timers.tick(100);
    await assert.rejects(result, CallTimeout);
  } finally {
    mock.timers.reset();
  }
});

test("withDeadline passes an answer through", async () => {
  assert.equal(await withDeadline("hosts.list", Promise.resolve(7), 100), 7);
});

test("retryUntilDone warns once, backs off, and stops after a success", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const warn = mock.method(console, "warn", () => {});
  const info = mock.method(console, "info", () => {});
  try {
    let calls = 0;
    retryUntilDone(
      "workspaces.list",
      async () => {
        calls += 1;
        if (calls < 4) throw new Error("not yet");
      },
      { stopped: () => false, impact: "" },
    );
    await flush();
    assert.equal(calls, 1);
    for (const ms of [1000, 2000, 4000]) {
      mock.timers.tick(ms - 1);
      await flush();
      const before: number = calls;
      mock.timers.tick(1);
      await flush();
      assert.equal(calls, before + 1, `next try after ${ms} ms`);
    }
    mock.timers.tick(60_000);
    await flush();
    assert.equal(calls, 4);
    assert.equal(warn.mock.callCount(), 1);
    assert.equal(info.mock.callCount(), 1);
  } finally {
    warn.mock.restore();
    info.mock.restore();
    mock.timers.reset();
  }
});

test("retryUntilDone stops when giveUp accepts the error", async () => {
  const warn = mock.method(console, "warn", () => {});
  try {
    let calls = 0;
    retryUntilDone(
      "hosts.list",
      async () => {
        calls += 1;
        throw new TypeError("no hosts API");
      },
      { stopped: () => false, giveUp: (error) => error instanceof TypeError, impact: "" },
    );
    await flush();
    await flush();
    assert.equal(calls, 1);
    assert.equal(warn.mock.callCount(), 0);
  } finally {
    warn.mock.restore();
  }
});
