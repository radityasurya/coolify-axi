import { readFileSync } from "node:fs";
import { AxiError } from "axi-sdk-js";
import { api } from "../api.js";
import { coolify, health, matchOrRaise, maskEnvValue, pick, resolvePlacement, resolveResource, scrubbed, summarize } from "../coolify.js";
import { collapseRepeats, grepLines, redactLogText } from "../logs.js";
import { BIN, helpFor, makeDispatcher, parse, positiveInt, required, wantsHelp } from "../args.js";

import { taskCommand } from "./schedule.js";

const TYPE = "application";

// Coolify returns ~40 fields per app, most of them build plumbing. These are
// the ones an agent needs to decide what to do next.
const DETAIL_FIELDS = [
  "name",
  "uuid",
  "status",
  "fqdn",
  "git_repository",
  "git_branch",
  "build_pack",
  "ports_exposes",
  "base_directory",
  "dockerfile_location",
  "health_check_enabled",
  "health_check_path",
];

const LOG_LIMIT = 4000;

/** Seams for tests: the REST fetch and the stdin reader. */
export const io = {
  fetchImpl: undefined,
  stdin: async () => {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8");
  },
};

const BUILD_PACKS = ["nixpacks", "static", "dockerfile", "dockercompose"];
const COMPOSE_SERVICE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
const HEALTH_PATH = /^[a-zA-Z0-9/\-_.~%,;]+$/;

const HELP = {
  list: helpFor({
    command: "app list",
    description: "List applications with their health",
    usage: `${BIN} app list [--status <state>] [--context <name>]`,
    flags: { "--status": "Only show apps in this state (running, exited, ...)" },
    examples: [`${BIN} app list`, `${BIN} app list --status exited`],
  }),
  get: helpFor({
    command: "app get",
    description: "Show one application by name or uuid",
    usage: `${BIN} app get <name|uuid>`,
    examples: [`${BIN} app get digivaley`],
  }),
  logs: helpFor({
    command: "app logs",
    description: "Recent container logs: redacted, repeats collapsed, truncated to stay inside the context budget",
    usage: `${BIN} app logs <name|uuid> [--lines <n>] [--grep <pattern>] [--full] [--keep-repeats]`,
    flags: {
      "--lines": "Log lines to retrieve (default 100)",
      "--grep": "Keep lines matching this case-insensitive regex (literal if the regex is invalid)",
      "--full": "Do not truncate",
      "--keep-repeats": "Do not fold repeated lines into one `[xN]` line",
    },
    examples: [
      `${BIN} app logs digivaley`,
      `${BIN} app logs digivaley --lines 1000 --grep "error|refused"`,
      `${BIN} app logs digivaley --lines 500 --full`,
    ],
  }),
  env: helpFor({
    command: "app env",
    description: "List environment variables, create or update them (`env set`), or remove them (`env delete`)",
    usage:
      `${BIN} app env <name|uuid> [--reveal]\n` +
      `${BIN} app env set <name|uuid> KEY=VALUE [KEY2=VALUE2 ...] [--build]\n` +
      `${BIN} app env delete <name|uuid> KEY [KEY2 ...]`,
    flags: {
      "--reveal": "Print every value in clear text (list only); without it only shared-variable references such as {{team.X}} show",
      "--build": "set: make the variable available at build time too. Without it, a new variable is runtime-only and an existing one keeps its build-time setting",
      "--set": "Legacy form: KEY=VALUE, repeatable. Uses upstream defaults: a new variable is build-time AND runtime",
    },
    notes:
      "Values are never echoed back, and are masked out of any error text. A value already stored is a no-op. " +
      "Build-time values are passed to the build as --build-arg (or as BuildKit secrets when `app set --build-secrets on` is set) and can be baked into the image, so keep secrets runtime-only. " +
      "To make a build-time variable runtime-only, delete it and set it again.",
    examples: [
      `${BIN} app env digivaley`,
      `${BIN} app env set digivaley NEXT_PUBLIC_APP_URL=https://new.example`,
      `${BIN} app env set digivaley NEXT_PUBLIC_API=https://api.example --build`,
      `${BIN} app env delete digivaley OLD_KEY`,
    ],
  }),
  set: helpFor({
    command: "app set",
    description: "Change settings the raw CLI has no flag for: deploy hooks, health check, watch paths, auto-deploy, webhook secret (REST PATCH)",
    usage: `${BIN} app set <name|uuid> [flags]`,
    flags: {
      "--pre-deploy / --clear-pre-deploy": "Pre-deployment command, or remove it",
      "--pre-deploy-container": "Container to run the pre-deployment command in",
      "--post-deploy / --clear-post-deploy": "Post-deployment command, or remove it",
      "--post-deploy-container": "Container to run the post-deployment command in",
      "--health-check on|off": "Enable or disable the health check",
      "--health-check-path": "Health check path (letters, digits and / - _ . ~ % , ; only)",
      "--watch-paths / --clear-watch-paths": "Glob that triggers auto-deploy, repeatable; or remove them",
      "--auto-deploy on|off": "Deploy on push",
      "--build-secrets on|off": "Pass build-time env vars as Docker BuildKit secrets instead of --build-arg",
      "--inject-build-args on|off": "Off: build arguments are managed manually in the Dockerfile (Coolify does not inject them)",
      "--build-pack": `Switch the build pack in place (${BUILD_PACKS.join("|")})`,
      "--dockerfile-location": "Dockerfile path in the repository, for example /Dockerfile.prod",
      "--webhook-secret-github-stdin": "Read the GitHub webhook secret from stdin (preferred: keeps it out of argv and shell history)",
      "--webhook-secret-github": "The secret as an argument (lands in shell history; prefer the stdin form)",
      "--clear-webhook-secret-github": "Remove the GitHub webhook secret",
    },
    notes: "The webhook secret is write-only: the output says `set` or `cleared`, never the value.",
    examples: [
      `${BIN} app set strategist-web --pre-deploy "pnpm db:migrate" --pre-deploy-container web`,
      `${BIN} app set strategist-web --health-check on --health-check-path /api/health`,
      `${BIN} app set strategist-web --build-pack dockerfile --dockerfile-location /Dockerfile`,
      `${BIN} app set strategist-web --build-secrets on --inject-build-args off`,
      `printf %s "$SECRET" | ${BIN} app set strategist-web --webhook-secret-github-stdin`,
    ],
  }),
  create: helpFor({
    command: "app create",
    description: "Create an application from a git repository",
    usage:
      `${BIN} app create <name> --repo <url|owner/repo> --branch <b> --server <name|uuid> --project <name|uuid> ` +
      `[--environment <name>] [--build-pack ${BUILD_PACKS.join("|")}] [--dockerfile-target <stage>] [--port <n>] [--domain <url>] [--github-app <name|uuid>|--deploy-key <name|uuid>] [--destination <uuid>] [--instant-deploy]`,
    notes: "Without --domain the app gets a public http://<uuid>.<ip>.sslip.io domain; remove it with `app domain <name> --clear`.",
    flags: {
      "--repo": "A git URL (public repository), owner/repo together with --github-app, or an SSH URL together with --deploy-key",
      "--environment": "Environment name (default production)",
      "--build-pack": "Default nixpacks",
      "--port": "Exposed port (default 3000)",
      "--github-app": "GitHub App that can read the repository (needed for owner/repo)",
      "--deploy-key": "Private key (by name or uuid) that can read a private repository over SSH",
      "--destination": "Docker network destination uuid (not a name: there is no destination listing); required when the server has more than one (`service get` shows the one other resources use)",
      "--instant-deploy": "Deploy right after creating",
    },
    examples: [
      `${BIN} app create web --repo https://github.com/acme/web --branch main --server localhost --project blog`,
      `${BIN} app create web --repo acme/web --branch main --server localhost --project blog --github-app acme-gh --build-pack dockerfile`,
      `${BIN} app create web --repo git@github.com:acme/web.git --branch main --server localhost --project blog --deploy-key coolify-hireopz`,
    ],
  }),
  domain: helpFor({
    command: "app domain",
    description: "Show the domains an application serves, or change them",
    usage: `${BIN} app domain <name|uuid> [<domains>] [--add <domain>] [--remove <domain>] [--clear] [--service <compose-service> <domains>]`,
    flags: {
      "--clear": "Remove every domain on purpose. Without it, a change that would leave no domain is refused",
      "--service": "Docker Compose application: set the domains of one compose service (comma-separated <domains> replace them)",
      "--add": "Append a domain, keeping the existing ones (repeatable, idempotent)",
      "--remove": "Drop one domain, keeping the rest (repeatable, idempotent)",
    },
    notes:
      "`app create` without --domain gives the app a public http://<uuid>.<ip>.sslip.io domain; `--clear` removes it.",
    examples: [
      `${BIN} app domain digivaley`,
      `${BIN} app domain digivaley --clear`,
      `${BIN} app domain digivaley --add https://new.example`,
      `${BIN} app domain digivaley https://only.example`,
      `${BIN} app domain modreview-wp --service wordpress https://modreview.net,https://www.modreview.net`,
    ],
  }),
  labels: helpFor({
    command: "app labels",
    description: "Show an application's container labels, or replace or edit them (REST PATCH of custom_labels)",
    usage:
      `${BIN} app labels <name|uuid>\n` +
      `${BIN} app labels <name|uuid> --set-file <path>\n` +
      `${BIN} app labels <name|uuid> [--add <label=value>] [--remove <key>]`,
    flags: {
      "--set-file": "Replace every label with the lines of this file (one label per line)",
      "--add": "Add a label, or replace the value of an existing key (repeatable, idempotent)",
      "--remove": "Drop the label with this key (repeatable, idempotent)",
    },
    notes:
      "Values of basicauth.users and digestauth.users labels are redacted in the output. " +
      "Labels apply on the next deployment.",
    examples: [
      `${BIN} app labels digivaley`,
      `${BIN} app labels digivaley --add "traefik.http.routers.web.middlewares=gzip"`,
      `${BIN} app labels digivaley --remove traefik.http.routers.web.middlewares`,
      `${BIN} app labels digivaley --set-file ./labels.txt`,
    ],
  }),
  start: helpFor({
    command: "app start|stop|restart",
    description: "Change an application's run state (idempotent for start and stop)",
    usage: `${BIN} app start|stop|restart <name|uuid>`,
    examples: [`${BIN} app restart digivaley`, `${BIN} app stop weddin`],
  }),
};

function row(item) {
  const { state, health: detail } = health(item.status);
  return { name: item.name, state, health: detail || "-", uuid: item.uuid };
}

async function list(argv) {
  if (wantsHelp(argv)) return HELP.list;
  const { values } = parse(argv, { command: "app list", flags: { status: { type: "string" } } });
  const options = { context: values.context };

  const all = await coolify(["resource", "list"], options);
  let apps = all.filter((item) => item.type === TYPE);
  if (values.status) {
    apps = apps.filter((item) => health(item.status).state === values.status.toLowerCase());
  }

  if (apps.length === 0) {
    return {
      apps: values.status
        ? `0 applications in state ${values.status}`
        : "0 applications on this instance",
      help: [`Run \`${BIN}\` to see every resource type`],
    };
  }
  return {
    count: `${apps.length} total`,
    summary: summarize(apps),
    apps: apps.map(row),
    help: [
      `Run \`${BIN} app get <name>\` for the domain, repo, and build pack`,
      `Run \`${BIN} app logs <name>\` for recent container logs`,
      `Run \`${BIN} deploy <name>\` to trigger a deployment`,
    ],
  };
}

async function get(argv) {
  if (wantsHelp(argv)) return HELP.get;
  const { values, positionals } = parse(argv, { command: "app get" });
  const selector = required(positionals[0], "<name|uuid>", "app get", `${BIN} app get digivaley`);
  const options = { context: values.context };

  const found = await resolveResource(selector, { ...options, type: TYPE });
  const detail = await coolify(["app", "get", found.uuid], options);
  const projected = Object.fromEntries(
    DETAIL_FIELDS.filter((field) => detail[field] !== undefined && detail[field] !== "").map(
      (field) => [field, detail[field]],
    ),
  );

  return {
    app: projected,
    help: [
      `Run \`${BIN} app logs ${found.name}\` for container logs`,
      `Run \`${BIN} app env ${found.name}\` for environment variables`,
      `Run \`${BIN} deploy ${found.name}\` to redeploy`,
    ],
  };
}

async function logs(argv) {
  if (wantsHelp(argv)) return HELP.logs;
  const { values, positionals } = parse(argv, {
    command: "app logs",
    flags: {
      lines: { type: "string" },
      full: { type: "boolean" },
      grep: { type: "string" },
      "keep-repeats": { type: "boolean" },
    },
  });
  const selector = required(positionals[0], "<name|uuid>", "app logs", `${BIN} app logs digivaley`);
  const lines = positiveInt(values.lines, "--lines", 100);
  const options = { context: values.context };

  const found = await resolveResource(selector, { ...options, type: TYPE });
  // Upstream `app logs` ignores --format and always prints plain text.
  const raw = await coolify(["app", "logs", found.uuid, "--lines", String(lines)], { ...options, json: false });
  if (!raw.trim()) {
    return { app: found.name, logs: `0 log lines returned for ${found.name}` };
  }

  const fetched = redactLogText(raw).split("\n");
  let kept = values.grep ? grepLines(fetched, values.grep) : fetched;
  if (kept.length === 0) {
    return {
      app: found.name,
      logs: `0 of ${fetched.length} lines match ${values.grep}`,
      help: [`Run \`${BIN} app logs ${found.name} --lines ${lines * 10} --grep "${values.grep}"\` to search further back`],
    };
  }
  if (!values["keep-repeats"]) kept = collapseRepeats(kept);
  const text = kept.join("\n");
  const hints = [
    `Run \`${BIN} app logs ${found.name} --grep <pattern>\` to filter, \`--lines <n>\` to look further back`,
  ];
  const count = { lines: `${kept.length} shown of ${fetched.length} fetched` };

  if (values.full) return { app: found.name, ...count, logs: kept };
  if (text.length <= LOG_LIMIT) {
    return { app: found.name, ...count, logs: kept, help: [...hints, `Run \`${BIN} app logs ${found.name} --full\` to skip truncation`] };
  }
  // AXI §3: never drop the field — truncate, size it, and name the escape hatch.
  return {
    app: found.name,
    ...count,
    logs: text.slice(-LOG_LIMIT).split("\n"),
    truncated: `showing last ${LOG_LIMIT} of ${text.length} chars`,
    help: [
      `Run \`${BIN} app logs ${found.name} --full\` for the complete output`,
      `Run \`${BIN} app logs ${found.name} --grep <pattern>\` to filter`,
    ],
  };
}

async function env(argv) {
  if (wantsHelp(argv)) return HELP.env;
  if (argv[0] === "set") return envSet(argv.slice(1));
  if (argv[0] === "delete") return envDelete(argv.slice(1));
  const { values, positionals } = parse(argv, {
    command: "app env",
    flags: { reveal: { type: "boolean" }, set: { type: "string", multiple: true } },
  });
  const selector = required(positionals[0], "<name|uuid>", "app env", `${BIN} app env digivaley`);
  const options = { context: values.context };

  // Legacy `--set`: keeps its original behaviour (upstream build-time defaults),
  // but every error on the path is scrubbed of the values it carries.
  if (values.set?.length) {
    return await scrubbed(values.set.map(valueOf), async () => {
      const found = await resolveResource(selector, { ...options, type: TYPE });
      const vars = await coolify(["app", "env", "list", found.uuid], options);
      return await setEnv(found, Array.isArray(vars) ? vars : [], values.set, options, undefined);
    });
  }

  const found = await resolveResource(selector, { ...options, type: TYPE });
  // Fetched in clear even without --reveal: the wrapped CLI would turn a
  // shared-variable reference into `********`. maskEnvValue masks the rest.
  const vars = await coolify(["app", "env", "list", found.uuid, "--show-sensitive"], options);
  const rows = Array.isArray(vars) ? vars : [];

  if (rows.length === 0) {
    return { app: found.name, env: `0 environment variables set on ${found.name}` };
  }
  return {
    app: found.name,
    count: `${rows.length} total`,
    env: rows.map((entry) => ({
      key: entry.key,
      value: maskEnvValue(entry.value, values.reveal),
      build_time: Boolean(entry.is_build_time),
    })),
    ...(values.reveal ? {} : { note: "values redacted except shared-variable references; pass --reveal to print them" }),
  };
}

/** `app env set <app> KEY=VALUE ... [--build]`: same create-or-update path as `--set`. */
async function envSet(argv) {
  const { values, positionals } = parse(argv, { command: "app env set", flags: { build: { type: "boolean" } } });
  const selector = required(positionals[0], "<name|uuid>", "app env set", `${BIN} app env set digivaley KEY=value`);
  if (positionals.length < 2) {
    throw new AxiError("at least one KEY=VALUE is required", "VALIDATION_ERROR", [
      `Example: ${BIN} app env set ${selector} KEY=value`,
    ]);
  }
  const options = { context: values.context };
  return await scrubbed(positionals.slice(1).map(valueOf), async () => {
    const found = await resolveResource(selector, { ...options, type: TYPE });
    const vars = await coolify(["app", "env", "list", found.uuid, "--show-sensitive"], options);
    return await setEnv(found, Array.isArray(vars) ? vars : [], positionals.slice(1), options, Boolean(values.build));
  });
}

const valueOf = (pair) => pair.slice(pair.indexOf("=") + 1);

/**
 * Create or update each KEY=VALUE. Values are compared against the current set
 * so a re-run is a no-op, and are never echoed back — several of these are
 * secrets and the output is what an agent pastes into a summary.
 *
 * `build`: undefined = legacy `--set`, no build flag (upstream: create is
 * build-time, update keeps the stored setting); false = `env set` default,
 * create runtime-only, update keeps the stored setting; true = build-time.
 * Keeping the setting on update matters: flipping an existing NEXT_PUBLIC_*
 * var to runtime-only would silently break the next build.
 */
async function setEnv(found, rows, pairs, options, build) {
  const current = new Map(rows.map((entry) => [entry.key, entry]));
  const parsed = pairs.map((pair) => {
    const at = pair.indexOf("=");
    if (at < 1) {
      throw new AxiError(`${pair.slice(0, at < 0 ? 0 : at) || "argument"} is not KEY=VALUE`, "VALIDATION_ERROR", [
        `Example: ${BIN} app env set ${found.name} KEY=value`,
      ]);
    }
    return [pair.slice(0, at), pair.slice(at + 1)];
  });
  const secrets = parsed.map(([, value]) => value);
  const applied = [];

  for (const [key, value] of parsed) {
    const existing = current.get(key);
    if (existing && existing.value === value && (!build || existing.is_build_time)) {
      applied.push({ key, unchanged: true });
      continue;
    }
    // The listing masks secrets as `********` unless --show-sensitive, so an
    // unchanged secret may not be detectable — writing it again is the safe way round.
    const flags = build ? ["--build-time=true"] : build === false && !existing ? ["--build-time=false"] : [];
    // `--value=` so a value starting with `-` is never read as a flag.
    const args = existing
      ? ["app", "env", "update", found.uuid, key, `--value=${value}`, ...flags]
      : ["app", "env", "create", found.uuid, "--key", key, `--value=${value}`, ...flags];
    // These writes answer with a plain-text confirmation, not JSON, and the
    // payload is unused either way — parsing it would fail a successful write.
    await scrubbed(secrets, () => coolify(args, { ...options, json: false }));
    applied.push({ key, [existing ? "updated" : "created"]: true });
  }

  return {
    app: found.name,
    env: applied,
    help: [`Run \`${BIN} deploy ${found.name}\` — env changes apply on the next deployment`],
  };
}

/** `app env delete <app> KEY ...`: upstream takes the env uuid, so resolve keys first. */
async function envDelete(argv) {
  const { values, positionals } = parse(argv, { command: "app env delete" });
  const selector = required(positionals[0], "<name|uuid>", "app env delete", `${BIN} app env delete digivaley KEY`);
  const keys = positionals.slice(1);
  if (keys.length === 0) {
    throw new AxiError("at least one KEY is required", "VALIDATION_ERROR", [`Example: ${BIN} app env delete ${selector} KEY`]);
  }
  const options = { context: values.context };
  const found = await resolveResource(selector, { ...options, type: TYPE });
  const vars = await coolify(["app", "env", "list", found.uuid], options);
  const rows = Array.isArray(vars) ? vars : [];

  // Resolve every key before deleting any, so a typo cannot half-apply.
  const targets = keys.map((key) => {
    const hit = rows.find((entry) => entry.key === key);
    if (hit) return hit;
    const near = rows
      .filter((entry) => entry.key.toLowerCase().includes(key.toLowerCase()))
      .slice(0, 5)
      .map((entry) => `Did you mean ${entry.key}?`);
    throw new AxiError(`no environment variable ${key} on ${found.name}`, "NOT_FOUND", [
      ...near,
      `Run \`${BIN} app env ${found.name}\` to list the keys`,
    ]);
  });

  for (const target of targets) {
    await coolify(["app", "env", "delete", found.uuid, target.uuid, "--force"], { ...options, json: false });
  }
  return {
    app: found.name,
    env: targets.map((target) => ({ key: target.key, deleted: true })),
    help: [`Run \`${BIN} deploy ${found.name}\` — env changes apply on the next deployment`],
  };
}

const ON_OFF = { on: true, off: false };

function onOff(value, flag) {
  if (!(value in ON_OFF)) {
    throw new AxiError(`${flag} must be on or off`, "VALIDATION_ERROR", [`Example: ${flag} on`]);
  }
  return ON_OFF[value];
}

/** Settings with no raw-CLI flag: one REST PATCH of only the fields asked for. */
async function set(argv) {
  if (wantsHelp(argv)) return HELP.set;
  const { values, positionals } = parse(argv, {
    command: "app set",
    flags: {
      "pre-deploy": { type: "string" },
      "clear-pre-deploy": { type: "boolean" },
      "pre-deploy-container": { type: "string" },
      "post-deploy": { type: "string" },
      "clear-post-deploy": { type: "boolean" },
      "post-deploy-container": { type: "string" },
      "health-check": { type: "string" },
      "health-check-path": { type: "string" },
      "watch-paths": { type: "string", multiple: true },
      "clear-watch-paths": { type: "boolean" },
      "auto-deploy": { type: "string" },
      "build-secrets": { type: "string" },
      "inject-build-args": { type: "string" },
      "build-pack": { type: "string" },
      "dockerfile-location": { type: "string" },
      "webhook-secret-github": { type: "string" },
      "webhook-secret-github-stdin": { type: "boolean" },
      "clear-webhook-secret-github": { type: "boolean" },
    },
  });
  const selector = required(positionals[0], "<name|uuid>", "app set", `${BIN} app set digivaley --health-check on`);
  const clash = (a, b) => {
    throw new AxiError(`pass ${a} or ${b}, not both`, "VALIDATION_ERROR", [`Use one of them`]);
  };
  const body = {};
  const shown = {};
  const put = (field, value, display = value) => {
    body[field] = value;
    shown[field] = display === null ? "cleared" : typeof display === "string" ? redactLogText(display) : display;
  };
  for (const [flag, clear, field] of [
    ["pre-deploy", "clear-pre-deploy", "pre_deployment_command"],
    ["post-deploy", "clear-post-deploy", "post_deployment_command"],
  ]) {
    if (values[flag] !== undefined && values[clear]) clash(`--${flag}`, `--${clear}`);
    if (values[flag] === "") throw new AxiError(`--${flag} needs a command`, "VALIDATION_ERROR", [`Use --${clear} to remove it`]);
    if (values[flag] !== undefined) put(field, values[flag]);
    if (values[clear]) put(field, null);
  }
  if (values["pre-deploy-container"] !== undefined) put("pre_deployment_command_container", values["pre-deploy-container"]);
  if (values["post-deploy-container"] !== undefined) put("post_deployment_command_container", values["post-deploy-container"]);
  if (values["health-check"] !== undefined) put("health_check_enabled", onOff(values["health-check"], "--health-check"));
  if (values["health-check-path"] !== undefined) {
    if (!HEALTH_PATH.test(values["health-check-path"])) {
      throw new AxiError(
        values["health-check-path"] === "" ? "--health-check-path must not be empty" : "--health-check-path has characters Coolify rejects",
        "VALIDATION_ERROR",
        [
          "Allowed: letters, digits and / - _ . ~ % , ;",
          `Example: ${BIN} app set ${selector} --health-check-path /api/health`,
        ],
      );
    }
    put("health_check_path", values["health-check-path"]);
  }
  if (values["watch-paths"]?.length && values["clear-watch-paths"]) clash("--watch-paths", "--clear-watch-paths");
  if (values["watch-paths"]?.length) {
    put("watch_paths", values["watch-paths"].flatMap((v) => v.split("\n")).filter(Boolean).join("\n"));
  }
  if (values["clear-watch-paths"]) put("watch_paths", null);
  if (values["auto-deploy"] !== undefined) put("is_auto_deploy_enabled", onOff(values["auto-deploy"], "--auto-deploy"));
  if (values["build-secrets"] !== undefined) put("use_build_secrets", onOff(values["build-secrets"], "--build-secrets"));
  if (values["inject-build-args"] !== undefined) put("inject_build_args_to_dockerfile", onOff(values["inject-build-args"], "--inject-build-args"));

  if (values["build-pack"] !== undefined) {
    if (!BUILD_PACKS.includes(values["build-pack"])) {
      throw new AxiError(`--build-pack ${values["build-pack"]} is not supported`, "VALIDATION_ERROR", [`valid build packs: ${BUILD_PACKS.join(", ")}`]);
    }
    put("build_pack", values["build-pack"]);
  }
  if (values["dockerfile-location"] !== undefined) {
    if (!values["dockerfile-location"]) throw new AxiError("--dockerfile-location must not be empty", "VALIDATION_ERROR", ["Example: --dockerfile-location /Dockerfile"]);
    put("dockerfile_location", values["dockerfile-location"]);
  }

  const webhookModes = ["webhook-secret-github", "webhook-secret-github-stdin", "clear-webhook-secret-github"].filter((f) => values[f] !== undefined && values[f] !== false);
  if (webhookModes.length > 1) clash(`--${webhookModes[0]}`, `--${webhookModes[1]}`);
  let secret;
  if (values["webhook-secret-github-stdin"]) secret = (await io.stdin()).replace(/\r?\n$/, "");
  else if (values["webhook-secret-github"] !== undefined) secret = values["webhook-secret-github"];
  if (secret !== undefined) {
    if (!secret) throw new AxiError("the webhook secret is empty", "VALIDATION_ERROR", ["Use --clear-webhook-secret-github to remove it"]);
    put("manual_webhook_secret_github", secret, "set");
  }
  if (values["clear-webhook-secret-github"]) put("manual_webhook_secret_github", null);

  if (Object.keys(body).length === 0) {
    throw new AxiError("no setting given", "VALIDATION_ERROR", [
      `Example: ${BIN} app set ${selector} --health-check on --health-check-path /api/health`,
      `Run \`${BIN} app set --help\` for every flag`,
    ]);
  }

  const options = { context: values.context };
  const found = await resolveResource(selector, { ...options, type: TYPE });
  // The response is discarded on purpose: it can echo the webhook secret.
  await scrubbed([secret], () => api("PATCH", `/applications/${found.uuid}`, body, { ...options, fetchImpl: io.fetchImpl }));
  return {
    app: found.name,
    changed: shown,
    help: [`Run \`${BIN} deploy ${found.name}\` to apply the change to a running deployment`],
  };
}

/** `app create`: git repo -> application. Names resolve to uuids; nothing secret is returned. */
async function create(argv) {
  if (wantsHelp(argv)) return HELP.create;
  const { values, positionals } = parse(argv, {
    command: "app create",
    flags: {
      repo: { type: "string" },
      branch: { type: "string" },
      server: { type: "string" },
      project: { type: "string" },
      environment: { type: "string" },
      "build-pack": { type: "string" },
      "dockerfile-target": { type: "string" },
      port: { type: "string" },
      domain: { type: "string" },
      "github-app": { type: "string" },
      "deploy-key": { type: "string" },
      destination: { type: "string" },
      "instant-deploy": { type: "boolean" },
    },
  });
  const example = `${BIN} app create web --repo https://github.com/acme/web --branch main --server localhost --project blog`;
  const name = required(positionals[0], "<name>", "app create", example);
  for (const flag of ["repo", "branch", "server", "project"]) required(values[flag], `--${flag}`, "app create", example);
  const buildPack = values["build-pack"] ?? "nixpacks";
  if (!BUILD_PACKS.includes(buildPack)) {
    throw new AxiError(`--build-pack ${buildPack} is not supported`, "VALIDATION_ERROR", [`valid build packs: ${BUILD_PACKS.join(", ")}`]);
  }
  const port = positiveInt(values.port, "--port", 3000);
  const isUrl = /^([a-z][a-z0-9+.-]*:\/\/|git@)/i.test(values.repo);
  if (!isUrl && !values["github-app"] && !values["deploy-key"]) {
    // The repo is not echoed: a malformed `user:token@host/x` would print its token.
    throw new AxiError("--repo is not a URL, so a GitHub App is needed to read it", "VALIDATION_ERROR", [
      "Pass --github-app <name|uuid>, or give the full git URL for a public repository",
    ]);
  }
  if (values["deploy-key"] && values["github-app"]) {
    throw new AxiError("pass --deploy-key or --github-app, not both", "VALIDATION_ERROR", [example]);
  }
  if (values["deploy-key"] && !isUrl) {
    throw new AxiError("--deploy-key needs --repo as an SSH URL", "VALIDATION_ERROR", ["Example: --repo git@github.com:acme/web.git --deploy-key <name>"]);
  }
  if (isUrl && values["github-app"]) {
    throw new AxiError("--github-app needs --repo as owner/repo, not a URL", "VALIDATION_ERROR", [`Example: --repo acme/web --github-app <name>`]);
  }

  const options = { context: values.context };
  const placement = await resolvePlacement(values, options);
  const source = [];
  if (values["deploy-key"]) {
    // The key's uuid is not a secret; its private half never leaves Coolify.
    const key = matchOrRaise(await coolify(["private-key", "list"], options), values["deploy-key"], "deploy key", { list: false });
    source.push("deploy-key", "--private-key-uuid", key.uuid);
  } else if (values["github-app"]) {
    const gh = matchOrRaise(await coolify(["github", "list"], options), values["github-app"], "github app", { list: false });
    source.push("github", "--github-app-uuid", gh.uuid);
  } else {
    source.push("public");
  }
  const args = [
    "app", "create", source[0], ...source.slice(1), ...placement,
    "--name", name, "--git-repository", values.repo, "--git-branch", values.branch,
    "--build-pack", buildPack, "--ports-exposes", String(port),
    ...(values.domain ? ["--domains", values.domain] : []),
    ...(values.destination ? ["--destination-uuid", values.destination] : []),
    ...(values["dockerfile-target"] ? ["--dockerfile-target-build", values["dockerfile-target"]] : []),
    ...(values["instant-deploy"] ? ["--instant-deploy"] : []),
  ];
  const created = await coolify(args, options);
  return {
    created: { type: "application", name, ...pick(created, ["uuid", "domains"]) },
    help: [
      `Run \`${BIN} app get ${name}\` for the repo, branch, and build pack`,
      ...(values["instant-deploy"] ? [`Run \`${BIN} deploy watch ${name}\` to follow the first deployment`] : [`Run \`${BIN} deploy ${name}\` to deploy it`]),
      `Run \`${BIN} app env set ${name} KEY=value\` to add environment variables first`,
    ],
  };
}

function domainList(fqdn) {
  return String(fqdn ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** `app domain <app> --service <name> <domains>`: Docker Compose apps keep domains per compose service. */
async function composeDomain(found, values, domains, options) {
  const example = `${BIN} app domain ${found.name} --service wordpress https://example.com`;
  if (!COMPOSE_SERVICE.test(values.service)) {
    throw new AxiError("--service is not a compose service name", "VALIDATION_ERROR", [example]);
  }
  const list = domainList(domains.join(","));
  if (!list.length) throw new AxiError("<domains> is required with --service", "VALIDATION_ERROR", [example]);
  if (values.add?.length || values.remove?.length) {
    throw new AxiError("--add and --remove do not combine with --service", "VALIDATION_ERROR", [example]);
  }
  // REST only: the wrapped CLI sets compose domains at create time, never after.
  await api(
    "PATCH",
    `/applications/${found.uuid}`,
    { docker_compose_domains: [{ name: values.service, domain: list.join(",") }] },
    { ...options, fetchImpl: io.fetchImpl },
  );
  return {
    app: found.name,
    service: values.service,
    domains: list,
    help: [`Run \`${BIN} deploy ${found.name}\` to issue certificates and route the new domains`],
  };
}

async function domain(argv) {
  if (wantsHelp(argv)) return HELP.domain;
  const { values, positionals } = parse(argv, {
    command: "app domain",
    flags: { add: { type: "string", multiple: true }, remove: { type: "string", multiple: true }, service: { type: "string" }, clear: { type: "boolean" } },
  });
  const selector = required(
    positionals[0],
    "<name|uuid>",
    "app domain",
    `${BIN} app domain digivaley`,
  );
  const options = { context: values.context };
  const found = await resolveResource(selector, { ...options, type: TYPE });
  if (values.clear && (values.service !== undefined || values.add?.length || values.remove?.length || positionals[1] !== undefined)) {
    throw new AxiError("--clear does not combine with <domains>, --add, --remove or --service", "VALIDATION_ERROR", [
      `Run \`${BIN} app domain ${found.name} --clear\` on its own`,
    ]);
  }
  if (values.service !== undefined) return composeDomain(found, values, positionals.slice(1), options);
  const detail = await coolify(["app", "get", found.uuid], options);
  const before = domainList(detail.fqdn);

  const replacing = positionals[1] !== undefined;
  if (!replacing && !values.add?.length && !values.remove?.length && !values.clear) {
    return {
      app: found.name,
      domains: before.length ? before : "no domains set",
      help: [`Run \`${BIN} app domain ${found.name} --add https://new.example\` to add one`],
    };
  }

  let after = values.clear ? [] : replacing ? domainList(positionals.slice(1).join(",")) : [...before];
  for (const entry of values.add ?? []) {
    for (const one of domainList(entry)) if (!after.includes(one)) after.push(one);
  }
  for (const entry of values.remove ?? []) {
    const drop = new Set(domainList(entry));
    after = after.filter((one) => !drop.has(one));
  }

  if (after.length === 0 && !values.clear) {
    throw new AxiError("that would leave the application with no domain", "VALIDATION_ERROR", [
      "Coolify would stop routing traffic to it entirely",
      `To remove every domain on purpose: ${BIN} app domain ${found.name} --clear`,
      `Pass the domains to keep: ${BIN} app domain ${found.name} https://keep.example`,
    ]);
  }
  if (after.join(",") === before.join(",")) {
    return { app: found.name, domains: after, unchanged: true, note: "already set (no-op)" };
  }

  // `--domains ""` is the only way the wrapped CLI empties the list.
  await coolify(["app", "update", found.uuid, "--domains", after.join(",")], {
    ...options,
    json: false,
  });
  const removed = before.filter((one) => !after.includes(one));
  return {
    app: found.name,
    domains: after,
    ...(removed.length ? { removed } : {}),
    help: [
      ...(after.length ? [`Run \`${BIN} deploy ${found.name}\` to issue certificates and route the new domains`] : [`Run \`${BIN} deploy ${found.name}\` to apply; the app has no domain until you add one`]),
      ...(removed.length ? ["A removed domain stops resolving to this app immediately"] : []),
    ],
  };
}

const AUTH_LABEL = /(basic|digest)auth\.users$/i;
const redactLabel = (line) => {
  const at = line.indexOf("=");
  return at > 0 && AUTH_LABEL.test(line.slice(0, at)) ? `${line.slice(0, at)}=<redacted>` : line;
};
const labelKey = (line) => line.slice(0, Math.max(line.indexOf("="), 0) || line.length);
const decodeLabels = (b64) => (b64 ? Buffer.from(b64, "base64").toString("utf8").split("\n").filter((l) => l.trim()) : []);

/** `app labels`: read custom_labels, or replace / edit them with one REST PATCH. */
async function labels(argv) {
  if (wantsHelp(argv)) return HELP.labels;
  const { values, positionals } = parse(argv, {
    command: "app labels",
    flags: { "set-file": { type: "string" }, add: { type: "string", multiple: true }, remove: { type: "string", multiple: true } },
  });
  const selector = required(positionals[0], "<name|uuid>", "app labels", `${BIN} app labels digivaley`);
  const editing = values.add?.length || values.remove?.length;
  if (values["set-file"] !== undefined && editing) {
    throw new AxiError("--set-file does not combine with --add or --remove", "VALIDATION_ERROR", ["Use one of them"]);
  }
  for (const pair of values.add ?? []) {
    if (pair.indexOf("=") < 1) throw new AxiError("--add needs label=value", "VALIDATION_ERROR", [`Example: ${BIN} app labels ${selector} --add traefik.enable=true`]);
  }
  let replacement;
  if (values["set-file"] !== undefined) {
    try {
      replacement = readFileSync(values["set-file"], "utf8").split(/\r?\n/).filter((l) => l.trim());
    } catch {
      throw new AxiError("cannot read the --set-file path", "VALIDATION_ERROR", ["Pass a readable file with one label=value per line"]);
    }
  }

  const options = { context: values.context, fetchImpl: io.fetchImpl };
  const found = await resolveResource(selector, { context: values.context, type: TYPE });
  const detail = await api("GET", `/applications/${found.uuid}`, undefined, options);
  const before = decodeLabels(detail?.custom_labels);
  const show = (lines) => (lines.length ? lines.map(redactLabel) : `no custom labels on ${found.name}`);

  if (replacement === undefined && !editing) {
    return {
      app: found.name,
      labels: show(before),
      help: [`Run \`${BIN} app labels ${found.name} --add <label=value>\` to add one`],
    };
  }

  let after = replacement;
  if (after === undefined) {
    after = [...before];
    for (const key of values.remove ?? []) after = after.filter((l) => labelKey(l) !== key);
    for (const pair of values.add ?? []) {
      const index = after.findIndex((l) => labelKey(l) === labelKey(pair));
      if (index < 0) after.push(pair);
      else after[index] = pair;
    }
  }
  if (after.join("\n") === before.join("\n")) {
    return { app: found.name, labels: show(after), unchanged: true, note: "already set (no-op)" };
  }

  // Only custom_labels: the API rejects is_container_label_readonly_enabled.
  const secrets = after.filter((l) => AUTH_LABEL.test(labelKey(l))).map((l) => l.slice(l.indexOf("=") + 1));
  await scrubbed(secrets, () =>
    api("PATCH", `/applications/${found.uuid}`, { custom_labels: Buffer.from(after.join("\n"), "utf8").toString("base64") }, options),
  );
  return {
    app: found.name,
    labels: show(after),
    help: [`Run \`${BIN} deploy ${found.name}\` to apply the labels; a running container keeps the old ones`],
  };
}

/** start/stop are declarative: already in the target state is a no-op, not an error. */
function stateChanger(action, desired) {
  return async function change(argv) {
    if (wantsHelp(argv)) return HELP.start;
    const { values, positionals } = parse(argv, { command: `app ${action}` });
    const selector = required(
      positionals[0],
      "<name|uuid>",
      `app ${action}`,
      `${BIN} app ${action} digivaley`,
    );
    const options = { context: values.context };
    const found = await resolveResource(selector, { ...options, type: TYPE });
    const state = health(found.status).state;

    if (desired && state === desired) {
      return { app: found.name, state, unchanged: true, note: `already ${desired} (no-op)` };
    }
    // The wrapped CLI answers with a plain-text message, not JSON.
    await coolify(["app", action, found.uuid], { ...options, json: false });
    return {
      app: found.name,
      action,
      previous: state,
      help: [`Run \`${BIN} app get ${found.name}\` to confirm the new state`],
    };
  };
}

export const appCommand = makeDispatcher(
  "app",
  {
    list,
    get,
    logs,
    env,
    set,
    create,
    domain,
    labels,
    task: taskCommand,
    start: stateChanger("start", "running"),
    stop: stateChanger("stop", "exited"),
    restart: stateChanger("restart", null),
  },
  {
    fallback: "list",
    summary: {
      list: "List applications with their health",
      get: "Show one application by name or uuid",
      logs: "Recent container logs: redacted, collapsed, --grep to filter",
      env: "List environment variables; `env set KEY=VALUE` / `env delete KEY` to change them",
      set: "Change deploy hooks, health check, watch paths, auto-deploy, webhook secret",
      create: "Create an application from a git repository",
      domain: "Show or change the domains an application serves (`--clear` removes them all)",
      labels: "Show or edit container labels (`--add`, `--remove`, `--set-file`)",
      task: "Scheduled tasks: `task list`, `create`, `enable`, `disable`",
      start: "Start an application (idempotent)",
      stop: "Stop an application (idempotent)",
      restart: "Restart an application",
    },
  },
);
