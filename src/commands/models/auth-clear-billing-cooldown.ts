import { resolveAgentDir } from "../../agents/agent-scope.js";
import {
  clearAuthProfileCooldown,
  ensureAuthProfileStore,
  isProfileInCooldown,
} from "../../agents/auth-profiles.js";
import { normalizeProviderId } from "../../agents/model-selection.js";
import type { RuntimeEnv } from "../../runtime.js";

export type ModelsAuthClearBillingCooldownOptions = {
  /** Provider id to clear (e.g. "anthropic"). Clears all providers if omitted. */
  provider?: string;
  /** Agent id — used to resolve the correct auth-profiles store path. */
  agent?: string;
};

/**
 * Clear billing cooldowns for one or all providers, so the agent can resume
 * without a full gateway restart after credits are topped up.
 *
 * Only removes billing/credit cooldowns. Auth and rate-limit cooldowns are
 * left intact — those require credential changes, not a credit top-up.
 */
export async function modelsAuthClearBillingCooldownCommand(
  opts: ModelsAuthClearBillingCooldownOptions,
  runtime: RuntimeEnv,
): Promise<void> {
  const agentDir = opts.agent ? resolveAgentDir(opts.agent) : undefined;
  const store = ensureAuthProfileStore(agentDir, { allowKeychainPrompt: false });

  const profileIds = Object.keys(store.profiles ?? {});
  if (profileIds.length === 0) {
    runtime.log("No auth profiles found.");
    return;
  }

  const targetProvider = opts.provider ? normalizeProviderId(opts.provider) : null;

  // Find profiles in a billing cooldown for the target provider (or all providers).
  const billingProfiles = profileIds.filter((id) => {
    const profile = store.profiles?.[id];
    if (!profile) {
      return false;
    }

    const providerMatches = targetProvider
      ? normalizeProviderId(profile.provider ?? "") === targetProvider
      : true;
    if (!providerMatches) {
      return false;
    }

    if (!isProfileInCooldown(store, id)) {
      return false;
    }

    // Only clear billing/credit cooldowns — not auth or rate-limit cooldowns.
    const stats = store.usageStats?.[id];
    const isBillingDisabled = stats?.disabledReason === "billing";
    return isBillingDisabled;
  });

  if (billingProfiles.length === 0) {
    const scope = targetProvider ? `provider "${targetProvider}"` : "any provider";
    runtime.log(`No active billing cooldowns found for ${scope}. Nothing to clear.`);
    return;
  }

  let cleared = 0;
  for (const profileId of billingProfiles) {
    await clearAuthProfileCooldown({ store, profileId, agentDir });
    runtime.log(`\u2713 Cleared billing cooldown: ${profileId}`);
    cleared++;
  }

  const providerLabel = targetProvider ? `${targetProvider} ` : "";
  runtime.log(`\n${cleared} ${providerLabel}billing cooldown${cleared === 1 ? "" : "s"} cleared.`);
  runtime.log("The agent will use the provider on the next request — no gateway restart needed.");
}
