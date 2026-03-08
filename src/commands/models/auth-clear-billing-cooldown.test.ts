import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthProfileStore } from "../../agents/auth-profiles/types.js";
import type { RuntimeEnv } from "../../runtime.js";
import { modelsAuthClearBillingCooldownCommand } from "./auth-clear-billing-cooldown.js";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock("../../agents/auth-profiles.js", () => ({
  ensureAuthProfileStore: vi.fn(),
  isProfileInCooldown: vi.fn(),
  clearAuthProfileCooldown: vi.fn(),
}));

vi.mock("../../agents/agent-scope.js", () => ({
  resolveAgentDir: vi.fn((id: string) => `/mock/agents/${id}`),
}));

vi.mock("../../agents/model-selection.js", () => ({
  normalizeProviderId: vi.fn((id: string) => id.toLowerCase()),
}));

import {
  clearAuthProfileCooldown,
  ensureAuthProfileStore,
  isProfileInCooldown,
} from "../../agents/auth-profiles.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeStore(overrides: Partial<AuthProfileStore> = {}): AuthProfileStore {
  return {
    profiles: {
      "anthropic:default": { provider: "anthropic" },
      "openai:default": { provider: "openai" },
    },
    usageStats: {
      "anthropic:default": {
        errorCount: 1,
        disabledReason: "billing",
        disabledUntil: Date.now() + 3_600_000,
        lastFailureAt: Date.now(),
      },
    },
    ...overrides,
  } as AuthProfileStore;
}

function makeRuntime(): { log: ReturnType<typeof vi.fn> } & RuntimeEnv {
  return { log: vi.fn() } as unknown as { log: ReturnType<typeof vi.fn> } & RuntimeEnv;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("modelsAuthClearBillingCooldownCommand", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("clears billing cooldown for the specified provider", async () => {
    const store = makeStore();
    vi.mocked(ensureAuthProfileStore).mockReturnValue(store);
    vi.mocked(isProfileInCooldown).mockImplementation((_store, id) => id === "anthropic:default");
    vi.mocked(clearAuthProfileCooldown).mockResolvedValue(undefined);

    const runtime = makeRuntime();
    await modelsAuthClearBillingCooldownCommand({ provider: "anthropic" }, runtime);

    expect(clearAuthProfileCooldown).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: "anthropic:default" }),
    );
    expect(runtime.log).toHaveBeenCalledWith(expect.stringContaining("Cleared billing cooldown"));
    expect(runtime.log).toHaveBeenCalledWith(expect.stringContaining("no gateway restart needed"));
  });

  it("does NOT touch other providers when provider is specified", async () => {
    const store = makeStore();
    vi.mocked(ensureAuthProfileStore).mockReturnValue(store);
    vi.mocked(isProfileInCooldown).mockImplementation((_store, id) => id === "anthropic:default");
    vi.mocked(clearAuthProfileCooldown).mockResolvedValue(undefined);

    const runtime = makeRuntime();
    await modelsAuthClearBillingCooldownCommand({ provider: "anthropic" }, runtime);

    const clearedIds = vi.mocked(clearAuthProfileCooldown).mock.calls.map((c) => c[0].profileId);
    expect(clearedIds).not.toContain("openai:default");
  });

  it("clears all providers when no provider is specified", async () => {
    const store = makeStore({
      profiles: {
        "anthropic:default": { provider: "anthropic" },
        "openai:default": { provider: "openai" },
      },
      usageStats: {
        "anthropic:default": {
          errorCount: 1,
          disabledReason: "billing",
          disabledUntil: Date.now() + 3_600_000,
          lastFailureAt: Date.now(),
        },
        "openai:default": {
          errorCount: 1,
          disabledReason: "billing",
          disabledUntil: Date.now() + 3_600_000,
          lastFailureAt: Date.now(),
        },
      },
    } as Partial<AuthProfileStore>);

    vi.mocked(ensureAuthProfileStore).mockReturnValue(store);
    vi.mocked(isProfileInCooldown).mockReturnValue(true);
    vi.mocked(clearAuthProfileCooldown).mockResolvedValue(undefined);

    const runtime = makeRuntime();
    await modelsAuthClearBillingCooldownCommand({}, runtime);

    expect(clearAuthProfileCooldown).toHaveBeenCalledTimes(2);
  });

  it("does NOT clear auth or rate-limit cooldowns", async () => {
    const store = makeStore({
      usageStats: {
        "anthropic:default": {
          errorCount: 1,
          disabledReason: "auth", // auth — not billing
          disabledUntil: Date.now() + 3_600_000,
          lastFailureAt: Date.now(),
        },
      },
    } as Partial<AuthProfileStore>);

    vi.mocked(ensureAuthProfileStore).mockReturnValue(store);
    vi.mocked(isProfileInCooldown).mockReturnValue(true);
    vi.mocked(clearAuthProfileCooldown).mockResolvedValue(undefined);

    const runtime = makeRuntime();
    await modelsAuthClearBillingCooldownCommand({ provider: "anthropic" }, runtime);

    expect(clearAuthProfileCooldown).not.toHaveBeenCalled();
    expect(runtime.log).toHaveBeenCalledWith(expect.stringContaining("Nothing to clear"));
  });

  it("reports nothing to clear when no billing cooldowns are active", async () => {
    const store = makeStore({ usageStats: {} });
    vi.mocked(ensureAuthProfileStore).mockReturnValue(store);
    vi.mocked(isProfileInCooldown).mockReturnValue(false);

    const runtime = makeRuntime();
    await modelsAuthClearBillingCooldownCommand({ provider: "anthropic" }, runtime);

    expect(clearAuthProfileCooldown).not.toHaveBeenCalled();
    expect(runtime.log).toHaveBeenCalledWith(expect.stringContaining("Nothing to clear"));
  });

  it("handles empty profiles gracefully", async () => {
    vi.mocked(ensureAuthProfileStore).mockReturnValue({ profiles: {} } as AuthProfileStore);

    const runtime = makeRuntime();
    await modelsAuthClearBillingCooldownCommand({}, runtime);

    expect(clearAuthProfileCooldown).not.toHaveBeenCalled();
    expect(runtime.log).toHaveBeenCalledWith(expect.stringContaining("No auth profiles"));
  });
});

describe("formatBillingErrorMessage recovery hint", () => {
  it("includes the recovery command in the error message", async () => {
    const { formatBillingErrorMessage } =
      await import("../../agents/pi-embedded-helpers/errors.js");
    const msg = formatBillingErrorMessage("anthropic", "claude-sonnet-4-6");
    expect(msg).toContain("clear-billing-cooldown anthropic");
    expect(msg).toContain("billing error");
  });

  it("uses generic recovery command when no provider is given", async () => {
    const { formatBillingErrorMessage } =
      await import("../../agents/pi-embedded-helpers/errors.js");
    const msg = formatBillingErrorMessage();
    expect(msg).toContain("clear-billing-cooldown");
    expect(msg).not.toContain("clear-billing-cooldown "); // no trailing provider
  });
});
