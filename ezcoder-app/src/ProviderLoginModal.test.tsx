// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  authApiKey,
  authOAuthCancel,
  authOAuthCode,
  authOAuthStart,
  authSetBaseUrl,
  openRouterCatalog,
  antigravityStatus,
  openUrl,
  subscribe,
  type AuthProvider,
  type SidecarEvent,
} from "./agent";
import { ProviderLoginModal } from "./ProviderLoginModal";

vi.mock("./agent", () => ({
  openUrl: vi.fn(),
  authApiKey: vi.fn(),
  authOAuthStart: vi.fn(),
  authOAuthCode: vi.fn(),
  authOAuthCancel: vi.fn(),
  authLogout: vi.fn(),
  authSetBaseUrl: vi.fn(),
  openRouterCatalog: vi.fn(),
  antigravityStatus: vi.fn(),
  subscribe: vi.fn(() => () => {}),
}));

const authApiKeyMock = vi.mocked(authApiKey);
const authSetBaseUrlMock = vi.mocked(authSetBaseUrl);
const catalogMock = vi.mocked(openRouterCatalog);

const OPENROUTER: AuthProvider = {
  value: "openrouter",
  label: "OpenRouter",
  description: "multi-provider gateway",
  methods: ["apikey"],
  apiKeyLabel: "OpenRouter",
  allowCustomBaseUrl: true,
  defaultBaseUrl: "https://openrouter.ai/api/v1",
  connected: false,
  connectedMethods: [],
};

beforeEach(() => {
  catalogMock.mockResolvedValue({
    synced: false,
    count: 0,
    baseUrl: "https://openrouter.ai/api/v1",
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("offers Gemini only as a Google AI Studio key and explains credits and overages", async () => {
  authApiKeyMock.mockResolvedValue(undefined);
  render(
    <ProviderLoginModal
      provider={{
        value: "gemini",
        label: "Gemini",
        description: "Gemini",
        methods: ["apikey"],
        apiKeyLabel: "Google AI Studio",
        connected: false,
        connectedMethods: [],
        methodGuidance: [
          {
            method: "apikey",
            label: "Google AI Studio API key",
            billing:
              "Eligible Google Developer Program credits may offset Gemini API charges; usage beyond those credits can cost extra.",
            when: "Create a Google AI Studio API key. EZ Coder does not set up billing.",
          },
        ],
      }}
      onClose={vi.fn()}
      onChanged={vi.fn()}
    />,
  );
  expect(screen.getByText("Google AI Studio API key")).toBeTruthy();
  expect(screen.getByText(/Google Developer Program credits.*can cost extra/)).toBeTruthy();
  expect(screen.getByText(/does not set up billing/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /sign in/i })).toBeNull();
  fireEvent.change(screen.getByPlaceholderText("Paste your API key"), {
    target: { value: "test-ai-studio-key" },
  });
  fireEvent.click(screen.getByText("Connect"));
  await waitFor(() =>
    expect(authApiKeyMock).toHaveBeenCalledWith(
      "gemini",
      "test-ai-studio-key",
      undefined,
      undefined,
    ),
  );
  expect(authOAuthStart).not.toHaveBeenCalled();
});

describe("ProviderLoginModal — custom base URL", () => {
  it("sends the typed base URL with a new key", async () => {
    authApiKeyMock.mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<ProviderLoginModal provider={OPENROUTER} onClose={onClose} onChanged={vi.fn()} />);

    fireEvent.change(screen.getByPlaceholderText("Paste your API key"), {
      target: { value: "sk-or-1" },
    });
    fireEvent.change(screen.getByLabelText("API base URL"), {
      target: { value: "https://gw.example.com/v1" },
    });
    fireEvent.click(screen.getByText("Connect"));

    await waitFor(() =>
      expect(authApiKeyMock).toHaveBeenCalledWith(
        "openrouter",
        "sk-or-1",
        undefined,
        "https://gw.example.com/v1",
      ),
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("saves only the base URL for a connected key and drops a stale synced list", async () => {
    catalogMock.mockResolvedValueOnce({
      synced: true,
      count: 12,
      baseUrl: "https://openrouter.ai/api/v1",
    });
    catalogMock.mockResolvedValueOnce({
      synced: false,
      count: 0,
      baseUrl: "https://gw.example.com/v1",
    });
    render(
      <ProviderLoginModal
        provider={{ ...OPENROUTER, connected: true, connectedMethods: ["apikey"] }}
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />,
    );
    expect(await screen.findByText(/Model list synced from the endpoint \(12\)/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("API base URL"), {
      target: { value: "https://gw.example.com/v1" },
    });
    fireEvent.click(screen.getByText("Save base URL"));

    await waitFor(() =>
      expect(authSetBaseUrlMock).toHaveBeenCalledWith("openrouter", "https://gw.example.com/v1"),
    );
    await waitFor(() => expect(catalogMock).toHaveBeenCalledWith("reset"));
    expect(await screen.findByText(/Sync models to list what this endpoint serves/)).toBeTruthy();
  });

  it("syncs the model list and reports what was left out", async () => {
    render(
      <ProviderLoginModal
        provider={{ ...OPENROUTER, connected: true, connectedMethods: ["apikey"] }}
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />,
    );
    await screen.findByText(/Using the built-in model list/);
    catalogMock.mockResolvedValueOnce({
      synced: true,
      count: 390,
      skipped: 65,
      baseUrl: "https://openrouter.ai/api/v1",
    });

    fireEvent.click(screen.getByText("Sync models"));

    expect(
      await screen.findByText(
        "Synced 390 models from openrouter.ai (65 without tool calling left out).",
      ),
    ).toBeTruthy();
    expect(catalogMock).toHaveBeenCalledWith("sync");
  });

  it("shows no base URL field for providers that don't take one", () => {
    render(
      <ProviderLoginModal
        provider={{ ...OPENROUTER, value: "deepseek", allowCustomBaseUrl: false }}
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />,
    );

    expect(screen.queryByLabelText("API base URL")).toBeNull();
    expect(catalogMock).not.toHaveBeenCalled();
  });
});

const ANTHROPIC: AuthProvider = {
  value: "anthropic",
  label: "Anthropic",
  description: "",
  methods: ["oauth"],
  connected: false,
  connectedMethods: [],
};

function emitOAuth(type: string, attemptId: string, data = {}): void {
  const current = vi.mocked(subscribe).mock.lastCall![0];
  act(() => current({ type, data: { provider: "anthropic", attemptId, ...data } } as SidecarEvent));
}

describe("ProviderLoginModal — cancel Anthropic OAuth", () => {
  it.each(["Cancel", "Close", "Escape"])(
    "%s at Paste the code releases the attempt before closing",
    async (action) => {
      vi.mocked(authOAuthStart).mockResolvedValue(undefined);
      let finishCancel!: () => void;
      const cancellation = new Promise<void>((resolve) => {
        finishCancel = resolve;
      });
      vi.mocked(authOAuthCancel).mockReturnValueOnce(cancellation);
      const onClose = vi.fn();
      render(<ProviderLoginModal provider={ANTHROPIC} onClose={onClose} onChanged={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      const id = vi.mocked(authOAuthStart).mock.lastCall![1];
      emitOAuth("auth_need_code", id);
      expect(screen.getByPlaceholderText("Paste the code")).toBeTruthy();
      if (action === "Escape") fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      else fireEvent.click(screen.getByRole("button", { name: action }));
      await waitFor(() => expect(authOAuthCancel).toHaveBeenCalledExactlyOnceWith(id));
      expect(onClose).not.toHaveBeenCalled();
      await act(async () => finishCancel());
      expect(onClose).toHaveBeenCalledOnce();
    },
  );

  it("opens a fresh paste prompt after retry and ignores the old attempt's events", async () => {
    vi.mocked(authOAuthStart).mockResolvedValue(undefined);
    vi.mocked(authOAuthCancel).mockResolvedValue(undefined);
    vi.mocked(authOAuthCode).mockResolvedValue(undefined);
    const oldClose = vi.fn();
    const old = render(
      <ProviderLoginModal provider={ANTHROPIC} onClose={oldClose} onChanged={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const oldId = vi.mocked(authOAuthStart).mock.lastCall![1];
    emitOAuth("auth_need_code", oldId);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(oldClose).toHaveBeenCalledOnce());
    old.unmount();

    const onClose = vi.fn();
    render(<ProviderLoginModal provider={ANTHROPIC} onClose={onClose} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const newId = vi.mocked(authOAuthStart).mock.lastCall![1];
    expect(newId).not.toBe(oldId);
    emitOAuth("auth_url", oldId, { url: "https://test.invalid/stale" });
    emitOAuth("auth_error", oldId, { message: "old failure" });
    emitOAuth("auth_done", oldId);
    expect(onClose).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
    expect(screen.queryByText("old failure")).toBeNull();
    emitOAuth("auth_need_code", newId);
    const input = screen.getByPlaceholderText("Paste the code");
    fireEvent.change(input, { target: { value: "retry-code" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(authOAuthCode).toHaveBeenCalledExactlyOnceWith(newId, "retry-code");
    emitOAuth("auth_done", newId);
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("ProviderLoginModal — Antigravity through agy", () => {
  const AGY: AuthProvider = {
    value: "antigravity",
    label: "Antigravity (agy)",
    description: "Your Google AI plan through agy",
    methods: ["oauth"],
    connected: false,
    connectedMethods: [],
  };

  it("blocks Continue and says how to fix it when agy isn't installed", async () => {
    vi.mocked(antigravityStatus).mockResolvedValue({ installed: false, connected: false });
    render(<ProviderLoginModal provider={AGY} onClose={() => {}} onChanged={() => {}} />);
    await screen.findByText(/agy isn't installed/);
    expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty("disabled", true);
    expect(authOAuthStart).not.toHaveBeenCalled();
  });

  it("shows Google's suspension message instead of connecting", async () => {
    vi.mocked(antigravityStatus).mockResolvedValue({
      installed: true,
      connected: false,
      suspended: "Google disabled this account. Appeal at https://example.test/appeal",
    });
    render(<ProviderLoginModal provider={AGY} onClose={() => {}} onChanged={() => {}} />);
    await screen.findByText(/Appeal at https:\/\/example.test\/appeal/);
    expect(screen.getByRole("button", { name: "Continue" })).toHaveProperty("disabled", true);
  });

  it("connects through the sidecar when agy is installed", async () => {
    vi.mocked(antigravityStatus).mockResolvedValue({ installed: true, connected: false });
    vi.mocked(authOAuthStart).mockResolvedValue(undefined);
    render(<ProviderLoginModal provider={AGY} onClose={() => {}} onChanged={() => {}} />);
    await waitFor(() => expect(antigravityStatus).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(authOAuthStart).toHaveBeenCalledWith("antigravity", expect.any(String)),
    );
  });
});
