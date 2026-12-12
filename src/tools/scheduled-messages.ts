import { z } from "zod";
import type { RegisterFn } from "@/types.ts";

const accountId = z.number().int().positive().describe("The account ID");
const conversationId = z.number().int().positive().describe("Conversation display ID");
const scheduledAt = z.iso.datetime({ offset: true }).describe("ISO 8601 datetime with timezone");
const templateParams = z.object({
  name: z.string().min(1),
  category: z.string().min(1),
  language: z.string().min(1),
  processed_params: z.object({
    body: z.record(z.string(), z.string()).optional(),
    header: z.record(z.string(), z.string()).optional(),
    footer: z.record(z.string(), z.string()).optional(),
    buttons: z.array(z.object({
      type: z.string(),
      parameter: z.string().optional(),
    })).optional(),
  }),
});
const conditions = z.object({
  no_contact_reply: z.boolean().optional(),
  conversation_open: z.boolean().optional(),
  same_kanban_stage: z.boolean().optional(),
  kanban_item_id: z.number().int().positive().optional(),
  funnel_id: z.number().int().positive().optional(),
  kanban_stage: z.string().min(1).optional(),
});

type Conversation = {
  id: number;
  account_id: number;
  inbox_id: number;
  status: string;
  meta?: { sender?: { blocked?: boolean } };
};
type Inbox = {
  id: number;
  channel_type: string;
  provider?: string;
  message_templates?: { name: string; language: string; status: string; category: string }[];
};
type Schedule = {
  title?: string;
  status?: string;
  template_params?: { name?: string };
  scheduled_at?: number;
};

export const register: RegisterFn = (server, client) => {
  const base = (accountId: number, conversationId: number) =>
    `/api/v1/accounts/${accountId}/conversations/${conversationId}/scheduled_messages`;

  server.registerTool(
    "scheduled_messages_list",
    {
      title: "List Scheduled Messages",
      description: "[StackLab] List scheduled messages for a conversation",
      inputSchema: { account_id: accountId, conversation_id: conversationId },
      annotations: { readOnlyHint: true },
    },
    async ({ account_id, conversation_id }) => {
      const result = await client.get(base(account_id, conversation_id));
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.registerTool(
    "scheduled_messages_window_status",
    {
      title: "Check Scheduled Message Window",
      description: "[StackLab 2.9.9] Read-only WhatsApp reply-window forecast; not proof of consent or delivery.",
      inputSchema: {
        account_id: accountId,
        conversation_id: conversationId,
        scheduled_at: scheduledAt,
      },
      annotations: { readOnlyHint: true },
    },
    async ({ account_id, conversation_id, scheduled_at }) => {
      const result = await client.get(`${base(account_id, conversation_id)}/window_status`, { scheduled_at });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.registerTool(
    "scheduled_messages_create",
    {
      title: "Create Scheduled Message",
      description:
        "[StackLab 2.9.9] Schedule an outgoing message or approved WhatsApp template. Confirm authorization, consent, opt-out and frequency policies independently; native scheduling alone does not enforce the BlueConnect campaign gateway policies.",
      inputSchema: {
        account_id: accountId,
        conversation_id: conversationId,
        inbox_id: z.number().int().positive().optional().describe("Must match conversation; otherwise derived by read"),
        content: z.string().optional().describe("Message text or rendered template preview"),
        scheduled_at: scheduledAt,
        title: z.string().min(1).optional().describe("Stable unique title for deduplication"),
        message_type: z.literal("outgoing").optional(),
        template_params: templateParams.optional(),
        conditions: conditions.optional(),
      },
    },
    async ({ account_id, conversation_id, inbox_id, message_type: _messageType, ...body }) => {
      if (Date.parse(body.scheduled_at) <= Date.now()) {
        throw new Error("scheduled_at must be in the future");
      }
      if (!body.content?.trim() && !body.template_params) {
        throw new Error("Provide content or template_params");
      }
      if (body.conditions?.same_kanban_stage && !body.conditions.kanban_stage) {
        throw new Error("same_kanban_stage requires kanban_stage");
      }
      const conversation = await client.get<Conversation>(
        `/api/v1/accounts/${account_id}/conversations/${conversation_id}`,
      );
      if (conversation.id !== conversation_id || conversation.account_id !== account_id ||
          !Number.isInteger(conversation.inbox_id) || conversation.inbox_id <= 0 ||
          (inbox_id !== undefined && inbox_id !== conversation.inbox_id)) {
        throw new Error("Conversation account or inbox mismatch");
      }
      if (conversation.meta?.sender?.blocked === true) {
        throw new Error("Contact is blocked");
      }
      if (body.template_params) {
        // BlueConnect managed lane has one canonical Odoo/n8n dispatcher.
        // Native template scheduling would bypass its shared suppression and frequency gates.
        if (account_id === 64 && conversation.inbox_id === 351) {
          throw new Error("BlueConnect managed templates require the canonical Odoo/WhatsApp OPS scheduling path");
        }
        if (conversation.meta?.sender?.blocked !== false || conversation.status !== "open") {
          throw new Error("Template scheduling requires an open conversation and verified unblocked contact");
        }
        if (!body.title) throw new Error("Template scheduling requires a stable deduplication title");
        const inbox = await client.get<Inbox>(`/api/v1/accounts/${account_id}/inboxes/${conversation.inbox_id}`);
        const tpl = body.template_params;
        if (inbox.id !== conversation.inbox_id || inbox.channel_type !== "Channel::Whatsapp" ||
            inbox.provider !== "whatsapp_cloud" ||
            !inbox.message_templates?.some(t => t.name === tpl.name &&
              t.language.toLowerCase() === tpl.language.toLowerCase() &&
              t.category.toUpperCase() === tpl.category.toUpperCase() &&
              t.status.toUpperCase() === "APPROVED")) {
          throw new Error("Approved template not verified for conversation inbox");
        }
        const existing = await client.get<{ payload: Schedule[] }>(base(account_id, conversation_id));
        if (!Array.isArray(existing.payload)) throw new Error("Could not verify existing schedules");
        if (existing.payload.some(s => s.title === body.title ||
            (["pending", "sending"].includes(s.status ?? "") &&
              s.template_params?.name === tpl.name))) {
          throw new Error("Matching schedule already exists; review before retrying");
        }
        body.conditions = { ...body.conditions, no_contact_reply: true, conversation_open: true };
      }
      const result = await client.post(base(account_id, conversation_id), {
        scheduled_message: { ...body, inbox_id: conversation.inbox_id, is_recurrent: false },
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.registerTool(
    "scheduled_messages_update",
    {
      title: "Update Scheduled Message",
      description: "[StackLab] Update pending message text or future date. Revalidate consent and timing before rescheduling.",
      inputSchema: {
        account_id: accountId,
        conversation_id: conversationId,
        scheduled_message_id: z.number().int().positive(),
        content: z.string().optional(),
        scheduled_at: scheduledAt.optional(),
      },
    },
    async ({ account_id, conversation_id, scheduled_message_id, ...body }) => {
      if (body.scheduled_at && Date.parse(body.scheduled_at) <= Date.now()) {
        throw new Error("scheduled_at must be in the future");
      }
      const result = await client.patch(
        `${base(account_id, conversation_id)}/${scheduled_message_id}`,
        { scheduled_message: body },
      );
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    },
  );

  server.registerTool(
    "scheduled_messages_delete",
    {
      title: "Delete Scheduled Message",
      description: "[StackLab] Delete a scheduled message",
      inputSchema: {
        account_id: accountId,
        conversation_id: conversationId,
        scheduled_message_id: z.number().int().positive(),
      },
      annotations: { destructiveHint: true },
    },
    async ({ account_id, conversation_id, scheduled_message_id }) => {
      await client.delete(`${base(account_id, conversation_id)}/${scheduled_message_id}`);
      return { content: [{ type: "text", text: "Scheduled message deleted successfully" }] };
    },
  );
};
