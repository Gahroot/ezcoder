/**
 * Whether this CLI run may update EZ Coder in the background. Never on a Fleet
 * machine's own processes: `node …` (the node updates only when the controller asks,
 * with its busy check and version pin), a hosted goal (`goals run --headless`) and
 * machine-readable workers (`--json`). A background `npm install -g` there could
 * replace files under running work or move the machine past the controller.
 */
export function autoUpdateAllowed(argv: readonly string[]): boolean {
  const args = argv.slice(2);
  const command = args.find((a) => !a.startsWith("-"));
  if (command === "node") return false;
  if (command === "goals" && args.includes("--headless")) return false;
  if (args.includes("--json")) return false;
  return true;
}
