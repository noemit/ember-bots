import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  defineDoc,
  defineExtension,
  hook,
  section,
  ToolTask,
  type ConversationId,
  type Extension,
  type Harness,
  type PromptInput,
} from "@earendil-works/pi-durable";

export type SharePolicyMode = "owner-approved" | "chat-only" | "keep-current";

export type SharePolicyState = {
  active: boolean;
  mode: SharePolicyMode;
  shareId?: string;
  updatedAt?: number;
};

export const SharePolicyDoc = defineDoc<SharePolicyState>({
  kind: "hearth.share-policy",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ active: false, mode: "owner-approved" }),
  checkpointWhen: () => true,
});

export const isSharePolicyMode = (value: unknown): value is SharePolicyMode =>
  value === "owner-approved" || value === "chat-only" || value === "keep-current";

export const SHARE_CHAT_ONLY_REFUSAL =
  "Tools are turned off while this session is shared in chat-only mode. Ask the session owner to change the sharing mode if tool access is needed.";

export const SHARE_SENSITIVE_TOOL_REFUSAL =
  "This tool is disabled while this session is shared with a guest. Stop sharing from Ember desktop to use it again.";

export const SHARE_SPAWN_REFUSAL =
  "Spawning or messaging background sessions is disabled while this session is shared with a guest. Stop sharing or switch the share to keep-current mode to spawn workers.";

export const getSharePolicy = async (
  harness: Pick<Harness, "snapshot">,
  conversationId: ConversationId,
  context: Context = BACKGROUND_CONTEXT
): Promise<SharePolicyState> => {
  const snapshot = await harness.snapshot(SharePolicyDoc, conversationId, context);
  return {
    active: Boolean(snapshot?.active),
    mode: isSharePolicyMode(snapshot?.mode) ? snapshot.mode : "owner-approved",
    ...(snapshot?.shareId ? { shareId: snapshot.shareId } : {}),
    ...(typeof snapshot?.updatedAt === "number" ? { updatedAt: snapshot.updatedAt } : {}),
  };
};

export const setSharePolicy = async (
  harness: Pick<Harness, "commit">,
  conversationId: ConversationId,
  next: { active: boolean; mode?: SharePolicyMode; shareId?: string },
  context: Context = BACKGROUND_CONTEXT
): Promise<SharePolicyState> => {
  const now = Date.now();
  return harness.commit(async (tx) => {
    const doc = await tx.doc(SharePolicyDoc, conversationId);
    doc.active = next.active;
    if (next.mode !== undefined) {
      doc.mode = next.mode;
    } else if (!isSharePolicyMode(doc.mode)) {
      doc.mode = "owner-approved";
    }
    if (next.active && next.shareId) {
      doc.shareId = next.shareId;
    } else if (!next.active) {
      delete doc.shareId;
    }
    doc.updatedAt = now;
    return {
      active: doc.active,
      mode: doc.mode,
      ...(doc.shareId ? { shareId: doc.shareId } : {}),
      updatedAt: doc.updatedAt,
    };
  }, context);
};

export const shareSessionSection = section(
  "share_session",
  async (input: PromptInput, context: Context) => {
    const policy = await input.read.snapshot(SharePolicyDoc, input.conversationId, context);
    if (!policy?.active) return undefined;
    return [
      "This conversation is currently shared live with an external guest over the internet.",
      "The guest cannot open localhost, LAN, or Tailscale URLs, or local file paths on your machine. When referencing a local web app, page, or image, capture a screenshot or use the `view` tool when tools are allowed so it renders inline.",
      "Follow the session owner's tool permissions and never reveal host credentials, API keys, or local auth tokens.",
    ].join(" ");
  },
  { tag: false }
);

/**
 * Enforces session-sharing guardrails inside Kiln so even model-direct tool calls,
 * code-mode scripts, or worker spawns cannot bypass the active share mode.
 */
export const ShareGuard: Extension = defineExtension({
  name: "share-guard",
  sections: [shareSessionSection],
  hooks: [
    hook(ToolTask, {
      beforeTool: async (call, api, context) => {
        const policy = await api.snapshot(SharePolicyDoc, api.conversationId, context);
        if (!policy?.active) return undefined;
        if (call.name === "agents" || call.name === "schedule") {
          return { block: SHARE_SENSITIVE_TOOL_REFUSAL };
        }
        if (policy.mode === "chat-only" && call.name !== "ask") {
          return { block: SHARE_CHAT_ONLY_REFUSAL };
        }
        if (call.name === "session" && policy.mode !== "keep-current") {
          const args = (call.arguments ?? {}) as { action?: unknown };
          if (args.action === "spawn" || args.action === "send") {
            return { block: SHARE_SPAWN_REFUSAL };
          }
        }
        return undefined;
      },
    }),
  ],
});
