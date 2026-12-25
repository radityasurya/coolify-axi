import { AxiError } from "axi-sdk-js";
import { BIN, helpFor, makeDispatcher, parse, positiveInt, required, wantsHelp } from "../args.js";
import { coolify, matchOrRaise, pick, resolveResource } from "../coolify.js";
import { redactLogText } from "../logs.js";

// Scheduled tasks of an application and scheduled backups of a database. Both are rows with a
// cron expression that Coolify runs, and neither is in `resource list`.

/** Cron: five fields, or one of the words Coolify accepts. Coolify stores anything else and never runs it. */
const FREQUENCY = /^(@?(hourly|daily|weekly|monthly|yearly)|every_minute|\S+(\s+\S+){4})$/;

function frequency(value, command, example) {
  required(value, "--frequency", command, example);
  if (!FREQUENCY.test(value.trim())) {
    throw new AxiError(`invalid --frequency ${value}`, "VALIDATION_ERROR", ['Use a cron expression such as "30 2 * * *", or hourly, daily, weekly, monthly']);
  }
  return value.trim();
}

/** The CLI prints a sentence instead of `[]` when there is nothing, even with --format json. */
async function rows(args, options) {
  const out = await coolify([...args, "--format", "json"], { ...options, json: false });
  if (!out || /^no .*found/i.test(out)) return [];
  try {
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    throw new AxiError("the `coolify` CLI returned output that is not JSON", "COOLIFY_ERROR", [`while running \`coolify ${args.slice(0, 3).join(" ")}\``]);
  }
}

// ---- app task ----

const TASK_HELP = {
  list: helpFor({
    command: "app task list",
    description: "List the scheduled tasks of an application; secrets in a command are masked",
    usage: `${BIN} app task list <app>`,
    examples: [`${BIN} app task list digivaley`],
  }),
  create: helpFor({
    command: "app task create",
    description: "Add a scheduled task; a task with the same name is left alone",
    usage: `${BIN} app task create <app> <name> --command <command> --frequency <cron> [--container <name>] [--timeout <seconds>]`,
    examples: [`${BIN} app task create digivaley purge --command "/app/cli cron purge" --frequency "0 3 * * *"`],
  }),
  enable: helpFor({
    command: "app task enable",
    description: "Turn a scheduled task on (idempotent)",
    usage: `${BIN} app task enable <app> <task name|uuid>`,
    examples: [`${BIN} app task enable digivaley purge`],
  }),
  disable: helpFor({
    command: "app task disable",
    description: "Turn scheduled tasks off without deleting them (idempotent)",
    usage: `${BIN} app task disable <app> <task name|uuid> | --all`,
    flags: { "--all": "Every task of the application" },
    examples: [`${BIN} app task disable digivaley purge`, `${BIN} app task disable digivaley --all`],
  }),
};

const taskRow = (task) => ({
  name: task.name,
  enabled: Boolean(task.enabled),
  frequency: task.frequency,
  command: redactLogText(String(task.command ?? "")),
  uuid: task.uuid,
});

async function taskList(argv) {
  if (wantsHelp(argv)) return TASK_HELP.list;
  const { values, positionals } = parse(argv, { command: "app task list" });
  const options = { context: values.context };
  const app = await resolveResource(required(positionals[0], "<app>", "app task list", `${BIN} app task list digivaley`), { ...options, type: "application" });
  const tasks = await rows(["app", "task", "list", app.uuid], options);
  return {
    app: app.name,
    count: `${tasks.length} total, ${tasks.filter((t) => t.enabled).length} enabled`,
    ...(tasks.length ? { tasks: tasks.map(taskRow) } : {}),
    help: [`Run \`${BIN} app task disable ${app.name} <task>\` to turn one off, or \`enable\` to turn it on`],
  };
}

async function taskCreate(argv) {
  if (wantsHelp(argv)) return TASK_HELP.create;
  const command = "app task create";
  const { values, positionals } = parse(argv, {
    command,
    flags: { command: { type: "string" }, frequency: { type: "string" }, container: { type: "string" }, timeout: { type: "string" } },
  });
  const example = TASK_HELP.create.examples[0];
  const selector = required(positionals[0], "<app>", command, example);
  const name = required(positionals[1], "<name>", command, example);
  required(values.command, "--command", command, example);
  const cron = frequency(values.frequency, command, example);
  const timeout = positiveInt(values.timeout, "--timeout");
  const options = { context: values.context };
  const app = await resolveResource(selector, { ...options, type: "application" });
  const same = (await rows(["app", "task", "list", app.uuid], options)).find((t) => t.name === name);
  if (same) return { app: app.name, unchanged: taskRow(same), note: "a task with this name exists; nothing was sent" };
  await coolify(
    [
      "app", "task", "create", app.uuid, `--name=${name}`, `--command=${values.command}`, `--frequency=${cron}`,
      ...(values.container ? [`--container=${values.container}`] : []),
      ...(timeout ? [`--timeout=${timeout}`] : []),
    ],
    { ...options, json: false },
  );
  return { app: app.name, created: { name, frequency: cron }, help: [`Run \`${BIN} app task list ${app.name}\` to confirm it`] };
}

function taskSwitch(action, enabled) {
  return async (argv) => {
    if (wantsHelp(argv)) return TASK_HELP[action];
    const command = `app task ${action}`;
    const { values, positionals } = parse(argv, { command, flags: enabled ? {} : { all: { type: "boolean" } } });
    const example = TASK_HELP[action].examples[0];
    const selector = required(positionals[0], "<app>", command, example);
    if (values.all && positionals[1]) {
      throw new AxiError("give a task or --all, not both", "VALIDATION_ERROR", [example]);
    }
    if (!values.all) required(positionals[1], "<task name|uuid>", command, example);
    const options = { context: values.context };
    const app = await resolveResource(selector, { ...options, type: "application" });
    const tasks = await rows(["app", "task", "list", app.uuid], options);
    const picked = values.all ? tasks : [matchOrRaise(tasks, positionals[1], "task", { list: `app task list ${app.name}` })];
    const changed = picked.filter((t) => Boolean(t.enabled) !== enabled);
    for (const task of changed) {
      await coolify(["app", "task", "update", app.uuid, task.uuid, `--enabled=${enabled}`], { ...options, json: false });
    }
    // Read back: the write answers with a sentence, not with the new state.
    const after = changed.length ? await rows(["app", "task", "list", app.uuid], options) : tasks;
    const wrong = after.filter((t) => changed.some((c) => c.uuid === t.uuid) && Boolean(t.enabled) !== enabled);
    if (wrong.length) {
      throw new AxiError(`Coolify did not ${action} ${wrong.map((t) => t.name).join(", ")}`, "COOLIFY_ERROR", [`Run \`${BIN} app task list ${app.name}\``]);
    }
    return {
      app: app.name,
      changed: changed.length ? changed.map((t) => t.name).join(", ") : `none, already ${action}d`,
      tasks: after.map(taskRow),
    };
  };
}

export const taskCommand = makeDispatcher(
  "app task",
  { list: taskList, create: taskCreate, enable: taskSwitch("enable", true), disable: taskSwitch("disable", false) },
  {
    summary: {
      list: "List the scheduled tasks of an application",
      create: "Add a scheduled task",
      enable: "Turn a task on (idempotent)",
      disable: "Turn a task, or --all, off without deleting it (idempotent)",
    },
  },
);

// ---- db backup ----

const BACKUP_HELP = {
  list: helpFor({
    command: "db backup list",
    description: "List the scheduled backups of a database, with the latest runs",
    usage: `${BIN} db backup list <db>`,
    examples: [`${BIN} db backup list blogs-pg`],
  }),
  create: helpFor({
    command: "db backup create",
    description: "Add a scheduled backup, kept on the server's own disk; the same schedule twice is left alone",
    usage: `${BIN} db backup create <db> --frequency <cron> [--database <name>[,<name>]] [--keep-days <n>] [--keep-amount <n>]`,
    flags: {
      "--database": "Databases inside the server to back up (default: the one Coolify created it with)",
      "--keep-days": "Delete backups older than this (default 14)",
      "--keep-amount": "Keep at most this many (default 14)",
    },
    examples: [`${BIN} db backup create blogs-pg --frequency "30 2 * * *" --database blog_prod`],
  }),
  run: helpFor({
    command: "db backup run",
    description: "Start the scheduled backup of a database now",
    usage: `${BIN} db backup run <db> [<backup uuid>]`,
    examples: [`${BIN} db backup run blogs-pg`],
  }),
};

const backupRow = (backup) =>
  pick({ ...backup, enabled: Boolean(backup.enabled), save_s3: Boolean(backup.save_s3) }, [
    "uuid",
    "enabled",
    "frequency",
    "databases_to_backup",
    "save_s3",
    "database_backup_retention_days_locally",
    "database_backup_retention_amount_locally",
  ]);

/** The CLI drops `created_at`; the file name ends in the start time (`pg-dump-<db>-<epoch>.dmp`). */
function runTime(filename) {
  const epoch = String(filename ?? "").match(/-(\d{10})\.\w+(\.\w+)?$/)?.[1];
  return epoch ? new Date(Number(epoch) * 1000).toISOString() : "unknown";
}

async function database(selector, options) {
  return matchOrRaise(await coolify(["database", "list"], options), selector, "database", { list: "db list" });
}

async function backupList(argv) {
  if (wantsHelp(argv)) return BACKUP_HELP.list;
  const { values, positionals } = parse(argv, { command: "db backup list" });
  const options = { context: values.context };
  const db = await database(required(positionals[0], "<db>", "db backup list", BACKUP_HELP.list.examples[0]), options);
  const backups = await rows(["database", "backup", "list", db.uuid], options);
  if (!backups.length) {
    return { database: db.name, backups: "0 scheduled backups", help: [`Run \`${BIN} db backup create ${db.name} --frequency "30 2 * * *"\``] };
  }
  const runs = [];
  for (const backup of backups) {
    for (const run of await rows(["database", "backup", "executions", db.uuid, backup.uuid], options)) {
      runs.push({ status: run.status, size: run.size, at: runTime(run.filename), ...(run.message ? { message: redactLogText(String(run.message)).slice(0, 200) } : {}) });
    }
  }
  runs.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return {
    database: db.name,
    backups: backups.map(backupRow),
    runs: runs.length ? runs.slice(0, 5) : "none yet",
    help: [`Run \`${BIN} db backup run ${db.name}\` to start one now`],
  };
}

async function backupCreate(argv) {
  if (wantsHelp(argv)) return BACKUP_HELP.create;
  const command = "db backup create";
  const { values, positionals } = parse(argv, {
    command,
    flags: { frequency: { type: "string" }, database: { type: "string" }, "keep-days": { type: "string" }, "keep-amount": { type: "string" } },
  });
  const example = BACKUP_HELP.create.examples[0];
  const selector = required(positionals[0], "<db>", command, example);
  const cron = frequency(values.frequency, command, example);
  const days = positiveInt(values["keep-days"], "--keep-days", 14);
  const amount = positiveInt(values["keep-amount"], "--keep-amount", 14);
  const options = { context: values.context };
  const db = await database(selector, options);
  const same = (await rows(["database", "backup", "list", db.uuid], options)).find(
    (b) => b.frequency === cron && (!values.database || b.databases_to_backup === values.database),
  );
  if (same) return { database: db.name, unchanged: backupRow(same), note: "this schedule exists; nothing was sent" };
  await coolify(
    [
      "database", "backup", "create", db.uuid, `--frequency=${cron}`, "--enabled",
      ...(values.database ? [`--databases-to-backup=${values.database}`] : []),
      `--retention-days-locally=${days}`, `--retention-amount-locally=${amount}`,
    ],
    { ...options, json: false },
  );
  return { database: db.name, created: { frequency: cron, keep_days: days, keep_amount: amount }, help: [`Run \`${BIN} db backup run ${db.name}\` to test it now`] };
}

async function backupRun(argv) {
  if (wantsHelp(argv)) return BACKUP_HELP.run;
  const { values, positionals } = parse(argv, { command: "db backup run" });
  const options = { context: values.context };
  const db = await database(required(positionals[0], "<db>", "db backup run", BACKUP_HELP.run.examples[0]), options);
  const backups = await rows(["database", "backup", "list", db.uuid], options);
  const wanted = positionals[1];
  const found = wanted ? backups.filter((b) => b.uuid === wanted) : backups;
  if (found.length !== 1) {
    throw new AxiError(`${found.length} scheduled backups match on ${db.name}`, found.length ? "VALIDATION_ERROR" : "NOT_FOUND", [
      found.length ? "Pass the backup uuid" : `Run \`${BIN} db backup create ${db.name} --frequency "30 2 * * *"\``,
      ...found.map((b) => `uuid ${b.uuid} -> ${b.frequency}`),
    ]);
  }
  await coolify(["database", "backup", "trigger", db.uuid, found[0].uuid], { ...options, json: false });
  return { database: db.name, started: found[0].uuid, help: [`Run \`${BIN} db backup list ${db.name}\` to see the result`] };
}

export const backupCommand = makeDispatcher(
  "db backup",
  { list: backupList, create: backupCreate, run: backupRun },
  {
    summary: {
      list: "List the scheduled backups of a database and the latest runs",
      create: "Add a scheduled backup, kept on the server's disk",
      run: "Start a backup now",
    },
  },
);
