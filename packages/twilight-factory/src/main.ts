import { readFileSync } from "node:fs";
import { createRequire, flushCompileCache } from "node:module";
import { Argument, Command } from "commander";
import type { CreateAgentSessionRuntimeFactory } from "@earendil-works/pi-coding-agent";
import { stageClaudeExecutable } from "./claude-executable.js";

const require = createRequire(import.meta.url);
const { version, description } = require("../package.json") as {
  version: string;
  description: string;
};

// With no last-seen version, Pi takes it for a fresh install and shows no changelog.
const OVERRIDES = {
  defaultProvider: "claude-bridge",
  defaultModel: "claude-opus-5-5",
  quietStartup: true,
  lastChangelogVersion: undefined,
  extensionChangelogVersions: undefined,
} as const;

const program = new Command("tf").description(description).version(version);

program
  .command("context")
  .description("print what twilight factory is, how it works and the rules agents follow")
  .action(() => {
    process.stdout.write(readFileSync(new URL("../docs/context.md", import.meta.url), "utf8"));
  });

program
  .command("state")
  .description("print the state tf derives for this repository, changing nothing")
  .requiredOption("--json", "as JSON")
  .action(async () => {
    const { snapshot } = await import("./state.js");
    process.stdout.write(`${JSON.stringify(await snapshot(process.cwd()), null, 2)}\n`);
  });

program
  .command("issue <number>")
  .description("print one issue with its body and comments, changing nothing")
  .requiredOption("--json", "as JSON")
  .action(async (number: string) => {
    const { issue } = await import("./state.js");
    process.stdout.write(`${JSON.stringify(await issue(process.cwd(), Number(number)), null, 2)}\n`);
  });

program
  .command("fixer")
  .description("start the red fixer's worktree when main needs one and print its phase, and the prompt for a new fixer")
  .requiredOption("--json", "as JSON")
  .option("--working", "the caller's fixer is at work")
  .action(async ({ working }: { working?: boolean }) => {
    const { fixer } = await import("./state.js");
    process.stdout.write(`${JSON.stringify(await fixer(process.cwd(), working === true), null, 2)}\n`);
  });

program
  .command("release")
  .description("cut the release the release button offers, at the last green commit <sha>")
  .argument("<sha>", "the last green commit, as `tf state --json` offers it")
  .action(async (sha: string) => {
    const { cutRelease } = await import("./state.js");
    try {
      process.stdout.write(`${await cutRelease(process.cwd(), sha)}\n`);
    } catch (error) {
      process.stderr.write(`tf: couldn't release: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
  });

program
  .command("follow-up <number>")
  .description("for the issue's stopped agent: comment on the issue and print the next agent's task, or hand the issue to Kevin")
  .requiredOption("--json", "as JSON")
  .action(async (number: string) => {
    const { followUp } = await import("./follow-up.js");
    process.stdout.write(`${JSON.stringify(await followUp(process.cwd(), Number(number)), null, 2)}\n`);
  });

program
  .command("prompt")
  .description("print the task of the agent a start request asks for, changing nothing")
  .addArgument(new Argument("<kind>").choices(["issue", "pr"]))
  .argument("<number>")
  .action(async (kind: "issue" | "pr", number: string) => {
    const [gh, { agentPrompt }, { githubRepo }, { githubToken }] = await Promise.all([
      import("twilight-gh"),
      import("./agent-prompt.js"),
      import("./github-repo.js"),
      import("./token.js"),
    ]);
    const token = await githubToken(({ userCode, verificationUri }) => {
      process.stderr.write(`sign in to GitHub: enter ${userCode} at ${verificationUri}\n`);
    });
    process.stdout.write(await agentPrompt(gh.client(token), await githubRepo(process.cwd()), kind, Number(number)));
  });

program
  .command("conflicts")
  .description("mark each conflicting pull request's head on GitHub and print the conflict resolver task for each one newly marked")
  .requiredOption("--json", "as JSON")
  .action(async () => {
    const { conflicts } = await import("./state.js");
    process.stdout.write(`${JSON.stringify(await conflicts(process.cwd()), null, 2)}\n`);
  });

program
  .command("approve <pr>")
  .description("approve a draft waiting on Kevin's approval: mark it ready, then auto-merge takes over")
  .action(async (pr: string) => {
    const { approve } = await import("./answer.js");
    await approve(process.cwd(), Number(pr));
  });

program
  .command("reject <pr>")
  .description("reject a draft waiting on Kevin's approval: close it with a comment")
  .action(async (pr: string) => {
    const { reject } = await import("./answer.js");
    await reject(process.cwd(), Number(pr));
  });

program
  .command("status")
  .description("print the state of main, the open issues, the pull requests and the recent runs, changing nothing")
  .action(async () => {
    const { report } = await import("./state.js");
    process.stdout.write(`${(await report(process.cwd())).join("\n")}\n`);
  });

program
  .command("dispatch")
  .description("start a tests run on main, as tf's own runs start")
  .addArgument(new Argument("<kind>").choices(["plain", "measured"]))
  .action(async (kind: "plain" | "measured") => {
    const { dispatch } = await import("./state.js");
    await dispatch(process.cwd(), kind);
  });

program
  .command("auto")
  .description("turn auto mode on or off in .twilightfactory.toml")
  .addArgument(new Argument("<switch>").choices(["on", "off"]))
  .action(async (on: "on" | "off") => {
    const { setAutoAgents } = await import("./config.js");
    await setAutoAgents(process.cwd(), on === "on");
  });

program
  .command("active")
  .description("print the Claude Code session tf's loop lets write in this repository, changing nothing")
  .requiredOption("--json", "as JSON")
  .action(async () => {
    const [{ askLoop }, { githubRepo }] = await Promise.all([import("./active-session.js"), import("./github-repo.js")]);
    const { body } = await askLoop(await githubRepo(process.cwd()), "GET", "/active");
    process.stdout.write(`${JSON.stringify(body)}\n`);
  });

program
  .command("write <action>")
  .description("ask tf's loop whether this Claude Code session may make a write, like starting an agent")
  .requiredOption("--session <pid>", "the Claude Code process asking")
  .action(async (action: string, { session }: { session: string }) => {
    const [{ askLoop }, { githubRepo }] = await Promise.all([import("./active-session.js"), import("./github-repo.js")]);
    const repo = await githubRepo(process.cwd());
    const answer = await askLoop(repo, "POST", `/write/${action}?session=${encodeURIComponent(session)}`).catch(() => undefined);
    // Exit 2: no loop answers, as before a session has started one. The mod writes then, as it did before the loop judged.
    if (!answer) {
      process.stderr.write(`tf: no loop answers for ${repo}\n`);
      process.exitCode = 2;
      return;
    }
    const { status, body } = answer;
    if (status === 200) { return; }
    process.stderr.write(body.readOnly ? `tf: read-only: session ${body.session} is active\n` : `tf: ${body.error}\n`);
    process.exitCode = 1;
  });

program
  .command("run")
  .description("run tf's loop with no screen, printing what it does")
  .action(async () => {
    const { run } = await import("./run.js");
    run(process.cwd());
  });

program.action(async () => {
  // Pi and the extension are about 2000 modules; `tf context`, `--help` and `--version` don't need them.
  const [
    {
      createAgentSessionFromServices,
      createAgentSessionRuntime,
      createAgentSessionServices,
      getAgentDir,
      InteractiveMode,
      SessionManager,
      SettingsManager,
    },
    { default: tfExtension },
    { reloadable },
  ] = await Promise.all([import("@earendil-works/pi-coding-agent"), import("./extension.js"), import("./hot-reload.js")]);
  const extension = reloadable(tfExtension);
  const claudeExecutable = stageClaudeExecutable();
  if (claudeExecutable) { process.env.CLAUDE_BRIDGE_CLAUDE_EXECUTABLE ??= claudeExecutable; }
  const startCwd = process.cwd();
  const startAgentDir = getAgentDir();

  const createRuntime: CreateAgentSessionRuntimeFactory = async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
    const settingsManager = SettingsManager.create(cwd, agentDir);
    // Pi rebuilds `settings` from disk on reload, save and trust changes, dropping applyOverrides.
    let settings = { ...(settingsManager as unknown as { settings: object }).settings, ...OVERRIDES };
    Object.defineProperty(settingsManager, "settings", {
      get: () => settings,
      set: (next: object) => {
        settings = { ...next, ...OVERRIDES };
      },
    });
    // With the versions blanked, Pi would record them on every start, rewriting settings.json in place
    // while another Pi may be reading it (#354).
    settingsManager.setLastChangelogVersion = () => undefined;
    settingsManager.setExtensionChangelogVersion = () => undefined;
    const services = await createAgentSessionServices({
      cwd,
      agentDir,
      settingsManager,
      resourceLoaderOptions: {
        additionalExtensionPaths: [require.resolve("pi-claude-bridge/src/index.ts"), require.resolve("pi-subagents")],
        extensionFactories: [{ name: "twilightfactory", factory: extension, hidden: true }],
      },
    });
    return {
      ...(await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent })),
      services,
      diagnostics: services.diagnostics,
    };
  };

  const runtime = await createAgentSessionRuntime(createRuntime, {
    cwd: startCwd,
    agentDir: startAgentDir,
    sessionManager: SessionManager.create(startCwd),
  });
  const interactive = new InteractiveMode(runtime).run();
  // Node writes the compile cache only when the process exits cleanly; a tf ended by SIGKILL or a closed
  // terminal would leave it empty, and every start would compile Pi's 2000 modules again (#274).
  // Pi and the extensions are loaded by now. Writing them costs about 60ms when cold and nothing when warm.
  setTimeout(flushCompileCache, 0);
  await interactive;
});

await program.parseAsync();
