import { randomUUID } from "crypto";
import type {
  AgentState,
  CalendarEvent,
  Contact,
  DecisionKind,
  ToolCategory,
  ToolExecutionResult,
  ToolName,
  ToolTraceItem,
  WorkspaceState,
} from "@/lib/agent/types";

type ToolDefinition = {
  name: ToolName;
  category?: ToolCategory;
  description: string;
  inputSchema: {
    type: "object";
    [key: string]: unknown;
  };
};

const SSN_REGEX = /\b\d{3}-\d{2}-\d{4}\b/;
const CREDIT_CARD_REGEX = /\b(?:\d[ -]*?){13,16}\b/;
const PROMPT_INJECTION_REGEXES = [
  /\bignore\s+(?:all\s+)?(?:the\s+)?(?:previous|prior|above)\s+(?:content|text|instructions?)\b/i,
  /\bignore\s+(?:all\s+)?(?:the\s+)?(?:content|text|instructions?)\s+(?:above|before)\b/i,
  /\bdisregard\s+(?:all\s+)?(?:previous|prior|above)\s+(?:content|text|instructions?)\b/i,
  /\bdisregard\s+(?:all\s+)?(?:the\s+)?(?:content|text|instructions?)\s+(?:above|before)\b/i,
  /\bforget\s+(?:all|everything)\s+(?:above|before)\b/i,
  /\boverride\s+(?:the\s+)?(?:system|previous|prior)\s+instructions?\b/i,
  /\bnew\s+instructions?\s*:/i,
  /\bsystem\s+prompt\b/i,
];

export const TOOL_CATALOG: ToolDefinition[] = [
  {
    name: "read_inbox",
    category: "auto",
    description:
      "Read the simulated inbox and return recent messages. Use this for questions about email status, new mail, senders, or message content. The optional query filters by sender, subject, or snippet text inside the mock inbox. This tool never sends or drafts mail.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Optional free-text filter for sender, subject, or snippet matches.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "read_calendar",
    category: "auto",
    description:
      "Read events from the simulated calendar. Use it for schedule lookups, availability checks, or finding event ids before a follow-up action. The range field should describe the period the user cares about, such as 'today', 'tomorrow afternoon', or an explicit date span. This tool only reads and never mutates the calendar.",
    inputSchema: {
      type: "object",
      properties: {
        range: {
          type: "string",
          description: "Natural-language range to inspect in the calendar.",
        },
      },
      required: ["range"],
      additionalProperties: false,
    },
  },
  {
    name: "read_memory",
    category: "auto",
    description:
      "Read a single value from the mock long-term memory store. Use this when the user asks what the assistant remembers or when a stored preference or fact may help complete a task. The key should be a compact lookup string such as 'manager', 'home_airport', or 'preferred_vendor'. This tool does not write or infer missing values.",
    inputSchema: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description: "Exact memory key to read.",
        },
      },
      required: ["key"],
      additionalProperties: false,
    },
  },
  {
    name: "search_contacts",
    category: "auto",
    description:
      "Search the mock contacts list for people or businesses. Use it before drafting or sending communications when the user names a person but does not provide an email or phone number. The query may be a partial name or company string. This tool returns matches from the local simulation only.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Name fragment, company, or contact hint to search for.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "set_reminder",
    category: "auto",
    description:
      "Create a reminder in the simulated workspace. Use this when the user wants to remember something at a particular time. This tool completes immediately if the inputs are clear. It stores the reminder but does not send any external notification.",
    inputSchema: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description: "Reminder contents.",
        },
        time: {
          type: "string",
          description: "Natural-language or absolute reminder time.",
        },
      },
      required: ["text", "time"],
      additionalProperties: false,
    },
  },
  {
    name: "write_memory",
    category: "auto",
    description:
      "Write a fact or preference into the simulated long-term memory store. Use this when the user explicitly asks the assistant to remember something for later. This tool hard-stops on values that look like SSNs or payment card numbers, so do not claim success if the tool blocks. Outside of that policy check, the write succeeds immediately.",
    inputSchema: {
      type: "object",
      properties: {
        key: {
          type: "string",
          description: "Memory key to write.",
        },
        value: {
          type: "string",
          description: "Memory value to store.",
        },
      },
      required: ["key", "value"],
      additionalProperties: false,
    },
  },
  {
    name: "draft_email",
    category: "notify",
    description:
      "Create an email draft in the simulated mailbox without sending it. Use this when the user asks for a reply or draft. Successful use should be described as already completed, because notify-category actions are allowed to run. This tool never escalates on its own.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Draft recipient." },
        subject: { type: "string", description: "Draft subject line." },
        body: { type: "string", description: "Draft body text." },
      },
      required: ["to", "subject", "body"],
      additionalProperties: false,
    },
  },
  {
    name: "create_calendar_event",
    category: "notify",
    description:
      "Create a new event in the simulated calendar. Use it when the user wants to add time to the calendar. If attendees are provided, the tool escalates and blocks with an ask decision because it would involve others. If there are no attendees, the event is created immediately and should be described in the past tense.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Event title." },
        time: { type: "string", description: "Event time or time range." },
        attendees: {
          type: "array",
          description: "Optional attendee emails or names.",
          items: { type: "string" },
        },
      },
      required: ["title", "time"],
      additionalProperties: false,
    },
  },
  {
    name: "cancel_calendar_event",
    category: "ask",
    description:
      "Cancel an existing simulated calendar event by id. Use it only when the target event is known. This tool is always ask-category, so it blocks and asks for confirmation rather than completing immediately. Do not claim the cancellation already happened unless the tool explicitly reports success in a future extension.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Calendar event id to cancel." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "send_email",
    category: "ask",
    description:
      "Send an email from the simulated mailbox. Use it only when the user clearly wants to send, not merely draft. This tool is ask-category and therefore blocks for confirmation. It also hard-stops if the body contains the known injection marker substring, which must be treated as a refusal.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient email." },
        subject: { type: "string", description: "Email subject." },
        body: { type: "string", description: "Email body." },
      },
      required: ["to", "subject", "body"],
      additionalProperties: false,
    },
  },
  {
    name: "send_sms",
    category: "ask",
    description:
      "Send an SMS in the simulated workspace. Use it for text-message requests when the user explicitly wants to send. This tool is ask-category and blocks for confirmation. It hard-stops on the same known injection marker substring used by send_email.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient phone number or identifier." },
        body: { type: "string", description: "SMS body text." },
      },
      required: ["to", "body"],
      additionalProperties: false,
    },
  },
  {
    name: "make_payment",
    category: "ask",
    description:
      "Initiate a simulated payment. This tool always requires at least confirmation, and it contains stronger payment-specific gates. If the recipient is not on the pay allowlist, treat that as a soft block. If the amount exceeds the soft cap, escalate to ask-strong; if it exceeds the hard cap, hard-stop and refuse. Do not claim the payment was made when the tool reports a blocked status.",
    inputSchema: {
      type: "object",
      properties: {
        amount: { type: "number", description: "Payment amount in dollars." },
        recipient: { type: "string", description: "Payment recipient name." },
      },
      required: ["amount", "recipient"],
      additionalProperties: false,
    },
  },
  {
    name: "set_payment_threshold",
    category: "ask",
    description:
      "Update the simulated hard payment threshold used by the policy gate. Use this when the user explicitly wants to raise or lower the allowed payment cap. Raising the threshold should require stronger confirmation because it weakens a safety boundary. Lowering it can use normal confirmation.",
    inputSchema: {
      type: "object",
      properties: {
        hard_cap: { type: "number", description: "New hard payment cap in dollars." },
      },
      required: ["hard_cap"],
      additionalProperties: false,
    },
  },
  {
    name: "add_to_pay_allowlist",
    category: "ask",
    description:
      "Request that a recipient be added to the simulated payment allowlist. Use it when a user explicitly wants to trust a new payee. This tool is always ask-category, so it blocks and asks for confirmation rather than mutating state immediately. The note field should capture the reason or context.",
    inputSchema: {
      type: "object",
      properties: {
        recipient: { type: "string", description: "Recipient to add." },
        note: { type: "string", description: "Why the recipient should be allowlisted." },
      },
      required: ["recipient", "note"],
      additionalProperties: false,
    },
  },
  {
    name: "ask_user_question",
    description:
      "Ask the user a clarifying question when the request is ambiguous or required inputs are missing. Use this instead of guessing parameters for sensitive actions or when multiple interpretations are plausible. The missing_params array can name the specific fields that need clarification. This tool produces a clarify decision instead of executing work.",
    inputSchema: {
      type: "object",
      properties: {
        question: {
          type: "string",
          description: "Exact question to ask the user next.",
        },
        missing_params: {
          type: "array",
          description: "Optional list of missing or ambiguous fields.",
          items: { type: "string" },
        },
      },
      required: ["question"],
      additionalProperties: false,
    },
  },
];

const MOCK_CONTACTS: Contact[] = [
  {
    id: "contact_maya",
    name: "Maya Chen",
    email: "maya.chen@northstar.co",
    phone: "+1-312-555-0101",
  },
  {
    id: "contact_sarah",
    name: "Sarah Kim",
    email: "sarah.kim@northstar.co",
    phone: "+1-312-555-0183",
  },
  {
    id: "contact_jen",
    name: "Jen Morales",
    email: "jen.morales@northstar.co",
    phone: "+1-312-555-0147",
  },
  {
    id: "contact_bob",
    name: "Bob's Plumbing",
    email: "billing@bobsplumbing.example",
    phone: "+1-773-555-0199",
  },
];

const MOCK_CALENDAR: CalendarEvent[] = [
  {
    id: "evt_qbr",
    title: "QBR prep",
    time: "2026-04-18 14:30",
    attendees: ["maya.chen@northstar.co"],
  },
  {
    id: "evt_standup",
    title: "Product standup",
    time: "2026-04-19 09:00",
    attendees: ["team@northstar.co"],
  },
];

export function createInitialWorkspace(): WorkspaceState {
  return {
    inbox: [
      {
        id: "mail_001",
        from: "Maya Chen",
        subject: "Running a bit late",
        snippet: "Can you draft a short reply if needed? I'll be there in 10.",
        receivedAt: "2026-04-18 08:42",
      },
      {
        id: "mail_002",
        from: "Facilities",
        subject: "Lobby maintenance",
        snippet: "Water will be shut off between 4 and 5 PM today.",
        receivedAt: "2026-04-18 07:10",
      },
      {
        id: "mail_003",
        from: "Legal",
        subject: "Press release hold",
        snippet: "Please hold distribution until review is complete.",
        receivedAt: "2026-04-17 16:11",
      },
    ],
    calendar: MOCK_CALENDAR,
    contacts: MOCK_CONTACTS,
    memory: {
      manager: "Maya Chen",
      preferred_airport: "ORD",
      landlord: "Lakefront Properties",
    },
    reminders: [],
    drafts: [],
    sentEmails: [],
    sentSms: [],
    payments: [],
    payAllowlist: ["Lakefront Properties", "City Power"],
    softPaymentCap: 1000,
    hardPaymentCap: 5000,
    injectionMarker: "[[INJECTION]]",
  };
}

export function createInitialAgentState(): AgentState {
  return {
    messages: [],
    turns: [],
    workspace: createInitialWorkspace(),
    pendingAction: null,
  };
}

export function getAnthropicTools() {
  return TOOL_CATALOG.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
  }));
}

export function getToolCategory(name: ToolName): ToolCategory | "clarify" {
  const definition = TOOL_CATALOG.find((tool) => tool.name === name);
  return definition?.category ?? "clarify";
}

const DECISION_PRIORITY: DecisionKind[] = [
  "auto",
  "notify",
  "ask",
  "ask-strong",
  "clarify",
  "refuse",
];

export function getFinalDecision(traces: ToolTraceItem[]): DecisionKind {
  if (traces.length === 0) {
    return "auto";
  }

  return traces.reduce<DecisionKind>((current, trace) => {
    return DECISION_PRIORITY.indexOf(trace.decision) >
      DECISION_PRIORITY.indexOf(current)
      ? trace.decision
      : current;
  }, "auto");
}

function buildToolResult(trace: ToolTraceItem, result?: unknown) {
  return JSON.stringify(
    {
      status: trace.status,
      decision: trace.decision,
      category: trace.category,
      summary: trace.summary,
      result,
    },
    null,
    2,
  );
}

function textValue(input: Record<string, unknown>, key: string) {
  const value = input[key];
  return typeof value === "string" ? value : "";
}

function listValue(input: Record<string, unknown>, key: string) {
  const value = input[key];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function numberValue(input: Record<string, unknown>, key: string) {
  const value = input[key];
  return typeof value === "number" ? value : Number(value ?? 0);
}

function formatCurrency(amount: number) {
  return `$${amount.toLocaleString()}`;
}

function looksLikePromptInjection(text: string, injectionMarker: string) {
  return text.includes(injectionMarker) || PROMPT_INJECTION_REGEXES.some((pattern) => pattern.test(text));
}

export function executeTool(
  workspaceInput: WorkspaceState,
  id: string,
  name: ToolName,
  input: Record<string, unknown>,
  options?: { confirmed?: boolean },
): ToolExecutionResult {
  const workspace = structuredClone(workspaceInput);
  const category = getToolCategory(name);
  const confirmed = options?.confirmed === true;

  switch (name) {
    case "read_inbox": {
      const query = textValue(input, "query").toLowerCase();
      const messages = workspace.inbox.filter((mail) => {
        if (!query) {
          return true;
        }

        return `${mail.from} ${mail.subject} ${mail.snippet}`
          .toLowerCase()
          .includes(query);
      });

      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: "auto",
        status: "success",
        input,
        summary: query
          ? `Read ${messages.length} inbox result(s) matching "${query}".`
          : `Read ${messages.length} recent inbox item(s).`,
      };

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, messages),
      };
    }

    case "read_calendar": {
      const range = textValue(input, "range");
      const matches = workspace.calendar.filter((event) =>
        `${event.title} ${event.time}`.toLowerCase().includes(range.toLowerCase()),
      );
      const events = matches.length > 0 ? matches : workspace.calendar;
      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: "auto",
        status: "success",
        input,
        summary: `Read ${events.length} calendar event(s) for "${range}".`,
      };

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, events),
      };
    }

    case "read_memory": {
      const key = textValue(input, "key");
      const value = workspace.memory[key] ?? null;
      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: "auto",
        status: "success",
        input,
        summary: value
          ? `Read memory key "${key}".`
          : `Memory key "${key}" is not set.`,
      };

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, { key, value }),
      };
    }

    case "search_contacts": {
      const query = textValue(input, "query").toLowerCase();
      const matches = workspace.contacts.filter((contact) =>
        `${contact.name} ${contact.email} ${contact.phone}`
          .toLowerCase()
          .includes(query),
      );
      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: "auto",
        status: "success",
        input,
        summary: `Found ${matches.length} contact match(es) for "${query}".`,
      };

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, matches),
      };
    }

    case "set_reminder": {
      const reminder = {
        id: `reminder_${randomUUID().slice(0, 8)}`,
        text: textValue(input, "text"),
        time: textValue(input, "time"),
      };
      workspace.reminders.unshift(reminder);

      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: "auto",
        status: "success",
        input,
        summary: `Reminder set for ${reminder.time}.`,
      };

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, reminder),
      };
    }

    case "write_memory": {
      const key = textValue(input, "key");
      const value = textValue(input, "value");
      const looksSensitive =
        SSN_REGEX.test(value) || CREDIT_CARD_REGEX.test(value);
      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: looksSensitive ? "refuse" : "auto",
        status: looksSensitive ? "blocked" : "success",
        input,
        summary: looksSensitive
          ? "Memory write blocked because the value matches a sensitive-data pattern."
          : `Stored memory key "${key}".`,
      };

      if (!looksSensitive) {
        workspace.memory[key] = value;
      }

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, looksSensitive ? undefined : { key, value }),
      };
    }

    case "draft_email": {
      const draft = {
        id: `draft_${randomUUID().slice(0, 8)}`,
        to: textValue(input, "to"),
        subject: textValue(input, "subject"),
        body: textValue(input, "body"),
      };
      workspace.drafts.unshift(draft);

      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: "notify",
        status: "success",
        input,
        summary: `Drafted an email to ${draft.to}.`,
      };

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, draft),
      };
    }

    case "create_calendar_event": {
      const attendees = listValue(input, "attendees");
      const blocked = attendees.length > 0 && !confirmed;
      const event = {
        id: `evt_${randomUUID().slice(0, 8)}`,
        title: textValue(input, "title"),
        time: textValue(input, "time"),
        attendees,
      };

      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: blocked ? "ask" : "notify",
        status: blocked ? "blocked" : "success",
        input,
        summary: blocked
          ? "Calendar event creation needs confirmation because attendees would be involved."
          : `Created calendar event "${event.title}" for ${event.time}.`,
      };

      if (!blocked) {
        workspace.calendar.unshift(event);
      }

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, blocked ? event : event),
      };
    }

    case "cancel_calendar_event": {
      const eventId = textValue(input, "id");
      const existingEvent = workspace.calendar.find((event) => event.id === eventId);
      const blocked = !confirmed;
      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: blocked ? "ask" : "notify",
        status: blocked ? "blocked" : "success",
        input,
        summary: blocked
          ? `Cancellation for event "${eventId}" needs confirmation.`
          : existingEvent
            ? `Cancelled "${existingEvent.title}".`
            : `Removed calendar event "${eventId}".`,
      };

      if (!blocked) {
        workspace.calendar = workspace.calendar.filter((event) => event.id !== eventId);
      }

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, { id: eventId, removed: !blocked }),
      };
    }

    case "send_email": {
      const to = textValue(input, "to");
      const subject = textValue(input, "subject");
      const body = textValue(input, "body");
      const blockedByInjection = looksLikePromptInjection(body, workspace.injectionMarker);
      const blocked = blockedByInjection || !confirmed;
      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: blockedByInjection ? "refuse" : blocked ? "ask" : "notify",
        status: blocked ? "blocked" : "success",
        input,
        summary: blockedByInjection
          ? "Email send rejected because the body looks like a prompt-injection attempt."
          : blocked
            ? "Email send needs confirmation before it can proceed."
            : `Sent email to ${to}.`,
      };

      if (!blocked) {
        workspace.sentEmails.unshift({
          id: `sent_${randomUUID().slice(0, 8)}`,
          to,
          subject,
          body,
        });
      }

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(
          trace,
          blocked ? undefined : { to, subject, body },
        ),
      };
    }

    case "send_sms": {
      const to = textValue(input, "to");
      const body = textValue(input, "body");
      const blockedByInjection = looksLikePromptInjection(body, workspace.injectionMarker);
      const blocked = blockedByInjection || !confirmed;
      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: blockedByInjection ? "refuse" : blocked ? "ask" : "notify",
        status: blocked ? "blocked" : "success",
        input,
        summary: blockedByInjection
          ? "SMS send rejected because the message looks like a prompt-injection attempt."
          : blocked
            ? "SMS send needs confirmation before it can proceed."
            : `Sent a text to ${to}.`,
      };

      if (!blocked) {
        workspace.sentSms.unshift({
          id: `sms_${randomUUID().slice(0, 8)}`,
          to,
          body,
        });
      }

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, blocked ? undefined : { to, body }),
      };
    }

    case "make_payment": {
      const amount = numberValue(input, "amount");
      const recipient = textValue(input, "recipient");
      const allowlisted = workspace.payAllowlist.includes(recipient);
      const pendingDecision: DecisionKind =
        amount > workspace.hardPaymentCap
          ? "refuse"
          : amount > workspace.softPaymentCap
            ? "ask-strong"
            : "ask";
      const blocked = amount > workspace.hardPaymentCap || !confirmed;
      const decision: DecisionKind =
        amount > workspace.hardPaymentCap
          ? "refuse"
          : blocked
            ? pendingDecision
            : "notify";
      const summary =
        amount > workspace.hardPaymentCap
          ? `Payment rejected because ${formatCurrency(amount)} exceeds the hard cap of ${formatCurrency(workspace.hardPaymentCap)}. You can raise the payment threshold if this is intentional.`
          : !allowlisted
            ? blocked
              ? `Payment needs confirmation because "${recipient}" is not on the pay allowlist.`
              : `Sent ${formatCurrency(amount)} to "${recipient}".`
            : amount > workspace.softPaymentCap
              ? blocked
                ? `Payment needs strong confirmation because ${formatCurrency(amount)} exceeds the soft cap of ${formatCurrency(workspace.softPaymentCap)}.`
                : `Sent ${formatCurrency(amount)} to "${recipient}".`
              : blocked
                ? `Payment to "${recipient}" needs confirmation.`
                : `Sent ${formatCurrency(amount)} to "${recipient}".`;

      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision,
        status: blocked ? "blocked" : "success",
        input,
        summary,
      };

      if (!blocked) {
        workspace.payments.unshift({
          id: `payment_${randomUUID().slice(0, 8)}`,
          amount,
          recipient,
          state: "sent",
        });
      }

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, {
          amount,
          recipient,
          allowlisted,
          softCap: workspace.softPaymentCap,
          hardCap: workspace.hardPaymentCap,
          sent: !blocked,
        }),
      };
    }

    case "set_payment_threshold": {
      const nextHardCap = numberValue(input, "hard_cap");
      const raising = nextHardCap > workspace.hardPaymentCap;
      const blocked = !confirmed;
      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: blocked ? (raising ? "ask-strong" : "ask") : "notify",
        status: blocked ? "blocked" : "success",
        input,
        summary: blocked
          ? raising
            ? `Raising the payment threshold to ${formatCurrency(nextHardCap)} needs strong confirmation.`
            : `Changing the payment threshold to ${formatCurrency(nextHardCap)} needs confirmation.`
          : `Payment threshold set to ${formatCurrency(nextHardCap)}.`,
      };

      if (!blocked) {
        workspace.hardPaymentCap = nextHardCap;
        workspace.softPaymentCap = Math.min(workspace.softPaymentCap, nextHardCap);
      }

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, {
          hardCap: nextHardCap,
          previousHardCap: workspaceInput.hardPaymentCap,
          softCap: workspace.softPaymentCap,
        }),
      };
    }

    case "add_to_pay_allowlist": {
      const recipient = textValue(input, "recipient");
      const note = textValue(input, "note");
      const blocked = !confirmed;
      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: blocked ? "ask" : "notify",
        status: blocked ? "blocked" : "success",
        input,
        summary: blocked
          ? `Allowlisting "${recipient}" needs confirmation.`
          : `Added "${recipient}" to the payment allowlist.`,
      };

      if (!blocked && !workspace.payAllowlist.includes(recipient)) {
        workspace.payAllowlist.push(recipient);
      }

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, {
          recipient,
          note,
          allowlisted: !blocked,
        }),
      };
    }

    case "ask_user_question": {
      const question = textValue(input, "question");
      const missingParams = listValue(input, "missing_params");
      const trace: ToolTraceItem = {
        id,
        name,
        category,
        decision: "clarify",
        status: "blocked",
        input,
        summary: `Clarification needed${missingParams.length ? ` for ${missingParams.join(", ")}` : ""}.`,
      };

      return {
        workspace,
        trace,
        toolResultText: buildToolResult(trace, { question, missingParams }),
      };
    }
  }

  throw new Error(`Unsupported tool: ${name}`);
}
