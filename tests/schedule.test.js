import test from "node:test";
import assert from "node:assert/strict";
import { appCommand } from "../src/commands/app.js";
import { dbCommand } from "../src/commands/db.js";
import { recordCalls, useFakeCoolify } from "./helpers.js";

const APP = "app1".padEnd(24, "x");
const DB = "db1".padEnd(24, "x");
const writes = (calls) => calls().filter((c) => /update|create|trigger/.test(c.join(" ")));

test.beforeEach(() => {
  useFakeCoolify();
  delete process.env.FAKE_COOLIFY_STUCK;
});

test("task list masks a secret in a command", async () => {
  const out = await appCommand(["task", "list", "digivaley"]);
  assert.equal(out.count, "2 total, 1 enabled");
  assert.ok(!JSON.stringify(out).includes("hunter2"));
});

test("an app without tasks answers in plain text upstream and reads as zero", async () => {
  assert.equal((await appCommand(["task", "list", "karja-nl"])).count, "0 total, 0 enabled");
});

test("disable --all writes only to enabled tasks and reads the state back", async () => {
  const calls = recordCalls();
  const out = await appCommand(["task", "disable", "digivaley", "--all"]);
  assert.deepEqual(writes(calls), [["app", "task", "update", APP, "task1", "--enabled=false"]]);
  assert.equal(out.changed, "import");
  assert.ok(out.tasks.every((t) => t.enabled === false));
});

test("disable of a disabled task sends nothing", async () => {
  const calls = recordCalls();
  assert.match((await appCommand(["task", "disable", "digivaley", "expire"])).changed, /already disabled/);
  assert.equal(writes(calls).length, 0);
});

test("a task that stays on after the write is an error", async () => {
  recordCalls();
  process.env.FAKE_COOLIFY_STUCK = "1";
  await assert.rejects(appCommand(["task", "disable", "digivaley", "import"]), /did not disable import/);
});

test("disable needs a task or --all", async () => {
  await assert.rejects(appCommand(["task", "disable", "digivaley"]), /is required/);
  await assert.rejects(appCommand(["task", "disable", "digivaley", "import", "--all"]), /not both/);
});

test("task create sends the command as one flag, and leaves an existing name alone", async () => {
  const calls = recordCalls();
  await appCommand(["task", "create", "karja-nl", "purge", "--command", "/app/cli cron purge", "--frequency", "0 3 * * *"]);
  assert.ok(writes(calls)[0].includes("--command=/app/cli cron purge"));
  assert.ok((await appCommand(["task", "create", "digivaley", "import", "--command", "x", "--frequency", "daily"])).unchanged);
  assert.equal(writes(calls).length, 1);
  await assert.rejects(appCommand(["task", "create", "digivaley", "z", "--command", "x", "--frequency", "at noon"]), /invalid --frequency/);
});

test("backup list projects the schedule and never prints storage secrets", async () => {
  const out = await dbCommand(["backup", "list", "blogs-pg"]);
  assert.equal(out.backups[0].databases_to_backup, "blog");
  assert.deepEqual(out.runs, [{ status: "success", size: 2048, at: "2025-12-25T14:18:54.000Z" }]);
  assert.ok(!JSON.stringify(out).includes("hunter2"));
});

test("backup create is idempotent on the schedule, and sets a retention", async () => {
  const calls = recordCalls();
  assert.ok((await dbCommand(["backup", "create", "blogs-pg", "--frequency", "30 2 * * *", "--database", "blog"])).unchanged);
  assert.equal(writes(calls).length, 0);
  await dbCommand(["backup", "create", "blogs-pg", "--frequency", "0 4 * * *"]);
  assert.deepEqual(writes(calls)[0], ["database", "backup", "create", DB, "--frequency=0 4 * * *", "--enabled", "--retention-days-locally=14", "--retention-amount-locally=14"]);
});

test("backup run starts the only schedule", async () => {
  const calls = recordCalls();
  assert.equal((await dbCommand(["backup", "run", "blogs-pg"])).started, "bak1");
  assert.deepEqual(writes(calls), [["database", "backup", "trigger", DB, "bak1"]]);
});
