import type { BbSdkProviderProfile } from "./bb-sdk-adapter";
import type { SdkProviderId } from "./provider-contract";

export const BB_SDK_PROFILES: Record<SdkProviderId, BbSdkProviderProfile> = {
  "claude-code": {
    id: "claude-code",
    bbProviderId: "claude-code",
    displayName: "Claude Code",
    defaultGroupName: "Claude Code",
    quotaError: "Claude Code не вернул квоты через BB SDK.",
  },
};
