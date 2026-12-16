// A tiny real app built from the vendored Workbench runtime + node:http glue. The HTML UI route
// and the Workbench actions call the SAME service functions and the SAME session resolution.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

// Loaded at runtime (vitest transforms the TypeScript) so the engine's tsc rootDir stays `src`;
// the templates are typechecked by their own tsconfig in v2.test.ts.
/* eslint-disable @typescript-eslint/no-explicit-any -- the template's own types live outside src */
interface RuntimeModule {
  WorkbenchError: new (code: string, message: string) => Error;
  createWorkbench: (options: any) => unknown;
  workbenchActionFactory: <S>() => <A extends ActionShape<S>>(action: A) => A;
}
interface ActionShape<S> {
  name: string;
  kind: "query" | "command";
  description: string;
  input: { jsonSchema: Record<string, unknown> };
  auth: "session" | "none";
  run(input: any, ctx: { session: S; setCookie(c: string): void; log(m: string): void }): unknown;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
const assets = new URL("../../../assets/workbench/", import.meta.url);
const { WorkbenchError, createWorkbench, workbenchActionFactory } = (await import(
  new URL("runtime.ts", assets).href
)) as RuntimeModule;
const { createNodeHandler } = (await import(new URL("node.ts", assets).href)) as {
  createNodeHandler: (
    target: unknown,
  ) => (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
};

type Session = { user: string };

/** Fake service layer shared by the UI and the actions. */
export function createService() {
  const notes: Array<{ id: number; owner: string; text: string }> = [];
  const sessions = new Map<string, string>();
  return {
    notes,
    login(user: string, password: string) {
      if (password !== "secret") throw new WorkbenchError("unauthorized", "Bad credentials.");
      const token = `t${sessions.size + 1}x${user}`;
      sessions.set(token, user);
      return token;
    },
    sessionFromCookie(cookie: string | undefined): Session | null {
      const token = /(?:^|;\s*)sid=([^;]+)/.exec(cookie ?? "")?.[1];
      const user = token ? sessions.get(token) : undefined;
      return user ? { user } : null;
    },
    addNote(session: Session, text: string) {
      if (text === "taken") throw new WorkbenchError("conflict", "Duplicate note.");
      const note = { id: notes.length + 1, owner: session.user, text };
      notes.push(note);
      return note;
    },
    listNotes(session: Session) {
      return notes.filter((n) => n.owner === session.user);
    },
  };
}

export function createV2App(
  options: { extraActions?: boolean; env?: Record<string, string | undefined> } = {},
) {
  const service = createService();
  const resolveSession = (request: Request | IncomingMessage) =>
    service.sessionFromCookie(
      request instanceof Request
        ? (request.headers.get("cookie") ?? undefined)
        : request.headers.cookie,
    );
  const defineAction = workbenchActionFactory<Session>();
  const actions = [
    defineAction({
      name: "auth.login",
      kind: "command",
      description: "Sign in with the app's real login.",
      input: {
        jsonSchema: {
          type: "object",
          properties: { user: { type: "string", minLength: 1 }, password: { type: "string" } },
          required: ["user", "password"],
        },
      },
      auth: "none",
      run(input: { user: string; password: string }, ctx) {
        const token = service.login(input.user, input.password);
        ctx.setCookie(`sid=${token}; Path=/; HttpOnly`);
        return { user: input.user };
      },
    }),
    defineAction({
      name: "notes.add",
      kind: "command",
      description: "Add a note.",
      input: {
        jsonSchema: {
          type: "object",
          properties: { text: { type: "string", minLength: 1, maxLength: 50 } },
          required: ["text"],
        },
      },
      auth: "session",
      run: (input: { text: string }, ctx) => {
        ctx.log(`adding for ${ctx.session.user}`);
        return service.addNote(ctx.session, input.text);
      },
    }),
    defineAction({
      name: "notes.list",
      kind: "query",
      description: "List my notes.",
      input: { jsonSchema: { type: "object", properties: {} } },
      auth: "session",
      run: (_input: unknown, ctx) => ({ items: service.listNotes(ctx.session) }),
    }),
    ...(options.extraActions
      ? [
          defineAction({
            name: "notes.count",
            kind: "query",
            description: "Count notes.",
            input: { jsonSchema: { type: "object" } },
            auth: "session",
            run: (_input: unknown, ctx) => service.listNotes(ctx.session).length,
          }),
        ]
      : []),
  ];
  const workbench = createWorkbench({
    app: "notes-fixture",
    actions,
    resolveSession,
    ...(options.env && { env: options.env }),
  });
  const handle = createNodeHandler(workbench);
  const server: Server = createServer(async (req, res) => {
    if (await handle(req, res)) return;
    // The UI route reads through the same service and session code.
    const session = resolveSession(req);
    res.setHeader("content-type", "text/html");
    res.end(
      session
        ? `<ul>${service
            .listNotes(session)
            .map((n) => `<li>${n.text}</li>`)
            .join("")}</ul>`
        : "<p>Sign in</p>",
    );
  });
  return { server, service };
}

export async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}
