import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { antigravity } from "./antigravity-host";
import { codex, resetCodex } from "./codex-host";
import { kimi } from "./kimi-host";
import { providerContract } from "./provider-contract";

const adapters = { agy: antigravity, codex, kimi };

export default experimental_defineHostEntry({
  contract: providerContract,
  handlers: {
    resetCodex: ({ email, key }, context) =>
      resetCodex(email, key, AbortSignal.any([context.signal, context.lifecycle.signal])),
    profile: ({ provider }, context) =>
      adapters[provider].profile(AbortSignal.any([context.signal, context.lifecycle.signal])),
    quota: ({ provider, email }, context) =>
      adapters[provider].quota(email, AbortSignal.any([context.signal, context.lifecycle.signal])),
  },
});
