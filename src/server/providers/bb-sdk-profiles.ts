import type { BbSdkProviderProfile } from "./bb-sdk-accounts";
import type { SdkProviderId } from "../../shared/providers";

export const BB_SDK_PROFILES: Record<SdkProviderId, BbSdkProviderProfile> = {
  "claude-code": {
    id: "claude-code",
    bbProviderId: "claude-code",
    displayName: "Claude Code",
    defaultGroupName: "Claude Code",
    quotaError: "Claude Code не вернул квоты через BB SDK.",
  },
  "acp-opencode": {
    id: "acp-opencode",
    bbProviderId: "acp-opencode",
    displayName: "OpenCode Go",
    defaultGroupName: "OpenCode Go",
    quotaError: "OpenCode Go не вернул квоты через BB SDK.",
    quietUnauthenticated: true,
  },
};
