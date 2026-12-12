import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { register } from "@/tools/scheduled-messages.ts";

type Input = Record<string, unknown>;
type Handler = (args: Input) => Promise<unknown>;
const path = "/api/v1/accounts/65/conversations/10358/scheduled_messages";
const date = "2099-12-12T09:36:00-03:00";
const template = {
  name: "bc_retomada_atendimento_v1",
  category: "UTILITY",
  language: "pt_BR",
  processed_params: { body: { "1": "Example", "2": "Amanda", "3": "Conexão Azul", "4": "API", "5": "11/12" } },
};
const args = { account_id: 65, conversation_id: 10358, inbox_id: 351, scheduled_at: date, title: "test-followup", template_params: template };

function fixture(options: { blocked?: boolean; mismatch?: boolean; existing?: boolean; rejected?: boolean; managed?: boolean } = {}) {
  const handlers = new Map<string, { schema: z.ZodObject; run: Handler }>();
  const writes: { method: string; url: string; body: Input }[] = [];
  const reads: { url: string; params?: Input }[] = [];
  const server = {
    registerTool(name: string, config: { inputSchema: Record<string, z.ZodType> }, handler: Handler) {
      handlers.set(name, { schema: z.object(config.inputSchema), run: handler });
    },
  };
  const client = {
    async get(url: string, params?: Input) {
      reads.push({ url, params });
      if (url.endsWith("/window_status")) return { can_reply: false };
      if (url.endsWith("/conversations/10358")) return {
        id: 10358, account_id: options.mismatch ? 364 : options.managed ? 64 : 65,
        inbox_id: 351, status: "open", meta: { sender: { blocked: options.blocked ?? false } },
      };
      if (url.endsWith("/inboxes/351")) return {
        id: 351, channel_type: "Channel::Whatsapp", provider: "whatsapp_cloud",
        message_templates: [{ name: template.name, category: "UTILITY", language: "pt_BR", status: options.rejected ? "REJECTED" : "APPROVED" }],
      };
      if (url === path) return { payload: options.existing ? [{ title: args.title, status: "pending", template_params: template }] : [] };
      throw new Error("unexpected GET");
    },
    async post(url: string, body: Input) {
      writes.push({ method: "POST", url, body });
      return { id: 1, status: "pending" };
    },
    async patch(url: string, body: Input) {
      writes.push({ method: "PATCH", url, body });
      return { id: 1, status: "pending" };
    },
  };
  register(server as unknown as Parameters<typeof register>[0], client as unknown as Parameters<typeof register>[1]);
  return {
    writes, reads,
    async invoke(name: string, input: Input) {
      const tool = handlers.get(name);
      if (!tool) throw new Error("missing tool");
      return tool.run(tool.schema.parse(input) as Input);
    },
  };
}

describe("StackLab scheduled message contract", () => {
  test("creates native template with nested payload and cancellation conditions", async () => {
    const f = fixture();
    await f.invoke("scheduled_messages_create", args);
    expect(f.writes).toEqual([{ method: "POST", url: path, body: {
      scheduled_message: {
        inbox_id: 351, title: args.title, scheduled_at: date, template_params: template,
        is_recurrent: false, conditions: { no_contact_reply: true, conversation_open: true },
      },
    } }]);
  });
  test("preserves existing text usage and derives inbox", async () => {
    const f = fixture();
    await f.invoke("scheduled_messages_create", { account_id: 65, conversation_id: 10358, content: "hello", scheduled_at: date, message_type: "outgoing" });
    expect(f.writes[0]?.body).toEqual({ scheduled_message: { inbox_id: 351, content: "hello", scheduled_at: date, is_recurrent: false } });
  });
  test("rejects tenant mismatch, blocked contact, unapproved template and duplicate", async () => {
    for (const option of [{ mismatch: true }, { blocked: true }, { rejected: true }, { existing: true }]) {
      const f = fixture(option);
      await expect(f.invoke("scheduled_messages_create", args)).rejects.toThrow();
      expect(f.writes).toHaveLength(0);
    }
  });
  test("rejects direct native templates for managed BlueConnect lane", async () => {
    const f = fixture({ managed: true });
    await expect(f.invoke("scheduled_messages_create", { ...args, account_id: 64 })).rejects.toThrow("canonical Odoo/WhatsApp OPS");
    expect(f.writes).toHaveLength(0);
  });
  test("rejects wrong inbox and past timestamp", async () => {
    const f = fixture();
    await expect(f.invoke("scheduled_messages_create", { ...args, inbox_id: 590 })).rejects.toThrow();
    await expect(f.invoke("scheduled_messages_create", { ...args, scheduled_at: "2000-01-01T00:00:00Z" })).rejects.toThrow();
    expect(f.writes).toHaveLength(0);
  });
  test("checks future window without writes", async () => {
    const f = fixture();
    await f.invoke("scheduled_messages_window_status", { account_id: 65, conversation_id: 10358, scheduled_at: date });
    expect(f.reads).toEqual([{ url: path + "/window_status", params: { scheduled_at: date } }]);
    expect(f.writes).toHaveLength(0);
  });
  test("updates with nested envelope", async () => {
    const f = fixture();
    await f.invoke("scheduled_messages_update", { account_id: 65, conversation_id: 10358, scheduled_message_id: 1, scheduled_at: date });
    expect(f.writes).toEqual([{ method: "PATCH", url: path + "/1", body: { scheduled_message: { scheduled_at: date } } }]);
  });
});
