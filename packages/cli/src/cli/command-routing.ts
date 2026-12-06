export type CliSubcommandName =
  | "pixel"
  | "mcp"
  | "login"
  | "logout"
  | "sessions"
  | "telegram"
  | "serve"
  | "doctor"
  | "acp"
  | "antigravity"
  | "agent-home-login"
  | "agent-home"
  | "validate"
  | "node"
  | "fleet"
  | "cloud"
  | "goals"
  | "workbench";

export type CliCommandRouteResult =
  | { kind: "handled"; subcommand: CliSubcommandName }
  | { kind: "continue" }
  | { kind: "main"; subcommand: string | undefined };

type SubcommandHandler = () => void;

export interface CliCommandRoutingOptions {
  argv: string[];
  printHelp: () => void;
  exit: (code: number) => never;
  handlers: Record<CliSubcommandName, SubcommandHandler>;
}

const SUBCOMMANDS_THAT_KEEP_ARGV: ReadonlySet<CliSubcommandName> = new Set([
  "pixel",
  "mcp",
  "login",
  "logout",
  "telegram",
  "doctor",
  "agent-home-login",
]);

/** Subcommands that print their own usage for a `help` action. */
const SUBCOMMANDS_WITH_OWN_HELP: ReadonlySet<CliSubcommandName> = new Set([
  "validate",
  "node",
  "fleet",
  "cloud",
  "goals",
  "workbench",
  "antigravity",
]);

function isCliSubcommandName(value: string | undefined): value is CliSubcommandName {
  return (
    value === "pixel" ||
    value === "mcp" ||
    value === "login" ||
    value === "logout" ||
    value === "sessions" ||
    value === "telegram" ||
    value === "serve" ||
    value === "doctor" ||
    value === "acp" ||
    value === "antigravity" ||
    value === "agent-home-login" ||
    value === "agent-home" ||
    value === "validate" ||
    value === "node" ||
    value === "fleet" ||
    value === "cloud" ||
    value === "goals" ||
    value === "workbench"
  );
}

function stripSubcommandArg(argv: string[]): void {
  argv.splice(2, 1);
}

/**
 * Routes the early CLI command layer before parseArgs handles normal flags.
 *
 * This intentionally preserves the legacy startup contract:
 * - -h/--help prints top-level help and exits before subcommands, except for the
 *   fleet-style commands (validate, node, fleet, cloud, goals), which show their own usage;
 * - selected subcommands remove their command token before their mode parser runs;
 * - `continue` is not a standalone handler, it only toggles the later TUI resume path.
 */
export function routeCliCommandInput(options: CliCommandRoutingOptions): CliCommandRouteResult {
  const { argv, printHelp, exit, handlers } = options;

  const subcommand = argv[2];

  // Commands with their own usage page answer `--help` themselves
  // (`ezcoder fleet run --help` shows the fleet commands, not the chat flags).
  if (
    isCliSubcommandName(subcommand) &&
    SUBCOMMANDS_WITH_OWN_HELP.has(subcommand) &&
    (argv.includes("--help") || argv.includes("-h"))
  ) {
    // Same shape the handler gets for `ezcoder <command> help` (command token stripped).
    argv.splice(2, argv.length - 2, "help");
    handlers[subcommand]();
    return { kind: "handled", subcommand };
  }

  if (argv.includes("--help") || argv.includes("-h")) {
    printHelp();
    exit(0);
  }

  if (isCliSubcommandName(subcommand)) {
    if (!SUBCOMMANDS_THAT_KEEP_ARGV.has(subcommand)) {
      stripSubcommandArg(argv);
    }
    handlers[subcommand]();
    return { kind: "handled", subcommand };
  }

  if (subcommand === "continue") {
    stripSubcommandArg(argv);
    return { kind: "continue" };
  }

  return { kind: "main", subcommand };
}
