import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { antigravity } from "./antigravity";
import { codex, resetCodex } from "./codex";
import { kimi } from "./kimi";
import { providerContract } from "../shared/host-contract";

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
